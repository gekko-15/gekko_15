// 身元の試しの資源を、作ったのと逆の順で消し、残っていないことを一覧で示す。持ち主が流す。
// 順番: Runtime → コードの zip → 実行ロール → テンプレート → プロバイダー
import fs from 'node:fs';
import { IAMClient, DeleteRolePolicyCommand, DeleteRoleCommand, GetRoleCommand, DeleteWorkloadIdentityTemplateCommand, DeleteWorkloadIdentityProviderCommand,
  GetWorkloadIdentityProviderDeletionStatusCommand, ListWorkloadIdentityProvidersCommand, ListWorkloadIdentityTemplatesCommand } from '@aws-sdk/client-iam';
import { S3Client, DeleteObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { BedrockAgentCoreControlClient, DeleteAgentRuntimeCommand, GetAgentRuntimeCommand, ListAgentRuntimesCommand } from '@aws-sdk/client-bedrock-agentcore-control';

const statePath = new URL('./.state.json', import.meta.url);
const state = JSON.parse(fs.readFileSync(statePath));
const region = state.region;
const iam = new IAMClient({ region });
const s3 = new S3Client({ region });
const ctl = new BedrockAgentCoreControlClient({ region });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const gone = (e) => ['ResourceNotFoundException', 'NoSuchEntityException', 'NoSuchEntity', 'NotFound', 'NoSuchKey'].includes(e.name);
const tryDo = async (label, fn) => {
  try { await fn(); console.log(`- ${label}: 消した`); }
  catch (e) { if (gone(e)) console.log(`- ${label}: もうない`); else throw e; }
};

// 消えた Runtime に DeleteAgentRuntime を送ると、NotFound ではなく AccessDenied が返る。一覧にあるときだけ消す。
const listed = async () => (await ctl.send(new ListAgentRuntimesCommand({}))).agentRuntimes.some((r) => r.agentRuntimeId === state.runtimeId);
if (state.runtimeId && await listed()) {
  await tryDo(`Runtime ${state.runtimeId}`, () => ctl.send(new DeleteAgentRuntimeCommand({ agentRuntimeId: state.runtimeId })));
  for (;;) {
    try { await ctl.send(new GetAgentRuntimeCommand({ agentRuntimeId: state.runtimeId })); await sleep(5000); }
    catch (e) { if (gone(e)) break; throw e; }
  }
}
if (state.bucket) await tryDo(`s3://${state.bucket}/${state.codeKey}`, () => s3.send(new DeleteObjectCommand({ Bucket: state.bucket, Key: state.codeKey })));
await tryDo(`ロールのポリシー`, () => iam.send(new DeleteRolePolicyCommand({ RoleName: state.role, PolicyName: 'probe' })));
await tryDo(`ロール ${state.role}`, () => iam.send(new DeleteRoleCommand({ RoleName: state.role })));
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

// 残っていないことを示す
const runtimes = (await ctl.send(new ListAgentRuntimesCommand({}))).agentRuntimes.filter((r) => r.agentRuntimeName === state.runtimeName);
const providers = (await iam.send(new ListWorkloadIdentityProvidersCommand({}))).WorkloadIdentityProviders?.filter((p) => p.ProviderName === state.provider) ?? [];
// テンプレートの一覧は、プロバイダーの ARN を要る。プロバイダーが消えていれば、その下のテンプレートもない。
let templates = [];
if (providers.length > 0) templates = (await iam.send(new ListWorkloadIdentityTemplatesCommand({ WorkloadIdentityProviderArn: state.providerArn }))).WorkloadIdentityTemplates?.filter((t) => t.Name === state.template) ?? [];
let role = 'なし', code = 'なし';
try { await iam.send(new GetRoleCommand({ RoleName: state.role })); role = 'ある'; } catch (e) { if (!gone(e)) throw e; }
try { await s3.send(new HeadObjectCommand({ Bucket: state.bucket, Key: state.codeKey })); code = 'ある'; } catch (e) { if (!gone(e)) throw e; }
console.log(`\n残り: Runtime ${runtimes.length} 件、プロバイダー ${providers.length} 件、テンプレート ${templates.length} 件、ロール ${role}、コード ${code}`);
if (runtimes.length + providers.length + templates.length === 0 && role === 'なし' && code === 'なし') fs.renameSync(statePath, new URL('./.state.destroyed.json', import.meta.url));
