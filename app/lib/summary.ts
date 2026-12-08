// 会話のまとめ（判断 24、R-7〜R-14）。probes/summary/lib.mjs と mock/model/context.js の節、上限、縮め方を写した。
// モデルが書けるのは purpose、facts、qa の 3 節だけである。決まったこと（decided）と、答えを待つカードの行（open の card:）は、
// システムの記録から毎回作り直す（R-9）。「違う」とされた行は外し、外した文を覚え、未決に「確かめ直す」の行を足す（R-11、R-12）。
import type { ChangeTicket, Ticket, WorkTicket } from './model.ts';
import type { ChatMessage } from './store.ts';

export type SecKey = 'purpose' | 'open' | 'decided' | 'facts' | 'qa';

export const SECS: readonly { k: SecKey; title: string; cap: number; keep?: boolean }[] = [
  { k: 'purpose', title: 'この会話の目的', cap: 2 },
  { k: 'open', title: '未決と次にすること', cap: 4, keep: true },
  { k: 'decided', title: '決まったこと', cap: 5 },
  { k: 'facts', title: '分かったこと', cap: 4 },
  { k: 'qa', title: '質問と答え', cap: 3 },
];
export const MODEL_SECS: readonly SecKey[] = ['purpose', 'facts', 'qa'];
const cap = (k: SecKey) => SECS.find((s) => s.k === k)!.cap;

export interface Row {
  key: string;
  text: string;
  /** 根拠の発言の通し番号（R-8）。 */
  src: number[];
  topic?: string;
  short?: string;
  ids?: string[];
  fold?: boolean;
  packed?: boolean;
  cnt?: number;
}

export interface Summary {
  sec: Record<SecKey, Row[]>;
  packs: number;
  /** 人が「違う」とした行の文。後の更新で同じ主張を書かせない（R-11）。 */
  removed: string[];
  /** まとめに入れた最後の発言の通し番号。 */
  lastSeq: number;
  /** 次のターンで必ず更新する（「違う」と言ったターン。R-10）。 */
  force: boolean;
  version: number;
  updatedAt: string;
}

export const blank = (): Summary => ({ sec: { purpose: [], open: [], decided: [], facts: [], qa: [] }, packs: 0, removed: [], lastSeq: 0, force: false, version: 0, updatedAt: '' });
const uniq = (xs: number[]) => [...new Set(xs)].sort((a, b) => a - b);
const norm = (s: string) => s.replace(/[\s、。「」（）()・,.]/g, '');

/** 3 ターンごとか、「違う」の後のターンで更新する（R-10）。 */
export const EVERY = 3;
export function needsUpdate(c: Summary, lastSeq: number): boolean {
  return c.force || lastSeq - c.lastSeq >= EVERY;
}

/** 上限を超えた節を縮める（R-7、R-14）。決まったことは古いものを「ほか N 件」に畳み、分かったことは古いものを外し、質問と答えは古い 2 件を問いと答えの組のまま 1 行にする。 */
export function pack(c: Summary): void {
  const d = c.sec.decided;
  while (d.length > cap('decided')) {
    const i = d.findIndex((r) => !r.fold);
    if (i < 0) break;
    const [r] = d.splice(i, 1);
    let f = d.find((x) => x.fold);
    if (!f) {
      f = { key: 'fold', fold: true, text: '', ids: [], src: [] };
      d.unshift(f);
    }
    f.ids = [...new Set([...(f.ids ?? []), ...(r.ids ?? [r.key])])];
    f.src = uniq([...f.src, ...r.src]);
    f.text = `ほか ${f.ids.length} 件（チケットの一覧にある）`;
    c.packs++;
  }
  const fx = c.sec.facts;
  while (fx.length > cap('facts')) {
    fx.shift();
    c.packs++;
  }
  const q = c.sec.qa;
  while (q.length > cap('qa')) {
    const [a, b] = q.splice(0, 2);
    const part = (r: Row) => (r.packed ? r.text : `${r.topic ?? '問い'}→${r.short ?? r.text}`);
    const cnt = (a.cnt ?? 1) + (b.cnt ?? 1);
    q.unshift({ key: `${a.key}+${b.key}`, topic: `これまでの質問 ${cnt} 件`, text: `${part(a)}、${part(b)}`, cnt, src: uniq([...a.src, ...b.src]), packed: true });
    c.packs++;
  }
  const p = c.sec.purpose;
  while (p.length > cap('purpose')) p.shift();
  foldRechecks(c);
}

