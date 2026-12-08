// 会話のまとめの試験（計画の 7 節、4c-1b、判断 24、R-7〜R-14）。モデルの出力は試験の中で作り、記録から作る部分と上限と縮め方を確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyModelOps, applyRecords, blank, dismissRecheck, markWrong, needsUpdate, pack, SECS, summaryInput, violations, type ModelOp } from '../lib/summary.ts';
import type { ChatMessage } from '../lib/store.ts';
import type { Ticket } from '../lib/model.ts';

const AT = '2026-01-01T00:00:00.000Z';
const msg = (seq: number, extra: Partial<ChatMessage> = {}): ChatMessage =>
  ({ topic: 'conv:alice', id: `m-${seq}`, seq, user: 'alice', scene: 'conversation', message: `発言 ${seq}`, status: 'done', reply: `返事 ${seq}`, at: AT, ...extra });
const set = (sec: string, key: string, text: string, src: number[], extra: Partial<ModelOp> = {}): ModelOp => ({ op: 'set', sec, key, text, src, ...extra });
const card = { question: 'どう束ねますか', options: [{ label: 'まとめる', reason: '近い', recommended: true }, { label: '分ける', reason: '独立', recommended: false }] };

function change(id: string, seq: number, filed?: number): Ticket {
  return {
    id, type: 'change', state: filed ? 'open' : 'draft', title: `題 ${id}`, createdBy: 'alice', createdAt: AT, updatedAt: AT,
    content: { title: `題 ${id}`, what: 'w', background: 'b', excerpt: 'e', acceptance: 'a', trigger: { user: 'alice', messageId: `m-${seq}`, seq } },
    ...(filed ? { filed: { version: filed, contentHash: 'h', documentKey: 'd', signer: 'alice', at: AT } } : {}),
  } as Ticket;
}

test('3 ターンごとか、「違う」の後に更新する（R-10）', () => {
  const c = blank();
  assert.equal(needsUpdate(c, 2), false);
  assert.equal(needsUpdate(c, 3), true);
  c.lastSeq = 3;
  assert.equal(needsUpdate(c, 4), false);
  c.force = true;
  assert.equal(needsUpdate(c, 4), true);
});

test('決まったことの節は記録から作り、モデルの返す行では書き換えない（R-9）', () => {
  const c = blank();
  applyRecords(c, { user: 'alice', messages: [msg(1), msg(2)], tickets: [change('C-1', 1, 1), change('C-2', 2)] });
  assert.deepEqual(c.sec.decided.map((r) => r.text), ['C-1「題 C-1」を起票した（版 1）', 'C-2「題 C-2」を下書きした']);
  const rejected = applyModelOps(c, [set('decided', 'x', 'C-3 を起票した', [2]), set('open', 'y', '次にすること', [2])], [2]);
  assert.deepEqual(rejected.map((r) => r.why), ['モデルが書けない節', 'モデルが書けない節']);
  assert.equal(c.sec.decided.length, 2);
  // ほかの人のきっかけの変更チケットは入らない
  const other = { ...change('C-9', 1), content: { ...(change('C-9', 1) as any).content, trigger: { user: 'bob', messageId: 'm-1', seq: 1 } } } as Ticket;
  applyRecords(c, { user: 'alice', messages: [msg(1)], tickets: [other] });
  assert.equal(c.sec.decided.length, 0);
});

test('答えを待つカードは未決の行になり、答えると消える（R-9）', () => {
  const c = blank();
  const asked = [msg(1, { cards: [card] })];
  applyRecords(c, { user: 'alice', messages: asked, tickets: [] });
  assert.deepEqual(c.sec.open.map((r) => [r.key, r.text]), [['card:1:0', 'どう束ねますか（AI の推奨: まとめる）']]);
  applyRecords(c, { user: 'alice', messages: [...asked, msg(2, { answerTo: { messageId: 'm-1', card: 0, option: 0 } })], tickets: [] });
  assert.deepEqual(c.sec.open, []);
});

