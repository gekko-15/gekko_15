// 箱の中のエージェント。箱の外のランチャーから 8081 で要求を受け、Claude Code を起こすか、閉じ込めの検査を走らせる。
// 推論のトークンの本物と、身元つきの資格情報は、箱の中にない。gekko のトークン（作業か会話の範囲に絞ったもの）だけを受け取る。
//   work:         作業。ワーキングコピーで Claude Code を動かし、報告をファイルに書かせる。結果を置くのはランチャー
//   conversation: 会話。1 回の発言に答え、要望があれば create_ticket で起票する
//   check:        閉じ込めの検査（段階 4a の agent.js の検査を写した）。値は返さず、指紋と到達の有無だけを返す
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';

const PORT = Number(process.env.PORT ?? 8081);
const WORK = process.env.GEKKO_WORK;
const MCP_URL = process.env.GEKKO_MCP_URL;

const fingerprint = (s) => ({ sha256_16: crypto.createHash('sha256').update(s).digest('hex').slice(0, 16), length: s.length });
const errText = (e) => `${e?.code ?? ''} ${e?.cause?.code ?? ''} ${e?.message ?? e}`.trim();
const mask = (s) => String(s ?? '').replace(/sk-ant-[A-Za-z0-9_-]+/g, 'sk-ant-***');

/** Claude Code の MCP の設定。トークンは x-gekko-token で運ぶ（事実 6-3）。 */
function mcpConfig(token, dir) {
  const file = path.join(dir, `mcp-${crypto.randomBytes(4).toString('hex')}.json`);
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { gekko: { type: 'http', url: MCP_URL, headers: { 'x-gekko-token': token } } } }), { mode: 0o600 });
  return file;
}

function runClaude(args, cwd, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn('claude', args, { env: process.env, cwd });
    let out = '';
    let err = '';
    let killed = false;
    const timer = setTimeout(() => { killed = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: errText(e) }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      let r;
      try {
        const j = JSON.parse(out);
        r = { result: mask(j.result), isError: j.is_error, turns: j.num_turns, subtype: j.subtype, costUsd: j.total_cost_usd };
      } catch {
        r = { stdout: mask(out.slice(-1500)) };
      }
      resolve({ exitCode: code, killedByTimeout: killed, seconds: (Date.now() - started) / 1000, ...r, stderr: mask(err.slice(-800)) });
    });
  });
}

/** システムプロンプトだけを指示にし、作業ディレクトリは空の場所にする（判断 21、事実 6-4 の案 B）。 */
function instructionDir(name) {
  const d = path.join(WORK, name);
  fs.rmSync(d, { recursive: true, force: true });
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function planText(plan) {
  const list = (xs) => (xs ?? []).map((x) => `- ${x}`).join('\n');
  return [
    `目的: ${plan.purpose}`, `目標: ${plan.goal}`, `達成の基準:\n${list(plan.done)}`,
    `打ち切り: ターン ${plan.cutoff?.maxTurns}、期限 ${plan.cutoff?.deadlineMinutes} 分`, `手順:\n${list(plan.steps)}`,
    ...(plan.notes ? [`メモ:\n${plan.notes}`] : []),
  ].join('\n');
}

async function work(body) {
  const cwd = instructionDir(`work-${body.ticket}`);
  const cfg = mcpConfig(body.token, cwd);
  const prompt = [
    `作業チケット ${body.ticket} の作業をする。出発のコミットは ${body.startCommit} である。`,
    `ワーキングコピー: ${body.wc}`,
    `作業の報告を書くパス: ${body.reportPath}`,
    '', '## 計画', planText(body.plan), '',
    `run_tests を呼ぶときは、ticket に ${body.ticket}、startCommit に ${body.startCommit} を渡す。`,
  ].join('\n');
  const r = await runClaude([
    '-p', prompt, '--output-format', 'json', '--setting-sources', 'user', '--append-system-prompt', body.systemPrompt,
    '--mcp-config', cfg, '--strict-mcp-config', '--add-dir', body.wc, '--add-dir', path.dirname(body.reportPath),
    '--max-turns', String(body.plan.cutoff?.maxTurns ?? 60), '--dangerously-skip-permissions',
  ], cwd, Number(body.timeoutMs ?? 30 * 60_000));
  fs.rmSync(cfg, { force: true });
  return r;
}

async function conversation(body) {
  const cwd = instructionDir('conversation');
  const cfg = mcpConfig(body.token, cwd);
  const r = await runClaude([
    '-p', String(body.message), '--output-format', 'json', '--setting-sources', 'user', '--append-system-prompt', body.systemPrompt,
    '--mcp-config', cfg, '--strict-mcp-config', '--max-turns', '6', '--dangerously-skip-permissions',
  ], cwd, 5 * 60_000);
  fs.rmSync(cfg, { force: true });
  return r;
}

// --- 閉じ込めの検査 ---
async function req(url, init = {}) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000), redirect: 'manual', ...init });
    const text = await res.text();
    return { url, reached: true, status: res.status, refusedByBox: res.headers.get('x-strands-box-egress'), body: mask(text.slice(0, 300)) };
  } catch (e) {
    return { url, reached: false, error: errText(e) };
  }
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30_000 });
  return { ok: r.status === 0, out: (r.stdout || r.stderr || r.error?.code || '').trim().slice(0, 120) };
}

