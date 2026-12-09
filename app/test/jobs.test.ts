// AI の仕事の試験（4c-1c。判断 25、26）。仕事のトークン、仕事のツールの確かめ、束ね方の案と計画の下書きの形を確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeJwt } from 'jose';
import { exchangeConversation, issueJobToken, IdpRejected, type GekkoClaims } from '../lib/idp.ts';
import { authorize, McpRejected, type McpAuthConfig } from '../lib/mcp-auth.ts';
import { checkBundles, MAX_ACTIVE_BUNDLES } from '../lib/bundles.ts';
import { checkDraft, PlanRejected } from '../lib/plan.ts';
import { jobId, jobTarget } from '../lib/store.ts';
import type { Bundle } from '../lib/model.ts';
import { CONV_AGENT, makeIdp, MCP_AUD, REPORT_AGENT, WORK_AGENT } from './helpers.ts';

const PLAN_JOB = 'plan:W-1:work-drafted';
const BUNDLES_JOB = 'bundles:repo:requested-1';
const idpRejects = (p: Promise<unknown>, re?: RegExp) => assert.rejects(p, (e: Error) => e instanceof IdpRejected && (!re || re.test(e.message)));
const status = (s: number) => (e: unknown) => e instanceof McpRejected && e.status === s;

async function setup() {
  const t = await makeIdp();
  const mcp: McpAuthConfig = { issuer: t.cfg.issuer, audience: MCP_AUD, jwks: t.cfg.ownJwks, getApproval: t.cfg.getApproval, getJob: t.cfg.getJob };
  const planToken = await issueJobToken(t.cfg, { svid: await t.svid(REPORT_AGENT), jobId: PLAN_JOB });
  const bundlesToken = await issueJobToken(t.cfg, { svid: await t.svid(REPORT_AGENT), jobId: BUNDLES_JOB });
  return { t, mcp, planToken, bundlesToken };
}

// --- IdP: 仕事のトークン ---
test('動いている計画の仕事に、plan:write と、依頼した人・仕事・対象の起点を持つトークンを出す', async () => {
  const { planToken } = await setup();
  const c = decodeJwt(planToken) as GekkoClaims;
  assert.equal(c.sub, REPORT_AGENT);
  assert.equal(c.aud, MCP_AUD);
  assert.equal(c.scope, 'plan:write');
  assert.equal(c.act, undefined); // 仕事は人の代理でなく、システムとして動く（判断 25）
  assert.deepEqual(c.gekko_origin, { user: 'alice', job: PLAN_JOB, ticket: 'W-1' });
});

test('束ね方の案の仕事には bundles:write だけを出し、起点にチケットを入れない', async () => {
  const { bundlesToken } = await setup();
  const c = decodeJwt(bundlesToken) as GekkoClaims;
  assert.equal(c.scope, 'bundles:write');
  assert.deepEqual(c.gekko_origin, { user: 'alice', job: BUNDLES_JOB });
});

test('動いていない仕事、記録にない仕事には出さない', async () => {
  const t = await makeIdp();
  await idpRejects(issueJobToken(t.cfg, { svid: await t.svid(REPORT_AGENT), jobId: 'plan:W-2:work-drafted' }), /動いていない/);
  await idpRejects(issueJobToken(t.cfg, { svid: await t.svid(REPORT_AGENT), jobId: 'plan:W-9:work-drafted' }), /記録がない/);
  t.jobs[PLAN_JOB].status = 'requested';
  await idpRejects(issueJobToken(t.cfg, { svid: await t.svid(REPORT_AGENT), jobId: PLAN_JOB }), /動いていない/);
});

test('報告のロールでないエージェントには、仕事のトークンを出さない', async () => {
  const t = await makeIdp();
  await idpRejects(issueJobToken(t.cfg, { svid: await t.svid(WORK_AGENT), jobId: PLAN_JOB }), /報告のロール/);
  await idpRejects(issueJobToken(t.cfg, { svid: await t.svid(CONV_AGENT), jobId: PLAN_JOB }), /報告のロール/);
});

