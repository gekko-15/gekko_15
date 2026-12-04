// U2 の試しの共通の小物。記録は .local/（git の対象外）に置く。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const region = 'ap-northeast-1';
export const repoName = 'gekko15-probe-u2';
export const roleName = 'gekko15-probe-u2-runtime';
export const runtimeName = 'gekko15_probe_u2';
export const tags = { project: 'gekko15', purpose: 'probe-u2' };
export const lifecycle = { idleRuntimeSessionTimeout: 300, maxLifetime: 1800 };

const here = path.dirname(fileURLToPath(import.meta.url));
export const agentDir = path.join(here, 'agent');
export const localDir = path.join(here, '.local');
fs.mkdirSync(localDir, { recursive: true, mode: 0o700 });

export function readLocal(name) {
  const p = path.join(localDir, name);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : undefined;
}

export function writeLocal(name, data) {
  fs.writeFileSync(path.join(localDir, name), JSON.stringify(data, null, 2), { mode: 0o600 });
}

export function record(testCase, step, data) {
  const line = { at: new Date().toISOString(), case: testCase, step, ...data };
  fs.appendFileSync(path.join(localDir, 'results.jsonl'), JSON.stringify(line) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(line, null, 2));
}

export function errorInfo(e) {
  return { ok: false, error: e.name, message: e.message, status: e.$metadata?.httpStatusCode };
}
