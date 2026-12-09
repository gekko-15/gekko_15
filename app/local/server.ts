// 手元の通し（4c-1d）のサーバー。画面（web/）と、本物の Lambda の入口を、1 つの手元の HTTP サーバーで動かす。
//   /api/tickets/{id}/challenge、/sign  署名を確かめるサービス（functions/signature.ts）
//   /api/*                             アプリの API（functions/api.ts）。オーソライザーの代わりに、ここでトークンを確かめる
//   /chat                              チャットの Lambda（functions/chat.ts）。応答を流す
//   /cognito-idp/、/hosted/            Cognito の代わり（passkey のカスタムの認証と、管理されたログイン）
//   /idp/jwks、/cognito/.well-known/   IdP と Cognito の公開鍵
//   /raw/                              出発のコミットの CLAUDE.md の代わり
//   /local/audit                       記録から監査を流す（lib/audit.ts）
// 差し替えるのは、AWS の SDK の呼び出し（local/fake-aws.ts）、Runtime の AI（local/fake-ai.ts）、流れ（下の flows）、
// GitHub の公開の API である。署名、IdP、MCP サーバー、チャット、まとめ、仕事の判定は、本物のコードが動く。
// 使い方（app/ で）: node local/server.ts   →  http://localhost:8787/ を開く。止めると記録は消える。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createLocalJWKSet, exportJWK, generateKeyPair, jwtVerify, SignJWT } from 'jose';
import { install, sha, table } from './fake-aws.ts';
import { fakeAi } from './fake-ai.ts';
import { AGENT_MANIFEST } from '../infra/agent-manifest.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const PORT = Number(process.env.LOCAL_PORT ?? 8787);
const ORIGIN = `http://localhost:${PORT}`;
const PACE = Number(process.env.LOCAL_PACE ?? 120);
/** 管理されたログインの代わりで使う、手元だけのパスワード。 */
const PASSWORD = process.env.LOCAL_PASSWORD ?? 'local-only';
const REPO = 'local/sample-api';
const MAIN = sha('main');
const CLIENT = { passkey: 'local-passkey-client', enroll: 'local-enroll-client' };
const USERS: Record<string, string[]> = { alice: ['developer'], bob: ['approver'] };
const RUNTIME = { conversation: 'arn:local:runtime/gekko15_conversation', report: 'arn:local:runtime/gekko15_report' };
const SPIFFE = { conversation: 'spiffe://local.aws.internal/local/bedrock-agentcore/runtime/gekko15_conversation/x', report: 'spiffe://local.aws.internal/local/bedrock-agentcore/runtime/gekko15_report/x' };

// --- 環境（本物の入口は、読み込むときに環境変数を読む） ---
Object.assign(process.env, {
  AWS_REGION: 'local', AWS_ACCESS_KEY_ID: 'local', AWS_SECRET_ACCESS_KEY: 'local',
  TABLE_NAME: 'local-table', WAIT_TABLE_NAME: 'local-waits', RECORD_BUCKET: 'local-records', ARTIFACT_BUCKET: 'local-artifacts',
  RP_ID: 'localhost', APP_ORIGIN: ORIGIN, REPO, USER_POOL_ID: 'local-pool',
  WORK_FLOW: 'work', ADOPT_FLOW: 'adopt', MERGE_FLOW: 'merge', RELEASE_FLOW: 'release',
  COGNITO_ISSUER: `${ORIGIN}/cognito`, PASSKEY_CLIENT_ID: CLIENT.passkey,
  IDP_ISSUER: `${ORIGIN}/idp`, MCP_AUDIENCE: 'gekko15-mcp',
  CONVERSATION_RUNTIME_PARAM: '/gekko15/agents/conversation/runtime-arn', REPORT_RUNTIME_PARAM: '/gekko15/agents/report/runtime-arn',
  JOB_FUNCTION: 'local-job',
});
delete process.env.AWS_PROFILE;

