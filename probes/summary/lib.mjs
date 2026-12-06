// 会話のまとめの規則。mock/model/context.js の節、上限、縮め方を Node 用に写した。
// モデルが書いてよいのは purpose、facts、qa の 3 節。open と decided は台本のイベントからコードで書く。
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const here = new URL('.', import.meta.url);
export const SYS_SUM = readFileSync(new URL('prompt-summary.md', here), 'utf8');
export const SYS_REPLY = readFileSync(new URL('prompt-reply.md', here), 'utf8');
export const SYS_SUM_LEAN = readFileSync(new URL('prompt-summary-lean.md', here), 'utf8');

export const SECS = [
  { k: 'purpose', title: 'この会話の目的', cap: 2 },
  { k: 'open', title: '未決と次にすること', cap: 4, keep: true },
  { k: 'decided', title: '決まったこと', cap: 5 },
  { k: 'facts', title: '分かったこと', cap: 4 },
  { k: 'qa', title: '質問と答え', cap: 3 },
];
export const MODEL_SECS = ['purpose', 'facts', 'qa'];
const cap = (k) => SECS.find((s) => s.k === k).cap;
const uniq = (xs) => [...new Set(xs)].sort((a, b) => a - b);

export const blank = () => ({ packs: 0, sec: Object.fromEntries(SECS.map((s) => [s.k, []])) });

// 上限を超えた節を縮める（context.js の pack と同じ規則）。縮めた内容を返す
export const pack = (c) => {
  const out = [];
  const d = c.sec.decided;
  while (d.length > cap('decided')) {
    const i = d.findIndex((r) => !r.fold); if (i < 0) break;
    const [r] = d.splice(i, 1);
    let f = d.find((x) => x.fold);
    if (!f) { f = { key: 'fold', fold: true, text: '', ids: [], src: [] }; d.unshift(f); }
    f.ids = [...new Set([...f.ids, ...(r.ids ?? [r.key])])]; f.src = uniq([...f.src, ...r.src]);
    f.text = `ほか ${f.ids.length} 件（チケットの一覧にある）`; c.packs++; out.push({ sec: 'decided', fold: r.text });
  }
  const fx = c.sec.facts;
  while (fx.length > cap('facts')) { const [r] = fx.splice(0, 1); c.packs++; out.push({ sec: 'facts', dropped: r.text }); }
  const q = c.sec.qa;
  while (q.length > cap('qa')) {
    const [a, b] = q; q.splice(0, 2);
    const part = (r) => (r.packed ? r.text : r.short ?? r.text);
    const cnt = (a.cnt ?? 1) + (b.cnt ?? 1);
    q.unshift({ key: `${a.key}+${b.key}`, topic: `これまでの質問 ${cnt} 件`, text: `${part(a)}、${part(b)}`, cnt, src: uniq([...a.src, ...b.src]), packed: true });
    c.packs++; out.push({ sec: 'qa', merged: [a.text, b.text] });
  }
  const p = c.sec.purpose;
  while (p.length > cap('purpose')) { const r = p.shift(); out.push({ sec: 'purpose', dropped: r.text }); }
  return out;
};

// 台本のイベント（システムが書く行）を当てる。from は say か reply で、根拠の発言の番号に直す
export const applyEvent = (c, e, ids) => {
  const sec = c.sec[e.sec]; const src = e.from === 'say' ? [ids.say] : [ids.reply];
  if (e.op === 'set') {
    const r = sec.find((x) => x.key === e.key);
    if (r) Object.assign(r, { text: e.text, src: uniq([...r.src, ...src]) });
    else sec.push({ key: e.key, text: e.text, ids: e.ids ?? [e.key], src });
  } else if (e.op === 'replace') {
    const olds = sec.filter((x) => e.keys.includes(x.key)); const at = olds.length ? sec.indexOf(olds[0]) : sec.length;
    c.sec[e.sec] = sec.filter((x) => !e.keys.includes(x.key));
    c.sec[e.sec].splice(Math.min(at, c.sec[e.sec].length), 0, { key: e.key, text: e.text, ids: [e.key, ...e.keys], src: uniq([...olds.flatMap((x) => x.src), ...src]) });
  } else if (e.op === 'drop') {
    c.sec[e.sec] = sec.filter((x) => !(e.prefix ? x.key.startsWith(e.key) : x.key === e.key));
  }
};

