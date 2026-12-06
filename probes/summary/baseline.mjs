// 固定の部分を測る。会話を空にした、まとめの呼び出しと返事の呼び出しを、3 回ずつ流す。
// 各ターンの量と時間から、この中央値を引いて「変わる部分」で比べる（score.mjs）。
// 引くのは入力の量（キャッシュの読みと作成を含む）と時間。出力の量はターンごとに変わるので引かない。
// 使い方: node baseline.mjs [--tag 案] [--model m] [--effort 段階] [--lean] [--reply-from out/v0/baseline.json]
//   --reply-from を付けると、返事は呼ばず、その結果の返事の固定の部分を写す（返事を測り直さない案のため）
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { callClaude, SCHEMA, SYS_SUM, SYS_SUM_LEAN, SYS_REPLY, summaryInput, summaryInputLean, replyInput, blank } from './lib.mjs';

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i < 0 ? d : argv[i + 1]; };
const tag = opt('--tag', 'v0'); const model = opt('--model', 'sonnet'); const lean = argv.includes('--lean'); const replyFrom = opt('--reply-from', null); const effort = opt('--effort', null);

const N = 3;
const empty = Object.fromEntries(Object.entries(blank().sec).map(([k]) => [k, []]));
const args = { summary: empty, removed: [], events: [], lines: [] };
const runs = { summary: [], reply: [] };
for (let i = 0; i < N; i++) {
  const s = callClaude({ system: lean ? SYS_SUM_LEAN : SYS_SUM, input: lean ? summaryInputLean(args) : summaryInput(args), schema: SCHEMA, model, effort });
  runs.summary.push({ tokens: s.tokens, apiMs: s.apiMs, costUsd: s.costUsd, out: s.out });
  let line = `${i + 1}: まとめ ${s.tokens.total} トークン ${s.apiMs} ms`;
  if (!replyFrom) {
    const r = callClaude({ system: SYS_REPLY, input: replyInput('', 'alice') });
    runs.reply.push({ tokens: r.tokens, apiMs: r.apiMs, costUsd: r.costUsd, text: r.text });
    line += ` / 返事 ${r.tokens.total} トークン ${r.apiMs} ms`;
  }
  console.log(line);
}
const med = (xs) => { const a = [...xs].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
const fixed = (rs) => ({
  inputTokens: med(rs.map((x) => x.tokens.input + x.tokens.cacheWrite + x.tokens.cacheRead)),
  apiMs: med(rs.map((x) => x.apiMs)),
});
const reply = replyFrom ? JSON.parse(readFileSync(replyFrom, 'utf8')).fixed.reply : fixed(runs.reply);
mkdirSync(new URL(`out/${tag}/`, import.meta.url), { recursive: true });
const out = { at: new Date().toISOString(), n: N, model, effort, lean, replyFrom, fixed: { summary: fixed(runs.summary), reply }, runs };
writeFileSync(new URL(`out/${tag}/baseline.json`, import.meta.url), `${JSON.stringify(out, null, 1)}\n`);
console.log('固定の部分:', JSON.stringify(out.fixed));
