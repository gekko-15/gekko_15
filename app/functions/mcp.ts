// MCP サーバー（Lambda の関数 URL）。Box の中の AI は、AgentCore Gateway の経路でここを呼ぶ。
// 状態を持たない streamable HTTP の受け口で、JSON-RPC の initialize、tools/list、tools/call に答える。
// tools/call は、lib/mcp-auth.ts で x-gekko-token のトークンを確かめてから実行し、受けたトークンの中身を記録に残す。
// 会話の AI のツールは、場面（トークンの scope と gekko_origin）で分ける（R-109）。起票は人の署名だけで、ここにはない（判断 28）。
// 報告のエージェントのツール（put_plan_draft、put_bundles）は、動いている AI の仕事のトークンでだけ書ける（判断 25）。
import { createRemoteJWKSet, decodeJwt } from 'jose';
import { authorize, McpRejected, TOKEN_HEADER, type Caller, type McpAuthConfig } from '../lib/mcp-auth.ts';
import {
  appendCard, convTopic, getApproval, getJob, getMessage, getTicket, listBundles, listTickets, markJobOutput, nextBundleId, nextTicketId, putBuildIndex, putBundle,
  putCallRecord, putRecord, putTicket, ticketTopic,
} from '../lib/store.ts';
import { readResult, startRunner, waitBuild } from '../lib/builds.ts';
import { checkDraft, checkOptions, checkPlan, PlanRejected } from '../lib/plan.ts';
import { checkBundles } from '../lib/bundles.ts';
import { openChanges } from '../lib/tickets.ts';
import { contentHash } from '../lib/hash.ts';
import { nowIso, type ChangeContent, type ChangeTicket, type Choice, type WorkTicket } from '../lib/model.ts';
import type { HttpEvent, HttpResult } from '../lib/http.ts';

const cfg: McpAuthConfig = {
  issuer: process.env.IDP_ISSUER!,
  audience: process.env.MCP_AUDIENCE!,
  jwks: createRemoteJWKSet(new URL(`${process.env.IDP_ISSUER}/jwks`)),
  getApproval,
  getJob: async (id) => {
    try {
      const j = await getJob(id);
      return j && { id: j.id, kind: j.kind, target: j.target, requester: j.requester, status: j.status };
    } catch {
      return undefined;
    }
  },
};

const CHOICES = {
  type: 'array', minItems: 2, maxItems: 4,
  items: { type: 'object', properties: { label: { type: 'string' }, reason: { type: 'string' }, recommended: { type: 'boolean' } }, required: ['label', 'reason'] },
};

const CONTENT_PROPS = {
  title: { type: 'string' }, what: { type: 'string', description: '何を変えたいか' }, background: { type: 'string', description: '背景' },
  excerpt: { type: 'string', description: 'きっかけの会話の抜き書き' }, acceptance: { type: 'string', description: '受け入れの目安' },
};
const PLAN_PROPS = {
  purpose: { type: 'string' }, goal: { type: 'string' }, done: { type: 'array', items: { type: 'string' } },
  cutoff: { type: 'object', properties: { maxTurns: { type: 'integer' }, deadlineMinutes: { type: 'integer' } } },
  steps: { type: 'array', items: { type: 'string' } }, notes: { type: 'string' },
};

