// 画面の確かめ（段階 4b-6、計画の 7 節）。中核のスタックをデプロイした後に流す。パスワードは要らない。
//   1. 配信の URL で、画面のファイルと config.json が取れ、config.json の値がスタックの出力と一致する。
//      承認の前に読む、作業のエージェントの指示とバージョンの中身（R-47）も配られている
//   2. トークンなしの会話と結果の読み出しを、アプリの API が拒む（401）。チャットの関数 URL も、トークンなしを拒む（401）
//   3. ブラウザーが画面の origin からアプリの API とチャットの関数 URL を呼べる（CORS の事前の問い合わせ）
//   4. 管理されたログインの入口が、画面の戻り先と PKCE を受け付ける
//   5. トークンの端点が、画面の origin からのコードの交換を許す（CORS）。外れると、ログインの直後に画面が止まる
//   6. passkey でのログイン: ユーザープールの API が画面の origin からの呼び出しを許す（CORS）。4 つのトリガーが
//      同じ Lambda に付く。passkey のクライアントはカスタムの認証だけを許し、登録のクライアントは許さない
//   7. 経路ごとのオーソライザー: 登録のクライアントのトークンは、/me と passkey の登録の 3 つの経路にしか通らない（R-94）
// passkey の登録と、passkey でのログインは、ブラウザーで alice と bob が行う（app/README.md）。
// 使い方: node scripts/check-web.mjs
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const REGION = 'ap-northeast-1';
const aws = (...args) => JSON.parse(execFileSync('aws', [...args, '--region', REGION, '--output', 'json'], { encoding: 'utf8', maxBuffer: 32 << 20 }) || 'null');
const out = Object.fromEntries(aws('cloudformation', 'describe-stacks', '--stack-name', 'Gekko15Core').Stacks[0].Outputs.map((o) => [o.OutputKey, o.OutputValue]));
let failed = 0;
const check = (name, ok, got) => {
  if (!ok) failed++;
  console.log(`[${ok ? '合格' : '不合格'}] ${name}${got === undefined ? '' : `: ${JSON.stringify(got)}`}`);
};
const origin = out.AppOrigin;

// 1. 画面と設定
for (const f of ['', 'app.js', 'style.css']) {
  const r = await fetch(`${origin}/${f}`);
  check(`画面の ${f || 'index.html'} が取れる`, r.status === 200, r.status);
}
const cfg = await (await fetch(`${origin}/config.json`, { cache: 'no-store' })).json().catch(() => ({}));
check('config.json の値がスタックの出力と一致する', cfg.apiUrl === out.ApiUrl && cfg.chatUrl === out.ChatUrl && cfg.clientId === out.UserPoolClientId && cfg.loginDomain === out.LoginDomain && cfg.passkeyClientId === out.PasskeyClientId && cfg.region === REGION && /^[^/]+\/[^/]+$/.test(cfg.repo ?? ''), Object.keys(cfg));
// 承認の前に読む、作業のエージェントの指示とバージョンの中身（R-47）。イメージに入れた指示と同じものが配られている
const served = await (await fetch(`${origin}/agent/work.md`, { cache: 'no-store' })).text().catch(() => '');
const manifest = await (await fetch(`${origin}/agent/manifest.json`, { cache: 'no-store' })).json().catch(() => ({}));
check('画面から、作業のエージェントの指示とバージョンの中身を読める（R-47）', served === readFileSync(new URL('../agent/instructions/work.md', import.meta.url), 'utf8') && Array.isArray(manifest.tools), { chars: served.length, tools: manifest.tools?.length });

