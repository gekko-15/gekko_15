// U2 の試しを流す。使い方:
//   node run.mjs timeline   S1〜S7 を時刻どおりに流す（約 65 分）
//   node run.mjs s8         Runtime の版を更新し、セッション A を見る
//   node run.mjs check [a|b] 1 回だけ見る
import crypto from 'node:crypto';
import { BedrockAgentCoreClient, InvokeAgentRuntimeCommand, StopRuntimeSessionCommand } from '@aws-sdk/client-bedrock-agentcore';
import {
  BedrockAgentCoreControlClient, GetAgentRuntimeCommand, UpdateAgentRuntimeCommand,
} from '@aws-sdk/client-bedrock-agentcore-control';
import { region, lifecycle, readLocal, writeLocal, record, errorInfo } from './lib.mjs';

const ac = new BedrockAgentCoreClient({ region });
const ctl = new BedrockAgentCoreControlClient({ region });
const { runtimeId, runtimeArn } = readLocal('runtime.json');
const sleep = (sec) => new Promise((r) => setTimeout(r, sec * 1000));

let sessions = readLocal('sessions.json');
if (!sessions) {
  sessions = { a: `probe-u2-a-${crypto.randomUUID()}`, b: `probe-u2-b-${crypto.randomUUID()}` };
  writeLocal('sessions.json', sessions);
}

async function invoke(sessionKey, command) {
  const t0 = Date.now();
  const r = await ac.send(new InvokeAgentRuntimeCommand({
    agentRuntimeArn: runtimeArn, runtimeSessionId: sessions[sessionKey], contentType: 'application/json', accept: 'application/json',
    payload: Buffer.from(JSON.stringify({ command })),
  }));
  const body = JSON.parse(await r.response.transformToString());
  return { roundTripMs: Date.now() - t0, ...body };
}

async function stop(sessionKey) {
  const t0 = Date.now();
  const r = await ac.send(new StopRuntimeSessionCommand({ agentRuntimeArn: runtimeArn, runtimeSessionId: sessions[sessionKey] }));
  return { ms: Date.now() - t0, statusCode: r.statusCode ?? r.$metadata?.httpStatusCode };
}

// 期待との照合。基準の値は setup と burst の結果
const state = readLocal('state.json') ?? {};
function judge(c) {
  const base = state.base;
  const prevBoot = state.lastBoot;
  const v = {
    computeChanged: c.computeId ? (state.lastCompute ? c.computeId !== state.lastCompute : null) : (prevBoot ? c.bootId !== prevBoot : null),
    tmpMarkKept: c.tmpMark !== null,
    markSame: c.markSha === base?.markSha,
    headSame: c.head?.out === base?.head?.out,
    statusSame: c.status?.out === base?.status?.out,
    readmeSame: c.readmeSha === base?.readmeSha,
    fsckOk: c.fsck?.ok === true,
    fetchOk: c.fetch?.ok === true,
    burstSame: state.burst ? (c.bigSha === state.burst.bigSha && c.small?.sha256 === state.burst.small?.sha256) : null,
  };
  v.workspaceKept = v.markSame && v.headSame && v.statusSame && v.readmeSame && v.fsckOk && v.fetchOk && v.burstSame !== false;
  state.lastBoot = c.bootId;
  if (c.computeId) state.lastCompute = c.computeId;
  writeLocal('state.json', state);
  return v;
}

async function step(testCase, name, fn) {
  try { const d = await fn(); record(testCase, name, { ok: true, ...d }); return d; } catch (e) { record(testCase, name, errorInfo(e)); return undefined; }
}

const brief = (c) => ({ computeId: c.computeId, callsOnCompute: c.callsOnCompute, bootId: c.bootId, du: c.du?.out, ms: c.ms, roundTripMs: c.roundTripMs, workspaceEntries: c.workspaceEntries, fetch: c.fetch, fsck: c.fsck?.ok ? 'ok' : c.fsck });
async function checkA(testCase, name = 'check') {
  return step(testCase, name, async () => { const c = await invoke('a', 'check'); return { ...brief(c), verdict: judge(c) }; });
}

