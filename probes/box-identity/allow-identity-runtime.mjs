// Box のゲートウェイの資源のポリシーに、テンプレートを付けた Runtime のセッションを足す。持ち主が流す。
// CLI が作るゲートウェイは、CLI の Runtime のセッションだけを通す（DenyOutsidePairedRuntimeSessions）。
// このポリシーは CLI の配備が作るので、次に agentcore deploy を流すと元に戻る。
// 使い方: node allow-identity-runtime.mjs        （--undo で元の 1 件に戻す）
import fs from 'node:fs';
import { BedrockAgentCoreControlClient, ListGatewaysCommand, GetGatewayCommand, GetResourcePolicyCommand, PutResourcePolicyCommand } from '@aws-sdk/client-bedrock-agentcore-control';

const state = JSON.parse(fs.readFileSync(new URL('./.state.json', import.meta.url)));
const ctl = new BedrockAgentCoreControlClient({ region: state.region });
const gw = (await ctl.send(new ListGatewaysCommand({}))).items.find((g) => g.name.startsWith('gekko15boxid-'));
const arn = (await ctl.send(new GetGatewayCommand({ gatewayIdentifier: gw.gatewayId }))).gatewayArn;
const policy = JSON.parse((await ctl.send(new GetResourcePolicyCommand({ resourceArn: arn }))).policy);
const deny = policy.Statement.find((s) => s.Sid === 'DenyOutsidePairedRuntimeSessions');
const key = 'aws:AgentCoreRuntimeSourceArn';
const cur = [deny.Condition.ArnNotLike[key]].flat();
const cli = cur.find((a) => !a.includes(state.runtimeName));
const mine = `${state.runtimeArn}*`;
const next = process.argv.includes('--undo') ? [cli] : [...new Set([...cur, mine])];
deny.Condition.ArnNotLike[key] = next.length === 1 ? next[0] : next;
await ctl.send(new PutResourcePolicyCommand({ resourceArn: arn, policy: JSON.stringify(policy) }));
console.log(`ゲートウェイ ${gw.name} のセッションの許可: ${next.length} 件（${process.argv.includes('--undo') ? '元に戻した' : 'テンプレートを付けた Runtime を足した'}）`);
