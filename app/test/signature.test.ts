// 署名の検証と、承認者と提出者が違うことの試験（計画の 7 節、4b の単体の試験）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptSignature, challengeOf, signingTarget, type SignContext, type SignRequest, type SubmissionRecord } from '../lib/signature.ts';
import { contentHash } from '../lib/hash.ts';
import { makePasskey, ORIGIN, RP_ID } from './helpers.ts';

const alice = makePasskey();
const bob = makePasskey();
const keys: Record<string, ReturnType<typeof makePasskey>> = { alice, bob };
const START = 'a'.repeat(40);
const plan = { goal: '一覧に件数を足す', startCommit: START, sections: ['目的', '範囲', '終了の条件', '打ち切り', 'テスト', '戻し方'] };
const items = ['範囲を読んだ', '打ち切りの基準を読んだ'];
const allYes = { 範囲を読んだ: 'yes', 打ち切りの基準を読んだ: 'yes' } as const;

function ctx(extra: Partial<SignContext> = {}): SignContext {
  return { rpId: RP_ID, origin: ORIGIN, publicKeyOf: (u) => keys[u]?.jwk, ...extra };
}

/** 署名する人が、画面と同じ対象のハッシュを計算して passkey に署名させた要求を作る。 */
function signed(kind: SignRequest['kind'], signer: string, content: unknown, answers: Record<string, 'yes' | 'no' | undefined> = allYes, submission?: SubmissionRecord): SignRequest {
  const target = signingTarget({ kind, ticketId: 'W-1', ticketType: 'work', contentHash: contentHash(content), answers, submissionTarget: kind === 'approve' ? submission?.target : undefined });
  return {
    kind, signer, credentialId: `${signer}-cred`,
    ticket: { id: 'W-1', type: 'work', content },
    checklist: { items, answers },
    assertion: keys[signer].assertion(challengeOf(target)),
  };
}

function submit(): SubmissionRecord {
  const r = acceptSignature(signed('submit', 'alice', plan), ctx());
  assert.ok(r.ok, JSON.stringify(r));
  return { signer: r.record.signer, contentHash: r.record.contentHash, target: r.record.target };
}

test('正しい提出の署名は通り、記録に答えと対象のハッシュが残る', () => {
  const r = acceptSignature(signed('submit', 'alice', plan), ctx());
  assert.ok(r.ok);
  assert.deepEqual(r.record.answers, allYes);
  assert.match(r.record.target, /^[0-9a-f]{64}$/);
});

test('対象のハッシュを変えると拒む（署名した後に中身を書き換えた）', () => {
  const req = signed('submit', 'alice', plan);
  req.ticket.content = { ...plan, goal: '書き換えた' };
  const r = acceptSignature(req, ctx());
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.step, 1);
});

test('別の人の公開鍵では拒む', () => {
  const req = signed('submit', 'alice', plan);
  const r = acceptSignature(req, ctx({ publicKeyOf: () => bob.jwk }));
  assert.equal(!r.ok && r.reason, '署名を公開鍵で検証できない');
});

test('署名のバイトを変えると拒む', () => {
  const req = signed('submit', 'alice', plan);
  const sig = Buffer.from(req.assertion.signature, 'base64url');
  sig[sig.length - 1] ^= 0x01;
  req.assertion.signature = sig.toString('base64url');
  const r = acceptSignature(req, ctx());
  assert.equal(!r.ok && r.step, 1);
});

test('登録のない passkey、別の origin、別の RP ID、本人の確認のない署名を拒む', () => {
  assert.equal(acceptSignature(signed('submit', 'alice', plan), ctx({ publicKeyOf: () => undefined })).ok, false);
  for (const opts of [{ origin: 'https://evil.example' }, { rpId: 'evil.example' }, { flags: 0x01 }, { type: 'webauthn.create' }]) {
    const req = signed('submit', 'alice', plan);
    const target = JSON.parse(Buffer.from(req.assertion.clientDataJSON, 'base64url').toString()).challenge;
    req.assertion = alice.assertion(target, opts);
    const r = acceptSignature(req, ctx());
    assert.equal(r.ok, false, JSON.stringify(opts));
    assert.equal(!r.ok && r.step, 1);
  }
});

test('チェックリストに未回答か「いいえ」があると拒む', () => {
  const unanswered = acceptSignature(signed('submit', 'alice', plan, { 範囲を読んだ: 'yes', 打ち切りの基準を読んだ: undefined }), ctx());
  assert.equal(!unanswered.ok && unanswered.step, 2);
  const no = acceptSignature(signed('submit', 'alice', plan, { 範囲を読んだ: 'yes', 打ち切りの基準を読んだ: 'no' }), ctx());
  assert.equal(!no.ok && no.step, 2);
});

test('提出した人の承認の署名を拒み、別の人なら通す（R-45）', () => {
  const sub = submit();
  const self = acceptSignature(signed('approve', 'alice', plan, allYes, sub), ctx({ submission: sub, lastAdoptedCommit: START }));
  assert.equal(!self.ok && self.reason, '提出した人は承認できない');
  const other = acceptSignature(signed('approve', 'bob', plan, allYes, sub), ctx({ submission: sub, lastAdoptedCommit: START }));
  assert.ok(other.ok, JSON.stringify(other));
  assert.equal(other.record.submissionTarget, sub.target);
});

test('提出の後に中身を変えた承認を拒む（R-44）', () => {
  const sub = submit();
  const changed = { ...plan, goal: '提出の後に変えた' };
  const r = acceptSignature(signed('approve', 'bob', changed, allYes, sub), ctx({ submission: sub, lastAdoptedCommit: START }));
  assert.equal(!r.ok && r.step, 4);
});

test('系列の最後の採用が出発のコミットと違う作業の承認を拒む（R-46）', () => {
  const sub = submit();
  const r = acceptSignature(signed('approve', 'bob', plan, allYes, sub), ctx({ submission: sub, lastAdoptedCommit: 'b'.repeat(40) }));
  assert.equal(!r.ok && r.step, 4);
});

test('提出の署名がない承認を拒む', () => {
  const r = acceptSignature(signed('approve', 'bob', plan), ctx({ lastAdoptedCommit: START }));
  assert.equal(!r.ok && r.step, 3);
});

test('承認の署名は、つないだ提出の署名が違うと通らない', () => {
  const sub = submit();
  const other: SubmissionRecord = { ...sub, target: 'f'.repeat(64) };
  const req = signed('approve', 'bob', plan, allYes, other);
  const r = acceptSignature(req, ctx({ submission: sub, lastAdoptedCommit: START }));
  assert.equal(!r.ok && r.step, 1);
});
