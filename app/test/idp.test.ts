// IdP の試験（計画の 7 節、4b の単体の試験。U8 の単体の分を含む）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeJwt, SignJWT } from 'jose';
import { exchangeConversation, exchangeDownstream, issueWorkToken, IdpRejected, type GekkoClaims } from '../lib/idp.ts';
import { APPROVED, CONV_AGENT, makeIdp, makeIssuer, MCP_AUD, WORK_AGENT } from './helpers.ts';

const rejects = (p: Promise<unknown>, re?: RegExp) => assert.rejects(p, (e: Error) => e instanceof IdpRejected && (!re || re.test(e.message)));

test('正しい JWT-SVID と承認の記録で、scope と gekko_origin の入った作業のトークンを出す', async () => {
  const t = await makeIdp([APPROVED]);
  const token = await issueWorkToken(t.cfg, { svid: await t.svid(WORK_AGENT), approvalId: APPROVED.id });
  const c = decodeJwt(token) as GekkoClaims;
  assert.equal(c.iss, t.cfg.issuer);
  assert.equal(c.aud, MCP_AUD);
  assert.equal(c.sub, WORK_AGENT);
  assert.equal(c.scope, 'work');
  assert.deepEqual(c.gekko_origin, { user: 'bob', approval: 'apv-1', ticket: 'W-1', start_commit: APPROVED.startCommit });
});

test('JWT-SVID の署名、iss、aud、exp、sub のどれかが外れると拒む', async () => {
  const t = await makeIdp([APPROVED]);
  const other = await makeIssuer(t.sts.iss, 'RS256', 'sts-1'); // 同じ iss と kid を名乗る別の鍵
  const cases = {
    署名: await other.mint({ sub: WORK_AGENT }, { aud: 'gekko15-idp' }),
    iss: await t.svid(WORK_AGENT, { iss: 'https://other.example' }),
    aud: await t.svid(WORK_AGENT, { aud: 'someone-else' }),
    exp: await t.svid(WORK_AGENT, { expIn: -60 }),
    登録のない_sub: await t.svid('spiffe://example.aws.internal/bedrock-agentcore/runtime/unknown'),
  };
  for (const [name, svid] of Object.entries(cases)) {
    await assert.rejects(issueWorkToken(t.cfg, { svid, approvalId: APPROVED.id }), IdpRejected, name);
  }
});

test('承認のない作業チケット、取り消された承認では出さない（R-74）', async () => {
  const t = await makeIdp([{ ...APPROVED, id: 'apv-x', status: 'revoked' }]);
  const svid = await t.svid(WORK_AGENT);
  await rejects(issueWorkToken(t.cfg, { svid, approvalId: 'apv-none' }), /承認の記録がない/);
  await rejects(issueWorkToken(t.cfg, { svid, approvalId: 'apv-x' }), /有効でない/);
});

test('JWT-SVID でない資格情報には出さない（ロールの単位のトークン、人間のトークン）', async () => {
  const t = await makeIdp([APPROVED]);
  // 同じ STS が実行ロールの単位で出したトークン。sub が SPIFFE ID でない（段階 2.7 の検査）
  const roleToken = await t.sts.mint({ sub: 'arn:aws:iam::account:role/runtime-role' }, { aud: 'gekko15-idp' });
  await rejects(issueWorkToken(t.cfg, { svid: roleToken, approvalId: APPROVED.id }), /SPIFFE/);
  await rejects(issueWorkToken(t.cfg, { svid: await t.human('alice', ['developer']), approvalId: APPROVED.id }));
});

test('会話のエージェントの JWT-SVID では、作業のトークンを出さない', async () => {
  const t = await makeIdp([APPROVED]);
  await rejects(issueWorkToken(t.cfg, { svid: await t.svid(CONV_AGENT), approvalId: APPROVED.id }), /作業のロール/);
});

test('会話の交換で、sub が人間、act がエージェント、scope が重なる部分になる（R-76、U8）', async () => {
  const t = await makeIdp();
  const token = await exchangeConversation(t.cfg, { subjectToken: await t.human('alice', ['developer']), actorToken: await t.svid(CONV_AGENT) });
  const c = decodeJwt(token) as GekkoClaims;
  assert.equal(c.sub, 'alice');
  assert.deepEqual(c.act, { sub: CONV_AGENT });
  assert.equal(c.scope, 'ticket:read ticket:create work:draft');
  assert.deepEqual(c.gekko_origin, { user: 'alice' });

  // 承認者の役には起票の権限がないので、重なる部分は読むことだけになる
  const bob = decodeJwt(await exchangeConversation(t.cfg, { subjectToken: await t.human('bob', ['approver']), actorToken: await t.svid(CONV_AGENT) })) as GekkoClaims;
  assert.equal(bob.scope, 'ticket:read');
});

test('会話の交換で、actor が JWT-SVID でないか、subject がアクセストークンでなければ拒む', async () => {
  const t = await makeIdp();
  const alice = await t.human('alice', ['developer']);
  await rejects(exchangeConversation(t.cfg, { subjectToken: alice, actorToken: alice }));
  await rejects(exchangeConversation(t.cfg, { subjectToken: alice, actorToken: await t.svid(WORK_AGENT) }), /会話のロール/);
  await rejects(exchangeConversation(t.cfg, { subjectToken: await t.human('alice', ['developer'], { token_use: 'id' }), actorToken: await t.svid(CONV_AGENT) }), /アクセストークン/);
  await rejects(exchangeConversation(t.cfg, { subjectToken: await t.human('eve', []), actorToken: await t.svid(CONV_AGENT) }), /重なる部分/);
});

test('先のサービス宛ての交換で、aud が変わり、範囲が狭まり、gekko_origin が変わらない（R-77）', async () => {
  const t = await makeIdp();
  const conv = await exchangeConversation(t.cfg, { subjectToken: await t.human('alice', ['developer']), actorToken: await t.svid(CONV_AGENT) });
  const down = decodeJwt(await exchangeDownstream(t.cfg, { subjectToken: conv, audience: 'gekko15-tickets', scope: ['ticket:create'] })) as GekkoClaims;
  const before = decodeJwt(conv) as GekkoClaims;
  assert.equal(down.aud, 'gekko15-tickets');
  assert.equal(down.scope, 'ticket:create');
  assert.equal(down.sub, before.sub);
  assert.deepEqual(down.act, before.act);
  assert.deepEqual(down.gekko_origin, before.gekko_origin);
});

test('先のサービス宛ての交換で、範囲を広げる要求と、ほかの発行元のトークンを拒む', async () => {
  const t = await makeIdp([APPROVED]);
  const work = await issueWorkToken(t.cfg, { svid: await t.svid(WORK_AGENT), approvalId: APPROVED.id });
  await rejects(exchangeDownstream(t.cfg, { subjectToken: work, audience: 'gekko15-build', scope: ['work', 'ticket:create'] }), /広い範囲/);
  const forged = await new SignJWT({ sub: WORK_AGENT, scope: 'work', gekko_origin: { user: 'x' } })
    .setProtectedHeader({ alg: 'ES256', kid: 'gekko-1' }).setIssuer(t.cfg.issuer).setAudience(MCP_AUD).setExpirationTime('5m')
    .sign((await makeIssuer('x', 'ES256', 'gekko-1')).privateKey);
  await rejects(exchangeDownstream(t.cfg, { subjectToken: forged, audience: 'gekko15-build', scope: ['work'] }));
});
