// U4 の試しを 1 つ流す。使い方: node run.mjs <t1|t2|t4-prep|t3t4|t6>
// t4-prep の 5 分あと（人間のアクセストークンの期限の後）に t3t4 を流す。
import { CognitoIdentityProviderClient, InitiateAuthCommand } from '@aws-sdk/client-cognito-identity-provider';
import {
  BedrockAgentCoreClient, GetWorkloadAccessTokenForJWTCommand, GetWorkloadAccessTokenForUserIdCommand, GetResourceOauth2TokenCommand,
} from '@aws-sdk/client-bedrock-agentcore';
import { region, workloadName, providerName, readLocal, writeLocal, record, errorInfo, decodeClaims, verify } from './lib.mjs';

const out = readLocal('outputs.json');
const cip = new CognitoIdentityProviderClient({ region });
const ac = new BedrockAgentCoreClient({ region });
const testCase = process.argv[2];

async function login() {
  const { userName, password } = readLocal('user.json');
  const r = await cip.send(new InitiateAuthCommand({
    AuthFlow: 'USER_PASSWORD_AUTH', ClientId: out.UserClientId, AuthParameters: { USERNAME: userName, PASSWORD: password },
  }));
  return r.AuthenticationResult;
}

async function step(name, fn) {
  try {
    const data = await fn();
    // 名前が _ で始まる値（トークン）は記録しない
    record(testCase, name, { ok: true, ...Object.fromEntries(Object.entries(data).filter(([k]) => !k.startsWith('_'))) });
    return data;
  } catch (e) {
    record(testCase, name, errorInfo(e));
    return undefined;
  }
}

const forJwt = (userToken) => step('GetWorkloadAccessTokenForJWT', async () => {
  const r = await ac.send(new GetWorkloadAccessTokenForJWTCommand({ workloadName, userToken }));
  return { _wat: r.workloadAccessToken, watLength: r.workloadAccessToken.length };
});

const forUserId = (userId) => step('GetWorkloadAccessTokenForUserId', async () => {
  const r = await ac.send(new GetWorkloadAccessTokenForUserIdCommand({ workloadName, userId }));
  return { _wat: r.workloadAccessToken, watLength: r.workloadAccessToken.length };
});

// OBO。customParameters を渡すかは引数で選ぶ（資料の「上書きできる」と、API の参照の「上書きしない」が食い違うため両方を試す）
const obo = (label, wat, customParameters) => step(`OBO ${label}`, async () => {
  const r = await ac.send(new GetResourceOauth2TokenCommand({
    workloadIdentityToken: wat,
    resourceCredentialProviderName: providerName,
    oauth2Flow: 'ON_BEHALF_OF_TOKEN_EXCHANGE',
    scopes: [],
    resources: [out.IssuesAudience],
    ...(customParameters ? { customParameters } : {}),
  }));
  if (!r.accessToken) return { accessToken: false, response: Object.keys(r) };
  return { claims: await verify(r.accessToken, out.Issuer) };
});

const asAccessToken = { subject_token_type: 'urn:ietf:params:oauth:token-type:access_token' };

if (testCase === 't1') {
  // 基準: 新しいアクセストークン → ForJWT → OBO（上書きなし、上書きあり）
  const t = await login();
  record(testCase, 'human access token', { claims: await verify(t.AccessToken, out.Issuer) });
  const w = await forJwt(t.AccessToken);
  if (w) {
    await obo('without customParameters', w._wat);
    await obo('with subject_token_type=access_token', w._wat, asAccessToken);
  }
} else if (testCase === 't2') {
  // 裏の呼び出し: 人間の JWT を持たず、ユーザー ID だけでワークロードのトークンを取る（Runtime を IAM で呼んだときと同じ）
  const t = await login();
  const sub = decodeClaims(t.AccessToken).sub;
  const w = await forUserId(sub);
  if (w) {
    await obo('without customParameters', w._wat);
    await obo('with subject_token_type=access_token', w._wat, asAccessToken);
  }
} else if (testCase === 't4-prep') {
  // 期限の前に ForJWT と OBO を 1 回ずつ。ワークロードのトークンと人間のトークンを .local に預ける
  const t = await login();
  const human = await verify(t.AccessToken, out.Issuer);
  record(testCase, 'human access token', { claims: human });
  const w = await forJwt(t.AccessToken);
  if (w) await obo('before expiry', w._wat, asAccessToken);
  writeLocal('t4.json', { accessToken: t.AccessToken, refreshToken: t.RefreshToken, wat: w?._wat, humanExp: human.exp });
} else if (testCase === 't3t4') {
  const saved = readLocal('t4.json');
  const now = new Date().toISOString();
  record(testCase, 'clock', { now, humanExp: saved.humanExp, humanExpired: now > saved.humanExp });
  // T3: 期限の切れた人間のトークンで、新しいワークロードのトークンを取る
  const w = await forJwt(saved.accessToken);
  if (w) await obo('T3 new WAT from expired token', w._wat, asAccessToken);
  // T4: 期限の前に取ったワークロードのトークンで、もう 1 回 OBO
  await obo('T4 saved WAT after expiry', saved.wat, asAccessToken);
} else if (testCase === 't6') {
  // 外れたときの案の下調べ: リフレッシュトークンで新しいアクセストークンを取り、ForJWT → OBO
  const saved = readLocal('t4.json');
  const r = await step('REFRESH_TOKEN_AUTH', async () => {
    const x = await cip.send(new InitiateAuthCommand({
      AuthFlow: 'REFRESH_TOKEN_AUTH', ClientId: out.UserClientId, AuthParameters: { REFRESH_TOKEN: saved.refreshToken },
    }));
    return { _at: x.AuthenticationResult.AccessToken, claims: await verify(x.AuthenticationResult.AccessToken, out.Issuer) };
  });
  if (r) {
    const w = await forJwt(r._at);
    if (w) await obo('after refresh', w._wat, asAccessToken);
  }
} else {
  console.error('usage: node run.mjs <t1|t2|t4-prep|t3t4|t6>');
  process.exit(2);
}
