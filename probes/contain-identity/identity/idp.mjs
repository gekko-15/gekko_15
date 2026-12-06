// IdP の代わり。JWT-SVID を確かめ、通ればロールを scope に入れたトークンを発行する。
// 確かめること: 署名（発行元の JWKS）、iss（試しで作ったプロバイダー）、aud、exp、sub（許した SPIFFE ID）。
// 使い方: node idp.mjs <トークンを書いたファイル>   （.state.json を読む）
import crypto from 'node:crypto';
import fs from 'node:fs';

const b64json = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

// ロールの対応。SPIFFE ID の先頭が一致すれば、そのロールを与える。
export function rolesFor(sub, state) {
  const prefix = `spiffe://${state.trustDomain}/${state.region}/bedrock-agentcore/runtime/${state.runtimeName}/`;
  return sub.startsWith(prefix) ? ['implementer'] : null;
}

async function jwks(iss) {
  const conf = await (await fetch(`${iss.replace(/\/$/, '')}/.well-known/openid-configuration`)).json();
  return { jwksUri: conf.jwks_uri, keys: (await (await fetch(conf.jwks_uri)).json()).keys };
}

export async function verify(token, state, now = Date.now() / 1000) {
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'JWT の形でない' };
  const [h, p, s] = parts;
  const header = b64json(h), claims = b64json(p);
  const summary = { alg: header.alg, kid: header.kid, iss: claims.iss, sub: claims.sub, aud: claims.aud, exp: claims.exp };
  if (claims.iss !== state.issuer) return { ok: false, reason: `iss が試しのプロバイダーでない`, summary };
  if (!['RS256', 'ES384'].includes(header.alg)) return { ok: false, reason: `alg ${header.alg} を受けない`, summary };
  const { keys } = await jwks(claims.iss);
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) return { ok: false, reason: 'kid に合う鍵が JWKS にない', summary };
  const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const data = Buffer.from(`${h}.${p}`);
  const sig = Buffer.from(s, 'base64url');
  const good = header.alg === 'RS256'
    ? crypto.verify('sha256', data, key, sig)
    : crypto.verify('sha384', data, { key, dsaEncoding: 'ieee-p1363' }, sig);
  if (!good) return { ok: false, reason: '署名が合わない', summary };
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (aud.length !== 1 || aud[0] !== state.audience) return { ok: false, reason: 'aud が違う', summary };
  if (!(claims.exp > now)) return { ok: false, reason: '期限切れ', summary };
  const roles = rolesFor(claims.sub ?? '', state);
  if (!roles) return { ok: false, reason: 'sub が許した SPIFFE ID でない', summary };
  return { ok: true, roles, summary };
}

// 通ったときに発行するトークン。鍵は実行のたびに作る（試しなので保存しない）。
export function issue(sub, roles) {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const now = Math.floor(Date.now() / 1000);
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = enc({ alg: 'ES256', typ: 'JWT' });
  const body = enc({ iss: 'gekko15-probe-idp', sub, scope: roles.join(' '), iat: now, exp: now + 300 });
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return { token: `${head}.${body}.${sig}`, claims: JSON.parse(Buffer.from(body, 'base64url')) };
}

export async function decide(token, state) {
  const v = await verify(token, state);
  if (!v.ok) return { accepted: false, reason: v.reason, summary: v.summary };
  const issued = issue(v.summary.sub, v.roles);
  return { accepted: true, summary: v.summary, issuedClaims: issued.claims };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const state = JSON.parse(fs.readFileSync(new URL('./.state.json', import.meta.url)));
  const token = fs.readFileSync(process.argv[2], 'utf8').trim();
  console.log(JSON.stringify(await decide(token, state), null, 2));
}
