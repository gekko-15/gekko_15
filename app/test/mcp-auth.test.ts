// MCP サーバーの確かめの試験（計画の 7 節、4b の単体の試験）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorize, McpRejected, type McpAuthConfig } from '../lib/mcp-auth.ts';
import { exchangeConversation, issueWorkToken } from '../lib/idp.ts';
import { APPROVED, CONV_AGENT, fakeInferenceToken, makeIdp, MCP_AUD, WORK_AGENT } from './helpers.ts';

async function setup() {
  const other = { ...APPROVED, id: 'apv-2', ticket: 'W-2', startCommit: 'c'.repeat(40) };
  const t = await makeIdp([APPROVED, other]);
  const mcp: McpAuthConfig = { issuer: t.cfg.issuer, audience: MCP_AUD, jwks: t.cfg.ownJwks, getApproval: t.cfg.getApproval };
  const work = await issueWorkToken(t.cfg, { svid: await t.svid(WORK_AGENT), approvalId: APPROVED.id });
  const work2 = await issueWorkToken(t.cfg, { svid: await t.svid(WORK_AGENT), approvalId: other.id });
  const conv = await exchangeConversation(t.cfg, { subjectToken: await t.human('alice', ['developer']), actorToken: await t.svid(CONV_AGENT) });
  return { t, mcp, work, work2, conv };
}
const resultArgs = { ticket: 'W-1', startCommit: APPROVED.startCommit, diff: 'diff --git a/x b/x', report: '件数を足した' };
const status = (s: number) => (e: unknown) => e instanceof McpRejected && e.status === s;

test('作業のトークンで、承認した作業チケットの結果を置ける', async () => {
  const { mcp, work } = await setup();
  const c = await authorize(mcp, { headers: { 'X-Gekko-Token': work }, tool: 'put_result', args: resultArgs });
  assert.equal(c.sub, WORK_AGENT);
  assert.equal(c.origin.approval, 'apv-1');
});

test('人間のトークンを拒む（R-72）', async () => {
  const { t, mcp } = await setup();
  const human = await t.human('alice', ['developer']);
  await assert.rejects(authorize(mcp, { headers: { 'x-gekko-token': human }, tool: 'create_ticket', args: { title: 't' } }), status(401));
});

test('別の作業チケットのトークンで結果を置くと拒む（R-75）', async () => {
  const { mcp, work2 } = await setup();
  await assert.rejects(authorize(mcp, { headers: { 'x-gekko-token': work2 }, tool: 'put_result', args: resultArgs }), status(403));
});

test('トークンの起点と引数が合っていても、承認の記録と違えば拒む', async () => {
  const { mcp, work } = await setup();
  const revoked: McpAuthConfig = { ...mcp, getApproval: async (id) => (id === APPROVED.id ? { ...APPROVED, startCommit: 'd'.repeat(40) } : undefined) };
  await assert.rejects(authorize(revoked, { headers: { 'x-gekko-token': work }, tool: 'put_result', args: resultArgs }), status(403));
});

test('Authorization だけでトークンを送ると拒み、x-gekko-token だけを読む', async () => {
  const { mcp, work } = await setup();
  await assert.rejects(authorize(mcp, { headers: { authorization: `Bearer ${work}` }, tool: 'put_result', args: resultArgs }), status(401));
});

test('会話の AI は起票でき、作業のツールは呼べない。記録には sub と act が残る', async () => {
  const { mcp, conv } = await setup();
  const c = await authorize(mcp, { headers: { 'x-gekko-token': conv }, tool: 'create_ticket', args: { title: '件数を足す' } });
  assert.equal(c.sub, 'alice');
  assert.equal(c.act, CONV_AGENT);
  await assert.rejects(authorize(mcp, { headers: { 'x-gekko-token': conv }, tool: 'put_result', args: resultArgs }), status(403));
});

test('作業のトークンでは起票できない', async () => {
  const { mcp, work } = await setup();
  await assert.rejects(authorize(mcp, { headers: { 'x-gekko-token': work }, tool: 'create_ticket', args: { title: 't' } }), status(403));
});

test('「結果を置く」の差分に推論のトークンの形の文字列があると拒む（R-82）', async () => {
  const { mcp, work } = await setup();
  const args = { ...resultArgs, diff: `+const key = "${fakeInferenceToken()}"` };
  await assert.rejects(authorize(mcp, { headers: { 'x-gekko-token': work }, tool: 'put_result', args }), status(400));
});
