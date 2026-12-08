// 監査の辿りの試験（計画の 7 節、4c-1a）。試験用の記録で、起票を含む 8 つの署名とハッシュが合い、
// 索引、本体、チケット、鍵、つながり、作業が指す起票の版のどれかを書き換えると、食い違いを出す。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonWebKey } from 'node:crypto';
import { audit, type AuditSource } from '../lib/audit.ts';
import { acceptSignature, challengeOf, signingTarget, type SignatureKind } from '../lib/signature.ts';
import { checklistFor } from '../lib/checklists.ts';
import { canonicalJson, contentHash, sha256Hex } from '../lib/hash.ts';
import type { ChangeContent, Series, SignatureIndex, Ticket, WorkPlan } from '../lib/model.ts';
import { makePasskey, ORIGIN, RP_ID } from './helpers.ts';

const BASE = 'b'.repeat(40);
const ADOPTED = 'a'.repeat(40);
const MERGED = 'c'.repeat(40);
const AT = '2026-01-01T00:00:00.000Z';

/** 変更チケットの起票から、作業 1 つ、マージ、リリースまで通した記録を作る。署名は 8 つ。 */
function fixture() {
  const people = { alice: makePasskey(), bob: makePasskey() };
  const keys = new Map<string, JsonWebKey>([['alice/alice-cred', people.alice.jwk], ['bob/bob-cred', people.bob.jwk]]);
  const records = new Map<string, string>();
  const index = new Map<string, SignatureIndex[]>();
  const base = { createdBy: 'alice', createdAt: AT, updatedAt: AT };
  const request: ChangeContent = {
    title: '件数', what: '一覧に件数を出したい', background: '数えるのに手間がかかる', excerpt: 'alice: 件数が見たい',
    acceptance: '一覧の上に件数が出る', trigger: { user: 'alice', messageId: 'm-1' },
  };
  const plan: WorkPlan = {
    purpose: '一覧の件数を見られるようにする', goal: '一覧に件数を足す', done: ['試験が通る'],
    cutoff: { maxTurns: 60, deadlineMinutes: 60 }, steps: ['API に件数を足す'], notes: '',
  };
  const items = [{ series: 'c-1', commit: ADOPTED, works: [{ id: 'W-1', title: '件数', changeIds: ['C-1'] }] }];
  const tickets: Ticket[] = [
    { ...base, id: 'C-1', type: 'change', state: 'draft', title: '件数', createdVia: 'spiffe://example/conversation', content: request },
    { ...base, id: 'W-1', type: 'work', state: 'adopted', title: '件数', content: { changeIds: ['C-1'], changes: [{ id: 'C-1', version: 1, contentHash: contentHash(request) }], series: 'c-1', startCommit: BASE, plan, checks: [] }, adoption: { commit: ADOPTED, branch: 'gekko/c-1/series', buildId: 'b-1' } },
    { ...base, id: 'M-1', type: 'merge', state: 'done', title: 'マージ', content: { series: ['c-1'], heads: { 'c-1': ADOPTED }, base: BASE, items }, merge: { commit: MERGED, branch: 'gekko/merge/m-1', buildId: 'b-2', mainBefore: BASE } },
    { ...base, id: 'R-1', type: 'release', state: 'done', title: 'リリース', content: { commit: MERGED, mergeId: 'M-1', items, reversible: 'yes' }, release: { buildId: 'b-3', runningVersion: MERGED, at: AT } },
  ];
  const series: Series[] = [{ id: 'c-1', branch: 'gekko/c-1/series', base: BASE, lastAdopted: ADOPTED }];

  const put = (prefix: string, body: unknown) => {
    const text = canonicalJson(body);
    const key = `${prefix}/${sha256Hex(text)}.json`;
    records.set(key, text);
    return key;
  };
  /** 署名を確かめるサービスと同じ形で、判定を通して記録と索引を置く。 */
  function sign(id: string, kind: SignatureKind, signer: 'alice' | 'bob') {
    const t = tickets.find((x) => x.id === id)!;
    const sigs = index.get(id) ?? [];
    const sub = [...sigs].reverse().find((s) => s.kind === 'submit');
    const items = checklistFor(t.type, kind)!;
    const answers = Object.fromEntries(items.map((i) => [i, 'yes' as const]));
    const submissionTarget = kind === 'approve' ? sub?.target : undefined;
    const target = signingTarget({ kind, ticketId: t.id, ticketType: t.type, contentHash: contentHash(t.content), answers, submissionTarget });
    const res = acceptSignature(
      { kind, ticket: { id: t.id, type: t.type, content: t.content }, checklist: { items, answers }, signer, credentialId: `${signer}-cred`, assertion: people[signer].assertion(challengeOf(target)) },
      { rpId: RP_ID, origin: ORIGIN, publicKeyOf: (u, c) => keys.get(`${u}/${c}`), submission: sub && { signer: sub.signer, contentHash: sub.contentHash, target: sub.target }, lastAdoptedCommit: BASE },
    );
    assert.ok(res.ok, JSON.stringify(res));
    const documentKey = put('documents', { ticketId: t.id, type: t.type, content: t.content });
    const recordKey = put('signatures', { ...res.record, documentKey });
    sigs.push({ ticketId: t.id, seq: sigs.length + 1, kind, signer, target: res.record.target, contentHash: res.record.contentHash, answers: res.record.answers, submissionTarget: res.record.submissionTarget, recordKey, documentKey, at: AT });
    index.set(id, sigs);
  }
  sign('C-1', 'file', 'alice');
  sign('W-1', 'submit', 'alice');
  sign('W-1', 'approve', 'bob');
  sign('W-1', 'adopt', 'alice');
  sign('M-1', 'submit', 'alice');
  sign('M-1', 'approve', 'bob');
  sign('R-1', 'submit', 'alice');
  sign('R-1', 'approve', 'bob');

  const src: AuditSource = {
    rpId: RP_ID,
    origin: ORIGIN,
    listTickets: async () => structuredClone(tickets),
    listSignatures: async (id) => structuredClone(index.get(id) ?? []),
    getSeries: async (id) => series.find((s) => s.id === id),
    getPasskey: async (u, c) => keys.get(`${u}/${c}`),
    getRecord: async (k) => records.get(k),
  };
  return { src, tickets, index, records, keys, series, sign };
}

