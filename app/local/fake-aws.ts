// 手元の通し（4c-1d）の、AWS の代わり。SDK のクライアントの send を差し替え、記録をメモリーに置く。
// 本物の Lambda の入口（functions/*.ts）とその部品（lib/*.ts）を、そのまま手元で動かすためのものである。
// DynamoDB は、lib/store.ts が使う式（条件、更新、キー）だけを解釈する。知らない式は、黙って通さずに例外にする。
// AWS には何も送らない。AWS の資格情報も読まない。
import { createHash } from 'node:crypto';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { SFNClient } from '@aws-sdk/client-sfn';
import { LambdaClient } from '@aws-sdk/client-lambda';
import { SSMClient } from '@aws-sdk/client-ssm';
import { BedrockAgentCoreClient } from '@aws-sdk/client-bedrock-agentcore';
import { CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';

type Item = Record<string, any>;
const clone = <T>(x: T): T => structuredClone(x);
const fail = (name: string, message: string) => Object.assign(new Error(message), { name });

// --- DynamoDB（1 つの表。キーは pk と sk） ---
export const table = new Map<string, Item>();
const keyOf = (k: Item, t = '') => `${t}\u0000${k.pk}\u0000${k.sk ?? ''}`;

interface Ctx { names?: Record<string, string>; values?: Record<string, any> }
const attr = (n: string, c: Ctx) => (n.startsWith('#') ? (c.names?.[n] ?? (() => { throw new Error(`知らない名前 ${n}`); })()) : n);
const val = (v: string, c: Ctx) => {
  if (!v.startsWith(':')) throw new Error(`値でない: ${v}`);
  if (!(v in (c.values ?? {}))) throw new Error(`知らない値 ${v}`);
  return c.values![v];
};

/** 条件の式（OR と AND、比較の = と <、attribute_exists、attribute_not_exists、begins_with）。括弧の入れ子は使っていない。 */
export function evalCondition(expr: string | undefined, item: Item | undefined, c: Ctx): boolean {
  if (!expr) return true;
  return expr.split(/\s+OR\s+/).some((conj) => conj.split(/\s+AND\s+/).every((term) => evalTerm(term.trim(), item ?? {}, c)));
}

function evalTerm(t: string, item: Item, c: Ctx): boolean {
  let m: RegExpExecArray | null;
  if ((m = /^attribute_exists\(([#\w]+)\)$/.exec(t))) return item[attr(m[1], c)] !== undefined;
  if ((m = /^attribute_not_exists\(([#\w]+)\)$/.exec(t))) return item[attr(m[1], c)] === undefined;
  if ((m = /^begins_with\(([#\w]+),\s*(:\w+)\)$/.exec(t))) return String(item[attr(m[1], c)] ?? '').startsWith(val(m[2], c));
  if ((m = /^([#\w]+)\s*(=|<|>)\s*(:\w+)$/.exec(t))) {
    const a = item[attr(m[1], c)];
    const b = val(m[3], c);
    if (a === undefined) return false;
    return m[2] === '=' ? JSON.stringify(a) === JSON.stringify(b) : m[2] === '<' ? a < b : a > b;
  }
  throw new Error(`解釈できない条件: ${t}`);
}

/** 括弧の外のカンマで分ける。 */
function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function evalValue(e: string, item: Item, c: Ctx): any {
  e = e.trim();
  let m: RegExpExecArray | null;
  if ((m = /^list_append\((.*)\)$/.exec(e))) {
    const [a, b] = splitTop(m[1]).map((x) => evalValue(x, item, c));
    return [...(a ?? []), ...(b ?? [])];
  }
  if ((m = /^if_not_exists\((.*)\)$/.exec(e))) {
    const [n, d] = splitTop(m[1]);
    const cur = item[attr(n, c)];
    return cur !== undefined ? cur : evalValue(d, item, c);
  }
  if (e.startsWith(':')) return clone(val(e, c));
  return item[attr(e, c)];
}

/** 更新の式（SET、ADD、REMOVE）。 */
export function applyUpdate(expr: string, item: Item, c: Ctx): void {
  const parts = expr.split(/\b(SET|ADD|REMOVE)\b/).map((x) => x.trim()).filter(Boolean);
  for (let i = 0; i < parts.length; i += 2) {
    const kw = parts[i];
    const body = parts[i + 1] ?? '';
    for (const clause of splitTop(body)) {
      if (kw === 'SET') {
        const eq = clause.indexOf('=');
        item[attr(clause.slice(0, eq).trim(), c)] = evalValue(clause.slice(eq + 1), item, c);
      } else if (kw === 'ADD') {
        const [n, v] = clause.split(/\s+/);
        const k = attr(n, c);
        item[k] = (item[k] ?? 0) + val(v, c);
      } else if (kw === 'REMOVE') {
        delete item[attr(clause, c)];
      } else throw new Error(`解釈できない更新: ${kw}`);
    }
  }
}

function queryItems(input: any, scan: boolean): Item[] {
  const c: Ctx = { names: input.ExpressionAttributeNames, values: input.ExpressionAttributeValues };
  let rows = [...table.entries()].filter(([k]) => k.startsWith(`${input.TableName}\u0000`)).map(([, v]) => v);
  if (!scan) {
    const m = /^pk = (:\w+)(?: AND begins_with\(sk, (:\w+)\))?$/.exec(input.KeyConditionExpression ?? '');
    if (!m) throw new Error(`解釈できないキーの条件: ${input.KeyConditionExpression}`);
    const pk = val(m[1], c);
    const prefix = m[2] ? val(m[2], c) : undefined;
    rows = rows.filter((r) => r.pk === pk && (prefix === undefined || String(r.sk ?? '').startsWith(prefix)));
    rows.sort((a, b) => String(a.sk).localeCompare(String(b.sk)));
    if (input.ScanIndexForward === false) rows.reverse();
  }
  if (input.FilterExpression) rows = rows.filter((r) => evalCondition(input.FilterExpression, r, c));
  if (input.Limit) rows = rows.slice(0, input.Limit);
  return rows.map(clone);
}

async function dynamo(cmd: any): Promise<any> {
  const name = cmd.constructor.name as string;
  const input = cmd.input;
  const c: Ctx = { names: input.ExpressionAttributeNames, values: input.ExpressionAttributeValues };
  const conditional = (item: Item | undefined) => {
    if (!evalCondition(input.ConditionExpression, item, c)) throw fail('ConditionalCheckFailedException', 'The conditional request failed');
  };
  switch (name) {
    case 'GetCommand':
      return { Item: clone(table.get(keyOf(input.Key, input.TableName))) };
    case 'PutCommand': {
      const k = keyOf(input.Item, input.TableName);
      conditional(table.get(k));
      table.set(k, clone(JSON.parse(JSON.stringify(input.Item))));
      return {};
    }
    case 'DeleteCommand': {
      const k = keyOf(input.Key, input.TableName);
      const old = table.get(k);
      conditional(old);
      table.delete(k);
      return input.ReturnValues === 'ALL_OLD' ? { Attributes: clone(old) } : {};
    }
    case 'UpdateCommand': {
      const k = keyOf(input.Key, input.TableName);
      const old = table.get(k);
      conditional(old);
      const item = clone(old ?? { ...input.Key });
      applyUpdate(input.UpdateExpression, item, c);
      table.set(k, JSON.parse(JSON.stringify(item)));
      return input.ReturnValues && input.ReturnValues !== 'NONE' ? { Attributes: clone(input.ReturnValues === 'ALL_OLD' ? old : item) } : {};
    }
    case 'QueryCommand':
      return { Items: queryItems(input, false) };
    case 'ScanCommand':
      return { Items: queryItems(input, true) };
    default:
      throw new Error(`手元の DynamoDB にない操作: ${name}`);
  }
}

// --- S3（記録と成果物のバケット） ---
export const objects = new Map<string, string>();
async function s3(cmd: any): Promise<any> {
  const name = cmd.constructor.name as string;
  const { Bucket, Key, Body } = cmd.input;
  if (name === 'PutObjectCommand') {
    objects.set(`${Bucket}/${Key}`, typeof Body === 'string' ? Body : Buffer.from(Body).toString('utf8'));
    return {};
  }
  if (name === 'GetObjectCommand') {
    const text = objects.get(`${Bucket}/${Key}`);
    if (text === undefined) throw fail('NoSuchKey', `${Key} がない`);
    return { Body: { transformToString: async () => text } };
  }
  throw new Error(`手元の S3 にない操作: ${name}`);
}

// --- 差し替える口。流れ、仕事の Lambda、AI は、通しのサーバー（local/server.ts）が渡す ---
export interface Hooks {
  startFlow(flow: string, input: any): Promise<void>;
  taskSuccess(token: string, output: any): Promise<void>;
  invokeLambda(fn: string, payload: any): void;
  invokeRuntime(arn: string, payload: any, accept: string, sessionId: string): Promise<{ contentType: string; response: AsyncIterable<Uint8Array> & { transformToString(): Promise<string> } }>;
  parameter(name: string): string | undefined;
}

/** 文字列の塊を、本物の応答の本体と同じ口（for await と transformToString）で返す。 */
export function body(chunks: AsyncIterable<string> | string[]): AsyncIterable<Uint8Array> & { transformToString(): Promise<string> } {
  const enc = new TextEncoder();
  const it = {
    async *[Symbol.asyncIterator]() {
      for await (const c of chunks as AsyncIterable<string>) yield enc.encode(c);
    },
    async transformToString() {
      let s = '';
      for await (const c of chunks as AsyncIterable<string>) s += c;
      return s;
    },
  };
  return it;
}

export function install(hooks: Hooks): void {
  const patch = (cls: any, fn: (cmd: any) => Promise<any>) => {
    cls.prototype.send = async function send(cmd: any) {
      return fn(cmd);
    };
  };
  patch(DynamoDBDocumentClient, dynamo);
  patch(S3Client, s3);
  patch(SFNClient, async (cmd) => {
    const n = cmd.constructor.name;
    if (n === 'StartExecutionCommand') {
      await hooks.startFlow(cmd.input.stateMachineArn, JSON.parse(cmd.input.input));
      return { executionArn: `local:${cmd.input.name}` };
    }
    if (n === 'SendTaskSuccessCommand') {
      await hooks.taskSuccess(cmd.input.taskToken, JSON.parse(cmd.input.output));
      return {};
    }
    throw new Error(`手元の Step Functions にない操作: ${n}`);
  });
  patch(LambdaClient, async (cmd) => {
    hooks.invokeLambda(cmd.input.FunctionName, JSON.parse(new TextDecoder().decode(cmd.input.Payload)));
    return { StatusCode: 202 };
  });
  patch(SSMClient, async (cmd) => {
    const v = hooks.parameter(cmd.input.Name);
    if (v === undefined) throw fail('ParameterNotFound', `${cmd.input.Name} がない`);
    return { Parameter: { Name: cmd.input.Name, Value: v } };
  });
  patch(BedrockAgentCoreClient, async (cmd) => {
    const n = cmd.constructor.name;
    if (n === 'StopRuntimeSessionCommand') return {};
    if (n !== 'InvokeAgentRuntimeCommand') throw new Error(`手元の AgentCore にない操作: ${n}`);
    const payload = JSON.parse(new TextDecoder().decode(cmd.input.payload));
    return hooks.invokeRuntime(cmd.input.agentRuntimeArn, payload, cmd.input.accept, cmd.input.runtimeSessionId);
  });
  // passkey を登録したら仮のパスワードを無効にする（R-95）。手元ではパスワードを持たないので、受けるだけにする
  patch(CognitoIdentityProviderClient, async () => ({}));
}

export const sha = (s: string) => createHash('sha1').update(s).digest('hex');