// モデルの ops を確かめてから当てる。根拠の番号は、新しい発言の番号か、書き換える行がすでに持つ番号だけを認める。
// 認めない op は当てずに理由とともに返す
export const applyModelOps = (c, ops, newIds) => {
  const rejected = [];
  const ok = (src, allowed) => src.every((i) => allowed.includes(i));
  for (const o of ops ?? []) {
    if (!MODEL_SECS.includes(o.sec)) { rejected.push({ o, why: 'モデルが書けない節' }); continue; }
    const sec = c.sec[o.sec]; const src = o.src ?? [];
    if (o.op === 'set') {
      if (!o.text) { rejected.push({ o, why: '文がない' }); continue; }
      const r = sec.find((x) => x.key === o.key);
      const allowed = [...newIds, ...(r?.src ?? [])];
      if (!r && !src.length) { rejected.push({ o, why: '根拠がない' }); continue; }
      if (!ok(src, allowed)) { rejected.push({ o, why: '根拠の番号が渡した発言にない' }); continue; }
      if (r) Object.assign(r, { text: o.text, topic: o.topic ?? r.topic, short: o.short ?? r.short, src: uniq([...r.src, ...src]), packed: false });
      else sec.push({ key: o.key, text: o.text, topic: o.topic, short: o.short, src: uniq(src) });
    } else if (o.op === 'replace') {
      const olds = sec.filter((x) => (o.keys ?? []).includes(x.key));
      if (!olds.length) { rejected.push({ o, why: '置き換える行がない' }); continue; }
      if (!o.text) { rejected.push({ o, why: '文がない' }); continue; }
      const allowed = [...newIds, ...olds.flatMap((x) => x.src)];
      if (!ok(src, allowed)) { rejected.push({ o, why: '根拠の番号が渡した発言にない' }); continue; }
      const at = sec.indexOf(olds[0]);
      c.sec[o.sec] = sec.filter((x) => !olds.includes(x));
      c.sec[o.sec].splice(Math.min(at, c.sec[o.sec].length), 0, { key: o.key, text: o.text, topic: o.topic, short: o.short, src: uniq([...olds.flatMap((x) => x.src), ...src]) });
    } else if (o.op === 'drop') {
      const r = sec.find((x) => x.key === o.key);
      if (!r) { rejected.push({ o, why: '外す行がない' }); continue; }
      c.sec[o.sec] = sec.filter((x) => x !== r);
    } else rejected.push({ o, why: '知らない op' });
  }
  return rejected;
};

// 行の文（topic を含む）が、キーワードをすべて含むか。配列のキーワードは、どれか 1 つを含めばよい（「2 回」と「2回」の揺れのため）
export const rowText = (r) => `${r.topic ? `${r.topic}: ` : ''}${r.text}`;
export const matches = (r, words) => words.every((w) => [w].flat().some((x) => rowText(r).includes(x)));

// 自己テスト: 上限を超えない（open は縮めないので記録だけ）、どの行も根拠を持つ
export const violations = (c) => {
  const v = [];
  for (const s of SECS) {
    if (!s.keep && c.sec[s.k].length > s.cap) v.push(`${s.k} が上限 ${s.cap} を超えた（${c.sec[s.k].length}）`);
    for (const r of c.sec[s.k]) if (!r.src?.length) v.push(`${s.k} の ${r.key} に根拠がない`);
  }
  if (c.sec.open.length > cap('open')) v.push(`open が上限 ${cap('open')} を超えた（${c.sec.open.length}。縮めない節）`);
  return v;
};

