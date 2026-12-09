// gekko の IdP の判定（設計書 1 節、R-73、R-74、R-76、R-77）。
// エージェントは、箱の外のランチャーが取った JWT-SVID で自分を証明する。IdP は、デプロイで登録したロールを
// scope に入れたトークンを出す。承認の妥当性は判定せず、署名を確かめるサービスが書いた記録を読むだけにする。
import { jwtVerify, SignJWT, decodeProtectedHeader, type JWTPayload, type JWTVerifyGetKey, type CryptoKey } from 'jose';

export type AgentRole = 'work' | 'conversation' | 'report';

/** エージェントとロールの対応。持ち主のデプロイでだけ登録する（R-78）。 */
export interface AgentRegistration {
  spiffeId: string;
  agent: string;
  role: AgentRole;
}

/** チャットの場面（判断 27、R-109）。場面は、チャットの Lambda が話題とチケットと役から決め、IdP が記録で確かめ直す。 */
export type Scene = 'conversation' | 'draft' | 'plan' | 'ask';

/** 場面ごとに AI に許す操作。書き込みのツールは、MCP サーバーがこの scope で絞る。 */
export const SCENE_SCOPES: Record<Scene, readonly string[]> = {
  conversation: ['ticket:read', 'card', 'change:draft'], // 課題を話す: カードを出す、変更チケットの下書きを作る
  draft: ['ticket:read', 'card', 'draft:edit'], // 変更チケットの下書きを詰める: 下書きを書き直す。起票はできない
  plan: ['ticket:read', 'card', 'plan:edit'], // 作業チケットの計画を詰める: 提出の前の計画を書き直す
  ask: ['ticket:read'], // チケットについて尋ねる（承認者など）: 書き換えられない
};

/** ロールごとに出す scope。作業は、承認した作業チケットの中でだけ使う。会話は、場面の scope のどれか。 */
export const ROLE_SCOPES: Record<AgentRole, readonly string[]> = {
  work: ['work'],
  conversation: [...new Set(Object.values(SCENE_SCOPES).flat())],
  report: ['plan:write', 'bundles:write'],
};

/** AI の仕事の種類ごとの scope（判断 25）。報告のエージェントは、仕事の種類に合うツールでだけ書く。 */
export const JOB_SCOPES: Record<string, readonly string[]> = {
  plan: ['plan:write'],
  bundles: ['bundles:write'],
};

/** 人間の役（Cognito のグループ）ごとの権限。会話の AI は、この権限と場面とロールの重なる部分で動く。 */
export const HUMAN_SCOPES: Record<string, readonly string[]> = {
  developer: ['ticket:read', 'card', 'change:draft', 'draft:edit', 'plan:edit'],
  approver: ['ticket:read'],
  librarian: ['ticket:read', 'card'],
  auditor: ['ticket:read'],
};

/** IdP が仕事のトークンを出すのに読む、仕事の部分。 */
export interface JobFacts {
  id: string;
  kind: string;
  target: string;
  requester: string;
  status: string;
}

/** IdP が場面を確かめるのに読む、チケットの部分。 */
export interface TicketFacts {
  type: 'change' | 'work' | 'merge' | 'release';
  state: string;
  createdBy: string;
}

/** 署名を確かめるサービスが書いた承認の記録のうち、IdP が読む部分。 */
export interface ApprovalRecord {
  id: string;
  /** IdP がトークンを出すのは作業の承認だけ。マージとリリースの承認は、流れの記録として同じ形で置く。 */
  kind: 'work' | 'merge' | 'release';
  status: 'approved' | 'revoked';
  ticket: string;
  startCommit: string;
  submitter: string;
  approver: string;
}

export interface GekkoOrigin {
  user: string;
  /** チャットの場面と、チケットのチャットならそのチケット。MCP サーバーは、書き込みの対象をこれと突き合わせる。 */
  scene?: Scene;
  /** AI の仕事のトークンなら、その仕事の ID。依頼した人は user に入る。 */
  job?: string;
  approval?: string;
  ticket?: string;
  start_commit?: string;
}

export interface GekkoClaims extends JWTPayload {
  scope: string;
  act?: { sub: string };
  gekko_origin: GekkoOrigin;
}