/** 未決が上限を超えたら、「確かめ直す」の行を古い順に 1 行に畳む。答えを待つカードの行は畳まない（R-13）。 */
function foldRechecks(c: Summary): void {
  const open = c.sec.open;
  const isRecheck = (r: Row) => r.key.startsWith('recheck:');
  while (open.length > cap('open')) {
    const singles = open.filter((r) => isRecheck(r) && !r.fold);
    const fold = open.find((r) => isRecheck(r) && r.fold);
    if (!singles.length || (!fold && singles.length < 2)) break;
    let f = fold;
    if (!f) {
      f = { key: 'recheck:fold', fold: true, text: '', ids: [], src: [] };
      open.splice(open.indexOf(singles[0]), 0, f);
    }
    const r = singles[0];
    open.splice(open.indexOf(r), 1);
    f.ids = [...(f.ids ?? []), ...(r.ids ?? [r.key])];
    f.src = uniq([...f.src, ...r.src]);
    f.text = `確かめ直し ほか ${f.ids.length} 件`;
  }
}

export interface ModelOp {
  op: 'set' | 'replace' | 'drop';
  sec: string;
  key: string;
  keys?: string[];
  text?: string;
  topic?: string;
  short?: string;
  src?: number[];
}

/** 確かめ直しの行を、書き直された行の key で外す（R-12）。 */
function clearRecheck(c: Summary, keys: string[]): void {
  c.sec.open = c.sec.open.filter((r) => !keys.some((k) => r.key === `recheck:${k}`));
  for (const f of c.sec.open.filter((r) => r.key === 'recheck:fold')) {
    f.ids = (f.ids ?? []).filter((id) => !keys.some((k) => id === `recheck:${k}`));
    f.text = `確かめ直し ほか ${f.ids.length} 件`;
  }
  c.sec.open = c.sec.open.filter((r) => !(r.key === 'recheck:fold' && !r.ids?.length));
}

/**
 * モデルの ops を確かめてから当てる。根拠の番号は、新しい発言の番号か、書き換える行がすでに持つ番号だけを認める。
 * モデルが書けない節（決まったこと、未決）と、外した行と同じ主張は当てない（R-9、R-11）。当てなかった op を理由と一緒に返す。
 */
