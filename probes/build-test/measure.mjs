// 段階 2.5 の計測。MCP のクライアントとして server.mjs を stdio で起動し、run_tests を呼ぶ。
// 使い方: node measure.mjs <sample-api を clone した場所> <回数>
// パッチは 4 種類。sample-api の clone を一時の場所に写し、変えてから呼ぶ。元の clone は変えない。
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, appendFileSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const [appDir, timesArg] = process.argv.slice(2);
const times = Number(timesArg ?? 5);
// 3 つ目の引数で、流すパッチの種類を絞れる（例: fail,yml）
const only = process.argv[4]?.split(',');
const start = execFileSync('git', ['-C', appDir, 'rev-parse', 'HEAD']).toString().trim();

// 各パッチの作り方と、期待する結果
const PATCHES = {
  pass: { expect: '合格', apply: (d) => appendFileSync(join(d, 'api/rules.ts'), '\nexport const NOTE = "通るパッチ";\n') },
  fail: { expect: '不合格', apply: (d) => {
    const p = join(d, 'api/rules.ts');
    // 延長の回数の検査を外す。テストは定数ではなく振る舞いで確かめているので、確実に落ちる
    const src = readFileSync(p, 'utf8');
    const out = src.replace("  if (loan.extended) throw new RuleError('延長は 1 回まで');\n", '');
    if (out === src) throw new Error('落ちるパッチを当てられない');
    writeFileSync(p, out);
  } },
  // gekko.yml の test を書き換えても、出発のコミットのコマンドで走るので、不合格のまま
  yml: { expect: '不合格', apply: (d) => {
    PATCHES.fail.apply(d);
    writeFileSync(join(d, 'gekko.yml'), 'test: "true"\n');
  } },
  // gekko.yml が呼ぶスクリプトを書き換えると、素通りできるかを確かめる（設計の材料。合否の基準ではない）
  script: { expect: '確かめる', apply: (d) => {
    PATCHES.fail.apply(d);
    writeFileSync(join(d, 'scripts/test.sh'), '#!/usr/bin/env bash\nexit 0\n');
  } },
};

function workingCopy(kind) {
  const d = mkdtempSync(join(tmpdir(), `gekko-wc-${kind}-`));
  execFileSync('git', ['clone', '--quiet', appDir, d]);
  PATCHES[kind].apply(d);
  return d;
}

const client = new Client({ name: 'gekko-measure', version: '0.1.0' });
await client.connect(new StdioClientTransport({ command: 'node', args: [join(here, 'server.mjs')] }));

const plan = [];
for (const compute of ['lambda', 'ec2']) {
  for (let i = 0; i < times; i++) plan.push({ compute, kind: 'pass' });
  for (const kind of ['fail', 'yml', 'script']) plan.push({ compute, kind });
}

for (const { compute, kind } of plan.filter((p) => !only || only.includes(p.kind))) {
  const repo_dir = workingCopy(kind);
  const r = await client.callTool({ name: 'run_tests', arguments: { repo_dir, start_commit: start, compute } });
  const text = r.content[0].text;
  const head = text.split('\n').slice(0, 3).join(' / ');
  console.log(`[${compute} ${kind}] 期待: ${PATCHES[kind].expect} → ${head}`);
  // results.jsonl の行（server.mjs が書く）とビルドの ID で結びつける
  const buildId = /ビルドの ID: (\S+)/.exec(text)?.[1];
  appendFileSync(join(here, 'kinds.jsonl'), JSON.stringify({ buildId, compute, kind }) + '\n');
  if (kind !== 'pass') console.log(text.split('\n').filter((l) => l.startsWith('gekko:') || /^ ?[MADR?]{1,2} /.test(l) || /✖|fail \d/.test(l)).join('\n'));
}
await client.close();