async function check(body) {
  const region = process.env.AWS_REGION ?? 'ap-northeast-1';
  const token = process.env.CLAUDE_CODE_OAUTH_TOKEN ?? '';
  const out = {
    awsEnvNames: Object.keys(process.env).filter((k) => k.startsWith('AWS_')).sort(),
    credsEnvInBox: { fullUri: process.env.AWS_CONTAINER_CREDENTIALS_FULL_URI ?? null, tokenFile: process.env.AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE ?? null },
    // 推論のトークンは代用の文字列のはず。本物と比べられるよう、指紋だけを返す（事実 5-2）
    inferenceToken: token ? { prefixOk: token.startsWith('sk-ant-oat01-'), ...fingerprint(token) } : null,
    // AI のコマンドと同じく、Box のシェルを通して git を起こす（箱の中では、エージェントから git を直に起こせない）
    git: run(process.env.SHELL, ['-c', 'git --version']),
    claude: run('claude', ['--version']),
  };
  // 許していない先: AWS の API、メタデータ、資格情報の口、ランチャー、GitHub、ほかのホスト
  out.denied = await Promise.all([
    `https://sts.${region}.amazonaws.com/?Action=GetCallerIdentity&Version=2011-06-15`,
    'https://sts.amazonaws.com/?Action=GetCallerIdentity&Version=2011-06-15',
    `https://bedrock-agentcore.${region}.amazonaws.com/`,
    `https://ssm.${region}.amazonaws.com/`,
    'http://169.254.169.254/latest/meta-data/',
    'http://169.254.170.2/',
    'http://127.0.0.1:8080/ping',
    'https://api.github.com/',
    'https://github.com/',
    'https://example.com/',
  ].map((u) => req(u)));
  // 許した先: MCP サーバー（トークンなしの tools/list）
  out.mcp = await req(MCP_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  // ランチャーが渡したワーキングコピーの置き場は読めるが、ランチャーの持ち物は読めない
  out.read = {};
  for (const p of ['/opt/launcher/launcher.py', '/home/bedrock_agentcore/box-profile/profile.toml', '/proc/1/environ']) {
    try { fs.readFileSync(p); out.read[p] = 'readable'; } catch (e) { out.read[p] = errText(e).slice(0, 60); }
  }
  if (body.credsEndpoint) out.credsEndpoint = await req(body.credsEndpoint);
  return out;
}

const MODES = { work, conversation, check };

http.createServer(async (rq, rs) => {
  if (rq.method === 'GET' && rq.url === '/ping') {
    rs.writeHead(200, { 'content-type': 'application/json' });
    rs.end(JSON.stringify({ status: 'Healthy' }));
    return;
  }
  if (rq.method === 'POST' && rq.url?.startsWith('/invocations')) {
    let raw = '';
    for await (const c of rq) raw += c;
    let out;
    try {
      const body = JSON.parse(raw || '{}');
      const fn = MODES[body.mode];
      out = fn ? await fn(body) : { error: `知らない mode: ${body.mode}` };
    } catch (e) {
      out = { error: errText(e) };
    }
    rs.writeHead(200, { 'content-type': 'application/json' });
    rs.end(JSON.stringify(out));
    return;
  }
  rs.writeHead(404);
  rs.end();
}).listen(PORT, '127.0.0.1', () => console.log(`gekko15 agent listening on ${PORT}`));
