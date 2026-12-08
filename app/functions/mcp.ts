// MCP サーバー（Lambda の関数 URL）。Box の中の AI は、AgentCore Gateway の経路でここを呼ぶ。
// 状態を持たない streamable HTTP の受け口で、JSON-RPC の initialize、tools/list、tools/call に答える。
// tools/call は、lib/mcp-auth.ts で x-gekko-token のトークンを確かめてから実行し、受けたトークンの中身を記録に残す。
import { createRemoteJWKSet, decodeJwt } from 'jose';
import { authorize, McpRejected, TOKEN_HEADER, type Caller, type McpAuthConfig } from '../lib/mcp-auth.ts';
import { appendCard, getApproval, getMessage, getTicket, nextTicketId, putBuildIndex, putCallRecord, putRecord, putTicket } from '../lib/store.ts';
import { readResult, startRunner, waitBuild } from '../lib/builds.ts';
import { checkOptions } from '../lib/plan.ts';
import { nowIso, type ChangeTicket, type Choice, type WorkTicket } from '../lib/model.ts';
import type { HttpEvent, HttpResult } from '../lib/http.ts';

const cfg: McpAuthConfig = {
  issuer: process.env.IDP_ISSUER!,
  audience: process.env.MCP_AUDIENCE!,
  jwks: createRemoteJWKSet(new URL(`${process.env.IDP_ISSUER}/jwks`)),
  getApproval,
};

const CHOICES = {
  type: 'array', minItems: 2, maxItems: 4,
  items: { type: 'object', properties: { label: { type: 'string' }, reason: { type: 'string' }, recommended: { type: 'boolean' } }, required: ['label', 'reason'] },
};
const SECTIONS = ['purpose', 'goal', 'done', 'cutoff', 'steps'];

const TOOL_DEFS = [
  {
    name: 'propose_choices',
    description: '話している人に、選択肢のカードで尋ねる。選択肢は 2〜4 個で、推奨（recommended: true）をちょうど 1 つ付け、すべてに理由を書く。messageId は、いま答えている発言の ID。人はカードで選び、選んだ答えが次の発言として届く。',
    inputSchema: { type: 'object', properties: { messageId: { type: 'string' }, question: { type: 'string' }, options: CHOICES }, required: ['messageId', 'question', 'options'] },
  },
  {
    name: 'create_ticket',
    description: '変更チケットの下書きを作る。話している人の代理で作る。作業の対象になるのは、話している人が画面で起票した後である。要求の文書の 4 節（what: 何を変えたいか、background: 背景、excerpt: きっかけの会話の抜き書き、acceptance: 受け入れの目安）と、きっかけの発言の ID（triggerMessageId）を渡す。dry_run が true なら、書かずに、記録される起票者を返す。',
    inputSchema: {
      type: 'object',
      properties: { title: { type: 'string' }, what: { type: 'string' }, background: { type: 'string' }, excerpt: { type: 'string' }, acceptance: { type: 'string' }, triggerMessageId: { type: 'string' }, dry_run: { type: 'boolean' } },
      required: ['title'],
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

/** 会話のカード（R-1、R-6）。形を AI の外で確かめ、話している人の、返事を待っている発言にだけ付ける。 */
async function proposeChoices(caller: Caller, args: any): Promise<Done> {
  const options = checkOptions<Choice>(args.options).map((o) => ({ label: String(o.label).trim(), reason: String(o.reason).trim(), recommended: o.recommended === true }));
  const question = String(args.question ?? '').trim();
  if (!question) throw new McpRejected(400, '問いが空');
  const m = await getMessage(caller.sub, String(args.messageId ?? ''));
  if (!m || m.status !== 'pending') throw new McpRejected(404, '答えている最中の発言でない（話している人の発言の ID を渡す）');
  const card = await appendCard(caller.sub, m.id, { question, options });
  return { out: text(JSON.stringify({ card, shown: true, note: '人が選ぶと、選んだ答えが次の発言として届く。この返事では、選んだ後のことを先取りしない' })) };
}

async function createTicket(caller: Caller, args: any): Promise<Done> {
  const at = nowIso();
  if (args.dry_run) return { out: text(JSON.stringify({ dryRun: true, createdBy: caller.sub, createdVia: caller.act, scope: caller.scope })) };
  const need = (k: string, what: string) => {
    const v = String(args[k] ?? '').trim();
    if (!v) throw new McpRejected(400, `要求の文書の「${what}」が空`);
    return v.slice(0, 4000);
  };
  const trigger = await getMessage(caller.sub, String(args.triggerMessageId ?? ''));
  if (!trigger) throw new McpRejected(404, 'きっかけの発言が、話している人の会話にない');
  const t: ChangeTicket = {
    id: await nextTicketId('change'), type: 'change', state: 'draft', title: need('title', '題名'),
    createdBy: caller.sub, createdVia: caller.act, createdAt: at, updatedAt: at,
    content: {
      title: need('title', '題名'), what: need('what', '何を変えたいか'), background: need('background', '背景'),
      excerpt: need('excerpt', 'きっかけの会話の抜き書き'), acceptance: need('acceptance', '受け入れの目安'),
      trigger: { user: caller.sub, messageId: trigger.id },
    },
  };
  await putTicket(t, 'new');
  return { out: text(JSON.stringify({ id: t.id, createdBy: t.createdBy, state: t.state })), ticketId: t.id };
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
  propose_choices: proposeChoices, create_ticket: createTicket,
  run_tests: (_c, a) => runTests(a), put_result: putResult,
};

/** 呼び出しの記録の置き場所。作ったチケットはその下、会話のカードは CONV の下、それ以外は引数のチケットの下。 */
const callKey = (name: string, args: any) => String(args?.ticket ?? (args?.dry_run ? 'DRYRUN' : name === 'propose_choices' ? 'CONV' : 'NEW'));

async function callTool(event: HttpEvent, name: string, args: any) {
  const at = nowIso();
  const raw = event.headers[TOKEN_HEADER];
  const claims = raw ? (() => { try { return decodeJwt(raw); } catch { return undefined; } })() : undefined;
  try {
    const caller = await authorize(cfg, { headers: event.headers, tool: name, args: args ?? {} });
    const done = await TOOLS[name](caller, args ?? {});
    await putCallRecord({ ticketId: done.ticketId ?? callKey(name, args), tool: name, ok: true, iss: claims?.iss, sub: caller.sub, act: caller.act, scope: caller.scope, origin: caller.origin, dryRun: !!args?.dry_run, at });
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
      return ok({ protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'gekko15', version: '0.5.0' } });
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