export function applyModelOps(c: Summary, ops: ModelOp[] | undefined, newIds: number[]): { o: ModelOp; why: string }[] {
  const rejected: { o: ModelOp; why: string }[] = [];
  const ok = (src: number[], allowed: number[]) => src.every((i) => allowed.includes(i));
  const removed = new Set(c.removed.map(norm));
  for (const o of ops ?? []) {
    if (!MODEL_SECS.includes(o.sec as SecKey)) {
      rejected.push({ o, why: 'モデルが書けない節' });
      continue;
    }
    const k = o.sec as SecKey;
    const sec = c.sec[k];
    const src = (o.src ?? []).map(Number);
    if (o.text && removed.has(norm(o.text))) {
      rejected.push({ o, why: '人が外した行と同じ主張' });
      continue;
    }
    if (o.op === 'set') {
      if (!o.text) {
        rejected.push({ o, why: '文がない' });
        continue;
      }
      const r = sec.find((x) => x.key === o.key);
      if (!r && !src.length) {
        rejected.push({ o, why: '根拠がない' });
        continue;
      }
      if (!ok(src, [...newIds, ...(r?.src ?? [])])) {
        rejected.push({ o, why: '根拠の番号が渡した発言にない' });
        continue;
      }
      if (r) Object.assign(r, { text: o.text, topic: o.topic ?? r.topic, short: o.short ?? r.short, src: uniq([...r.src, ...src]), packed: false });
      else sec.push({ key: o.key, text: o.text, topic: o.topic, short: o.short, src: uniq(src) });
      clearRecheck(c, [o.key]);
    } else if (o.op === 'replace') {
      const olds = sec.filter((x) => (o.keys ?? []).includes(x.key));
      if (!olds.length) {
        rejected.push({ o, why: '置き換える行がない' });
        continue;
      }
      if (!o.text) {
        rejected.push({ o, why: '文がない' });
        continue;
      }
      if (!ok(src, [...newIds, ...olds.flatMap((x) => x.src)])) {
        rejected.push({ o, why: '根拠の番号が渡した発言にない' });
        continue;
      }
      const at = sec.indexOf(olds[0]);
      const rest = sec.filter((x) => !olds.includes(x));
      rest.splice(Math.min(at, rest.length), 0, { key: o.key, text: o.text, topic: o.topic, short: o.short, src: uniq([...olds.flatMap((x) => x.src), ...src]) });
      c.sec[k] = rest;
      clearRecheck(c, [o.key, ...(o.keys ?? [])]);
    } else if (o.op === 'drop') {
      const r = sec.find((x) => x.key === o.key);
      if (!r) {
        rejected.push({ o, why: '外す行がない' });
        continue;
      }
      c.sec[k] = sec.filter((x) => x !== r);
    } else rejected.push({ o, why: '知らない op' });
  }
  return rejected;
}

/**
 * 決まったことの節と、答えを待つカードの行を、記録から作り直す（R-9）。
 * 決まったこと: この会話がきっかけの変更チケット（下書きした、起票した）と、この会話のカードで束ねた作業チケット。
 * カードの行: この会話の、まだ答えていないカード。
 */
export function applyRecords(c: Summary, input: { user: string; messages: ChatMessage[]; tickets: Ticket[] }): void {
  const seqOf = new Map(input.messages.map((m) => [m.id, m.seq]));
  const decided: Row[] = [];
  for (const t of input.tickets) {
    if (t.type === 'change') {
      const ch = t as ChangeTicket;
      if (ch.content.trigger.user !== input.user) continue;
      const seq = ch.content.trigger.seq ?? seqOf.get(ch.content.trigger.messageId);
      if (!seq) continue;
      const what = ch.filed ? `を起票した（版 ${ch.filed.version}）` : 'を下書きした';
      decided.push({ key: `change:${t.id}`, text: `${t.id}「${t.title}」${what}`, src: [seq], ids: [t.id] });
    } else if (t.type === 'work') {
      const w = t as WorkTicket;
      if (w.fromChat?.topic !== `conv:${input.user}`) continue;
      decided.push({ key: `work:${t.id}`, text: `${t.id} に ${w.content.changeIds.join('、')} を束ねた`, src: [w.fromChat.seq], ids: [t.id] });
    }
  }
  decided.sort((a, b) => a.src[0] - b.src[0]);
  c.sec.decided = decided;

  const answered = new Set(input.messages.filter((m) => m.answerTo).map((m) => `${m.answerTo!.messageId}#${m.answerTo!.card}`));
  const cards: Row[] = [];
  for (const m of input.messages) {
    (m.cards ?? []).forEach((card, i) => {
      if (answered.has(`${m.id}#${i}`)) return;
      const rec = card.options.find((o) => o.recommended);
      cards.push({ key: `card:${m.seq}:${i}`, text: `${card.question}${rec ? `（AI の推奨: ${rec.label}）` : ''}`, src: [m.seq] });
    });
  }
  c.sec.open = [...cards, ...c.sec.open.filter((r) => !r.key.startsWith('card:'))];
  pack(c);
}