const TOOL_DEFS = [
  {
    name: 'propose_choices',
    description: '話している人に、選択肢のカードで尋ねる。選択肢は 2〜4 個で、推奨（recommended: true）をちょうど 1 つ付け、すべてに理由を書く。messageId は、いま答えている発言の ID。人はカードで選び、選んだ答えが次の発言として届く。全体の会話で作業チケットへの束ね方を尋ねるときは、選択肢ごとに changeIds（未着手の変更チケットの組、1〜5 件）を付ける。選ばれると、システムがその組で作業チケットの下書きを作る。',
    inputSchema: {
      type: 'object',
      properties: { messageId: { type: 'string' }, question: { type: 'string' }, options: { ...CHOICES, items: { ...CHOICES.items, properties: { ...CHOICES.items.properties, changeIds: { type: 'array', items: { type: 'string' } } } } } },
      required: ['messageId', 'question', 'options'],
    },
  },
  {
    name: 'draft_change',
    description: '変更チケットの下書きを作る。話している人の代理で作る。要求の文書の 4 節（what、background、excerpt、acceptance）と題名と、きっかけの発言の ID（triggerMessageId）を渡す。下書きは、話している人が下書きのチャットで詰め、画面で起票の署名をするまで、作業の対象にならない。',
    inputSchema: { type: 'object', properties: { ...CONTENT_PROPS, triggerMessageId: { type: 'string' } }, required: ['title', 'what', 'background', 'excerpt', 'acceptance', 'triggerMessageId'] },
  },
  {
    name: 'update_draft',
    description: 'このチャットの変更チケットの下書きを書き直す。渡した節だけを置き換える。起票した後に書き直すと、次の版の下書きになり、起票し直すまで作業の対象は前の版のままである。起票はできない（人が passkey で署名する）。',
    inputSchema: { type: 'object', properties: { ticket: { type: 'string' }, ...CONTENT_PROPS }, required: ['ticket'] },
  },
  {
    name: 'update_plan_draft',
    description: 'このチャットの作業チケットの、提出の前の計画を書き直す。plan は決まった節（purpose、goal、done、cutoff {maxTurns, deadlineMinutes}、steps）と notes の全体を渡す。人が確かめで答えた節は書き換えられない。打ち切りは、ターン 60 回、期限 60 分まで。',
    inputSchema: { type: 'object', properties: { ticket: { type: 'string' }, plan: { type: 'object', properties: PLAN_PROPS } }, required: ['ticket', 'plan'] },
  },
  {
    name: 'put_plan_draft',
    description: 'AI の仕事（計画の下書き）で、作業チケットの計画と確かめの問いを置く。1 度だけ書ける。plan は決まった節（purpose、goal、done、cutoff {maxTurns, deadlineMinutes}、steps）と notes。打ち切りはターン 60 回、期限 60 分まで。checks は開発者に確かめてもらう 2〜4 問で、各問は 1 つの節（section）を指し、選択肢ごとに、選んだときにその節に入れる値（value）を持つ。推奨の選択肢の value は、plan のその節と同じにする。',
    inputSchema: {
      type: 'object',
      properties: {
        ticket: { type: 'string' }, plan: { type: 'object', properties: PLAN_PROPS },
        checks: {
          type: 'array', minItems: 2, maxItems: 4,
          items: { type: 'object', properties: { section: { type: 'string', enum: ['purpose', 'goal', 'done', 'cutoff', 'steps'] }, question: { type: 'string' }, options: { ...CHOICES, items: { ...CHOICES.items, properties: { ...CHOICES.items.properties, value: {} }, required: ['label', 'reason', 'value'] } } }, required: ['section', 'question', 'options'] },
        },
      },
      required: ['ticket', 'plan', 'checks'],
    },
  },
  {
    name: 'put_bundles',
    description: 'AI の仕事（束ね方の案）で、案を足すか、直すか、取り下げる。add の各案は、観点（viewpoint）、ほかの案との違い（difference）、起票した未着手の変更チケットの組（changeIds、1〜5 件）、理由（reason）を持つ。前の案を直すときは replaces にその案の ID を入れる（前の案は取り下げになる）。withdraw は取り下げる案の ID と理由。書いた後に出ている案は 5 つまで。変えることがなければ、呼ばずに終える。',
    inputSchema: {
      type: 'object',
      properties: {
        add: { type: 'array', items: { type: 'object', properties: { viewpoint: { type: 'string' }, difference: { type: 'string' }, changeIds: { type: 'array', items: { type: 'string' } }, reason: { type: 'string' }, replaces: { type: 'string' } }, required: ['viewpoint', 'difference', 'changeIds', 'reason'] } },
        withdraw: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, reason: { type: 'string' } }, required: ['id', 'reason'] } },
      },
    },
  },
  {
    name: 'run_tests',
    description: 'AI の外のビルド環境で、出発のコミットにワーキングコピーの差分を当ててテストを走らせ、合否とログの末尾を返す。gekko.yml とテストの道具は出発のコミットのものが使われる。',
    inputSchema: { type: 'object', properties: { ticket: { type: 'string' }, startCommit: { type: 'string' }, diff: { type: 'string', description: '出発のコミットからの git diff（バイナリなし）' } }, required: ['ticket', 'startCommit', 'diff'] },
  },
  {
    name: 'put_result',
    description: '作業の結果（差分と作業の報告）を置く。置いたら作業は止まり、レビュー待ちになる。',
    inputSchema: { type: 'object', properties: { ticket: { type: 'string' }, startCommit: { type: 'string' }, diff: { type: 'string' }, report: { type: 'string' } }, required: ['ticket', 'startCommit', 'diff', 'report'] },
  },
];

