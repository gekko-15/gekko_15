// 起票と作業チケットの下書きの試験（計画の 7 節、4c-1a、判断 28）。
// 下書きの変更チケットは束ねられず、作業チケットは起票した版を指し、後の起票し直しで変わらない。
// 起票の署名は、AI の代理のトークン（act のあるもの）を、記録を読む前に拒む。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bundlesToWithdraw, draftWork, openChanges, submitRefusal, yourTurn, type DraftDeps } from '../lib/tickets.ts';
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
