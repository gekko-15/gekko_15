// passkey の登録（R-43）。アプリが登録して公開鍵を持ち、署名とログイン（lib/login-passkey.ts）の両方で確かめる。
// 確かめは @simplewebauthn/server に任せ、COSE の公開鍵を、署名の検証（lib/signature.ts）が使う JWK に直す。
import { generateRegistrationOptions, verifyRegistrationResponse, type RegistrationResponseJSON } from '@simplewebauthn/server';
import type { JsonWebKey } from 'node:crypto';
import { cose, decodeCredentialPublicKey } from '@simplewebauthn/server/helpers';

export async function registrationOptions(rp: { name: string; id: string }, user: string, exclude: string[]) {
  return generateRegistrationOptions({
    rpName: rp.name,
    rpID: rp.id,
    userName: user,
    attestationType: 'none',
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    supportedAlgorithmIDs: [cose.COSEALG.ES256],
    excludeCredentials: exclude.map((id) => ({ id })),
  });
}

/** 登録の応答を確かめ、資格情報の ID と公開鍵（P-256 の JWK）を返す。ES256 でなければ拒む。 */
export async function verifyRegistration(
  response: RegistrationResponseJSON,
  expected: { challenge: string; origin: string; rpId: string },
): Promise<{ credentialId: string; jwk: JsonWebKey }> {
  const v = await verifyRegistrationResponse({
    response,
    expectedChallenge: expected.challenge,
    expectedOrigin: expected.origin,
    expectedRPID: expected.rpId,
    requireUserVerification: true,
  });
  if (!v.verified || !v.registrationInfo) throw new Error('登録を確かめられない');
  const key = decodeCredentialPublicKey(v.registrationInfo.credential.publicKey);
  if (!cose.isCOSEPublicKeyEC2(key) || key.get(cose.COSEKEYS.alg) !== cose.COSEALG.ES256 || key.get(cose.COSEKEYS.crv) !== cose.COSECRV.P256) {
    throw new Error('ES256（P-256）の鍵でない');
  }
  const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64url');
  return {
    credentialId: v.registrationInfo.credential.id,
    jwk: { kty: 'EC', crv: 'P-256', x: b64(key.get(cose.COSEKEYS.x)!), y: b64(key.get(cose.COSEKEYS.y)!) },
  };
}
