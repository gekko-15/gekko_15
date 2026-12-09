// gekko のエージェント（段階 4b-5、4c-1c）。イメージ、Box のゲートウェイと 2 つの対象、資源のポリシー、
// 身元のプロバイダーとテンプレート、Runtime 3 つ（作業、会話、報告）、IdP と流れが読む登録を作る。
// 報告の Runtime は、AI の仕事（判断 25）を受け持つ。イメージは同じで、ランチャーの mode を job にする。
// 推論のトークンは、持ち主が scripts/put-inference-token.mjs で AgentCore Identity の API キーとして先に置く（月 0.4 ドルの秘密）。
// イメージの保管庫は既定の暗号化にし、KMS のキーを作らない（計画の 7 節、4b の決めたこと）。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CfnOutput, CfnResource, CustomResource, Duration, Fn, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import * as codebuild from 'aws-cdk-lib/aws-codebuild';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Asset } from 'aws-cdk-lib/aws-s3-assets';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import { Provider } from 'aws-cdk-lib/custom-resources';
import { PARAMS } from './core-stack.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

/** 推論のトークンを置く API キーの資格情報の名前。scripts/put-inference-token.mjs と同じ。 */
export const INFERENCE_CREDENTIAL = 'gekko15-anthropic';
/** IdP が JWT-SVID に求める aud。実行ロールは、この aud の JWT-SVID だけを取れる。 */
export const SVID_AUDIENCE = 'gekko15-idp';
const RUNTIMES = { work: 'gekko15_work', conversation: 'gekko15_conversation', report: 'gekko15_report' } as const;
const ROLE_IDS: Record<keyof typeof RUNTIMES, string> = { work: 'WorkRuntimeRole', conversation: 'ConversationRuntimeRole', report: 'ReportRuntimeRole' };
const GATEWAY_NAME = 'gekko15-box-egress';

