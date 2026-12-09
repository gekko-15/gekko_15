// 起票と作業チケットの下書きの試験（計画の 7 節、4c-1a、判断 28）。
// 下書きの変更チケットは束ねられず、作業チケットは起票した版を指し、後の起票し直しで変わらない。
// 起票の署名は、AI の代理のトークン（act のあるもの）を、記録を読む前に拒む。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bundlesToWithdraw, changeStatus, draftWork, openChanges, submitRefusal, yourTurn, type DraftDeps } from '../lib/tickets.ts';
import { PlanRejected } from '../lib/plan.ts';
import { contentHash } from '../lib/hash.ts';
import type { Bundle, ChangeContent, ChangeTicket, Series, Ticket } from '../lib/model.ts';
import type { HttpEvent } from '../lib/http.ts';

const AT = '2026-01-01T00:00:00.000Z';
const HEAD = 'a'.repeat(40);

function change(id: string, filed: boolean, what = '一覧に件数を出したい'): ChangeTicket {
  const content: ChangeContent = { title: id, what, background: '背景', excerpt: '抜き書き', acceptance: '目安', trigger: { user: 'alice', messageId: 'm-1' } };
  return {
    id, type: 'change', state: filed ? 'open' : 'draft', title: id, createdBy: 'alice', createdVia: 'spiffe://example/conversation', createdAt: AT, updatedAt: AT, content,
    ...(filed ? { filed: { version: 1, contentHash: contentHash(content), documentKey: 'documents/x.json', signer: 'alice', at: AT } } : {}),
  };
}

function deps(tickets: Ticket[]): DraftDeps {
  const series = new Map<string, Series>();
  let n = 0;
  return {
    listTickets: async () => structuredClone(tickets),
    getSeries: async (id) => series.get(id),
    putSeries: async (s) => void series.set(s.id, s),
    mainHead: async () => HEAD,
    nextTicketId: async () => `W-${++n}`,
    now: () => AT,
  };
}

test('未着手の変更チケットは、起票したものだけで、下書きは入らない', () => {
  const r = openChanges([change('C-1', true), change('C-2', false)]);
  assert.deepEqual(r.map((c) => c.id), ['C-1']);
});

test('下書きの変更チケットを束ねようとすると、まだ起票していないと拒む', async () => {
  await assert.rejects(draftWork(deps([change('C-1', true), change('C-2', false)]), { user: 'alice', changeIds: ['C-1', 'C-2'] }), (e) => e instanceof PlanRejected && /C-2 は、まだ起票していない/.test(e.message));
});

test('作業チケットは起票した版を指し、計画は空で、提出できない', async () => {
  const c = change('C-1', true);
  const w = await draftWork(deps([c]), { user: 'alice', changeIds: ['C-1'] });
  assert.deepEqual(w.content.changes, [{ id: 'C-1', version: 1, contentHash: c.filed!.contentHash }]);
  assert.equal(w.content.plan, null);
  assert.equal(w.content.startCommit, HEAD);
  assert.equal(w.createdVia, undefined);
  assert.equal(submitRefusal(w), '計画の下書きがまだない');
  assert.equal(yourTurn(w, 'alice', ['developer']), '計画の下書きを待つ');
});

test('作業チケットを作った後に変更チケットを起票し直しても、作業が指す版とハッシュは変わらない', async () => {
  const c = change('C-1', true);
  const w = await draftWork(deps([c]), { user: 'alice', changeIds: ['C-1'] });
  const pinned = structuredClone(w.content.changes);
  c.content = { ...c.content, acceptance: '別の目安' };
  c.filed = { version: 2, contentHash: contentHash(c.content), documentKey: 'documents/y.json', signer: 'alice', at: AT };
  assert.deepEqual(w.content.changes, pinned);
  assert.notEqual(w.content.changes[0].contentHash, c.filed.contentHash);
  // 動いている作業に入った変更チケットは、起票し直しても未着手に戻らない
  assert.deepEqual(openChanges([c, w]).map((x) => x.id), []);
});

test('作業チケットができると、その変更チケットを含む出ている案だけを取り下げる', () => {
  const b = (id: string, changeIds: string[], status: Bundle['status'] = 'active'): Bundle => ({ id, viewpoint: '', difference: '', changeIds, reason: '', status, job: 'j-1', at: AT });
  const r = bundlesToWithdraw([b('B-1', ['C-1', 'C-2']), b('B-2', ['C-3']), b('B-3', ['C-1'], 'withdrawn')], ['C-1']);
  assert.deepEqual(r.map((x) => x.id), ['B-1']);
});

