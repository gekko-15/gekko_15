// U4 の試しの共通の小物。トークン、secret、パスワードは .local/（git の対象外）にだけ置き、画面には出さない。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const region = 'ap-northeast-1';
export const stackName = 'gekko15-probe-u4';
export const workloadName = 'gekko15-probe-u4';
export const providerName = 'gekko15-probe-u4-obo';
export const userName = 'probe-human';

const here = path.dirname(fileURLToPath(import.meta.url));
export const localDir = path.join(here, '.local');
fs.mkdirSync(localDir, { recursive: true, mode: 0o700 });

export function readLocal(name) {
  const p = path.join(localDir, name);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : undefined;
}

export function writeLocal(name, data) {
  fs.writeFileSync(path.join(localDir, name), JSON.stringify(data, null, 2), { mode: 0o600 });
}

// 結果の記録。トークンを含めない値だけを渡すこと
export function record(testCase, step, data) {
  const line = { at: new Date().toISOString(), case: testCase, step, ...data };
  fs.appendFileSync(path.join(localDir, 'results.jsonl'), JSON.stringify(line) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(line, null, 2));
}

export function errorInfo(e) {
  return { ok: false, error: e.name, message: e.message, status: e.$metadata?.httpStatusCode };
}

export function decodeClaims(jwt) {
  return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
}

const iso = (sec) => (sec ? new Date(sec * 1000).toISOString() : undefined);

// 課題管理 API がする検証を手元で行う: Cognito の JWKS で署名、iss、期限を確かめ、要る claim だけを返す
export async function verify(jwt, issuer) {
  const [h, p, s] = jwt.split('.');
  const header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
  const claims = decodeClaims(jwt);
  const jwks = await (await fetch(`${issuer}/.well-known/jwks.json`)).json();
  const jwk = jwks.keys.find((k) => k.kid === header.kid);
  const signatureValid = !!jwk && crypto.verify(
    'RSA-SHA256', Buffer.from(`${h}.${p}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(s, 'base64url'),
  );
  return {
    signatureValid,
    issuerMatches: claims.iss === issuer,
    expired: claims.exp * 1000 < Date.now(),
    sub: claims.sub,
    act: claims.act,
    aud: claims.aud,
    client_id: claims.client_id,
    token_use: claims.token_use,
    scope: claims.scope,
    iat: iso(claims.iat),
    exp: iso(claims.exp),
  };
}