/** 人がまとめの行を「違う」とした（R-11、R-12）。行を外し、文を覚え、未決に「確かめ直す」の行を足し、次のターンで必ず更新する。 */
export function markWrong(c: Summary, sec: string, key: string): Row {
  if (!MODEL_SECS.includes(sec as SecKey)) throw new Error('「違う」にできるのは、目的、分かったこと、質問と答えの行だけ（ほかは記録から作る）');
  const k = sec as SecKey;
  const r = c.sec[k].find((x) => x.key === key);
  if (!r) throw new Error('その行がまとめにない');
  c.sec[k] = c.sec[k].filter((x) => x !== r);
  c.removed.push(r.text);
  c.sec.open.push({ key: `recheck:${key}`, text: `確かめ直す: ${r.topic ? `${r.topic} ` : ''}${r.text.slice(0, 40)}`, src: r.src, ids: [`recheck:${key}`] });
  c.force = true;
  pack(c);
  return r;
}

/** 人が「確かめ直す」の行を外した（R-12）。 */
export function dismissRecheck(c: Summary, key: string): void {
  if (!key.startsWith('recheck:')) throw new Error('外せるのは「確かめ直す」の行だけ');
  if (!c.sec.open.some((r) => r.key === key)) throw new Error('その行がまとめにない');
  c.sec.open = c.sec.open.filter((r) => r.key !== key);
}

/** 上限と根拠の自己点検。空なら R-7 と R-8 を満たす。 */
export function violations(c: Summary): string[] {
  const v: string[] = [];
  for (const s of SECS) {
    if (!s.keep && c.sec[s.k].length > s.cap) v.push(`${s.k} が上限 ${s.cap} を超えた（${c.sec[s.k].length}）`);
    for (const r of c.sec[s.k]) if (!r.src?.length) v.push(`${s.k} の ${r.key} に根拠がない`);
  }
  const nonCards = c.sec.open.filter((r) => !r.key.startsWith('card:')).length;
  const cards = c.sec.open.length - nonCards;
  if (c.sec.open.length > cap('open') && nonCards > 1) v.push(`open が上限 ${cap('open')} を超え、畳める行が残っている`);
  if (cards > cap('open')) v.push(`答えを待つカードが ${cards} 件ある（畳まない）`);
  return v;
}

/** まとめの出力の形（claude -p の --json-schema に渡す）。 */
export const SCHEMA = {
  type: 'object', required: ['ops'],
  properties: {
    ops: {
      type: 'array',
      items: {
        type: 'object', required: ['op', 'sec', 'key'],
        properties: {
          op: { enum: ['set', 'replace', 'drop'] }, sec: { enum: MODEL_SECS }, key: { type: 'string' },
          keys: { type: 'array', items: { type: 'string' } }, text: { type: 'string' }, topic: { type: 'string' }, short: { type: 'string' },
          src: { type: 'array', items: { type: 'integer' } },
        },
      },
    },
  },
} as const;

/** 発言 1 件を、まとめの入力の行にする。発言と返事は同じ番号を持つ。 */
export function messageLines(m: ChatMessage): string[] {
  const out = [`${m.seq} 人: ${m.message.replace(/\s+/g, ' ').slice(0, 1500)}`];
  if (m.reply) out.push(`${m.seq} AI: ${m.reply.replace(/\s+/g, ' ').slice(0, 1500)}`);
  return out;
}

/** まとめの呼び出しの入力（段階 2.6 で測った、詰めた形）。今のまとめ、外した行、新しい発言だけを渡す。 */
export function summaryInput(c: Summary, events: string[], messages: ChatMessage[]): string {
  const row = (k: SecKey, r: Row) => [r.key, ...(k === 'qa' ? [r.topic ?? '', r.text, r.short ?? ''] : [r.text]), r.src.join(',')].join(' | ');
  return [
    'まとめ:',
    ...SECS.map((s) => `[${s.k}${MODEL_SECS.includes(s.k) ? '' : '・読むだけ'}]\n${c.sec[s.k].map((r) => row(s.k, r)).join('\n') || '-'}`),
    `外した行: ${c.removed.length ? c.removed.join(' / ') : '-'}`,
    `イベント: ${events.length ? events.join(' / ') : '-'}`,
    '新しい発言:',
    ...(messages.length ? messages.flatMap(messageLines) : ['-']),
  ].join('\n');
}
