// 段階 4b-6 の確かめ（計画の 7 節）。中核のスタックをデプロイした後に流す。パスワードは要らない。
//   1. 配信の URL で、画面のファイルと config.json が取れ、config.json の値がスタックの出力と一致する
//   2. トークンなしの会話と結果の読み出しを、アプリの API が拒む（401）
//   3. ブラウザーが画面の origin からアプリの API を呼べる（CORS の事前の問い合わせ）
//   4. 管理されたログインの入口が、画面の戻り先と PKCE を受け付ける
//   5. トークンの端点が、画面の origin からのコードの交換を許す（CORS）。外れると、ログインの直後に画面が止まる
// ログインと署名の passkey の登録は、ブラウザーで alice と bob が行う（app/README.md）。
// 使い方: node scripts/check-web.mjs
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';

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
check('config.json の値がスタックの出力と一致する', cfg.apiUrl === out.ApiUrl && cfg.clientId === out.UserPoolClientId && cfg.loginDomain === out.LoginDomain, Object.keys(cfg));

// 2. トークンなしの拒否
for (const [method, path] of [['GET', '/api/conversation'], ['POST', '/api/conversation'], ['GET', '/api/tickets/W-1/result']]) {
  const r = await fetch(`${out.ApiUrl}${path}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'POST' ? '{"message":"x"}' : undefined });
  check(`トークンなしの ${method} ${path} を拒む`, r.status === 401, r.status);
}

// 3. アプリの API の CORS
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

console.log(failed ? `\n不合格 ${failed} 件` : '\nすべて合格');
process.exit(failed ? 1 : 0);
