// パイプラインの CodeBuild を起こし、終わるまで待つ。合否の根拠は、ビルドの ID と、ランナーが置いた結果の JSON である。
import { BatchGetBuildsCommand, CodeBuildClient, StartBuildCommand } from '@aws-sdk/client-codebuild';
import { randomUUID } from 'node:crypto';
import { getObjectText } from './store.ts';

const cb = new CodeBuildClient({});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface RunnerResult {
  mode: string;
  passed: boolean;
  exitCode: number;
  command?: string;
  tail: string;
  restored?: string[];
  [k: string]: unknown;
}

/** ランナーを起こす。env は MODE ごとの入力。結果の JSON は成果物のバケットの results/ に置かれる。 */
export async function startRunner(mode: 'test' | 'merge-test' | 'materialize' | 'bundle', env: Record<string, string>): Promise<{ buildId: string; resultKey: string }> {
  const resultKey = `results/${mode}/${randomUUID()}.json`;
  const r = await cb.send(new StartBuildCommand({
    projectName: process.env.PIPELINE_PROJECT!,
    environmentVariablesOverride: Object.entries({ ...env, MODE: mode, RESULT_KEY: resultKey }).map(([name, value]) => ({ name, value, type: 'PLAINTEXT' })),
  }));
  return { buildId: r.build!.id!, resultKey };
}

/** ビルドが終わるまで 5 秒ごとに見る。timeoutMs を過ぎたら、終わっていない状態を返す。 */
export async function waitBuild(buildId: string, timeoutMs: number): Promise<{ status: string; done: boolean }> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const b = (await cb.send(new BatchGetBuildsCommand({ ids: [buildId] }))).builds?.[0];
    const status = b?.buildStatus ?? 'UNKNOWN';
    if (status !== 'IN_PROGRESS') return { status, done: true };
    if (Date.now() > end) return { status, done: false };
    await sleep(5000);
  }
}

export async function readResult(resultKey: string): Promise<RunnerResult | undefined> {
  try {
    return JSON.parse(await getObjectText('ARTIFACT_BUCKET', resultKey));
  } catch {
    return undefined;
  }
}
