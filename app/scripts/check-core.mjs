// 段階 4b-3 の確かめ（計画の 7 節）。中核のスタックをデプロイした後に流す。パスワードは要らない。
//   1. IdP の JWKS が取れ、秘密の部分（d）がない
//   2. MCP サーバーが、トークンなし、Authorization だけ、gekko の IdP でない署名のトークンを拒む
//   3. IAM のシミュレーターで、App の鍵と IdP の鍵を読めるのが決まったロールだけで、流れを再開できるのが署名を確かめるサービスだけ
//   4. パイプラインの CodeBuild で、sample-api の main の bundle とテストが回る（1 回 0.004 ドル程度のビルドを 2 回起こす）
// 使い方: node scripts/check-core.mjs [--no-builds]
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';

const REGION = 'ap-northeast-1';
const aws = (...args) => JSON.parse(execFileSync('aws', [...args, '--region', REGION, '--output', 'json'], { encoding: 'utf8', maxBuffer: 32 << 20 }) || 'null');
const out = Object.fromEntries(aws('cloudformation', 'describe-stacks', '--stack-name', 'Gekko15Core').Stacks[0].Outputs.map((o) => [o.OutputKey, o.OutputValue]));
let failed = 0;
const check = (name, ok, got) => {
  if (!ok) failed++;
  console.log(`[${ok ? '合格' : '不合格'}] ${name}${got === undefined ? '' : `: ${JSON.stringify(got)}`}`);
};

// 1. JWKS
const jwks = await (await fetch(`${out.IdpIssuer}/jwks`)).json();
check('IdP の JWKS が取れ、鍵が 1 つで ES256、秘密の部分がない', jwks.keys?.length === 1 && jwks.keys[0].alg === 'ES256' && !('d' in jwks.keys[0]), { kid: jwks.keys?.[0]?.kid });