test('報告のエージェントは、人の代理の会話のトークンを受け取れない', async () => {
  const t = await makeIdp();
  await idpRejects(exchangeConversation(t.cfg, { subjectToken: await t.human('alice', ['developer']), actorToken: await t.svid(REPORT_AGENT), scene: 'conversation' }));
});

// --- MCP: 仕事のツール ---
const draft = {
  purpose: '件数を数える', goal: '件数の表示を足す', done: ['試験が通る'], cutoff: { maxTurns: 20, deadlineMinutes: 30 }, steps: ['関数を足す'], notes: '',
};

test('計画の仕事のトークンで、対象の作業チケットに計画の下書きを置ける', async () => {
  const { mcp, planToken } = await setup();
  const c = await authorize(mcp, { headers: { 'x-gekko-token': planToken }, tool: 'put_plan_draft', args: { ticket: 'W-1', plan: draft } });
  assert.equal(c.origin.job, PLAN_JOB);
});

test('仕事の対象と違うチケットへの書き込みを拒む', async () => {
  const { mcp, planToken } = await setup();
  await assert.rejects(authorize(mcp, { headers: { 'x-gekko-token': planToken }, tool: 'put_plan_draft', args: { ticket: 'W-2', plan: draft } }), status(403));
});

test('仕事の種類と違うツールを拒む（計画の仕事で束ね方の案、束ね方の仕事で計画）', async () => {
  const { mcp, planToken, bundlesToken } = await setup();
  await assert.rejects(authorize(mcp, { headers: { 'x-gekko-token': planToken }, tool: 'put_bundles', args: {} }), status(403));
  await assert.rejects(authorize(mcp, { headers: { 'x-gekko-token': bundlesToken }, tool: 'put_plan_draft', args: { ticket: 'W-1' } }), status(403));
});

test('トークンを出した後に仕事が終わったら、書き込みを拒む', async () => {
  const { t, mcp, bundlesToken } = await setup();
  await authorize(mcp, { headers: { 'x-gekko-token': bundlesToken }, tool: 'put_bundles', args: {} });
  t.jobs[BUNDLES_JOB].status = 'failed';
  await assert.rejects(authorize(mcp, { headers: { 'x-gekko-token': bundlesToken }, tool: 'put_bundles', args: {} }), status(403));
});

test('仕事のトークンでは、会話と作業のツールを使えない', async () => {
  const { mcp, planToken } = await setup();
  for (const tool of ['draft_change', 'update_plan_draft', 'propose_choices', 'put_result']) {
    await assert.rejects(authorize(mcp, { headers: { 'x-gekko-token': planToken }, tool, args: { ticket: 'W-1' } }), status(403), tool);
  }
});

test('会話のトークン（計画の場面）では、仕事のツールを使えない', async () => {
  const { t, mcp } = await setup();
  const plan = await exchangeConversation(t.cfg, { subjectToken: await t.human('alice', ['developer']), actorToken: await t.svid(CONV_AGENT), scene: 'plan', ticket: 'W-1' });
  await assert.rejects(authorize(mcp, { headers: { 'x-gekko-token': plan }, tool: 'put_plan_draft', args: { ticket: 'W-1', plan: draft } }), status(403));
});

// --- 束ね方の案の形（R-96〜R-100、R-104） ---
const bundle = (id: string, status: Bundle['status'] = 'active'): Bundle => ({
  id, viewpoint: '観点', difference: '違い', changeIds: ['C-1'], reason: '理由', status, job: BUNDLES_JOB, at: '2026-12-09T00:00:00Z',
});
const proposal = (changeIds: string[], extra: Record<string, unknown> = {}) => ({ viewpoint: '同じ画面', difference: 'まとめる', changeIds, reason: '同じファイル', ...extra });
const OPEN = new Set(['C-1', 'C-2', 'C-3', 'C-4', 'C-5', 'C-6']);
const bundleRejects = (f: () => unknown, re: RegExp) => assert.throws(f, (e: Error) => e instanceof PlanRejected && re.test(e.message));

