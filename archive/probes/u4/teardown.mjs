// U4 の試しの資源を消し、裏で作られたものまで残っていないかを確かめる。
// 順番: credential provider（Identity が作ったシークレットも消える）→ ワークロード identity → スタック。
import {
  CloudFormationClient, DeleteStackCommand, waitUntilStackDeleteComplete, DescribeStacksCommand,
} from '@aws-sdk/client-cloudformation';
import {
  BedrockAgentCoreControlClient, DeleteOauth2CredentialProviderCommand, DeleteWorkloadIdentityCommand,
  GetOauth2CredentialProviderCommand, GetWorkloadIdentityCommand,
} from '@aws-sdk/client-bedrock-agentcore-control';
import { SecretsManagerClient, ListSecretsCommand } from '@aws-sdk/client-secrets-manager';
import { region, stackName, workloadName, providerName } from './lib.mjs';

const ctl = new BedrockAgentCoreControlClient({ region });
const cfn = new CloudFormationClient({ region });
const sm = new SecretsManagerClient({ region });
const gone = async (fn) => { try { await fn(); return false; } catch (e) { if (/NotFound|does not exist/.test(e.name + e.message)) return true; throw e; } };

for (const [label, del] of [
  ['credential provider', () => ctl.send(new DeleteOauth2CredentialProviderCommand({ name: providerName }))],
  ['workload identity', () => ctl.send(new DeleteWorkloadIdentityCommand({ name: workloadName }))],
]) {
  try { await del(); console.log(`${label}: deleted`); } catch (e) {
    if (e.name === 'ResourceNotFoundException') console.log(`${label}: not found`); else throw e;
  }
}

await cfn.send(new DeleteStackCommand({ StackName: stackName }));
await waitUntilStackDeleteComplete({ client: cfn, maxWaitTime: 900 }, { StackName: stackName });
console.log('stack: deleted');

// 残りの確認
const secrets = (await sm.send(new ListSecretsCommand({ IncludePlannedDeletion: true, Filters: [{ Key: 'name', Values: [`bedrock-agentcore-identity!default/oauth2/${providerName}`] }] }))).SecretList ?? [];
const left = {
  stack: !(await gone(() => cfn.send(new DescribeStacksCommand({ StackName: stackName })))),
  credentialProvider: !(await gone(() => ctl.send(new GetOauth2CredentialProviderCommand({ name: providerName })))),
  workloadIdentity: !(await gone(() => ctl.send(new GetWorkloadIdentityCommand({ name: workloadName })))),
  identitySecrets: secrets.map((s) => ({ name: s.Name, deletedDate: s.DeletedDate })),
};
console.log(JSON.stringify(left, null, 2));
