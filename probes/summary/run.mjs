// 1 本の会話をターンごとに進め、まとめを実際のモデルに更新させる。同じターンで、返事を書かせた呼び出しの量と時間も測る。
// 使い方: node run.mjs talks/<名前>.json [指定]
//   --tag <案>           結果を out/<案>/ に書く（既定は v0）
//   --model <モデル>     まとめのモデル（既定は sonnet）
//   --lean               詰めた入力と短い指示文を使う
//   --effort <段階>     まとめの呼び出しの考える量（low など。既定は付けない）
//   --every <N>          N ターンごとにまとめを更新する。「違う」と言ったターンと最後のターンでは必ず更新する
//   --reuse-reply <dir>  返事を呼ばず、<dir>/<名前>.jsonl の返事の値を写す
//   --dry                モデルを呼ばず、ops を空にする（規則と台本の形の確かめ用）
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blank, pack, applyEvent, applyModelOps, matches, rowText, violations, callClaude, MODEL_SECS, SCHEMA, SYS_SUM, SYS_SUM_LEAN, SYS_REPLY, summaryInput, summaryInputLean, replyInput } from './lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i < 0 ? d : argv[i + 1]; };
const file = argv[0]; const dry = argv.includes('--dry'); const lean = argv.includes('--lean');
const tag = opt('--tag', 'v0'); const model = opt('--model', 'sonnet'); const every = Number(opt('--every', '1'));
const reuse = opt('--reuse-reply', null); const effort = opt('--effort', null);
if (!file || file.startsWith('--')) { console.error('使い方: node run.mjs talks/<名前>.json [--tag 案] [--model m] [--lean] [--every N] [--reuse-reply dir] [--dry]'); process.exit(2); }
const talk = JSON.parse(readFileSync(file, 'utf8'));
const name = basename(file, '.json');
const reused = reuse ? readFileSync(resolve(reuse, `${name}.jsonl`), 'utf8').trim().split('\n').slice(1).map((l) => JSON.parse(l)) : null;

const c = blank();
const msgs = []; // { id, who, text }
const removed = []; // 人が「違う」と言って外した行
const view = () => Object.fromEntries(Object.entries(c.sec).map(([k, rows]) => [k, rows.map((r) => ({ key: r.key, ...(r.topic ? { topic: r.topic } : {}), text: r.text, ...(r.short ? { short: r.short } : {}), src: r.src }))]));
const line = (m) => `[${m.id}] ${m.who}: ${m.text}`;
const evNote = (e) => (e.op === 'drop' ? `${e.sec} から ${e.key} を外した` : `${e.sec} に書いた: ${e.text}`);

mkdirSync(join(here, 'out', tag), { recursive: true });
const outPath = join(here, 'out', tag, `${name}.jsonl`);
const recs = [];
// 前の更新から後に溜まった、発言の番号とイベント（間引くときに次の更新でまとめて渡す）
let pend = { ids: [], events: [] };

