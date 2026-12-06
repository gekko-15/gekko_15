// GitHub App 2 つが用意どおりかを確かめる。鍵は SSM から読んで手元の処理の中だけで使い、画面にもファイルにも出さない。
// 使い方: node check-apps.mjs
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const REGION = 'ap-northeast-1';
const OWNER = 'gekko-15';
const REPO = 'sample-api';
const ssm = (name, decrypt) => execFileSync('aws', ['ssm', 'get-parameter', '--region', REGION, '--name', name,
  ...(decrypt ? ['--with-decryption'] : []), '--query', 'Parameter.Value', '--output', 'text'], { encoding: 'utf8' }).trim();
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const gh = async (path, token, init = {}) => {
  const r = await fetch(`https://api.github.com${path}`, { ...init, headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers } });
  return { status: r.status, body: await r.json().catch(() => null) };
};

let failed = 0;
const check = (name, ok, got) => { if (!ok) failed++; console.log(`[${ok ? '合格' : '不合格'}] ${name}: ${JSON.stringify(got)}`); };

for (const role of ['writer', 'merger']) {
  const appId = ssm(`/gekko15/github/${role}/app-id`, false);
  const key = ssm(`/gekko15/github/${role}/private-key`, true);
  const now = Math.floor(Date.now() / 1000);
  const head = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iat: now - 60, exp: now + 540, iss: appId })}`;
  const jwt = `${head}.${crypto.sign('sha256', Buffer.from(head), key).toString('base64url')}`;

  const app = await gh('/app', jwt);
  check(`${role}: 鍵で App として名乗れる`, app.status === 200, { status: app.status, slug: app.body?.slug, owner: app.body?.owner?.login });
  check(`${role}: App の権限が Contents の読み書きと Metadata の読み取りだけ`,
    JSON.stringify(app.body?.permissions ?? {}) === JSON.stringify({ contents: 'write', metadata: 'read' }), app.body?.permissions);
  check(`${role}: Webhook の出来事を受けない`, (app.body?.events ?? []).length === 0, app.body?.events);

  const inst = await gh('/app/installations', jwt);
  check(`${role}: 入っている先が ${OWNER} だけ`, inst.status === 200 && inst.body.length === 1 && inst.body[0].account.login === OWNER,
    inst.body?.map?.((i) => ({ account: i.account.login, selection: i.repository_selection, permissions: i.permissions })));
  const mine = inst.body?.find?.((i) => i.account.login === OWNER);
  if (!mine) continue;
  check(`${role}: リポジトリを選んで入れている`, mine.repository_selection === 'selected', mine.repository_selection);

  const tok = await gh(`/app/installations/${mine.id}/access_tokens`, jwt, { method: 'POST' });
  const repos = await gh('/installation/repositories', tok.body?.token);
  const names = repos.body?.repositories?.map((r) => r.full_name);
  check(`${role}: 触れるリポジトリが ${OWNER}/${REPO} だけ`, JSON.stringify(names) === JSON.stringify([`${OWNER}/${REPO}`]), names);
  if (tok.body?.token) await gh('/installation/token', tok.body.token, { method: 'DELETE' });
}

// 対象とルールと有効かを、公開の API で読む。例外（bypass）は管理者の権限がないと読めないので、U3 の試しで振る舞いを見る。
const WANT = {
  'gekko-main': { include: ['~DEFAULT_BRANCH'], rules: ['deletion', 'non_fast_forward', 'update'] },
  'gekko-series': { include: ['refs/heads/gekko/**', 'refs/heads/gekko/**/*'], rules: ['creation', 'deletion', 'update'] },
};
const rs = await gh(`/repos/${OWNER}/${REPO}/rulesets`);
check('sample-api のルールセットが 2 つ', rs.status === 200 && rs.body.length === 2, rs.body?.map?.((r) => r.name));
for (const { id, name } of rs.body ?? []) {
  const d = (await gh(`/repos/${OWNER}/${REPO}/rulesets/${id}`)).body;
  const want = WANT[name];
  const got = { enforcement: d.enforcement, include: d.conditions?.ref_name?.include, exclude: d.conditions?.ref_name?.exclude, rules: d.rules.map((r) => r.type).sort() };
  check(`ルールセット ${name} が有効で、対象とルールが手順書のとおり`, Boolean(want) && got.enforcement === 'active'
    && JSON.stringify(got.include) === JSON.stringify(want.include) && got.exclude.length === 0
    && JSON.stringify(got.rules) === JSON.stringify(want.rules), got);
}

console.log(failed ? `\n不合格が ${failed} 件` : '\nすべて合格');
process.exit(failed ? 1 : 0);
