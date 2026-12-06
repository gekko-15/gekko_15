// 段階 2.5 の試しの MCP サーバー（stdio）。ツール run_tests を 1 つ持つ。
// ワーキングコピーと出発のコミットの差分をパッチにして S3 に置き、CodeBuild でテストを走らせ、結果を返す。
// AWS の資格情報は、この手元のプロセスだけが使う。AgentCore の上に置く MCP サーバーは段階 4 で作る。
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { CodeBuildClient, StartBuildCommand, BatchGetBuildsCommand } from '@aws-sdk/client-codebuild';
import { CloudWatchLogsClient, GetLogEventsCommand } from '@aws-sdk/client-cloudwatch-logs';
import { execFileSync } from 'node:child_process';
import { readFileSync, appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cfg = JSON.parse(readFileSync(join(here, '.probe.json'), 'utf8'));
const s3 = new S3Client({ region: cfg.region });
const cb = new CodeBuildClient({ region: cfg.region });
const logs = new CloudWatchLogsClient({ region: cfg.region });

// Lambda と EC2 は、同じプロジェクトを StartBuild の上書きで切り替える
const COMPUTE = {
  lambda: {
    environmentTypeOverride: 'ARM_LAMBDA_CONTAINER',
    computeTypeOverride: 'BUILD_LAMBDA_1GB',
    imageOverride: 'aws/codebuild/amazonlinux-aarch64-lambda-standard:nodejs24',
  },
  ec2: {
    environmentTypeOverride: 'ARM_CONTAINER',
    computeTypeOverride: 'BUILD_GENERAL1_SMALL',
    imageOverride: 'aws/codebuild/amazonlinux-aarch64-standard:3.0',
  },
};

// 出発のコミットから、ワーキングコピーの今の姿までの差分。新しいファイルも含める。
// 利用者のインデックスを変えないよう、一時のインデックスを使う。
function makePatch(repoDir, startCommit) {
  const dir = mkdtempSync(join(tmpdir(), 'gekko-patch-'));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
    const git = (...args) => execFileSync('git', ['-C', repoDir, ...args], { env, maxBuffer: 64 << 20 });
    git('read-tree', startCommit);
    git('add', '-A');
    return git('diff', '--cached', '--binary', startCommit);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secs = (a, b) => (a && b ? Math.round((new Date(b) - new Date(a)) / 100) / 10 : null);

async function logTail(build, lines) {
  const stream = build.logs?.streamName;
  if (!stream) return '(ログがない)';
  // ログの書き込みは、ビルドの終わりより少し遅れることがある。buildspec が最後に出す行を目印にする。
  // Lambda コンピューティングのログには「Phase complete: BUILD」が出ないので、目印にしない
  for (let i = 0; i < 5; i++) {
    const r = await logs.send(new GetLogEventsCommand({
      logGroupName: cfg.logGroup, logStreamName: stream, startFromHead: false, limit: lines,
    }));
    const text = r.events.map((e) => e.message.trimEnd()).join('\n');
    if (text.includes('gekko: テストの終了コード') || text.includes('gekko: gekko.yml に test がない') || i === 4) return text;
    await sleep(2000);
  }
}

async function runTests({ repo_dir, start_commit, compute }) {
  const t0 = Date.now();
  const startCommit = execFileSync('git', ['-C', repo_dir, 'rev-parse', '--verify', `${start_commit}^{commit}`]).toString().trim();
  const patch = makePatch(repo_dir, startCommit);
  const key = `patches/${randomUUID()}.diff`;
  await s3.send(new PutObjectCommand({ Bucket: cfg.bucket, Key: key, Body: patch }));
  const tUploaded = Date.now();

  const started = await cb.send(new StartBuildCommand({
    projectName: cfg.project,
    ...COMPUTE[compute],
    environmentVariablesOverride: [
      { name: 'START_COMMIT', value: startCommit, type: 'PLAINTEXT' },
      { name: 'PATCH_KEY', value: key, type: 'PLAINTEXT' },
    ],
  }));
  const id = started.build.id;
  let build;
  for (;;) {
    await sleep(3000);
    build = (await cb.send(new BatchGetBuildsCommand({ ids: [id] }))).builds[0];
    if (build.buildComplete) break;
  }
  const tail = await logTail(build, 60);
  const tDone = Date.now();

  const phases = Object.fromEntries((build.phases ?? []).map((p) => [p.phaseType, p.durationInSeconds ?? null]));
  const record = {
    at: new Date(t0).toISOString(), compute, startCommit, buildId: id,
    status: build.buildStatus,
    toolSeconds: Math.round((tDone - t0) / 100) / 10,
    uploadSeconds: Math.round((tUploaded - t0) / 100) / 10,
    buildSeconds: secs(build.startTime, build.endTime),
    phases, patchBytes: patch.length,
  };
  appendFileSync(join(here, 'results.jsonl'), JSON.stringify(record) + '\n');

  return [
    `結果: ${build.buildStatus === 'SUCCEEDED' ? '合格' : '不合格'}（${build.buildStatus}）`,
    `コンピューティング: ${compute}、出発のコミット: ${startCommit}`,
    `ツールの時間: ${record.toolSeconds} 秒、ビルドの時間: ${record.buildSeconds} 秒`,
    `段階ごとの秒数: ${JSON.stringify(phases)}`,
    `ビルドの ID: ${id}`,
    '--- ログの末尾 ---',
    tail,
  ].join('\n');
}

const server = new McpServer({ name: 'gekko-build-test-probe', version: '0.1.0' });
server.registerTool('run_tests', {
  description: 'ワーキングコピーのテストを、AI の外のビルド環境（CodeBuild）で走らせる。テストのコマンドは、出発のコミットの gekko.yml から読む。合否とログの末尾を返す。1 回に 1〜3 分かかる。',
  inputSchema: {
    repo_dir: z.string().describe('ワーキングコピーの絶対パス'),
    start_commit: z.string().describe('出発のコミット（署名した計画のコミット）'),
    compute: z.enum(['lambda', 'ec2']).default('lambda').describe('ビルド環境の種類'),
  },
}, async (args) => {
  try {
    return { content: [{ type: 'text', text: await runTests(args) }] };
  } catch (e) {
    return { isError: true, content: [{ type: 'text', text: `失敗: ${e.name}: ${e.message}` }] };
  }
});

await server.connect(new StdioServerTransport());
