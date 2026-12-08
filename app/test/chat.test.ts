// チャットの試験（計画の 7 節、4c-1b、判断 27）。人間のトークンの確かめ、場面、カードがある間の発言（R-3）、
// 続きのプロンプト、SSE の読み書きを確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AuthRejected, verifyHuman, type CognitoAuthConfig } from '../lib/cognito-auth.ts';
import { acceptMessage, buildPrompt, ChatRefused, maskInference, parseTopic, sceneFor, sse, SseReader, unansweredCards } from '../lib/chat.ts';
import type { ChatMessage } from '../lib/store.ts';
import type { Ticket } from '../lib/model.ts';
import { fakeInferenceToken, makeIssuer } from './helpers.ts';

const AT = '2026-01-01T00:00:00.000Z';
const base = { createdAt: AT, updatedAt: AT, title: 't' };
const change = (createdBy: string, state: Ticket['state']) => ({ ...base, id: 'C-1', type: 'change', state, createdBy, content: {} }) as unknown as Ticket;
const work = (createdBy: string, state: Ticket['state']) => ({ ...base, id: 'W-1', type: 'work', state, createdBy, content: {} }) as unknown as Ticket;

function msg(seq: number, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { topic: 'conv:alice', id: `m-${seq}`, seq, user: 'alice', scene: 'conversation', message: `発言 ${seq}`, status: 'done', reply: `返事 ${seq}`, at: AT, ...extra };
}
const card = { question: 'どう束ねますか', options: [{ label: 'まとめる', reason: '近い', recommended: true }, { label: '分ける', reason: '独立', recommended: false }] };

async function cognito() {
  const iss = await makeIssuer('https://cognito.example/pool', 'RS256', 'cog-1');
  const cfg: CognitoAuthConfig = { issuer: iss.iss, clientId: 'passkey-client', jwks: iss.jwks };
  const token = (extra: Record<string, unknown> = {}, opts: { expIn?: number } = {}) =>
    iss.mint({ sub: 'uuid-alice', username: 'alice', 'cognito:groups': ['developer'], token_use: 'access', client_id: 'passkey-client', ...extra }, opts);
  return { cfg, token };
}

test('passkey のクライアントのアクセストークンを受け、利用者と役を返す', async () => {
  const { cfg, token } = await cognito();
  const h = await verifyHuman(cfg, `Bearer ${await token()}`);
  assert.equal(h.user, 'alice');
  assert.deepEqual(h.groups, ['developer']);
});

test('トークンがない、登録のクライアントのもの、ID トークン、期限切れ、別の鍵のものを拒む', async () => {
  const { cfg, token } = await cognito();
  const other = await makeIssuer(cfg.issuer, 'RS256', 'cog-1');
  const cases: [string, string | undefined, RegExp][] = [
    ['なし', undefined, /トークンがない/],
    ['登録のクライアント', `Bearer ${await token({ client_id: 'enroll-client' })}`, /passkey/],
    ['ID トークン', `Bearer ${await token({ token_use: 'id' })}`, /アクセストークンでない/],
    ['期限切れ', `Bearer ${await token({}, { expIn: -60 })}`, /確かめられない/],
    ['別の鍵', `Bearer ${await other.mint({ sub: 'x', username: 'alice', token_use: 'access', client_id: 'passkey-client' })}`, /確かめられない/],
  ];
  for (const [name, header, re] of cases) {
    await assert.rejects(verifyHuman(cfg, header), (e: Error) => e instanceof AuthRejected && re.test(e.message), name);
  }
});

test('場面は、話題とチケットの持ち主と状態と役で決まる', () => {
  assert.equal(sceneFor(undefined, 'alice', ['developer']), 'conversation');
  assert.throws(() => sceneFor(undefined, 'bob', ['approver']), (e: Error) => e instanceof ChatRefused && e.status === 403);
  assert.equal(sceneFor(change('alice', 'draft'), 'alice', ['developer']), 'draft');
  assert.equal(sceneFor(change('alice', 'open'), 'alice', ['developer']), 'draft');
  assert.equal(sceneFor(change('alice', 'draft'), 'bob', ['developer', 'approver']), 'ask');
  assert.equal(sceneFor(work('alice', 'draft'), 'alice', ['developer']), 'plan');
  assert.equal(sceneFor(work('alice', 'submitted'), 'alice', ['developer']), 'ask');
  assert.equal(sceneFor(work('alice', 'submitted'), 'bob', ['approver']), 'ask');
});