// 2. MCP サーバー
const mcp = async (headers, method, params) => {
  const r = await fetch(out.McpUrl, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  return r.json();
};
const list = await mcp({}, 'tools/list');
const TOOLS = ['propose_choices', 'draft_change', 'update_draft', 'update_plan_draft', 'put_plan_draft', 'put_bundles', 'run_tests', 'put_result'];
const toolNames = list.result?.tools?.map((t) => t.name) ?? [];
check('MCP サーバーが今のツールを返し、起票のツールがない（判断 28）', toolNames.length === TOOLS.length && TOOLS.every((n) => toolNames.includes(n)), toolNames);
// 拒否は、あるツールで確かめる。知らないツールの拒否では、トークンの確かめまで届かない
const call = { name: 'draft_change', arguments: { title: 'check', what: 'check', background: 'check', excerpt: 'check', acceptance: 'check', triggerMessageId: 'check' } };
const forged = (() => {
  // 形は gekko のトークンと同じだが、gekko の IdP の鍵で署名していない
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = `${b64({ alg: 'ES256', kid: jwks.keys[0].kid })}.${b64({ iss: out.IdpIssuer, aud: 'gekko15-mcp', sub: 'spiffe://x/y', scope: 'ticket:create', exp: now + 300, gekko_origin: { user: 'x' } })}`;
  return `${head}.${sign('sha256', Buffer.from(head), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
})();
for (const [name, headers] of [['トークンなし', {}], ['Authorization だけ', { authorization: `Bearer ${forged}` }], ['gekko の IdP でない署名', { 'x-gekko-token': forged }]]) {
  const r = await mcp(headers, 'tools/call', call);
  const text = r.result?.content?.[0]?.text ?? '';
  check(`MCP サーバーが拒む（${name}）`, r.result?.isError === true && !text.includes('知らないツール'), text);
}

// 3. IAM のシミュレーター
// describe-stack-resources は 100 件までしか返さないので、ページを辿る list-stack-resources を使う
const roles = Object.fromEntries(aws('cloudformation', 'list-stack-resources', '--stack-name', 'Gekko15Core').StackResourceSummaries
  .filter((r) => r.ResourceType === 'AWS::IAM::Role')
  .map((r) => [r.LogicalResourceId.replace(/(ServiceRole)?[0-9A-F]{8}$/, ''), r.PhysicalResourceId]));
const account = aws('sts', 'get-caller-identity').Account;
const param = (n) => `arn:aws:ssm:${REGION}:${account}:parameter${n}`;
const allowed = (role, action, resource) => aws('iam', 'simulate-principal-policy', '--policy-source-arn', `arn:aws:iam::${account}:role/${role}`, '--action-names', action, '--resource-arns', resource)
  .EvaluationResults[0].EvalDecision === 'allowed';
const names = ['Idp', 'Mcp', 'Flow', 'Writer', 'Merger', 'Signature', 'AppApi', 'PipelineRole', 'DeployRole'];
const want = {
  [param('/gekko15/github/writer/private-key')]: ['Writer'],
  [param('/gekko15/github/merger/private-key')]: ['Merger'],
  [param('/gekko15/idp/signing-key')]: ['Idp'],
};
for (const [res, who] of Object.entries(want)) {
  const can = names.filter((n) => roles[n] && allowed(roles[n], 'ssm:GetParameter', res));
  check(`${res.split('parameter')[1]} を読めるのは ${who.join('、')} だけ`, JSON.stringify(can) === JSON.stringify(who), can);
}
// SendTaskSuccess には資源の種類がないので、資源 * で試す。流れの実行のロール（Step Functions）も含めて調べる
const flowRoles = Object.keys(roles).filter((n) => /FlowRole$/.test(n));
const resumers = [...names, ...flowRoles].filter((n) => roles[n] && allowed(roles[n], 'states:SendTaskSuccess', '*'));
check('承認を待つ流れを再開できるのは署名を確かめるサービスだけ', JSON.stringify(resumers) === '["Signature"]', resumers);
const missing = names.filter((n) => !roles[n]);
check('確かめるロールがすべて見つかった', missing.length === 0, missing);

// 4. ビルド
if (!process.argv.includes('--no-builds')) {
  const main = (await (await fetch('https://api.github.com/repos/gekko-15/sample-api/commits/main', { headers: { 'user-agent': 'gekko15' } })).json()).sha;
  execFileSync('aws', ['s3', 'cp', '--only-show-errors', '-', `s3://${out.ArtifactBucket}/patches/empty.diff`], { input: '' });
  const run = async (mode, env) => {
    const resultKey = `results/check/${randomUUID()}.json`;
    const overrides = Object.entries({ ...env, MODE: mode, RESULT_KEY: resultKey }).map(([k, v]) => `name=${k},value=${v},type=PLAINTEXT`);
    const id = aws('codebuild', 'start-build', '--project-name', out.PipelineProject, '--environment-variables-override', ...overrides).build.id;
    const t0 = Date.now();
    let b;
    do {
      await new Promise((r) => setTimeout(r, 5000));
      b = aws('codebuild', 'batch-get-builds', '--ids', id).builds[0];
    } while (b.buildStatus === 'IN_PROGRESS' && Date.now() - t0 < 10 * 60_000);
    const result = JSON.parse(execFileSync('aws', ['s3', 'cp', '--only-show-errors', `s3://${out.ArtifactBucket}/${resultKey}`, '-'], { encoding: 'utf8' }) || '{}');
    return { status: b.buildStatus, seconds: Math.round((Date.now() - t0) / 1000), result };
  };
  const bundle = await run('bundle', { START_COMMIT: main });
  check('bundle のビルドが回り、bundle のハッシュが出る', bundle.status === 'SUCCEEDED' && /^[0-9a-f]{64}$/.test(bundle.result.sha256 ?? ''), { status: bundle.status, seconds: bundle.seconds, bytes: bundle.result.bytes });
  const test = await run('test', { START_COMMIT: main, PATCH_KEY: 'patches/empty.diff' });
  check('テストのビルドが回り、合格し、gekko.yml と道具を出発のコミットに戻した', test.status === 'SUCCEEDED' && test.result.passed === true && test.result.restored?.includes('gekko.yml'), { status: test.status, seconds: test.seconds, restored: test.result.restored });
}

console.log(failed ? `\n不合格 ${failed} 件` : '\nすべて合格');
process.exit(failed ? 1 : 0);
