// U2 の試しの資源を作る: ECR、実行ロール、イメージ、Runtime（V2、x86_64、セッションストレージ）。
// 何度流しても同じ状態になる。
import { execFileSync } from 'node:child_process';
import {
  ECRClient, CreateRepositoryCommand, DescribeRepositoriesCommand, GetAuthorizationTokenCommand,
} from '@aws-sdk/client-ecr';
import { IAMClient, CreateRoleCommand, GetRoleCommand, PutRolePolicyCommand } from '@aws-sdk/client-iam';
import { STSClient, GetCallerIdentityCommand } from '@aws-sdk/client-sts';
import {
  BedrockAgentCoreControlClient, CreateAgentRuntimeCommand, GetAgentRuntimeCommand, ListAgentRuntimesCommand,
} from '@aws-sdk/client-bedrock-agentcore-control';
import { region, repoName, roleName, runtimeName, tags, lifecycle, agentDir, readLocal, writeLocal } from './lib.mjs';

const ecr = new ECRClient({ region });
const iam = new IAMClient({ region });
const ctl = new BedrockAgentCoreControlClient({ region });
const account = (await new STSClient({ region }).send(new GetCallerIdentityCommand({}))).Account;
const tagList = Object.entries(tags).map(([Key, Value]) => ({ Key, Value }));

// 1. ECR
let repo;
try { repo = (await ecr.send(new DescribeRepositoriesCommand({ repositoryNames: [repoName] }))).repositories[0]; } catch (e) {
  if (e.name !== 'RepositoryNotFoundException') throw e;
  repo = (await ecr.send(new CreateRepositoryCommand({ repositoryName: repoName, tags: tagList }))).repository;
}
console.log('ecr: ok');

// 2. 実行ロール（ECR の pull と、ログの書き込みだけ）
let roleArn;
try { roleArn = (await iam.send(new GetRoleCommand({ RoleName: roleName }))).Role.Arn; } catch (e) {
  if (e.name !== 'NoSuchEntityException') throw e;
  roleArn = (await iam.send(new CreateRoleCommand({
    RoleName: roleName,
    Tags: tagList,
    AssumeRolePolicyDocument: JSON.stringify({
      Version: '2012-10-17',
      Statement: [{
        Effect: 'Allow', Principal: { Service: 'bedrock-agentcore.amazonaws.com' }, Action: 'sts:AssumeRole',
        Condition: {
          StringEquals: { 'aws:SourceAccount': account },
          ArnLike: { 'aws:SourceArn': `arn:aws:bedrock-agentcore:${region}:${account}:*` },
        },
      }],
    }),
  }))).Role.Arn;
  await new Promise((r) => setTimeout(r, 10000)); // ロールが行き渡るのを待つ
}
await iam.send(new PutRolePolicyCommand({
  RoleName: roleName, PolicyName: 'probe-u2',
  PolicyDocument: JSON.stringify({
    Version: '2012-10-17',
    Statement: [
      { Effect: 'Allow', Action: ['ecr:BatchGetImage', 'ecr:GetDownloadUrlForLayer'], Resource: repo.repositoryArn },
      { Effect: 'Allow', Action: 'ecr:GetAuthorizationToken', Resource: '*' },
      {
        Effect: 'Allow', Action: ['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents', 'logs:DescribeLogStreams'],
        Resource: `arn:aws:logs:${region}:${account}:log-group:/aws/bedrock-agentcore/runtimes/*`,
      },
    ],
  }),
}));
console.log('role: ok');

// 3. イメージ（x86_64）
const image = `${repo.repositoryUri}:v1`;
if (!readLocal('image.json')) {
  const auth = (await ecr.send(new GetAuthorizationTokenCommand({}))).authorizationData[0];
  const password = Buffer.from(auth.authorizationToken, 'base64').toString('utf8').split(':')[1];
  execFileSync('docker', ['login', '--username', 'AWS', '--password-stdin', auth.proxyEndpoint], { input: password, stdio: ['pipe', 'ignore', 'inherit'] });
  execFileSync('docker', ['build', '--platform', 'linux/amd64', '-t', image, agentDir], { stdio: 'inherit' });
  execFileSync('docker', ['push', image], { stdio: ['ignore', 'ignore', 'inherit'] });
  writeLocal('image.json', { image });
}
console.log('image: ok');

// 4. Runtime
const found = (await ctl.send(new ListAgentRuntimesCommand({}))).agentRuntimes?.find((r) => r.agentRuntimeName === runtimeName);
let runtimeId = found?.agentRuntimeId;
if (!runtimeId) {
  const r = await ctl.send(new CreateAgentRuntimeCommand({
    agentRuntimeName: runtimeName,
    agentRuntimeArtifact: { containerConfiguration: { containerUri: image } },
    roleArn,
    networkConfiguration: { networkMode: 'PUBLIC' },
    protocolConfiguration: { serverProtocol: 'HTTP' },
    lifecycleConfiguration: lifecycle,
    filesystemConfigurations: [{ sessionStorage: { mountPath: '/mnt/workspace' } }],
    cpuConfigurations: [{ architecture: 'X86_64' }],
    platformVersion: 'V2',
    environmentVariables: { PROBE_REV: '1' },
    tags,
  }));
  runtimeId = r.agentRuntimeId;
  console.log('creating runtime', runtimeId, r.status);
}
let rt;
for (;;) {
  rt = await ctl.send(new GetAgentRuntimeCommand({ agentRuntimeId: runtimeId }));
  if (rt.status !== 'CREATING' && rt.status !== 'UPDATING') break;
  await new Promise((r) => setTimeout(r, 15000));
}
console.log(JSON.stringify({
  status: rt.status, failureReason: rt.failureReason, version: rt.agentRuntimeVersion, platformVersion: rt.platformVersion,
  lifecycle: rt.lifecycleConfiguration, filesystem: rt.filesystemConfigurations, cpu: rt.cpuConfigurations,
  workloadIdentity: rt.workloadIdentityDetails?.workloadIdentityArn?.split('/').pop(),
}, null, 2));
writeLocal('runtime.json', { runtimeId, runtimeArn: rt.agentRuntimeArn, workloadIdentityArn: rt.workloadIdentityDetails?.workloadIdentityArn });
if (rt.status !== 'READY') process.exit(1);
