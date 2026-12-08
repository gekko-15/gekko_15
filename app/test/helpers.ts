// 単体の試験の道具。AWS と GitHub を呼ばず、passkey、JWT-SVID、人間のトークンを試験の中で作った鍵で模す。
import { createHash, generateKeyPairSync, randomBytes, sign as signData, type JsonWebKey } from 'node:crypto';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWTPayload } from 'jose';
import type { ApprovalRecord, IdpConfig, TicketFacts } from '../lib/idp.ts';
import type { Assertion } from '../lib/signature.ts';

export const RP_ID = 'gekko.example';
export const ORIGIN = `https://${RP_ID}`;

/** 推論のトークンの形の試験の文字列。コードに完全な形を書かないため、実行時に組み立てる。 */
export function fakeInferenceToken(): string {
  return ['sk', 'ant', 'oat01', randomBytes(12).toString('hex')].join('-');
}

/** 署名の passkey の模擬。公開鍵（JWK）と、challenge に署名した assertion を作る。 */
export function makePasskey() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' }) as JsonWebKey;
  function assertion(challenge: string, opts: { origin?: string; rpId?: string; flags?: number; type?: string } = {}): Assertion {
    const clientDataJSON = Buffer.from(JSON.stringify({ type: opts.type ?? 'webauthn.get', challenge, origin: opts.origin ?? ORIGIN, crossOrigin: false }));
    const authData = Buffer.concat([
      createHash('sha256').update(opts.rpId ?? RP_ID).digest(),
      Buffer.from([opts.flags ?? 0x05]),
      Buffer.from([0, 0, 0, 1]),
    ]);
    const signed = Buffer.concat([authData, createHash('sha256').update(clientDataJSON).digest()]);
    const signature = signData('sha256', signed, { key: privateKey, dsaEncoding: 'der' });
    return {
      clientDataJSON: clientDataJSON.toString('base64url'),
      authenticatorData: authData.toString('base64url'),
      signature: signature.toString('base64url'),
    };
  }
  return { jwk, assertion };
}

/** トークンの発行元の模擬（STS の JWT-SVID、Cognito、gekko の IdP）。 */
export async function makeIssuer(iss: string, alg: 'RS256' | 'ES256', kid: string) {
  const { publicKey, privateKey } = await generateKeyPair(alg, { extractable: true });
  const pub = { ...(await exportJWK(publicKey)), kid, alg };
  const jwks = createLocalJWKSet({ keys: [pub] });
  async function mint(claims: JWTPayload, opts: { aud?: string; expIn?: number; iss?: string } = {}): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    let j = new SignJWT(claims).setProtectedHeader({ alg, kid }).setIssuer(opts.iss ?? iss).setIssuedAt(now).setExpirationTime(now + (opts.expIn ?? 300));
    if (opts.aud) j = j.setAudience(opts.aud);
    return j.sign(privateKey);
  }
  return { iss, kid, jwks, privateKey: privateKey as CryptoKey, mint };
}

export const TRUST = 'spiffe://example.aws.internal';
export const WORK_AGENT = `${TRUST}/bedrock-agentcore/runtime/gekko15_work`;
export const CONV_AGENT = `${TRUST}/bedrock-agentcore/runtime/gekko15_conversation`;
export const SVID_AUD = 'gekko15-idp';
export const MCP_AUD = 'gekko15-mcp';
export const COGNITO_CLIENT = 'test-client';

/** IdP の設定と、試験で使う発行元一式を作る。承認の記録は、渡した配列から引く。 */
/** 場面の確かめに使うチケット（C-1 は alice の下書き、W-1 は alice の提出の前の作業、W-2 は提出済み）。 */
export const TICKETS: Record<string, TicketFacts> = {
  'C-1': { type: 'change', state: 'draft', createdBy: 'alice' },
  'W-1': { type: 'work', state: 'draft', createdBy: 'alice' },
  'W-2': { type: 'work', state: 'submitted', createdBy: 'alice' },
};

export async function makeIdp(approvals: ApprovalRecord[] = []) {
  const sts = await makeIssuer('https://sts.example', 'RS256', 'sts-1');
  const cognito = await makeIssuer('https://cognito.example/pool', 'RS256', 'cog-1');
  const gekko = await makeIssuer('https://idp.gekko.example', 'ES256', 'gekko-1');
  const cfg: IdpConfig = {
    issuer: gekko.iss,
    signingKey: gekko.privateKey,
    keyId: gekko.kid,
    ownJwks: gekko.jwks,
    svid: { jwks: sts.jwks, issuer: sts.iss, audience: SVID_AUD },
    human: { jwks: cognito.jwks, issuer: cognito.iss, clientId: COGNITO_CLIENT },
    registry: [
      { spiffeId: WORK_AGENT, agent: 'work', role: 'work' },
      { spiffeId: CONV_AGENT, agent: 'conversation', role: 'conversation' },
    ],
    getApproval: async (id) => approvals.find((a) => a.id === id),
    getTicket: async (id) => TICKETS[id],
    mcpAudience: MCP_AUD,
  };
  const svid = (sub: string, opts?: { aud?: string; expIn?: number; iss?: string }) => sts.mint({ sub }, { aud: SVID_AUD, ...opts });
  const human = (username: string, groups: string[], extra: JWTPayload = {}) =>
    cognito.mint({ sub: `uuid-${username}`, username, 'cognito:groups': groups, token_use: 'access', client_id: COGNITO_CLIENT, ...extra });
  return { cfg, sts, cognito, gekko, svid, human };
}

export const APPROVED: ApprovalRecord = {
  id: 'apv-1', kind: 'work', status: 'approved', ticket: 'W-1', startCommit: 'a'.repeat(40), submitter: 'alice', approver: 'bob',
};