// 2. トークンなしの拒否
for (const [method, path] of [['GET', '/api/conversation'], ['POST', '/api/conversation/wrong'], ['GET', '/api/tickets/W-1/result']]) {
  const r = await fetch(`${out.ApiUrl}${path}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'POST' ? '{"message":"x"}' : undefined });
  check(`トークンなしの ${method} ${path} を拒む`, r.status === 401, r.status);
}

{
  const r = await fetch(out.ChatUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"topic":"conv","message":"x"}' });
  check('トークンなしのチャットを、チャットの関数 URL が拒む', r.status === 401, r.status);
}

// 3. アプリの API とチャットの CORS
{
  const r = await fetch(out.ChatUrl, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' } });
  check('チャットの関数 URL が、画面の origin からの呼び出しを許す', r.headers.get('access-control-allow-origin') === origin, { status: r.status, allow: r.headers.get('access-control-allow-origin') });
}
const pre = await fetch(`${out.ApiUrl}/api/me`, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' } });
check('アプリの API が、画面の origin からの呼び出しを許す', pre.headers.get('access-control-allow-origin') === origin, { status: pre.status, allow: pre.headers.get('access-control-allow-origin') });

// 4. ログインの入口（戻り先が登録と合わないと、エラーのページか、エラーつきの戻りになる）
const verifier = randomBytes(32).toString('base64url');
const q = new URLSearchParams({
  response_type: 'code', client_id: out.UserPoolClientId, redirect_uri: `${origin}/`, scope: 'openid profile',
  code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), state: 'check',
});
const login = await fetch(`${out.LoginDomain}/oauth2/authorize?${q}`, { redirect: 'manual' });
const loc = login.headers.get('location') ?? '';
check('ログインの入口が、画面の戻り先と PKCE を受け付ける', (login.status === 302 || login.status === 200) && !/error=/.test(loc) && !loc.startsWith(origin), { status: login.status, to: loc.replace(/\?.*/, '') });

// 5. トークンの端点の CORS
const tpre = await fetch(`${out.LoginDomain}/oauth2/token`, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } });
const tallow = tpre.headers.get('access-control-allow-origin');
check('トークンの端点が、画面の origin からのコードの交換を許す', tallow === origin || tallow === '*', { status: tpre.status, allow: tallow });

// 6. passkey でのログイン（Cognito のカスタムの認証）
const cpre = await fetch(`https://cognito-idp.${REGION}.amazonaws.com/`, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,x-amz-target' } });
const callow = cpre.headers.get('access-control-allow-origin');
check('ユーザープールの API が、画面の origin からの呼び出しを許す', callow === origin || callow === '*', { status: cpre.status, allow: callow });
const pool = aws('cognito-idp', 'describe-user-pool', '--user-pool-id', out.UserPoolId).UserPool;
const lc = pool.LambdaConfig ?? {};
const triggers = [lc.PreAuthentication, lc.DefineAuthChallenge, lc.CreateAuthChallenge, lc.VerifyAuthChallengeResponse];
check('認証の前とカスタムの認証の 4 つのトリガーが、同じ Lambda に付いている', triggers.every((a) => a && a === triggers[0]) && /LoginPasskey/.test(triggers[0]), triggers.map((a) => a?.split(':').pop()));
const factors = pool.Policies?.SignInPolicy?.AllowedFirstAuthFactors ?? [];
check('管理されたログインはパスワードだけ（passkey はアプリが持つ 1 つ）', factors.length === 1 && factors[0] === 'PASSWORD', factors);
const clientOf = (id) => aws('cognito-idp', 'describe-user-pool-client', '--user-pool-id', out.UserPoolId, '--client-id', id).UserPoolClient;
const pk = clientOf(out.PasskeyClientId);
const pkFlows = [...(pk.ExplicitAuthFlows ?? [])].sort();
check('passkey のクライアントは、カスタムの認証と更新だけを許し、OAuth を持たない',
  JSON.stringify(pkFlows) === JSON.stringify(['ALLOW_CUSTOM_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH']) && !(pk.AllowedOAuthFlows ?? []).length, { flows: pkFlows, oauth: pk.AllowedOAuthFlows });
const enrollFlows = clientOf(out.UserPoolClientId).ExplicitAuthFlows ?? [];
check('登録のクライアントは、カスタムの認証を許さない', !enrollFlows.includes('ALLOW_CUSTOM_AUTH'), enrollFlows);

// 7. 経路ごとのオーソライザー
const apiId = new URL(out.ApiUrl).hostname.split('.')[0];
const authz = Object.fromEntries(aws('apigatewayv2', 'get-authorizers', '--api-id', apiId).Items.map((a) => [a.AuthorizerId, a.JwtConfiguration?.Audience ?? []]));
const ENROLL_ROUTES = ['GET /api/me', 'POST /api/passkeys/options', 'POST /api/passkeys'];
const wrong = aws('apigatewayv2', 'get-routes', '--api-id', apiId).Items.filter((r) => r.RouteKey.includes(' /api/')).filter((r) => {
  const aud = authz[r.AuthorizerId] ?? [];
  const expected = ENROLL_ROUTES.includes(r.RouteKey) ? [out.UserPoolClientId, out.PasskeyClientId] : [out.PasskeyClientId];
  return aud.length !== expected.length || !expected.every((c) => aud.includes(c));
}).map((r) => r.RouteKey);
check('登録のクライアントのトークンは /me と passkey の登録にだけ通り、ほかの /api の経路は passkey のトークンだけを受ける', wrong.length === 0, wrong);

console.log(failed ? `\n不合格 ${failed} 件` : '\nすべて合格');
process.exit(failed ? 1 : 0);