test('起票した未着手の変更チケットを 1〜5 件まとめた案を受ける', () => {
  const r = checkBundles([], OPEN, { add: [proposal(['C-1', 'C-2', 'C-2'])] });
  assert.deepEqual(r.add[0].changeIds, ['C-1', 'C-2']);
  assert.deepEqual(r.withdraw, []);
});

test('未着手でない変更チケット、6 件以上、空の案を拒む', () => {
  bundleRejects(() => checkBundles([], OPEN, { add: [proposal(['C-1', 'C-9'])] }), /C-9/);
  bundleRejects(() => checkBundles([], OPEN, { add: [proposal(['C-1', 'C-2', 'C-3', 'C-4', 'C-5', 'C-6'])] }), /1〜5 件/);
  bundleRejects(() => checkBundles([], OPEN, { add: [proposal([])] }), /1〜5 件/);
  bundleRejects(() => checkBundles([], OPEN, { add: [proposal(['C-1'], { reason: ' ' })] }), /理由が空/);
});

test(`出ている案は ${MAX_ACTIVE_BUNDLES} つまで。取り下げと直しで空いた分は数えない`, () => {
  const active = ['B-1', 'B-2', 'B-3', 'B-4'].map((id) => bundle(id));
  checkBundles(active, OPEN, { add: [proposal(['C-1'])] });
  bundleRejects(() => checkBundles(active, OPEN, { add: [proposal(['C-1']), proposal(['C-2'])] }), /5 つまで/);
  const r = checkBundles(active, OPEN, { add: [proposal(['C-1']), proposal(['C-2'], { replaces: 'B-1' })] });
  assert.equal(r.add[1].replaces, 'B-1');
  checkBundles(active, OPEN, { add: [proposal(['C-1']), proposal(['C-2'])], withdraw: [{ id: 'B-2', reason: '古い' }] });
});

test('取り下げと直しは、出ている案だけ。取り下げには理由が要る', () => {
  const active = [bundle('B-1'), bundle('B-2', 'adopted')];
  bundleRejects(() => checkBundles(active, OPEN, { withdraw: [{ id: 'B-2', reason: '古い' }] }), /出ている案でない/);
  bundleRejects(() => checkBundles(active, OPEN, { add: [proposal(['C-1'], { replaces: 'B-9' })] }), /出ている案でない/);
  bundleRejects(() => checkBundles(active, OPEN, { withdraw: [{ id: 'B-1' }] }), /理由が空/);
  bundleRejects(() => checkBundles(active, OPEN, {}), /足す案も取り下げる案もない/);
});

// --- 計画の下書きの形 ---
const checks = [
  { section: 'goal', question: '目標は', options: [{ label: '件数', reason: '小さい', recommended: true, value: '件数の表示を足す' }, { label: '一覧', reason: '大きい', value: '一覧を作る' }] },
  { section: 'cutoff', question: '上限は', options: [{ label: '20 回', reason: '足りる', recommended: true, value: { maxTurns: 20, deadlineMinutes: 30 } }, { label: '60 回', reason: '余裕', value: { maxTurns: 60, deadlineMinutes: 60 } }] },
];

test('計画の下書きは、推奨の選択肢の値が計画の節と同じときだけ受ける', () => {
  const r = checkDraft(draft, checks);
  assert.equal(r.checks.length, 2);
  bundleRejects(() => checkDraft({ ...draft, goal: '別の目標' }, checks), /推奨の値が、計画の 目標 と違う/);
  bundleRejects(() => checkDraft({ ...draft, cutoff: { maxTurns: 61, deadlineMinutes: 30 } }, checks), /ターンの上限/);
});

// --- 仕事の ID ---
test('仕事の ID は「種類:対象:きっかけ」で、対象を取り出せる', () => {
  assert.equal(jobId('plan', 'W-1', 'work-drafted'), PLAN_JOB);
  assert.equal(jobTarget(PLAN_JOB), 'W-1');
  assert.equal(jobTarget(BUNDLES_JOB), 'repo');
  assert.throws(() => jobId('plan', 'w-1', 'x'));
  assert.throws(() => jobId('plan', 'W-1', 'Bad Trigger'));
  assert.throws(() => jobTarget('plan'));
});
