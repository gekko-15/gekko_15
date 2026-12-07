// デモの利用者 2 人を、ユーザープールに作る。持ち主が流す。メールアドレスは登録しない。
//   alice: 開発者とライブラリアン（起票、作業の提出、採用、マージとリリースの提出）
//   bob:   承認者（作業、マージ、リリースの承認）
// 仮のパスワードで作る。初めて使うとき、利用者は「パスワードでログイン」で入り、passkey を登録する。
// 仮のパスワードは passkey の登録の後は使えなくなる（R-95）ので、変更は求めない（Permanent: true）。
// passkey を登録した後は、パスワードではログインできない（R-95）。
// パスワードは画面に出さずに入力し、コマンドの引数にもファイルにも載せず、SDK で直に渡す。
// 使い方: node scripts/users.mjs
import { execFileSync } from 'node:child_process';
import readline from 'node:readline';
import {
  AdminAddUserToGroupCommand, AdminCreateUserCommand, AdminGetUserCommand, AdminSetUserPasswordCommand, CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';

const REGION = 'ap-northeast-1';
const pool = execFileSync('aws', ['cloudformation', 'describe-stacks', '--region', REGION, '--stack-name', 'Gekko15Core',
  '--query', "Stacks[0].Outputs[?OutputKey=='UserPoolId'].OutputValue", '--output', 'text'], { encoding: 'utf8' }).trim();
const cognito = new CognitoIdentityProviderClient({ region: REGION });

const ask = (q) => new Promise((resolve) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = (s) => { if (s.includes(q)) process.stdout.write(s); };
  rl.question(q, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
});

async function makeUser(name, groups) {
  try {
    await cognito.send(new AdminGetUserCommand({ UserPoolId: pool, Username: name }));
  } catch (e) {
    if (e.name !== 'UserNotFoundException') throw e;
    await cognito.send(new AdminCreateUserCommand({ UserPoolId: pool, Username: name, MessageAction: 'SUPPRESS' }));
  }
  for (;;) {
    const password = await ask(`${name} の仮のパスワード（8 文字以上、大小の英字、数字、記号）: `);
    try {
      await cognito.send(new AdminSetUserPasswordCommand({ UserPoolId: pool, Username: name, Password: password, Permanent: true }));
      break;
    } catch (e) {
      if (e.name !== 'InvalidPasswordException') throw e;
      console.log(`パスワードの決まりに合わない: ${e.message}`);
    }
  }
  for (const g of groups) await cognito.send(new AdminAddUserToGroupCommand({ UserPoolId: pool, Username: name, GroupName: g }));
  console.log(`${name}: グループ ${groups.join(' ')}`);
}

await makeUser('alice', ['developer', 'librarian']);
await makeUser('bob', ['approver']);