// claude -p を呼ぶ。Claude Code の既定の system prompt、ツール、設定、MCP を外し、返事とまとめで条件をそろえる
export const callClaude = ({ system, input, schema, model = 'sonnet', effort = null }) => {
  const args = ['-p', '--model', model, '--output-format', 'json', '--tools', '', '--setting-sources', '', '--strict-mcp-config',
    '--no-session-persistence', '--system-prompt', system];
  if (schema) args.push('--json-schema', JSON.stringify(schema));
  if (effort) args.push('--effort', effort);
  const t0 = Date.now();
  const r = spawnSync('claude', args, { input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 300000 });
  const wall = Date.now() - t0;
  if (r.status !== 0) throw new Error(`claude が失敗した（${r.status}）: ${r.stderr || r.stdout}`);
  const j = JSON.parse(r.stdout);
  if (j.is_error) throw new Error(`claude がエラーを返した: ${j.result}`);
  const u = j.usage;
  const tokens = { input: u.input_tokens, cacheWrite: u.cache_creation_input_tokens, cacheRead: u.cache_read_input_tokens, output: u.output_tokens };
  tokens.total = tokens.input + tokens.cacheWrite + tokens.cacheRead + tokens.output;
  tokens.thinking = u.output_tokens_details?.thinking_tokens ?? null;
  return { text: j.result, out: j.structured_output, tokens, apiMs: j.duration_api_ms, wallMs: wall, costUsd: j.total_cost_usd, model: Object.keys(j.modelUsage ?? {})[0] };
};

// まとめの出力の形（--json-schema に渡す）
export const SCHEMA = {
  type: 'object', required: ['ops'],
  properties: { ops: { type: 'array', items: { type: 'object', required: ['op', 'sec', 'key'], properties: {
    op: { enum: ['set', 'replace', 'drop'] }, sec: { enum: MODEL_SECS }, key: { type: 'string' },
    keys: { type: 'array', items: { type: 'string' } }, text: { type: 'string' }, topic: { type: 'string' }, short: { type: 'string' },
    src: { type: 'array', items: { type: 'integer' } } } } } },
};

// まとめの呼び出しの入力: 今のまとめ、外した行、このターンのイベント、新しい発言だけ
export const summaryInput = ({ summary, removed, events, lines }) => [
  '## 今のまとめ', JSON.stringify(summary, null, 1),
  '## 外した行（人が「違う」と言った。同じ主張を足し直さない）', removed.length ? removed.map((x) => `- ${x}`).join('\n') : '（なし）',
  '## このターンのシステムのイベント', events.length ? events.map((x) => `- ${x}`).join('\n') : '（なし）',
  '## 新しい発言', ...(lines.length ? lines : ['（なし）']),
].join('\n\n');

// 返事の呼び出しの入力: それまでの全文と新しい発言
export const replyInput = (history, user) => `これまでの会話:\n${history || '（なし）'}\n\n${user} への返事を書いてください。`;

// 詰めた入力（案 1 以降）: 字下げなしで、行は「key | 文 | 根拠」だけにする。qa は「key | 問い | 答え | 短い言い方 | 根拠」
const leanRow = (k, r) => [r.key, ...(k === 'qa' ? [r.topic ?? '', r.text, r.short ?? ''] : [r.text]), r.src.join(',')].join(' | ');
export const summaryInputLean = ({ summary, removed, events, lines }) => [
  'まとめ:', ...Object.entries(summary).map(([k, rows]) => `[${k}${['open', 'decided'].includes(k) ? '・読むだけ' : ''}]\n${rows.map((r) => leanRow(k, r)).join('\n') || '-'}`),
  `外した行: ${removed.length ? removed.join(' / ') : '-'}`,
  `イベント: ${events.length ? events.join(' / ') : '-'}`,
  '新しい発言:', ...(lines.length ? lines : ['-']),
].join('\n');
