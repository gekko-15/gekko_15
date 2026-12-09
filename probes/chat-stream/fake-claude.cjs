#!/usr/local/bin/node
// 推論を呼ばない偽の claude（L4）。本物の agent.js が渡す引数を受け、stream-json の行を決まった間隔で出す。
// チャット: 本文の断片 2 つ、ツールの始まりと結果、本文の断片 2 つ、結果。最初の断片に、渡された場面の指示の見出しを入れる。
// まとめ（--json-schema あり）: 標準入力を読み、決まった ops を structured_output で返す。
// 仕事（--output-format json、スキーマなし）: 渡された仕事の指示の見出し、MCP の設定の有無、ターンの上限を result に入れて返す。
// claude.exe の名前で置くので、node は CommonJS として読む。import と最上位の await を使わない。
const { readFileSync } = require('node:fs');

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);

if (args.includes('--json-schema')) {
  const input = readFileSync(0, 'utf8');
  const seq = Number(/^(\d+) 人:/m.exec(input)?.[1] ?? 1);
  out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: '', structured_output: { ops: [{ op: 'set', sec: 'facts', key: 'f1', text: `入力は ${input.length} 字`, src: [seq] }] } });
  process.exit(0);
}

if (opt('--output-format') === 'json') {
  const kind = /## 仕事: (\w+)/.exec(opt('--append-system-prompt') ?? '')?.[1] ?? '?';
  out({ type: 'result', subtype: 'success', is_error: false, num_turns: 3, result: `仕事 ${kind}、MCP ${opt('--mcp-config') ? 'あり' : 'なし'}、上限 ${opt('--max-turns')}` });
  process.exit(0);
}

(async () => {
  const scene = /## 場面: (\w+)/.exec(opt('--append-system-prompt') ?? '')?.[1] ?? '?';
  const hasMcp = !!opt('--mcp-config');
  const delta = (text) => out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
  out({ type: 'system', subtype: 'init' });
  delta(`[場面 ${scene}、MCP ${hasMcp ? 'あり' : 'なし'}] `);
  await sleep(500);
  delta('調べます。');
  await sleep(500);
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu-1', name: 'mcp__gekko__update_draft', input: {} } } });
  await sleep(800);
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'ok' }] } });
  await sleep(500);
  delta('書き直しました。');
  await sleep(500);
  delta('受け入れの目安を確かめてください。');
  out({ type: 'result', subtype: 'success', is_error: false, num_turns: 2, result: '書き直しました。受け入れの目安を確かめてください。' });
})();
