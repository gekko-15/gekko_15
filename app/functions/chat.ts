// チャットの Lambda（関数 URL、応答を流す。判断 27、設計書 5 節）。人が AI とやり取りするすべての場面の入口である。
//   POST { topic: 'conv' | 'ticket:<ID>', message } か { topic, answerTo: { messageId, card, option } }
//     1. Authorization の人間のトークン（passkey のクライアント）をコードで確かめる
//     2. 場面を決め、発言を記録に置く（話題ごとに 1 度に 1 発言）
//     3. 会話の Runtime を SSE で呼び、本文の断片とツールの始まりと終わりを、画面へ SSE で流す
//     4. 流し終えたら返事を記録に置き、done を流す。画面が途中で閉じても、ここは止まらずに置く（R-108）
//     5. 全体の会話なら、まとめを更新し（3 ターンごとか「違う」の後）、summary を流す（R-10）
//   POST { action: 'summarize' }  会話を閉じるとき、反映していないターンがあればまとめを更新する（R-10）
// 人間のトークンは、この呼び出しの中で Runtime に渡すだけで、記録にもログにも出さない。
// 再試行はしない。下書きやカードが重なりうるためである。
import { createHash, randomBytes } from 'node:crypto';
import { BedrockAgentCoreClient, InvokeAgentRuntimeCommand } from '@aws-sdk/client-bedrock-agentcore';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { createRemoteJWKSet } from 'jose';
import { AuthRejected, verifyHuman, type CognitoAuthConfig } from '../lib/cognito-auth.ts';
import { acceptMessage, buildPrompt, ChatRefused, maskInference, parseTopic, RECENT, sceneFor, sse, SseReader, type ChatEvent } from '../lib/chat.ts';
import { applyModelOps, applyRecords, blank, needsUpdate, pack, SCHEMA, summaryInput, type ModelOp, type Summary } from '../lib/summary.ts';
import {
  convTopic, finishMessage, getMessage, getSummary, getTicket, listMessages, listTickets, putMessage, putSummary, releaseTurn, reserveTurn, type ChatMessage,
} from '../lib/store.ts';
import { assertNoInferenceToken } from '../lib/secret-guard.ts';
import { openChanges } from '../lib/tickets.ts';
import { bundleIntoWork } from '../lib/bundle-work.ts';
import { PlanRejected } from '../lib/plan.ts';
import { nowIso } from '../lib/model.ts';
import type { HttpEvent } from '../lib/http.ts';

interface ResponseStream {
  write(chunk: string): boolean;
  end(): void;
}
declare const awslambda: undefined | {
  streamifyResponse(h: (event: HttpEvent, stream: ResponseStream) => Promise<void>): unknown;
  HttpResponseStream: { from(stream: ResponseStream, meta: { statusCode: number; headers?: Record<string, string> }): ResponseStream };
};

const ssm = new SSMClient({});
const agentcore = new BedrockAgentCoreClient({});
let runtimeArn: string | undefined;
let auth: CognitoAuthConfig | undefined;
const authCfg = () => (auth ??= {
  issuer: process.env.COGNITO_ISSUER!,
  clientId: process.env.PASSKEY_CLIENT_ID!,
  jwks: createRemoteJWKSet(new URL(`${process.env.COGNITO_ISSUER}/.well-known/jwks.json`)),
});
const runtime = async () => (runtimeArn ??= (await ssm.send(new GetParameterCommand({ Name: process.env.CONVERSATION_RUNTIME_PARAM }))).Parameter!.Value!);
const sessionOf = (kind: string, topic: string) => `gekko15-${kind}-${createHash('sha256').update(topic).digest('hex')}`;

const log = (msg: string, kw: Record<string, unknown> = {}) => console.log(JSON.stringify({ msg, ...kw }));

/** 画面への書き込み。画面が閉じた後の書き込みの失敗は無視し、記録の書き込みを続ける。 */
function writer(stream: ResponseStream) {
  let open = true;
  return {
    send(e: ChatEvent) {
      if (!open) return;
      try {
        stream.write(sse(e));
      } catch {
        open = false;
      }
    },
    end() {
      try {
        stream.end();
      } catch {
        /* 閉じている */
      }
    },
  };
}

/** 会話の Runtime を呼び、ランチャーが流す 1 件ずつを返す。SSE でない答え（ランチャーの拒否など）は error の 1 件にする。 */
async function* invokeChat(payload: unknown, topic: string): AsyncGenerator<Record<string, any>> {
  const r = await agentcore.send(new InvokeAgentRuntimeCommand({
    agentRuntimeArn: await runtime(), runtimeSessionId: sessionOf('chat', topic), contentType: 'application/json', accept: 'text/event-stream',
    payload: new TextEncoder().encode(JSON.stringify(payload)),
  }));
  const body = r.response as AsyncIterable<Uint8Array> | undefined;
  if (!body) return;
  const dec = new TextDecoder();
  if (!(r.contentType ?? '').includes('text/event-stream')) {
    let text = '';
    for await (const c of body) text += dec.decode(c, { stream: true });
    let j: any = {};
    try {
      j = JSON.parse(text);
    } catch {
      j = { error: text.slice(0, 300) };
    }
    yield { type: 'error', error: String(j.error ?? 'ランチャーが流さずに答えた') };
    return;
  }
  const reader = new SseReader();
  for await (const c of body) for (const e of reader.push(dec.decode(c, { stream: true }))) yield e as Record<string, any>;
}