test('話題は、全体の会話かチケットだけを受ける', () => {
  assert.deepEqual(parseTopic('conv', 'alice'), { topic: 'conv:alice' });
  assert.deepEqual(parseTopic('ticket:W-12', 'alice'), { topic: 'ticket:W-12', ticketId: 'W-12' });
  assert.throws(() => parseTopic('conv:bob', 'alice'), ChatRefused);
  assert.throws(() => parseTopic('ticket:../x', 'alice'), ChatRefused);
});

test('答えを待つカードがある間は、カードの答えのほかの発言を受けない（R-3）。答えは選択肢の名前の発言になる（R-2）', () => {
  const history = [msg(1, { cards: [card] })];
  assert.deepEqual(unansweredCards(history), [{ messageId: 'm-1', card: 0 }]);
  assert.throws(() => acceptMessage({ message: '別の依頼' }, history), (e: Error) => e instanceof ChatRefused && e.status === 409);
  const a = acceptMessage({ answerTo: { messageId: 'm-1', card: 0, option: 1 } }, history);
  assert.equal(a.text, '分ける');
  const after = [...history, msg(2, { message: '分ける', answerTo: { messageId: 'm-1', card: 0, option: 1 } })];
  assert.deepEqual(unansweredCards(after), []);
  assert.equal(acceptMessage({ message: '次の依頼' }, after).text, '次の依頼');
  assert.throws(() => acceptMessage({ answerTo: { messageId: 'm-1', card: 0, option: 0 } }, after), (e: Error) => e instanceof ChatRefused && e.status === 409);
  assert.throws(() => acceptMessage({ message: '   ' }, after), ChatRefused);
});

test('続きはプロンプトで渡す: まとめと直近の 6 発言と新しい発言の ID が入り、7 件目より古い発言は入らない', () => {
  const recent = Array.from({ length: 9 }, (_, i) => msg(i + 1));
  const p = buildPrompt({ scene: 'conversation', user: 'alice', messageId: 'm-10', seq: 10, text: '件数を見たい', recent, openChanges: [] });
  assert.match(p, /#9 alice: 発言 9/);
  assert.match(p, /#4 alice: 発言 4/);
  assert.doesNotMatch(p, /#3 alice/);
  assert.match(p, /messageId: m-10/);
  assert.match(p, /会話のまとめ/);
  const ask = buildPrompt({ scene: 'ask', user: 'bob', messageId: 'm-1', seq: 1, text: '範囲は？', recent: [], ticket: work('alice', 'submitted') });
  assert.doesNotMatch(ask, /会話のまとめ/);
  assert.match(ask, /チケット W-1（work、状態 submitted/);
});

test('SSE は、行の区切りが分かれて届いても、data の JSON を 1 件ずつ返す', () => {
  const r = new SseReader();
  const all = sse({ type: 'text', text: 'こん' }) + sse({ type: 'text', text: 'にちは' }) + sse({ type: 'result', turns: 1 });
  const got = [];
  for (let i = 0; i < all.length; i += 7) got.push(...r.push(all.slice(i, i + 7)));
  assert.deepEqual(got, [{ type: 'text', text: 'こん' }, { type: 'text', text: 'にちは' }, { type: 'result', turns: 1 }]);
  assert.deepEqual(new SseReader().push('data: {"a":1}\r\n\r\n: comment\r\n\r\n'), [{ a: 1 }]);
});

test('返事の中の推論のトークンの形の文字列を伏せる', () => {
  const t = fakeInferenceToken();
  assert.equal(maskInference(`値は ${t} です`), '値は sk-ant-*** です');
});

test('チャットの Lambda は、POST でないものとトークンのないものを、記録に触れる前に拒む', async () => {
  process.env.COGNITO_ISSUER ??= 'https://cognito.example/pool';
  process.env.PASSKEY_CLIENT_ID ??= 'passkey-client';
  const { handler } = await import('../functions/chat.ts');
  const call = async (method: string, headers: Record<string, string> = {}) => {
    const out: string[] = [];
    const stream = { write: (c: string) => out.push(c) > 0, end: () => undefined } as { write(c: string): boolean; end(): void; meta?: { statusCode: number } };
    await (handler as (e: unknown, s: unknown) => Promise<void>)({ rawPath: '/', headers, requestContext: { http: { method, path: '/' } }, body: '{"topic":"conv","message":"x"}' }, stream);
    return { status: stream.meta?.statusCode, body: JSON.parse(out.join('')) };
  };
  assert.deepEqual(await call('GET'), { status: 405, body: { error: 'POST だけを受ける' } });
  const r = await call('POST');
  assert.equal(r.status, 401);
  assert.match(r.body.error, /トークンがない/);
});
