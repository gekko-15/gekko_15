// アプリの API（API Gateway の Cognito のオーソライザーの後ろ）。チケットの読み取りと下書き、計画の確かめ、チャットの読み出し、
// 会話のまとめの「違う」、署名の passkey の登録を受ける。署名は署名を確かめるサービス（functions/signature.ts）が、
// AI とのチャットはチャットの Lambda（functions/chat.ts、関数 URL で流す）が受ける。
// このロールは、流れの再開もタスクトークンの読み取りもできない。
//   GET  /api/me                      利用者、役、登録した署名の passkey
//   GET  /api/tickets                 チケットの一覧と、それぞれの「あなたの番」
//   GET  /api/tickets/{id}            チケットと、署名、ビルド、MCP サーバーへの呼び出し、チケットのチャット、AI の仕事の記録
//   POST /api/tickets                 マージかリリースのチケットを下書きで作る（文書はシステムが組み立てる）。
//                                     変更チケットは会話の AI が下書きし、作業チケットは束ね方を決めると作る（決まり A）
//   POST /api/tickets/{id}/checks     下書きの作業チケットの、計画の確かめに答える（R-18）
//   PUT  /api/tickets/{id}            下書きのリリースチケットの「失敗時に戻せる」に答える（決まり F）
//   GET  /api/tickets/{id}/result     作業チケットの差分と報告（記録のバケットから読む）
//   GET  /api/tickets/{id}/diff       マージとリリースのチケットの差分（GitHub の公開の API から読む）
//   POST /api/work                    一覧で選んだ変更チケットを、作業チケットに束ねる（計画の仕事を積む。判断 26）
//   GET  /api/bundles                 束ね方の案と、案の仕事
//   POST /api/bundles/request         束ね方の案の仕事を頼む（4c は頼みの道だけ。動いている間は断る）
//   POST /api/bundles/{id}/adopt      案を採用して、作業チケットに束ねる
//   POST /api/tickets/{id}/planjob    失敗した計画の下書きの仕事を、頼み直す
//   GET  /api/conversation            自分の全体の会話（発言と返事の直近 50 件）と、会話のまとめ
//   POST /api/conversation/wrong      まとめの行を「違う」とする（R-11、R-12）。次のターンでまとめを必ず更新する
//   POST /api/conversation/dismiss    まとめの「確かめ直す」の行を外す（R-12）
//   POST /api/passkeys/options        署名の passkey の登録を始める
//   POST /api/passkeys                署名の passkey を登録する
import {
  convTopic, getObjectText, getSeries, getSummary, getTicket, listBuilds, listBundles, listCalls, listJobs, listMessages, listPasskeys, listSignatures, listTickets,
  nextTicketId, putBundle, putChallenge, putPasskey, putSeries, putSummary, putTicket, takeChallenge, ticketTopic,
} from '../lib/store.ts';
import { bundleIntoWork } from '../lib/bundle-work.ts';
import { enqueuePlanJob, JobRefused, requestBundlesJob } from '../lib/jobs.ts';
import { blank, dismissRecheck, markWrong } from '../lib/summary.ts';
import { assertNoInferenceToken } from '../lib/secret-guard.ts';
import { publicGet } from '../lib/github.ts';
import { registrationOptions, verifyRegistration } from '../lib/passkey.ts';
import { enrollmentRefusal, registrationRefusal, unusablePassword } from '../lib/login-passkey.ts';
import { AdminSetUserPasswordCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { answerCheck, PlanRejected } from '../lib/plan.ts';
import { changeStatus, draftMerge, draftRelease, yourTurn, type DraftDeps } from '../lib/tickets.ts';
import { ticketDiffs } from '../lib/diffs.ts';
import { nowIso, type Bundle, type MergeTicket, type ReleaseTicket, type Ticket, type WorkTicket } from '../lib/model.ts';
import { readResult } from '../lib/builds.ts';
import { bodyOf, HttpError, json, userOf, type HttpEvent, type HttpResult } from '../lib/http.ts';

const REPO = process.env.REPO!;
const cognito = new CognitoIdentityProviderClient({});
const mainHead = async (): Promise<string> => (await publicGet(`/repos/${REPO}/commits/main`)).sha;
const deps: DraftDeps = { listTickets, getSeries, putSeries, mainHead, nextTicketId, now: nowIso };

function need(groups: string[], any: string[]) {
  if (!any.some((g) => groups.includes(g))) throw new HttpError(403, `役（${any.join('、')}）がない`);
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
    const [all, bundles] = await Promise.all([listTickets(), listBundles()]);
    const tickets = all.map((t) => ({ ...t, yourTurn: yourTurn(t, user, groups), status: statusOf(t, all, bundles) }));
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
  if (method === 'POST' && path === '/work') {
    need(groups, ['developer']);
    const b = bodyOf(event);
    return json(201, await bundleIntoWork({ user, changeIds: b.changeIds, title: b.title }));
  }
  if (method === 'GET' && path === '/bundles') {
    const [bundles, jobs] = await Promise.all([listBundles(), listJobs('repo')]);
    return json(200, { bundles: bundles.sort((a, b) => (a.status === 'active' ? 0 : 1) - (b.status === 'active' ? 0 : 1) || b.at.localeCompare(a.at)), jobs: jobs.slice(-5), at: nowIso() });
  }
  if (method === 'POST' && path === '/bundles/request') {
    need(groups, ['developer']);
    return json(202, (await requestBundlesJob(user)).job);
  }
  const adopt = path.match(/^\/bundles\/(B-\d+)\/adopt$/);
  if (adopt && method === 'POST') {
    need(groups, ['developer']);
    const b = (await listBundles()).find((x) => x.id === adopt[1]);
    if (!b || b.status !== 'active') throw new HttpError(409, `案 ${adopt[1]} は出ていない`);
    const work = await bundleIntoWork({ user, changeIds: b.changeIds, title: bodyOf(event).title });
    await putBundle({ ...b, status: 'adopted', adoptedAs: work.id, withdrawnReason: undefined, endedAt: nowIso() });
    return json(201, work);
  }
  const m = path.match(/^\/tickets\/([A-Z]-\d+)(\/[a-z]+)?$/);
  const id = m?.[1] ?? '';
  const sub = m?.[2] ?? '';
  if (m && !sub && method === 'GET') {
    const t = await getTicket(id);
    if (!t) throw new HttpError(404, `チケット ${id} がない`);
    const [signatures, builds, calls, chat, jobs] = await Promise.all([listSignatures(t.id), listBuilds(t.id), listCalls(t.id), listMessages(ticketTopic(t.id)), listJobs(t.id)]);
    const status = t.type === 'change' && t.filed ? statusOf(t, await listTickets(), await listBundles()) : undefined;
    return json(200, { ticket: { ...t, yourTurn: yourTurn(t, user, groups), status }, signatures, builds, calls, chat, jobs, at: nowIso() });
  }
  if (m && sub === '/planjob' && method === 'POST') {
    const t = await getTicket<WorkTicket>(id);
    if (!t || t.type !== 'work') throw new HttpError(404, `作業チケット ${id} がない`);
    if (t.createdBy !== user || !groups.includes('developer')) throw new HttpError(403, '頼み直せるのは、作業チケットを持つ開発者');
    if (t.state !== 'draft' || t.content.plan) throw new HttpError(409, '計画の下書きを頼み直せるのは、提出の前で計画がないときだけ');
    const jobs = await listJobs(t.id);
    if (jobs.some((j) => j.status === 'requested' || j.status === 'running')) throw new HttpError(409, '計画の下書きの仕事が動いている');
    return json(202, (await enqueuePlanJob(t.id, user, true)).job);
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
    const t = await getTicket(id);
    if (!t || t.type === 'change') throw new HttpError(404, `作業、マージ、リリースのチケット ${id} がない`);
    const builds = await buildResults(t.id);
    if (t.type === 'work') {
      const w = t as WorkTicket;
      if (!w.result) return json(200, { ticketId: t.id, type: t.type, builds, failure: t.failure ?? null, at: nowIso() });
      const [diff, report] = await Promise.all([getObjectText('RECORD_BUCKET', w.result.diffKey), getObjectText('RECORD_BUCKET', w.result.reportKey)]);
      return json(200, { ticketId: t.id, type: t.type, diff, report, diffSha256: w.result.diffSha256, builds, failure: t.failure ?? null, at: w.result.at });
    }
    const outcome = t.type === 'merge' ? (t as MergeTicket).merge ?? null : (t as ReleaseTicket).release ?? null;
    return json(200, { ticketId: t.id, type: t.type, outcome, builds, failure: t.failure ?? null, at: nowIso() });
  }
  if (m && sub === '/diff' && method === 'GET') {
    const t = await getTicket(id);
    if (!t || (t.type !== 'merge' && t.type !== 'release')) throw new HttpError(404, `マージかリリースのチケット ${id} がない`);
    return json(200, { ticketId: t.id, diffs: await ticketDiffs(REPO, t, await listTickets()), at: nowIso() });
  }
  if (method === 'GET' && path === '/conversation') {
    const [messages, summary] = await Promise.all([listMessages(convTopic(user)), getSummary(user)]);
    return json(200, { messages, summary: summary ?? blank(), at: nowIso() });
  }
  if (method === 'POST' && (path === '/conversation/wrong' || path === '/conversation/dismiss')) {
    need(groups, ['developer']);
    const b = bodyOf(event);
    const c = (await getSummary(user)) ?? blank();
    const version = c.version ?? 0;
    try {
      if (path === '/conversation/wrong') markWrong(c, String(b.sec ?? ''), String(b.key ?? ''));
      else dismissRecheck(c, String(b.key ?? ''));
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    c.updatedAt = nowIso();
    if (!(await putSummary(user, c, version))) throw new HttpError(409, 'まとめがほかの操作で変わった。取り直す');
    return json(200, { summary: { ...c, version: version + 1 } });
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
    if (e instanceof JobRefused) return json(e.status, { error: e.message });
    if ((e as Error).name === 'ConditionalCheckFailedException') return json(409, { error: 'ほかの操作で状態が変わった。取り直す' });
    throw e;
  }
}

/** チケットのビルドと、ランナーが置いた結果（合否、ステップ、出力の末尾）。出力の末尾は、推論のトークンの形を伏せて返す。 */
async function buildResults(ticketId: string) {
  const list = (await listBuilds(ticketId)).sort((a, b) => a.at.localeCompare(b.at));
  return Promise.all(list.map(async (b) => {
    const r = b.resultKey ? await readResult(b.resultKey) : undefined;
    const steps = Array.isArray(r?.steps) ? (r!.steps as any[]).map((s) => ({ name: String(s.step ?? s.name ?? ''), exitCode: s.exitCode ?? null, tail: maskTokens(String(s.tail ?? '')) })) : undefined;
    return {
      purpose: b.purpose, buildId: b.buildId, status: b.status, at: b.at,
      result: r ? { passed: r.passed, exitCode: r.exitCode, command: r.command ?? null, runningVersion: r.runningVersion ?? null, steps, tail: maskTokens(String(r.tail ?? '')) } : null,
    };
  }));
}
/** 起票した変更チケットの状態（決まり H）。保存した state でなく、記録から求める。ほかのチケットは保存した state のまま。 */
const statusOf = (t: Ticket, all: Ticket[], bundles: Bundle[]) => (t.type === 'change' && t.filed ? changeStatus(t, all, bundles) : undefined);
const maskTokens = (s: string) => s.replace(/sk-ant-[A-Za-z0-9_-]+/g, 'sk-ant-…（伏せた）');

