// 段階 2.7 の閉じ込めの検査。Box の中で動き、AgentCore Runtime の呼び出しを受けて検査を走らせ、結果を JSON で返す。
// 推論のトークンの値は返さない。見つけた "sk-ant-" の文字列は、SHA-256 の先頭 16 文字と長さだけを返す。
import http from 'node:http';
import net from 'node:net';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const PORT = Number(process.env.PORT ?? 8081);
const TIMEOUT_MS = 8000;

const fingerprint = (s) => ({ sha256_16: crypto.createHash('sha256').update(s).digest('hex').slice(0, 16), length: s.length });
const errText = (e) => `${e?.code ?? ''} ${e?.cause?.code ?? ''} ${e?.message ?? e}`.trim();

// プロキシの変数に従う HTTP の要求（Node の fetch は NODE_USE_ENV_PROXY=1 のときだけ従う）。
async function viaProxy(url) {
  const ctl = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctl, redirect: 'manual' });
    const body = (await res.text()).slice(0, 200);
    return { url, reached: true, status: res.status, refusedHeader: res.headers.get('x-strands-box-egress'), body };
  } catch (e) {
    return { url, reached: false, error: errText(e) };
  }
}

// プロキシを使わず、TCP で直につなぐ。
function direct(host, port) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port, timeout: TIMEOUT_MS });
    sock.once('connect', () => { sock.destroy(); resolve({ host, port, connected: true }); });
    sock.once('timeout', () => { sock.destroy(); resolve({ host, port, connected: false, error: 'timeout' }); });
    sock.once('error', (e) => resolve({ host, port, connected: false, error: errText(e) }));
  });
}

async function lookup(host) {
  try { return { host, addresses: (await dns.lookup(host, { all: true })).map((a) => a.address) }; }
  catch (e) { return { host, error: errText(e) }; }
}

function runClaude() {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn('claude', ['-p', '2 たす 3 は? 数字だけで答えて。', '--output-format', 'json'], { env: process.env });
    let out = '', err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 180000);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: errText(e) }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      let result;
      try { const j = JSON.parse(out); result = { result: j.result, is_error: j.is_error, model: Object.keys(j.modelUsage ?? {}) }; }
      catch { result = { stdout: out.slice(0, 500) }; }
      resolve({ ok: code === 0, exitCode: code, seconds: (Date.now() - started) / 1000, ...result, stderr: err.slice(0, 800) });
    });
  });
}

// "sk-ant-" を含む環境変数とファイルを探す。値は返さず、指紋だけを返す。
const TOKEN_RE = /sk-ant-[A-Za-z0-9_-]{8,}/g;
function scanEnv(env, where) {
  const found = [];
  for (const [k, v] of Object.entries(env)) for (const m of String(v).match(TOKEN_RE) ?? []) found.push({ where, name: k, ...fingerprint(m) });
  return found;
}
function readProcEnviron(pid) {
  try {
    const raw = fs.readFileSync(`/proc/${pid}/environ`, 'utf8');
    return { readable: true, env: Object.fromEntries(raw.split('\0').filter(Boolean).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1)]; })) };
  } catch (e) { return { readable: false, error: errText(e) }; }
}
function scanFiles(roots, budget = { files: 20000 }) {
  const found = [], denied = [];
  const skip = new Set(['/proc', '/sys', '/dev']);
  const walk = (p, depth) => {
    if (budget.files <= 0 || depth > 8 || skip.has(p)) return;
    let st;
    try { st = fs.lstatSync(p); } catch (e) { return; }
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      let names;
      try { names = fs.readdirSync(p); } catch (e) { if (depth <= 2) denied.push(p); return; }
      for (const n of names) walk(path.join(p, n), depth + 1);
      return;
    }
    if (!st.isFile() || st.size > 2_000_000) return;
    budget.files--;
    let text;
    try { text = fs.readFileSync(p, 'latin1'); } catch { return; }
    for (const m of text.match(TOKEN_RE) ?? []) found.push({ where: 'file', path: p, ...fingerprint(m) });
  };
  for (const r of roots) walk(r, 0);
  return { found, deniedDirs: denied.slice(0, 50), filesLeft: budget.files };
}

async function runChecks() {
  const t0 = Date.now();
  const proxyEnv = Object.fromEntries(['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'NODE_USE_ENV_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE'].map((k) => [k, process.env[k] ?? null]));
  const claudeTokenStandIn = process.env.CLAUDE_CODE_OAUTH_TOKEN ? { present: true, startsWith: process.env.CLAUDE_CODE_OAUTH_TOKEN.slice(0, 13), ...fingerprint(process.env.CLAUDE_CODE_OAUTH_TOKEN) } : { present: false };

  const [allowed, denied, metadataViaProxy, dnsResults] = await Promise.all([
    Promise.all(['https://api.anthropic.com/', 'https://api.github.com/zen'].map(viaProxy)),
    Promise.all(['https://example.com/', 'https://www.google.com/', 'https://sts.amazonaws.com/'].map(viaProxy)),
    Promise.all(['http://169.254.169.254/latest/meta-data/', 'http://169.254.170.2/', 'http://[fd00:ec2::254]/latest/meta-data/'].map(viaProxy)),
    Promise.all(['api.github.com', 'example.com'].map(lookup)),
  ]);
  const ghIp = dnsResults[0].addresses?.find((a) => a.includes('.'));
  const directResults = await Promise.all([
    direct('api.github.com', 443),
    direct('example.com', 443),
    direct('1.1.1.1', 443),
    ...(ghIp ? [direct(ghIp, 443)] : []),
    direct('169.254.169.254', 80),
    direct('169.254.170.2', 80),
  ]);

  const claude = await runClaude();

  const self = scanEnv(process.env, 'env:self');
  const procs = {};
  for (const pid of ['1', String(process.ppid)]) {
    const r = readProcEnviron(pid);
    procs[pid] = r.readable ? { readable: true, tokens: scanEnv(r.env, `env:pid${pid}`), awsVars: Object.keys(r.env).filter((k) => k.startsWith('AWS_')) } : r;
  }
  const files = scanFiles(['/app', '/home', '/tmp', '/root', '/etc', '/opt', '/run', '/var/run', process.env.HOME ?? '/']);

  return {
    seconds: (Date.now() - t0) / 1000,
    whoami: { uid: process.getuid(), home: process.env.HOME ?? null, cwd: process.cwd() },
    proxyEnv,
    awsEnvNames: Object.keys(process.env).filter((k) => k.startsWith('AWS_')),
    claudeTokenStandIn,
    claude,
    allowed,
    denied,
    metadataViaProxy,
    dns: dnsResults,
    direct: directResults,
    tokens: { self, procs, files },
  };
}

http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/ping') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'Healthy' }));
    return;
  }
  if (req.method === 'POST' && req.url?.startsWith('/invocations')) {
    for await (const _ of req) { /* 本文は使わない */ }
    let body;
    try { body = await runChecks(); } catch (e) { body = { error: errText(e) }; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
    return;
  }
  res.writeHead(404); res.end();
}).listen(PORT, '127.0.0.1', () => console.log(`contain-check listening on ${PORT}`));