const text = (t: string, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });
type Done = { out: ReturnType<typeof text>; ticketId?: string };

/** 話している人のチャットの話題。チケットのチャットのトークンなら、そのチケット。 */
const topicOf = (caller: Caller) => (caller.origin?.ticket ? ticketTopic(caller.origin.ticket) : convTopic(caller.sub));

/** 選択肢のカード（R-1、R-5、R-6）。形を AI の外で確かめ、話している人の、返事を待っている発言にだけ付ける。 */
async function proposeChoices(caller: Caller, args: any): Promise<Done> {
  const raw = checkOptions<Choice & { changeIds?: unknown }>(args.options);
  const question = String(args.question ?? '').trim();
  if (!question) throw new McpRejected(400, '問いが空');
  const topic = topicOf(caller);
  const m = await getMessage(topic, String(args.messageId ?? ''));
  if (!m || m.status !== 'pending' || m.user !== caller.sub) throw new McpRejected(404, '答えている最中の発言でない（話している人の発言の ID を渡す）');
  // 束ね方の選択肢: 全体の会話だけで、組の変更チケットは起票した未着手のものだけ（R-5、R-104）
  const withIds = raw.filter((o) => o.changeIds !== undefined);
  let open: Set<string> | undefined;
  if (withIds.length) {
    if (caller.origin?.ticket || !caller.scope.includes('change:draft')) throw new McpRejected(403, '束ね方の選択肢は、全体の会話でだけ出せる');
    open = new Set(openChanges(await listTickets()).map((c) => c.id));
  }
  const options = raw.map((o) => {
    const base = { label: String(o.label).trim(), reason: String(o.reason).trim(), recommended: o.recommended === true };
    if (o.changeIds === undefined) return base;
    const ids = Array.isArray(o.changeIds) ? [...new Set(o.changeIds.map(String))] : [];
    if (!ids.length || ids.length > 5) throw new McpRejected(400, `「${base.label}」の変更チケットは 1〜5 件`);
    const bad = ids.filter((id) => !open!.has(id));
    if (bad.length) throw new McpRejected(400, `「${base.label}」の ${bad.join('、')} は、起票した未着手の変更チケットでない`);
    return { ...base, changeIds: ids };
  });
  const card = await appendCard(topic, m.id, { question, options });
  return { out: text(JSON.stringify({ card, shown: true, note: '人が選ぶと、選んだ答えが次の発言として届く。この返事では、選んだ後のことを先取りしない' })), ticketId: caller.origin?.ticket };
}

const field = (args: any, k: string, what: string, required: boolean) => {
  if (args[k] === undefined && !required) return undefined;
  const v = String(args[k] ?? '').trim();
  if (!v) throw new McpRejected(400, `要求の文書の「${what}」が空`);
  return v.slice(0, 4000);
};
const SECTIONS_OF_CHANGE: [keyof ChangeContent, string][] = [['title', '題名'], ['what', '何を変えたいか'], ['background', '背景'], ['excerpt', 'きっかけの会話の抜き書き'], ['acceptance', '受け入れの目安']];

