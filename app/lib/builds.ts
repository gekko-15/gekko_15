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

/** 流れの失敗（Step Functions の Error と Cause）から、止まったビルドと理由を読み出す。ビルドでなければ、Cause の頭を理由にする。 */
export function describeFailure(error: { Error?: string; Cause?: string } | null | undefined): { reason: string; build?: { id: string; status: string; mode?: string; resultKey?: string } } {
  const cause = String(error?.Cause ?? '');
  let b: any;
  try {
    b = JSON.parse(cause)?.Build;
  } catch {
    b = undefined;
  }
  if (!b?.Id) return { reason: `${error?.Error ?? '失敗'}: ${cause.slice(0, 400)}`.trim() };
  const env = Object.fromEntries(((b.Environment?.EnvironmentVariables ?? []) as { Name: string; Value: string }[]).map((v) => [v.Name, v.Value]));
  const phase = ((b.Phases ?? []) as any[]).find((p) => p.PhaseStatus && p.PhaseStatus !== 'SUCCEEDED');
  const where = phase ? `${phase.PhaseType} で ${phase.PhaseStatus}${phase.Contexts?.[0]?.Message ? `: ${String(phase.Contexts[0].Message).slice(0, 300)}` : ''}` : String(b.BuildStatus ?? '');
  return { reason: `${env.MODE ?? 'ビルド'} のビルドが止まった（${where}）`, build: { id: String(b.Id), status: String(b.BuildStatus ?? 'FAILED'), mode: env.MODE, resultKey: env.RESULT_KEY } };
}

