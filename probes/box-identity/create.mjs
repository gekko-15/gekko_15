// 段階 4a の試しの、身元の資源を作る（東京）。持ち主が、agentcore deploy の後に流す。
// CloudFormation の Runtime には身元のテンプレートの項目がなく、AgentCore の CLI も付けられない。
// そこで、CLI が作った Runtime（Box つき、テンプレートなし）の設定を写し、テンプレートを付けた V2 の Runtime を SDK で作る。
// 作るもの: 身元のプロバイダー、テンプレート、CLI の実行ロールへのポリシー 1 つ、テンプレートを付けた Runtime。
// 名前と ARN は .state.json（git に入れない）に書く。途中で止まったら、もう一度流すと続きから作る。
import fs from 'node:fs';
import { STSClient, GetCallerIdentityCommand } from '@aws-sdk/client-sts';
import { IAMClient, CreateWorkloadIdentityProviderCommand, CreateWorkloadIdentityTemplateCommand, PutRolePolicyCommand } from '@aws-sdk/client-iam';
import { BedrockAgentCoreControlClient, CreateAgentRuntimeCommand, GetAgentRuntimeCommand, ListAgentRuntimesCommand } from '@aws-sdk/client-bedrock-agentcore-control';

const NAMES = {
  provider: 'gekko15-s4a',
  template: 'gekko15-s4a-runtime',
  policy: 'gekko15-s4a-identity',
  // CLI の実行ロールは、名前が gekko15boxid_default_agent で始まる Runtime にだけ引き受けを許す（信頼ポリシーの aws:SourceArn）
  runtimeName: 'gekko15boxid_default_agent_identity',
  audience: 'gekko15-s4a-idp',
};
const DEFINITION = 'arn:aws:iam::aws:workload-identity-template-definition/bedrock-agentcore.amazonaws.com/runtime/account-provider-default:1';

const statePath = new URL('./.state.json', import.meta.url);
const state = JSON.parse(fs.readFileSync(statePath));
const save = () => fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
const step = (msg) => console.log(`- ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const region = state.region;
const iam = new IAMClient({ region });
const ctl = new BedrockAgentCoreControlClient({ region });

Object.assign(state, NAMES);
state.account ??= (await new STSClient({ region }).send(new GetCallerIdentityCommand({}))).Account;
state.trustDomain ??= `${state.account}.aws.internal`;
save();

// 1. CLI が作った Runtime（Box つき、テンプレートなし）を探し、設定を読む
if (!state.cliRuntimeId) {
  const list = (await ctl.send(new ListAgentRuntimesCommand({}))).agentRuntimes.filter((r) => r.agentRuntimeName.startsWith('gekko15boxid_'));
  const cli = list.find((r) => r.agentRuntimeName !== NAMES.runtimeName);
  if (!cli) { console.error('CLI の Runtime が見つからない。先に contain/ で agentcore deploy を流す'); process.exit(1); }
  state.cliRuntimeId = cli.agentRuntimeId;
  state.cliRuntimeArn = cli.agentRuntimeArn;
  state.cliRuntimeName = cli.agentRuntimeName;
  save();
}
const cli = await ctl.send(new GetAgentRuntimeCommand({ agentRuntimeId: state.cliRuntimeId }));
state.roleArn = cli.roleArn;
save();
step(`CLI の Runtime: ${state.cliRuntimeName}（${cli.platformVersion}、${cli.status}）`);

// 2. 身元のプロバイダーとテンプレート
if (!state.providerArn) {
  const r = await iam.send(new CreateWorkloadIdentityProviderCommand({
    ProviderName: NAMES.provider, Scheme: 'SPIFFE', ResourceScope: 'ACCOUNT', WorkloadIdentityDomain: state.trustDomain,
    Description: 'gekko_15 stage 4a probe',
  }));
  state.providerArn = r.Arn;
  state.issuer = r.OutboundSigners?.OidcIssuerUri;
  save();
  step(`プロバイダーを作った: ${NAMES.provider}`);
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

// 3. CLI の実行ロールに、JWT-SVID を取る権限と、bundle を読む権限を足す（ランチャーが箱の外で使う）
if (!state.policyPut) {
  const roleName = state.roleArn.split('/').pop();
  const policy = {
    Version: '2012-10-17',
    Statement: [
      {
        Sid: 'TokenForProbeIdp', Effect: 'Allow', Action: 'sts:GetWebIdentityToken', Resource: '*',
        Condition: { 'ForAllValues:StringEquals': { 'sts:IdentityTokenAudience': [NAMES.audience] }, Null: { 'sts:IdentityTokenAudience': 'false' } },
      },
      { Sid: 'Bundle', Effect: 'Allow', Action: 's3:GetObject', Resource: `arn:aws:s3:::${state.bucket}/bundles/*` },
    ],
  };
  await iam.send(new PutRolePolicyCommand({ RoleName: roleName, PolicyName: NAMES.policy, PolicyDocument: JSON.stringify(policy) }));
  state.roleName = roleName;
  state.policyPut = true;
  save();
  step(`実行ロール ${roleName} にポリシー ${NAMES.policy} を足した。IAM に行き渡るまで 15 秒待つ`);
  await sleep(15000);
}

// 4. CLI の Runtime の設定を写し、テンプレートを付けた V2 の Runtime を作る
if (!state.runtimeId) {
  const r = await ctl.send(new CreateAgentRuntimeCommand({
    agentRuntimeName: NAMES.runtimeName,
    agentRuntimeArtifact: cli.agentRuntimeArtifact,
    roleArn: cli.roleArn,
    networkConfiguration: cli.networkConfiguration,
    protocolConfiguration: cli.protocolConfiguration,
    lifecycleConfiguration: cli.lifecycleConfiguration,
    ...(cli.requestHeaderConfiguration ? { requestHeaderConfiguration: cli.requestHeaderConfiguration } : {}),
    ...(cli.filesystemConfigurations?.length ? { filesystemConfigurations: cli.filesystemConfigurations } : {}),
    platformVersion: 'V2',
    workloadIdentityTemplateArn: state.templateArn,
    environmentVariables: { ...(cli.environmentVariables ?? {}), PROBE_AUDIENCE: NAMES.audience },
    description: 'gekko_15 stage 4a probe: Box and workload identity on one runtime',
  }));
  state.runtimeId = r.agentRuntimeId;
  state.runtimeArn = r.agentRuntimeArn;
  save();
  step(`Runtime を作り始めた: ${NAMES.runtimeName}`);
}
for (;;) {
  const r = await ctl.send(new GetAgentRuntimeCommand({ agentRuntimeId: state.runtimeId }));
  if (r.status === 'READY') { step('Runtime が READY になった'); break; }
  if (/FAILED/.test(r.status)) { console.error(`Runtime が ${r.status}: ${r.failureReason ?? ''}`); process.exit(1); }
  await sleep(10000);
}
console.log('次は node invoke.mjs u16');