/** 変更チケットの下書きを作る（判断 28）。状態は下書きで、起票は人が署名で行う。 */
async function draftChange(caller: Caller, args: any): Promise<Done> {
  const at = nowIso();
  const topic = convTopic(caller.sub);
  const trigger = await getMessage(topic, String(args.triggerMessageId ?? ''));
  if (!trigger || trigger.user !== caller.sub) throw new McpRejected(404, 'きっかけの発言が、話している人の会話にない');
  const c = Object.fromEntries(SECTIONS_OF_CHANGE.map(([k, what]) => [k, field(args, k, what, true)])) as Omit<ChangeContent, 'trigger'>;
  const t: ChangeTicket = {
    id: await nextTicketId('change'), type: 'change', state: 'draft', title: c.title,
    createdBy: caller.sub, createdVia: caller.act, createdAt: at, updatedAt: at,
    content: { ...c, trigger: { user: caller.sub, messageId: trigger.id, seq: trigger.seq } },
  };
  await putTicket(t, 'new');
  return { out: text(JSON.stringify({ id: t.id, state: t.state, createdBy: t.createdBy, note: '下書きである。話している人が下書きのチャットで詰め、起票の署名をする' })), ticketId: t.id };
}

/** このチャットの変更チケットの下書きを書き直す。起票した版は変えない（判断 28）。 */
async function updateDraft(caller: Caller, args: any): Promise<Done> {
  const t = await getTicket<ChangeTicket>(String(args.ticket));
  if (!t || t.type !== 'change') throw new McpRejected(404, `変更チケット ${args.ticket} がない`);
  if (t.createdBy !== caller.sub) throw new McpRejected(403, '下書きを書き直せるのは、下書きを持つ人のチャットだけ');
  if (t.state !== 'draft' && t.state !== 'open') throw new McpRejected(409, `今の状態（${t.state}）では書き直せない`);
  const expect = t.state;
  const patch = Object.fromEntries(SECTIONS_OF_CHANGE.map(([k, what]) => [k, field(args, k, what, false)]).filter(([, v]) => v !== undefined));
  if (!Object.keys(patch).length) throw new McpRejected(400, '書き直す節がない');
  t.content = { ...t.content, ...patch };
  t.title = t.content.title;
  t.updatedAt = nowIso();
  await putTicket(t, expect);
  const changedFromFiled = !!t.filed && t.filed.contentHash !== contentHash(t.content);
  return { out: text(JSON.stringify({ id: t.id, state: t.state, filedVersion: t.filed?.version ?? null, nextVersionDraft: changedFromFiled })), ticketId: t.id };
}

/** このチャットの作業チケットの、提出の前の計画を書き直す。人が確かめで答えた節は変えない（R-18）。 */
async function updatePlanDraft(caller: Caller, args: any): Promise<Done> {
  const t = await getTicket<WorkTicket>(String(args.ticket));
  if (!t || t.type !== 'work') throw new McpRejected(404, `作業チケット ${args.ticket} がない`);
  if (t.createdBy !== caller.sub) throw new McpRejected(403, '計画を書き直せるのは、作業チケットを持つ人のチャットだけ');
  if (t.state !== 'draft') throw new McpRejected(409, '計画を書き直せるのは、提出の前だけ');
  if (!t.content.plan) throw new McpRejected(409, '計画の下書きがまだない（AI の仕事が書くのを待つ）');
  let plan;
  try {
    plan = checkPlan(args.plan);
  } catch (e) {
    if (e instanceof PlanRejected) throw new McpRejected(400, e.message);
    throw e;
  }
  const fixed = t.content.checks.filter((c) => c.answer).map((c) => c.section);
  const touched = fixed.filter((k) => JSON.stringify(plan[k]) !== JSON.stringify(t.content.plan![k]));
  if (touched.length) throw new McpRejected(409, `人が確かめで答えた節（${touched.join('、')}）は書き換えられない`);
  t.content = { ...t.content, plan };
  t.updatedAt = nowIso();
  await putTicket(t, 'draft');
  return { out: text(JSON.stringify({ id: t.id, updated: true })), ticketId: t.id };
}

