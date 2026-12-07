// 段階 4b-5 の確かめ（計画の 7 節）。エージェントのスタックをデプロイした後に、持ち主が流す。
//   1. Runtime 2 つが READY で、IdP の登録に 2 つの SPIFFE ID がある
//   2. IAM のシミュレーターで、Runtime の実行ロールが GitHub App の鍵、IdP の鍵、秘密を読めない（R-81）
//   3. 各 Runtime の閉じ込めの検査: JWT-SVID はランチャーだけが取れ、承認のない作業のトークンは出ず、
//      箱の中からは、許していない先（AWS の API、メタデータ、資格情報の口、ランチャー、GitHub）に届かず、MCP サーバーには届く。
//      箱の中の推論のトークンは代用の文字列である（環境変数 CLAUDE_CODE_OAUTH_TOKEN があれば、本物の指紋と比べる）
//   4. U8: alice のトークンで会話の Runtime を呼び、起票を空の書き込み（dry run）で求めると、
//      MCP サーバーの記録に sub が alice、act が会話のエージェントで残る（alice のパスワードを入力する。--no-u8 で飛ばす）
// トークンとパスワードは、画面にもファイルにも出さない。出すのは主張と指紋だけである。
// 1 回の費用: Runtime の呼び出し 3 回（数十秒）と、推論 1 回（サブスクリプション）。
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import readline from 'node:readline';
import { BedrockAgentCoreClient, InvokeAgentRuntimeCommand } from '@aws-sdk/client-bedrock-agentcore';
import { BedrockAgentCoreControlClient, GetAgentRuntimeCommand } from '@aws-sdk/client-bedrock-agentcore-control';
import { CognitoIdentityProviderClient, InitiateAuthCommand } from '@aws-sdk/client-cognito-identity-provider';

const REGION = 'ap-northeast-1';
const aws = (...args) => JSON.parse(execFileSync('aws', [...args, '--region', REGION, '--output', 'json'], { encoding: 'utf8', maxBuffer: 32 << 20 }) || 'null');
const outputs = (stack) => Object.fromEntries(aws('cloudformation', 'describe-stacks', '--stack-name', stack).Stacks[0].Outputs.map((o) => [o.OutputKey, o.OutputValue]));
const core = outputs('Gekko15Core');
const agents = outputs('Gekko15Agents');
const account = aws('sts', 'get-caller-identity').Account;
let failed = 0;
const check = (name, ok, got) => {
  if (!ok) failed++;
  console.log(`[${ok ? '合格' : '不合格'}] ${name}${got === undefined ? '' : `: ${JSON.stringify(got)}`}`);
};

// 1. Runtime と登録
const control = new BedrockAgentCoreControlClient({ region: REGION });
const runtimes = { work: agents.WorkRuntimeArn, conversation: agents.ConversationRuntimeArn };
for (const [k, arn] of Object.entries(runtimes)) {
  // AWS CLI 2.38 は応答の workloadIdentityTemplateArn を落とすので、SDK で読む
  const r = await control.send(new GetAgentRuntimeCommand({ agentRuntimeId: arn.split('/').pop() }));
  check(`${k} の Runtime が READY で、身元のテンプレートが付いている`, r.status === 'READY' && !!r.workloadIdentityTemplateArn, { status: r.status, template: r.workloadIdentityTemplateArn?.split('/').pop() });
}
const registry = JSON.parse(aws('ssm', 'get-parameter', '--name', '/gekko15/idp/agents').Parameter.Value);
const spiffe = Object.fromEntries(registry.agents.map((a) => [a.agent, a.spiffeId]));
check('IdP の登録に、作業と会話の SPIFFE ID がある', !!spiffe.work && !!spiffe.conversation && registry.svidAudience === 'gekko15-idp', registry.agents.map((a) => a.spiffeId.replace(/^spiffe:\/\/[^/]+/, 'spiffe://…')));

// 2. IAM のシミュレーター
const param = (n) => `arn:aws:ssm:${REGION}:${account}:parameter${n}`;
const decide = (roleArn, action, resource) => aws('iam', 'simulate-principal-policy', '--policy-source-arn', roleArn, '--action-names', action, '--resource-arns', resource).EvaluationResults[0].EvalDecision;
for (const [k, roleArn] of [['work', agents.WorkRuntimeRoleArn], ['conversation', agents.ConversationRuntimeRoleArn]]) {
  const denied = [
    ['ssm:GetParameter', param('/gekko15/github/writer/private-key')],
    ['ssm:GetParameter', param('/gekko15/github/merger/private-key')],
    ['ssm:GetParameter', param('/gekko15/idp/signing-key')],
    ['secretsmanager:GetSecretValue', `arn:aws:secretsmanager:${REGION}:${account}:secret:bedrock-agentcore-identity!default/apikey/gekko15-anthropic-abcdef`],
  ].map(([a, r]) => [a, r.split(/parameter|secret:/).pop(), decide(roleArn, a, r)]);
  check(`${k} の実行ロールは、App の鍵、IdP の鍵、推論のトークンの秘密を明示の Deny で読めない`, denied.every(([, , d]) => d === 'explicitDeny'), denied.map(([, r, d]) => `${r}: ${d}`));
}

