// gekko の中核（段階 4b-3）。記録、人のログイン、署名を確かめるサービス、IdP、MCP サーバー、アプリの API、
// 流れ、CodeBuild、コミットとマージのサービス、画面の配信を作る。エージェント（Runtime と Box）は別のスタック（4b-5）。
// どの部品も使った分だけの課金で、月額の固定費がかかる部品を置かない（判断 4）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CfnOutput, CustomResource, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as codebuild from 'aws-cdk-lib/aws-codebuild';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { Asset } from 'aws-cdk-lib/aws-s3-assets';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import * as tasks from 'aws-cdk-lib/aws-stepfunctions-tasks';
import { Provider } from 'aws-cdk-lib/custom-resources';
import { AGENT_MANIFEST } from './agent-manifest.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

export interface CoreProps extends StackProps {
  /** 対象のリポジトリ（owner/name）。段階 4 は sample-api の 1 つだけ。 */
  repo: string;
  /** 対象のアプリのテスト用のテーブル（段階 2.5 のスタック）。 */
  testTableName: string;
  /** デプロイのロールが触れてよい資源の名前の接頭辞（対象のアプリのスタック）。 */
  appStackPrefix: string;
  /** ログインの画面のドメインの接頭辞。アカウント ID を URL に出さないため、ハッシュから作る。 */
  loginDomainPrefix: string;
}

export const PARAMS = {
  idpKey: '/gekko15/idp/signing-key',
  agents: '/gekko15/idp/agents',
  workRuntime: '/gekko15/agents/work/runtime-arn',
  conversationRuntime: '/gekko15/agents/conversation/runtime-arn',
  reportRuntime: '/gekko15/agents/report/runtime-arn',
  loginClients: '/gekko15/login/clients',
};
export const MCP_AUDIENCE = 'gekko15-mcp';
export const FLOW_NAMES = { work: 'gekko15-work', adopt: 'gekko15-adopt', merge: 'gekko15-merge', release: 'gekko15-release' };

