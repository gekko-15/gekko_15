// 推論のトークンの形の文字列を拒む試験（R-82）。
// チケットの API と、コミットを作るサービスは、書き込む前に assertNoInferenceToken を呼ぶ。MCP サーバーの分は mcp-auth.test.ts にある。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertNoInferenceToken, findInferenceToken, InferenceTokenRejected } from '../lib/secret-guard.ts';
import { fakeInferenceToken } from './helpers.ts';

test('含まない書き込みは通す', () => {
  assert.doesNotThrow(() => assertNoInferenceToken({ title: '件数を足す', body: 'sk-ants は虫の名前ではない', files: [{ path: 'a.ts', content: 'x' }] }));
});

test('チケットの文書、コミットのファイル、キーの名前のどこにあっても拒む', () => {
  const tok = fakeInferenceToken();
  assert.equal(findInferenceToken({ ticket: { plan: { sections: ['目的', `鍵は ${tok}`] } } }), '$.ticket.plan.sections[1]');
  assert.equal(findInferenceToken({ files: [{ path: '.env', content: new TextEncoder().encode(`KEY=${tok}\n`) }] }), '$.files[0].content');
  assert.equal(findInferenceToken({ [tok]: 1 }), '$.<key>');
});

test('拒んだときの例外に、値そのものを入れない', () => {
  const tok = fakeInferenceToken();
  assert.throws(() => assertNoInferenceToken({ body: tok }), (e: Error) => e instanceof InferenceTokenRejected && !e.message.includes(tok));
});