export interface IdpConfig {
  issuer: string;
  signingKey: CryptoKey;
  keyId: string;
  /** 自分の公開鍵。先のサービス宛ての交換で、受け取ったトークンを確かめる。 */
  ownJwks: JWTVerifyGetKey;
  svid: { jwks: JWTVerifyGetKey; issuer: string; audience: string };
  human: { jwks: JWTVerifyGetKey; issuer: string; clientId: string };
  registry: readonly AgentRegistration[];
  getApproval(id: string): Promise<ApprovalRecord | undefined>;
  /** チャットの場面を確かめるのに、チケットの記録を読む。 */
  getTicket(id: string): Promise<TicketFacts | undefined>;
  /** 仕事のトークンを出すのに、仕事の記録を読む。 */
  getJob(id: string): Promise<JobFacts | undefined>;
  /** MCP サーバーのオーディエンス。エージェントに出すトークンの宛先。 */
  mcpAudience: string;
  ttlSeconds?: number;
}

export class IdpRejected extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'IdpRejected';
  }
}

const SPIFFE = /^spiffe:\/\/[^/]+\/.+/;

async function verifyOrReject<T extends JWTPayload>(token: string, jwks: JWTVerifyGetKey, opts: Parameters<typeof jwtVerify>[2], what: string): Promise<T> {
  try {
    const { payload } = await jwtVerify(token, jwks, { ...opts, requiredClaims: ['exp', 'sub'] });
    return payload as T;
  } catch (e) {
    throw new IdpRejected(`${what}を確かめられない: ${(e as { code?: string }).code ?? (e as Error).name}`);
  }
}

/** JWT-SVID を確かめ、登録したエージェントを返す。署名、iss、aud、exp、sub のどれかが外れたら拒む。 */
export async function verifySvid(cfg: IdpConfig, token: string): Promise<AgentRegistration> {
  const payload = await verifyOrReject(token, cfg.svid.jwks, { issuer: cfg.svid.issuer, audience: cfg.svid.audience }, 'JWT-SVID ');
  const sub = payload.sub ?? '';
  if (!SPIFFE.test(sub)) throw new IdpRejected('JWT-SVID でない（sub が SPIFFE ID でない）');
  const reg = cfg.registry.find((r) => r.spiffeId === sub);
  if (!reg) throw new IdpRejected('登録のないエージェントである');
  return reg;
}

async function sign(cfg: IdpConfig, claims: Omit<GekkoClaims, 'iss' | 'iat' | 'exp'>, audience: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'ES256', kid: cfg.keyId, typ: 'at+jwt' })
    .setIssuer(cfg.issuer)
    .setAudience(audience)
    .setIssuedAt(now)
    .setExpirationTime(now + (cfg.ttlSeconds ?? 3600))
    .sign(cfg.signingKey);
}

/**
 * バックグラウンドの作業のエージェントにトークンを出す。人間のトークンは交換しない。
 * 署名済みの作業の承認があるときだけ出し、トークンに作業チケットと出発のコミットを入れる（R-74）。
 */
export async function issueWorkToken(cfg: IdpConfig, input: { svid: string; approvalId: string }): Promise<string> {
  const agent = await verifySvid(cfg, input.svid);
  if (agent.role !== 'work') throw new IdpRejected('作業のロールのエージェントでない');
  const approval = await cfg.getApproval(input.approvalId);
  if (!approval || approval.kind !== 'work') throw new IdpRejected('作業の承認の記録がない');
  if (approval.status !== 'approved') throw new IdpRejected('作業の承認が有効でない');
  return sign(
    cfg,
    {
      sub: agent.spiffeId,
      scope: ROLE_SCOPES.work.join(' '),
      gekko_origin: { user: approval.approver, approval: approval.id, ticket: approval.ticket, start_commit: approval.startCommit },
    },
    cfg.mcpAudience,
  );
}

/**
 * AI の仕事のトークンを出す（判断 25）。報告のエージェントが JWT-SVID と仕事の ID を出し、
 * 仕事が記録にあって動いている状態のときだけ、システムとしてのトークンを出す。人間のトークンは交換しない。
 * sub はエージェント。依頼した人、仕事、対象のチケットは gekko_origin に入れる。scope は仕事の種類で決まる。
 */
export async function issueJobToken(cfg: IdpConfig, input: { svid: string; jobId: string }): Promise<string> {
  const agent = await verifySvid(cfg, input.svid);
  if (agent.role !== 'report') throw new IdpRejected('報告のロールのエージェントでない');
  const job = await cfg.getJob(input.jobId);
  if (!job) throw new IdpRejected('仕事の記録がない');
  if (job.status !== 'running') throw new IdpRejected(`仕事が動いていない（${job.status}）`);
  const scope = (JOB_SCOPES[job.kind] ?? []).filter((s) => ROLE_SCOPES.report.includes(s));
  if (!scope.length) throw new IdpRejected(`知らない仕事の種類: ${job.kind}`);
  const origin: GekkoOrigin = { user: job.requester, job: job.id, ...(job.target !== 'repo' ? { ticket: job.target } : {}) };
  return sign(cfg, { sub: agent.spiffeId, scope: scope.join(' '), gekko_origin: origin }, cfg.mcpAudience);
}

