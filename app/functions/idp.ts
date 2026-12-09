// IdP（API Gateway と Lambda）。判定は lib/idp.ts にあり、ここは鍵と登録を読んで HTTP に載せるだけである。
//   GET  /idp/jwks   公開鍵（MCP サーバーと先のサービスが、トークンを確かめるのに使う）
//   POST /idp/token  トークンを出す。grant_type で 3 つに分ける
//     urn:gekko:grant:work                                   JWT-SVID と承認の ID → 作業のトークン
//     urn:gekko:grant:job                                    JWT-SVID と仕事の ID → AI の仕事のトークン（報告のエージェント）
//     urn:ietf:params:oauth:grant-type:token-exchange（actor あり）  人間のトークンと JWT-SVID と場面（gekko_scene、gekko_ticket）→ 会話の AI のトークン
//     urn:ietf:params:oauth:grant-type:token-exchange（audience あり）gekko のトークン → 先のサービス宛てのトークン
// 署名の鍵は SSM の SecureString にあり、このロールだけが読める。エージェントの登録は、エージェントの配備が SSM に書く（R-78）。
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { createLocalJWKSet, createRemoteJWKSet, importJWK, type CryptoKey, type JWK } from 'jose';
import { exchangeConversation, exchangeDownstream, issueJobToken, issueWorkToken, IdpRejected, type AgentRegistration, type IdpConfig } from '../lib/idp.ts';
import { getApproval, getJob, getTicket } from '../lib/store.ts';
import { bodyOf, json, type HttpEvent, type HttpResult } from '../lib/http.ts';

const ssm = new SSMClient({});
const TTL = 3600;

interface AgentsParam {
  svidIssuer: string;
  svidAudience: string;
  agents: AgentRegistration[];
}

let cached: { cfg: IdpConfig; publicJwk: JWK; loadedAt: number } | undefined;

async function load(): Promise<typeof cached & {}> {
  // エージェントの登録はデプロイで変わるので、5 分ごとに読み直す
  if (cached && Date.now() - cached.loadedAt < 300_000) return cached;
  const key = JSON.parse((await ssm.send(new GetParameterCommand({ Name: process.env.IDP_KEY_PARAM, WithDecryption: true }))).Parameter!.Value!) as JWK;
  const { d: _d, ...publicJwk } = key;
  let agents: AgentsParam = { svidIssuer: 'https://unset.invalid', svidAudience: 'unset', agents: [] };
  try {
    agents = JSON.parse((await ssm.send(new GetParameterCommand({ Name: process.env.AGENTS_PARAM }))).Parameter!.Value!);
  } catch (e) {
    if ((e as Error).name !== 'ParameterNotFound') throw e; // エージェントの配備の前は、どのエージェントにも出さない
  }
  const svidJwks = agents.agents.length
    ? createRemoteJWKSet(new URL((await (await fetch(`${agents.svidIssuer.replace(/\/$/, '')}/.well-known/openid-configuration`)).json()).jwks_uri))
    : createLocalJWKSet({ keys: [] });
  const cfg: IdpConfig = {
    issuer: process.env.IDP_ISSUER!,
    signingKey: (await importJWK(key, 'ES256')) as CryptoKey,
    keyId: key.kid!,
    ownJwks: createLocalJWKSet({ keys: [publicJwk] }),
    svid: { jwks: svidJwks, issuer: agents.svidIssuer, audience: agents.svidAudience },
    human: {
      jwks: createRemoteJWKSet(new URL(`${process.env.COGNITO_ISSUER}/.well-known/jwks.json`)),
      issuer: process.env.COGNITO_ISSUER!,
      clientId: process.env.COGNITO_CLIENT_ID!,
    },
    registry: agents.agents,
    getApproval,
    getTicket: async (id) => {
      const t = await getTicket(id);
      return t && { type: t.type, state: t.state, createdBy: t.createdBy };
    },
    getJob: async (id) => {
      try {
        const j = await getJob(id);
        return j && { id: j.id, kind: j.kind, target: j.target, requester: j.requester, status: j.status };
      } catch {
        return undefined; // 形の違う ID
      }
    },
    mcpAudience: process.env.MCP_AUDIENCE!,
    ttlSeconds: TTL,
  };
  cached = { cfg, publicJwk, loadedAt: Date.now() };
  return cached;
}

const EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange';

export async function handler(event: HttpEvent): Promise<HttpResult> {
  const { cfg, publicJwk } = await load();
  if (event.requestContext.http.method === 'GET' && event.rawPath.endsWith('/jwks')) {
    return json(200, { keys: [{ ...publicJwk, use: 'sig', alg: 'ES256' }] });
  }
  if (event.requestContext.http.method !== 'POST' || !event.rawPath.endsWith('/token')) return json(404, { error: 'not_found' });

  const ct = event.headers['content-type'] ?? '';
  const b = ct.startsWith('application/x-www-form-urlencoded')
    ? Object.fromEntries(new URLSearchParams(event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString() : event.body ?? ''))
    : bodyOf(event);
  try {
    let token: string;
    if (b.grant_type === 'urn:gekko:grant:work') {
      token = await issueWorkToken(cfg, { svid: String(b.svid ?? ''), approvalId: String(b.approval_id ?? '') });
    } else if (b.grant_type === 'urn:gekko:grant:job') {
      token = await issueJobToken(cfg, { svid: String(b.svid ?? ''), jobId: String(b.job_id ?? '') });
    } else if (b.grant_type === EXCHANGE && b.actor_token) {
      token = await exchangeConversation(cfg, { subjectToken: String(b.subject_token ?? ''), actorToken: String(b.actor_token), scene: String(b.gekko_scene ?? ''), ticket: b.gekko_ticket ? String(b.gekko_ticket) : undefined });
    } else if (b.grant_type === EXCHANGE && b.audience) {
      token = await exchangeDownstream(cfg, { subjectToken: String(b.subject_token ?? ''), audience: String(b.audience), scope: String(b.scope ?? '').split(' ').filter(Boolean) });
    } else {
      return json(400, { error: 'unsupported_grant_type' });
    }
    return json(200, { access_token: token, issued_token_type: 'urn:ietf:params:oauth:token-type:jwt', token_type: 'Bearer', expires_in: TTL });
  } catch (e) {
    if (e instanceof IdpRejected) {
      // 拒んだ理由だけをログに書く。トークンは書かない
      console.log(JSON.stringify({ msg: 'idp rejected', grant: b.grant_type, reason: e.message }));
      return json(400, { error: 'invalid_grant', error_description: e.message });
    }
    throw e;
  }
}
