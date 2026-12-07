// カスタムリソース: 身元のプロバイダーとテンプレート、テンプレートを付けた Runtime（作業と会話）を作る。
// CloudFormation の Runtime には身元のテンプレートの項目がないので、SDK で作る（事実 6-1、段階 4a の create.mjs と同じ形）。
// onEvent が作るか更新を始め、isComplete が READY を待つ。消すときは、Runtime、テンプレート、プロバイダーの順に消す。
// 返す値: 各 Runtime の ARN と SPIFFE ID、JWT-SVID の発行元（IdP が JWKS を引く先）。
import {
  CreateWorkloadIdentityProviderCommand, CreateWorkloadIdentityTemplateCommand, DeleteWorkloadIdentityProviderCommand,
  DeleteWorkloadIdentityTemplateCommand, GetWorkloadIdentityProviderCommand, IAMClient, ListWorkloadIdentityProvidersCommand,
  ListWorkloadIdentityTemplatesCommand,
} from '@aws-sdk/client-iam';
import {
  BedrockAgentCoreControlClient, CreateAgentRuntimeCommand, DeleteAgentRuntimeCommand, GetAgentRuntimeCommand,
  ListAgentRuntimesCommand, UpdateAgentRuntimeCommand, type AgentRuntime,
} from '@aws-sdk/client-bedrock-agentcore-control';

const iam = new IAMClient({});
const ctl = new BedrockAgentCoreControlClient({});
const DEFINITION = 'arn:aws:iam::aws:workload-identity-template-definition/bedrock-agentcore.amazonaws.com/runtime/account-provider-default:1';

interface RuntimeSpec {
  name: string;
  roleArn: string;
  env: Record<string, string>;
  description: string;
}

interface Props {
  Account: string;
  Region: string;
  ProviderName: string;
  TemplateName: string;
  ImageUri: string;
  Runtimes: string; // RuntimeSpec[] の JSON
}

type Event = {
  RequestType: 'Create' | 'Update' | 'Delete';
  PhysicalResourceId?: string;
  ResourceProperties: Props & { ServiceToken: string };
};

const PHYSICAL_ID = 'gekko15-agent-runtimes';
const specsOf = (p: Props): RuntimeSpec[] => JSON.parse(p.Runtimes);

async function allRuntimes(): Promise<AgentRuntime[]> {
  const out: AgentRuntime[] = [];
  let nextToken: string | undefined;
  do {
    const r = await ctl.send(new ListAgentRuntimesCommand({ nextToken }));
    out.push(...(r.agentRuntimes ?? []));
    nextToken = r.nextToken;
  } while (nextToken);
  return out;
}

async function findProvider(name: string) {
  let Marker: string | undefined;
  do {
    const r = await iam.send(new ListWorkloadIdentityProvidersCommand({ Marker }));
    const hit = r.WorkloadIdentityProviders?.find((p) => p.ProviderName === name);
    if (hit) return hit;
    Marker = r.IsTruncated ? r.Marker : undefined;
  } while (Marker);
  return undefined;
}

async function findTemplate(name: string, providerArn: string) {
  let Marker: string | undefined;
  do {
    const r = await iam.send(new ListWorkloadIdentityTemplatesCommand({ WorkloadIdentityProviderArn: providerArn, Marker }));
    const hit = r.WorkloadIdentityTemplates?.find((t) => t.Name === name);
    if (hit) return hit;
    Marker = r.IsTruncated ? r.Marker : undefined;
  } while (Marker);
  return undefined;
}

/** プロバイダーとテンプレートを、なければ作る。何度流しても同じものになる。 */
async function ensureIdentity(p: Props) {
  let providerArn = (await findProvider(p.ProviderName))?.Arn;
  if (!providerArn) {
    providerArn = (await iam.send(new CreateWorkloadIdentityProviderCommand({
      ProviderName: p.ProviderName, Scheme: 'SPIFFE', ResourceScope: 'ACCOUNT', WorkloadIdentityDomain: `${p.Account}.aws.internal`,
      Description: 'gekko15 agents',
    }))).Arn!;
    console.log(JSON.stringify({ msg: 'provider created', name: p.ProviderName }));
  }
  const provider = await iam.send(new GetWorkloadIdentityProviderCommand({ WorkloadIdentityProviderArn: providerArn }));
  const issuer = provider.OutboundSigners?.OidcIssuerUri;
  if (!issuer) throw new Error('プロバイダーに JWT-SVID の発行元がない');

  let templateArn = (await findTemplate(p.TemplateName, providerArn))?.Arn;
  if (!templateArn) {
    templateArn = (await iam.send(new CreateWorkloadIdentityTemplateCommand({
      TemplateDefinition: {
        TemplateDefinitionArn: DEFINITION,
        ReplacementValues: { Name: { Values: [p.TemplateName] }, WorkloadIdentityProviderArn: { Values: [providerArn] } },
      },
    }))).Arn!;
    console.log(JSON.stringify({ msg: 'template created', name: p.TemplateName }));
  }
  return { providerArn, templateArn, issuer };
}

