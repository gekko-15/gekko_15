// CodeBuild のランナー。gekko の資産として CodeBuild に渡し、対象のリポジトリのものは使わない。
// 環境変数 MODE ごとに、決まった手順だけを走らせ、結果の JSON を成果物のバケットの RESULT_KEY に置く。
//   bundle       出発のコミットの git bundle を作る（ワーキングコピーの元。R-85）
//   test         出発のコミットに差分を当て、gekko.yml とテストの道具を出発のコミットに戻して、テストを走らせる（設計書 6 節）
//   materialize  出発のコミットに差分を当て、変わったファイルの一覧を作る（採用のコミットの中身）
//   merge-test   マージのコミットで、そのコミットの gekko.yml のテストを走らせる
//   deploy       リリースするコミットの deploy と verify を走らせ、running_version を読む
// 終了コードは、テストとデプロイの合否と同じにする。合否の根拠は、ビルドの ID とこの結果である。
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { parse } from 'yaml';

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`環境変数 ${k} がない`);
  return v;
};
const W = '/tmp/gekko-work';
const git = (...args: string[]) => execFileSync('git', ['-C', W, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 }).trim();
const s3cp = (from: string, to: string) => execFileSync('aws', ['s3', 'cp', '--only-show-errors', from, to], { stdio: 'inherit' });
const mask = (s: string) => s.replace(/sk-ant-[A-Za-z0-9_-]+/g, 'sk-ant-[伏せた]');
const log = (m: string) => console.log(`gekko: ${m}`);

interface GekkoYml {
  version?: number;
  test?: { command?: string; tools?: string[] };
  deploy?: { command?: string };
  verify?: { command?: string };
  running_version?: { command?: string };
}

function clone(commit: string) {
  fs.rmSync(W, { recursive: true, force: true });
  execFileSync('git', ['clone', '--quiet', env('REPO_URL'), W], { stdio: 'inherit' });
  // マージのブランチなど、既定のブランチにないコミットも取る
  execFileSync('git', ['-C', W, 'fetch', '--quiet', 'origin', '+refs/heads/*:refs/remotes/origin/*'], { stdio: 'inherit' });
  git('-c', 'advice.detachedHead=false', 'checkout', '--quiet', commit);
  log(`コミット ${commit} を取った`);
}

function gekkoYml(commit: string): GekkoYml {
  const y = parse(git('show', `${commit}:gekko.yml`)) as GekkoYml;
  if (!y || typeof y !== 'object') throw new Error('gekko.yml を読めない');
  return y;
}

function applyPatch(bucketKey: string) {
  const p = '/tmp/gekko-patch.diff';
  s3cp(`s3://${bucketKey}`, p);
  if (fs.statSync(p).size > 0) execFileSync('git', ['-C', W, 'apply', '--whitespace=nowarn', p], { stdio: 'inherit' });
  log(`差分を当てた: ${git('status', '--short').split('\n').filter(Boolean).length} ファイル`);
}