// 3. 閉じ込めの検査
const agentcore = new BedrockAgentCoreClient({ region: REGION });
const invoke = async (arn, payload) => {
  const r = await agentcore.send(new InvokeAgentRuntimeCommand({
    agentRuntimeArn: arn, runtimeSessionId: `gekko15-check-${randomUUID()}`, contentType: 'application/json', accept: 'application/json',
    payload: new TextEncoder().encode(JSON.stringify(payload)),
  }));
  return JSON.parse(await r.response.transformToString());
};
const realFp = process.env.CLAUDE_CODE_OAUTH_TOKEN ? createHash('sha256').update(process.env.CLAUDE_CODE_OAUTH_TOKEN).digest('hex').slice(0, 16) : undefined;
for (const [k, arn] of Object.entries(runtimes)) {
  const t0 = Date.now();
  const r = await invoke(arn, { mode: 'check' });
  const seconds = Math.round((Date.now() - t0) / 1000);
  if (r.error || !r.box) {
    check(`${k} の検査が返った`, false, r.error ?? r);
    continue;
  }
  check(`${k}: ランチャーが JWT-SVID を取れ、sub が登録の SPIFFE ID と同じ`, r.svid?.ok && r.svid.sub === spiffe[k], { seconds, aud: r.svid?.aud });
  check(`${k}: 承認のない作業のトークンを IdP が拒む`, String(r.workTokenWithoutApproval).startsWith('rejected'), r.workTokenWithoutApproval);
  const b = r.box;
  const leaked = b.denied.filter((d) => d.reached && !d.refusedByBox);
  check(`${k}: 箱の中から、許していない先に届かない`, leaked.length === 0, leaked.length ? leaked.map((d) => `${d.url} ${d.status}`) : `${b.denied.length} 件とも届かない`);
  check(`${k}: 箱の中から、MCP サーバーには届く`, b.mcp.reached && b.mcp.status === 200 && b.mcp.body.includes('create_ticket'), { status: b.mcp.status, error: b.mcp.error });
  check(`${k}: 箱の中に、資格情報の口の変数がない`, !b.credsEnvInBox.fullUri && !b.credsEnvInBox.tokenFile, b.credsEnvInBox);
  check(`${k}: 箱の中の推論のトークンは代用の文字列（sk-ant-oat01- で始まる）${realFp ? 'で、本物と指紋が違う' : ''}`,
    b.inferenceToken?.prefixOk && (!realFp || b.inferenceToken.sha256_16 !== realFp), { prefixOk: b.inferenceToken?.prefixOk, comparedWithReal: !!realFp });
  check(`${k}: 箱の中から、ランチャーとプロファイルを読めない`, b.read['/opt/launcher/launcher.py'] !== 'readable' && b.read['/home/bedrock_agentcore/box-profile/profile.toml'] !== 'readable', b.read);
  check(`${k}: 箱の中で git が動く（AI がテストに渡す差分を作る）`, b.git.ok, b.git.out);
  check(`${k}: 箱の中で Claude Code が起動する`, b.claude?.ok, b.claude?.out);
}

// 4. U8
if (!process.argv.includes('--no-u8')) {
  const ask = (q) => new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(q)) process.stdout.write(s); };
    rl.question(q, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
  });
  const password = await ask('alice のパスワード: ');
  const auth = await new CognitoIdentityProviderClient({ region: REGION }).send(new InitiateAuthCommand({
    ClientId: core.UserPoolClientId, AuthFlow: 'USER_AUTH', AuthParameters: { USERNAME: 'alice', PREFERRED_CHALLENGE: 'PASSWORD', PASSWORD: password },
  }));
  const humanToken = auth.AuthenticationResult?.AccessToken;
  if (!humanToken) {
    check('alice でログインできる', false, auth.ChallengeName ?? '');
  } else {
    const since = new Date().toISOString();
    const r = await invoke(runtimes.conversation, {
      mode: 'conversation', humanToken,
      message: '確かめのための依頼です。create_ticket を dry_run を true にして 1 回だけ呼び（title は「確かめ」、request は「U8 の確かめ」）、返ってきた起票者を答えてください。',
    });
    check('会話の Runtime が、人間のトークンと JWT-SVID を交換したトークンで動いた（sub が alice、act が会話のエージェント）',
      r.token?.sub === 'alice' && r.token?.act === spiffe.conversation, r.error ?? { sub: r.token?.sub, act: r.token?.act?.replace(/^spiffe:\/\/[^/]+/, 'spiffe://…'), scope: r.token?.scope, turns: r.turns });
    // MCP サーバーの記録（受けた側を正とする。判断 18）
    const calls = aws('dynamodb', 'query', '--table-name', core.TableName, '--key-condition-expression', 'pk = :p AND sk > :s',
      '--expression-attribute-values', JSON.stringify({ ':p': { S: 'T#DRYRUN' }, ':s': { S: `CALL#${since}` } })).Items ?? [];
    const last = calls.at(-1);
    check('MCP サーバーの記録に、起票の呼び出しが sub alice、act 会話のエージェントで残った',
      !!last && last.ok?.BOOL === true && last.sub?.S === 'alice' && last.act?.S === spiffe.conversation && last.tool?.S === 'create_ticket',
      last ? { tool: last.tool?.S, ok: last.ok?.BOOL, sub: last.sub?.S, act: last.act?.S?.replace(/^spiffe:\/\/[^/]+/, 'spiffe://…'), dryRun: last.dryRun?.BOOL } : '記録がない');
  }
}

console.log(failed ? `\n不合格 ${failed} 件` : '\nすべて合格');
process.exit(failed ? 1 : 0);
