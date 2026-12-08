// 署名を確かめるサービスの判定（設計書 6 節、R-43〜R-46、R-48）。
// 次の順で確かめ、どれかが外れたら受け付けない。
//   1. 署名が、ユーザーの公開鍵で検証でき、対象のハッシュと一致する。
//   2. チェックリストの全項目に答えがあり、「いいえ」がない。
//   3. システムの判定を満たす。承認では、承認する人が提出した人と違う。
//   4. 承認では、対象の中身が提出のときと同じで、作業なら系列の最後の採用が出発のコミットと同じ。
import { createHash, createPublicKey, verify, type JsonWebKey } from 'node:crypto';
import { contentHash } from './hash.ts';

/** file は起票（判断 28）。変更チケットの要求の文書の版に署名する。 */
export type SignatureKind = 'file' | 'submit' | 'approve' | 'adopt';
export type TicketType = 'change' | 'work' | 'merge' | 'release';
export type Answer = 'yes' | 'no';

/** ブラウザーの navigator.credentials.get() の結果。値はどれも base64url。 */
export interface Assertion {
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

export interface SignRequest {
  kind: SignatureKind;
  ticket: { id: string; type: TicketType; content: unknown };
  checklist: { items: string[]; answers: Record<string, Answer | undefined> };
  signer: string;
  credentialId: string;
  assertion: Assertion;
}

/** 提出の署名の記録のうち、承認の判定に使う部分。 */
export interface SubmissionRecord {
  signer: string;
  contentHash: string;
  target: string;
}

export interface SignContext {
  rpId: string;
  origin: string;
  /** passkey の公開鍵。アプリが登録したもので、ログインにも使う。 */
  publicKeyOf(user: string, credentialId: string): JsonWebKey | undefined;
  /** 承認のとき、同じチケットの提出の署名の記録。 */
  submission?: SubmissionRecord;
  /** 作業の承認のとき、系列の最後の採用のコミット（採用がなければ系列の出発点）。 */
  lastAdoptedCommit?: string;
}

export type SignResult =
  | { ok: true; record: SignatureRecord }
  | { ok: false; step: 1 | 2 | 3 | 4; reason: string };

export interface SignatureRecord {
  kind: SignatureKind;
  ticketId: string;
  ticketType: TicketType;
  signer: string;
  credentialId: string;
  contentHash: string;
  answers: Record<string, Answer>;
  /** 承認のとき、つないだ提出の署名の対象。 */
  submissionTarget?: string;
  /** 署名の対象のハッシュ。passkey の challenge はこの値のバイト列。 */
  target: string;
  assertion: Assertion;
}

/**
 * 署名の対象のハッシュ。画面も同じ値を計算し、challenge にして passkey に求める。
 * 承認の対象は、提出の署名と、承認したときのチケットをつないだものにする（R-44）。
 */
export function signingTarget(input: {
  kind: SignatureKind;
  ticketId: string;
  ticketType: TicketType;
  contentHash: string;
  answers: Record<string, Answer | undefined>;
  submissionTarget?: string;
}): string {
  return contentHash({
    v: 1,
    kind: input.kind,
    ticket: { id: input.ticketId, type: input.ticketType, content: input.contentHash },
    answers: input.answers,
    submission: input.submissionTarget,
  });
}

/** 対象のハッシュ（16 進）から、WebAuthn の challenge（base64url）を作る。 */
export function challengeOf(target: string): string {
  return Buffer.from(target, 'hex').toString('base64url');
}

const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;

/** WebAuthn の assertion を、公開鍵、challenge、origin、RP ID で確かめる。理由を返し、通れば null。 */
export function verifyAssertion(
  assertion: Assertion,
  expected: { publicKey: JsonWebKey; challenge: string; origin: string; rpId: string },
): string | null {
  let clientData: { type?: string; challenge?: string; origin?: string; crossOrigin?: boolean };
  const clientDataBytes = Buffer.from(assertion.clientDataJSON, 'base64url');
  try {
    clientData = JSON.parse(clientDataBytes.toString('utf8'));
  } catch {
    return 'clientDataJSON を読めない';
  }
  if (clientData.type !== 'webauthn.get') return 'clientDataJSON の type が webauthn.get でない';
  if (clientData.challenge !== expected.challenge) return '署名の対象のハッシュが一致しない';
  if (clientData.origin !== expected.origin) return 'origin が一致しない';
  if (clientData.crossOrigin === true) return '別の origin の中からの署名である';

  const authData = Buffer.from(assertion.authenticatorData, 'base64url');
  if (authData.length < 37) return 'authenticatorData が短い';
  const rpIdHash = createHash('sha256').update(expected.rpId).digest();
  if (!authData.subarray(0, 32).equals(rpIdHash)) return 'RP ID が一致しない';
  const flags = authData[32];
  if (!(flags & FLAG_USER_PRESENT) || !(flags & FLAG_USER_VERIFIED)) return '本人の確認（user verification）がない';

  const signed = Buffer.concat([authData, createHash('sha256').update(clientDataBytes).digest()]);
  let ok = false;
  try {
    const key = createPublicKey({ key: expected.publicKey, format: 'jwk' });
    ok = verify('sha256', signed, { key, dsaEncoding: 'der' }, Buffer.from(assertion.signature, 'base64url'));
  } catch {
    ok = false;
  }
  return ok ? null : '署名を公開鍵で検証できない';
}

/** 署名を受け付けるかを判定する。受け付けるなら、記録に置く形を返す。 */
export function acceptSignature(req: SignRequest, ctx: SignContext): SignResult {
  const hash = contentHash(req.ticket.content);
  const submissionTarget = req.kind === 'approve' ? ctx.submission?.target : undefined;
  const target = signingTarget({
    kind: req.kind,
    ticketId: req.ticket.id,
    ticketType: req.ticket.type,
    contentHash: hash,
    answers: req.checklist.answers,
    submissionTarget,
  });

  // 1. 署名
  const publicKey = ctx.publicKeyOf(req.signer, req.credentialId);
  if (!publicKey) return { ok: false, step: 1, reason: '署名の passkey が、このユーザーに登録されていない' };
  const bad = verifyAssertion(req.assertion, { publicKey, challenge: challengeOf(target), origin: ctx.origin, rpId: ctx.rpId });
  if (bad) return { ok: false, step: 1, reason: bad };

  // 2. チェックリスト（決まり F）
  const answers: Record<string, Answer> = {};
  for (const item of req.checklist.items) {
    const a = req.checklist.answers[item];
    if (a === undefined) return { ok: false, step: 2, reason: `チェックリストに答えのない項目がある: ${item}` };
    if (a !== 'yes') return { ok: false, step: 2, reason: `チェックリストに「いいえ」がある: ${item}` };
    answers[item] = a;
  }
  const extra = Object.keys(req.checklist.answers).filter((k) => !req.checklist.items.includes(k));
  if (extra.length) return { ok: false, step: 2, reason: `チェックリストにない項目の答えがある: ${extra.join(', ')}` };

  if (req.kind === 'approve') {
    // 3. システムの判定: 承認する人が提出した人と違う（R-45）
    const sub = ctx.submission;
    if (!sub) return { ok: false, step: 3, reason: '提出の署名がない' };
    if (sub.signer === req.signer) return { ok: false, step: 3, reason: '提出した人は承認できない' };

    // 4. 中身が提出のときと同じ（R-44）。作業なら、系列の最後の採用が出発のコミットと同じ（R-46）
    if (sub.contentHash !== hash) return { ok: false, step: 4, reason: '提出の後に中身が変わった。提出をやり直す' };
    if (req.ticket.type === 'work') {
      const start = (req.ticket.content as { startCommit?: unknown }).startCommit;
      if (typeof start !== 'string') return { ok: false, step: 4, reason: '作業チケットに出発のコミットがない' };
      if (ctx.lastAdoptedCommit !== start) {
        return { ok: false, step: 4, reason: '系列の最後の採用が、提出で署名した出発のコミットと違う' };
      }
    }
  }

  return {
    ok: true,
    record: {
      kind: req.kind,
      ticketId: req.ticket.id,
      ticketType: req.ticket.type,
      signer: req.signer,
      credentialId: req.credentialId,
      contentHash: hash,
      answers,
      submissionTarget,
      target,
      assertion: req.assertion,
    },
  };
}
