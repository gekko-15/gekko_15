// 身元の試しの Runtime を呼び、返ったトークンを IdP の代わり（idp.mjs）に出す。
// 持ち主の手元の資格情報で JWT-SVID とロールの単位のトークンを取る試しも、ここで行う。
// トークンそのものは .out/（git に入れない）にだけ書き、画面には主張（claims）と判定だけを出す。
import crypto from 'node:crypto';
import fs from 'node:fs';
import { BedrockAgentCoreClient, InvokeAgentRuntimeCommand } from '@aws-sdk/client-bedrock-agentcore';
import { STSClient, GetWebIdentityTokenCommand } from '@aws-sdk/client-sts';
import { decide, verify } from './idp.mjs';

const state = JSON.parse(fs.readFileSync(new URL('./.state.json', import.meta.url)));
const outDir = new URL('./.out/', import.meta.url);
fs.mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');

const results = [];
const record = (check, expected, got) => {
  results.push({ check, expected, got });
  console.log(`\n## ${check}\n期待: ${expected}\n結果: ${JSON.stringify(got, null, 2)}`);
};

// 1. Runtime を呼ぶ
const started = Date.now();
const res = await new BedrockAgentCoreClient({ region: state.region }).send(new InvokeAgentRuntimeCommand({
  agentRuntimeArn: state.runtimeArn,
  runtimeSessionId: crypto.randomUUID() + '-probe',
  payload: Buffer.from(JSON.stringify({})),
  contentType: 'application/json',
}));
const body = JSON.parse(await res.response.transformToString());
fs.writeFileSync(new URL(`./invoke-${stamp}.json`, outDir), JSON.stringify(body, null, 2));
console.log(`Runtime の応答（${(Date.now() - started) / 1000} 秒）。中身は .out/invoke-${stamp}.json`);
console.log(JSON.stringify({ env: body.env, identity_caller: body.identity_caller, plain_caller: body.plain_caller }, null, 2));

const judge = async (check, expected, r) => record(check, expected, r?.token ? await decide(r.token, state) : r);

await judge('Runtime の中で、身元つきの資格情報で JWT-SVID を取り、IdP に出す', '確かめられ、ロールの入ったトークンが出る', body.identity_svid);
if (body.identity_svid?.token) {
  record('同じ JWT-SVID を、期限の後の時刻で確かめる', '拒む', await verify(body.identity_svid.token, state, Date.now() / 1000 + 3600));
  record('同じ JWT-SVID を、別の aud を待つ IdP で確かめる', '拒む', await verify(body.identity_svid.token, { ...state, audience: 'someone-else' }));
}
await judge('Runtime の中で、身元のない実行ロールの資格情報で JWT-SVID を取る', 'STS が拒む', body.plain_svid);
await judge('Runtime の中で、実行ロールの資格情報でロールの単位のトークンを取り、IdP に出す', 'IdP が拒む', body.plain_role_token);

// 2. 持ち主の手元の資格情報
const sts = new STSClient({ region: state.region });
const local = async (input) => {
  try {
    const r = await sts.send(new GetWebIdentityTokenCommand({ Audience: [state.audience], SigningAlgorithm: 'RS256', DurationSeconds: 300, ...input }));
    return { token: r.WebIdentityToken };
  } catch (e) { return { error: e.name, message: e.message }; }
};
await judge('持ち主の手元の資格情報で JWT-SVID を取る', '取れない', await local({ TokenType: 'JWT_SVID' }));
await judge('持ち主の手元の資格情報で取ったロールの単位のトークンを、IdP に出す', 'IdP が拒む', await local({}));

fs.writeFileSync(new URL(`./results-${stamp}.json`, outDir), JSON.stringify(results, null, 2));
console.log(`\n判定の一覧は .out/results-${stamp}.json`);
