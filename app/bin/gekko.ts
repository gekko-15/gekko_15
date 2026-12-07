// CDK のアプリの入口。持ち主が scripts/deploy-core.sh から流す。
import { createHash } from 'node:crypto';
import { App } from 'aws-cdk-lib';
import { CoreStack } from '../infra/core-stack.ts';
import { AgentsStack } from '../infra/agents-stack.ts';

const app = new App();
const account = process.env.CDK_DEFAULT_ACCOUNT!;
const region = 'ap-northeast-1';
const testTableName = app.node.tryGetContext('testTableName') ?? process.env.TEST_TABLE_NAME ?? 'unset';

new CoreStack(app, 'Gekko15Core', {
  env: { account, region },
  description: 'gekko15 core: records, login, signature service, IdP, MCP server, app API, flows, CodeBuild, git services. Pay per use only',
  repo: 'gekko-15/sample-api',
  testTableName,
  appStackPrefix: 'sample-api',
  loginDomainPrefix: `gekko15-${createHash('sha256').update(account ?? '').digest('hex').slice(0, 10)}`,
});

new AgentsStack(app, 'Gekko15Agents', {
  env: { account, region },
  description: 'gekko15 agents: image, Box egress gateway, workload identity, work and conversation runtimes. Pay per use, plus the inference token secret',
});
