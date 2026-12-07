// passkey の失効（R-95）の試験。DynamoDB の送信を、試験の中の表に差し替える。
// 失効した passkey は、ログインと新しい署名（getPasskey の既定）に使えず、監査（includeRevoked）では引ける。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { getPasskey, listAllPasskeys, listPasskeys, revokePasskeys } from '../lib/store.ts';

process.env.TABLE_NAME = 'test-table';
process.env.AWS_REGION = 'us-east-1';
const items = new Map<string, Record<string, unknown>>();
const key = (k: { pk: string; sk: string }) => `${k.pk}|${k.sk}`;
const jwk = { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' };
items.set('U#alice|PK#a1', { pk: 'U#alice', sk: 'PK#a1', credentialId: 'a1', jwk, createdAt: '2026-01-01T00:00:00Z' });
items.set('U#alice|PK#a2', { pk: 'U#alice', sk: 'PK#a2', credentialId: 'a2', jwk, createdAt: '2026-01-02T00:00:00Z' });

DynamoDBDocumentClient.prototype.send = (async (cmd: { constructor: { name: string }; input: any }) => {
  const i = cmd.input;
  switch (cmd.constructor.name) {
    case 'GetCommand':
      return { Item: items.get(key(i.Key)) };
    case 'QueryCommand':
      return { Items: [...items.values()].filter((it) => it.pk === i.ExpressionAttributeValues[':p'] && String(it.sk).startsWith(i.ExpressionAttributeValues[':s'])) };
    case 'UpdateCommand': {
      const it = items.get(key(i.Key));
      if (!it || it.revokedAt) throw Object.assign(new Error('条件に合わない'), { name: 'ConditionalCheckFailedException' });
      it.revokedAt = i.ExpressionAttributeValues[':at'];
      return {};
    }
    default:
      throw new Error(`試験にない操作: ${cmd.constructor.name}`);
  }
}) as never;

test('失効させると、有効な一覧と既定の引き当てから外れ、監査の引き当てには残る', async () => {
  assert.equal((await listPasskeys('alice')).length, 2);
  assert.equal(await revokePasskeys('alice'), 2);
  assert.equal((await listPasskeys('alice')).length, 0);
  assert.equal(await getPasskey('alice', 'a1'), undefined);
  assert.deepEqual(await getPasskey('alice', 'a1', { includeRevoked: true }), jwk);
  assert.ok((await listAllPasskeys('alice')).every((p) => p.revokedAt));
});

test('失効したものを、もう一度失効させない', async () => {
  assert.equal(await revokePasskeys('alice'), 0);
});
