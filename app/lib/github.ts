// GitHub App のインストールのトークンと、Git Data API の呼び出し（事実 6-7）。
// 鍵は SSM の /gekko15/github/{writer,merger}/ にあり、それぞれの Lambda のロールだけが読める。
// 鍵とトークンは、ログにも返り値にも出さない。
import crypto from 'node:crypto';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';

export type AppRole = 'writer' | 'merger';
const ssm = new SSMClient({});

async function param(name: string, decrypt: boolean): Promise<string> {
  const r = await ssm.send(new GetParameterCommand({ Name: name, WithDecryption: decrypt }));
  return r.Parameter!.Value!;
}

export interface GitHubClient {
  call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }>;
  must(method: string, path: string, body?: unknown): Promise<any>;
}

/** App の鍵で JWT を作り、リポジトリのインストールのトークンを得る。 */
export async function appClient(role: AppRole, repo: string): Promise<GitHubClient> {
  const appId = await param(`/gekko15/github/${role}/app-id`, false);
  const key = await param(`/gekko15/github/${role}/private-key`, true);
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iat: now - 60, exp: now + 540, iss: appId })}`;
  const jwt = `${head}.${crypto.sign('sha256', Buffer.from(head), key).toString('base64url')}`;
  const asApp = client(jwt);
  const inst = await asApp.must('GET', `/repos/${repo}/installation`);
  const token = (await asApp.must('POST', `/app/installations/${inst.id}/access_tokens`)).token as string;
  return client(token);
}

function client(token: string): GitHubClient {
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`https://api.github.com${path}`, {
      method,
      headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', authorization: `Bearer ${token}`, 'user-agent': 'gekko15' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: r.status === 204 ? null : await r.json().catch(() => null) };
  };
  return {
    call,
    async must(method, path, body) {
      const r = await call(method, path, body);
      if (r.status >= 300) throw new Error(`GitHub ${method} ${path}: ${r.status} ${r.body?.message ?? ''}`);
      return r.body;
    },
  };
}

/** 公開のリポジトリを、認証なしで読む（段階 4。非公開のリポジトリの読み取りの App は段階 5）。 */
export async function publicGet(path: string): Promise<any> {
  const r = await fetch(`https://api.github.com${path}`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'gekko15' } });
  if (!r.ok) throw new Error(`GitHub GET ${path}: ${r.status}`);
  return r.json();
}
