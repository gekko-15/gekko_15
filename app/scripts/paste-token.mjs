// 確かめのスクリプトが、人間のトークンを得る部品。passkey を持つ人はパスワードでログインできないので（R-95）、
// 画面に passkey でログインし、ブラウザーの開発者ツールのコンソールで次を実行して写したトークンを貼ってもらう。
//   JSON.parse(sessionStorage.getItem('gekko.session')).access
// トークンは画面にもファイルにも出さない。貼る前に、passkey のクライアントのトークンで、期限内かだけを確かめる
// （署名の検証は、受け取る側のサービスが行う）。
import readline from 'node:readline';

const ask = (q) => new Promise((resolve) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = (s) => { if (s.includes(q)) process.stdout.write(s); };
  rl.question(q, (a) => { rl.close(); process.stdout.write('\n'); resolve(a.trim()); });
});

/** user のアクセストークンを貼ってもらう。passkey のクライアントのもので、期限内でなければ止める。 */
export async function askToken(user, passkeyClientId) {
  console.log(`画面に ${user} として passkey でログインし、開発者ツールのコンソールで次を実行して、出た文字列を貼る（引用符は除く）。`);
  console.log("  JSON.parse(sessionStorage.getItem('gekko.session')).access");
  const token = (await ask(`${user} のアクセストークン: `)).replace(/^"|"$/g, '');
  let claims;
  try {
    claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  } catch {
    throw new Error('トークンの形でない。写し直す');
  }
  if (claims.username !== user) throw new Error(`${user} のトークンでない（${claims.username}）`);
  if (claims.client_id !== passkeyClientId) throw new Error('passkey のクライアントのトークンでない。passkey でログインし直して写す');
  if (claims.exp * 1000 < Date.now() + 60_000) throw new Error('トークンの期限が切れているか、1 分以内に切れる。ログインし直して写す');
  return token;
}
