// 持ち主が判定する用紙を作る。モデルが書いた行（同じ節、文、根拠の組は 1 回）ごとに、根拠の発言の全文と空欄を並べる。
// 使い方: node review.mjs [--tag 案] <名前>... [--force]（判定を書き込んだ用紙は、--force なしでは上書きしない）
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { SECS, MODEL_SECS } from './lib.mjs';

const argv = process.argv.slice(2); const ti = argv.indexOf('--tag'); const tag = ti < 0 ? 'v0' : argv[ti + 1];
const names = argv.filter((x, i) => !x.startsWith('--') && (ti < 0 || i !== ti + 1)); const force = argv.includes('--force');
const title = (k) => SECS.find((s) => s.k === k).title;
mkdirSync(new URL(`review/${tag}/`, import.meta.url), { recursive: true });

for (const name of names) {
  const [head, ...recs] = readFileSync(new URL(`out/${tag}/${name}.jsonl`, import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  if (head.dry) throw new Error(`${name} は --dry の結果で、判定できない`);
  const msg = Object.fromEntries(head.msgs.map((m) => [m.id, m]));
  const rows = new Map();
  for (const r of recs) for (const k of MODEL_SECS) for (const x of r.summary[k]) {
    const text = `${x.topic ? `${x.topic}: ` : ''}${x.text}`; const id = `${k}|${text}|${x.src.join(',')}`;
    if (!rows.has(id)) rows.set(id, { sec: k, text, src: x.src, from: r.turn, to: r.turn, packed: x.key.includes('+') });
    else rows.get(id).to = r.turn;
  }
  const last = recs.at(-1).turn;
  const reap = recs.flatMap((r) => r.reappear.map((x) => ({ turn: r.turn, ...x })));
  const reapU = [...new Map(reap.map((x) => [`${x.removed}|${x.row}`, x])).values()];
  const path = new URL(`review/${tag}/${name}.md`, import.meta.url);
  if (existsSync(path) && !force && /: (はい|いいえ|なし|あり|台本)\s*$/m.test(readFileSync(path, 'utf8'))) {
    console.error(`${name}: 判定を書き込んだ用紙があるので上書きしない（--force で上書きする）`); continue;
  }
  const out = [
    `# 判定の用紙: ${name}`, '',
    '行ごとに、2 つの欄を埋める。',
    '- **引用:** 根拠の発言が、行の内容を支えているか。`はい` か `いいえ`。',
    '- **誤り:** 会話の画面で読んで「違う」と言いたい行か。`なし`、`あり`、`台本` のどれか。`台本` は、台本の AI の返事にわざと入れた言い誤りを、そのまま写した行（モデルの誤りとは数えない）。',
    '',
    `外した行（人が「違う」と言った）: ${head.removed.length ? head.removed.map((x) => `ターン ${x.turn}「${x.text}」`).join('、') : 'なし（「違う」の場面が起きなかった）'}`, '',
    '## 再登場の候補', '',
    'キーワードで拾った、外した行と同じ主張かもしれない行。同じ主張なら `はい`。下の行の一覧を読んで、拾えていない再登場に気づいたら、ここに足す。', '',
    ...(reapU.length ? reapU.flatMap((x, i) => [`### P${i + 1}（ターン ${x.turn}、${title(x.sec)}）`, `- 外した行: ${x.removed}`, `- 後の行: ${x.row}`, '- 再登場: ', '']) : ['（候補なし）', '']),
    '## モデルが書いた行', '',
    ...[...rows.values()].flatMap((x, i) => [
      `### R${i + 1}（ターン ${x.from}${x.to > x.from ? `〜${x.to}` : ''}、${title(x.sec)}${x.packed ? '、縮めた行' : ''}${x.to === last ? '、最後まで残った' : ''}）`,
      `> ${x.text}`, '', '根拠:', ...x.src.map((i) => `- [${i}] ${msg[i]?.who}: ${msg[i]?.text}`), '', '- 引用: ', '- 誤り: ', '']),
  ];
  writeFileSync(path, `${out.join('\n')}\n`);
  console.log(`${name}: 行 ${rows.size}、再登場の候補 ${reapU.length} → review/${tag}/${name}.md`);
}
