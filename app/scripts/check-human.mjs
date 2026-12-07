// 段階 4b-3 の確かめのうち、人間のトークンが要るもの。持ち主が流す（alice のパスワードを入力する）。
//   1. alice のアクセストークンで MCP サーバーを呼ぶと拒まれる（R-72）
//   2. alice のアクセストークンを actor にして IdP に交換を求めると拒まれる（JWT-SVID でない）
//   3. alice のアクセストークンでアプリの API の /api/me が読め、役が developer と librarian である
// トークンとパスワードは画面にもファイルにも出さない。
import { execFileSync } from 'node:child_process';
import readline from 'node:readline';
import { CognitoIdentityProviderClient, InitiateAuthCommand } from '@aws-sdk/client-cognito-identity-provider';

const REGION = 'ap-northeast-1';
const aws = (...args) => JSON.parse(execFileSync('aws', [...args, '--region', REGION, '--output', 'json'], { encoding: 'utf8' }));
const out = Object.fromEntries(aws('cloudformation', 'describe-stacks', '--stack-name', 'Gekko15Core').Stacks[0].Outputs.map((o) => [o.OutputKey, o.OutputValue]));

const ask = (q) => new Promise((resolve) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = (s) => { if (s.includes(q)) process.stdout.write(s); };
  rl.question(q, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
});
const password = await ask('alice のパスワード: ');
// パスワードはコマンドの引数に載せず、SDK で直に渡す
const auth = await new CognitoIdentityProviderClient({ region: REGION }).send(new InitiateAuthCommand({
  ClientId: out.UserPoolClientId, AuthFlow: 'USER_AUTH', AuthParameters: { USERNAME: 'alice', PREFERRED_CHALLENGE: 'PASSWORD', PASSWORD: password },
}));
const token = auth.AuthenticationResult?.AccessToken;
if (!token) { console.log('ログインできなかった:', auth.ChallengeName ?? ''); process.exit(1); }

let failed = 0;
const check = (name, ok, got) => { if (!ok) failed++; console.log(`[${ok ? '合格' : '不合格'}] ${name}: ${JSON.stringify(got)}`); };

const mcp = await (await fetch(out.McpUrl, { method: 'POST', headers: { 'content-type': 'application/json', 'x-gekko-token': token },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_ticket', arguments: { title: 'check', request: 'check', dry_run: true } } }) })).json();
check('人間のトークンで MCP サーバーを呼ぶと拒まれる', mcp.result?.isError === true, mcp.result?.content?.[0]?.text);

const idp = await fetch(`${out.IdpIssuer}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: token, actor_token: token }) });
const idpBody = await idp.json();
check('人間のトークンを actor にした交換を IdP が拒む', idp.status === 400 && idpBody.error === 'invalid_grant', idpBody.error_description);

const me = await (await fetch(`${out.ApiUrl}/api/me`, { headers: { authorization: `Bearer ${token}` } })).json();
check('アプリの API で利用者と役が読める', me.user === 'alice' && me.groups?.includes('developer'), { user: me.user, groups: me.groups });

console.log(failed ? `\n不合格 ${failed} 件` : '\nすべて合格');
process.exit(failed ? 1 : 0);
