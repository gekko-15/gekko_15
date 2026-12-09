// 仕事の Lambda（判断 25、設計書 5 節）。AI の仕事を積んだ部品が、非同期で起こす。再試行しない。
//   1. 仕事を「頼んだ」から「動いている」にする（条件つき。2 つ目の起動は何もしない）
//   2. 材料を記録から集める。計画なら、作業チケットが指す起票した版の本体。束ね方の案なら、起票した未着手の変更チケットと出ている案
//      束ね方の案の材料が前回と同じなら、推論を呼ばずに済んだにする
//   3. 報告の Runtime を呼ぶ。期限を過ぎたら、Runtime のセッションを止めて失敗にする
//   4. 済んだか失敗したかを書く。済んだかは、MCP サーバーが書き込みを受けた印（outputAt）で決め、AI の申告は使わない（決まり B）。
//      束ね方の案だけは、書かずに正しく終われば済んだにする（変える案がない）
import { createHash } from 'node:crypto';
import { BedrockAgentCoreClient, InvokeAgentRuntimeCommand, StopRuntimeSessionCommand } from '@aws-sdk/client-bedrock-agentcore';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { getJob, getObjectText, getTicket, listBundles, listJobs, listSignatures, listTickets, moveJob, releaseJobSlot } from '../lib/store.ts';
import { contentHash } from '../lib/hash.ts';
import { openChanges } from '../lib/tickets.ts';
import { bundlesInputHash } from '../lib/bundles.ts';
import { CUTOFF_LIMITS } from '../lib/plan.ts';
import { nowIso, type AiJob, type ChangeContent, type ChangeTicket, type WorkTicket } from '../lib/model.ts';

const ssm = new SSMClient({});
const agentcore = new BedrockAgentCoreClient({});
let runtimeArn: string | undefined;
const runtime = async () => (runtimeArn ??= (await ssm.send(new GetParameterCommand({ Name: process.env.REPORT_RUNTIME_PARAM }))).Parameter!.Value!);
/** 仕事の期限。Lambda の上限の時間（設定は 12 分）より短く置く。 */
const DEADLINE_MS: Record<AiJob['kind'], number> = { plan: 8 * 60_000, bundles: 8 * 60_000 };
const log = (msg: string, kw: Record<string, unknown> = {}) => console.log(JSON.stringify({ msg, ...kw }));

class Skip {
  readonly note: string;
  constructor(note: string) {
    this.note = note;
  }
}

/** 起票した版の本体（記録のバケット）を読み、版のハッシュと合うかを確かめる。 */
async function filedContent(changeId: string, version: number, hash: string): Promise<ChangeContent> {
  const files = (await listSignatures(changeId)).filter((s) => s.kind === 'file').sort((a, b) => a.seq - b.seq);
  const sig = files[version - 1];
  if (!sig) throw new Error(`${changeId} の版 ${version} の起票の署名がない`);
  const doc = JSON.parse(await getObjectText('RECORD_BUCKET', sig.documentKey));
  if (contentHash(doc.content) !== hash || sig.contentHash !== hash) throw new Error(`${changeId} の版 ${version} の本体が、起票した版のハッシュと合わない`);
  return doc.content as ChangeContent;
}

const changeText = (id: string, version: number, c: ChangeContent) =>
  [`### ${id}（起票した版 ${version}）「${c.title}」`, `- 何を変えたいか: ${c.what}`, `- 背景: ${c.background}`, `- きっかけの会話の抜き書き: ${c.excerpt}`, `- 受け入れの目安: ${c.acceptance}`].join('\n');

async function planPrompt(job: AiJob): Promise<string> {
  const t = await getTicket<WorkTicket>(job.target);
  if (!t || t.type !== 'work') throw new Error(`作業チケット ${job.target} がない`);
  if (t.state !== 'draft') throw new Skip(`作業チケットが提出の前でない（${t.state}）`);
  if (t.content.plan) throw new Skip('計画の下書きは置いてある');
  const changes = await Promise.all(t.content.changes.map(async (r) => changeText(r.id, r.version, await filedContent(r.id, r.version, r.contentHash))));
  return [
    '仕事: plan',
    `作業チケット ${t.id}「${t.title}」の計画を下書きし、put_plan_draft で置く。ticket には ${t.id} を渡す。`,
    `出発のコミット: ${t.content.startCommit}`,
    `打ち切りの上限: ターン ${CUTOFF_LIMITS.maxTurns} 回、期限 ${CUTOFF_LIMITS.deadlineMinutes} 分`,
    '', '## 束ねた変更チケット（開発者が起票した版。これだけを作業の対象にする）', ...changes,
  ].join('\n');
}

