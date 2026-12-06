// 判定と測った値を集計し、計画 4 節の基準ごとに合否を出す。判定の空欄が残っていれば止まる。
// 使い方: node score.mjs [--tag 案] [--cost-only] alice bob long-1 long-2 long-3
//   --cost-only は判定を読まず、費用と時間だけを出す（案を比べるとき）
// 量: まとめの呼び出しの合計 ÷ 返事の呼び出しの合計（会話全体）。間引く案では、まとめの呼び出しが減る。
// 時間: まとめの 1 回の呼び出しの中央値 ÷ 返事の 1 回の中央値。どちらも固定の部分を引いた「変わる部分」で比べる
import { readFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i < 0 ? d : argv[i + 1]; };
const tag = opt('--tag', 'v0'); const costOnly = argv.includes('--cost-only');
const names = argv.filter((x, i) => !x.startsWith('--') && argv[i - 1] !== '--tag');
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const base = JSON.parse(read(`out/${tag}/baseline.json`)).fixed;
const med = (xs) => { const a = [...xs].sort((x, y) => x - y); const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
const fld = (block, k) => block.match(new RegExp(`^- ${k}: *(.*)$`, 'm'))?.[1].trim() ?? '';

const all = { cite: [0, 0], tok: { s: 0, r: 0, sRaw: 0, rRaw: 0 }, ms: { s: [], r: [] }, usd: { s: 0, r: 0 }, reap: 0, blank: [] };
const rows = [];
for (const name of names) {
  let yes = 0, no = 0, err = 0, errLast = 0, reap = 0;
  if (!costOnly) {
    const blocks = read(`review/${tag}/${name}.md`).split(/^### /m).slice(1);
    for (const b of blocks) {
      const id = b.split('\n')[0];
      if (id.startsWith('P')) { const v = fld(b, '再登場'); if (!v) all.blank.push(`${name} ${id}`); if (v === 'はい') reap++; continue; }
      const c = fld(b, '引用'), e = fld(b, '誤り');
      if (!['はい', 'いいえ'].includes(c) || !['なし', 'あり', '台本'].includes(e)) { all.blank.push(`${name} ${id}`); continue; }
      if (c === 'はい') yes++; else no++;
      if (e === 'あり') { err++; if (id.includes('最後まで残った')) errLast++; }
    }
  }
  const [head, ...recs] = read(`out/${tag}/${name}.jsonl`).trim().split('\n').map((l) => JSON.parse(l));
  // 変わる部分: 入力の量から固定の部分を引く（出力はそのまま）。時間も固定の部分を引く
  const vt = (call, f) => call.tokens.total - f.inputTokens;
  const t = { s: 0, r: 0, sRaw: 0, rRaw: 0 }; const ms = { s: [], r: [] }; const usd = { s: 0, r: 0 }; let worst = 0, calls = 0;
  for (const r of recs) {
    const p = vt(r.replyCall, base.reply);
    t.r += p; t.rRaw += r.replyCall.tokens.total; ms.r.push(r.replyCall.apiMs - base.reply.apiMs); usd.r += r.replyCall.costUsd ?? 0;
    if (!r.summaryCall) continue;
    const s = vt(r.summaryCall, base.summary); calls++;
    t.s += s; t.sRaw += r.summaryCall.tokens.total; ms.s.push(r.summaryCall.apiMs - base.summary.apiMs); usd.s += r.summaryCall.costUsd ?? 0;
    worst = Math.max(worst, s / Math.max(p, 1));
  }
  all.cite[0] += yes; all.cite[1] += yes + no; all.reap += reap;
  for (const k of ['s', 'r', 'sRaw', 'rRaw']) all.tok[k] += t[k];
  all.ms.s.push(...ms.s); all.ms.r.push(...ms.r); all.usd.s += usd.s; all.usd.r += usd.r;
  rows.push({ name, turns: recs.length, calls, lines: yes + no, cite: yes / Math.max(yes + no, 1), err, errLast, reap,
    removed: head.removed.length, dropped: recs.reduce((n, r) => n + r.rejectedOps.length, 0),
    tok: t.s / t.r, tokRaw: t.sRaw / t.rRaw, worst, ms: med(ms.s) / med(ms.r), usd: usd.s / usd.r });
}
if (all.blank.length) { console.error(`判定の空欄（または読めない値）が ${all.blank.length} か所ある: ${all.blank.slice(0, 10).join('、')}`); process.exit(1); }

const pct = (x) => `${(x * 100).toFixed(1)} %`; const r2 = (x) => x.toFixed(2);
const tok = all.tok.s / all.tok.r; const ms = med(all.ms.s) / med(all.ms.r);
console.log(`案: ${tag}`);
if (costOnly) {
  console.log('| 会話 | ターン | まとめの呼び出し | 量の比（全量） | 1 回の量の比の最大 | 時間の比 | 料金の比 | 捨てた op |');
  console.log('|---|---|---|---|---|---|---|---|');
  for (const x of rows) console.log(`| ${x.name} | ${x.turns} | ${x.calls} | ${r2(x.tok)}（${r2(x.tokRaw)}） | ${r2(x.worst)} | ${r2(x.ms)} | ${r2(x.usd)} | ${x.dropped} |`);
  console.log(`| 全体 | | | ${r2(tok)}（${r2(all.tok.sRaw / all.tok.rRaw)}） | | ${r2(ms)} | ${r2(all.usd.s / all.usd.r)} | |`);
  process.exit(0);
}
console.log('| 会話 | ターン | 行 | 引用の正しさ | 要約の誤り（最後に残った） | 外した行 | 再登場 | 捨てた op | 量の比（全量） | 時間の比 |');
console.log('|---|---|---|---|---|---|---|---|---|---|');
for (const x of rows) console.log(`| ${x.name} | ${x.turns} | ${x.lines} | ${pct(x.cite)} | ${x.err}（${x.errLast}） | ${x.removed} | ${x.reap} | ${x.dropped} | ${r2(x.tok)}（${r2(x.tokRaw)}） | ${r2(x.ms)} |`);
const cite = all.cite[0] / all.cite[1];
const judge = [
  ['引用の正しさ', `${pct(cite)}（基準 90 % 以上）`, cite >= 0.9],
  ['要約の誤り', `最大 ${Math.max(...rows.map((x) => x.err))} 行（基準 1 本 1 行以下）`, rows.every((x) => x.err <= 1)],
  ['外した行の再登場', rows.some((x) => x.removed) ? `${all.reap} 回（基準 0 回）` : '外した行がなく、試せていない', rows.some((x) => x.removed) ? all.reap === 0 : null],
  ['費用（変わる部分の量）', `${r2(tok)}（全量 ${r2(all.tok.sRaw / all.tok.rRaw)}。基準 0.5 以下）`, tok <= 0.5],
  ['待ち時間', `返事を出した後に更新する作りで満たす（基準は 2026-12-06 に変えた）。参考: 1 回の更新の時間の比 ${r2(ms)}`, null],
];
console.log('\n| 測るもの | 値 | 合否 |\n|---|---|---|');
for (const [k, v, ok] of judge) console.log(`| ${k} | ${v} | ${ok === null ? '—' : ok ? '合格' : '不合格'} |`);
const noScene = rows.filter((x) => x.name.startsWith('long') && !x.removed).map((x) => x.name);
if (noScene.length) console.log(`\n注意: 「違う」の場面が起きなかった会話がある（${noScene.join('、')}）。再登場は、その会話では試せていない。`);
