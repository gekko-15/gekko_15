// passkey でのログイン（Cognito のカスタムの認証）の判定の試験。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHALLENGE, createChallenge, defineNext, enrollmentRefusal, MAX_TRIES, registrationRefusal, unusablePassword, preAuthRefusal, verifyLogin, type VerifyContext } from '../lib/login-passkey.ts';
import { makePasskey, ORIGIN, RP_ID } from './helpers.ts';

const alice = makePasskey();
const other = makePasskey();
const ctx: VerifyContext = {
  rpId: RP_ID,
  origin: ORIGIN,
  publicKeyOf: async (u, id) => (u === 'alice' && id === 'alice-cred' ? alice.jwk : undefined),
};
const answer = (key: ReturnType<typeof makePasskey>, challenge: string, credentialId = 'alice-cred', opts?: Parameters<typeof alice.assertion>[1]) =>
  JSON.stringify({ credentialId, ...key.assertion(challenge, opts) });

test('Define: 初めは passkey の challenge を出し、正しく答えればトークンを出す', () => {
  assert.deepEqual(defineNext([], false, true), { challengeName: CHALLENGE, issueTokens: false, failAuthentication: false });
  assert.deepEqual(defineNext([{ challengeName: CHALLENGE, challengeResult: true }], false, true), { issueTokens: true, failAuthentication: false });
});

test('Define: 誤りが上限の回数に達するか、ほかの challenge が混ざるか、利用者がいなければ、トークンを出さない', () => {
  const wrong = Array.from({ length: MAX_TRIES }, () => ({ challengeName: CHALLENGE, challengeResult: false }));
  assert.equal(defineNext(wrong, false, true).failAuthentication, true);
  assert.equal(defineNext(wrong.slice(1), false, true).challengeName, CHALLENGE);
  assert.equal(defineNext([{ challengeName: 'SRP_A', challengeResult: true }], false, true).failAuthentication, true);
  assert.equal(defineNext([{ challengeName: CHALLENGE, challengeResult: true }], true, true).issueTokens, false);
});

test('Create: 乱数の challenge を、公開と非公開の両方に同じ値で置く', () => {
  const a = createChallenge(['alice-cred']);
  const b = createChallenge(['alice-cred']);
  assert.equal(a.publicChallengeParameters.challenge, a.privateChallengeParameters.challenge);
  assert.notEqual(a.privateChallengeParameters.challenge, b.privateChallengeParameters.challenge);
  assert.deepEqual(JSON.parse(a.publicChallengeParameters.credentialIds), ['alice-cred']);
});

test('Verify: 登録した passkey で challenge に署名した答えを受け付ける', async () => {
  const c = createChallenge(['alice-cred']).privateChallengeParameters.challenge;
  assert.equal(await verifyLogin('alice', c, answer(alice, c), ctx), null);
});

test('Verify: challenge、origin、RP ID、本人の確認、鍵、資格情報のどれかが違えば拒む', async () => {
  const c = createChallenge([]).privateChallengeParameters.challenge;
  const d = createChallenge([]).privateChallengeParameters.challenge;
  assert.ok(await verifyLogin('alice', c, answer(alice, d), ctx));
  assert.ok(await verifyLogin('alice', c, answer(alice, c, 'alice-cred', { origin: 'https://evil.example' }), ctx));
  assert.ok(await verifyLogin('alice', c, answer(alice, c, 'alice-cred', { rpId: 'evil.example' }), ctx));
  assert.ok(await verifyLogin('alice', c, answer(alice, c, 'alice-cred', { flags: 0x01 }), ctx));
  assert.ok(await verifyLogin('alice', c, answer(other, c), ctx));
  assert.ok(await verifyLogin('alice', c, answer(alice, c, 'unknown'), ctx));
  assert.ok(await verifyLogin('bob', c, answer(alice, c), ctx));
  assert.ok(await verifyLogin('alice', undefined, answer(alice, c), ctx));
  assert.ok(await verifyLogin('alice', c, 'not json', ctx));
  assert.ok(await verifyLogin('alice', c, JSON.stringify({ credentialId: 'alice-cred' }), ctx));
});

test('Define: passkey のクライアントからでなければ、正しい答えがあってもトークンを出さない', () => {
  assert.deepEqual(defineNext([], false, false), { issueTokens: false, failAuthentication: true });
  assert.equal(defineNext([{ challengeName: CHALLENGE, challengeResult: true }], false, false).issueTokens, false);
});

test('認証の前: passkey を持つ人の、登録のクライアント（パスワード）でのログインを拒む', () => {
  assert.equal(preAuthRefusal(true, 1), null);
  assert.equal(preAuthRefusal(false, 0), null);
  assert.ok(preAuthRefusal(false, 1));
});

test('登録のトークン: 自分の情報と、passkey が 0 件のときの登録だけを許す', () => {
  assert.equal(enrollmentRefusal('GET', '/me', 0), null);
  assert.equal(enrollmentRefusal('GET', '/me', 1), null);
  assert.equal(enrollmentRefusal('POST', '/passkeys/options', 0), null);
  assert.equal(enrollmentRefusal('POST', '/passkeys', 0), null);
  assert.ok(enrollmentRefusal('POST', '/passkeys/options', 1));
  assert.ok(enrollmentRefusal('POST', '/passkeys', 1));
  for (const [m, p] of [['GET', '/tickets'], ['POST', '/tickets'], ['GET', '/tickets/W-1'], ['PUT', '/tickets/W-1'], ['GET', '/conversation'], ['POST', '/conversation'], ['GET', '/passkeys']]) {
    assert.ok(enrollmentRefusal(m, p, 0), `${m} ${p}`);
  }
});

test('登録の後のパスワード: 毎回違い、ユーザープールの既定の決まりを満たす', () => {
  const a = unusablePassword();
  assert.notEqual(a, unusablePassword());
  assert.ok(a.length >= 64 && a.length <= 256);
  for (const re of [/[a-z]/, /[A-Z]/, /[0-9]/, /[!]/]) assert.match(a, re);
});

test('passkey は 1 人 1 つ: 有効な passkey があれば、ログインの方法によらず登録を拒む', () => {
  assert.equal(registrationRefusal(0), null);
  assert.ok(registrationRefusal(1));
});