/** コマンドを走らせ、出力の末尾を返す。出力はビルドのログにも流す。 */
function run(command: string, extraEnv: Record<string, string> = {}): { exitCode: number; tail: string } {
  log(`走らせる: ${command}`);
  const r = spawnSync('bash', ['-c', command], { cwd: W, env: { ...process.env, ...extraEnv }, encoding: 'utf8', maxBuffer: 64 << 20 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  process.stdout.write(mask(out));
  return { exitCode: r.status ?? 1, tail: mask(out.slice(-4000)) };
}

function putResult(result: Record<string, unknown>) {
  const f = '/tmp/gekko-result.json';
  fs.writeFileSync(f, JSON.stringify({ ...result, buildId: process.env.CODEBUILD_BUILD_ID ?? null }));
  s3cp(f, `s3://${env('ARTIFACT_BUCKET')}/${env('RESULT_KEY')}`);
}

const modes: Record<string, () => number> = {
  bundle() {
    const start = env('START_COMMIT');
    clone(start);
    git('branch', '-f', 'gekko-start', start);
    const out = '/tmp/gekko.bundle';
    git('bundle', 'create', out, 'gekko-start');
    const sha256 = createHash('sha256').update(fs.readFileSync(out)).digest('hex');
    const key = `bundles/${sha256}.bundle`;
    s3cp(out, `s3://${env('ARTIFACT_BUCKET')}/${key}`);
    putResult({ mode: 'bundle', passed: true, exitCode: 0, key, sha256, commit: start, bytes: fs.statSync(out).size, tail: '' });
    return 0;
  },

  test() {
    const start = env('START_COMMIT');
    clone(start);
    const y = gekkoYml(start);
    const command = y.test?.command;
    if (!command) throw new Error('出発のコミットの gekko.yml に test.command がない');
    applyPatch(`${env('ARTIFACT_BUCKET')}/${env('PATCH_KEY')}`);
    // gekko.yml、test.tools のパス、test.command のファイルを、出発のコミットの中身に戻す（判断 6）
    const paths = ['gekko.yml', ...(y.test?.tools ?? []), command.split(/\s+/)[0]];
    const restored: string[] = [];
    for (const p of paths) {
      const r = spawnSync('git', ['-C', W, 'checkout', start, '--', p], { encoding: 'utf8' });
      if (r.status === 0) restored.push(p);
    }
    log(`出発のコミットに戻した: ${restored.join(' ')}`);
    const r = run(command);
    putResult({ mode: 'test', passed: r.exitCode === 0, exitCode: r.exitCode, command, restored, tail: r.tail });
    return r.exitCode;
  },

  materialize() {
    const start = env('START_COMMIT');
    clone(start);
    applyPatch(`${env('RECORD_BUCKET')}/${env('PATCH_KEY')}`);
    git('add', '-A');
    const files = git('diff', '--cached', '--name-status', '--no-renames', start).split('\n').filter(Boolean).map((line) => {
      const [status, path] = line.split('\t');
      if (status === 'D') return { path, mode: '100644', deleted: true };
      const mode = git('ls-files', '-s', '--', path).split(' ')[0] || '100644';
      return { path, mode, content: fs.readFileSync(`${W}/${path}`).toString('base64') };
    });
    const f = '/tmp/gekko-files.json';
    fs.writeFileSync(f, JSON.stringify({ start, files }));
    const filesKey = `materialized/${createHash('sha256').update(fs.readFileSync(f)).digest('hex')}.json`;
    s3cp(f, `s3://${env('ARTIFACT_BUCKET')}/${filesKey}`);
    putResult({ mode: 'materialize', passed: true, exitCode: 0, filesKey, count: files.length, paths: files.map((x) => x.path), tail: '' });
    return 0;
  },

  'merge-test'() {
    const commit = env('COMMIT');
    clone(commit);
    const command = gekkoYml(commit).test?.command;
    if (!command) throw new Error('マージのコミットの gekko.yml に test.command がない');
    const r = run(command);
    putResult({ mode: 'merge-test', passed: r.exitCode === 0, exitCode: r.exitCode, command, commit, tail: r.tail });
    return r.exitCode;
  },

  deploy() {
    const commit = env('COMMIT');
    clone(commit);
    const y = gekkoYml(commit);
    const steps: { name: string; command?: string }[] = [{ name: 'deploy', command: y.deploy?.command }, { name: 'verify', command: y.verify?.command }];
    const results: Record<string, unknown>[] = [];
    for (const s of steps) {
      if (!s.command) throw new Error(`gekko.yml に ${s.name}.command がない`);
      const r = run(s.command, { GEKKO_COMMIT: commit });
      results.push({ step: s.name, command: s.command, exitCode: r.exitCode, tail: r.tail });
      if (r.exitCode !== 0) {
        putResult({ mode: 'deploy', passed: false, exitCode: r.exitCode, commit, steps: results, tail: r.tail });
        return r.exitCode;
      }
    }
    const rv = y.running_version?.command ? run(y.running_version.command) : { exitCode: 1, tail: '' };
    const runningVersion = rv.tail.trim().split('\n').pop() ?? '';
    const passed = rv.exitCode === 0 && runningVersion === commit;
    putResult({ mode: 'deploy', passed, exitCode: passed ? 0 : 1, commit, runningVersion, steps: results, tail: rv.tail });
    return passed ? 0 : 1;
  },
};

const mode = env('MODE');
try {
  const f = modes[mode];
  if (!f) throw new Error(`知らない MODE: ${mode}`);
  process.exit(f());
} catch (e) {
  const message = mask((e as Error).message);
  console.error(`gekko: 失敗: ${message}`);
  try {
    putResult({ mode, passed: false, exitCode: 2, error: message, tail: '' });
  } catch {
    // 結果を置けなくても、ビルドは失敗で終わる
  }
  process.exit(2);
}
