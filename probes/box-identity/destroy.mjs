// create.mjs が作った身元の資源を、作ったのと逆の順で消し、残っていないことを一覧で示す。持ち主が流す。
// 順番: テンプレートを付けた Runtime → 実行ロールに足したポリシー → テンプレート → プロバイダー
// CLI が作った資源（スタック、API キーの資格情報、ロググループ）と、MCP の代わりのスタックは teardown.sh が消す。
import fs from 'node:fs';
import { IAMClient, DeleteRolePolicyCommand, DeleteWorkloadIdentityTemplateCommand, DeleteWorkloadIdentityProviderCommand,
  GetWorkloadIdentityProviderDeletionStatusCommand, ListWorkloadIdentityProvidersCommand } from '@aws-sdk/client-iam';
import { BedrockAgentCoreControlClient, DeleteAgentRuntimeCommand, GetAgentRuntimeCommand, ListAgentRuntimesCommand } from '@aws-sdk/client-bedrock-agentcore-control';

const statePath = new URL('./.state.json', import.meta.url);
const state = JSON.parse(fs.readFileSync(statePath));
const iam = new IAMClient({ region: state.region });
const ctl = new BedrockAgentCoreControlClient({ region: state.region });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const gone = (e) => ['ResourceNotFoundException', 'NoSuchEntityException', 'NoSuchEntity', 'NotFound'].includes(e.name);
const tryDo = async (label, fn) => {
  try { await fn(); console.log(`- ${label}: 消した`); }
  catch (e) { if (gone(e)) console.log(`- ${label}: もうない`); else throw e; }
};

// 消えた Runtime に DeleteAgentRuntime を送ると AccessDenied が返る（段階 2.7）。一覧にあるときだけ消す。
const listed = async (id) => (await ctl.send(new ListAgentRuntimesCommand({}))).agentRuntimes.some((r) => r.agentRuntimeId === id);
if (state.runtimeId && await listed(state.runtimeId)) {
  await tryDo(`Runtime ${state.runtimeName}`, () => ctl.send(new DeleteAgentRuntimeCommand({ agentRuntimeId: state.runtimeId })));
  for (;;) {
    try { await ctl.send(new GetAgentRuntimeCommand({ agentRuntimeId: state.runtimeId })); await sleep(5000); }
    catch (e) { if (gone(e)) break; throw e; }
  }
}
if (state.policyPut) await tryDo(`ロール ${state.roleName} のポリシー ${state.policy}`, () => iam.send(new DeleteRolePolicyCommand({ RoleName: state.roleName, PolicyName: state.policy })));
if (state.templateArn) await tryDo(`テンプレート ${state.template}`, () => iam.send(new DeleteWorkloadIdentityTemplateCommand({ WorkloadIdentityTemplateArn: state.templateArn })));
if (state.providerArn) {
  let taskId;
  await tryDo(`プロバイダー ${state.provider}`, async () => {
    taskId = (await iam.send(new DeleteWorkloadIdentityProviderCommand({ WorkloadIdentityProviderArn: state.providerArn }))).DeletionTaskId;
  });
  while (taskId) {
    const s = await iam.send(new GetWorkloadIdentityProviderDeletionStatusCommand({ DeletionTaskId: taskId }));
    console.log(`  プロバイダーの削除: ${s.Status}`);
    if (s.Status !== 'IN_PROGRESS' && s.Status !== 'NOT_STARTED') break;
    await sleep(5000);
  }
}
const runtimes = (await ctl.send(new ListAgentRuntimesCommand({}))).agentRuntimes.filter((r) => r.agentRuntimeName === state.runtimeName);
const providers = (await iam.send(new ListWorkloadIdentityProvidersCommand({}))).WorkloadIdentityProviders?.filter((p) => p.ProviderName === state.provider) ?? [];
console.log(`\n残り: テンプレートを付けた Runtime ${runtimes.length} 件、プロバイダー ${providers.length} 件`);
