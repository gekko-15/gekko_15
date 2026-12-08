// チャットの判定（判断 27、設計書 5 節）。記録の読み書きは functions/chat.ts が行い、ここは決めるだけにする（単体の試験で確かめる）。
//   場面: 話題、チケットの種類と状態、話している人と役から決める。IdP も記録で確かめ直す（R-109）。
//   続き: Runtime のセッションに頼らず、まとめと直近の 6 発言をプロンプトに入れる。
//   流す形: ランチャーからは SSE の data に JSON が 1 つずつ届き、画面へも SSE で流す。
import type { Scene } from './idp.ts';
import type { ChangeTicket, Ticket } from './model.ts';
import type { ChatMessage } from './store.ts';
import { SECS, type Summary } from './summary.ts';

export const RECENT = 6;
export const MESSAGE_MAX = 4000;

export class ChatRefused extends Error {
  readonly status: number;
  constructor(status: number, reason: string) {
    super(reason);
    this.name = 'ChatRefused';
    this.status = status;
  }
}

/** 話題の文字列を確かめる。'conv' は話している人の全体の会話、'ticket:<ID>' はチケットのチャット。 */
export function parseTopic(raw: unknown, user: string): { topic: string; ticketId?: string } {
  const s = String(raw ?? 'conv');
  if (s === 'conv') return { topic: `conv:${user}` };
  const m = /^ticket:([A-Z]-\d+)$/.exec(s);
  if (!m) throw new ChatRefused(400, `知らない話題: ${s.slice(0, 40)}`);
  return { topic: s, ticketId: m[1] };
}

/**
 * 場面を決める。全体の会話は開発者だけ（R-1）。チケットのチャットは、書ける人が書ける間だけ書く場面になり、
 * それ以外の人（承認者など）は尋ねる場面になる。マージとリリースを詰める場面は段階 5 で足す。
 */
export function sceneFor(ticket: Ticket | undefined, user: string, groups: readonly string[]): Scene {
  const dev = groups.includes('developer');
  if (!ticket) {
    if (!dev) throw new ChatRefused(403, '全体の会話は開発者の役で使う');
    return 'conversation';
  }
  const mine = ticket.createdBy === user && dev;
  if (ticket.type === 'change' && mine && (ticket.state === 'draft' || ticket.state === 'open')) return 'draft';
  if (ticket.type === 'work' && mine && ticket.state === 'draft') return 'plan';
  return 'ask';
}

/** まだ答えていないカード（発言とカードの番号）。 */
export function unansweredCards(messages: readonly ChatMessage[]): { messageId: string; card: number }[] {
  const answered = new Set(messages.filter((m) => m.answerTo).map((m) => `${m.answerTo!.messageId}#${m.answerTo!.card}`));
  return messages.flatMap((m) => (m.cards ?? []).map((_, card) => ({ messageId: m.id, card })).filter((c) => !answered.has(`${c.messageId}#${c.card}`)));
}

/**
 * 送られた発言を確かめ、記録に置く文と、カードの答えなら選んだ選択肢を返す。
 * 答えを待つカードがある間は、カードの答えのほかを受けない（R-3）。カードの答えは、選んだ選択肢の名前を発言にする（R-2）。
 */
export function acceptMessage(body: { message?: unknown; answerTo?: unknown }, history: readonly ChatMessage[]) {
  const a = body.answerTo as { messageId?: unknown; card?: unknown; option?: unknown } | undefined;
  if (a) {
    const answerTo = { messageId: String(a.messageId ?? ''), card: Number(a.card), option: Number(a.option) };
    const m = history.find((x) => x.id === answerTo.messageId);
    const card = m?.cards?.[answerTo.card];
    const option = card?.options[answerTo.option];
    if (!m || !card || !option) throw new ChatRefused(400, '答えるカードか選択肢がない');
    if (!unansweredCards(history).some((c) => c.messageId === answerTo.messageId && c.card === answerTo.card)) throw new ChatRefused(409, 'このカードには答えてある');
    return { text: option.label, answerTo, option };
  }
  if (unansweredCards(history).length) throw new ChatRefused(409, '答えを待つカードがある。先にカードに答える');
  const text = String(body.message ?? '').trim();
  if (!text) throw new ChatRefused(400, '発言が空');
  if (text.length > MESSAGE_MAX) throw new ChatRefused(400, `発言は ${MESSAGE_MAX} 字まで`);
  return { text, answerTo: undefined, option: undefined };
}