test('動いているバージョンから変更チケットの起票まで辿り、8 つの署名とハッシュがすべて合う', async () => {
  const { src } = fixture();
  const r = await audit(src, MERGED);
  assert.deepEqual(r.problems, []);
  assert.equal(r.signatureCount, 8);
  assert.deepEqual(r.steps.map((s) => s.ticketId), ['R-1', 'M-1', 'W-1', 'C-1']);
  const c = r.steps.at(-1)!;
  assert.deepEqual(c.signatures.map((x) => [x.kind, x.signer]), [['file', 'alice']]);
  assert.equal(c.createdVia, 'spiffe://example/conversation');
});

test('作業の後に変更チケットを起票し直しても、作業が指す版 1 の署名までの辿りは変わらない', async () => {
  const f = fixture();
  const c = f.tickets.find((t) => t.id === 'C-1') as Extract<Ticket, { type: 'change' }>;
  c.content = { ...c.content, acceptance: '一覧の上と下に件数が出る' };
  f.sign('C-1', 'file', 'alice');
  const r = await audit(f.src, MERGED);
  assert.deepEqual(r.problems, []);
  assert.equal(r.signatureCount, 9);
  const w = f.tickets.find((t) => t.id === 'W-1') as Extract<Ticket, { type: 'work' }>;
  assert.deepEqual(w.content.changes.map((x) => x.version), [1]);
});

test('作業が指す版のハッシュが起票の署名と合わないと、食い違いを出す', async () => {
  const f = fixture();
  const w = f.tickets.find((t) => t.id === 'W-1') as Extract<Ticket, { type: 'work' }>;
  w.content.changes[0].contentHash = '0'.repeat(64);
  const r = await audit(f.src, MERGED);
  assert.ok(r.problems.includes('C-1: 作業チケット W-1 が指す版 1 のハッシュが、起票の署名の中身と合わない'), r.problems.join('\n'));
});

test('起票の署名の索引が欠けると、起票の署名がないと出す', async () => {
  const f = fixture();
  f.index.set('C-1', []);
  const r = await audit(f.src, MERGED);
  assert.ok(r.problems.includes('C-1: file の署名がない'), r.problems.join('\n'));
  assert.ok(r.problems.includes('C-1: 作業チケット W-1 が指す版 1 の起票の署名がない'), r.problems.join('\n'));
});

test('索引の中身のハッシュを 1 つ書き換えると、食い違いを出す', async () => {
  const f = fixture();
  f.index.get('M-1')![1].contentHash = '0'.repeat(64);
  const r = await audit(f.src, MERGED);
  assert.ok(r.problems.some((p) => p.startsWith('M-1 の approve') && p.includes('中身のハッシュが合わない')), r.problems.join('\n'));
});

