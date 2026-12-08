// 人間のトークン（Cognito のアクセストークン）を、コードで確かめる（判断 27）。
// チャットの Lambda は関数 URL で受けるので、API Gateway のオーソライザーがない。代わりにここで、
// 発行元、期限、アクセストークンであること、passkey のクライアントのものであることを確かめる（R-94）。
import { jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';

export interface CognitoAuthConfig {
  issuer: string;
  /** passkey のクライアント。登録のクライアントのトークンは受けない。 */
  clientId: string;
  jwks: JWTVerifyGetKey;
}

export interface Human {
  user: string;
  groups: string[];
}

export class AuthRejected extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'AuthRejected';
  }
}

/** Authorization の見出しの Bearer のトークンを確かめ、利用者と役を返す。外れたら AuthRejected。 */
export async function verifyHuman(cfg: CognitoAuthConfig, authorization: string | undefined): Promise<Human & { token: string }> {
  const token = (authorization ?? '').replace(/^Bearer\s+/i, '').trim();
  if (!token) throw new AuthRejected('トークンがない');
  let c: JWTPayload & { token_use?: string; client_id?: string; username?: string; 'cognito:groups'?: string[] };
  try {
    c = (await jwtVerify(token, cfg.jwks, { issuer: cfg.issuer, requiredClaims: ['exp', 'sub'] })).payload as typeof c;
  } catch (e) {
    throw new AuthRejected(`トークンを確かめられない: ${(e as { code?: string }).code ?? (e as Error).name}`);
  }
  if (c.token_use !== 'access') throw new AuthRejected('アクセストークンでない');
  if (c.client_id !== cfg.clientId) throw new AuthRejected('passkey でログインしたトークンでない');
  if (!c.username) throw new AuthRejected('トークンに利用者の名前がない');
  return { user: c.username, groups: c['cognito:groups'] ?? [], token };
}