export class AgentsStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);
    const { account, region } = this;
    const retention = logs.RetentionDays.TWO_WEEKS;
    const core = (name: string) => Fn.importValue(`Gekko15-${name}`);
    const mcpUrl = core('McpUrl');
    const mcpHost = Fn.select(2, Fn.split('/', mcpUrl));
    const idpIssuer = core('IdpIssuer');
    const artifactBucket = core('ArtifactBucket');
    const runtimeArnPattern = (name: string) => `arn:aws:bedrock-agentcore:${region}:${account}:runtime/${name}*`;

    // --- イメージ（CodeBuild の ARM で作る） ---
    const repo = new ecr.Repository(this, 'AgentImages', {
      repositoryName: 'gekko15/agent',
      encryption: ecr.RepositoryEncryption.AES_256,
      imageScanOnPush: false,
      lifecycleRules: [{ maxImageCount: 2, description: 'keep the last 2 images' }],
      removalPolicy: RemovalPolicy.DESTROY,
      emptyOnDelete: true,
    });
    const source = new Asset(this, 'AgentSource', { path: path.join(ROOT, 'agent'), exclude: ['__pycache__', '.box-dist'] });
    const imageProject = new codebuild.Project(this, 'AgentImageBuild', {
      projectName: 'gekko15-agent-image',
      description: 'Builds the gekko15 agent image (launcher, Box, Claude Code) for ARM',
      environment: { buildImage: codebuild.LinuxArmBuildImage.AMAZON_LINUX_2023_STANDARD_3_0, computeType: codebuild.ComputeType.SMALL, privileged: true },
      timeout: Duration.minutes(30),
      buildSpec: codebuild.BuildSpec.fromObject({
        version: '0.2',
        phases: {
          pre_build: { commands: ['aws ecr get-login-password --region $AWS_DEFAULT_REGION | docker login --username AWS --password-stdin ${IMAGE_URI%%/*}'] },
          build: { commands: ['docker build --build-arg MCP_HOST -t "$IMAGE_URI" .'] },
          post_build: { commands: ['test "$CODEBUILD_BUILD_SUCCEEDING" = 1', 'docker push "$IMAGE_URI"'] },
        },
      }),
      logging: { cloudWatch: { logGroup: new logs.LogGroup(this, 'AgentImageBuildLogs', { retention, removalPolicy: RemovalPolicy.DESTROY }) } },
    });
    repo.grantPullPush(imageProject);
    source.grantRead(imageProject);
    const imageUri = `${repo.repositoryUri}:${source.assetHash.slice(0, 32)}`;

    const nodeFn = (id: string, entry: string, handler: string, timeout: Duration) => new NodejsFunction(this, id, {
      entry: path.join(ROOT, entry), handler, runtime: lambda.Runtime.NODEJS_24_X, architecture: lambda.Architecture.ARM_64, timeout,
      logGroup: new logs.LogGroup(this, `${id}Logs`, { retention, removalPolicy: RemovalPolicy.DESTROY }),
      // 身元の API は新しいので、Lambda に入っている SDK でなく、package.json の版を同梱する
      bundling: { format: OutputFormat.ESM, target: 'node24', externalModules: [], banner: "import{createRequire as __cr}from'module';const require=__cr(import.meta.url);" },
    });
    const provider = (id: string, onEvent: lambda.IFunction, isComplete: lambda.IFunction, total: Duration) => new Provider(this, id, {
      onEventHandler: onEvent, isCompleteHandler: isComplete, queryInterval: Duration.seconds(20), totalTimeout: total,
      logGroup: new logs.LogGroup(this, `${id}Logs`, { retention, removalPolicy: RemovalPolicy.DESTROY }),
    }).serviceToken;

    const buildStart = nodeFn('ImageBuildStart', 'functions/image-build.ts', 'onEvent', Duration.seconds(30));
    const buildWait = nodeFn('ImageBuildWait', 'functions/image-build.ts', 'isComplete', Duration.seconds(30));
    buildStart.addToRolePolicy(new iam.PolicyStatement({ actions: ['codebuild:StartBuild'], resources: [imageProject.projectArn] }));
    buildWait.addToRolePolicy(new iam.PolicyStatement({ actions: ['codebuild:BatchGetBuilds'], resources: [imageProject.projectArn] }));
    const image = new CustomResource(this, 'AgentImage', {
      serviceToken: provider('ImageBuildProvider', buildStart, buildWait, Duration.minutes(40)),
      properties: { ProjectName: imageProject.projectName, SourceBucket: source.s3BucketName, SourceKey: source.s3ObjectKey, ImageUri: imageUri, McpHost: mcpHost },
    });

    // --- Box のゲートウェイ（推論と MCP サーバーへの経路） ---
    const gatewayRole = new iam.Role(this, 'GatewayRole', {
      description: 'Box egress gateway of the gekko15 agents',
      assumedBy: new iam.ServicePrincipal('bedrock-agentcore.amazonaws.com', {
        conditions: { StringEquals: { 'aws:SourceAccount': account }, ArnLike: { 'aws:SourceArn': `arn:aws:bedrock-agentcore:${region}:${account}:gateway/${GATEWAY_NAME}-*` } },
      }),
    });
    const gateway = new CfnResource(this, 'Gateway', {
      type: 'AWS::BedrockAgentCore::Gateway',
      properties: { Name: GATEWAY_NAME, AuthorizerType: 'AWS_IAM', RoleArn: gatewayRole.roleArn, Description: 'Box egress for the gekko15 agents: inference and the MCP server only' },
    });
    const gatewayArn = gateway.getAtt('GatewayArn').toString();
    const gatewayId = gateway.getAtt('GatewayIdentifier').toString();
    const credentialArn = `arn:aws:bedrock-agentcore:${region}:${account}:token-vault/default/apikeycredentialprovider/${INFERENCE_CREDENTIAL}`;
    const directory = `arn:aws:bedrock-agentcore:${region}:${account}:workload-identity-directory/default`;
    gatewayRole.addToPolicy(new iam.PolicyStatement({
      actions: ['bedrock-agentcore:GetResourceApiKey', 'bedrock-agentcore:GetWorkloadAccessToken'],
      resources: [directory, `${directory}/workload-identity/${GATEWAY_NAME}-*`, `arn:aws:bedrock-agentcore:${region}:${account}:token-vault/default`, credentialArn],
    }));
    gatewayRole.addToPolicy(new iam.PolicyStatement({
      actions: ['secretsmanager:GetSecretValue'],
      resources: [`arn:aws:secretsmanager:${region}:${account}:secret:bedrock-agentcore-identity!default/apikey/${INFERENCE_CREDENTIAL}-*`],
    }));
    const mcpTarget = new CfnResource(this, 'TargetMcp', {
      type: 'AWS::BedrockAgentCore::GatewayTarget',
      properties: {
        GatewayIdentifier: gatewayId, Name: 'egress-mcp', Description: 'Passthrough to the gekko15 MCP server',
        TargetConfiguration: { Http: { Passthrough: { Endpoint: Fn.join('', ['https://', mcpHost]), ProtocolType: 'CUSTOM' } } },
      },
    });
    const inferenceTarget = new CfnResource(this, 'TargetInference', {
      type: 'AWS::BedrockAgentCore::GatewayTarget',
      properties: {
        GatewayIdentifier: gatewayId, Name: 'egress-anthropic-subscription', Description: 'Passthrough to the inference API, adding the token outside the box',
        CredentialProviderConfigurations: [{
          CredentialProviderType: 'API_KEY',
          CredentialProvider: { ApiKeyCredentialProvider: { ProviderArn: credentialArn, CredentialLocation: 'HEADER', CredentialParameterName: 'Authorization', CredentialPrefix: 'Bearer' } },
        }],
        TargetConfiguration: { Http: { Passthrough: { Endpoint: 'https://api.anthropic.com', ProtocolType: 'CUSTOM' } } },
      },
    });

    // --- 実行ロール（作業、会話、報告で分ける）。GitHub App の鍵と IdP の鍵は、明示の Deny で読めなくする（R-81） ---
    const executionRole = (key: keyof typeof RUNTIMES) => {
      const role = new iam.Role(this, ROLE_IDS[key], {
        description: `Execution role of the gekko15 ${key} agent runtime`,
        maxSessionDuration: Duration.hours(8),
        assumedBy: new iam.ServicePrincipal('bedrock-agentcore.amazonaws.com', {
          conditions: { StringEquals: { 'aws:SourceAccount': account }, ArnLike: { 'aws:SourceArn': runtimeArnPattern(RUNTIMES[key]) } },
        }),
      });
      const logGroups = `arn:aws:logs:${region}:${account}:log-group:/aws/bedrock-agentcore/runtimes/*`;
      role.addToPolicy(new iam.PolicyStatement({ actions: ['logs:CreateLogGroup', 'logs:DescribeLogStreams'], resources: [logGroups] }));
      role.addToPolicy(new iam.PolicyStatement({ actions: ['logs:DescribeLogGroups'], resources: [`arn:aws:logs:${region}:${account}:log-group:*`] }));
      role.addToPolicy(new iam.PolicyStatement({ actions: ['logs:CreateLogStream', 'logs:PutLogEvents'], resources: [`${logGroups}:log-stream:*`] }));
      // CLI の実行ロールと同じ。Runtime がロググループの資源のポリシーを置くのに使う（初回のデプロイで、ないために拒まれた）
      role.addToPolicy(new iam.PolicyStatement({ actions: ['logs:FilterLogEvents', 'logs:GetLogEvents', 'logs:PutResourcePolicy'], resources: [logGroups] }));
      role.addToPolicy(new iam.PolicyStatement({ actions: ['cloudwatch:PutMetricData'], resources: ['*'], conditions: { StringEquals: { 'cloudwatch:namespace': 'bedrock-agentcore' } } }));
      role.addToPolicy(new iam.PolicyStatement({
        actions: ['bedrock-agentcore:GetWorkloadAccessToken', 'bedrock-agentcore:GetWorkloadAccessTokenForJWT', 'bedrock-agentcore:GetWorkloadAccessTokenForUserId'],
        resources: [directory, `${directory}/workload-identity/*`],
      }));
      repo.grantPull(role);
      role.addToPolicy(new iam.PolicyStatement({ actions: ['bedrock-agentcore:InvokeGateway'], resources: [gatewayArn] }));
      // JWT-SVID は、gekko の IdP 宛てのものだけを取れる
      role.addToPolicy(new iam.PolicyStatement({
        actions: ['sts:GetWebIdentityToken'], resources: ['*'],
        conditions: { 'ForAllValues:StringEquals': { 'sts:IdentityTokenAudience': [SVID_AUDIENCE] }, Null: { 'sts:IdentityTokenAudience': 'false' } },
      }));
      role.addToPolicy(new iam.PolicyStatement({
        effect: iam.Effect.DENY, actions: ['ssm:GetParameter', 'ssm:GetParameters', 'ssm:GetParametersByPath', 'ssm:GetParameterHistory'],
        resources: [`arn:aws:ssm:*:${account}:parameter/gekko15/*`],
      }));
      role.addToPolicy(new iam.PolicyStatement({ effect: iam.Effect.DENY, actions: ['secretsmanager:*', 'kms:Decrypt'], resources: ['*'] }));
      return role;
    };
    const workRole = executionRole('work');
    const conversationRole = executionRole('conversation');
    const reportRole = executionRole('report');
    // 作業のランチャーは、bundle を読む（ワーキングコピーを箱の外で作る）
    workRole.addToPolicy(new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: [Fn.join('', ['arn:aws:s3:::', artifactBucket, '/bundles/*'])] }));

    // ゲートウェイを通れるのは、3 つの実行ロールの、gekko15_ で始まる Runtime のセッションだけ
    const roles = [workRole.roleArn, conversationRole.roleArn, reportRole.roleArn];
    new CfnResource(this, 'GatewayPolicy', {
      type: 'AWS::BedrockAgentCore::ResourcePolicy',
      properties: {
        ResourceArn: gatewayArn,
        Policy: Stack.of(this).toJsonString({
          Version: '2012-10-17',
          Statement: [
            { Sid: 'AllowAgentRuntimes', Effect: 'Allow', Principal: { AWS: roles }, Action: 'bedrock-agentcore:InvokeGateway', Resource: gatewayArn },
            { Sid: 'DenyOtherPrincipals', Effect: 'Deny', Principal: '*', Action: 'bedrock-agentcore:InvokeGateway', Resource: gatewayArn, Condition: { ArnNotEquals: { 'aws:PrincipalArn': roles } } },
            {
              Sid: 'DenyOutsideAgentRuntimeSessions', Effect: 'Deny', Principal: '*', Action: 'bedrock-agentcore:InvokeGateway', Resource: gatewayArn,
              Condition: { ArnNotLike: { 'aws:AgentCoreRuntimeSourceArn': `arn:aws:bedrock-agentcore:${region}:${account}:runtime/gekko15_*` } },
            },
          ],
        }),
      },
    });

    // --- 身元のプロバイダーとテンプレート、Runtime（SDK で作る） ---
    const runtimesStart = nodeFn('RuntimesStart', 'functions/agent-runtimes.ts', 'onEvent', Duration.minutes(2));
    const runtimesWait = nodeFn('RuntimesWait', 'functions/agent-runtimes.ts', 'isComplete', Duration.minutes(2));
    for (const f of [runtimesStart, runtimesWait]) {
      f.addToRolePolicy(new iam.PolicyStatement({ actions: ['iam:*WorkloadIdentityProvider*', 'iam:*WorkloadIdentityTemplate*', 'iam:ListWorkloadIdentityProviders', 'iam:ListWorkloadIdentityTemplates'], resources: ['*'] }));
      f.addToRolePolicy(new iam.PolicyStatement({
        // CreateAgentRuntime は既定のエンドポイントも作るので、エンドポイントの操作も要る（デプロイで確かめた）
        actions: ['bedrock-agentcore:CreateAgentRuntime', 'bedrock-agentcore:UpdateAgentRuntime', 'bedrock-agentcore:GetAgentRuntime', 'bedrock-agentcore:DeleteAgentRuntime', 'bedrock-agentcore:ListAgentRuntimes',
          'bedrock-agentcore:CreateAgentRuntimeEndpoint', 'bedrock-agentcore:UpdateAgentRuntimeEndpoint', 'bedrock-agentcore:GetAgentRuntimeEndpoint', 'bedrock-agentcore:DeleteAgentRuntimeEndpoint', 'bedrock-agentcore:ListAgentRuntimeEndpoints',
          'bedrock-agentcore:CreateWorkloadIdentity', 'bedrock-agentcore:UpdateWorkloadIdentity', 'bedrock-agentcore:GetWorkloadIdentity', 'bedrock-agentcore:DeleteWorkloadIdentity'],
        resources: ['*'],
      }));
      f.addToRolePolicy(new iam.PolicyStatement({ actions: ['iam:PassRole'], resources: roles, conditions: { StringEquals: { 'iam:PassedToService': 'bedrock-agentcore.amazonaws.com' } } }));
      f.addToRolePolicy(new iam.PolicyStatement({ actions: ['iam:CreateServiceLinkedRole'], resources: ['*'], conditions: { StringLike: { 'iam:AWSServiceName': 'bedrock-agentcore.amazonaws.com' } } }));
    }
    const gatewayUrl = gateway.getAtt('GatewayUrl').toString();
    const env = (role: keyof typeof RUNTIMES) => ({
      GEKKO_AGENT_ROLE: role, GEKKO_IDP_URL: idpIssuer, GEKKO_MCP_URL: mcpUrl, GEKKO_SVID_AUDIENCE: SVID_AUDIENCE,
      AGENTCORE_GATEWAY_BOX_URL: gatewayUrl, AGENTCORE_GATEWAY_BOX_ARN: gatewayArn, AGENTCORE_GATEWAY_BOX_AUTH_TYPE: 'AWS_IAM',
      CREDENTIAL_ANTHROPIC_SUBSCRIPTION_NAME: INFERENCE_CREDENTIAL,
    });
    const runtimes = new CustomResource(this, 'AgentRuntimes', {
      serviceToken: provider('RuntimesProvider', runtimesStart, runtimesWait, Duration.minutes(30)),
      properties: {
        Account: account, Region: region, ProviderName: 'gekko15', TemplateName: 'gekko15-runtime', ImageUri: image.getAttString('ImageUri'),
        Runtimes: Stack.of(this).toJsonString([
          { name: RUNTIMES.work, roleArn: workRole.roleArn, env: env('work'), description: 'gekko15 work agent: works on an approved work ticket in a box' },
          { name: RUNTIMES.conversation, roleArn: conversationRole.roleArn, env: env('conversation'), description: 'gekko15 conversation agent: files change tickets on behalf of a person' },
          { name: RUNTIMES.report, roleArn: reportRole.roleArn, env: env('report'), description: 'gekko15 report agent: runs AI jobs (plan drafts, bundle proposals) as the system' },
        ]),
      },
    });
    // ロールのポリシーとゲートウェイがそろってから、Runtime を作る
    runtimes.node.addDependency(workRole, conversationRole, reportRole, mcpTarget, inferenceTarget);

    // --- 登録（IdP が JWT-SVID を確かめ、流れが作業の Runtime を呼ぶのに使う） ---
    new ssm.StringParameter(this, 'AgentsParam', {
      parameterName: PARAMS.agents,
      description: 'gekko15 IdP: SVID issuer and the registered agents',
      stringValue: Stack.of(this).toJsonString({
        svidIssuer: runtimes.getAttString('svidIssuer'), svidAudience: SVID_AUDIENCE,
        agents: [
          { spiffeId: runtimes.getAttString('workSpiffeId'), agent: 'work', role: 'work' },
          { spiffeId: runtimes.getAttString('conversationSpiffeId'), agent: 'conversation', role: 'conversation' },
          { spiffeId: runtimes.getAttString('reportSpiffeId'), agent: 'report', role: 'report' },
        ],
      }),
    });
    new ssm.StringParameter(this, 'WorkRuntimeParam', { parameterName: PARAMS.workRuntime, stringValue: runtimes.getAttString('workArn') });
    new ssm.StringParameter(this, 'ConversationRuntimeParam', { parameterName: PARAMS.conversationRuntime, stringValue: runtimes.getAttString('conversationArn') });
    new ssm.StringParameter(this, 'ReportRuntimeParam', { parameterName: PARAMS.reportRuntime, stringValue: runtimes.getAttString('reportArn') });

    new CfnOutput(this, 'WorkRuntimeArn', { value: runtimes.getAttString('workArn') });
    new CfnOutput(this, 'ConversationRuntimeArn', { value: runtimes.getAttString('conversationArn') });
    new CfnOutput(this, 'WorkRuntimeRoleArn', { value: workRole.roleArn });
    new CfnOutput(this, 'ConversationRuntimeRoleArn', { value: conversationRole.roleArn });
    new CfnOutput(this, 'ReportRuntimeArn', { value: runtimes.getAttString('reportArn') });
    new CfnOutput(this, 'ReportRuntimeRoleArn', { value: reportRole.roleArn });
    new CfnOutput(this, 'ImageUri', { value: image.getAttString('ImageUri') });
  }
}
