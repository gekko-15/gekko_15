// passkey でのログイン（Cognito のカスタムの認証）。署名の passkey と同じ、アプリが登録した passkey を使う。
// アプリのクライアントは 2 つある。passkey のクライアントはカスタムの認証だけを許し、そのトークンは passkey を
// 確かめた後にしか出ない。登録のクライアント（管理されたログインとパスワード）のトークンは、passkey の登録にしか使えない。
// トークンには認証の方法の項目がないので、トークンを出したクライアント（client_id）で見分ける。
// Cognito の 4 つのトリガーの判定をここに置き、AWS を呼ぶ部分（公開鍵の引き当て）は呼ぶ側から渡す。
//   Pre authentication: passkey を持つ人の、登録のクライアントでのログイン（パスワード）を拒む。
//   Define: passkey のクライアントからでなければ打ち切る。答えが正しければトークンを出す。誤りが MAX_TRIES 回で打ち切る。
//   Create: 乱数の challenge と、その人の資格情報の ID を返す。
//   Verify: assertion を、登録した公開鍵、challenge、origin、RP ID で確かめる（lib/signature.ts と同じ判定）。
// ログインの challenge は Cognito のセッションごとの乱数で、署名の challenge（対象のハッシュ）とは混ざらない。
import { randomBytes, type JsonWebKey } from 'node:crypto';
import { verifyAssertion, type Assertion } from './signature.ts';

export const CHALLENGE = 'CUSTOM_CHALLENGE';
export const MAX_TRIES = 3;

export interface ChallengeResult {
  challengeName: string;
  challengeResult: boolean;
  challengeMetadata?: string;
}

export interface DefineDecision {
  challengeName?: string;
  issueTokens: boolean;
  failAuthentication: boolean;
}

/** これまでの challenge の結果から、次を決める。passkey のクライアントからでないか、passkey の challenge 以外が混ざれば打ち切る。 */
export function defineNext(session: ChallengeResult[], userNotFound: boolean, fromPasskeyClient: boolean): DefineDecision {
  const fail = { issueTokens: false, failAuthentication: true };
  if (!fromPasskeyClient) return fail;
  if (session.some((s) => s.challengeName !== CHALLENGE)) return fail;
  const last = session.at(-1);
  if (last?.challengeResult === true && !userNotFound) return { issueTokens: true, failAuthentication: false };
  if (session.length >= MAX_TRIES) return fail;
  return { challengeName: CHALLENGE, issueTokens: false, failAuthentication: false };
}

/** challenge を作る。公開の値は画面に渡り、非公開の値は Verify にだけ渡る。 */
export function createChallenge(credentialIds: string[]) {
  const challenge = randomBytes(32).toString('base64url');
  return {
    publicChallengeParameters: { challenge, credentialIds: JSON.stringify(credentialIds) },
    privateChallengeParameters: { challenge },
    challengeMetadata: 'PASSKEY',
  };
}

/** 画面が送る答え。assertion の値はどれも base64url。 */
export interface LoginAnswer extends Assertion {
  credentialId: string;
}

export interface VerifyContext {
  rpId: string;
  origin: string;
  /** 登録した passkey の公開鍵。なければ undefined。 */
  publicKeyOf(user: string, credentialId: string): Promise<JsonWebKey | undefined>;
}

/** 答えを確かめる。理由を返し、通れば null。 */
export async function verifyLogin(user: string, expectedChallenge: string | undefined, answer: string, ctx: VerifyContext): Promise<string | null> {
  if (!expectedChallenge) return 'challenge がない';
  let a: Partial<LoginAnswer>;
  try {
    a = JSON.parse(answer);
  } catch {
    return '答えを読めない';
  }
  if (typeof a.credentialId !== 'string' || typeof a.clientDataJSON !== 'string' || typeof a.authenticatorData !== 'string' || typeof a.signature !== 'string') {
    return '答えの形が違う';
  }
  const publicKey = await ctx.publicKeyOf(user, a.credentialId);
  if (!publicKey) return '登録した passkey でない';
  const bad = verifyAssertion(
    { clientDataJSON: a.clientDataJSON, authenticatorData: a.authenticatorData, signature: a.signature },
    { publicKey, challenge: expectedChallenge, origin: ctx.origin, rpId: ctx.rpId },
  );
  return bad;
}

/** 認証の前（Pre authentication）。拒むなら理由を返す。passkey を持つ人は、passkey のクライアントでしかログインできない。 */
export function preAuthRefusal(fromPasskeyClient: boolean, activePasskeys: number): string | null {
  if (fromPasskeyClient || activePasskeys === 0) return null;
  return 'passkey を登録した人は、パスワードでログインできない。画面の「passkey でログイン」を使う';
}

/** passkey は 1 人 1 つ。有効な passkey がある人の登録を拒む。作り直すときは、管理者のリセットで失効させてから登録する。 */
export function registrationRefusal(activePasskeys: number): string | null {
  return activePasskeys === 0 ? null : 'passkey は 1 人 1 つ。作り直すときは、管理者にリセットを頼む';
}

/**
 * 登録のクライアントのトークン（passkey を確かめていない人）で、アプリの API に許す操作。拒むなら理由を返す。
 * 許すのは、自分の情報の読み取りと、有効な passkey が 0 件のときの登録だけ。
 */
export function enrollmentRefusal(method: string, path: string, activePasskeys: number): string | null {
  if (method === 'GET' && path === '/me') return null;
  if (method === 'POST' && (path === '/passkeys/options' || path === '/passkeys')) return registrationRefusal(activePasskeys);
  return 'passkey を登録し、passkey でログインしてから使う';
}

/**
 * 初めの passkey を登録した後に入れる、誰も知らないパスワード。管理者が渡した仮のパスワードを、登録の直後に使えなくする。
 * 乱数の後ろに、ユーザープールの既定の決まり（大文字、小文字、数字、記号）を満たす 4 文字を足す。値はどこにも残さない。
 */
export function unusablePassword(): string {
  return `${randomBytes(48).toString('base64url')}Aa1!`;
}
