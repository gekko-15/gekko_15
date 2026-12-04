// U4 の試しの資源を作る: Cognito のスタック、試しのユーザー、AgentCore Identity のワークロード identity と OBO の credential provider。
// 何度流しても同じ状態になる。secret とパスワードは画面に出さない。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  CloudFormationClient, CreateStackCommand, DescribeStacksCommand, waitUntilStackCreateComplete,
} from '@aws-sdk/client-cloudformation';
import {
  CognitoIdentityProviderClient, AdminCreateUserCommand, AdminSetUserPasswordCommand, DescribeUserPoolClientCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import {
  BedrockAgentCoreControlClient, CreateWorkloadIdentityCommand, GetWorkloadIdentityCommand,
  CreateOauth2CredentialProviderCommand, GetOauth2CredentialProviderCommand,
} from '@aws-sdk/client-bedrock-agentcore-control';
import { region, stackName, workloadName, providerName, userName, readLocal, writeLocal } from './lib.mjs';

const tags = { project: 'gekko15', purpose: 'probe-u4' };
const here = path.dirname(fileURLToPath(import.meta.url));
const cfn = new CloudFormationClient({ region });
const cip = new CognitoIdentityProviderClient({ region });
const ctl = new BedrockAgentCoreControlClient({ region });

// 1. スタック
const describe = async () => (await cfn.send(new DescribeStacksCommand({ StackName: stackName }))).Stacks[0];
let stack;
try { stack = await describe(); } catch (e) { if (!/does not exist/.test(e.message)) throw e; }
if (!stack) {
  await cfn.send(new CreateStackCommand({
    StackName: stackName,
    TemplateBody: fs.readFileSync(path.join(here, 'cognito.yaml'), 'utf8'),
    Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
  }));
  console.log('creating stack...');
  await waitUntilStackCreateComplete({ client: cfn, maxWaitTime: 900 }, { StackName: stackName });
  stack = await describe();
}
if (stack.StackStatus !== 'CREATE_COMPLETE') throw new Error(`stack is ${stack.StackStatus}`);
const out = Object.fromEntries(stack.Outputs.map((o) => [o.OutputKey, o.OutputValue]));
out.Issuer = `https://cognito-idp.${region}.amazonaws.com/${out.UserPoolId}`;
writeLocal('outputs.json', out);
console.log('stack: ok');

// 2. 試しのユーザー（パスワードは .local にだけ置く）
if (!readLocal('user.json')) {
  const password = `Aa1!${crypto.randomBytes(18).toString('base64url')}`;
  await cip.send(new AdminCreateUserCommand({ UserPoolId: out.UserPoolId, Username: userName, MessageAction: 'SUPPRESS' }));
  await cip.send(new AdminSetUserPasswordCommand({ UserPoolId: out.UserPoolId, Username: userName, Password: password, Permanent: true }));
  writeLocal('user.json', { userName, password });
}
console.log('user: ok');

// 3. ワークロード identity（Runtime が自動で作るものは外から使えないので、自前で作る。gekko_14 で確かめた）
try { await ctl.send(new GetWorkloadIdentityCommand({ name: workloadName })); } catch (e) {
  if (e.name !== 'ResourceNotFoundException') throw e;
  await ctl.send(new CreateWorkloadIdentityCommand({ name: workloadName, tags }));
}
console.log('workload identity: ok');

// 4. OBO の credential provider（Cognito に直結。エージェントのクライアントの secret は、Cognito から読んでそのまま渡す）
try { await ctl.send(new GetOauth2CredentialProviderCommand({ name: providerName })); } catch (e) {
  if (e.name !== 'ResourceNotFoundException') throw e;
  const { UserPoolClient } = await cip.send(new DescribeUserPoolClientCommand({ UserPoolId: out.UserPoolId, ClientId: out.AgentClientId }));
  await ctl.send(new CreateOauth2CredentialProviderCommand({
    name: providerName,
    credentialProviderVendor: 'CustomOauth2',
    oauth2ProviderConfigInput: {
      customOauth2ProviderConfig: {
        oauthDiscovery: { discoveryUrl: `${out.Issuer}/.well-known/openid-configuration` },
        clientId: UserPoolClient.ClientId,
        clientSecret: UserPoolClient.ClientSecret,
        clientAuthenticationMethod: 'CLIENT_SECRET_BASIC',
        onBehalfOfTokenExchangeConfig: {
          grantType: 'TOKEN_EXCHANGE',
          tokenExchangeGrantTypeConfig: { actorTokenContent: 'M2M', actorTokenScopes: ['agent/act'] },
        },
      },
    },
    tags,
  }));
}
console.log('credential provider: ok');