function runtimeInput(p: Props, s: RuntimeSpec) {
  return {
    agentRuntimeArtifact: { containerConfiguration: { containerUri: p.ImageUri } },
    roleArn: s.roleArn,
    networkConfiguration: { networkMode: 'PUBLIC' as const },
    protocolConfiguration: { serverProtocol: 'HTTP' as const },
    environmentVariables: s.env,
    description: s.description,
  };
}

export async function onEvent(e: Event) {
  const p = e.ResourceProperties;
  if (e.RequestType === 'Delete') {
    const existing = await allRuntimes();
    for (const s of specsOf(p)) {
      const r = existing.find((x) => x.agentRuntimeName === s.name);
      if (r) await ctl.send(new DeleteAgentRuntimeCommand({ agentRuntimeId: r.agentRuntimeId! }));
    }
    return { PhysicalResourceId: PHYSICAL_ID };
  }
  const { templateArn } = await ensureIdentity(p);
  const existing = await allRuntimes();
  for (const s of specsOf(p)) {
    const r = existing.find((x) => x.agentRuntimeName === s.name);
    if (r) {
      // テンプレートは作ったときのものを保つ（API の説明: 省くと今のテンプレートのまま）。プラットフォームは省いたときの扱いが書かれていないので、明示する
      await ctl.send(new UpdateAgentRuntimeCommand({ agentRuntimeId: r.agentRuntimeId!, platformVersion: 'V2', ...runtimeInput(p, s) }));
      console.log(JSON.stringify({ msg: 'runtime update started', name: s.name }));
    } else {
      await ctl.send(new CreateAgentRuntimeCommand({ agentRuntimeName: s.name, platformVersion: 'V2', workloadIdentityTemplateArn: templateArn, ...runtimeInput(p, s) }));
      console.log(JSON.stringify({ msg: 'runtime create started', name: s.name }));
    }
  }
  return { PhysicalResourceId: PHYSICAL_ID };
}

export async function isComplete(e: Event) {
  const p = e.ResourceProperties;
  const existing = await allRuntimes();
  const mine = specsOf(p).map((s) => ({ s, r: existing.find((x) => x.agentRuntimeName === s.name) }));

  if (e.RequestType === 'Delete') {
    if (mine.some((m) => m.r)) return { IsComplete: false };
    // Runtime が消えてから、テンプレートとプロバイダーを消す。プロバイダーの削除は裏で進む
    const pr = await findProvider(p.ProviderName);
    const t = pr ? await findTemplate(p.TemplateName, pr.Arn!) : undefined;
    if (t) await iam.send(new DeleteWorkloadIdentityTemplateCommand({ WorkloadIdentityTemplateArn: t.Arn! }));
    if (pr) await iam.send(new DeleteWorkloadIdentityProviderCommand({ WorkloadIdentityProviderArn: pr.Arn! }));
    return { IsComplete: true };
  }

  const data: Record<string, string> = {};
  for (const { s, r } of mine) {
    if (!r) throw new Error(`Runtime ${s.name} が一覧にない`);
    const g = await ctl.send(new GetAgentRuntimeCommand({ agentRuntimeId: r.agentRuntimeId! }));
    if (/FAILED/.test(g.status ?? '')) throw new Error(`Runtime ${s.name} が ${g.status}: ${g.failureReason ?? ''}`);
    if (g.status !== 'READY') return { IsComplete: false };
    const key = s.name.replace(/^gekko15_/, '');
    data[`${key}Arn`] = g.agentRuntimeArn!;
    data[`${key}SpiffeId`] = `spiffe://${p.Account}.aws.internal/${p.Region}/bedrock-agentcore/runtime/${s.name}/${g.agentRuntimeId}`;
  }
  const { issuer } = await ensureIdentity(p);
  data.svidIssuer = issuer;
  return { IsComplete: true, Data: data };
}
