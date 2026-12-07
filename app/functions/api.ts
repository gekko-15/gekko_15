// アプリの API（API Gateway の Cognito のオーソライザーの後ろ）。チケットの下書きと読み取り、署名の passkey の登録を受ける。
// 署名は署名を確かめるサービス（functions/signature.ts）が受ける。このロールは、流れの再開もタスクトークンの読み取りもできない。
//   GET  /api/me                 利用者、役、登録した署名の passkey
//   GET  /api/tickets            チケットの一覧
//   GET  /api/tickets/{id}       チケットと、署名、ビルド、MCP サーバーへの呼び出しの記録
//   POST /api/tickets            作業、マージ、リリースのチケットを下書きで作る（変更チケットは会話の AI が起票する）
//   PUT  /api/tickets/{id}       下書きの作業チケットの計画を直す
//   POST /api/passkeys/options   署名の passkey の登録を始める
//   POST /api/passkeys           署名の passkey を登録する
import { getSeries, getTicket, listBuilds, listCalls, listPasskeys, listSignatures, listTickets, nextTicketId, putChallenge, putPasskey, putSeries, putTicket, takeChallenge } from '../lib/store.ts';
import { assertNoInferenceToken } from '../lib/secret-guard.ts';
import { publicGet } from '../lib/github.ts';
import { registrationOptions, verifyRegistration } from '../lib/passkey.ts';
import { nowIso, type MergeTicket, type ReleaseTicket, type Ticket, type WorkPlan, type WorkTicket } from '../lib/model.ts';
import { bodyOf, HttpError, json, userOf, type HttpEvent, type HttpResult } from '../lib/http.ts';

const REPO = process.env.REPO!;
const mainHead = async (): Promise<string> => (await publicGet(`/repos/${REPO}/commits/main`)).sha;

function need(groups: string[], any: string[]) {
  if (!any.some((g) => groups.includes(g))) throw new HttpError(403, `役（${any.join('、')}）がない`);
}

function checkPlan(p: any): WorkPlan {
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  const plan: WorkPlan = {
    goal: s(p?.goal), scope: s(p?.scope), done: s(p?.done), tests: s(p?.tests), rollback: s(p?.rollback),
    limits: { maxTurns: Number(p?.limits?.maxTurns ?? 30), deadlineMinutes: Number(p?.limits?.deadlineMinutes ?? 30) },
  };
  if (!(plan.limits.maxTurns > 0 && plan.limits.maxTurns <= 200)) throw new HttpError(400, 'ターンの上限は 1〜200');
  if (!(plan.limits.deadlineMinutes > 0 && plan.limits.deadlineMinutes <= 120)) throw new HttpError(400, '期限は 1〜120 分');
  return plan;
}

async function create(user: string, groups: string[], b: any): Promise<Ticket> {
  const at = nowIso();
  const base = { state: 'draft' as const, createdBy: user, createdAt: at, updatedAt: at };
  if (b.type === 'work') {
    need(groups, ['developer']);
    const change = await getTicket(String(b.changeId ?? ''));
    if (!change || change.type !== 'change') throw new HttpError(400, '変更チケットがない');
    // 系列は変更チケットごとに 1 つ。最後の採用が、次の作業の出発のコミットになる
    const seriesId = change.id.toLowerCase();
    let series = await getSeries(seriesId);
    if (!series) {
      const head = await mainHead();
      series = { id: seriesId, branch: `gekko/${seriesId}/series`, base: head, lastAdopted: head };
      await putSeries(series);
    }
    const t: WorkTicket = {
      ...base, id: await nextTicketId('work'), type: 'work', title: String(b.title ?? change.title),
      content: { changeId: change.id, series: series.id, startCommit: series.lastAdopted, plan: checkPlan(b.plan) },
    };
    return t;
  }
  if (b.type === 'merge') {
    need(groups, ['librarian', 'developer']);
    const ids: string[] = Array.isArray(b.series) ? b.series.map(String) : [];
    if (!ids.length) throw new HttpError(400, 'マージに入れる系列がない');
    const heads: Record<string, string> = {};
    for (const id of ids) {
      const s = await getSeries(id);
      if (!s || s.lastAdopted === s.base) throw new HttpError(400, `系列 ${id} に採用がない`);
      heads[id] = s.lastAdopted;
    }
    const t: MergeTicket = { ...base, id: await nextTicketId('merge'), type: 'merge', title: String(b.title ?? `マージ: ${ids.join(', ')}`), content: { series: ids, heads, base: await mainHead() } };
    return t;
  }
  if (b.type === 'release') {
    need(groups, ['librarian', 'developer']);
    const m = await getTicket<MergeTicket>(String(b.mergeId ?? ''));
    if (!m || m.type !== 'merge' || m.state !== 'done' || !m.merge) throw new HttpError(400, '終わったマージチケットがない');
    const t: ReleaseTicket = { ...base, id: await nextTicketId('release'), type: 'release', title: String(b.title ?? `リリース: ${m.id}`), content: { commit: m.merge.commit, mergeId: m.id } };
    return t;
  }
  throw new HttpError(400, '作れるのは work、merge、release のチケット');
}

