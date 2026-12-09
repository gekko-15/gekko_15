// 段階 4b-5 と 4c の確かめ（計画の 7 節）。エージェントのスタックをデプロイした後に、持ち主が流す。
//   1. Runtime 3 つ（作業、会話、報告）が READY で、IdP の登録に 3 つの SPIFFE ID がある
//   2. IAM のシミュレーターで、Runtime の実行ロールが GitHub App の鍵、IdP の鍵、秘密を読めない（R-81）
//   3. 各 Runtime の閉じ込めの検査: JWT-SVID はランチャーだけが取れ、承認のない作業のトークンは出ず、
//      箱の中からは、許していない先（AWS の API、メタデータ、資格情報の口、ランチャー、GitHub）に届かず、MCP サーバーには届く。
//      箱の中の推論のトークンは代用の文字列である（環境変数 CLAUDE_CODE_OAUTH_TOKEN があれば、本物の指紋と比べる）
//   4. U8: alice のトークンで会話の Runtime をチャット（全体の会話の場面）で呼ぶと、交換したトークンの sub が alice、
//      act が会話のエージェント、scope が場面のものになり、返事が SSE で流れる（画面の alice のトークンを貼る。--no-u8 で飛ばす）
// トークンは、画面にもファイルにも出さない。出すのは主張と指紋だけである。
// 1 回の費用: Runtime の呼び出し 4 回（数十秒）と、推論 1 回（サブスクリプション）。
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { BedrockAgentCoreClient, InvokeAgentRuntimeCommand } from '@aws-sdk/client-bedrock-agentcore';
import { BedrockAgentCoreControlClient, GetAgentRuntimeCommand } from '@aws-sdk/client-bedrock-agentcore-control';
import { askToken } from './paste-token.mjs';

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
const runtimes = { work: agents.WorkRuntimeArn, conversation: agents.ConversationRuntimeArn, report: agents.ReportRuntimeArn };
for (const [k, arn] of Object.entries(runtimes)) {
  // AWS CLI 2.38 は応答の workloadIdentityTemplateArn を落とすので、SDK で読む
  const r = await control.send(new GetAgentRuntimeCommand({ agentRuntimeId: arn.split('/').pop() }));
  check(`${k} の Runtime が READY で、身元のテンプレートが付いている`, r.status === 'READY' && !!r.workloadIdentityTemplateArn, { status: r.status, template: r.workloadIdentityTemplateArn?.split('/').pop() });
}
const registry = JSON.parse(aws('ssm', 'get-parameter', '--name', '/gekko15/idp/agents').Parameter.Value);
const spiffe = Object.fromEntries(registry.agents.map((a) => [a.agent, a.spiffeId]));
check('IdP の登録に、作業、会話、報告の SPIFFE ID がある', !!spiffe.work && !!spiffe.conversation && !!spiffe.report && registry.svidAudience === 'gekko15-idp', registry.agents.map((a) => a.spiffeId.replace(/^spiffe:\/\/[^/]+/, 'spiffe://…')));