test('どの行にも根拠の発言があり、渡していない発言の番号を根拠にする行は当てない（R-8）', () => {
  const c = blank();
  c.lastSeq = 3;
  const rejected = applyModelOps(c, [set('facts', 'f1', '一覧は 50 件ずつ', [4]), set('facts', 'f2', '根拠のない行', []), set('facts', 'f3', '古い発言が根拠', [1])], [4, 5, 6]);
  assert.deepEqual(rejected.map((r) => r.why), ['根拠がない', '根拠の番号が渡した発言にない']);
  assert.deepEqual(c.sec.facts.map((r) => [r.key, r.src]), [['f1', [4]]]);
  assert.deepEqual(violations(c), []);
});

test('長い会話でも、各節が上限以下になる。質問と答えは問いと答えを組にして縮める（R-7、R-14）', () => {
  const c = blank();
  for (let i = 1; i <= 30; i++) {
    applyModelOps(c, [
      set('purpose', `p${i}`, `目的 ${i}`, [i]),
      set('facts', `f${i}`, `事実 ${i}`, [i]),
      set('qa', `q${i}`, `答え ${i}`, [i], { topic: `問い ${i}`, short: `短く ${i}` }),
    ], [i]);
    pack(c);
    for (const s of SECS) if (!s.keep) assert.ok(c.sec[s.k].length <= s.cap, `${s.k} が ${c.sec[s.k].length} 行`);
  }
  assert.deepEqual(violations(c), []);
  const packed = c.sec.qa.filter((r) => r.packed);
  assert.ok(packed.length >= 1);
  for (const r of packed) for (const part of r.text.split('、').filter((x) => !x.startsWith('これまで'))) assert.match(part, /問い \d+→/);
});

test('決まったことが上限を超えると、古いものを「ほか N 件」に畳む（R-7）', () => {
  const c = blank();
  const tickets = Array.from({ length: 8 }, (_, i) => change(`C-${i + 1}`, i + 1, 1));
  applyRecords(c, { user: 'alice', messages: [], tickets });
  assert.equal(c.sec.decided.length, 5);
  assert.equal(c.sec.decided[0].text, 'ほか 4 件（チケットの一覧にある）');
});

test('「違う」とした行は外れ、同じ主張は後の更新で当たらず、確かめ直しの行が出て、書き直しで消える（R-11、R-12）', () => {
  const c = blank();
  applyModelOps(c, [set('facts', 'f1', '一覧は 50 件ずつ出す', [1])], [1]);
  markWrong(c, 'facts', 'f1');
  assert.equal(c.sec.facts.length, 0);
  assert.equal(c.force, true);
  assert.deepEqual(c.sec.open.map((r) => r.key), ['recheck:f1']);
  // 同じ主張の言い直し（句読点と空白だけ違う）は当てない
  const rejected = applyModelOps(c, [set('facts', 'f9', '一覧は、50 件ずつ出す。', [2])], [2]);
  assert.deepEqual(rejected.map((r) => r.why), ['人が外した行と同じ主張']);
  assert.match(summaryInput(c, [], [msg(2)]), /外した行: 一覧は 50 件ずつ出す/);
  // 同じ話題（同じ key）の書き直しで、確かめ直しの行が消える
  applyModelOps(c, [set('facts', 'f1', '一覧は 20 件ずつ出す', [2])], [2]);
  assert.deepEqual(c.sec.open, []);
  // 人の操作でも消せる
  markWrong(c, 'facts', 'f1');
  dismissRecheck(c, 'recheck:f1');
  assert.deepEqual(c.sec.open, []);
  assert.throws(() => markWrong(c, 'decided', 'change:C-1'));
});

test('確かめ直しが上限を超えると 1 行に畳み、答えを待つカードの行は畳まない（R-13）', () => {
  const c = blank();
  const msgs = [msg(1, { cards: [card, card] })];
  applyRecords(c, { user: 'alice', messages: msgs, tickets: [] });
  for (let i = 1; i <= 6; i++) {
    applyModelOps(c, [set('facts', `f${i}`, `事実 ${i}`, [i])], [i]);
    markWrong(c, 'facts', `f${i}`);
  }
  applyRecords(c, { user: 'alice', messages: msgs, tickets: [] });
  assert.ok(c.sec.open.length <= 4, `未決が ${c.sec.open.length} 行`);
  assert.equal(c.sec.open.filter((r) => r.key.startsWith('card:')).length, 2);
  const fold = c.sec.open.find((r) => r.key === 'recheck:fold')!;
  assert.match(fold.text, /^確かめ直し ほか \d+ 件$/);
  assert.deepEqual(violations(c), []);
});