const mode = process.argv[2];
if (mode === 'timeline') {
  const start = Date.now();
  const at = () => Math.round((Date.now() - start) / 1000);
  // S1
  await step('S1', 'setup', async () => {
    const c = await invoke('a', 'setup');
    if (!c.ok) throw new Error(c.error);
    state.base = { markSha: c.markSha, head: c.head, status: c.status, readmeSha: c.readmeSha };
    state.lastBoot = c.bootId; state.start = new Date(start).toISOString();
    writeLocal('state.json', state);
    return { t: at(), cloneMs: c.cloneMs, head: c.head?.out, status: c.status?.out, ...brief(c) };
  });
  await checkA('S1');
  // S2
  await sleep(60);
  await step('S2', 'stop', async () => ({ t: at(), ...(await stop('a')) }));
  await checkA('S2');
  // S3
  await sleep(30);
  await step('S3', 'burst', async () => {
    const b = await invoke('a', 'burst');
    if (!b.ok) throw new Error(b.error);
    state.burst = { bigSha: b.bigSha, small: b.small }; writeLocal('state.json', state);
    return { t: at(), ms: b.ms, small: b.small };
  });
  await step('S3', 'stop', async () => ({ t: at(), ...(await stop('a')) }));
  await checkA('S3');
  // S4: アイドル 300 秒を越すまで呼ばない
  await sleep(lifecycle.idleRuntimeSessionTimeout + 120);
  await step('S4', 'idle-wait-done', async () => ({ t: at() }));
  await checkA('S4');
  // S5: 4 分ごとに見る。上限 1800 秒で計算環境が替わる回を探す
  const s5Start = Date.now();
  while (Date.now() - s5Start < (lifecycle.maxLifetime + 300) * 1000) {
    await sleep(240);
    await checkA('S5', `check t=${at()}`);
  }
  // S6: 60 分以降
  while (Date.now() - start < 3660 * 1000) await sleep(30);
  await checkA('S6', `check t=${at()}`);
  // S7: 別のセッション
  await step('S7', 'session b check', async () => { const c = await invoke('b', 'check'); return { t: at(), bootId: c.bootId, workspaceEntries: c.workspaceEntries, repoExists: c.repoExists, markSha: c.markSha, bootSameAsA: c.bootId === state.lastBoot }; });
} else if (mode === 's8') {
  const rt = await ctl.send(new GetAgentRuntimeCommand({ agentRuntimeId: runtimeId }));
  await step('S8', 'update', async () => {
    const u = await ctl.send(new UpdateAgentRuntimeCommand({
      agentRuntimeId: runtimeId, agentRuntimeArtifact: { containerConfiguration: { containerUri: readLocal('image.json').image.replace(/:v1$/, ':v2') } }, roleArn: rt.roleArn,
      networkConfiguration: rt.networkConfiguration, protocolConfiguration: rt.protocolConfiguration,
      lifecycleConfiguration: rt.lifecycleConfiguration, filesystemConfigurations: rt.filesystemConfigurations,
      platformVersion: rt.platformVersion, cpuConfigurations: rt.cpuConfigurations, environmentVariables: { PROBE_REV: '2' },
    }));
    let g;
    for (;;) { g = await ctl.send(new GetAgentRuntimeCommand({ agentRuntimeId: runtimeId })); if (g.status !== 'UPDATING') break; await sleep(15); }
    return { before: rt.agentRuntimeVersion, after: g.agentRuntimeVersion, status: g.status, updateStatus: u.status };
  });
  await step('S8', 'check after update', async () => {
    const c = await invoke('a', 'check');
    return { ...brief(c), probeEnv: c.probeEnv, repoExists: c.repoExists, markSha: c.markSha, verdict: judge(c) };
  });
} else if (mode === 'supplement') {
  // S9〜S11: 計算環境の目印を付けて、アイドルと上限の時間での停止をもう一度起こす（S8 の後のセッション A で）
  const start = Date.now();
  const at = () => Math.round((Date.now() - start) / 1000);
  await step('S9', 'setup', async () => {
    const c = await invoke('a', 'setup');
    if (!c.ok) throw new Error(c.error);
    state.base = { markSha: c.markSha, head: c.head, status: c.status, readmeSha: c.readmeSha };
    state.burst = null; state.lastCompute = c.computeId; writeLocal('state.json', state);
    return { t: at(), cloneMs: c.cloneMs, ...brief(c) };
  });
  await checkA('S9', `check t=${at()}`);
  await sleep(lifecycle.idleRuntimeSessionTimeout + 120);
  await checkA('S10', `check after idle t=${at()}`);
  const s11 = Date.now();
  while (Date.now() - s11 < (lifecycle.maxLifetime + 300) * 1000) {
    await sleep(240);
    await checkA('S11', `check t=${at()}`);
  }
} else if (mode === 'check') {
  const key = process.argv[3] ?? 'a';
  await step('manual', `check ${key}`, async () => { const c = await invoke(key, 'check'); return key === 'a' ? { ...brief(c), verdict: judge(c) } : c; });
} else {
  console.error('usage: node run.mjs <timeline|s8|check [a|b]>');
  process.exit(2);
}