function summaryText(c: Summary | undefined): string {
  if (!c) return '（まだない）';
  const lines = SECS.flatMap((s) => (c.sec[s.k].length ? [`[${s.title}]`, ...c.sec[s.k].map((r) => `- ${r.topic ? `${r.topic}: ` : ''}${r.text}`)] : []));
  return lines.length ? lines.join('\n') : '（まだない）';
}

function messageText(m: ChatMessage): string {
  const who = m.answerTo ? `${m.user}（カードで選んだ）` : m.user;
  return [`#${m.seq} ${who}: ${m.message}`, ...(m.reply ? [`#${m.seq} AI: ${m.reply}`] : []), ...(m.cards ?? []).map((c) => `#${m.seq} カード: ${c.question}（${c.options.map((o) => o.label).join(' / ')}）`)].join('\n');
}

/** 場面のプロンプト。指示（場面ごとの節）はランチャーが system に入れ、ここは会話の続きと材料と新しい発言を書く。 */
export function buildPrompt(input: {
  scene: Scene;
  user: string;
  messageId: string;
  seq: number;
  text: string;
  recent: readonly ChatMessage[];
  summary?: Summary;
  ticket?: Ticket;
  openChanges?: readonly ChangeTicket[];
}): string {
  const parts = [
    `場面: ${input.scene}`,
    `話している人: ${input.user}`,
    ...(input.scene === 'conversation' ? ['', '## 会話のまとめ（今の状態）', summaryText(input.summary)] : []),
    '', `## 直近の発言（最大 ${RECENT} 件。古い順）`,
    input.recent.length ? input.recent.slice(-RECENT).map(messageText).join('\n') : '（なし）',
  ];
  if (input.ticket) {
    const t = input.ticket;
    parts.push('', `## このチャットのチケット ${t.id}（${t.type}、状態 ${t.state}、作った人 ${t.createdBy}）`, '```json', JSON.stringify({ title: t.title, content: t.content }, null, 1), '```');
  }
  if (input.openChanges) {
    parts.push('', '## 未着手の変更チケット（起票した版）', input.openChanges.length ? input.openChanges.map((c) => `- ${c.id}「${c.title}」: ${c.content.what.slice(0, 200)}`).join('\n') : '（なし）');
  }
  parts.push('', `## 新しい発言（#${input.seq}、messageId: ${input.messageId}）`, input.text);
  return parts.join('\n');
}

/** 画面へ流す 1 件。 */
export type ChatEvent =
  | { type: 'accepted'; message: ChatMessage }
  | { type: 'text'; text: string }
  | { type: 'tool_start'; name: string }
  | { type: 'tool_end'; name: string }
  | { type: 'done'; message: ChatMessage }
  | { type: 'summary'; summary: Summary }
  | { type: 'error'; error: string; message?: ChatMessage };

export const sse = (e: unknown) => `data: ${JSON.stringify(e)}\n\n`;

/** SSE を少しずつ読み、data の JSON を 1 件ずつ返す。行の区切りは LF か CRLF。 */
export class SseReader {
  private buf = '';
  push(chunk: string): unknown[] {
    this.buf += chunk.replace(/\r\n/g, '\n');
    const out: unknown[] = [];
    let i: number;
    while ((i = this.buf.indexOf('\n\n')) >= 0) {
      const ev = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 2);
      const data = ev.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
      if (!data) continue;
      try {
        out.push(JSON.parse(data));
      } catch {
        out.push({ type: 'text', text: data });
      }
    }
    return out;
  }
}

/** 返事の本文の中の、推論のトークンの形の文字列を伏せる。 */
export const maskInference = (s: string) => s.replace(/sk-ant-[A-Za-z0-9_-]+/g, 'sk-ant-***');
