// 段階 2.7 の身元の試しの資源を作る（東京）。持ち主が流す。
// 作るもの: 身元のプロバイダー、テンプレート、実行ロール、コードの zip（CDK の bootstrap のバケットに置く）、
// テンプレートを付けた V2 の Runtime。作った名前と ARN は .state.json（git に入れない）に書く。
// 途中で止まったら、もう一度流すと、.state.json にあるものは飛ばして続きから作る。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { STSClient, GetCallerIdentityCommand } from '@aws-sdk/client-sts';
import { IAMClient, CreateWorkloadIdentityProviderCommand, CreateWorkloadIdentityTemplateCommand, CreateRoleCommand, PutRolePolicyCommand } from '@aws-sdk/client-iam';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { BedrockAgentCoreControlClient, CreateAgentRuntimeCommand, GetAgentRuntimeCommand } from '@aws-sdk/client-bedrock-agentcore-control';

const region = 'ap-northeast-1';
const NAMES = {
  provider: 'gekko15-probe',
  template: 'gekko15-probe-runtime',
  role: 'gekko15-identity-probe',
  runtimeName: 'gekko15_identity_probe',
  audience: 'gekko15-probe-idp',
  codeKey: 'gekko15-identity-probe/agent.zip',
};
const DEFINITION = 'arn:aws:iam::aws:workload-identity-template-definition/bedrock-agentcore.amazonaws.com/runtime/account-provider-default:1';