export class CoreStack extends Stack {
  constructor(scope: Construct, id: string, props: CoreProps) {
    super(scope, id, props);
    const { region, account } = this;
    const repoUrl = `https://github.com/${props.repo}.git`;
    const retention = logs.RetentionDays.TWO_WEEKS;

    // --- 記録 ---
    const table = new dynamodb.TableV2(this, 'Table', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      timeToLiveAttribute: 'expiresAt',
      removalPolicy: RemovalPolicy.DESTROY,
    });
    // 承認を待つ流れのタスクトークン。署名を確かめるサービスだけが読み書きする（判断 19）
    const waits = new dynamodb.TableV2(this, 'Waits', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      removalPolicy: RemovalPolicy.DESTROY,
    });
    // 文書、署名、差分、ビルドとデプロイの結果。Object Lock のガバナンスのモードで、保持は 1 日。
    // 片付けのときは、持ち主がガバナンスを外す権限で消す
    const records = new s3.Bucket(this, 'Records', {
      objectLockEnabled: true,
      objectLockDefaultRetention: s3.ObjectLockRetention.governance(Duration.days(1)),
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    // bundle、パッチ、ランナーの結果。上書きしてよいもの
    const artifacts = new s3.Bucket(this, 'Artifacts', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      lifecycleRules: [{ expiration: Duration.days(30) }],
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // --- 画面の配信（中身は 4b-6 で置く）。WebAuthn の RP ID と origin が、この配信のドメインになる ---
    const web = new s3.Bucket(this, 'Web', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    const cdn = new cloudfront.Distribution(this, 'Cdn', {
      defaultBehavior: { origin: origins.S3BucketOrigin.withOriginAccessControl(web), viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS },
      defaultRootObject: 'index.html',
      priceClass: cloudfront.PriceClass.PRICE_CLASS_200,
    });
    const appOrigin = `https://${cdn.distributionDomainName}`;

    // --- 人のログイン（Essentials。月額の固定料金なし。事実 6-6） ---
    // アプリのクライアントを 2 つに分ける（R-94、R-95）。トークンには認証の方法の項目がないので、client_id で見分ける。
    //   Web（登録のクライアント）: 管理されたログインとパスワード。トークンは、初めの passkey の登録にしか使えない。
    //     passkey を持つ人のログインは、認証の前のトリガーが拒む
    //   Passkey: カスタムの認証だけ。トリガー（下の LoginPasskey）が、アプリが登録した passkey を確かめた後にしかトークンを出さない
    const pool = new cognito.UserPool(this, 'Users', {
      featurePlan: cognito.FeaturePlan.ESSENTIALS,
      selfSignUpEnabled: false,
      signInAliases: { username: true },
      signInPolicy: { allowedFirstAuthFactors: { password: true } },
      accountRecovery: cognito.AccountRecovery.NONE,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    for (const g of ['developer', 'approver', 'librarian', 'auditor']) new cognito.CfnUserPoolGroup(this, `Group-${g}`, { userPoolId: pool.userPoolId, groupName: g });
    const domain = pool.addDomain('Domain', {
      cognitoDomain: { domainPrefix: props.loginDomainPrefix },
      managedLoginVersion: cognito.ManagedLoginVersion.NEWER_MANAGED_LOGIN,
    });
    const client = pool.addClient('Web', {
      generateSecret: false,
      authFlows: { user: true },
      oAuth: { flows: { authorizationCodeGrant: true }, scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.PROFILE], callbackUrls: [`${appOrigin}/`], logoutUrls: [`${appOrigin}/`] },
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
    });
    const passkeyClient = pool.addClient('Passkey', {
      generateSecret: false,
      authFlows: { custom: true },
      disableOAuth: true,
      preventUserExistenceErrors: true,
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.hours(1),
    });
    // トリガーは、クライアントの ID をこのパラメーターから読む。環境変数に入れると、プール、トリガー、クライアントの依存が循環する
    new ssm.StringParameter(this, 'LoginClients', {
      parameterName: PARAMS.loginClients,
      stringValue: Stack.of(this).toJsonString({ passkey: passkeyClient.userPoolClientId, enroll: client.userPoolClientId }),
    });
    new cognito.CfnManagedLoginBranding(this, 'LoginBranding', { userPoolId: pool.userPoolId, clientId: client.userPoolClientId, useCognitoProvidedValues: true });
    const cognitoIssuer = `https://cognito-idp.${region}.amazonaws.com/${pool.userPoolId}`;

    // --- API（IdP、アプリの API、署名を確かめるサービス） ---
    const api = new apigw.HttpApi(this, 'Api', {
      corsPreflight: { allowOrigins: [appOrigin], allowMethods: [apigw.CorsHttpMethod.ANY], allowHeaders: ['authorization', 'content-type'], maxAge: Duration.hours(1) },
    });
    const idpIssuer = `${api.apiEndpoint}/idp`;

    // --- Lambda ---
    // bundleSdk: Lambda のランタイムに入る SDK の版は決まっていない（ランタイムの版とリージョンで変わる）。
    // AgentCore の SDK のように新しいクライアントを使う関数は、SDK も束ねて持つ
    const fn = (id: string, entry: string, handler: string, env: Record<string, string>, timeout = Duration.seconds(30), bundleSdk = false) =>
      new NodejsFunction(this, id, {
        entry: path.join(ROOT, entry), handler, runtime: lambda.Runtime.NODEJS_24_X, architecture: lambda.Architecture.ARM_64,
        memorySize: 512, timeout,
        logGroup: new logs.LogGroup(this, `${id}Logs`, { retention, removalPolicy: RemovalPolicy.DESTROY }),
        environment: { TABLE_NAME: table.tableName, ...env },
        bundling: {
          format: OutputFormat.ESM, target: 'node24', mainFields: ['module', 'main'], minify: false, sourceMap: false,
          banner: "import{createRequire as __cr}from'module';const require=__cr(import.meta.url);",
          ...(bundleSdk ? { externalModules: [] } : {}),
        },
      });

    const idpFn = fn('Idp', 'functions/idp.ts', 'handler', {
      IDP_KEY_PARAM: PARAMS.idpKey, AGENTS_PARAM: PARAMS.agents, IDP_ISSUER: idpIssuer, MCP_AUDIENCE,
      COGNITO_ISSUER: cognitoIssuer, COGNITO_CLIENT_ID: passkeyClient.userPoolClientId,
    });
    table.grantReadData(idpFn);
    idpFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['ssm:GetParameter'], resources: [this.param(PARAMS.idpKey), this.param(PARAMS.agents)] }));

    const pipelineEnv = { ARTIFACT_BUCKET: artifacts.bucketName, RECORD_BUCKET: records.bucketName, REPO: props.repo };

    // --- CodeBuild（EC2 の arm、small。事実 3-1）。ランナーは gekko の資産で、対象のリポジトリのものを使わない ---
    const runner = new Asset(this, 'Runner', { path: path.join(ROOT, 'build/runner') });
    const buildSpec = codebuild.BuildSpec.fromObject({ version: '0.2', phases: { build: { commands: ['node "$CODEBUILD_SRC_DIR/runner.mjs"'] } } });
    const environment = { buildImage: codebuild.LinuxArmBuildImage.AMAZON_LINUX_2023_STANDARD_3_0, computeType: codebuild.ComputeType.SMALL };
    const pipeline = new codebuild.Project(this, 'Pipeline', {
      source: codebuild.Source.s3({ bucket: runner.bucket, path: runner.s3ObjectKey }),
      buildSpec, environment, timeout: Duration.minutes(20),
      environmentVariables: {
        REPO_URL: { value: repoUrl }, ARTIFACT_BUCKET: { value: artifacts.bucketName }, RECORD_BUCKET: { value: records.bucketName },
        TEST_TABLE_NAME: { value: props.testTableName }, MODE: { value: 'test' },
      },
      logging: { cloudWatch: { logGroup: new logs.LogGroup(this, 'PipelineLogs', { retention, removalPolicy: RemovalPolicy.DESTROY }) } },
    });
    artifacts.grantReadWrite(pipeline);
    records.grantRead(pipeline, 'diffs/*');
    pipeline.addToRolePolicy(new iam.PolicyStatement({
      actions: ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:DeleteItem', 'dynamodb:UpdateItem', 'dynamodb:Query', 'dynamodb:Scan'],
      resources: [`arn:aws:dynamodb:${region}:${account}:table/${props.testTableName}`],
    }));

    // デプロイのロール: 対象のアプリの資源だけを変えられ、gekko の資源には permissions boundary で触れない（判断 13）
    const p = props.appStackPrefix;
    const boundary = new iam.ManagedPolicy(this, 'DeployBoundary', {
      statements: [
        new iam.PolicyStatement({ actions: ['*'], resources: ['*'] }),
        new iam.PolicyStatement({
          effect: iam.Effect.DENY,
          actions: ['*'],
          resources: [
            `arn:aws:ssm:*:${account}:parameter/gekko15/*`, `arn:aws:dynamodb:*:${account}:table/Gekko15*`, `arn:aws:dynamodb:*:${account}:table/gekko15*`,
            `arn:aws:lambda:*:${account}:function:Gekko15*`, `arn:aws:iam::${account}:role/Gekko15*`, `arn:aws:cloudformation:*:${account}:stack/Gekko15*/*`,
            `arn:aws:apigateway:${region}::/apis/${api.apiId}`, `arn:aws:apigateway:${region}::/apis/${api.apiId}/*`,
          ],
        }),
        new iam.PolicyStatement({ effect: iam.Effect.DENY, actions: ['states:*', 'bedrock-agentcore:*', 'cognito-idp:*', 'secretsmanager:*'], resources: ['*'] }),
        // S3 は、対象のアプリのバケット、ランナーの結果（results/）、ビルドの元（CDK の資産のバケット）だけ。
        // gekko の記録、画面、成果物のほかの接頭辞（bundle、パッチ、コミットにするファイル）には触れない
        new iam.PolicyStatement({
          effect: iam.Effect.DENY,
          actions: ['s3:*'],
          notResources: [
            `arn:aws:s3:::${p}-*`, `arn:aws:s3:::${p}-*/*`, artifacts.arnForObjects('results/*'),
            `arn:aws:s3:::cdk-*-assets-${account}-${region}`, `arn:aws:s3:::cdk-*-assets-${account}-${region}/*`,
          ],
        }),
        // KMS は、S3 と Lambda を通した利用だけ。CDK の資産のバケットは S3 の既定のキーで、Lambda の環境変数は Lambda の既定のキーで暗号化する。
        // Lambda を通した利用を断ると、環境変数の更新は成功と返りながら、値が前のまま残った（事実 7-5）
        new iam.PolicyStatement({ effect: iam.Effect.DENY, actions: ['kms:*'], resources: ['*'], conditions: { StringNotEquals: { 'kms:ViaService': [`s3.${region}.amazonaws.com`, `lambda.${region}.amazonaws.com`] } } }),
      ],
    });
    const deployRole = new iam.Role(this, 'DeployRole', { assumedBy: new iam.ServicePrincipal('codebuild.amazonaws.com'), permissionsBoundary: boundary });
    deployRole.addToPolicy(new iam.PolicyStatement({ actions: ['cloudformation:*'], resources: [`arn:aws:cloudformation:${region}:${account}:stack/${p}*/*`] }));
    deployRole.addToPolicy(new iam.PolicyStatement({ actions: ['cloudformation:ValidateTemplate', 'cloudformation:GetTemplateSummary', 'logs:DescribeLogGroups'], resources: ['*'] }));
    deployRole.addToPolicy(new iam.PolicyStatement({ actions: ['s3:*'], resources: [`arn:aws:s3:::${p}-*`, `arn:aws:s3:::${p}-*/*`] }));
    deployRole.addToPolicy(new iam.PolicyStatement({ actions: ['lambda:*'], resources: [`arn:aws:lambda:${region}:${account}:function:${p}-*`] }));
    deployRole.addToPolicy(new iam.PolicyStatement({ actions: ['dynamodb:*'], resources: [`arn:aws:dynamodb:${region}:${account}:table/${p}-*`] }));
    deployRole.addToPolicy(new iam.PolicyStatement({ actions: ['logs:*'], resources: [`arn:aws:logs:${region}:${account}:log-group:${p}-*`, `arn:aws:logs:${region}:${account}:log-group:${p}-*:*`] }));
    deployRole.addToPolicy(new iam.PolicyStatement({
      actions: ['iam:CreateRole', 'iam:DeleteRole', 'iam:GetRole', 'iam:PassRole', 'iam:PutRolePolicy', 'iam:DeleteRolePolicy', 'iam:GetRolePolicy', 'iam:TagRole', 'iam:UntagRole', 'iam:UpdateAssumeRolePolicy'],
      resources: [`arn:aws:iam::${account}:role/${p}-*`],
    }));
    deployRole.addToPolicy(new iam.PolicyStatement({ actions: ['apigateway:GET', 'apigateway:POST', 'apigateway:PUT', 'apigateway:PATCH', 'apigateway:DELETE', 'apigateway:TagResource'], resources: [`arn:aws:apigateway:${region}::/apis`, `arn:aws:apigateway:${region}::/apis/*`, `arn:aws:apigateway:${region}::/tags/*`] }));
    const deploy = new codebuild.Project(this, 'Deploy', {
      source: codebuild.Source.s3({ bucket: runner.bucket, path: runner.s3ObjectKey }),
      buildSpec, environment, timeout: Duration.minutes(30), role: deployRole,
      environmentVariables: { REPO_URL: { value: repoUrl }, ARTIFACT_BUCKET: { value: artifacts.bucketName }, MODE: { value: 'deploy' } },
      logging: { cloudWatch: { logGroup: new logs.LogGroup(this, 'DeployLogs', { retention, removalPolicy: RemovalPolicy.DESTROY }) } },
    });
    artifacts.grantReadWrite(deployRole, 'results/*');

    // --- MCP サーバー（関数 URL。テストの待ちが API Gateway の 30 秒を超えうる） ---
    const mcpFn = fn('Mcp', 'functions/mcp.ts', 'handler', { ...pipelineEnv, IDP_ISSUER: idpIssuer, MCP_AUDIENCE, PIPELINE_PROJECT: pipeline.projectName }, Duration.minutes(14));
    table.grantReadWriteData(mcpFn);
    artifacts.grantReadWrite(mcpFn);
    records.grantPut(mcpFn, 'diffs/*');
    records.grantPut(mcpFn, 'reports/*');
    mcpFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['codebuild:StartBuild', 'codebuild:BatchGetBuilds'], resources: [pipeline.projectArn] }));
    const mcpUrl = mcpFn.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.NONE });

    // --- 流れの手順、コミットとマージのサービス ---
    const flowFn = fn('Flow', 'functions/flow.ts', 'handler', { ...pipelineEnv, WORK_RUNTIME_PARAM: PARAMS.workRuntime }, Duration.minutes(2), true);
    table.grantReadWriteData(flowFn);
    artifacts.grantRead(flowFn);
    records.grantPut(flowFn);
    flowFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['ssm:GetParameter'], resources: [this.param(PARAMS.workRuntime)] }));
    flowFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['bedrock-agentcore:InvokeAgentRuntime', 'bedrock-agentcore:StopRuntimeSession'], resources: [`arn:aws:bedrock-agentcore:${region}:${account}:runtime/gekko15_*`] }));

    const writerFn = fn('Writer', 'functions/git.ts', 'writer', pipelineEnv, Duration.minutes(2));
    const mergerFn = fn('Merger', 'functions/git.ts', 'merger', pipelineEnv, Duration.minutes(1));
    for (const [f, role] of [[writerFn, 'writer'], [mergerFn, 'merger']] as const) {
      table.grantReadWriteData(f);
      artifacts.grantRead(f);
      records.grantPut(f);
      // App の鍵は、その App の Lambda だけが読める
      f.addToRolePolicy(new iam.PolicyStatement({ actions: ['ssm:GetParameter'], resources: [this.param(`/gekko15/github/${role}/app-id`), this.param(`/gekko15/github/${role}/private-key`)] }));
    }

    // --- 署名を確かめるサービスと、アプリの API ---
    const sigFn = fn('Signature', 'functions/signature.ts', 'handler', { ...pipelineEnv, WAIT_TABLE_NAME: waits.tableName, RP_ID: cdn.distributionDomainName, APP_ORIGIN: appOrigin, PASSKEY_CLIENT_ID: passkeyClient.userPoolClientId });
    table.grantReadWriteData(sigFn);
    waits.grantReadWriteData(sigFn);
    records.grantPut(sigFn);
    // 仕事の Lambda（AI の仕事。判断 25）。積んだ部品が非同期で起こし、再試行しない。報告の Runtime を呼び、期限（8 分）を過ぎたら止める
    const jobFn = fn('Job', 'functions/job.ts', 'handler', { ...pipelineEnv, REPORT_RUNTIME_PARAM: PARAMS.reportRuntime }, Duration.minutes(12), true);
    jobFn.configureAsyncInvoke({ retryAttempts: 0, maxEventAge: Duration.minutes(10) });
    table.grantReadWriteData(jobFn);
    records.grantRead(jobFn, 'documents/*');
    jobFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['ssm:GetParameter'], resources: [this.param(PARAMS.reportRuntime)] }));
    jobFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['bedrock-agentcore:InvokeAgentRuntime', 'bedrock-agentcore:StopRuntimeSession'], resources: [`arn:aws:bedrock-agentcore:${region}:${account}:runtime/gekko15_report-*`] }));

    // チャットの Lambda（関数 URL で応答を流す。判断 27）。人間のトークンはコードで確かめる（lib/cognito-auth.ts）。
    // 流している間と、その後のまとめの更新の間、動き続ける。再試行は起きない（同期の呼び出し）
    const chatFn = fn('Chat', 'functions/chat.ts', 'handler', {
      CONVERSATION_RUNTIME_PARAM: PARAMS.conversationRuntime, COGNITO_ISSUER: cognitoIssuer, PASSKEY_CLIENT_ID: passkeyClient.userPoolClientId, REPO: props.repo,
      JOB_FUNCTION: jobFn.functionName,
    }, Duration.minutes(8), true);
    table.grantReadWriteData(chatFn);
    jobFn.grantInvoke(chatFn); // カードで束ねると、計画の仕事を積む
    chatFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['ssm:GetParameter'], resources: [this.param(PARAMS.conversationRuntime)] }));
    // 資源の * は、Runtime のエンドポイントの ARN（runtime/<id>/runtime-endpoint/DEFAULT）も含む。サービスは両方で認可する
    chatFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['bedrock-agentcore:InvokeAgentRuntime'], resources: [`arn:aws:bedrock-agentcore:${region}:${account}:runtime/gekko15_conversation-*`] }));
    const chatUrl = chatFn.addFunctionUrl({
      authType: lambda.FunctionUrlAuthType.NONE, invokeMode: lambda.InvokeMode.RESPONSE_STREAM,
      cors: { allowedOrigins: [appOrigin], allowedMethods: [lambda.HttpMethod.POST], allowedHeaders: ['authorization', 'content-type'], maxAge: Duration.hours(1) },
    });

    // passkey でのログインの 4 つのトリガー。テーブルの passkey の公開鍵と、クライアントの ID のパラメーターを読むだけ
    const loginFn = fn('LoginPasskey', 'functions/login-passkey.ts', 'handler', { RP_ID: cdn.distributionDomainName, APP_ORIGIN: appOrigin, CLIENTS_PARAM: PARAMS.loginClients }, Duration.seconds(10));
    table.grantReadData(loginFn);
    loginFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['ssm:GetParameter'], resources: [this.param(PARAMS.loginClients)] }));
    for (const op of [cognito.UserPoolOperation.PRE_AUTHENTICATION, cognito.UserPoolOperation.DEFINE_AUTH_CHALLENGE, cognito.UserPoolOperation.CREATE_AUTH_CHALLENGE, cognito.UserPoolOperation.VERIFY_AUTH_CHALLENGE_RESPONSE]) {
      pool.addTrigger(op, loginFn);
    }

    const apiFn = fn('AppApi', 'functions/api.ts', 'handler', { ...pipelineEnv, RP_ID: cdn.distributionDomainName, APP_ORIGIN: appOrigin, PASSKEY_CLIENT_ID: passkeyClient.userPoolClientId, USER_POOL_ID: pool.userPoolId, JOB_FUNCTION: jobFn.functionName });
    jobFn.grantInvoke(apiFn); // 束ねたとき、案を頼んだとき、頼み直したときに仕事を積む
    // 初めの passkey の登録の後に、本人のパスワードを誰も知らない値に変える（R-95。functions/api.ts）
    apiFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['cognito-idp:AdminSetUserPassword'], resources: [pool.userPoolArn] }));
    table.grantReadWriteData(apiFn);
    records.grantRead(apiFn, 'diffs/*');
    records.grantRead(apiFn, 'reports/*');
    artifacts.grantRead(apiFn, 'results/*'); // ビルドの結果（合否、ステップ、出力の末尾）を「結果」のタブに出す

    // --- 流れ ---
    // 流れは署名を確かめるサービスに承認を待たせ、サービスは流れを起こす。参照の輪を作らないよう、
    // 流れには決まった名前を付け、サービスの側は名前から組み立てた ARN を使う
    this.flows({ sigFn, flowFn, writerFn, mergerFn, pipeline, deploy });
    const flowArn = (name: string) => `arn:aws:states:${region}:${account}:stateMachine:${FLOW_NAMES[name as keyof typeof FLOW_NAMES]}`;
    for (const name of Object.keys(FLOW_NAMES)) sigFn.addEnvironment(`${name.toUpperCase()}_FLOW`, flowArn(name));
    const flowArns = Object.keys(FLOW_NAMES).map(flowArn);
    sigFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['states:StartExecution'], resources: flowArns }));
    // 承認を待つ流れを再開できるのは、署名を確かめるサービスだけ（R-87）。SendTaskSuccess には絞り込める資源の種類がなく、
    // 状態機械の ARN を書くと拒まれる（サービスの認可のリファレンスとシミュレーターで確かめた）。資源は * にし、
    // この操作の権限を持つロールを署名を確かめるサービスだけにすることで守る
    sigFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['states:SendTaskSuccess', 'states:SendTaskFailure'], resources: ['*'] }));

    // --- 経路 ---
    // 2 つのオーソライザー。登録のクライアントのトークンは、自分の情報と passkey の登録の 3 つの経路にしか通さない（R-94）。
    // ほかの経路は、passkey のクライアントのトークンだけを受ける。アプリの API のコードでも同じ判定をする
    const authAny = new HttpJwtAuthorizer('Cognito', cognitoIssuer, { jwtAudience: [client.userPoolClientId, passkeyClient.userPoolClientId] });
    const auth = new HttpJwtAuthorizer('CognitoPasskey', cognitoIssuer, { jwtAudience: [passkeyClient.userPoolClientId] });
    api.addRoutes({ path: '/idp/{proxy+}', methods: [apigw.HttpMethod.GET, apigw.HttpMethod.POST], integration: new HttpLambdaIntegration('IdpInt', idpFn) });
    const sigInt = new HttpLambdaIntegration('SigInt', sigFn);
    api.addRoutes({ path: '/api/tickets/{id}/challenge', methods: [apigw.HttpMethod.POST], integration: sigInt, authorizer: auth });
    api.addRoutes({ path: '/api/tickets/{id}/sign', methods: [apigw.HttpMethod.POST], integration: sigInt, authorizer: auth });
    const apiInt = new HttpLambdaIntegration('ApiInt', apiFn);
    api.addRoutes({ path: '/api/me', methods: [apigw.HttpMethod.GET], integration: apiInt, authorizer: authAny });
    api.addRoutes({ path: '/api/passkeys/options', methods: [apigw.HttpMethod.POST], integration: apiInt, authorizer: authAny });
    api.addRoutes({ path: '/api/passkeys', methods: [apigw.HttpMethod.POST], integration: apiInt, authorizer: authAny });
    api.addRoutes({ path: '/api/{proxy+}', methods: [apigw.HttpMethod.GET, apigw.HttpMethod.POST, apigw.HttpMethod.PUT], integration: apiInt, authorizer: auth });

    // --- IdP の署名の鍵（AWS の中で作り、手元に出さない） ---
    const keygen = new NodejsFunction(this, 'Keygen', {
      entry: path.join(ROOT, 'functions/keygen.ts'), handler: 'handler', runtime: lambda.Runtime.NODEJS_24_X, architecture: lambda.Architecture.ARM_64, timeout: Duration.seconds(30),
      logGroup: new logs.LogGroup(this, 'KeygenLogs', { retention, removalPolicy: RemovalPolicy.DESTROY }),
      bundling: { format: OutputFormat.ESM, target: 'node24' },
    });
    keygen.addToRolePolicy(new iam.PolicyStatement({ actions: ['ssm:PutParameter', 'ssm:DeleteParameter'], resources: [this.param(PARAMS.idpKey)] }));
    const keyResource = new CustomResource(this, 'IdpKey', {
      serviceToken: new Provider(this, 'KeygenProvider', { onEventHandler: keygen, logGroup: new logs.LogGroup(this, 'KeygenProviderLogs', { retention, removalPolicy: RemovalPolicy.DESTROY }) }).serviceToken,
      properties: { ParameterName: PARAMS.idpKey },
    });
    idpFn.node.addDependency(keyResource);

    // --- 画面（app/web/）と、画面が読む設定。設定には公開してよい値だけを入れる ---
    new s3deploy.BucketDeployment(this, 'WebDeploy', {
      destinationBucket: web,
      sources: [
        s3deploy.Source.asset(path.join(ROOT, 'web')),
        s3deploy.Source.jsonData('config.json', { apiUrl: api.apiEndpoint, chatUrl: chatUrl.url, clientId: client.userPoolClientId, passkeyClientId: passkeyClient.userPoolClientId, loginDomain: domain.baseUrl(), region, repo: props.repo }),
        // 承認の前に読む、作業のエージェントの指示とバージョンの中身（R-47）。イメージに入れる指示と同じファイルを置く
        s3deploy.Source.data('agent/work.md', fs.readFileSync(path.join(ROOT, 'agent/instructions/work.md'), 'utf8')),
        s3deploy.Source.jsonData('agent/manifest.json', AGENT_MANIFEST),
      ],
      distribution: cdn,
      distributionPaths: ['/*'],
      logGroup: new logs.LogGroup(this, 'WebDeployLogs', { retention, removalPolicy: RemovalPolicy.DESTROY }),
    });

    // --- 出力（エージェントのスタックと、手元のスクリプトが読む） ---
    const out = (name: string, value: string) => new CfnOutput(this, name, { value, exportName: `Gekko15-${name}` });
    out('ApiUrl', api.apiEndpoint);
    out('IdpIssuer', idpIssuer);
    out('McpUrl', mcpUrl.url);
    out('ChatUrl', chatUrl.url);
    out('AppOrigin', appOrigin);
    out('WebBucket', web.bucketName);
    out('DistributionId', cdn.distributionId);
    out('UserPoolId', pool.userPoolId);
    out('UserPoolClientId', client.userPoolClientId);
    out('PasskeyClientId', passkeyClient.userPoolClientId);
    out('LoginDomain', domain.baseUrl());
    out('ArtifactBucket', artifacts.bucketName);
    out('RecordBucket', records.bucketName);
    out('TableName', table.tableName);
    out('PipelineProject', pipeline.projectName);
    out('DeployProject', deploy.projectName);
  }

  private param(name: string) {
    return `arn:aws:ssm:${this.region}:${this.account}:parameter${name}`;
  }

  /** 4 つの流れ。承認を待つ流れは、署名を確かめるサービスにタスクトークンを預けて待つ。 */
  private flows(f: { sigFn: lambda.IFunction; flowFn: lambda.IFunction; writerFn: lambda.IFunction; mergerFn: lambda.IFunction; pipeline: codebuild.IProject; deploy: codebuild.IProject }) {
    const step = (id: string, payload: Record<string, unknown>, resultPath: string | undefined, fnc = f.flowFn) =>
      new tasks.LambdaInvoke(this, id, { lambdaFunction: fnc, payload: sfn.TaskInput.fromObject({ ticketId: sfn.JsonPath.stringAt('$.ticketId'), ...payload }), payloadResponseOnly: true, resultPath: resultPath ?? sfn.JsonPath.DISCARD, retryOnServiceExceptions: true });
    const park = (id: string) => new tasks.LambdaInvoke(this, id, {
      lambdaFunction: f.sigFn, integrationPattern: sfn.IntegrationPattern.WAIT_FOR_TASK_TOKEN,
      payload: sfn.TaskInput.fromObject({ park: true, ticketId: sfn.JsonPath.stringAt('$.ticketId'), taskToken: sfn.JsonPath.taskToken }),
      resultPath: '$.approval', taskTimeout: sfn.Timeout.duration(Duration.days(7)),
    });
    const key = (id: string, mode: string) => new sfn.Pass(this, id, { parameters: { value: sfn.JsonPath.format(`results/${mode}/{}.json`, sfn.JsonPath.uuid()) }, resultPath: `$.keys.${mode.replace('-', '')}` });
    const build = (id: string, project: codebuild.IProject, mode: string, env: Record<string, string>) => new tasks.CodeBuildStartBuild(this, id, {
      project, integrationPattern: sfn.IntegrationPattern.RUN_JOB, resultPath: `$.builds.${mode.replace('-', '')}`,
      environmentVariablesOverride: Object.fromEntries(Object.entries({ MODE: mode, RESULT_KEY: `$.keys.${mode.replace('-', '')}.value`, ...env }).map(([k, v]) => [k, { type: codebuild.BuildEnvironmentVariableType.PLAINTEXT, value: v.startsWith('$.') ? sfn.JsonPath.stringAt(v) : v }])),
    });
    const failed = (id: string) => step(id, { action: 'markFailed', error: sfn.JsonPath.objectAt('$.error') }, undefined).next(new sfn.Fail(this, `${id}End`));
    const machine = (id: string, name: string, definition: sfn.IChainable & sfn.INextable, onError: sfn.IChainable) => {
      const body = new sfn.Parallel(this, `${id}Body`, { resultPath: sfn.JsonPath.DISCARD }).branch(definition as sfn.IChainable).addCatch(onError, { resultPath: '$.error' });
      return new sfn.StateMachine(this, id, {
        stateMachineName: name,
        definitionBody: sfn.DefinitionBody.fromChainable(body.next(new sfn.Succeed(this, `${id}Done`))),
        stateMachineType: sfn.StateMachineType.STANDARD, timeout: Duration.days(8),
        logs: { destination: new logs.LogGroup(this, `${id}Logs`, { retention: logs.RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY }), level: sfn.LogLevel.ERROR },
      });
    };

    // 作業: 承認を待つ → bundle を作る → エージェントを起こす → 結果か期限を待つ → レビュー待ち
    const wait = new sfn.Wait(this, 'WorkWait', { time: sfn.WaitTime.duration(Duration.seconds(30)) });
    const check = step('WorkCheck', { action: 'checkWork', startedAt: sfn.JsonPath.numberAt('$.work.startedAt') }, '$.check');
    const finish = step('WorkFinish', { action: 'finishWork', reason: 'result' }, '$.finish');
    const stop = step('WorkStop', { action: 'stopWork', sessionId: sfn.JsonPath.stringAt('$.work.sessionId') }, undefined)
      .next(step('WorkFinishTimeout', { action: 'finishWork', reason: 'deadline' }, '$.finish'));
    const work = park('WorkPark')
      .next(step('WorkLoad', { action: 'loadTicket' }, '$.ticket'))
      .next(key('WorkBundleKey', 'bundle'))
      .next(build('WorkBundle', f.pipeline, 'bundle', { START_COMMIT: '$.ticket.startCommit' }))
      .next(step('WorkRecordBundle', { action: 'recordBundle', buildId: sfn.JsonPath.stringAt('$.builds.bundle.Build.Id'), resultKey: sfn.JsonPath.stringAt('$.keys.bundle.value') }, '$.bundle'))
      .next(step('WorkStart', { action: 'startWork' }, '$.work'))
      .next(wait).next(check)
      .next(new sfn.Choice(this, 'WorkDone?')
        .when(sfn.Condition.booleanEquals('$.check.done', true), finish)
        .when(sfn.Condition.booleanEquals('$.check.expired', true), stop)
        .otherwise(wait));

    // 採用: 差分を当てたファイルを作る → 書き込みの App で系列のブランチにコミットを作る
    const adopt = step('AdoptLoad', { action: 'loadTicket' }, '$.ticket')
      .next(key('AdoptKey', 'materialize'))
      .next(build('AdoptMaterialize', f.pipeline, 'materialize', { START_COMMIT: '$.ticket.startCommit', PATCH_KEY: '$.ticket.diffKey' }))
      .next(step('AdoptCommit', { action: 'adopt', resultKey: sfn.JsonPath.stringAt('$.keys.materialize.value'), buildId: sfn.JsonPath.stringAt('$.builds.materialize.Build.Id') }, '$.adoption', f.writerFn));

    // マージ: 承認を待つ → マージのコミットを作る → テストする → マージの App で main を進める
    const merge = park('MergePark')
      .next(step('MergePrepare', { action: 'prepareMerge' }, '$.merge', f.writerFn))
      .next(key('MergeKey', 'merge-test'))
      .next(build('MergeTest', f.pipeline, 'merge-test', { COMMIT: '$.merge.mergeCommit' }))
      .next(step('MergeRecordBuild', { action: 'recordBuild', purpose: 'merge-test', buildId: sfn.JsonPath.stringAt('$.builds.mergetest.Build.Id'), status: sfn.JsonPath.stringAt('$.builds.mergetest.Build.BuildStatus'), resultKey: sfn.JsonPath.stringAt('$.keys.mergetest.value') }, undefined))
      .next(step('MergeAdvance', {
        action: 'advanceMain', mergeCommit: sfn.JsonPath.stringAt('$.merge.mergeCommit'), branch: sfn.JsonPath.stringAt('$.merge.branch'),
        mainBefore: sfn.JsonPath.stringAt('$.merge.mainBefore'), buildId: sfn.JsonPath.stringAt('$.builds.mergetest.Build.Id'),
      }, '$.advance', f.mergerFn));

    // リリース: 承認を待つ → デプロイのロールの CodeBuild で deploy と verify → 動いているバージョンを確かめる
    const release = park('ReleasePark')
      .next(step('ReleaseLoad', { action: 'loadTicket' }, '$.ticket'))
      .next(key('ReleaseKey', 'deploy'))
      .next(build('ReleaseDeploy', f.deploy, 'deploy', { COMMIT: '$.ticket.commit' }))
      .next(step('ReleaseRecord', { action: 'recordRelease', buildId: sfn.JsonPath.stringAt('$.builds.deploy.Build.Id'), resultKey: sfn.JsonPath.stringAt('$.keys.deploy.value') }, '$.release'));

    return {
      work: machine('WorkFlow', FLOW_NAMES.work, work as any, failed('WorkFailed')),
      adopt: machine('AdoptFlow', FLOW_NAMES.adopt, adopt as any, failed('AdoptFailed')),
      merge: machine('MergeFlow', FLOW_NAMES.merge, merge as any, failed('MergeFailed')),
      release: machine('ReleaseFlow', FLOW_NAMES.release, release as any, failed('ReleaseFailed')),
    };
  }
}
