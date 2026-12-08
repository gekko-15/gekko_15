// 記録の索引（DynamoDB）と本体（S3）。本体は中身のハッシュの名前で置き、索引はその名前とハッシュを持つ（判断 8）。
// 1 つのテーブルに、キーの接頭辞で種類を分けて置く。承認を待つ流れのタスクトークンだけは別のテーブルに置き、
// 署名を確かめるサービスにだけ読ませる（判断 19、R-87）。
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, ScanCommand, UpdateCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { JsonWebKey } from 'node:crypto';
import { canonicalJson, sha256Hex } from './hash.ts';
import type { ApprovalRecord } from './idp.ts';
import type { AiJob, BuildIndex, Bundle, Choice, JobStatus, Series, SignatureIndex, Ticket, TicketQuestion } from './model.ts';

const env = (name: string) => {
  const v = process.env[name];
  if (!v) throw new Error(`環境変数 ${name} がない`);
  return v;
};

let doc: DynamoDBDocumentClient | undefined;
const db = () => (doc ??= DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } }));
let s3c: S3Client | undefined;
export const s3 = () => (s3c ??= new S3Client({}));

const T = () => env('TABLE_NAME');

// --- チケット ---
export async function nextTicketId(type: Ticket['type']): Promise<string> {
  const r = await db().send(new UpdateCommand({
    TableName: T(), Key: { pk: 'COUNTER', sk: 'TICKET' },
    UpdateExpression: 'ADD n :one', ExpressionAttributeValues: { ':one': 1 }, ReturnValues: 'UPDATED_NEW',
  }));
  const prefix = { change: 'C', work: 'W', merge: 'M', release: 'R' }[type];
  return `${prefix}-${r.Attributes!.n}`;
}

export async function getTicket<T extends Ticket = Ticket>(id: string): Promise<T | undefined> {
  const r = await db().send(new GetCommand({ TableName: T(), Key: { pk: `T#${id}`, sk: 'META' }, ConsistentRead: true }));
  if (!r.Item) return undefined;
  const { pk: _pk, sk: _sk, ...t } = r.Item;
  return t as T;
}

/** チケットを書く。expectState を渡すと、今の状態がそれと同じときだけ書く（取得が古いまま押した操作を断る）。 */
export async function putTicket(t: Ticket, expectState?: Ticket['state'] | 'new'): Promise<void> {
  const cond = expectState === 'new'
    ? { ConditionExpression: 'attribute_not_exists(pk)' }
    : expectState
      ? { ConditionExpression: '#s = :s', ExpressionAttributeNames: { '#s': 'state' }, ExpressionAttributeValues: { ':s': expectState } }
      : {};
  await db().send(new PutCommand({ TableName: T(), Item: { pk: `T#${t.id}`, sk: 'META', ...t }, ...cond }));
}