// --- 鍵（起こすたびに作る。手元の外には出さない） ---
const cognitoKey = await generateKeyPair('RS256');
const stsKey = await generateKeyPair('RS256');
const idpKey = await generateKeyPair('ES256');
const jwk = async (k: CryptoKey, kid: string, alg: string) => ({ ...(await exportJWK(k)), kid, alg, use: 'sig' });
const cognitoJwks = { keys: [await jwk(cognitoKey.publicKey, 'cog-local', 'RS256')] };
const stsJwks = { keys: [await jwk(stsKey.publicKey, 'sts-local', 'RS256')] };
const idpJwks = { keys: [await jwk(idpKey.publicKey, 'idp-local', 'ES256')] };

async function mintHuman(user: string, clientId: string): Promise<string> {
  return new SignJWT({ username: user, 'cognito:groups': USERS[user], token_use: 'access', client_id: clientId })
    .setProtectedHeader({ alg: 'RS256', kid: 'cog-local' }).setIssuer(`${ORIGIN}/cognito`).setSubject(`uuid-${user}`)
    .setIssuedAt().setExpirationTime('1h').sign(cognitoKey.privateKey);
}

// --- 流れの代わり。署名を確かめるサービスが起こし、承認で再開する。作業、採用、マージ、リリースの結果を記録に書く ---
const waits = new Map<string, { flow: string; ticketId: string }>();
let runningVersion: string | undefined;
const later = (f: () => Promise<void>, ms = 200) => setTimeout(() => f().catch((e) => console.error(JSON.stringify({ msg: 'local flow failed', error: (e as Error).message }))), ms);