/** まとめのモデルを呼ぶ（会話の Runtime の summary の mode。ツールも MCP も使わない）。 */
async function callSummaryModel(topic: string, input: string): Promise<ModelOp[]> {
  const r = await agentcore.send(new InvokeAgentRuntimeCommand({
    agentRuntimeArn: await runtime(), runtimeSessionId: sessionOf('sum', topic), contentType: 'application/json', accept: 'application/json',
    payload: new TextEncoder().encode(JSON.stringify({ mode: 'summary', input, schema: SCHEMA })),
  }));
  const j = JSON.parse(r.response ? await r.response.transformToString() : '{}');
  if (j.error) throw new Error(`まとめのモデル: ${String(j.error).slice(0, 200)}`);
  return (j.out?.ops ?? []) as ModelOp[];
}

/**
 * まとめを更新する。記録から作る節は毎回作り直す。モデルを呼ぶのは、3 ターンごと、「違う」の後、閉じるとき（always）だけである（R-10）。
 * モデルの失敗は、まとめを壊さずにログに残す（次の機会に同じ発言を渡し直す）。
 */
async function updateSummary(user: string, opts: { always?: boolean; events?: string[] } = {}): Promise<Summary> {
  const topic = convTopic(user);
  const cur = (await getSummary(user)) ?? blank();
  const version = cur.version ?? 0;
  const [messages, tickets] = await Promise.all([listMessages(topic, 50), listTickets()]);
  const done = messages.filter((m) => m.status !== 'pending');
  const lastSeq = Math.max(cur.lastSeq, ...done.map((m) => m.seq));
  applyRecords(cur, { user, messages, tickets });
  if ((opts.always && lastSeq > cur.lastSeq) || needsUpdate(cur, lastSeq)) {
    const fresh = done.filter((m) => m.seq > cur.lastSeq);
    try {
      if (fresh.length) {
        const ops = await callSummaryModel(topic, summaryInput(cur, opts.events ?? [], fresh));
        const rejected = applyModelOps(cur, ops, fresh.map((m) => m.seq));
        if (rejected.length) log('summary ops rejected', { user, rejected: rejected.map((r) => r.why) });
        pack(cur);
      }
      cur.lastSeq = lastSeq;
      cur.force = false;
    } catch (e) {
      log('summary failed', { user, error: (e as Error).message });
    }
  }
  cur.updatedAt = nowIso();
  if (!(await putSummary(user, cur, version))) log('summary conflict', { user });
  return { ...cur, version: version + 1 };
}

