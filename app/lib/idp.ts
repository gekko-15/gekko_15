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

/** ロールごとに出す scope。作業は、承認した作業チケットの中でだけ使う。 */
export const ROLE_SCOPES: Record<AgentRole, readonly string[]> = {
  work: ['work'],
  conversation: ['ticket:read', 'ticket:create', 'work:draft'],
  report: ['report:write'],
};

/** 人間の役（Cognito のグループ）ごとの権限。会話の AI は、この権限とロールの重なる部分で動く。 */
export const HUMAN_SCOPES: Record<string, readonly string[]> = {
  developer: ['ticket:read', 'ticket:create', 'ticket:withdraw', 'work:draft'],
  approver: ['ticket:read'],
  librarian: ['ticket:read', 'ticket:create'],
  auditor: ['ticket:read'],
};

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
 * 会話の AI のトークンの交換（RFC 8693）。人間のトークンを subject、JWT-SVID を actor にし、
 * sub が人間、act がエージェント、scope が人間の権限とロールの重なる部分のトークンを出す（R-76、U8）。
 */
export async function exchangeConversation(cfg: IdpConfig, input: { subjectToken: string; actorToken: string }): Promise<string> {
  const human = await verifyOrReject<JWTPayload & { token_use?: string; client_id?: string; 'cognito:groups'?: string[]; username?: string }>(
    input.subjectToken, cfg.human.jwks, { issuer: cfg.human.issuer }, '人間のトークン',
  );
  if (human.token_use !== 'access' || human.client_id !== cfg.human.clientId) throw new IdpRejected('人間のアクセストークンでない');
  const agent = await verifySvid(cfg, input.actorToken);
  if (agent.role !== 'conversation') throw new IdpRejected('会話のロールのエージェントでない');

  const granted = new Set((human['cognito:groups'] ?? []).flatMap((g) => HUMAN_SCOPES[g] ?? []));
  const scope = ROLE_SCOPES.conversation.filter((s) => granted.has(s));
  if (!scope.length) throw new IdpRejected('人間の権限とエージェントのロールに重なる部分がない');
  const user = human.username ?? human.sub!;
  return sign(cfg, { sub: user, act: { sub: agent.spiffeId }, scope: scope.join(' '), gekko_origin: { user } }, cfg.mcpAudience);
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
