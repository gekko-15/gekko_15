// MCP サーバーがツールを実行する前の確かめ（設計書 1 節、R-72、R-75、R-82）。
// トークンは見出し x-gekko-token からだけ読む。Box のゲートウェイの経路では Authorization が外れるためである（事実 6-3）。
import { jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { ApprovalRecord, GekkoClaims, JobFacts } from './idp.ts';
import { assertNoInferenceToken } from './secret-guard.ts';

export const TOKEN_HEADER = 'x-gekko-token';

/**
 * ツールごとに要る scope と、何に結びつくか（R-109）。
 * boundToApproval: 引数の作業チケットと出発のコミットが、トークンと承認の記録の両方と一致すること。
 * boundToTicket: 引数のチケットが、トークンの場面のチケット（gekko_origin.ticket）と一致すること。
 * job: AI の仕事のツール。トークンの仕事が記録で動いていて、種類が合い、引数のチケットが仕事の対象と一致すること（判断 25）。
 */
export const TOOLS = {
  propose_choices: { scope: 'card', boundToApproval: false, boundToTicket: false, job: false, writes: true },
  draft_change: { scope: 'change:draft', boundToApproval: false, boundToTicket: false, job: false, writes: true },
  update_draft: { scope: 'draft:edit', boundToApproval: false, boundToTicket: true, job: false, writes: true },
  update_plan_draft: { scope: 'plan:edit', boundToApproval: false, boundToTicket: true, job: false, writes: true },
  put_plan_draft: { scope: 'plan:write', boundToApproval: false, boundToTicket: false, job: 'plan', writes: true },
  put_bundles: { scope: 'bundles:write', boundToApproval: false, boundToTicket: false, job: 'bundles', writes: true },
  run_tests: { scope: 'work', boundToApproval: true, boundToTicket: false, job: false, writes: false },
  put_result: { scope: 'work', boundToApproval: true, boundToTicket: false, job: false, writes: true },
} as const;
export type ToolName = keyof typeof TOOLS;

export interface McpAuthConfig {
  issuer: string;
  audience: string;
  jwks: JWTVerifyGetKey;
  getApproval(id: string): Promise<ApprovalRecord | undefined>;
  getJob(id: string): Promise<JobFacts | undefined>;
}

export interface Caller {
  sub: string;
  act?: string;
  scope: string[];
  origin: GekkoClaims['gekko_origin'];
}

export class McpRejected extends Error {
  readonly status: number;
  constructor(status: number, reason: string) {
    super(reason);
    this.name = 'McpRejected';
    this.status = status;
  }
}

function header(headers: Record<string, string | undefined>, name: string): string | undefined {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key ? headers[key] : undefined;
}

const SPIFFE = /^spiffe:\/\//;

/**
 * 呼び出しを確かめ、呼び出した主体を返す。外れたら McpRejected を投げる。
 * - iss が gekko の IdP、aud が MCP サーバーでない（人間のトークンを含む）なら拒む。
 * - AI のエージェントとして発行されていない（sub か act が SPIFFE ID でない）なら拒む。
 * - 作業のツールでは、引数の作業チケットと出発のコミットが、トークンと承認の記録の両方と一致しなければ拒む。
 * - チケットのチャットのツールでは、引数のチケットがトークンの場面のチケットと違えば拒む。
 * - AI の仕事のツールでは、仕事が動いていないか、種類か対象が違えば拒む。
 * - 書き込むツールでは、推論のトークンの形の文字列を含む引数を拒む。
 */
export async function authorize(
  cfg: McpAuthConfig,
  req: { headers: Record<string, string | undefined>; tool: string; args: Record<string, unknown> },
): Promise<Caller> {
  const tool = TOOLS[req.tool as ToolName];
  if (!tool) throw new McpRejected(404, `知らないツール: ${req.tool}`);
  const token = header(req.headers, TOKEN_HEADER);
  if (!token) throw new McpRejected(401, `${TOKEN_HEADER} の見出しがない`);

  let claims: GekkoClaims;
  try {
    claims = (await jwtVerify(token, cfg.jwks, { issuer: cfg.issuer, audience: cfg.audience, requiredClaims: ['exp', 'sub'] })).payload as GekkoClaims;
  } catch (e) {
    throw new McpRejected(401, `トークンを確かめられない: ${(e as { code?: string }).code ?? (e as Error).name}`);
  }
  const agentId = claims.act?.sub ?? claims.sub;
  if (!agentId || !SPIFFE.test(agentId)) throw new McpRejected(403, 'AI のエージェントとして発行されたトークンでない');
  const scope = (claims.scope ?? '').split(' ').filter(Boolean);
  if (!scope.includes(tool.scope)) throw new McpRejected(403, `scope に ${tool.scope} がない`);

  const origin = claims.gekko_origin;
  if (tool.boundToApproval) {
    if (!origin?.approval || !origin.ticket || !origin.start_commit) throw new McpRejected(403, 'トークンに承認の起点がない');
    if (req.args.ticket !== origin.ticket || req.args.startCommit !== origin.start_commit) {
      throw new McpRejected(403, '作業チケットか出発のコミットが、トークンのものと違う');
    }
    const approval = await cfg.getApproval(origin.approval);
    if (!approval || approval.status !== 'approved' || approval.ticket !== origin.ticket || approval.startCommit !== origin.start_commit) {
      throw new McpRejected(403, '作業チケットか出発のコミットが、承認したものと違う');
    }
  }
  if (tool.boundToTicket && (!origin?.ticket || req.args.ticket !== origin.ticket)) {
    throw new McpRejected(403, 'チケットが、このチャットのチケットと違う');
  }
  if (tool.job) {
    if (!origin?.job) throw new McpRejected(403, 'トークンに仕事の起点がない');
    const job = await cfg.getJob(origin.job);
    if (!job || job.status !== 'running') throw new McpRejected(403, '仕事が動いていない');
    if (job.kind !== tool.job) throw new McpRejected(403, `仕事の種類（${job.kind}）では、このツールを使えない`);
    if (job.target !== 'repo' && req.args.ticket !== job.target) throw new McpRejected(403, 'チケットが、仕事の対象と違う');
  }
  if (tool.writes) {
    try {
      assertNoInferenceToken(req.args);
    } catch (e) {
      throw new McpRejected(400, (e as Error).message);
    }
  }
  return { sub: claims.sub!, act: claims.act?.sub, scope, origin };
}
