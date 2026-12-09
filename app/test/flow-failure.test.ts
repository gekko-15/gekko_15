// 流れの失敗から、止まったビルドと理由を読み出す（画面の「結果」のタブが、失敗した理由を出すため）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeFailure } from '../lib/builds.ts';

test('ビルドで止まった失敗は、ビルドの ID、MODE、RESULT_KEY と、止まった段の理由を返す', () => {
  const cause = JSON.stringify({
    Build: {
      Id: 'Deploy:abc', BuildStatus: 'FAILED',
      Environment: { EnvironmentVariables: [{ Name: 'MODE', Value: 'deploy' }, { Name: 'RESULT_KEY', Value: 'results/deploy/x.json' }] },
      Phases: [{ PhaseType: 'SUBMITTED', PhaseStatus: 'SUCCEEDED' }, { PhaseType: 'DOWNLOAD_SOURCE', PhaseStatus: 'FAILED', Contexts: [{ Message: 'AccessDenied: kms:Decrypt' }] }],
    },
  });
  const f = describeFailure({ Error: 'States.TaskFailed', Cause: cause });
  assert.deepEqual(f.build, { id: 'Deploy:abc', status: 'FAILED', mode: 'deploy', resultKey: 'results/deploy/x.json' });
  assert.match(f.reason, /deploy のビルドが止まった（DOWNLOAD_SOURCE で FAILED: AccessDenied: kms:Decrypt）/);
});

test('ビルドでない失敗は、Error と Cause の頭を理由にする', () => {
  const f = describeFailure({ Error: 'Error', Cause: 'リリースを確かめられない（動いているバージョン: 62f5）' });
  assert.equal(f.build, undefined);
  assert.match(f.reason, /^Error: リリースを確かめられない/);
});

test('失敗の中身がなくても、理由の文字列を返す', () => {
  assert.equal(typeof describeFailure(undefined).reason, 'string');
});