/** AI の仕事: 作業チケットの計画の下書きを置く（判断 25、R-17、R-18）。提出の前で、計画がまだないときだけ書ける。 */
async function putPlanDraft(caller: Caller, args: any): Promise<Done> {
  const t = await getTicket<WorkTicket>(String(args.ticket));
  if (!t || t.type !== 'work') throw new McpRejected(404, `作業チケット ${args.ticket} がない`);
  if (t.state !== 'draft') throw new McpRejected(409, '計画を置けるのは、提出の前だけ');
  if (t.content.plan) throw new McpRejected(409, '計画の下書きは置いてある（直すのは、開発者とのチャット）');
  let draft;
  try {
    draft = checkDraft(args.plan, args.checks);
  } catch (e) {
    if (e instanceof PlanRejected) throw new McpRejected(400, e.message);
    throw e;
  }
  const at = nowIso();
  t.content = { ...t.content, plan: draft.plan, checks: draft.checks };
  t.updatedAt = at;
  await putTicket(t, 'draft');
  await markJobOutput(caller.origin.job!, at);
  return { out: text(JSON.stringify({ id: t.id, plan: true, checks: draft.checks.length })), ticketId: t.id };
}

/** AI の仕事: 束ね方の案を足す、直す、取り下げる（判断 26、R-96〜R-100）。 */
async function putBundles(caller: Caller, args: any): Promise<Done> {
  const [bundles, tickets] = await Promise.all([listBundles(), listTickets()]);
  const open = new Set(openChanges(tickets).map((c) => c.id));
  let r;
  try {
    r = checkBundles(bundles, open, { add: args.add, withdraw: args.withdraw });
  } catch (e) {
    if (e instanceof PlanRejected) throw new McpRejected(400, e.message);
    throw e;
  }
  const at = nowIso();
  const job = caller.origin.job!;
  const byId = new Map(bundles.map((b) => [b.id, b]));
  for (const w of r.withdraw) await putBundle({ ...byId.get(w.id)!, status: 'withdrawn', withdrawnReason: w.reason, endedAt: at });
  const added: string[] = [];
  for (const b of r.add) {
    const id = await nextBundleId();
    if (b.replaces) await putBundle({ ...byId.get(b.replaces)!, status: 'withdrawn', withdrawnReason: `直した案 ${id} に置き換えた`, endedAt: at });
    await putBundle({ id, ...b, status: 'active', job, at });
    added.push(id);
  }
  await markJobOutput(job, at);
  return { out: text(JSON.stringify({ added, withdrawn: r.withdraw.map((w) => w.id) })), ticketId: 'BUNDLES' };
}

async function workTicket(id: string): Promise<WorkTicket> {
  const t = await getTicket<WorkTicket>(id);
  if (!t || t.type !== 'work') throw new McpRejected(404, `作業チケット ${id} がない`);
  if (t.state !== 'approved') throw new McpRejected(409, `作業チケット ${id} は動いていない（${t.state}）`);
  return t;
}

async function runTests(args: any): Promise<Done> {
  const t = await workTicket(args.ticket);
  const patch = await putRecord('ARTIFACT_BUCKET', 'patches', String(args.diff));
  const { buildId, resultKey } = await startRunner('test', { START_COMMIT: t.content.startCommit, PATCH_KEY: patch.key });
  await putBuildIndex({ ticketId: t.id, buildId, purpose: 'test', status: 'IN_PROGRESS', resultKey, at: nowIso() });
  const w = await waitBuild(buildId, 12 * 60_000);
  const r = await readResult(resultKey);
  await putBuildIndex({ ticketId: t.id, buildId, purpose: 'test', status: w.status, resultKey, at: nowIso() });
  if (!w.done) return { out: text(JSON.stringify({ buildId, status: w.status, message: 'まだ終わっていない' }), true), ticketId: t.id };
  return { out: text(JSON.stringify({ buildId, status: w.status, passed: r?.passed ?? false, exitCode: r?.exitCode, command: r?.command, restored: r?.restored, tail: r?.tail ?? '' })), ticketId: t.id };
}