talk.turns.forEach((t, n) => {
  const ids = { say: 2 * n + 1, reply: 2 * n + 2 };
  const rec = { turn: n + 1, ids };

  // 1. 人が、まとめの行に「違う」と言う（画面のボタン）。行を外し、未決に確かめ直しを足し、外した行の一覧に入れる。
  //    wrong は台本の AI の言い誤りを写した行、pick は中身によらず人が選んで外す行（キーワードで行を選ぶ）
  for (const kind of ['wrong', 'pick']) {
    const w = t[kind]; if (!w) continue;
    let hit = null;
    for (const k of MODEL_SECS) { const r = c.sec[k].find((x) => matches(x, w.match)); if (r) { hit = { k, r }; break; } }
    if (hit) {
      c.sec[hit.k] = c.sec[hit.k].filter((x) => x !== hit.r);
      removed.push({ turn: n + 1, kind, text: rowText(hit.r), again: w.again ?? w.match });
      c.sec.open.push({ key: `recheck:${n + 1}`, text: `確かめ直す: ${rowText(hit.r)}`, src: hit.r.src });
      rec[kind] = { found: true, sec: hit.k, row: rowText(hit.r) };
      pend.events.push(`人が「違う」と言い、${hit.k} から外した: ${rowText(hit.r)}`);
    } else rec[kind] = { found: false, match: w.match };
  }

  // 2. 人の発言、システムのイベント、AI の返事
  msgs.push({ id: ids.say, who: talk.user, text: t.say });
  // 返事の呼び出し: それまでの全文と新しい発言を渡し、返事を書かせる（量と時間を比べる相手。書かせた返事は会話に使わない）
  const history = [...msgs.map(line), ...(t.events ?? []).map((e) => `（システム: ${evNote(e)}）`)].join('\n');
  if (reused) rec.replyCall = reused[n].replyCall;
  else if (!dry) {
    const r = callClaude({ system: SYS_REPLY, input: replyInput(history, talk.user) });
    rec.replyCall = { tokens: r.tokens, apiMs: r.apiMs, wallMs: r.wallMs, costUsd: r.costUsd, model: r.model, text: r.text };
  }
  for (const e of t.events ?? []) applyEvent(c, e, ids);
  if (t.card) c.sec.open.push({ key: `card:${ids.reply}`, text: `${t.card.q}${t.card.rec ? `（AI の推奨: ${t.card.rec}）` : ''}`, src: [ids.reply] });
  msgs.push({ id: ids.reply, who: 'AI', text: t.reply });
  pend.ids.push(ids.say, ids.reply); pend.events.push(...(t.events ?? []).map(evNote));

  // 3. まとめの呼び出し: 今のまとめ、外した行、前の更新から後のイベントと発言だけを渡す
  const last = n === talk.turns.length - 1;
  const update = (n + 1) % every === 0 || last || rec.wrong?.found || rec.pick?.found;
  let ops = [];
  if (update) {
    const args = { summary: view(), removed: removed.map((x) => x.text), events: pend.events, lines: pend.ids.map((i) => line(msgs.find((m) => m.id === i))) };
    const input = lean ? summaryInputLean(args) : summaryInput(args);
    if (!dry) {
      const r = callClaude({ system: lean ? SYS_SUM_LEAN : SYS_SUM, input, schema: SCHEMA, model, effort });
      ops = r.out?.ops ?? [];
      rec.summaryCall = { tokens: r.tokens, apiMs: r.apiMs, wallMs: r.wallMs, costUsd: r.costUsd, model: r.model, inputChars: input.length, resultChars: (r.text ?? '').length, turnsCovered: pend.ids.length / 2 };
    }
    rec.ops = ops;
    rec.rejectedOps = applyModelOps(c, ops, pend.ids);
    pend = { ids: [], events: [] };
  } else { rec.ops = []; rec.rejectedOps = []; rec.skipped = true; }

  // 4. カードに答えたら、そのカードの未決を外す
  if (t.answers) c.sec.open = c.sec.open.filter((r) => !r.key.startsWith('card:') || Number(r.key.slice(5)) > ids.reply - 2);
  rec.packed = pack(c);

  // 5. 確かめる: 上限と根拠、外した行の再登場の候補（キーワードで拾い、持ち主が確かめる）
  rec.violations = violations(c);
  rec.reappear = removed.filter((x) => x.turn < n + 1).flatMap((x) => MODEL_SECS.flatMap((k) => c.sec[k].filter((r) => matches(r, x.again)).map((r) => ({ removed: x.text, row: rowText(r), sec: k }))));
  rec.summary = view();
  recs.push(rec);
  const s = rec.summaryCall, p = rec.replyCall;
  console.log(`ターン ${n + 1}: ${rec.skipped ? '（更新しない）' : `ops ${ops.length}（捨てた ${rec.rejectedOps.length}）`}、縮めた ${rec.packed.length}、違反 ${rec.violations.length}、再登場の候補 ${rec.reappear.length}` +
    (s ? `、まとめ ${s.tokens.total} トークン ${s.apiMs} ms` : '') + (p ? ` / 返事 ${p.tokens.total} トークン ${p.apiMs} ms` : ''));
});

writeFileSync(outPath, `${JSON.stringify({ talk: name, user: talk.user, msgs, removed, dry, tag, model, effort, lean, every, reuse, at: new Date().toISOString() })}\n${recs.map((r) => JSON.stringify(r)).join('\n')}\n`);
console.log(`書いた: ${outPath}`);
