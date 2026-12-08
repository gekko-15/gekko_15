// アプリの API（API Gateway の Cognito のオーソライザーの後ろ）。チケットの読み取りと下書き、計画の確かめ、AI に尋ねる、
// 会話、署名の passkey の登録を受ける。署名は署名を確かめるサービス（functions/signature.ts）が受ける。
// このロールは、流れの再開もタスクトークンの読み取りもできない。
//   GET  /api/me                      利用者、役、登録した署名の passkey
//   GET  /api/tickets                 チケットの一覧と、それぞれの「あなたの番」
//   GET  /api/tickets/{id}            チケットと、署名、ビルド、MCP サーバーへの呼び出し、AI に尋ねた質問と答えの記録
//   POST /api/tickets                 マージかリリースのチケットを下書きで作る（文書はシステムが組み立てる）。
//                                     作業チケットは会話の AI が下書きし、変更チケットは会話の AI が起票する（決まり A）
//   POST /api/tickets/{id}/checks     下書きの作業チケットの、計画の確かめに答える（R-18）
//   PUT  /api/tickets/{id}            下書きのリリースチケットの「失敗時に戻せる」に答える（決まり F）
//   GET  /api/tickets/{id}/result     作業チケットの差分と報告（記録のバケットから読む）
//   GET  /api/tickets/{id}/diff       マージとリリースのチケットの差分（GitHub の公開の API から読む）
//   POST /api/tickets/{id}/ask        AI に尋ねる。質問を置き、会話の Lambda を非同期で起こす。答えは GET で取りに行く（R-53）
//   GET  /api/conversation            自分の会話（発言と返事の直近 50 件）
//   POST /api/conversation            発言を置き、会話の Lambda を非同期で起こす。カードへの答えも発言として置く（R-2）
//   POST /api/passkeys/options        署名の passkey の登録を始める
//   POST /api/passkeys                署名の passkey を登録する
import { randomBytes } from 'node:crypto';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import {
  getMessage, getObjectText, getSeries, getTicket, listBuilds, listCalls, listMessages, listPasskeys, listQuestions, listSignatures, listTickets,
  nextTicketId, putChallenge, putMessage, putPasskey, putQuestion, putSeries, putTicket, takeChallenge,
} from '../lib/store.ts';
import { assertNoInferenceToken } from '../lib/secret-guard.ts';
import { publicGet } from '../lib/github.ts';
import { registrationOptions, verifyRegistration } from '../lib/passkey.ts';
import { enrollmentRefusal, registrationRefusal, unusablePassword } from '../lib/login-passkey.ts';
import { AdminSetUserPasswordCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { answerCheck, PlanRejected } from '../lib/plan.ts';
import { draftMerge, draftRelease, yourTurn, type DraftDeps } from '../lib/tickets.ts';
import { ticketDiffs } from '../lib/diffs.ts';
import { nowIso, type ReleaseTicket, type TicketQuestion, type WorkTicket } from '../lib/model.ts';
import { bodyOf, HttpError, json, userOf, type HttpEvent, type HttpResult } from '../lib/http.ts';

const REPO = process.env.REPO!;
const lambda = new LambdaClient({});
const cognito = new CognitoIdentityProviderClient({});
const mainHead = async (): Promise<string> => (await publicGet(`/repos/${REPO}/commits/main`)).sha;
const deps: DraftDeps = { listTickets, getSeries, putSeries, mainHead, nextTicketId, now: nowIso };

function need(groups: string[], any: string[]) {
  if (!any.some((g) => groups.includes(g))) throw new HttpError(403, `役（${any.join('、')}）がない`);
}

/** 人間のトークンを、会話の Lambda の呼び出しの中だけで渡す。記録には置かない。 */
function humanTokenOf(event: HttpEvent): string {
  const t = (event.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  if (!t) throw new HttpError(401, 'トークンがない');
  return t;
}

async function wakeConverse(payload: unknown) {
  await lambda.send(new InvokeCommand({ FunctionName: process.env.CONVERSE_FUNCTION!, InvocationType: 'Event', Payload: new TextEncoder().encode(JSON.stringify(payload)) }));
}

/** カードへの答え: 自分の会話のカードで、まだ答えていないものだけ。発言の文は選んだ選択肢の名前にする（R-2）。 */
async function answerText(user: string, a: any, history: Awaited<ReturnType<typeof listMessages>>): Promise<{ text: string; answerTo: { messageId: string; card: number; option: number } }> {
  const answerTo = { messageId: String(a?.messageId ?? ''), card: Number(a?.card), option: Number(a?.option) };
  const m = await getMessage(user, answerTo.messageId);
  const card = m?.cards?.[answerTo.card];
  const opt = card?.options[answerTo.option];
  if (!m || !card || !opt) throw new HttpError(400, '答えるカードか選択肢がない');
  if (history.some((x) => x.answerTo?.messageId === answerTo.messageId && x.answerTo.card === answerTo.card)) throw new HttpError(409, 'このカードには答えてある');
  return { text: opt.label, answerTo };
}

async function route(event: HttpEvent): Promise<HttpResult> {
  const { user, groups, viaPasskey } = userOf(event);
  const method = event.requestContext.http.method;
  const path = event.rawPath.replace(/^\/api/, '');
  const rp = { name: 'gekko15', id: process.env.RP_ID!, origin: process.env.APP_ORIGIN! };
  // passkey を確かめていないトークン（パスワードでのログイン）は、初めの passkey の登録にしか使えない（R-94）。
  // API Gateway の経路でも分けているが、設定を誤っても、ここで止める
  if (!viaPasskey) {
    const refusal = enrollmentRefusal(method, path, (await listPasskeys(user)).length);
    if (refusal) throw new HttpError(403, refusal);
  }

  if (method === 'GET' && path === '/me') return json(200, { user, groups, viaPasskey, passkeys: await listPasskeys(user) });
  if (method === 'GET' && path === '/tickets') {
    const tickets = (await listTickets()).map((t) => ({ ...t, yourTurn: yourTurn(t, user, groups) }));
    return json(200, { tickets, at: nowIso() });
  }
  if (method === 'POST' && path === '/tickets') {
    const b = bodyOf(event);
    assertNoInferenceToken(b);
    need(groups, ['librarian', 'developer']);
    if (b.type === 'merge') {
      const t = await draftMerge(deps, user);
      await putTicket(t, 'new');
      return json(201, t);
    }
    if (b.type === 'release') {
      const t = await draftRelease(deps, user, b.mergeId);
      await putTicket(t, 'new');
      return json(201, t);
    }
    throw new HttpError(400, 'ここで作れるのはマージとリリースのチケット。変更と作業のチケットは、会話の AI が下書きする');
  }
  const m = path.match(/^\/tickets\/([A-Z]-\d+)(\/[a-z]+)?$/);
  const id = m?.[1] ?? '';
  const sub = m?.[2] ?? '';
  if (m && !sub && method === 'GET') {
    const t = await getTicket(id);
    if (!t) throw new HttpError(404, `チケット ${id} がない`);
    const [signatures, builds, calls, questions] = await Promise.all([listSignatures(t.id), listBuilds(t.id), listCalls(t.id), listQuestions(t.id)]);
    return json(200, { ticket: { ...t, yourTurn: yourTurn(t, user, groups) }, signatures, builds, calls, questions, at: nowIso() });
  }
  if (m && sub === '/checks' && method === 'POST') {
    const t = await getTicket<WorkTicket>(id);
    if (!t || t.type !== 'work') throw new HttpError(404, `作業チケット ${id} がない`);
    if (t.state !== 'draft') throw new HttpError(409, '確かめに答えられるのは、提出の前だけ');
    if (t.createdBy !== user) throw new HttpError(403, '計画を確かめるのは、下書きを頼んだ開発者');
    const b = bodyOf(event);
    if (!t.content.plan) throw new HttpError(409, '計画の下書きがまだない');
    const r = answerCheck(t.content.plan, t.content.checks, Number(b.index), Number(b.option), user, nowIso());
    t.content = { ...t.content, plan: r.plan, checks: r.checks };
    t.updatedAt = nowIso();
    await putTicket(t, 'draft');
    return json(200, t);
  }
  if (m && !sub && method === 'PUT') {
    const t = await getTicket<ReleaseTicket>(id);
    if (!t || t.type !== 'release') throw new HttpError(404, `リリースチケット ${id} がない`);
    if (t.state !== 'draft') throw new HttpError(409, '答えられるのは、提出の前だけ');
    if (t.createdBy !== user) throw new HttpError(403, '下書きした人だけが答えられる');
    const v = bodyOf(event).reversible;
    if (v !== 'yes' && v !== 'no') throw new HttpError(400, '「失敗時に戻せる」は yes か no');
    t.content = { ...t.content, reversible: v };
    t.updatedAt = nowIso();
    await putTicket(t, 'draft');
    return json(200, t);
  }
  if (m && sub === '/result' && method === 'GET') {
    const t = await getTicket<WorkTicket>(id);
    if (!t || t.type !== 'work') throw new HttpError(404, `作業チケット ${id} がない`);
    if (!t.result) throw new HttpError(404, `作業チケット ${id} に結果がまだない`);
    const [diff, report] = await Promise.all([getObjectText('RECORD_BUCKET', t.result.diffKey), getObjectText('RECORD_BUCKET', t.result.reportKey)]);
    return json(200, { ticketId: t.id, diff, report, diffSha256: t.result.diffSha256, at: t.result.at });
  }
  if (m && sub === '/diff' && method === 'GET') {
    const t = await getTicket(id);
    if (!t || (t.type !== 'merge' && t.type !== 'release')) throw new HttpError(404, `マージかリリースのチケット ${id} がない`);
    return json(200, { ticketId: t.id, diffs: await ticketDiffs(REPO, t, await listTickets()), at: nowIso() });
  }
  if (m && sub === '/ask' && method === 'POST') {
    const t = await getTicket(id);
    if (!t || t.type === 'change') throw new HttpError(404, `作業、マージ、リリースのチケット ${id} がない`);
    const question = String(bodyOf(event).question ?? '').trim();
    if (!question) throw new HttpError(400, '質問が空');
    if (question.length > 1000) throw new HttpError(400, '質問は 1000 字まで');
    assertNoInferenceToken(question);
    const humanToken = humanTokenOf(event);
    const qs = await listQuestions(t.id);
    if (qs.some((q) => q.status === 'pending')) throw new HttpError(409, '前の質問の答えを待っている');
    const at = nowIso();
    const q: TicketQuestion = { ticketId: t.id, id: `${at}#${randomBytes(3).toString('hex')}`, asker: user, question, status: 'pending', at };
    await putQuestion(q);
    await wakeConverse({ kind: 'ask', question: q, humanToken });
    return json(202, q);
  }
  if (method === 'GET' && path === '/conversation') return json(200, { messages: await listMessages(user), at: nowIso() });
  if (method === 'POST' && path === '/conversation') {
    need(groups, ['developer']);
    const b = bodyOf(event);
    const history = await listMessages(user);
    if (history.some((x) => x.status === 'pending')) throw new HttpError(409, '前の発言の返事を待っている');
    let message = String(b.message ?? '').trim();
    let answerTo;
    if (b.answerTo) ({ text: message, answerTo } = await answerText(user, b.answerTo, history));
    if (!message) throw new HttpError(400, '発言が空');
    if (message.length > 4000) throw new HttpError(400, '発言は 4000 字まで');
    assertNoInferenceToken(message);
    const humanToken = humanTokenOf(event);
    const at = nowIso();
    const msg = { id: `${at}#${randomBytes(3).toString('hex')}`, user, message, answerTo, status: 'pending' as const, at };
    await putMessage(msg);
    await wakeConverse({ kind: 'conversation', message: msg, humanToken });
    return json(202, msg);
  }
  if (method === 'POST' && (path === '/passkeys/options' || path === '/passkeys')) {
    // passkey は 1 人 1 つ（passkey でログインしていても、足させない）
    const refusal = registrationRefusal((await listPasskeys(user)).length);
    if (refusal) throw new HttpError(403, refusal);
  }
  if (method === 'POST' && path === '/passkeys/options') {
    const opts = await registrationOptions(rp, user, (await listPasskeys(user)).map((p) => p.credentialId));
    await putChallenge(user, opts.challenge);
    return json(200, opts);
  }
  if (method === 'POST' && path === '/passkeys') {
    const challenge = await takeChallenge(user);
    if (!challenge) throw new HttpError(400, '登録の challenge がないか、期限が切れた');
    let credentialId: string;
    try {
      const v = await verifyRegistration(bodyOf(event), { challenge, origin: rp.origin, rpId: rp.id });
      credentialId = v.credentialId;
      await putPasskey(user, credentialId, v.jwk);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    // パスワードで入って初めの passkey を登録したら、パスワードを誰も知らない値に変える（R-95）。
    // 管理者が渡した仮のパスワードは、ここで使えなくなる。認証の前のトリガーと合わせて、二重に止める
    if (!viaPasskey) {
      try {
        await cognito.send(new AdminSetUserPasswordCommand({ UserPoolId: process.env.USER_POOL_ID!, Username: user, Password: unusablePassword(), Permanent: true }));
      } catch (e) {
        console.log(JSON.stringify({ msg: 'password not cleared', user, name: (e as Error).name }));
        throw new HttpError(500, 'passkey は登録したが、仮のパスワードを無効にできなかった。管理者に知らせる');
      }
    }
    return json(201, { credentialId });
  }
  return json(404, { error: 'not found' });
}

export async function handler(event: HttpEvent): Promise<HttpResult> {
  try {
    return await route(event);
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { error: e.message });
    if ((e as Error).name === 'InferenceTokenRejected') return json(400, { error: (e as Error).message });
    if (e instanceof PlanRejected) return json(400, { error: e.message });
    if ((e as Error).name === 'ConditionalCheckFailedException') return json(409, { error: 'ほかの操作で状態が変わった。取り直す' });
    throw e;
  }
}