async function putResult(caller: Caller, args: any): Promise<Done> {
  const t = await workTicket(args.ticket);
  const diff = await putRecord('RECORD_BUCKET', 'diffs', String(args.diff));
  const report = await putRecord('RECORD_BUCKET', 'reports', String(args.report));
  t.result = { diffKey: diff.key, diffSha256: diff.sha256, reportKey: report.key, at: nowIso() };
  t.updatedAt = t.result.at;
  await putTicket(t, 'approved');
  return { out: text(JSON.stringify({ ticket: t.id, diffSha256: diff.sha256, placedBy: caller.sub })), ticketId: t.id };
}

const TOOLS: Record<string, (c: Caller, a: any) => Promise<Done>> = {
  propose_choices: proposeChoices, draft_change: draftChange, update_draft: updateDraft, update_plan_draft: updatePlanDraft,
  put_plan_draft: putPlanDraft, put_bundles: putBundles,
  run_tests: (_c, a) => runTests(a), put_result: putResult,
};

/** 呼び出しの記録の置き場所。作ったチケットはその下、会話のカードは CONV の下、それ以外は引数のチケットの下。 */
const callKey = (name: string, args: any) => String(args?.ticket ?? (name === 'propose_choices' ? 'CONV' : name === 'put_bundles' ? 'BUNDLES' : 'NEW'));

async function callTool(event: HttpEvent, name: string, args: any) {
  const at = nowIso();
  const raw = event.headers[TOKEN_HEADER];
  const claims = raw ? (() => { try { return decodeJwt(raw); } catch { return undefined; } })() : undefined;
  try {
    const caller = await authorize(cfg, { headers: event.headers, tool: name, args: args ?? {} });
    const done = await TOOLS[name](caller, args ?? {});
    await putCallRecord({ ticketId: done.ticketId ?? callKey(name, args), tool: name, ok: true, iss: claims?.iss, sub: caller.sub, act: caller.act, scope: caller.scope, origin: caller.origin, at });
    return done.out;
  } catch (e) {
    if (!(e instanceof McpRejected)) throw e;
    // 拒んだ呼び出しも、受けたトークンの中身と理由を残す（署名を確かめられないトークンの中身は、参考の値）
    await putCallRecord({ ticketId: callKey(name, args), tool: name, ok: false, reason: e.message, iss: claims?.iss, sub: claims?.sub, at });
    return text(`拒否: ${e.message}`, true);
  }
}

export async function handler(event: HttpEvent): Promise<HttpResult> {
  const reply = (statusCode: number, body?: unknown): HttpResult => ({ statusCode, headers: { 'content-type': 'application/json' }, body: body === undefined ? '' : JSON.stringify(body) });
  if (event.requestContext.http.method !== 'POST') return reply(405, { error: 'POST だけを受ける' });
  let msg: any;
  try {
    msg = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString() : event.body ?? '');
  } catch {
    return reply(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } });
  }
  if (msg.id === undefined) return reply(202); // 通知には答えない
  const ok = (result: unknown) => reply(200, { jsonrpc: '2.0', id: msg.id, result });
  switch (msg.method) {
    case 'initialize':
      return ok({ protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'gekko15', version: '0.6.0' } });
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: TOOL_DEFS });
    case 'tools/call':
      return ok(await callTool(event, msg.params?.name, msg.params?.arguments ?? {}));
    default:
      return reply(200, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `知らないメソッド: ${msg.method}` } });
  }
}