test('索引の対象のハッシュを書き換えると、食い違いを出す', async () => {
  const f = fixture();
  f.index.get('R-1')![0].target = '0'.repeat(64);
  const r = await audit(f.src, MERGED);
  assert.ok(r.problems.some((p) => p.includes('R-1') && p.includes('対象のハッシュ')), r.problems.join('\n'));
});

test('署名の記録の本体を書き換えると、名前のハッシュと合わない', async () => {
  const f = fixture();
  const key = f.index.get('W-1')![0].recordKey;
  f.records.set(key, f.records.get(key)!.replace('"submit"', '"adopt"'));
  const r = await audit(f.src, MERGED);
  assert.ok(r.problems.some((p) => p.includes('署名の記録の中身のハッシュが名前と合わない')), r.problems.join('\n'));
});

test('対象の文書の本体を書き換えると、名前のハッシュと合わない', async () => {
  const f = fixture();
  const key = f.index.get('W-1')![1].documentKey;
  f.records.set(key, f.records.get(key)!.replace('一覧に件数を足す', '別のことをする'));
  const r = await audit(f.src, MERGED);
  assert.ok(r.problems.some((p) => p.includes('対象の文書の中身のハッシュが名前と合わない')), r.problems.join('\n'));
});

test('名前のハッシュまで整えて、対象の文書と記録を差し替えても、署名した中身と合わない', async () => {
  const f = fixture();
  const idx = f.index.get('W-1')![1];
  const put = (prefix: string, body: unknown) => {
    const text = canonicalJson(body);
    const key = `${prefix}/${sha256Hex(text)}.json`;
    f.records.set(key, text);
    return key;
  };
  const doc = JSON.parse(f.records.get(idx.documentKey)!);
  doc.content.plan.goal = '別のことをする';
  const documentKey = put('documents', doc);
  const record = JSON.parse(f.records.get(idx.recordKey)!);
  idx.recordKey = put('signatures', { ...record, documentKey });
  idx.documentKey = documentKey;
  const r = await audit(f.src, MERGED);
  assert.ok(r.problems.includes('W-1 の approve の署名（2）: 対象の文書が、署名した中身のハッシュと合わない'), r.problems.join('\n'));
});

test('承認の後にチケットの中身を書き換えると、食い違いを出す', async () => {
  const f = fixture();
  const w = f.tickets.find((t) => t.id === 'W-1')!;
  (w.content as { plan: { goal: string } }).plan.goal = '別のことをする';
  const r = await audit(f.src, MERGED);
  assert.ok(r.problems.includes('W-1: 今のチケットの中身が、承認した中身と違う'), r.problems.join('\n'));
});

test('署名の passkey の公開鍵を差し替えると、署名を検証できない', async () => {
  const f = fixture();
  f.keys.set('bob/bob-cred', makePasskey().jwk);
  const r = await audit(f.src, MERGED);
  assert.ok(r.problems.some((p) => p.includes('passkey の署名: 署名を公開鍵で検証できない')), r.problems.join('\n'));
});

test('承認の署名の索引が欠けると、署名がないと出す', async () => {
  const f = fixture();
  f.index.set('R-1', f.index.get('R-1')!.filter((s) => s.kind !== 'approve'));
  const r = await audit(f.src, MERGED);
  assert.ok(r.problems.includes('R-1: approve の署名がない'), r.problems.join('\n'));
});

test('マージに入れたコミットを採用した作業がないと、つながりが切れたと出す', async () => {
  const f = fixture();
  const w = f.tickets.find((t) => t.id === 'W-1') as Extract<Ticket, { type: 'work' }>;
  w.adoption!.commit = 'd'.repeat(40);
  const r = await audit(f.src, MERGED);
  assert.ok(r.problems.some((p) => p.includes('採用した作業チケットがない')), r.problems.join('\n'));
});

test('マージのコミットがリリースのコミットと違うと、食い違いを出す', async () => {
  const f = fixture();
  const m = f.tickets.find((t) => t.id === 'M-1') as Extract<Ticket, { type: 'merge' }>;
  m.merge!.commit = 'e'.repeat(40);
  const r = await audit(f.src, MERGED);
  assert.ok(r.problems.includes('M-1: マージのコミットが、リリースのコミットと違う'), r.problems.join('\n'));
});

test('動いているバージョンを出したリリースがないと、そう出す', async () => {
  const { src } = fixture();
  const r = await audit(src, 'f'.repeat(40));
  assert.equal(r.steps.length, 0);
  assert.match(r.problems[0], /リリースチケットがない/);
});