const statePath = new URL('./.state.json', import.meta.url);
const state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath)) : {};
const save = () => fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
const step = (msg) => console.log(`- ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const iam = new IAMClient({ region });
const s3 = new S3Client({ region });
const ctl = new BedrockAgentCoreControlClient({ region });

Object.assign(state, NAMES, { region });
state.account ??= (await new STSClient({ region }).send(new GetCallerIdentityCommand({}))).Account;
state.trustDomain ??= `${state.account}.aws.internal`;
save();

if (!state.providerArn) {
  const r = await iam.send(new CreateWorkloadIdentityProviderCommand({
    ProviderName: NAMES.provider, Scheme: 'SPIFFE', ResourceScope: 'ACCOUNT', WorkloadIdentityDomain: state.trustDomain,
    Description: 'gekko_15 stage 2.7 probe',
  }));
  state.providerArn = r.Arn;
  state.issuer = r.OutboundSigners?.OidcIssuerUri;
  save();
  step(`プロバイダーを作った: ${NAMES.provider}（発行元 ${state.issuer}）`);
}

if (!state.templateArn) {
  const r = await iam.send(new CreateWorkloadIdentityTemplateCommand({
    TemplateDefinition: {
      TemplateDefinitionArn: DEFINITION,
      ReplacementValues: { Name: { Values: [NAMES.template] }, WorkloadIdentityProviderArn: { Values: [state.providerArn] } },
    },
  }));
  state.templateArn = r.Arn;
  save();
  step(`テンプレートを作った: ${NAMES.template}`);
}

if (!state.bucket) {
  const out = (await new CloudFormationClient({ region }).send(new DescribeStacksCommand({ StackName: 'CDKToolkit' }))).Stacks[0].Outputs;
  state.bucket = out.find((o) => o.OutputKey === 'BucketName').OutputValue;
  save();
}

if (!state.roleArn) {
  const trust = {
    Version: '2012-10-17',
    Statement: [{
      Effect: 'Allow', Principal: { Service: 'bedrock-agentcore.amazonaws.com' }, Action: 'sts:AssumeRole',
      Condition: { StringEquals: { 'aws:SourceAccount': state.account } },
    }],
  };
  const r = await iam.send(new CreateRoleCommand({ RoleName: NAMES.role, AssumeRolePolicyDocument: JSON.stringify(trust), Description: 'gekko_15 stage 2.7 identity probe' }));
  const policy = {
    Version: '2012-10-17',
    Statement: [
      {
        Sid: 'Logs', Effect: 'Allow',
        Action: ['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents', 'logs:DescribeLogStreams'],
        Resource: `arn:aws:logs:${region}:${state.account}:log-group:/aws/bedrock-agentcore/runtimes/*`,
      },
      { Sid: 'Code', Effect: 'Allow', Action: 's3:GetObject', Resource: `arn:aws:s3:::${state.bucket}/${NAMES.codeKey}` },
      {
        Sid: 'TokenForProbeIdp', Effect: 'Allow', Action: 'sts:GetWebIdentityToken', Resource: '*',
        Condition: { 'ForAllValues:StringEquals': { 'sts:IdentityTokenAudience': [NAMES.audience] }, Null: { 'sts:IdentityTokenAudience': 'false' } },
      },
    ],
  };
  await iam.send(new PutRolePolicyCommand({ RoleName: NAMES.role, PolicyName: 'probe', PolicyDocument: JSON.stringify(policy) }));
  state.roleArn = r.Role.Arn;
  save();
  step(`実行ロールを作った: ${NAMES.role}。IAM に行き渡るまで 15 秒待つ`);
  await sleep(15000);
}

if (!state.codeUploaded) {
  const build = new URL('./.build/', import.meta.url).pathname;
  fs.rmSync(build, { recursive: true, force: true });
  fs.mkdirSync(`${build}pkg`, { recursive: true });
  const run = (cmd, args) => {
    const r = spawnSync(cmd, args, { stdio: 'inherit' });
    if (r.status !== 0) throw new Error(`${cmd} が失敗した`);
  };
  run('uv', ['pip', 'install', '--quiet', '--target', `${build}pkg`, '--python-platform', 'aarch64-manylinux2014', '--python-version', '3.13',
    '--only-binary', ':all:', '-r', new URL('./agent/requirements.txt', import.meta.url).pathname]);
  fs.copyFileSync(new URL('./agent/main.py', import.meta.url), `${build}pkg/main.py`);
  run('python3', ['-I', '-c', `import shutil; shutil.make_archive("${build}agent", "zip", "${build}pkg")`]);
  await s3.send(new PutObjectCommand({ Bucket: state.bucket, Key: NAMES.codeKey, Body: fs.readFileSync(`${build}agent.zip`) }));
  state.codeUploaded = true;
  save();
  step(`コードを置いた: s3://${state.bucket}/${NAMES.codeKey}`);
}

if (!state.runtimeId) {
  const r = await ctl.send(new CreateAgentRuntimeCommand({
    agentRuntimeName: NAMES.runtimeName,
    agentRuntimeArtifact: { codeConfiguration: { code: { s3: { bucket: state.bucket, prefix: NAMES.codeKey } }, runtime: 'PYTHON_3_13', entryPoint: ['main.py'] } },
    roleArn: state.roleArn,
    networkConfiguration: { networkMode: 'PUBLIC' },
    protocolConfiguration: { serverProtocol: 'HTTP' },
    platformVersion: 'V2',
    workloadIdentityTemplateArn: state.templateArn,
    environmentVariables: { PROBE_AUDIENCE: NAMES.audience },
    description: 'gekko_15 stage 2.7 identity probe',
  }));
  state.runtimeId = r.agentRuntimeId;
  state.runtimeArn = r.agentRuntimeArn;
  save();
  step(`Runtime を作り始めた: ${state.runtimeId}`);
}

for (;;) {
  const r = await ctl.send(new GetAgentRuntimeCommand({ agentRuntimeId: state.runtimeId }));
  if (r.status === 'READY') { step('Runtime が READY になった'); break; }
  if (/FAILED/.test(r.status)) { console.error(`Runtime が ${r.status}: ${r.failureReason ?? ''}`); process.exit(1); }
  await sleep(10000);
}
console.log('次は node invoke.mjs');
