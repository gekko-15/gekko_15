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

test('会話の交換で、sub が人間、act がエージェント、scope が人の役と場面の重なる部分になる（R-76、R-109、U8）', async () => {
  const t = await makeIdp();
  const token = await exchangeConversation(t.cfg, { subjectToken: await t.human('alice', ['developer']), actorToken: await t.svid(CONV_AGENT), scene: 'conversation' });
  const c = decodeJwt(token) as GekkoClaims;
  assert.equal(c.sub, 'alice');
  assert.deepEqual(c.act, { sub: CONV_AGENT });
  assert.equal(c.scope, 'ticket:read card change:draft');
  assert.deepEqual(c.gekko_origin, { user: 'alice', scene: 'conversation' });

  const draft = decodeJwt(await exchangeConversation(t.cfg, { subjectToken: await t.human('alice', ['developer']), actorToken: await t.svid(CONV_AGENT), scene: 'draft', ticket: 'C-1' })) as GekkoClaims;
  assert.equal(draft.scope, 'ticket:read card draft:edit');
  assert.deepEqual(draft.gekko_origin, { user: 'alice', scene: 'draft', ticket: 'C-1' });
  const plan = decodeJwt(await exchangeConversation(t.cfg, { subjectToken: await t.human('alice', ['developer']), actorToken: await t.svid(CONV_AGENT), scene: 'plan', ticket: 'W-1' })) as GekkoClaims;
  assert.equal(plan.scope, 'ticket:read card plan:edit');

  // 承認者が尋ねる場面では、読むことだけになる
  const bob = decodeJwt(await exchangeConversation(t.cfg, { subjectToken: await t.human('bob', ['approver']), actorToken: await t.svid(CONV_AGENT), scene: 'ask', ticket: 'W-1' })) as GekkoClaims;
  assert.equal(bob.scope, 'ticket:read');
  assert.deepEqual(bob.gekko_origin, { user: 'bob', scene: 'ask', ticket: 'W-1' });
});

test('場面を記録で確かめ、他人のチケットや提出後の計画を書く場面のトークンは出さない（R-109）', async () => {
  const t = await makeIdp();
  const svid = () => t.svid(CONV_AGENT);
  const bob = await t.human('bob', ['developer', 'approver']);
  const alice = await t.human('alice', ['developer']);
  await rejects(exchangeConversation(t.cfg, { subjectToken: bob, actorToken: await svid(), scene: 'plan', ticket: 'W-1' }), /自分の提出の前の作業チケット/);
  await rejects(exchangeConversation(t.cfg, { subjectToken: bob, actorToken: await svid(), scene: 'draft', ticket: 'C-1' }), /自分の変更チケット/);
  await rejects(exchangeConversation(t.cfg, { subjectToken: alice, actorToken: await svid(), scene: 'plan', ticket: 'W-2' }), /提出の前/);
  await rejects(exchangeConversation(t.cfg, { subjectToken: alice, actorToken: await svid(), scene: 'plan' }), /チケットが要る/);
  await rejects(exchangeConversation(t.cfg, { subjectToken: alice, actorToken: await svid(), scene: 'conversation', ticket: 'C-1' }), /チケットは付かない/);
  await rejects(exchangeConversation(t.cfg, { subjectToken: alice, actorToken: await svid(), scene: 'admin' }), /知らない場面/);
  await rejects(exchangeConversation(t.cfg, { subjectToken: alice, actorToken: await svid(), scene: 'ask', ticket: 'W-9' }), /ない/);
  // 監査者の役だけの人には、全体の会話の場面でも、読むことだけを出す
  const carol = decodeJwt(await exchangeConversation(t.cfg, { subjectToken: await t.human('carol', ['auditor']), actorToken: await svid(), scene: 'conversation' })) as GekkoClaims;
  assert.equal(carol.scope, 'ticket:read');
});

test('会話の交換で、actor が JWT-SVID でないか、subject がアクセストークンでなければ拒む', async () => {
  const t = await makeIdp();
  const alice = await t.human('alice', ['developer']);
  await rejects(exchangeConversation(t.cfg, { subjectToken: alice, actorToken: alice, scene: 'conversation' }));
  await rejects(exchangeConversation(t.cfg, { subjectToken: alice, actorToken: await t.svid(WORK_AGENT), scene: 'conversation' }), /会話のロール/);
  await rejects(exchangeConversation(t.cfg, { subjectToken: await t.human('alice', ['developer'], { token_use: 'id' }), actorToken: await t.svid(CONV_AGENT), scene: 'conversation' }), /アクセストークン/);
  await rejects(exchangeConversation(t.cfg, { subjectToken: await t.human('eve', []), actorToken: await t.svid(CONV_AGENT), scene: 'conversation' }), /重なる部分/);
});

test('先のサービス宛ての交換で、aud が変わり、範囲が狭まり、gekko_origin が変わらない（R-77）', async () => {
  const t = await makeIdp();
  const conv = await exchangeConversation(t.cfg, { subjectToken: await t.human('alice', ['developer']), actorToken: await t.svid(CONV_AGENT), scene: 'conversation' });
  const down = decodeJwt(await exchangeDownstream(t.cfg, { subjectToken: conv, audience: 'gekko15-tickets', scope: ['change:draft'] })) as GekkoClaims;
  const before = decodeJwt(conv) as GekkoClaims;
  assert.equal(down.aud, 'gekko15-tickets');
  assert.equal(down.scope, 'change:draft');
  assert.equal(down.sub, before.sub);
  assert.deepEqual(down.act, before.act);
  assert.deepEqual(down.gekko_origin, before.gekko_origin);
});

test('先のサービス宛ての交換で、範囲を広げる要求と、ほかの発行元のトークンを拒む', async () => {
  const t = await makeIdp([APPROVED]);
  const work = await issueWorkToken(t.cfg, { svid: await t.svid(WORK_AGENT), approvalId: APPROVED.id });
  await rejects(exchangeDownstream(t.cfg, { subjectToken: work, audience: 'gekko15-build', scope: ['work', 'change:draft'] }), /広い範囲/);
  const forged = await new SignJWT({ sub: WORK_AGENT, scope: 'work', gekko_origin: { user: 'x' } })
    .setProtectedHeader({ alg: 'ES256', kid: 'gekko-1' }).setIssuer(t.cfg.issuer).setAudience(MCP_AUD).setExpirationTime('5m')
    .sign((await makeIssuer('x', 'ES256', 'gekko-1')).privateKey);
  await rejects(exchangeDownstream(t.cfg, { subjectToken: forged, audience: 'gekko15-build', scope: ['work'] }));
});