test('変更チケットの番は、下書きを詰めて起票することである', () => {
  assert.equal(yourTurn(change('C-1', false), 'alice', ['developer']), '下書きを詰めて起票する');
  assert.equal(yourTurn(change('C-1', false), 'bob', ['approver']), undefined);
});

test('起票の署名は、AI の代理のトークンを、記録を読む前に拒む', async () => {
  const { handler } = await import('../functions/signature.ts');
  const event: HttpEvent = {
    rawPath: '/api/tickets/C-1/sign', headers: {}, pathParameters: { id: 'C-1' },
    requestContext: { http: { method: 'POST', path: '/api/tickets/C-1/sign' }, authorizer: { jwt: { claims: { username: 'alice', act: 'spiffe://example/conversation' } } } },
    body: JSON.stringify({ kind: 'file' }),
  };
  const r = (await handler(event)) as { statusCode: number; body: string };
  assert.equal(r.statusCode, 403);
  assert.match(JSON.parse(r.body).error, /AI の代理のトークン/);
});

// 変更チケットの状態（決まり H、R-69）。保存した state でなく、作業、マージ、リリースから求める。
function work(id: string, state: Ticket['state'], changeIds: string[]): Ticket {
  return { id, type: 'work', state, title: id, createdBy: 'alice', createdAt: AT, updatedAt: AT,
    content: { changeIds, changes: [], series: 's-1', startCommit: HEAD, plan: null, checks: [] } } as Ticket;
}
function carrier(type: 'merge' | 'release', id: string, state: Ticket['state'], workIds: string[]): Ticket {
  const items = [{ series: 's-1', commit: HEAD, works: workIds.map((w) => ({ id: w, title: w, changeIds: ['C-1'] })) }];
  const content = type === 'merge' ? { series: ['s-1'], heads: {}, base: HEAD, items } : { commit: HEAD, mergeId: 'M-1', items };
  return { id, type, state, title: id, createdBy: 'alice', createdAt: AT, updatedAt: AT, content } as Ticket;
}
const statusOf = (ts: Ticket[], bundles: Bundle[] = []) => changeStatus(ts[0] as ChangeTicket, ts, bundles);

test('変更チケットの状態: 作業に入る前は未着手で、入っている案の数を添える', () => {
  const b = { status: 'active', changeIds: ['C-1'] } as Bundle;
  assert.equal(statusOf([change('C-1', true)], [b, { ...b, status: 'withdrawn' } as Bundle]).label, '未着手（案 1 件）');
});

test('変更チケットの状態: 作業の段階から、マージ待ち、リリース待ち、完了まで進む', () => {
  const c = change('C-1', true);
  assert.equal(statusOf([c, work('W-1', 'draft', ['C-1'])]).label, '進行中（計画中、次は alice）');
  assert.equal(statusOf([c, work('W-1', 'submitted', ['C-1'])]).label, '進行中（承認待ち、次は 承認者）');
  assert.equal(statusOf([c, work('W-1', 'adopted', ['C-1'])]).stage, 'マージ待ち');
  assert.equal(statusOf([c, work('W-1', 'adopted', ['C-1']), carrier('merge', 'M-1', 'done', ['W-1'])]).stage, 'リリース待ち');
  const failedRelease = carrier('release', 'R-1', 'failed', ['W-1']);
  assert.equal(statusOf([c, work('W-1', 'adopted', ['C-1']), carrier('merge', 'M-1', 'done', ['W-1']), failedRelease]).stage, 'リリース待ち');
  const done = [c, work('W-1', 'adopted', ['C-1']), carrier('merge', 'M-1', 'done', ['W-1']), failedRelease, carrier('release', 'R-2', 'done', ['W-1'])];
  assert.deepEqual(statusOf(done), { state: 'done', label: '完了' });
});

test('変更チケットの状態: 失敗した作業は数えず、未着手に戻る', () => {
  assert.equal(statusOf([change('C-1', true), work('W-1', 'failed', ['C-1'])]).state, 'open');
});

test('変更チケットの状態: 作業が 2 つあれば、手前の段階と済んだ件数を出す', () => {
  const ts = [change('C-1', true), work('W-1', 'adopted', ['C-1']), work('W-2', 'review', ['C-1']), carrier('merge', 'M-1', 'done', ['W-1']), carrier('release', 'R-1', 'done', ['W-1'])];
  assert.equal(statusOf(ts).label, '進行中（レビュー待ち、次は alice、2 件中 1 件済み）');
});
