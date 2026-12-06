// U3 の試し: ルールセットの下で、マージ用の App が main を、書き込み用の App が作ったマージのコミットへ進められるか。
// 使い方: node u3.mjs
// 試しのファイル（.gekko-u3/）は最後に消すコミットを main に入れ、試しのブランチを消す。結果は .out/（git に入れない）に書く。
import crypto from 'node:crypto';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const REGION = 'ap-northeast-1';
const REPO = '/repos/gekko-15/sample-api';
const RUN = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13);

const ssm = (name, decrypt) => execFileSync('aws', ['ssm', 'get-parameter', '--region', REGION, '--name', name,
  ...(decrypt ? ['--with-decryption'] : []), '--query', 'Parameter.Value', '--output', 'text'], { encoding: 'utf8' }).trim();
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const call = async (token, method, path, body) => {
  const r = await fetch(`https://api.github.com${path}`, { method, headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) });
  return { status: r.status, body: r.status === 204 ? null : await r.json().catch(() => null) };
};
const must = async (token, method, path, body) => {
  const r = await call(token, method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

// App の鍵でインストールのトークンを得る。鍵とトークンは画面にもファイルにも出さない。
async function installationToken(role) {
  const appId = ssm(`/gekko15/github/${role}/app-id`, false);
  const key = ssm(`/gekko15/github/${role}/private-key`, true);
  const now = Math.floor(Date.now() / 1000);
  const head = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iat: now - 60, exp: now + 540, iss: appId })}`;
  const jwt = `${head}.${crypto.sign('sha256', Buffer.from(head), key).toString('base64url')}`;
  const inst = await must(jwt, 'GET', `${REPO}/installation`);
  return (await must(jwt, 'POST', `/app/installations/${inst.id}/access_tokens`)).token;
}

const writer = await installationToken('writer');
const merger = await installationToken('merger');
const log = { run: RUN, steps: [] };
let failed = 0;
const check = (name, expected, ok, got) => {
  if (!ok) failed++;
  log.steps.push({ name, expected, ok, got });
  console.log(`[${ok ? '合格' : '不合格'}] ${name}\n  期待: ${expected}\n  結果: ${JSON.stringify(got)}`);
};

const mainSha = async () => (await must(writer, 'GET', `${REPO}/git/ref/heads/main`)).object.sha;
const treeOf = async (sha) => (await must(writer, 'GET', `${REPO}/git/commits/${sha}`)).tree.sha;
// base の tree にファイルを足し（content）、または消し（sha: null）、parents を親にしたコミットを書き込み用の App で作る
async function commit(message, baseTree, entries, parents) {
  if (!entries.length) return (await must(writer, 'POST', `${REPO}/git/commits`, { message, tree: baseTree, parents })).sha;
  const tree = await must(writer, 'POST', `${REPO}/git/trees`, {
    base_tree: baseTree,
    tree: entries.map(([path, content]) => ({ path, mode: '100644', type: 'blob', ...(content === null ? { sha: null } : { content }) })),
  });
  return (await must(writer, 'POST', `${REPO}/git/commits`, { message, tree: tree.sha, parents })).sha;
}
const refs = [];
async function putRef(token, name, sha) {
  const r = await call(token, 'POST', `${REPO}/git/refs`, { ref: `refs/heads/${name}`, sha });
  if (r.status < 300) refs.push(name);
  return r;
}
// マージ用の App で main を進める（fast-forward だけ）
const advanceMain = (token, sha) => call(token, 'PATCH', `${REPO}/git/refs/heads/main`, { sha, force: false });
const brief = (r) => ({ status: r.status, message: r.body?.message, errors: r.body?.errors?.map?.((e) => e.message ?? e) });

// 前の回が途中で止まって残したブランチを、書き込み用の App で消す
for (const prefix of ['gekko/u3-', 'gekko/merge/u3-']) {
  for (const { ref } of await must(writer, 'GET', `${REPO}/git/matching-refs/heads/${prefix}`)) {
    const d = await call(writer, 'DELETE', `${REPO}/git/${ref}`);
    console.log(`前の回の残り ${ref} を消す: ${d.status}`);
  }
}

const main0 = await mainSha();
const tree0 = await treeOf(main0);
log.main0 = main0;

// 1. 出発の main から系列を 3 つ作る（a は単独のマージ、b と c は 2 つの系列のマージに使う）
const series = {};
for (const s of ['a', 'b', 'c']) {
  series[s] = await commit(`gekko U3 の試し: 系列 ${s}`, tree0, [[`.gekko-u3/${s}.txt`, `U3 ${RUN} 系列 ${s}\n`]], [main0]);
  const r = await putRef(writer, `gekko/u3-${RUN}/${s}`, series[s]);
  check(`書き込み用の App が系列のブランチ gekko/u3-${RUN}/${s} を作る`, '作れる', r.status === 201, brief(r));
}

// 2. 系列 a だけを入れたマージのコミット（親は main と a）
const m1 = await commit(`gekko U3 の試し: 系列 a を入れる`, await treeOf(series.a), [], [main0, series.a]);
check('書き込み用の App が一時的なマージのコミットを置く', '作れる', (await putRef(writer, `gekko/merge/u3-${RUN}-1`, m1)).status === 201, { m1 });

// 3. 拒まれる側: 書き込み用の App は main を進められない
let r = await advanceMain(writer, m1);
check('書き込み用の App で main を進める', '拒まれる', r.status >= 400, brief(r));
check('拒まれた後も main は動いていない', '出発のコミットのまま', (await mainSha()) === main0, {});

// 4. マージ用の App で main を m1 へ進める
r = await advanceMain(merger, m1);
check('マージ用の App で main を、系列 1 つのマージのコミットへ進める', '進められ、先頭が m1 と一致する', r.status === 200 && (await mainSha()) === m1, { ...brief(r), head: r.body?.object?.sha, m1 });

// 5. 系列 b と c を入れたマージのコミット（親は main、b、c の 3 つ）
const m2 = await commit(`gekko U3 の試し: 系列 b と c を入れる`, await treeOf(m1),
  [['.gekko-u3/b.txt', `U3 ${RUN} 系列 b\n`], ['.gekko-u3/c.txt', `U3 ${RUN} 系列 c\n`]], [m1, series.b, series.c]);
await putRef(writer, `gekko/merge/u3-${RUN}-2`, m2);
r = await advanceMain(merger, m2);
check('マージ用の App で main を、系列 2 つのマージのコミットへ進める', '進められ、先頭が m2 と一致する', r.status === 200 && (await mainSha()) === m2, { ...brief(r), m2 });

// 6. fast-forward でない更新は拒まれる（ルールセットの non_fast_forward と、force: false）
r = await advanceMain(merger, series.b);
check('マージ用の App で main を、main を含まないコミットへ戻す', '拒まれる', r.status >= 400 && (await mainSha()) === m2, brief(r));

// 7. 拒まれる側: マージ用の App は gekko/ のブランチを作れない
r = await call(merger, 'POST', `${REPO}/git/refs`, { ref: `refs/heads/gekko/u3-${RUN}/by-merger`, sha: m2 });
if (r.status === 201) refs.push(`gekko/u3-${RUN}/by-merger`);
check('マージ用の App で gekko/ のブランチを作る', '拒まれる', r.status >= 400, brief(r));

// 8. 後片付け: 試しのファイルを消すコミットを main に入れ、中身を出発の main と同じに戻す
const clean = await commit(`gekko U3 の試し: 試しのファイルを消す`, await treeOf(m2),
  ['a', 'b', 'c'].map((s) => [`.gekko-u3/${s}.txt`, null]), [m2]);
await putRef(writer, `gekko/merge/u3-${RUN}-3`, clean);
r = await advanceMain(merger, clean);
check('後片付けのコミットへ main を進め、中身が出発の main と同じに戻る', '戻る', r.status === 200 && (await treeOf(await mainSha())) === tree0, { ...brief(r), clean });

// 9. 試しのブランチを消す（書き込み用の App。gekko/** の削除は書き込み用の App だけに許している）
for (const name of refs) {
  const d = await call(writer, 'DELETE', `${REPO}/git/refs/heads/${name}`);
  check(`書き込み用の App で ${name} を消す`, '消せる', d.status === 204, brief(d));
}

for (const t of [writer, merger]) await call(t, 'DELETE', '/installation/token');
fs.mkdirSync(new URL('./.out/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL(`./.out/u3-${RUN}.json`, import.meta.url), JSON.stringify(log, null, 2));
console.log(failed ? `\n不合格が ${failed} 件` : '\nすべて合格');
process.exit(failed ? 1 : 0);
