// U2 の試しの資源を消し、裏で作られたものまで残っていないかを確かめる。
// 順番: Runtime（エンドポイントとセッションストレージも消える）→ ワークロード identity → ロググループ → ロール → ECR。
import {
  BedrockAgentCoreControlClient, DeleteAgentRuntimeCommand, GetAgentRuntimeCommand, ListAgentRuntimesCommand,
  ListWorkloadIdentitiesCommand, DeleteWorkloadIdentityCommand,
} from '@aws-sdk/client-bedrock-agentcore-control';
import { CloudWatchLogsClient, DescribeLogGroupsCommand, DeleteLogGroupCommand } from '@aws-sdk/client-cloudwatch-logs';
import { IAMClient, DeleteRoleCommand, DeleteRolePolicyCommand, ListRolesCommand } from '@aws-sdk/client-iam';
import { ECRClient, DeleteRepositoryCommand, DescribeRepositoriesCommand } from '@aws-sdk/client-ecr';
import { region, repoName, roleName, runtimeName, readLocal } from './lib.mjs';

const ctl = new BedrockAgentCoreControlClient({ region });
const logs = new CloudWatchLogsClient({ region });
const iam = new IAMClient({ region });
const ecr = new ECRClient({ region });
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
const quiet = async (label, fn) => { try { await fn(); console.log(`${label}: deleted`); } catch (e) { console.log(`${label}: ${e.name}`); } };

const local = readLocal('runtime.json') ?? {};
const runtimeId = local.runtimeId
  ?? (await ctl.send(new ListAgentRuntimesCommand({}))).agentRuntimes?.find((r) => r.agentRuntimeName === runtimeName)?.agentRuntimeId;

if (runtimeId) {
  await quiet('runtime', () => ctl.send(new DeleteAgentRuntimeCommand({ agentRuntimeId: runtimeId })));
  for (let i = 0; i < 40; i++) {
    try { await ctl.send(new GetAgentRuntimeCommand({ agentRuntimeId: runtimeId })); await sleep(15); } catch (e) { if (e.name === 'ResourceNotFoundException') break; throw e; }
  }
}
await sleep(10);

const listWorkloads = async () => (await ctl.send(new ListWorkloadIdentitiesCommand({}))).workloadIdentities ?? [];
for (const w of (await listWorkloads()).filter((w) => w.name.startsWith(runtimeName))) {
  await quiet(`workload identity ${w.name}`, () => ctl.send(new DeleteWorkloadIdentityCommand({ name: w.name })));
}

const listGroups = async () => (await logs.send(new DescribeLogGroupsCommand({ logGroupNamePrefix: '/aws/bedrock-agentcore/runtimes/' }))).logGroups ?? [];
for (const g of (await listGroups()).filter((g) => runtimeId && g.logGroupName.includes(runtimeId))) {
  await quiet(`log group ${g.logGroupName}`, () => logs.send(new DeleteLogGroupCommand({ logGroupName: g.logGroupName })));
}

await quiet('role policy', () => iam.send(new DeleteRolePolicyCommand({ RoleName: roleName, PolicyName: 'probe-u2' })));
await quiet('role', () => iam.send(new DeleteRoleCommand({ RoleName: roleName })));
await quiet('ecr', () => ecr.send(new DeleteRepositoryCommand({ repositoryName: repoName, force: true })));

// 残りの確認
const left = {
  runtimes: ((await ctl.send(new ListAgentRuntimesCommand({}))).agentRuntimes ?? []).filter((r) => r.agentRuntimeName.startsWith('gekko15')).map((r) => r.agentRuntimeName),
  workloadIdentities: (await listWorkloads()).filter((w) => w.name.startsWith('gekko15')).map((w) => w.name),
  logGroups: (await listGroups()).filter((g) => runtimeId && g.logGroupName.includes(runtimeId)).map((g) => g.logGroupName),
  roles: ((await iam.send(new ListRolesCommand({}))).Roles ?? []).filter((r) => r.RoleName.startsWith('gekko15-probe')).map((r) => r.RoleName),
  ecr: await ecr.send(new DescribeRepositoriesCommand({ repositoryNames: [repoName] })).then(() => [repoName], () => []),
};
console.log(JSON.stringify(left, null, 2));