/** 場面とチケットの組が、話している人に許されるかを記録で確かめる。 */
async function checkScene(cfg: IdpConfig, user: string, scene: string, ticket: string | undefined): Promise<Scene> {
  if (!(scene in SCENE_SCOPES)) throw new IdpRejected(`知らない場面: ${scene}`);
  const s = scene as Scene;
  if (s === 'conversation') {
    if (ticket) throw new IdpRejected('全体の会話の場面に、チケットは付かない');
    return s;
  }
  if (!ticket) throw new IdpRejected(`場面 ${s} には、チケットが要る`);
  const t = await cfg.getTicket(ticket);
  if (!t) throw new IdpRejected(`チケット ${ticket} がない`);
  if (s === 'draft' && !(t.type === 'change' && t.createdBy === user && (t.state === 'draft' || t.state === 'open'))) {
    throw new IdpRejected('下書きを詰める場面は、自分の変更チケットだけ');
  }
  if (s === 'plan' && !(t.type === 'work' && t.createdBy === user && t.state === 'draft')) {
    throw new IdpRejected('計画を詰める場面は、自分の提出の前の作業チケットだけ');
  }
  return s;
}

/**
 * 会話の AI のトークンの交換（RFC 8693）。人間のトークンを subject、JWT-SVID を actor にし、
 * sub が人間、act がエージェント、scope が「人間の権限 ∩ 場面 ∩ ロール」のトークンを出す（R-76、R-109、U8）。
 */
export async function exchangeConversation(cfg: IdpConfig, input: { subjectToken: string; actorToken: string; scene: string; ticket?: string }): Promise<string> {
  const human = await verifyOrReject<JWTPayload & { token_use?: string; client_id?: string; 'cognito:groups'?: string[]; username?: string }>(
    input.subjectToken, cfg.human.jwks, { issuer: cfg.human.issuer }, '人間のトークン',
  );
  if (human.token_use !== 'access' || human.client_id !== cfg.human.clientId) throw new IdpRejected('人間のアクセストークンでない');
  const agent = await verifySvid(cfg, input.actorToken);
  if (agent.role !== 'conversation') throw new IdpRejected('会話のロールのエージェントでない');
  const user = human.username ?? human.sub!;
  const scene = await checkScene(cfg, user, input.scene, input.ticket || undefined);

  const granted = new Set((human['cognito:groups'] ?? []).flatMap((g) => HUMAN_SCOPES[g] ?? []));
  const scope = SCENE_SCOPES[scene].filter((s) => granted.has(s) && ROLE_SCOPES.conversation.includes(s));
  if (!scope.length) throw new IdpRejected('人間の権限と場面とエージェントのロールに重なる部分がない');
  const origin: GekkoOrigin = { user, scene, ...(input.ticket ? { ticket: input.ticket } : {}) };
  return sign(cfg, { sub: user, act: { sub: agent.spiffeId }, scope: scope.join(' '), gekko_origin: origin }, cfg.mcpAudience);
}

/**
 * MCP サーバーから先のサービスへの交換。オーディエンスを変え、範囲を狭め、sub、act、起点を引き継ぐ（R-77）。
 * 広げる要求は拒む。gekko_origin は書き換えずに写す。
 */
export async function exchangeDownstream(cfg: IdpConfig, input: { subjectToken: string; audience: string; scope: readonly string[] }): Promise<string> {
  const header = decodeProtectedHeader(input.subjectToken);
  if (header.kid !== cfg.keyId) throw new IdpRejected('gekko の IdP が出したトークンでない');
  const t = await verifyOrReject<GekkoClaims>(input.subjectToken, cfg.ownJwks, { issuer: cfg.issuer, audience: cfg.mcpAudience }, 'gekko のトークン');
  const have = new Set(t.scope.split(' '));
  const wider = input.scope.filter((s) => !have.has(s));
  if (wider.length || !input.scope.length) throw new IdpRejected('元のトークンより広い範囲は出せない');
  return sign(cfg, { sub: t.sub, ...(t.act ? { act: t.act } : {}), scope: input.scope.join(' '), gekko_origin: t.gekko_origin }, input.audience);
}