async function run(event: HttpEvent, stream: ResponseStream): Promise<void> {
  const from = onLambda ? awslambda!.HttpResponseStream.from : httpStreamForTest;
  const head = (statusCode: number, contentType = 'application/json') =>
    from(stream, { statusCode, headers: { 'content-type': contentType, 'cache-control': 'no-store' } });
  const fail = (status: number, error: string) => {
    const s = head(status);
    s.write(JSON.stringify({ error }));
    s.end();
  };
  if (event.requestContext.http.method !== 'POST') return fail(405, 'POST だけを受ける');

  // 1. 人間のトークンと、受け付けるかの判定（ここまでは、流さずに状態の番号で答える）
  let human, body: any, topic: string, ticketId: string | undefined, scene, history: ChatMessage[], accepted;
  try {
    human = await verifyHuman(authCfg(), event.headers.authorization ?? event.headers.Authorization);
    try {
      body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString() : event.body ?? '{}');
    } catch {
      throw new ChatRefused(400, '本文が JSON でない');
    }
    if (body.action === 'summarize') {
      if (!human.groups.includes('developer')) throw new ChatRefused(403, '全体の会話は開発者の役で使う');
      const s = head(200, 'text/event-stream');
      const w = writer(s);
      w.send({ type: 'summary', summary: await updateSummary(human.user, { always: true }) });
      w.end();
      return;
    }
    ({ topic, ticketId } = parseTopic(body.topic, human.user));
    const ticket = ticketId ? await getTicket(ticketId) : undefined;
    if (ticketId && !ticket) throw new ChatRefused(404, `チケット ${ticketId} がない`);
    scene = sceneFor(ticket, human.user, human.groups);
    history = await listMessages(topic, 50);
    accepted = acceptMessage(body, history);
    try {
      assertNoInferenceToken(accepted.text);
    } catch (e) {
      throw new ChatRefused(400, (e as Error).message);
    }
  } catch (e) {
    if (e instanceof AuthRejected) return fail(401, e.message);
    if (e instanceof ChatRefused) return fail(e.status, e.message);
    throw e;
  }

  // 2. 話題の番を取り、発言を置く
  const at = nowIso();
  const id = `${at}#${randomBytes(3).toString('hex')}`;
  const seq = await reserveTurn(topic, id);
  if (seq === undefined) return fail(409, '前の発言の返事を待っている');
  const w = writer(head(200, 'text/event-stream'));
  let msg: ChatMessage = { topic, id, seq, user: human.user, scene, message: accepted.text, answerTo: accepted.answerTo, status: 'pending', at };
  const events: string[] = [];
  try {
    await putMessage(msg);
    w.send({ type: 'accepted', message: msg });

    // カードで束ね方を選んだら、作業チケットの下書きを作る（R-5、R-100）
    const changeIds = accepted.option?.changeIds;
    if (scene === 'conversation' && changeIds?.length) {
      try {
        const work = await bundleIntoWork({ user: human.user, changeIds, fromChat: { topic, seq } });
        events.push(`カードの答えで、作業チケット ${work.id}（${work.content.changeIds.join('、')}）の下書きを作った。計画は AI の仕事が下書きする`);
      } catch (e) {
        if (!(e instanceof PlanRejected)) throw e;
        events.push(`カードの答えの組では、作業チケットを作れなかった: ${e.message}`);
      }
    }

    // 3. 会話の Runtime を呼び、流す
    const [ticket, summary, tickets] = await Promise.all([
      ticketId ? getTicket(ticketId) : undefined,
      scene === 'conversation' ? getSummary(human.user) : undefined,
      scene === 'conversation' ? listTickets() : undefined,
    ]);
    const prompt = buildPrompt({
      scene, user: human.user, messageId: id, seq, text: events.length ? `${accepted.text}\n\n（システム: ${events.join(' / ')}）` : accepted.text,
      recent: history.slice(-RECENT), summary, ticket, openChanges: tickets ? openChanges(tickets) : undefined,
    });
    let reply = '';
    let turns: number | undefined;
    let isError = false;
    let error: string | undefined;
    let token: ChatMessage['token'];
    for await (const e of invokeChat({ mode: 'chat', humanToken: human.token, scene, ticket: ticketId ?? '', prompt }, topic)) {
      if (e.type === 'text' && typeof e.text === 'string') {
        const text = maskInference(e.text);
        reply += text;
        w.send({ type: 'text', text });
      } else if (e.type === 'tool_start' || e.type === 'tool_end') {
        w.send({ type: e.type, name: String(e.name ?? '').replace(/^mcp__gekko__/, '') });
      } else if (e.type === 'token') {
        token = { sub: e.token?.sub, act: e.token?.act, scope: e.token?.scope };
      } else if (e.type === 'result') {
        turns = e.turns;
        isError = !!e.isError;
        if (isError) error = String(e.subtype ?? 'AI が失敗した');
      } else if (e.type === 'error') {
        isError = true;
        error = String(e.error ?? '').slice(0, 500);
      }
    }

    // 4. 返事を置く（カードは MCP サーバーが先に足しているので、読み直して画面へ渡す）
    await finishMessage(topic, id, { status: isError && !reply ? 'error' : 'done', reply: maskInference(reply).slice(0, 20000), error, turns, token, repliedAt: nowIso() });
    msg = (await getMessage(topic, id)) ?? msg;
    if (msg.status === 'error') w.send({ type: 'error', error: msg.error ?? '返事がない', message: msg });
    else w.send({ type: 'done', message: msg });
    log('chat replied', { topic, seq, scene, user: human.user, ok: msg.status === 'done', turns, chars: reply.length });
  } catch (e) {
    log('chat failed', { topic, seq, user: human.user, error: (e as Error).name, detail: (e as Error).message.slice(0, 300) });
    await finishMessage(topic, id, { status: 'error', error: `${(e as Error).name}: ${(e as Error).message}`.slice(0, 500), repliedAt: nowIso() }).catch(() => undefined);
    w.send({ type: 'error', error: '返事を作れなかった。もう一度送る' });
  } finally {
    await releaseTurn(topic, id);
  }

  // 5. まとめ（返事を出した後。返事の時間に含めない）
  if (scene === 'conversation') {
    try {
      w.send({ type: 'summary', summary: await updateSummary(human.user, { events }) });
    } catch (e) {
      log('summary update failed', { user: human.user, error: (e as Error).message });
    }
  }
  w.end();
}

/** 単体の試験の代わり: 状態の番号と見出しを、流れの meta に置く。 */
function httpStreamForTest(s: ResponseStream, meta: { statusCode: number; headers?: Record<string, string> }): ResponseStream {
  (s as ResponseStream & { meta?: unknown }).meta = meta;
  return s;
}

// Lambda の Node.js のランタイムは、流す応答の道具を awslambda に置く。単体の試験にはないので、そのまま関数として出す
const onLambda = typeof awslambda !== 'undefined' && typeof awslambda?.streamifyResponse === 'function';
export const handler = onLambda ? awslambda!.streamifyResponse(run) : run;