export async function listTickets(): Promise<Ticket[]> {
  const out: Ticket[] = [];
  let ExclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const r = await db().send(new ScanCommand({ TableName: T(), FilterExpression: 'sk = :m AND begins_with(pk, :t)', ExpressionAttributeValues: { ':m': 'META', ':t': 'T#' }, ExclusiveStartKey }));
    for (const { pk: _pk, sk: _sk, ...t } of r.Items ?? []) out.push(t as Ticket);
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

// --- 署名の索引とビルドの索引（チケットの下に置く） ---
export async function listSignatures(ticketId: string): Promise<SignatureIndex[]> {
  const r = await db().send(new QueryCommand({ TableName: T(), KeyConditionExpression: 'pk = :p AND begins_with(sk, :s)', ExpressionAttributeValues: { ':p': `T#${ticketId}`, ':s': 'SIG#' }, ConsistentRead: true }));
  return (r.Items ?? []).map(({ pk: _pk, sk: _sk, ...s }) => s as SignatureIndex);
}

export async function putSignatureIndex(s: SignatureIndex): Promise<void> {
  await db().send(new PutCommand({ TableName: T(), Item: { pk: `T#${s.ticketId}`, sk: `SIG#${String(s.seq).padStart(6, '0')}`, ...s }, ConditionExpression: 'attribute_not_exists(pk)' }));
}

export async function listBuilds(ticketId: string): Promise<BuildIndex[]> {
  const r = await db().send(new QueryCommand({ TableName: T(), KeyConditionExpression: 'pk = :p AND begins_with(sk, :s)', ExpressionAttributeValues: { ':p': `T#${ticketId}`, ':s': 'BUILD#' } }));
  return (r.Items ?? []).map(({ pk: _pk, sk: _sk, ...b }) => b as BuildIndex);
}

export async function putBuildIndex(b: BuildIndex): Promise<void> {
  await db().send(new PutCommand({ TableName: T(), Item: { pk: `T#${b.ticketId}`, sk: `BUILD#${b.buildId}`, ...b } }));
}

// --- 承認（IdP と MCP サーバーが読む） ---
export async function getApproval(id: string): Promise<ApprovalRecord | undefined> {
  const r = await db().send(new GetCommand({ TableName: T(), Key: { pk: `APV#${id}`, sk: 'META' }, ConsistentRead: true }));
  if (!r.Item) return undefined;
  const { pk: _pk, sk: _sk, ...a } = r.Item;
  return a as ApprovalRecord;
}

export async function putApproval(a: ApprovalRecord): Promise<void> {
  await db().send(new PutCommand({ TableName: T(), Item: { pk: `APV#${a.id}`, sk: 'META', ...a }, ConditionExpression: 'attribute_not_exists(pk)' }));
}

// --- 系列 ---
export async function getSeries(id: string): Promise<Series | undefined> {
  const r = await db().send(new GetCommand({ TableName: T(), Key: { pk: `S#${id}`, sk: 'META' }, ConsistentRead: true }));
  if (!r.Item) return undefined;
  const { pk: _pk, sk: _sk, ...s } = r.Item;
  return s as Series;
}

export async function putSeries(s: Series): Promise<void> {
  await db().send(new PutCommand({ TableName: T(), Item: { pk: `S#${s.id}`, sk: 'META', ...s } }));
}

// --- passkey（アプリが登録し、署名とログインに使う） ---
// 端末をなくしたときは、記録を消さずに失効の印（revokedAt）を付ける。失効した passkey は、ログインと新しい署名に
// 使えない。監査は過去の署名を記録の公開鍵で確かめ直すので、includeRevoked で失効したものも引く。
export async function getPasskey(user: string, credentialId: string, opts: { includeRevoked?: boolean } = {}): Promise<JsonWebKey | undefined> {
  const r = await db().send(new GetCommand({ TableName: T(), Key: { pk: `U#${user}`, sk: `PK#${credentialId}` } }));
  if (!r.Item || (r.Item.revokedAt && !opts.includeRevoked)) return undefined;
  return r.Item.jwk as JsonWebKey;
}

async function queryPasskeys(user: string) {
  const r = await db().send(new QueryCommand({ TableName: T(), KeyConditionExpression: 'pk = :p AND begins_with(sk, :s)', ExpressionAttributeValues: { ':p': `U#${user}`, ':s': 'PK#' } }));
  return (r.Items ?? []).map((i) => ({ credentialId: i.credentialId as string, createdAt: i.createdAt as string, revokedAt: i.revokedAt as string | undefined }));
}

/** 有効な passkey の一覧。 */
export async function listPasskeys(user: string): Promise<{ credentialId: string; createdAt: string }[]> {
  return (await queryPasskeys(user)).filter((p) => !p.revokedAt).map(({ credentialId, createdAt }) => ({ credentialId, createdAt }));
}

/** 失効したものも含めた一覧（復旧のスクリプトが、失効させる前に見せる）。 */
export async function listAllPasskeys(user: string) {
  return queryPasskeys(user);
}

/** 有効な passkey をすべて失効させ、失効させた数を返す。 */
export async function revokePasskeys(user: string): Promise<number> {
  const at = new Date().toISOString();
  const active = (await queryPasskeys(user)).filter((p) => !p.revokedAt);
  for (const p of active) {
    await db().send(new UpdateCommand({
      TableName: T(), Key: { pk: `U#${user}`, sk: `PK#${p.credentialId}` },
      UpdateExpression: 'SET revokedAt = :at', ConditionExpression: 'attribute_exists(pk) AND attribute_not_exists(revokedAt)', ExpressionAttributeValues: { ':at': at },
    }));
  }
  return active.length;
}

export async function putPasskey(user: string, credentialId: string, jwk: JsonWebKey): Promise<void> {
  await db().send(new PutCommand({ TableName: T(), Item: { pk: `U#${user}`, sk: `PK#${credentialId}`, credentialId, jwk, createdAt: new Date().toISOString() }, ConditionExpression: 'attribute_not_exists(pk)' }));
}

export async function putChallenge(user: string, challenge: string): Promise<void> {
  await db().send(new PutCommand({ TableName: T(), Item: { pk: `U#${user}`, sk: 'CHAL', challenge, expiresAt: Math.floor(Date.now() / 1000) + 300 } }));
}

/** 登録の challenge を 1 回だけ取り出す。 */
export async function takeChallenge(user: string): Promise<string | undefined> {
  const r = await db().send(new DeleteCommand({ TableName: T(), Key: { pk: `U#${user}`, sk: 'CHAL' }, ReturnValues: 'ALL_OLD' }));
  const item = r.Attributes;
  if (!item || item.expiresAt < Math.floor(Date.now() / 1000)) return undefined;
  return item.challenge as string;
}

// --- 承認を待つ流れのタスクトークン（別のテーブル） ---
export async function putWait(ticketId: string, taskToken: string): Promise<void> {
  await db().send(new PutCommand({ TableName: env('WAIT_TABLE_NAME'), Item: { pk: ticketId, taskToken } }));
}

export async function takeWait(ticketId: string): Promise<string | undefined> {
  const r = await db().send(new DeleteCommand({ TableName: env('WAIT_TABLE_NAME'), Key: { pk: ticketId }, ReturnValues: 'ALL_OLD' }));
  return r.Attributes?.taskToken as string | undefined;
}

// --- 本体（S3）。記録のバケットは Object Lock で、上書きできない ---
/** 中身のハッシュの名前で置き、名前とハッシュを返す。同じ中身なら同じ名前になる。 */
export async function putRecord(bucketEnv: 'RECORD_BUCKET' | 'ARTIFACT_BUCKET', prefix: string, body: unknown): Promise<{ key: string; sha256: string }> {
  const bytes = typeof body === 'string' ? body : canonicalJson(body);
  const sha256 = sha256Hex(bytes);
  const key = `${prefix}/${sha256}${typeof body === 'string' ? '.txt' : '.json'}`;
  await s3().send(new PutObjectCommand({
    Bucket: env(bucketEnv), Key: key, Body: bytes,
    ContentType: typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json',
    ChecksumAlgorithm: 'SHA256',
  }));
  return { key, sha256 };
}

export async function getObjectText(bucketEnv: 'RECORD_BUCKET' | 'ARTIFACT_BUCKET', key: string): Promise<string> {
  const r = await s3().send(new GetObjectCommand({ Bucket: env(bucketEnv), Key: key }));
  return r.Body!.transformToString('utf8');
}

// --- MCP サーバーが受けた呼び出しの記録（受けたトークンの iss、sub、act、scope、起点） ---
export interface CallRecord {
  ticketId: string;
  tool: string;
  ok: boolean;
  reason?: string;
  iss?: string;
  sub?: string;
  act?: string;
  scope?: string[];
  origin?: unknown;
  dryRun?: boolean;
  at: string;
}

export async function putCallRecord(c: CallRecord): Promise<void> {
  await db().send(new PutCommand({ TableName: T(), Item: { pk: `T#${c.ticketId}`, sk: `CALL#${c.at}#${Math.random().toString(36).slice(2, 8)}`, ...c } }));
}

export async function listCalls(ticketId: string): Promise<CallRecord[]> {
  const r = await db().send(new QueryCommand({ TableName: T(), KeyConditionExpression: 'pk = :p AND begins_with(sk, :s)', ExpressionAttributeValues: { ':p': `T#${ticketId}`, ':s': 'CALL#' } }));
  return (r.Items ?? []).map(({ pk: _pk, sk: _sk, ...c }) => c as CallRecord);
}

// --- 会話（人ごと）。発言と返事を 1 件にまとめ、返事が来たら同じ件を書き換える。人間のトークンは置かない ---
/** 会話のカード（R-1、R-6）。会話の AI が MCP サーバーの propose_choices で発言に付ける。 */
export interface ConversationCard {
  question: string;
  options: Choice[];
}

export interface ConversationMessage {
  id: string;
  user: string;
  message: string;
  /** カードで選んだ答えなら、どのカードの何番めか（R-2）。答えも開発者の発言として残る */
  answerTo?: { messageId: string; card: number; option: number };
  status: 'pending' | 'done' | 'error';
  reply?: string;
  /** 返事に付いたカード。答えたかは、後の発言の answerTo で決まる */
  cards?: ConversationCard[];
  error?: string;
  turns?: number;
  /** 会話の AI が使ったトークンの主張（sub は人間、act は会話のエージェント）。トークンの値は置かない */
  token?: { sub?: string; act?: string; scope?: string };
  at: string;
  repliedAt?: string;
}

const msgKey = (user: string, id: string) => ({ pk: `CONV#${user}`, sk: `MSG#${id}` });

export async function putMessage(m: ConversationMessage): Promise<void> {
  await db().send(new PutCommand({ TableName: T(), Item: { ...msgKey(m.user, m.id), ...m } }));
}

export async function getMessage(user: string, id: string): Promise<ConversationMessage | undefined> {
  const r = await db().send(new GetCommand({ TableName: T(), Key: msgKey(user, id), ConsistentRead: true }));
  if (!r.Item) return undefined;
  const { pk: _pk, sk: _sk, ...m } = r.Item;
  return m as ConversationMessage;
}

/** 返事を書く。カード（MCP サーバーが先に足したもの）は消さない。 */
export async function finishMessage(user: string, id: string, f: Pick<ConversationMessage, 'status'> & Partial<Pick<ConversationMessage, 'reply' | 'error' | 'turns' | 'token' | 'repliedAt'>>): Promise<void> {
  const entries = Object.entries(f).filter(([, v]) => v !== undefined);
  await db().send(new UpdateCommand({
    TableName: T(), Key: msgKey(user, id),
    UpdateExpression: `SET ${entries.map((_, i) => `#k${i} = :v${i}`).join(', ')}`,
    ExpressionAttributeNames: Object.fromEntries(entries.map(([k], i) => [`#k${i}`, k])),
    ExpressionAttributeValues: Object.fromEntries(entries.map(([, v], i) => [`:v${i}`, v])),
  }));
}

/** 返事を待っている発言に、カードを足す。カードの番号を返す。 */
export async function appendCard(user: string, id: string, card: ConversationCard): Promise<number> {
  const r = await db().send(new UpdateCommand({
    TableName: T(), Key: msgKey(user, id),
    UpdateExpression: 'SET cards = list_append(if_not_exists(cards, :empty), :c)',
    ConditionExpression: 'attribute_exists(pk) AND #s = :pending',
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: { ':empty': [], ':c': [card], ':pending': 'pending' },
    ReturnValues: 'UPDATED_NEW',
  }));
  return (r.Attributes?.cards as unknown[]).length - 1;
}

export async function listMessages(user: string, limit = 50): Promise<ConversationMessage[]> {
  const r = await db().send(new QueryCommand({
    TableName: T(), KeyConditionExpression: 'pk = :p AND begins_with(sk, :s)', ExpressionAttributeValues: { ':p': `CONV#${user}`, ':s': 'MSG#' },
    ScanIndexForward: false, Limit: limit,
  }));
  return (r.Items ?? []).map(({ pk: _pk, sk: _sk, ...m }) => m as ConversationMessage).reverse();
}

// --- 承認者が AI に尋ねた質問と答え（チケットの下に置く。R-53） ---
const qaKey = (ticketId: string, id: string) => ({ pk: `T#${ticketId}`, sk: `QA#${id}` });

export async function putQuestion(q: TicketQuestion): Promise<void> {
  await db().send(new PutCommand({ TableName: T(), Item: { ...qaKey(q.ticketId, q.id), ...q } }));
}

export async function listQuestions(ticketId: string): Promise<TicketQuestion[]> {
  const r = await db().send(new QueryCommand({ TableName: T(), KeyConditionExpression: 'pk = :p AND begins_with(sk, :s)', ExpressionAttributeValues: { ':p': `T#${ticketId}`, ':s': 'QA#' }, ConsistentRead: true }));
  return (r.Items ?? []).map(({ pk: _pk, sk: _sk, ...q }) => q as TicketQuestion);
}

// --- AI の仕事（判断 25）。仕事の ID を種類、対象、きっかけから作り、条件つきの書き込みで 1 度だけ積む ---
const jobKey = (id: string) => ({ pk: `JOB#${id}`, sk: 'META' });

/** 仕事を積む。同じ ID がすでにあれば false を返し、積まない。 */
export async function putJob(j: AiJob): Promise<boolean> {
  try {
    await db().send(new PutCommand({ TableName: T(), Item: { ...jobKey(j.id), ...j }, ConditionExpression: 'attribute_not_exists(pk)' }));
    return true;
  } catch (e) {
    if ((e as Error).name === 'ConditionalCheckFailedException') return false;
    throw e;
  }
}

export async function getJob(id: string): Promise<AiJob | undefined> {
  const r = await db().send(new GetCommand({ TableName: T(), Key: jobKey(id), ConsistentRead: true }));
  if (!r.Item) return undefined;
  const { pk: _pk, sk: _sk, ...j } = r.Item;
  return j as AiJob;
}

/** 仕事の状態を進める。今の状態が from でなければ false を返す（2 つ目の起動は動かない）。 */
export async function moveJob(id: string, from: JobStatus, to: JobStatus, fields: Partial<Pick<AiJob, 'error' | 'startedAt' | 'endedAt'>> = {}): Promise<boolean> {
  const sets = Object.entries(fields).filter(([, v]) => v !== undefined);
  try {
    await db().send(new UpdateCommand({
      TableName: T(), Key: jobKey(id),
      UpdateExpression: `SET #s = :to${sets.map(([k]) => `, #${k} = :${k}`).join('')}`,
      ConditionExpression: '#s = :from',
      ExpressionAttributeNames: { '#s': 'status', ...Object.fromEntries(sets.map(([k]) => [`#${k}`, k])) },
      ExpressionAttributeValues: { ':to': to, ':from': from, ...Object.fromEntries(sets.map(([k, v]) => [`:${k}`, v])) },
    }));
    return true;
  } catch (e) {
    if ((e as Error).name === 'ConditionalCheckFailedException') return false;
    throw e;
  }
}

// --- 束ね方の案（判断 26）。取り下げても消さない ---
const bundleKey = (id: string) => ({ pk: 'BUNDLES', sk: `B#${id}` });

export async function putBundle(b: Bundle): Promise<void> {
  await db().send(new PutCommand({ TableName: T(), Item: { ...bundleKey(b.id), ...b } }));
}

export async function listBundles(): Promise<Bundle[]> {
  const items: Bundle[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const r = await db().send(new QueryCommand({ TableName: T(), KeyConditionExpression: 'pk = :p', ExpressionAttributeValues: { ':p': 'BUNDLES' }, ExclusiveStartKey: start }));
    for (const { pk: _pk, sk: _sk, ...b } of r.Items ?? []) items.push(b as Bundle);
    start = r.LastEvaluatedKey;
  } while (start);
  return items;
}