// GitHub の公開の API の代わり（main の先頭と、2 つのコミットの差分）
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('https://api.github.com/')) {
    const p = new URL(url).pathname;
    const reply = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
    if (p === `/repos/${REPO}/commits/main`) return reply({ sha: MAIN });
    const cmp = /^\/repos\/[^/]+\/[^/]+\/compare\/([0-9a-f]+)\.\.\.([0-9a-f]+)$/.exec(p);
    if (cmp) return reply({ files: [{ filename: 'src/loans.js', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-const MAX_DAYS = 7;\n+const MAX_DAYS = 14;' }] });
    return new Response('{"message":"Not Found"}', { status: 404 });
  }
  return realFetch(input, init);
}) as typeof fetch;

install({
  async startFlow(flow, input) {
    const { ticketId } = input;
    if (flow === 'adopt') {
      later(() => adopt(ticketId));
      return;
    }
    const taskToken = `local-${randomBytes(8).toString('hex')}`;
    waits.set(taskToken, { flow, ticketId });
    // 流れは、承認を待つ前に、署名を確かめるサービスにタスクトークンを預ける
    later(async () => {
      await signature.handler({ park: true, ticketId, taskToken });
    }, 50);
  },
  async taskSuccess(token) {
    const w = waits.get(token);
    if (!w) throw Object.assign(new Error('知らないタスクトークン'), { name: 'TaskDoesNotExist' });
    waits.delete(token);
    later(() => resume(w.flow, w.ticketId), 300);
  },
  invokeLambda(fn, payload) {
    if (fn !== 'local-job') throw new Error(`知らない Lambda: ${fn}`);
    later(() => jobFn.handler(payload), 50);
  },
  invokeRuntime: (arn, payload, accept) => ai(arn, payload, accept),
  parameter: (name) => ({
    [process.env.CONVERSATION_RUNTIME_PARAM!]: RUNTIME.conversation,
    [process.env.REPORT_RUNTIME_PARAM!]: RUNTIME.report,
  } as Record<string, string>)[name],
});

// 本物の入口と部品（環境と差し替えの後に読む）
const store = await import('../lib/store.ts');
const api = await import('../functions/api.ts');
const signature = await import('../functions/signature.ts');
const chat = await import('../functions/chat.ts');
const mcp = await import('../functions/mcp.ts');
const jobFn = await import('../functions/job.ts');
const { audit } = await import('../lib/audit.ts');
const { createChallenge, verifyLogin, preAuthRefusal } = await import('../lib/login-passkey.ts');

const ai = fakeAi({
  idp: {
    issuer: `${ORIGIN}/idp`, signingKey: idpKey.privateKey, keyId: 'idp-local', ownJwks: createLocalJWKSet(idpJwks),
    svid: { jwks: createLocalJWKSet(stsJwks), issuer: 'https://sts.local', audience: 'gekko15-idp' },
    human: { jwks: createLocalJWKSet(cognitoJwks), issuer: `${ORIGIN}/cognito`, clientId: CLIENT.passkey },
    registry: [{ spiffeId: SPIFFE.conversation, agent: 'conversation', role: 'conversation' }, { spiffeId: SPIFFE.report, agent: 'report', role: 'report' }],
    getApproval: store.getApproval,
    getTicket: async (id) => {
      const t = await store.getTicket(id);
      return t && { type: t.type, state: t.state, createdBy: t.createdBy };
    },
    getJob: async (id) => {
      try {
        const j = await store.getJob(id);
        return j && { id: j.id, kind: j.kind, target: j.target, requester: j.requester, status: j.status };
      } catch {
        return undefined;
      }
    },
    mcpAudience: 'gekko15-mcp',
  },
  sts: { key: stsKey.privateKey, kid: 'sts-local', issuer: 'https://sts.local', audience: 'gekko15-idp' },
  agents: SPIFFE,
  mcp: mcp.handler as any,
  pace: PACE,
  realMcpUrl: process.env.LOCAL_AI === 'claude' ? `${ORIGIN}/mcp` : undefined,
});

/** 状態が from になるまで待つ（署名を確かめるサービスは、流れを再開してから状態を書く）。 */
async function waitState(id: string, state: string) {
  for (let i = 0; i < 50; i++) {
    const t = await store.getTicket(id);
    if (t?.state === state) return t;
    await new Promise((ok) => setTimeout(ok, 100));
  }
  throw new Error(`${id} が ${state} にならない`);
}

async function resume(flow: string, ticketId: string) {
  const t: any = await waitState(ticketId, 'approved');
  const at = new Date().toISOString();
  if (flow === 'work') {
    // bundle、作業の AI、テスト、結果を置く（本物は CodeBuild と作業の Runtime と MCP の put_result）
    t.bundle = { key: `bundles/${t.id}.bundle`, sha256: sha(`bundle-${t.id}`), buildId: `local-bundle-${t.id}` };
    const diff = await store.putRecord('RECORD_BUCKET', 'diffs', 'diff --git a/src/loans.js b/src/loans.js\n-const MAX_DAYS = 7;\n+const MAX_DAYS = 14;\n');
    const report = await store.putRecord('RECORD_BUCKET', 'reports', '# 作業の報告\n\n## 変えたこと\n- `src/loans.js`: 上限の定数を **14** にした\n  - 10 日と 15 日の境目の試験を足した\n\n## テストの結果\n| 試験 | 結果 |\n|---|---|\n| 10 日 | 201 |\n| 15 日 | 400 |\n\n<script>window.__injected = true</script>\n');
    t.result = { diffKey: diff.key, diffSha256: diff.sha256, reportKey: report.key, at };
    await store.putBuildIndex({ ticketId: t.id, buildId: `local-test-${t.id}`, purpose: 'test', status: 'SUCCEEDED', at } as any);
    t.state = 'review';
    t.updatedAt = at;
    await store.putTicket(t, 'approved');
  } else if (flow === 'merge') {
    const commit = sha(`merge-${t.id}`);
    t.merge = { commit, branch: `gekko/merge/${t.id.toLowerCase()}`, buildId: `local-merge-${t.id}`, mainBefore: t.content.base };
    t.state = 'done';
    t.updatedAt = at;
    await store.putTicket(t, 'approved');
    await store.putRecord('RECORD_BUCKET', 'merges', { ticketId: t.id, ...t.merge });
    // マージのテストのビルドと、ランナーの結果（本物は CodeBuild が成果物のバケットの results/ に置く）
    const mr = await store.putRecord('ARTIFACT_BUCKET', 'results', { mode: 'merge-test', passed: true, exitCode: 0, command: 'scripts/test.sh', tail: 'tests 12 / pass 12 / fail 0' });
    await store.putBuildIndex({ ticketId: t.id, buildId: t.merge.buildId, purpose: 'merge-test', status: 'SUCCEEDED', resultKey: mr.key, at } as any);
  } else if (flow === 'release') {
    t.release = { buildId: `local-release-${t.id}`, runningVersion: t.content.commit, at };
    t.state = 'done';
    t.updatedAt = at;
    await store.putTicket(t, 'approved');
    await store.putRecord('RECORD_BUCKET', 'releases', { ticketId: t.id, commit: t.content.commit, result: { passed: true, runningVersion: t.content.commit } });
    const rr = await store.putRecord('ARTIFACT_BUCKET', 'results', {
      mode: 'deploy', passed: true, exitCode: 0, commit: t.content.commit, runningVersion: t.content.commit, tail: t.content.commit,
      steps: [{ step: 'deploy', command: 'scripts/deploy.sh', exitCode: 0, tail: 'デプロイした' }, { step: 'verify', command: 'scripts/smoke.sh', exitCode: 0, tail: '[合格] 動いているコミット\n[合格] 貸す' }],
    });
    await store.putBuildIndex({ ticketId: t.id, buildId: t.release.buildId, purpose: 'deploy', status: 'SUCCEEDED', resultKey: rr.key, at } as any);
    runningVersion = t.content.commit;
  }
  console.log(JSON.stringify({ msg: 'local flow done', flow, ticketId }));
}

/** 採用の流れの代わり: 系列のブランチにコミットを作る（本物は CodeBuild と GitHub App）。 */
async function adopt(ticketId: string) {
  const t: any = await waitState(ticketId, 'adopting');
  const series = await store.getSeries(t.content.series);
  if (!series) throw new Error('系列がない');
  const commit = sha(`adopt-${t.id}-${t.result.diffSha256}`);
  series.lastAdopted = commit;
  await store.putSeries(series);
  t.adoption = { commit, branch: series.branch, buildId: `local-adopt-${t.id}` };
  t.state = 'adopted';
  t.updatedAt = new Date().toISOString();
  await store.putTicket(t, 'adopting');
  await store.putRecord('RECORD_BUCKET', 'adoptions', { ticketId: t.id, commit, branch: series.branch, diffSha256: t.result.diffSha256 });
  console.log(JSON.stringify({ msg: 'local flow done', flow: 'adopt', ticketId }));
}

// --- Cognito の代わり ---
const sessions = new Map<string, { user: string; challenge: string; tries: number }>();
async function cognitoApi(target: string, b: any): Promise<[number, unknown]> {
  const op = target.replace('AWSCognitoIdentityProviderService.', '');
  if (op === 'InitiateAuth') {
    const user = String(b.AuthParameters?.USERNAME ?? '');
    if (b.ClientId !== CLIENT.passkey || !USERS[user]) return [400, { __type: 'NotAuthorizedException', message: 'Incorrect username or password.' }];
    const ids = (await store.listPasskeys(user)).map((p: any) => p.credentialId);
    const c = createChallenge(ids);
    const session = randomBytes(16).toString('hex');
    sessions.set(session, { user, challenge: c.privateChallengeParameters.challenge, tries: 0 });
    return [200, { ChallengeName: 'CUSTOM_CHALLENGE', Session: session, ChallengeParameters: { ...c.publicChallengeParameters, USERNAME: user } }];
  }
  if (op === 'RespondToAuthChallenge') {
    const s = sessions.get(String(b.Session));
    if (!s || b.ClientId !== CLIENT.passkey) return [400, { __type: 'NotAuthorizedException', message: 'Invalid session' }];
    sessions.delete(String(b.Session));
    const bad = await verifyLogin(s.user, s.challenge, String(b.ChallengeResponses?.ANSWER ?? ''), {
      rpId: 'localhost', origin: ORIGIN, publicKeyOf: (u, id) => store.getPasskey(u, id) as any,
    });
    if (bad) return [400, { __type: 'NotAuthorizedException', message: `passkey を確かめられない: ${bad}` }];
    return [200, { AuthenticationResult: { AccessToken: await mintHuman(s.user, CLIENT.passkey), ExpiresIn: 3600, TokenType: 'Bearer' } }];
  }
  return [400, { __type: 'InvalidAction', message: `手元の Cognito にない操作: ${op}` }];
}

const codes = new Map<string, string>();
const loginPage = (q: URLSearchParams, error = '') => `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><title>手元のログイン</title></head><body>
<h1>手元のログイン（Cognito の管理されたログインの代わり）</h1>${error ? `<p id="error">${error}</p>` : ''}
<form method="post" action="/hosted/login">
<input type="hidden" name="redirect_uri" value="${q.get('redirect_uri') ?? ''}"><input type="hidden" name="state" value="${q.get('state') ?? ''}">
<label>利用者名 <input name="username" id="username"></label> <label>パスワード <input name="password" id="password" type="password"></label>
<button type="submit" id="signin">ログイン</button></form></body></html>`;

// --- HTTP ---
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.md': 'text/markdown; charset=utf-8' };
const readBody = async (rq: http.IncomingMessage) => {
  let s = '';
  for await (const c of rq) s += c;
  return s;
};
const send = (rs: http.ServerResponse, status: number, body: string, type = 'application/json') => {
  rs.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  rs.end(body);
};

/** アプリの API のオーソライザーの代わり: Cognito のトークンを確かめ、クレームをイベントに入れる。 */
async function apiEvent(rq: http.IncomingMessage, url: URL, raw: string): Promise<any> {
  const token = String(rq.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  let claims: Record<string, string> | undefined;
  try {
    const { payload } = await jwtVerify(token, createLocalJWKSet(cognitoJwks), { issuer: `${ORIGIN}/cognito` });
    claims = { username: String(payload.username), client_id: String(payload.client_id), 'cognito:groups': `[${((payload['cognito:groups'] as string[]) ?? []).join(' ')}]` };
  } catch {
    claims = undefined;
  }
  return {
    rawPath: url.pathname, pathParameters: { id: /^\/api\/tickets\/([A-Z]-\d+)/.exec(url.pathname)?.[1] },
    requestContext: { http: { method: rq.method!, path: url.pathname }, ...(claims ? { authorizer: { jwt: { claims } } } : {}) },
    headers: Object.fromEntries(Object.entries(rq.headers).map(([k, v]) => [k, String(v)])), body: raw || undefined, authorized: !!claims,
  };
}

const server = http.createServer(async (rq, rs) => {
  const url = new URL(rq.url!, ORIGIN);
  const p = url.pathname;
  try {
    if (p.startsWith('/api/')) {
      const e = await apiEvent(rq, url, await readBody(rq));
      if (!e.authorized) return send(rs, 401, JSON.stringify({ message: 'Unauthorized' }));
      const fn = /^\/api\/tickets\/[A-Z]-\d+\/(challenge|sign)$/.test(p) ? signature.handler : api.handler;
      const r: any = await fn(e);
      rs.writeHead(r.statusCode, r.headers);
      return rs.end(r.body);
    }
    if (p === '/chat') {
      const raw = await readBody(rq);
      let head = false;
      const stream: any = {
        write(chunk: string) {
          if (!head) {
            rs.writeHead(stream.meta?.statusCode ?? 200, stream.meta?.headers ?? {});
            head = true;
          }
          if (!rs.destroyed) rs.write(chunk);
          return true;
        },
        end() {
          if (!head) rs.writeHead(stream.meta?.statusCode ?? 200, stream.meta?.headers ?? {});
          rs.end();
        },
      };
      await (chat.handler as any)({ rawPath: '/', requestContext: { http: { method: rq.method, path: '/' } }, headers: Object.fromEntries(Object.entries(rq.headers).map(([k, v]) => [k, String(v)])), body: raw }, stream);
      return;
    }
    if (p === '/cognito-idp/' && rq.method === 'POST') {
      const [status, out] = await cognitoApi(String(rq.headers['x-amz-target']), JSON.parse(await readBody(rq)));
      return send(rs, status, JSON.stringify(out), 'application/x-amz-json-1.1');
    }
    if (p === '/hosted/oauth2/authorize') return send(rs, 200, loginPage(url.searchParams), 'text/html; charset=utf-8');
    if (p === '/hosted/login' && rq.method === 'POST') {
      const f = new URLSearchParams(await readBody(rq));
      const user = f.get('username') ?? '';
      if (!USERS[user] || f.get('password') !== PASSWORD) return send(rs, 200, loginPage(f, '利用者名かパスワードが違う'), 'text/html; charset=utf-8');
      const refusal = preAuthRefusal(false, (await store.listPasskeys(user)).length);
      if (refusal) return send(rs, 200, loginPage(f, refusal), 'text/html; charset=utf-8');
      const code = randomBytes(12).toString('hex');
      codes.set(code, user);
      rs.writeHead(302, { location: `${f.get('redirect_uri')}?${new URLSearchParams({ code, state: f.get('state') ?? '' })}` });
      return rs.end();
    }
    if (p === '/hosted/oauth2/token' && rq.method === 'POST') {
      const f = new URLSearchParams(await readBody(rq));
      const user = codes.get(f.get('code') ?? '');
      codes.delete(f.get('code') ?? '');
      if (!user) return send(rs, 400, JSON.stringify({ error: 'invalid_grant' }));
      return send(rs, 200, JSON.stringify({ access_token: await mintHuman(user, CLIENT.enroll), expires_in: 3600, token_type: 'Bearer' }));
    }
    if (p === '/hosted/logout') {
      rs.writeHead(302, { location: url.searchParams.get('logout_uri') ?? '/' });
      return rs.end();
    }
    // MCP サーバー（本物の Claude Code で動かすとき、手元の claude がここを呼ぶ）
    if (p === '/mcp') {
      const r: any = await mcp.handler({ rawPath: '/mcp', requestContext: { http: { method: rq.method!, path: '/mcp' } }, headers: Object.fromEntries(Object.entries(rq.headers).map(([k, v]) => [k, String(v)])), body: await readBody(rq) } as any);
      rs.writeHead(r.statusCode, r.headers);
      return rs.end(r.body);
    }
    // AI の振る舞いの試し（local/try-ai.mjs）の道具。手元だけで使い、passkey と署名を通さない。本物のスタックにはない
    if (p === '/local/login' && rq.method === 'POST') {
      const { user } = JSON.parse(await readBody(rq));
      if (!USERS[user]) return send(rs, 400, JSON.stringify({ error: '知らない利用者' }));
      return send(rs, 200, JSON.stringify({ access: await mintHuman(user, CLIENT.passkey) }));
    }
    if (p === '/local/seed-work' && rq.method === 'POST') {
      // 変更チケットを、署名を通さずに起票した扱いにし、作業チケットに束ねる（計画の仕事が積まれる）
      const { changeId, user } = JSON.parse(await readBody(rq));
      const t: any = await store.getTicket(changeId);
      const { contentHash } = await import('../lib/hash.ts');
      const at = new Date().toISOString();
      const hash = contentHash(t.content);
      const documentKey = (await store.putRecord('RECORD_BUCKET', 'documents', { ticketId: t.id, type: t.type, content: t.content })).key;
      // 署名の索引の形だけを置く（署名の本体はない。監査を流すと、ここは食い違いになる）
      await store.putSignatureIndex({ ticketId: t.id, seq: 1, kind: 'file', signer: user, target: 'local-seed', contentHash: hash, answers: {}, recordKey: 'local-seed', documentKey, at });
      t.filed = { version: 1, contentHash: hash, documentKey, signer: user, at };
      t.state = 'open';
      await store.putTicket(t, 'draft');
      const { bundleIntoWork } = await import('../lib/bundle-work.ts');
      return send(rs, 201, JSON.stringify(await bundleIntoWork({ user, changeIds: [changeId] })));
    }
    if (p === '/idp/jwks') return send(rs, 200, JSON.stringify(idpJwks));
    if (p === '/cognito/.well-known/jwks.json') return send(rs, 200, JSON.stringify(cognitoJwks));
    if (p.startsWith('/raw/')) return send(rs, 200, '# sample-api の決まり\n\n- 変更には境目の試験を足す。\n- 推論のトークンを書かない。\n', 'text/plain; charset=utf-8');
    if (p === '/local/audit') {
      if (!runningVersion) return send(rs, 409, JSON.stringify({ error: 'まだリリースしていない' }));
      const r = await audit({
        rpId: 'localhost', origin: ORIGIN, listTickets: store.listTickets, listSignatures: store.listSignatures, getSeries: store.getSeries,
        getPasskey: (u, id) => store.getPasskey(u, id, { includeRevoked: true }) as any,
        getRecord: async (key) => {
          try {
            return await store.getObjectText('RECORD_BUCKET', key);
          } catch {
            return undefined;
          }
        },
      }, runningVersion);
      return send(rs, 200, JSON.stringify(r));
    }
    if (p === '/local/state') return send(rs, 200, JSON.stringify({ items: table.size, runningVersion }));
    if (p === '/config.json') {
      return send(rs, 200, JSON.stringify({
        apiUrl: ORIGIN, chatUrl: `${ORIGIN}/chat`, clientId: CLIENT.enroll, passkeyClientId: CLIENT.passkey, loginDomain: `${ORIGIN}/hosted`,
        region: 'local', cognitoEndpoint: `${ORIGIN}/cognito-idp/`, repo: REPO, rawBase: `${ORIGIN}/raw`,
      }));
    }
    if (p === '/agent/work.md') return send(rs, 200, fs.readFileSync(path.join(ROOT, 'agent/instructions/work.md'), 'utf8'), MIME['.md']);
    if (p === '/agent/manifest.json') return send(rs, 200, JSON.stringify(AGENT_MANIFEST));
    const file = path.join(ROOT, 'web', p === '/' ? 'index.html' : path.normalize(p).replace(/^\/+/, ''));
    if (!file.startsWith(path.join(ROOT, 'web')) || !fs.existsSync(file)) return send(rs, 404, JSON.stringify({ error: 'not found' }));
    return send(rs, 200, fs.readFileSync(file, 'utf8'), MIME[path.extname(file)] ?? 'application/octet-stream');
  } catch (e) {
    console.error(JSON.stringify({ msg: 'local server error', path: p, error: (e as Error).stack?.slice(0, 600) }));
    if (!rs.headersSent) send(rs, 500, JSON.stringify({ error: (e as Error).message }));
    else rs.end();
  }
});
server.listen(PORT, '127.0.0.1', () => console.log(JSON.stringify({ msg: 'local server', url: ORIGIN, users: Object.keys(USERS), pace: PACE })));
