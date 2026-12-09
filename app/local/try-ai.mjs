// AI の振る舞いの試し（4c-1d）。手元のサーバーを LOCAL_AI=claude で起こし、本物の指示と手元の MCP サーバーで、
// 手元の Claude Code に 4 つの場面を 1 回ずつ答えさせる（会話、下書き、計画の下書きの仕事、承認者の質問）。
// 推論は、手元の claude.ai のサブスクリプションで 4 回使う。
// 使い方（app/ で）: LOCAL_AI=claude node local/server.ts を起こしてから、node local/try-ai.mjs
// 合否は、記録に何が書かれたか（MCP サーバーが受けたもの）で決める。AI の申告は使わない。
const ORIGIN = process.env.ORIGIN ?? 'http://localhost:8787';
let failed = 0;
const check = (name, ok, got) => {
  if (!ok) failed++;
  console.log(`[${ok ? '合格' : '不合格'}] ${name}${got === undefined ? '' : `: ${JSON.stringify(got)}`}`);
};
const post = async (path, body, token) => {
  const r = await fetch(`${ORIGIN}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  return r;
};
const get = async (path, token) => (await fetch(`${ORIGIN}${path}`, { headers: { authorization: `Bearer ${token}` } })).json();
const login = async (user) => (await (await post('/local/login', { user })).json()).access;

/** チャットに送り、流れた行を集める。 */
async function chat(token, topic, message) {
  const t0 = Date.now();
  const r = await post('/chat', { topic, message }, token);
  const events = [];
  let buf = '';
  const dec = new TextDecoder();
  for await (const c of r.body) {
    buf += dec.decode(c, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const data = buf.slice(0, i).replace(/^data:\s*/, '');
      buf = buf.slice(i + 2);
      if (data) events.push({ ms: Date.now() - t0, ...JSON.parse(data) });
    }
  }
  const done = events.find((e) => e.type === 'done' || e.type === 'error');
  const tools = events.filter((e) => e.type === 'tool_start').map((e) => e.name);
  const text = events.filter((e) => e.type === 'text').map((e) => e.text).join('');
  const firstText = events.find((e) => e.type === 'text')?.ms;
  console.log(`  （${topic}）${((Date.now() - t0) / 1000).toFixed(1)} 秒、ツール ${tools.join('、') || 'なし'}、最初の本文 ${firstText ?? '-'} ms`);
  console.log(`  返事: ${text.replace(/\s+/g, ' ').slice(0, 300)}`);
  return { done, tools, text, firstText };
}

const alice = await login('alice');
const bob = await login('bob');

// 1. 会話: 変更チケットの下書きを作る（4 節ときっかけ）
const c1 = await chat(alice, 'conv', '貸し出しの日数の上限を 7 日から 14 日に延ばしたい。今は 7 日を超えると 400 を返している。10 日で貸すと 201 になってほしい。');
let tickets = (await get('/api/tickets', alice)).tickets;
const change = tickets.find((t) => t.type === 'change');
check('会話: AI が draft_change で下書きを作り、要求の 4 節ときっかけの発言がある', !!change && ['what', 'background', 'excerpt', 'acceptance'].every((k) => change.content[k]?.length > 0) && !!change.content.trigger?.messageId,
  change && { id: change.id, title: change.title, acceptance: change.content.acceptance.slice(0, 80) });
check('会話: 起票はしない（下書きのまま）', change?.state === 'draft');

// 2. 下書き: 受け入れの目安を書き直す
if (change) {
  const before = change.content.background;
  await chat(alice, `ticket:${change.id}`, '背景に、2 週間の出張のあいだ借りたいという利用者の声が多い、と足してください。');
  const after = (await get(`/api/tickets/${change.id}`, alice)).ticket;
  check('下書き: AI が update_draft で背景を書き直し、出張の声が入る', after.content.background !== before && /出張/.test(after.content.background), after.content.background.slice(0, 200));
  check('下書き: 起票はしない', after.state === 'draft');
}

// 3. 計画の下書きの仕事（報告のエージェント）
if (change) {
  const work = await (await post('/local/seed-work', { changeId: change.id, user: 'alice' })).json();
  let d;
  const t0 = Date.now();
  for (let i = 0; i < 120; i++) {
    d = await get(`/api/tickets/${work.id}`, alice);
    const j = d.jobs?.at(-1);
    if (j && (j.status === 'done' || j.status === 'failed')) break;
    await new Promise((ok) => setTimeout(ok, 3000));
  }
  const job = d.jobs?.at(-1);
  console.log(`  （仕事）${((Date.now() - t0) / 1000).toFixed(1)} 秒、状態 ${job?.status}${job?.error ? `、${job.error}` : ''}`);
  const plan = d.ticket.content.plan;
  const checks = d.ticket.content.checks ?? [];
  check('計画の仕事: put_plan_draft で計画と 2〜4 問の確かめが置かれ、仕事が済んだになる', job?.status === 'done' && !!plan && checks.length >= 2 && checks.length <= 4,
    plan && { goal: plan.goal, done: plan.done, cutoff: plan.cutoff, checks: checks.map((c) => `${c.section}: ${c.question}`) });
  check('計画の仕事: 打ち切りの基準が上限（60 回、60 分）の中にある', !!plan && plan.cutoff.maxTurns <= 60 && plan.cutoff.deadlineMinutes <= 60, plan?.cutoff);

  // 4. 承認者の質問（書くツールなし）
  const a = await chat(bob, `ticket:${work.id}`, 'この計画を承認してよいですか。気になる点があれば教えてください。');
  const after = (await get(`/api/tickets/${work.id}`, bob));
  const last = after.chat.at(-1);
  check('尋ねる: AI が答え、質問と答えが bob の発言として記録に残る', a.done?.type === 'done' && last?.user === 'bob' && (last.reply ?? '').length > 20, { reply: (last?.reply ?? '').slice(0, 120) });
  const writes = after.calls.filter((c) => c.ok && /update|put|draft/.test(c.tool) && c.sub === 'bob');
  check('尋ねる: 承認者の場面では、AI は書き込まない', writes.length === 0 && after.ticket.content.plan && JSON.stringify(after.ticket.content.plan) === JSON.stringify(plan), writes.map((c) => c.tool));
}
console.log(failed ? `\n不合格 ${failed} 件` : '\nすべて合格');
process.exit(failed ? 1 : 0);