async function bundlesPrompt(job: AiJob): Promise<{ prompt: string; inputHash: string }> {
  const tickets = await listTickets();
  const open = openChanges(tickets);
  if (!open.length) throw new Skip('起票した未着手の変更チケットがない');
  const inputHash = bundlesInputHash(open);
  const prev = (await listJobs('repo')).filter((j) => j.kind === 'bundles' && j.id !== job.id && j.status === 'done' && j.inputHash === inputHash);
  if (prev.length) throw new Skip(`前回の案（${prev.at(-1)!.id}）から、起票した未着手の変更チケットが変わっていない`);
  const active = (await listBundles()).filter((b) => b.status === 'active');
  const rows = await Promise.all(open.map(async (c: ChangeTicket) => changeText(c.id, c.filed!.version, await filedContent(c.id, c.filed!.version, c.filed!.contentHash))));
  return {
    inputHash,
    prompt: [
      '仕事: bundles',
      '起票した未着手の変更チケットを、作業チケットへどう束ねるかの案を、put_bundles で足す、直す、取り下げる。',
      '', '## 起票した未着手の変更チケット', ...rows,
      '', '## 出ている案', active.length ? active.map((b) => `- ${b.id}: ${b.changeIds.join('、')}（観点: ${b.viewpoint}。理由: ${b.reason}）`).join('\n') : '（なし）',
    ].join('\n'),
  };
}

async function invokeReport(job: AiJob, prompt: string): Promise<Record<string, any>> {
  const sessionId = `gekko15-job-${createHash('sha256').update(job.id).digest('hex')}`;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), DEADLINE_MS[job.kind]);
  try {
    const r = await agentcore.send(new InvokeAgentRuntimeCommand({
      agentRuntimeArn: await runtime(), runtimeSessionId: sessionId, contentType: 'application/json', accept: 'application/json',
      payload: new TextEncoder().encode(JSON.stringify({ mode: 'job', jobId: job.id, kind: job.kind, prompt })),
    }), { abortSignal: abort.signal });
    return JSON.parse(r.response ? await r.response.transformToString() : '{}');
  } catch (e) {
    if (!abort.signal.aborted) throw e;
    try {
      await agentcore.send(new StopRuntimeSessionCommand({ agentRuntimeArn: await runtime(), runtimeSessionId: sessionId }));
    } catch (s) {
      log('stop session failed', { job: job.id, name: (s as Error).name });
    }
    return { error: `期限（${DEADLINE_MS[job.kind] / 60_000} 分）を過ぎた` };
  } finally {
    clearTimeout(timer);
  }
}

export async function handler(e: { jobId: string }): Promise<void> {
  const job = await getJob(e.jobId);
  if (!job) return log('job not found', { job: e.jobId });
  if (!(await moveJob(job.id, 'requested', 'running', { startedAt: nowIso() }))) return log('job not requested', { job: job.id, status: job.status });
  try {
    let prompt: string;
    try {
      if (job.kind === 'plan') prompt = await planPrompt(job);
      else {
        const b = await bundlesPrompt(job);
        prompt = b.prompt;
        await moveJob(job.id, 'running', 'running', { inputHash: b.inputHash });
      }
    } catch (s) {
      if (!(s instanceof Skip)) throw s;
      await moveJob(job.id, 'running', 'done', { note: s.note, endedAt: nowIso() });
      return log('job skipped', { job: job.id, note: s.note });
    }
    const r = await invokeReport(job, prompt);
    const after = await getJob(job.id);
    if (after?.outputAt) {
      await moveJob(job.id, 'running', 'done', { endedAt: nowIso() });
    } else if (job.kind === 'bundles' && !r.error && !r.isError) {
      // 束ね方の案は、変えることがなければ書かずに終えてよい（指示の bundles の節）
      await moveJob(job.id, 'running', 'done', { note: 'AI は出ている案を変えなかった', endedAt: nowIso() });
    } else {
      const reason = r.error ?? (r.isError ? `AI が失敗した（${r.subtype ?? ''}）` : 'AI が書かずに終わった');
      await moveJob(job.id, 'running', 'failed', { error: String(reason).slice(0, 500), endedAt: nowIso() });
    }
    log('job finished', { job: job.id, output: !!after?.outputAt, turns: r.turns, error: r.error });
  } catch (err) {
    log('job failed', { job: job.id, error: (err as Error).name, detail: (err as Error).message.slice(0, 300) });
    await moveJob(job.id, 'running', 'failed', { error: `${(err as Error).name}: ${(err as Error).message}`.slice(0, 500), endedAt: nowIso() });
  } finally {
    if (job.kind === 'bundles') await releaseJobSlot('bundles', job.id);
  }
}
