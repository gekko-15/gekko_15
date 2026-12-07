// MCP サーバー（Lambda の関数 URL）。Box の中の AI は、AgentCore Gateway の経路でここを呼ぶ。
// 状態を持たない streamable HTTP の受け口で、JSON-RPC の initialize、tools/list、tools/call に答える。
// tools/call は、lib/mcp-auth.ts で x-gekko-token のトークンを確かめてから実行し、受けたトークンの中身を記録に残す。
import { createRemoteJWKSet, decodeJwt } from 'jose';
import { authorize, McpRejected, TOKEN_HEADER, type Caller, type McpAuthConfig } from '../lib/mcp-auth.ts';
import { getApproval, getTicket, nextTicketId, putBuildIndex, putCallRecord, putRecord, putTicket } from '../lib/store.ts';
import { readResult, startRunner, waitBuild } from '../lib/builds.ts';
import { nowIso, type ChangeTicket, type WorkTicket } from '../lib/model.ts';
import type { HttpEvent, HttpResult } from '../lib/http.ts';

const cfg: McpAuthConfig = {
  issuer: process.env.IDP_ISSUER!,
  audience: process.env.MCP_AUDIENCE!,
  jwks: createRemoteJWKSet(new URL(`${process.env.IDP_ISSUER}/jwks`)),
  getApproval,
};

const TOOL_DEFS = [
  {
    name: 'create_ticket',
    description: '変更チケットを起票する。話している人の代理で作る。dry_run が true なら、書かずに、記録される起票者を返す。',
    inputSchema: { type: 'object', properties: { title: { type: 'string' }, request: { type: 'string' }, dry_run: { type: 'boolean' } }, required: ['title', 'request'] },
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

async function createTicket(caller: Caller, args: any) {
  const at = nowIso();
  if (args.dry_run) return text(JSON.stringify({ dryRun: true, createdBy: caller.sub, createdVia: caller.act, scope: caller.scope }));
  const t: ChangeTicket = {
    id: await nextTicketId('change'), type: 'change', state: 'open', title: String(args.title),
    createdBy: caller.sub, createdVia: caller.act, createdAt: at, updatedAt: at,
    content: { title: String(args.title), request: String(args.request) },
  };
  await putTicket(t, 'new');
  return text(JSON.stringify({ id: t.id, createdBy: t.createdBy }));
}

async function workTicket(id: string): Promise<WorkTicket> {
  const t = await getTicket<WorkTicket>(id);
  if (!t || t.type !== 'work') throw new McpRejected(404, `作業チケット ${id} がない`);
  if (t.state !== 'approved') throw new McpRejected(409, `作業チケット ${id} は動いていない（${t.state}）`);
  return t;
}

async function runTests(args: any) {
  const t = await workTicket(args.ticket);
  const patch = await putRecord('ARTIFACT_BUCKET', 'patches', String(args.diff));
  const { buildId, resultKey } = await startRunner('test', { START_COMMIT: t.content.startCommit, PATCH_KEY: patch.key });
  await putBuildIndex({ ticketId: t.id, buildId, purpose: 'test', status: 'IN_PROGRESS', resultKey, at: nowIso() });
  const w = await waitBuild(buildId, 12 * 60_000);
  const r = await readResult(resultKey);
  await putBuildIndex({ ticketId: t.id, buildId, purpose: 'test', status: w.status, resultKey, at: nowIso() });
  if (!w.done) return text(JSON.stringify({ buildId, status: w.status, message: 'まだ終わっていない' }), true);
  return text(JSON.stringify({ buildId, status: w.status, passed: r?.passed ?? false, exitCode: r?.exitCode, command: r?.command, restored: r?.restored, tail: r?.tail ?? '' }));
}

async function putResult(caller: Caller, args: any) {
  const t = await workTicket(args.ticket);
  const diff = await putRecord('RECORD_BUCKET', 'diffs', String(args.diff));
  const report = await putRecord('RECORD_BUCKET', 'reports', String(args.report));
  t.result = { diffKey: diff.key, diffSha256: diff.sha256, reportKey: report.key, at: nowIso() };
  t.updatedAt = t.result.at;
  await putTicket(t, 'approved');
  return text(JSON.stringify({ ticket: t.id, diffSha256: diff.sha256, placedBy: caller.sub }));
}

async function callTool(event: HttpEvent, name: string, args: any) {
  const at = nowIso();
  const ticketId = String(args?.ticket ?? (args?.dry_run ? 'DRYRUN' : 'NEW'));
  const raw = event.headers[TOKEN_HEADER];
  const claims = raw ? (() => { try { return decodeJwt(raw); } catch { return undefined; } })() : undefined;
  try {
    const caller = await authorize(cfg, { headers: event.headers, tool: name, args: args ?? {} });
    await putCallRecord({ ticketId, tool: name, ok: true, iss: claims?.iss, sub: caller.sub, act: caller.act, scope: caller.scope, origin: caller.origin, dryRun: !!args?.dry_run, at });
    if (name === 'create_ticket') return await createTicket(caller, args);
    if (name === 'run_tests') return await runTests(args);
    return await putResult(caller, args);
  } catch (e) {
    if (!(e instanceof McpRejected)) throw e;
    // 拒んだ呼び出しも、受けたトークンの中身と理由を残す（署名を確かめられないトークンの中身は、参考の値）
    await putCallRecord({ ticketId, tool: name, ok: false, reason: e.message, iss: claims?.iss, sub: claims?.sub, at });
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
      return ok({ protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'gekko15', version: '0.4.0' } });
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
