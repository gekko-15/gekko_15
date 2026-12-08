// 署名を確かめるサービス（設計書 6 節）。判定は lib/signature.ts にある。
//   POST /api/tickets/{id}/challenge  署名の対象のハッシュと challenge を返す（画面が passkey に渡す）
//   POST /api/tickets/{id}/sign       署名を確かめ、記録に置き、流れを起こすか再開する。起票は、変更チケットの版を記録するだけで、流れを起こさない
// 起票は人だけが行う（判断 28）。AI の代理のトークン（act のあるもの）は、ここに届いても拒む。
//   { park: true, ticketId, taskToken }  流れが承認を待つときに呼ぶ。タスクトークンを、このサービスだけが読むテーブルに置く
// 承認を待つ流れを再開できるのは、このサービスのロールだけである（判断 19、R-87）。
import { SendTaskSuccessCommand, SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { acceptSignature, challengeOf, signingTarget, type SignatureKind, type SubmissionRecord } from '../lib/signature.ts';
import { checklistFor, mayRoleSign } from '../lib/checklists.ts';
import { contentHash } from '../lib/hash.ts';
import { assertNoInferenceToken } from '../lib/secret-guard.ts';
import { getPasskey, getSeries, getTicket, listSignatures, putApproval, putRecord, putSignatureIndex, putTicket, putWait, takeWait } from '../lib/store.ts';
import { nowIso, type MergeTicket, type Ticket } from '../lib/model.ts';
import { submitRefusal } from '../lib/tickets.ts';
import { bodyOf, HttpError, json, userOf, type HttpEvent, type HttpResult } from '../lib/http.ts';

const sfn = new SFNClient({});
const FLOWS = { work: process.env.WORK_FLOW!, adopt: process.env.ADOPT_FLOW!, merge: process.env.MERGE_FLOW!, release: process.env.RELEASE_FLOW! };

/** 今のチケットの状態から、受け付ける署名の種類と、その前の状態を決める。 */
function expectedState(t: Ticket, kind: SignatureKind): Ticket['state'] {
  if (t.type === 'change') {
    if (kind !== 'file') throw new HttpError(400, `変更チケットに ${kind} の署名はない`);
    // 初めての起票は下書きから、起票し直しは起票した状態から
    return t.filed ? 'open' : 'draft';
  }
  if (kind === 'file') throw new HttpError(400, `${t.type} のチケットに起票の署名はない`);
  if (kind === 'submit') return 'draft';
  if (kind === 'approve') return 'submitted';
  if (kind === 'adopt' && t.type === 'work') return 'review';
  throw new HttpError(400, `${t.type} のチケットに ${kind} の署名はない`);
}

async function context(t: Ticket, kind: SignatureKind) {
  const sigs = await listSignatures(t.id);
  let submission: SubmissionRecord | undefined;
  if (kind === 'approve') {
    const s = [...sigs].reverse().find((x) => x.kind === 'submit');
    if (s) submission = { signer: s.signer, contentHash: s.contentHash, target: s.target };
  }
  let lastAdoptedCommit: string | undefined;
  if (t.type === 'work') lastAdoptedCommit = (await getSeries(t.content.series))?.lastAdopted;
  return { sigs, submission, lastAdoptedCommit };
}

async function loadFor(event: HttpEvent, kind: SignatureKind) {
  // 記録を読む前に拒む。AI の代理のトークンは、起票を含むどの署名にも使えない
  if (event.requestContext.authorizer?.jwt?.claims?.act) throw new HttpError(403, 'AI の代理のトークンでは署名できない');
  const id = event.pathParameters?.id ?? '';
  const t = await getTicket(id);
  if (!t) throw new HttpError(404, `チケット ${id} がない`);
  const { user, groups, viaPasskey } = userOf(event);
  if (!viaPasskey) throw new HttpError(403, 'passkey でログインしてから署名する');
  if (!mayRoleSign(t.type, kind, groups)) throw new HttpError(403, `${kind} の署名をする役がない`);
  const items = checklistFor(t.type, kind)!;
  const expect = expectedState(t, kind);
  if (t.state !== expect) throw new HttpError(409, `今の状態（${t.state}）では ${kind} の署名を受け付けない。取り直す`);
  if (t.type === 'change' && t.filed?.contentHash === contentHash(t.content)) throw new HttpError(409, '今の下書きは、起票した版と同じである');
  // 提出の前に満たすこと（計画の確かめ、「失敗時に戻せる」）。画面でもボタンを押せなくしているが、ここでも止める（R-18）
  if (kind === 'submit') {
    const refusal = submitRefusal(t);
    if (refusal) throw new HttpError(409, refusal);
  }
  return { t, user, items, expect };
}

async function challenge(event: HttpEvent): Promise<HttpResult> {
  const b = bodyOf(event);
  const kind = b.kind as SignatureKind;
  const { t, items } = await loadFor(event, kind);
  const { submission } = await context(t, kind);
  const target = signingTarget({ kind, ticketId: t.id, ticketType: t.type, contentHash: contentHash(t.content), answers: b.answers ?? {}, submissionTarget: kind === 'approve' ? submission?.target : undefined });
  return json(200, { ticketId: t.id, kind, target, challenge: challengeOf(target), checklist: items, content: t.content });
}

async function sign(event: HttpEvent): Promise<HttpResult> {
  const b = bodyOf(event);
  const kind = b.kind as SignatureKind;
  const { t, user, items, expect } = await loadFor(event, kind);
  assertNoInferenceToken(t.content);
  const { sigs, submission, lastAdoptedCommit } = await context(t, kind);

  // 公開鍵は先に引いておく。acceptSignature は同期の判定にしてある
  const credentialId = String(b.credentialId ?? '');
  const jwk = await getPasskey(user, credentialId);
  const res = acceptSignature(
    { kind, ticket: { id: t.id, type: t.type, content: t.content }, checklist: { items, answers: b.answers ?? {} }, signer: user, credentialId, assertion: b.assertion },
    { rpId: process.env.RP_ID!, origin: process.env.APP_ORIGIN!, publicKeyOf: () => jwk, submission, lastAdoptedCommit },
  );
  if (!res.ok) return json(400, { error: '署名を受け付けない', step: res.step, reason: res.reason });

  // 記録: 対象の文書と署名を、中身のハッシュの名前で記録のバケット（Object Lock）に置き、索引を書く
  const doc = await putRecord('RECORD_BUCKET', 'documents', { ticketId: t.id, type: t.type, content: t.content });
  const rec = await putRecord('RECORD_BUCKET', 'signatures', { ...res.record, documentKey: doc.key });
  const at = nowIso();
  await putSignatureIndex({
    ticketId: t.id, seq: sigs.length + 1, kind, signer: user, target: res.record.target, contentHash: res.record.contentHash,
    answers: res.record.answers, submissionTarget: res.record.submissionTarget, recordKey: rec.key, documentKey: doc.key, at,
  });

  // 状態を進め、流れを起こすか再開する
  const next = { ...t, updatedAt: at } as Ticket;
  if (next.type === 'change') {
    next.state = 'open';
    next.filed = { version: (next.filed?.version ?? 0) + 1, contentHash: res.record.contentHash, documentKey: doc.key, signer: user, at };
    await putTicket(next, expect);
  } else if (kind === 'submit') {
    next.state = 'submitted';
    next.submittedBy = user;
    await putTicket(next, expect);
    await sfn.send(new StartExecutionCommand({ stateMachineArn: FLOWS[t.type as 'work' | 'merge' | 'release'], name: `${t.id}-${Date.now()}`, input: JSON.stringify({ ticketId: t.id }) }));
  } else if (kind === 'approve') {
    const approvalId = `apv-${res.record.target.slice(0, 20)}`;
    await putApproval({
      id: approvalId, kind: t.type as 'work' | 'merge' | 'release', status: 'approved', ticket: t.id,
      startCommit: t.type === 'work' ? t.content.startCommit : t.type === 'release' ? t.content.commit : (t as MergeTicket).content.base,
      submitter: submission!.signer, approver: user,
    });
    next.state = 'approved';
    (next as { approvalId?: string }).approvalId = approvalId;
    await putTicket(next, expect);
    const token = await takeWait(t.id);
    if (!token) throw new HttpError(409, '承認を待つ流れが見つからない');
    await sfn.send(new SendTaskSuccessCommand({ taskToken: token, output: JSON.stringify({ approvalId }) }));
  } else {
    next.state = 'adopting';
    await putTicket(next, expect);
    await sfn.send(new StartExecutionCommand({ stateMachineArn: FLOWS.adopt, name: `${t.id}-adopt-${Date.now()}`, input: JSON.stringify({ ticketId: t.id }) }));
  }
  return json(200, { ticketId: t.id, kind, state: next.state, target: res.record.target, recordKey: rec.key });
}

export async function handler(event: HttpEvent | { park: true; ticketId: string; taskToken: string }): Promise<HttpResult | { parked: string }> {
  if ('park' in event) {
    await putWait(event.ticketId, event.taskToken);
    return { parked: event.ticketId };
  }
  try {
    if (event.rawPath.endsWith('/challenge')) return await challenge(event);
    if (event.rawPath.endsWith('/sign')) return await sign(event);
    return json(404, { error: 'not found' });
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { error: e.message });
    if ((e as Error).name === 'InferenceTokenRejected') return json(400, { error: (e as Error).message });
    if ((e as Error).name === 'ConditionalCheckFailedException') return json(409, { error: 'ほかの操作で状態が変わった。取り直す' });
    throw e;
  }
}