async function route(event: HttpEvent): Promise<HttpResult> {
  const { user, groups } = userOf(event);
  const method = event.requestContext.http.method;
  const path = event.rawPath.replace(/^\/api/, '');
  const rp = { name: 'gekko15', id: process.env.RP_ID!, origin: process.env.APP_ORIGIN! };

  if (method === 'GET' && path === '/me') return json(200, { user, groups, passkeys: await listPasskeys(user) });
  if (method === 'GET' && path === '/tickets') return json(200, { tickets: await listTickets(), at: nowIso() });
  if (method === 'POST' && path === '/tickets') {
    const b = bodyOf(event);
    assertNoInferenceToken(b);
    const t = await create(user, groups, b);
    await putTicket(t, 'new');
    return json(201, t);
  }
  const m = path.match(/^\/tickets\/([A-Z]-\d+)$/);
  if (m && method === 'GET') {
    const t = await getTicket(m[1]);
    if (!t) throw new HttpError(404, `チケット ${m[1]} がない`);
    const [signatures, builds, calls] = await Promise.all([listSignatures(t.id), listBuilds(t.id), listCalls(t.id)]);
    return json(200, { ticket: t, signatures, builds, calls, at: nowIso() });
  }
  if (m && method === 'PUT') {
    const t = await getTicket<WorkTicket>(m[1]);
    if (!t || t.type !== 'work') throw new HttpError(404, `作業チケット ${m[1]} がない`);
    if (t.createdBy !== user) throw new HttpError(403, '作った人だけが直せる');
    const b = bodyOf(event);
    assertNoInferenceToken(b);
    t.content.plan = checkPlan(b.plan);
    if (b.title) t.title = String(b.title);
    t.updatedAt = nowIso();
    await putTicket(t, 'draft');
    return json(200, t);
  }
  if (method === 'POST' && path === '/passkeys/options') {
    const opts = await registrationOptions(rp, user, (await listPasskeys(user)).map((p) => p.credentialId));
    await putChallenge(user, opts.challenge);
    return json(200, opts);
  }
  if (method === 'POST' && path === '/passkeys') {
    const challenge = await takeChallenge(user);
    if (!challenge) throw new HttpError(400, '登録の challenge がないか、期限が切れた');
    try {
      const { credentialId, jwk } = await verifyRegistration(bodyOf(event), { challenge, origin: rp.origin, rpId: rp.id });
      await putPasskey(user, credentialId, jwk);
      return json(201, { credentialId });
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
  }
  return json(404, { error: 'not found' });
}

export async function handler(event: HttpEvent): Promise<HttpResult> {
  try {
    return await route(event);
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { error: e.message });
    if ((e as Error).name === 'InferenceTokenRejected') return json(400, { error: (e as Error).message });
    if ((e as Error).name === 'ConditionalCheckFailedException') return json(409, { error: 'ほかの操作で状態が変わった。取り直す' });
    throw e;
  }
}
