// 流れ（Step Functions）の手順。状態の記録と、作業のエージェントの起動と停止を行う。
// このロールは、GitHub App の鍵も、承認を待つタスクトークンも読めない。
import { BedrockAgentCoreClient, InvokeAgentRuntimeCommand, StopRuntimeSessionCommand } from '@aws-sdk/client-bedrock-agentcore';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { getTicket, putBuildIndex, putRecord, putTicket } from '../lib/store.ts';
import { readResult, describeFailure } from '../lib/builds.ts';
import { nowIso, type BuildIndex, type ReleaseTicket, type Ticket, type WorkTicket } from '../lib/model.ts';

const ssm = new SSMClient({});
const agentcore = new BedrockAgentCoreClient({});

async function mustTicket<T extends Ticket>(id: string): Promise<T> {
  const t = await getTicket<T>(id);
  if (!t) throw new Error(`チケット ${id} がない`);
  return t;
}

/** 作業の Runtime のセッション ID。承認ごとに 1 つ（33 文字以上）。 */
const sessionOf = (t: WorkTicket) => `gekko15-${t.id}-${t.approvalId}`.padEnd(40, '0');

async function workRuntimeArn(): Promise<string> {
  try {
    return (await ssm.send(new GetParameterCommand({ Name: process.env.WORK_RUNTIME_PARAM }))).Parameter!.Value!;
  } catch (e) {
    if ((e as Error).name === 'ParameterNotFound') throw new Error('作業のエージェントがまだ配備されていない');
    throw e;
  }
}

type Input = { action: string; ticketId: string; [k: string]: any };

const actions: Record<string, (i: Input) => Promise<unknown>> = {
  /** 流れが使う値をチケットから読む。 */
  async loadTicket(i) {
    const t = await mustTicket(i.ticketId);
    if (t.type === 'work') return { type: t.type, state: t.state, startCommit: t.content.startCommit, diffKey: t.result?.diffKey ?? '' };
    if (t.type === 'release') return { type: t.type, state: t.state, commit: t.content.commit };
    return { type: t.type, state: t.state };
  },

  /** ビルドの結果を索引に書く。結果の JSON があれば、その中身も返す。 */
  async recordBuild(i) {
    const r = i.resultKey ? await readResult(i.resultKey) : undefined;
    const b: BuildIndex = { ticketId: i.ticketId, buildId: i.buildId, purpose: i.purpose, status: i.status, resultKey: i.resultKey, at: nowIso() };
    await putBuildIndex(b);
    return { ...b, result: r };
  },

  /** bundle のハッシュを作業チケットに書く（R-85）。 */
  async recordBundle(i) {
    const t = await mustTicket<WorkTicket>(i.ticketId);
    const r = await readResult(i.resultKey);
    if (!r?.passed || typeof r.key !== 'string') throw new Error('bundle が作れなかった');
    t.bundle = { key: r.key, sha256: String(r.sha256), buildId: i.buildId };
    t.updatedAt = nowIso();
    await putTicket(t, 'approved');
    return { key: r.key, sha256: r.sha256 };
  },

  /** 作業のエージェントを起こす。ランチャーは受け付けたら返し、作業は Runtime の中で続く。 */
  async startWork(i) {
    const t = await mustTicket<WorkTicket>(i.ticketId);
    if (!t.bundle || !t.approvalId) throw new Error('bundle か承認がない');
    const payload = {
      mode: 'work', ticketId: t.id, approvalId: t.approvalId, startCommit: t.content.startCommit,
      bundle: { bucket: process.env.ARTIFACT_BUCKET, key: t.bundle.key, sha256: t.bundle.sha256 },
      plan: t.content.plan,
    };
    const r = await agentcore.send(new InvokeAgentRuntimeCommand({
      agentRuntimeArn: await workRuntimeArn(), runtimeSessionId: sessionOf(t), contentType: 'application/json', accept: 'application/json',
      payload: new TextEncoder().encode(JSON.stringify(payload)),
    }));
    const body = r.response ? await r.response.transformToString() : '';
    return { sessionId: sessionOf(t), startedAt: Date.now(), launcher: body.slice(0, 500) };
  },

  /** 結果が置かれたか、期限を過ぎたかを見る。AI の申告は使わない（決まり B）。 */
  async checkWork(i) {
    const t = await mustTicket<WorkTicket>(i.ticketId);
    if (!t.content.plan) throw new Error(`作業チケット ${t.id} に計画がない`);
    const expired = Date.now() - Number(i.startedAt) > t.content.plan.cutoff.deadlineMinutes * 60_000;
    return { done: !!t.result, expired };
  },

  /** 期限を過ぎた作業の Runtime のセッションを止める。 */
  async stopWork(i) {
    try {
      await agentcore.send(new StopRuntimeSessionCommand({ agentRuntimeArn: await workRuntimeArn(), runtimeSessionId: i.sessionId }));
    } catch (e) {
      console.log(JSON.stringify({ msg: 'stop session failed', name: (e as Error).name }));
    }
    return { stopped: true };
  },

  /** 作業をレビュー待ちにする。 */
  async finishWork(i) {
    const t = await mustTicket<WorkTicket>(i.ticketId);
    t.state = 'review';
    t.updatedAt = nowIso();
    await putTicket(t, 'approved');
    return { state: t.state, reason: i.reason ?? 'result' };
  },

  /** リリースの結果を記録する。動いているバージョンがリリースしたコミットと同じなら終わり。 */
  async recordRelease(i) {
    const t = await mustTicket<ReleaseTicket>(i.ticketId);
    const r = await readResult(i.resultKey);
    const rec = await putRecord('RECORD_BUCKET', 'releases', { ticketId: t.id, commit: t.content.commit, buildId: i.buildId, result: r ?? null });
    await putBuildIndex({ ticketId: t.id, buildId: i.buildId, purpose: 'deploy', status: r?.passed ? 'SUCCEEDED' : 'FAILED', resultKey: i.resultKey, at: nowIso() });
    if (!r?.passed || r.runningVersion !== t.content.commit) throw new Error(`リリースを確かめられない（動いているバージョン: ${r?.runningVersion ?? '不明'}）`);
    t.release = { buildId: i.buildId, runningVersion: String(r.runningVersion), at: nowIso() };
    t.state = 'done';
    t.updatedAt = t.release.at;
    await putTicket(t, 'approved');
    return { runningVersion: r.runningVersion, recordKey: rec.key };
  },

  /** 流れが失敗したら、チケットを失敗にする。 */
  async markFailed(i) {
    const t = await mustTicket(i.ticketId);
    // 止まったビルドを索引に載せ、理由をチケットに残す。画面の「結果」のタブが、ビルドの出力と一緒に見せる
    const f = describeFailure(i.error);
    if (f.build) {
      const purpose = (['bundle', 'test', 'materialize', 'merge-test', 'deploy'] as const).find((p) => p === f.build!.mode) ?? 'test';
      await putBuildIndex({ ticketId: t.id, buildId: f.build.id, purpose, status: f.build.status, resultKey: f.build.resultKey, at: nowIso() });
    }
    t.state = 'failed';
    t.updatedAt = nowIso();
    t.failure = { reason: f.reason, buildId: f.build?.id, at: t.updatedAt };
    await putTicket(t);
    await putRecord('RECORD_BUCKET', 'failures', { ticketId: t.id, error: i.error ?? null, at: t.updatedAt });
    return { state: 'failed' };
  },
};

export async function handler(i: Input): Promise<unknown> {
  const f = actions[i.action];
  if (!f) throw new Error(`知らない手順: ${i.action}`);
  return f(i);
}
