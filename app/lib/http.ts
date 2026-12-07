// API Gateway（HTTP API、ペイロード 2.0）と Lambda の関数 URL の、要求と返事の形。
export interface HttpEvent {
  rawPath: string;
  routeKey?: string;
  requestContext: {
    http: { method: string; path: string };
    authorizer?: { jwt?: { claims: Record<string, string> } };
  };
  headers: Record<string, string | undefined>;
  pathParameters?: Record<string, string | undefined>;
  queryStringParameters?: Record<string, string | undefined>;
  body?: string;
  isBase64Encoded?: boolean;
}

export interface HttpResult {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

export const json = (statusCode: number, body: unknown): HttpResult => ({
  statusCode,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  body: JSON.stringify(body),
});

export function bodyOf(e: HttpEvent): any {
  if (!e.body) return {};
  const text = e.isBase64Encoded ? Buffer.from(e.body, 'base64').toString('utf8') : e.body;
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, '本文が JSON でない');
  }
}

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Cognito の JWT のオーソライザーが渡した利用者。グループは "[a b]" の形の文字列で届く。 */
export function userOf(e: HttpEvent): { user: string; groups: string[] } {
  const c = e.requestContext.authorizer?.jwt?.claims;
  if (!c?.username) throw new HttpError(401, 'ログインしていない');
  const raw = c['cognito:groups'] ?? '';
  const groups = raw.replace(/^\[|\]$/g, '').split(/[\s,]+/).filter(Boolean);
  return { user: c.username, groups };
}
