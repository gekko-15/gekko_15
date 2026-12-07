// passkey の登録のリセット（R-95）。端末をなくしたか、端末の passkey を消して、ログインも署名もできなくなった人に使う。持ち主が流す。
//   1. その人の passkey を一覧で見せ、確かめてから、有効なものをすべて失効させる。記録は消さない
//      （過去の署名は、監査が記録の公開鍵で確かめ直す。scripts/audit.ts）。失効した passkey は、ログインと新しい署名に使えない
//   2. 登録のためのパスワードを入れる。その人は「パスワードでログイン」で入り、passkey を登録し直す。
//      passkey を登録した後は、このパスワードではログインできない（R-95）ので、変更は求めない
// パスワードは画面に出さずに入力し、コマンドの引数にもファイルにも載せず、SDK で直に渡す。
// 使い方（app/ で）: node scripts/reset-passkeys.mjs <利用者>
import { execFileSync } from 'node:child_process';
import readline from 'node:readline';
import { AdminGetUserCommand, AdminSetUserPasswordCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';

const REGION = 'ap-northeast-1';
const user = process.argv[2];
if (!user) {
  console.log('使い方: node scripts/reset-passkeys.mjs <利用者>');
  process.exit(1);
}
const out = Object.fromEntries(JSON.parse(execFileSync('aws', ['cloudformation', 'describe-stacks', '--region', REGION, '--stack-name', 'Gekko15Core', '--output', 'json'], { encoding: 'utf8' }))
  .Stacks[0].Outputs.map((o) => [o.OutputKey, o.OutputValue]));
process.env.AWS_REGION = REGION;
process.env.TABLE_NAME = out.TableName;
const { listAllPasskeys, revokePasskeys } = await import('../lib/store.ts');
const cognito = new CognitoIdentityProviderClient({ region: REGION });

const ask = (q, hidden = false) => new Promise((resolve) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) rl._writeToOutput = (s) => { if (s.includes(q)) process.stdout.write(s); };
  rl.question(q, (a) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(a.trim()); });
});

await cognito.send(new AdminGetUserCommand({ UserPoolId: out.UserPoolId, Username: user })); // いなければ UserNotFoundException で止まる
const all = await listAllPasskeys(user);
console.log(`${user} の passkey（${all.length} 件）`);
for (const p of all) console.log(`  ${p.credentialId.slice(0, 16)}…  登録 ${p.createdAt}  ${p.revokedAt ? `失効 ${p.revokedAt}` : '有効'}`);
const active = all.filter((p) => !p.revokedAt).length;
if ((await ask(`有効な ${active} 件を失効させ、仮のパスワードを入れる。よければ yes: `)) !== 'yes') {
  console.log('何もしなかった');
  process.exit(0);
}

console.log(`失効させた: ${await revokePasskeys(user)} 件`);
for (;;) {
  const password = await ask(`${user} の仮のパスワード（8 文字以上、大小の英字、数字、記号）: `, true);
  try {
    // Permanent: true。passkey の登録の後は使えなくなるので、変えさせない
    await cognito.send(new AdminSetUserPasswordCommand({ UserPoolId: out.UserPoolId, Username: user, Password: password, Permanent: true }));
    break;
  } catch (e) {
    if (e.name !== 'InvalidPasswordException') throw e;
    console.log(`パスワードの決まりに合わない: ${e.message}`);
  }
}
console.log(`${user} に仮のパスワードを伝える。${user} は「パスワードでログイン」で入り、すぐに passkey を登録し直す。登録するまでは、このパスワードを知る人が入れる。`);
