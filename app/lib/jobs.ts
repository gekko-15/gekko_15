// AI の仕事を積む（判断 25、設計書 5 節）。積んだ部品が、そのまま仕事の Lambda を非同期で起こす（Lambda は再試行しない）。
// 仕事の ID は「種類:対象:きっかけ」で、条件つきの書き込みで 1 度だけ積む。同じ ID の 2 回目は、積まずに今の仕事を返す。
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { claimJobSlot, getJob, jobId, moveJob, putJob, releaseJobSlot } from './store.ts';
import { nowIso, type AiJob, type JobKind } from './model.ts';

let lambda: LambdaClient | undefined;

export class JobRefused extends Error {
  readonly status: number;
  constructor(status: number, reason: string) {
    super(reason);
    this.name = 'JobRefused';
    this.status = status;
  }
}

/** 仕事を積んで起こす。起こせなかったら、仕事を失敗にして投げる（自動では頼み直さない）。 */
export async function enqueueJob(input: { kind: JobKind; target: string; trigger: string; requester: string }): Promise<{ job: AiJob; created: boolean }> {
  const job: AiJob = { id: jobId(input.kind, input.target, input.trigger), kind: input.kind, target: input.target, trigger: input.trigger, requester: input.requester, status: 'requested', at: nowIso() };
  if (!(await putJob(job))) return { job: (await getJob(job.id))!, created: false };
  try {
    await (lambda ??= new LambdaClient({})).send(new InvokeCommand({
      FunctionName: process.env.JOB_FUNCTION!, InvocationType: 'Event', Payload: new TextEncoder().encode(JSON.stringify({ jobId: job.id })),
    }));
  } catch (e) {
    await moveJob(job.id, 'requested', 'failed', { error: `仕事の Lambda を起こせなかった: ${(e as Error).name}`, endedAt: nowIso() });
    throw e;
  }
  return { job, created: true };
}

/** 計画の下書きの仕事。束ね方を決めたとき（work-drafted）と、失敗の後に人が頼み直したとき（retry-<時刻>）。 */
export function enqueuePlanJob(workId: string, requester: string, retry = false) {
  return enqueueJob({ kind: 'plan', target: workId, trigger: retry ? `retry-${Date.now()}` : 'work-drafted', requester });
}

/** 束ね方の案の仕事（4c は頼みの道だけ）。リポジトリで同時に 1 つだけ動かし、動いている間の頼みは断る。 */
export async function requestBundlesJob(requester: string) {
  const id = jobId('bundles', 'repo', `requested-${Date.now()}`);
  const slot = await claimJobSlot('bundles', id);
  if (!slot.ok) throw new JobRefused(409, `束ね方の案の仕事が動いている（${slot.holder}）`);
  try {
    return await enqueueJob({ kind: 'bundles', target: 'repo', trigger: id.split(':')[2], requester });
  } catch (e) {
    await releaseJobSlot('bundles', id);
    throw e;
  }
}
