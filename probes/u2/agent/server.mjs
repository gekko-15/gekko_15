// U2 の試しのエージェント。/invocations は決まった 3 つの命令（setup、burst、check）だけを受ける。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const WS = '/mnt/workspace';
const REPO = path.join(WS, 'repo');
const TMP_MARK = '/tmp/probe-u2-mark';
const REPO_URL = 'https://github.com/gekko-15/gekko_15.git';

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const fileSha = (p) => (fs.existsSync(p) ? sha(fs.readFileSync(p)) : null);
const git = (...args) => execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8', timeout: 120000 }).trim();
const tryRun = (fn) => { try { return { ok: true, out: fn() }; } catch (e) { return { ok: false, error: String(e.stderr || e.message).slice(0, 500) }; } };
const bootId = () => fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
// 計算環境の目印。V2 はスナップショットから戻るので、起動のときではなく最初の呼び出しで作る（boot_id は microVM ごとに変わらなかった）
let computeId = null;
let callsOnCompute = 0;

function dirDigest(dir) {
  if (!fs.existsSync(dir)) return null;
  const names = fs.readdirSync(dir).sort();
  const h = crypto.createHash('sha256');
  for (const n of names) h.update(n).update(fs.readFileSync(path.join(dir, n)));
  return { count: names.length, sha256: h.digest('hex') };
}

function setup() {
  fs.rmSync(REPO, { recursive: true, force: true });
  const t0 = Date.now();
  execFileSync('git', ['clone', '--quiet', REPO_URL, REPO], { timeout: 300000 });
  const cloneMs = Date.now() - t0;
  fs.appendFileSync(path.join(REPO, 'README.md'), '\n<!-- probe-u2: uncommitted change -->\n');
  fs.writeFileSync(path.join(WS, 'mark'), crypto.randomBytes(32).toString('hex'));
  fs.writeFileSync(TMP_MARK, bootId());
  return { cloneMs, ...check() };
}

function burst() {
  const dir = path.join(WS, 'burst');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'small'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'big.bin'), crypto.randomBytes(50 * 1024 * 1024));
  for (let i = 0; i < 2000; i++) fs.writeFileSync(path.join(dir, 'small', `f${String(i).padStart(4, '0')}`), crypto.randomBytes(512));
  return { bigSha: fileSha(path.join(dir, 'big.bin')), small: dirDigest(path.join(dir, 'small')) };
}

function check() {
  const repoExists = fs.existsSync(path.join(REPO, '.git'));
  return {
    computeId,
    callsOnCompute,
    bootId: bootId(),
    tmpMark: fs.existsSync(TMP_MARK) ? fs.readFileSync(TMP_MARK, 'utf8') : null,
    workspaceEntries: fs.existsSync(WS) ? fs.readdirSync(WS).sort() : null,
    markSha: fileSha(path.join(WS, 'mark')),
    repoExists,
    head: repoExists ? tryRun(() => git('rev-parse', 'HEAD')) : null,
    status: repoExists ? tryRun(() => git('status', '--porcelain')) : null,
    readmeSha: fileSha(path.join(REPO, 'README.md')),
    fsck: repoExists ? tryRun(() => execFileSync('git', ['-C', REPO, 'fsck', '--no-progress'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()) : null,
    fetch: repoExists ? tryRun(() => git('fetch', '--quiet')) : null,
    du: tryRun(() => execFileSync('du', ['-sk', WS], { encoding: 'utf8' }).split('\t')[0]),
    bigSha: fileSha(path.join(WS, 'burst', 'big.bin')),
    small: dirDigest(path.join(WS, 'burst', 'small')),
    probeEnv: process.env.PROBE_REV ?? null,
  };
}

const commands = { setup, burst, check };

http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/ping') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ status: 'Healthy' }));
  }
  if (req.method === 'POST' && req.url.startsWith('/invocations')) {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let out;
      try {
        const { command } = JSON.parse(body || '{}');
        if (!commands[command]) throw new Error(`unknown command: ${command}`);
        if (!computeId) computeId = crypto.randomUUID();
        callsOnCompute += 1;
        const t0 = Date.now();
        out = { ok: true, command, ms: 0, ...commands[command]() };
        out.ms = Date.now() - t0;
      } catch (e) { out = { ok: false, error: String(e.message).slice(0, 500) }; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out));
    });
    return;
  }
  res.writeHead(404); res.end();
}).listen(8080, '0.0.0.0');