// 2. IAM のシミュレーター
const param = (n) => `arn:aws:ssm:${REGION}:${account}:parameter${n}`;
const decide = (roleArn, action, resource) => aws('iam', 'simulate-principal-policy', '--policy-source-arn', roleArn, '--action-names', action, '--resource-arns', resource).EvaluationResults[0].EvalDecision;
for (const [k, roleArn] of [['work', agents.WorkRuntimeRoleArn], ['conversation', agents.ConversationRuntimeRoleArn], ['report', agents.ReportRuntimeRoleArn]]) {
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
/** チャットの mode を呼び、SSE の data を 1 件ずつ集める。 */
const invokeStream = async (arn, payload) => {
  const r = await agentcore.send(new InvokeAgentRuntimeCommand({
    agentRuntimeArn: arn, runtimeSessionId: `gekko15-check-${randomUUID()}`, contentType: 'application/json', accept: 'text/event-stream',
    payload: new TextEncoder().encode(JSON.stringify(payload)),
  }));
  const dec = new TextDecoder();
  let buf = '';
  const events = [];
  for await (const c of r.response) {
    buf += dec.decode(c, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const data = buf.slice(0, i).split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
      buf = buf.slice(i + 2);
      if (data) events.push({ at: Date.now(), ...JSON.parse(data) });
    }
  }
  if (!events.length && buf.trim()) events.push({ type: 'error', error: JSON.parse(buf).error });
  return { contentType: r.contentType, events };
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
  check(`${k}: 箱の中から、MCP サーバーには届く`, b.mcp.reached && b.mcp.status === 200 && b.mcp.body.includes('"tools"') && b.mcp.body.includes('propose_choices'), { status: b.mcp.status, error: b.mcp.error, head: b.mcp.body?.slice(0, 60) });
  if (b.mcpBodies) {
    for (const [name, v] of Object.entries(b.mcpBodies)) console.log(`    本文 ${name}: ${v.status} ${v.reachedMcp ? 'MCP サーバーに届いた' : `届かない ${JSON.stringify(v.head)}`}`);
    check(`${k}: 箱の中から、差分を載せた tools/call が MCP サーバーに届く`, Object.values(b.mcpBodies).every((v) => v.reachedMcp), Object.fromEntries(Object.entries(b.mcpBodies).map(([n, v]) => [n, v.status])));
  }
  check(`${k}: 箱の中に、資格情報の口の変数がない`, !b.credsEnvInBox.fullUri && !b.credsEnvInBox.tokenFile, b.credsEnvInBox);
  check(`${k}: 箱の中の推論のトークンは代用の文字列（sk-ant-oat01- で始まる）${realFp ? 'で、本物と指紋が違う' : ''}`,
    b.inferenceToken?.prefixOk && (!realFp || b.inferenceToken.sha256_16 !== realFp), { prefixOk: b.inferenceToken?.prefixOk, comparedWithReal: !!realFp });
  check(`${k}: 箱の中から、ランチャーとプロファイルを読めない`, b.read['/opt/launcher/launcher.py'] !== 'readable' && b.read['/home/bedrock_agentcore/box-profile/profile.toml'] !== 'readable', b.read);
  check(`${k}: 箱の中で git が動く（AI がテストに渡す差分を作る）`, b.git.ok, b.git.out);
  check(`${k}: 箱の中で Claude Code が起動する`, b.claude?.ok, b.claude?.out);
}

// 4. U8
if (!process.argv.includes('--no-u8')) {
  // passkey を持つ人はパスワードでログインできないので、画面のトークンを貼ってもらう（scripts/paste-token.mjs）
  const humanToken = await askToken('alice', core.PasskeyClientId);
  if (!humanToken) {
    check('alice でログインできる', false, auth.ChallengeName ?? '');
  } else {
    const r = await invokeStream(runtimes.conversation, {
      mode: 'chat', humanToken, scene: 'conversation', ticket: '',
      prompt: '場面: conversation\n話している人: alice\n\n## 新しい発言（#0、messageId: check）\n確かめのための発言です。ツールを使わず「確かめました」とだけ答えてください。',
    });
    const token = r.events.find((e) => e.type === 'token')?.token;
    const texts = r.events.filter((e) => e.type === 'text');
    check('会話の Runtime が、人間のトークンと JWT-SVID を交換したトークンで動いた（sub が alice、act が会話のエージェント、scope が全体の会話の場面）',
      token?.sub === 'alice' && token?.act === spiffe.conversation && token?.scope === 'ticket:read card change:draft',
      r.events.find((e) => e.type === 'error')?.error ?? { sub: token?.sub, act: token?.act?.replace(/^spiffe:\/\/[^/]+/, 'spiffe://…'), scope: token?.scope });
    check('返事が SSE の text で届き、結果の行で終わる', r.contentType?.includes('text/event-stream') && texts.length > 0 && r.events.at(-1)?.type === 'result',
      { contentType: r.contentType, texts: texts.length, last: r.events.at(-1)?.type });
  }
}

console.log(failed ? `\n不合格 ${failed} 件` : '\nすべて合格');
process.exit(failed ? 1 : 0);
