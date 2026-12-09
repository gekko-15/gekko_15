// 手元の通し（4c-1d）の、画面の操作。headless Chromium を CDP で動かし、本線の全ステップと 8 つの署名を画面から通す。
// passkey は CDP の仮想の認証器で作る（利用者ごとに別のブラウザーのコンテキストと認証器）。
// 使い方（app/ で）: 先に node local/server.ts を起こし、CHROME=<chrome-headless-shell のパス> node local/e2e.mjs
// 項目ごとに合格と不合格を出し、最後に「すべて合格」か不合格の件数を出す。SHOTS=<ディレクトリ> を付けると、要所の画面を撮る。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ORIGIN = process.env.ORIGIN ?? 'http://localhost:8787';
const PASSWORD = process.env.LOCAL_PASSWORD ?? 'local-only';
const CHROME = process.env.CHROME;
const SHOTS = process.env.SHOTS;
if (!CHROME) {
  console.error('CHROME に chrome-headless-shell のパスを渡す');
  process.exit(2);
}

let failed = 0;
const check = (name, ok, got) => {
  if (!ok) failed++;
  console.log(`[${ok ? '合格' : '不合格'}] ${name}${got === undefined ? '' : `: ${JSON.stringify(got)}`}`);
};
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// --- CDP ---
const port = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn(CHROME, ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${port}`, '--window-size=1400,1000', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let wsUrl;
for (let i = 0; i < 100 && !wsUrl; i++) {
  await sleep(100);
  wsUrl = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json()).then((j) => j.webSocketDebuggerUrl).catch(() => undefined);
}
const ws = new WebSocket(wsUrl);
await new Promise((ok, ng) => { ws.onopen = ok; ws.onerror = ng; });
let nextId = 1;
const pending = new Map();
const listeners = [];
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) {
    const { ok, ng } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) ng(new Error(`${msg.error.message} ${msg.error.data ?? ''}`));
    else ok(msg.result);
  } else if (msg.method) for (const l of listeners) l(msg);
};
const cdp = (method, params = {}, sessionId) => new Promise((ok, ng) => {
  const id = nextId++;
  pending.set(id, { ok, ng });
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
});

/** 利用者ごとのページ。別のコンテキストに、仮想の認証器を 1 つ付ける。 */
async function openPage(name) {
  const { browserContextId } = await cdp('Target.createBrowserContext');
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => cdp(m, p, sessionId);
  await s('Page.enable');
  await s('Runtime.enable');
  await s('WebAuthn.enable', { enableUI: false });
  await s('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  listeners.push((msg) => {
    if (msg.sessionId !== sessionId) return;
    if (msg.method === 'Runtime.exceptionThrown') console.log(`  （${name} のページの例外）${msg.params.exceptionDetails.exception?.description?.split('\n')[0] ?? msg.params.exceptionDetails.text}`);
  });
  const page = {
    name,
    async eval(expr) {
      const r = await s('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(`${name}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
      return r.result.value;
    },
    async go(url) {
      await s('Page.navigate', { url });
      await page.until('document.readyState === "complete"', 10000);
    },
    async until(cond, timeout = 15000, what = cond) {
      const t0 = Date.now();
      for (;;) {
        try {
          const v = await page.eval(`return (${cond});`);
          if (v) return v;
        } catch { /* 移る途中 */ }
        if (Date.now() - t0 > timeout) throw new Error(`${name}: 待ちきれない: ${what}`);
        await sleep(100);
      }
    },
    click: (sel) => page.eval(`const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('ない: ' + ${JSON.stringify(sel)}); if (el.disabled) throw new Error('押せない: ' + ${JSON.stringify(sel)}); el.click(); return true;`),
    clickText: (sel, text) => page.eval(`const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent.includes(${JSON.stringify(text)})); if (!el) throw new Error('ない: ' + ${JSON.stringify(text)}); if (el.disabled) throw new Error('押せない: ' + ${JSON.stringify(text)}); el.click(); return true;`),
    fill: (sel, v) => page.eval(`const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); return true;`),
    state: () => page.eval('return JSON.parse(JSON.stringify(window.__gekko?.S ?? null));'),
    async shot(label) {
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      const { data } = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      fs.writeFileSync(path.join(SHOTS, `${label}.png`), Buffer.from(data, 'base64'));
    },
  };
  return page;
}

// --- 画面の操作のまとまり ---
async function enrollAndLogin(page, user) {
  await page.go(`${ORIGIN}/`);
  await page.until('document.querySelector("#username")');
  await page.fill('#username', user);
  await page.click('#password-login');
  await page.until('location.pathname.startsWith("/hosted") && document.querySelector("#signin")');
  await page.fill('#username', user);
  await page.fill('#password', PASSWORD);
  await page.click('#signin');
  await page.until('document.querySelector("#enroll")', 15000, '登録の画面');
  await page.click('#enroll');
  await page.until('document.querySelector("#passkey-login") && !document.querySelector("#notice").hidden', 15000, '登録の後のログインの画面');
  // パスワードではもう入れない（R-94、R-95）
  await page.go(`${ORIGIN}/hosted/oauth2/authorize?redirect_uri=${encodeURIComponent(`${ORIGIN}/`)}&state=x`);
  await page.fill('#username', user);
  await page.fill('#password', PASSWORD);
  await page.click('#signin');
  await page.until('document.querySelector("#error")', 5000);
  const refused = await page.eval('return document.querySelector("#error").textContent;');
  check(`${user}: passkey を登録した後は、パスワードで入れない`, /passkey/.test(refused), refused);
  await login(page, user);
}

async function login(page, user) {
  await page.go(`${ORIGIN}/`);
  await page.until('document.querySelector("#passkey-login")');
  await page.fill('#username', user);
  await page.click('#passkey-login');
  await page.until('!document.querySelector("#tabs").hidden', 15000, `${user} のログイン`);
}

const tab = (page, name) => page.click(`#tabs button[data-tab="${name}"]`);
// 画面は、見えている間 10 秒ごとに自分で取り直す（判断 29）。次の取り直しを待つ
const refresh = async (page) => {
  const before = await page.eval('return window.__gekko.S.fetchedAt;');
  await page.until(`window.__gekko.S.fetchedAt && window.__gekko.S.fetchedAt !== ${JSON.stringify(before)}`, 15000, '自動の取り直し');
};
const openTicket = async (page, id) => {
  await tab(page, 'tickets');
  await page.until(`document.querySelector('tr[data-id="${id}"]')`, 10000, `一覧の ${id}`);
  await page.click(`tr[data-id="${id}"]`);
  try {
    await page.until(`window.__gekko.S.detail?.ticket.id === ${JSON.stringify(id)} && document.querySelector('.detail')`);
  } catch (e) {
    throw new Error(`${e.message}（画面の知らせ: ${await page.eval('return document.getElementById("notice").textContent;')}、開いているもの: ${await page.eval('return window.__gekko.S.detail?.ticket.id ?? null;')}）`);
  }
};
const ticket = async (page, id) => (await page.state()).tickets.find((t) => t.id === id);

/**
 * チャットに送り、返事が終わるまで待つ。画面の流れを 30 ミリ秒ごとに見て、最初の本文、待ちの表示、終わりの時刻を返す。
 */
async function chatSend(page, text) {
  await page.eval(`
    window.__trace = { t0: performance.now(), firstText: null, waiting: false, tool: false, done: null };
    const tr = window.__trace;
    tr.timer = setInterval(() => {
      const live = document.querySelector('#live');
      const now = performance.now() - tr.t0;
      if (live) {
        if (tr.firstText === null && live.querySelector('.ai pre')?.textContent) tr.firstText = now;
        if (/考えています… \\d+ 秒/.test(live.textContent)) tr.waiting = true;
        if (/ツール .+ を使っています/.test(live.textContent)) tr.tool = true;
      } else if (tr.started && !window.__gekko.S.live) { tr.done = now; clearInterval(tr.timer); }
      if (window.__gekko.S.live) tr.started = true;
    }, 30);
    return true;`);
  await page.fill('.chat form textarea', text);
  await page.eval('document.querySelector(".chat form").requestSubmit(); return true;');
  await page.until('window.__trace.done !== null', 30000, `「${text.slice(0, 12)}」の返事`);
  return page.eval('const t = window.__trace; return { firstText: t.firstText, done: t.done, waiting: t.waiting, tool: t.tool };');
}

async function signFlow(page, kind) {
  await page.until(`document.querySelector('#prepare-${kind}') && !document.querySelector('#prepare-${kind}').disabled`, 10000, `${kind} の署名の準備`);
  await page.click(`#prepare-${kind}`);
  try {
    await page.until(`document.querySelector('#sign-${kind}')`, 10000);
  } catch {
    throw new Error(`${kind} の署名の準備で: ${await page.eval('return document.querySelector("#notice").textContent;')}`);
  }
  await page.eval('for (const c of document.querySelectorAll(".box.seal input[type=checkbox]")) if (!c.checked) c.click(); return true;');
  await page.click(`#sign-${kind}`);
  await page.until(`!document.querySelector('#sign-${kind}')`, 15000, `${kind} の署名`);
  const err = await page.eval('const n = document.querySelector("#notice"); return n.hidden || n.classList.contains("ok") ? null : n.textContent;');
  if (err) throw new Error(`${kind} の署名で: ${err}`);
}

async function waitTicketState(page, id, state, timeout = 20000) {
  const t0 = Date.now();
  for (;;) {
    await refresh(page);
    const t = await ticket(page, id);
    if (t?.state === state) return t;
    if (Date.now() - t0 > timeout) throw new Error(`${id} が ${state} にならない（今は ${t?.state}）`);
    await sleep(500);
  }
}

// --- 本線 ---
try {
  const alice = await openPage('alice');
  const bob = await openPage('bob');
  await enrollAndLogin(alice, 'alice');
  await enrollAndLogin(bob, 'bob');
  check('alice と bob が passkey でログインできる', true);
  const bobTabs = await bob.eval('return [...document.querySelectorAll("#tabs button")].filter((b) => !b.hidden).map((b) => b.dataset.tab);');
  check('承認者（bob）には、全体の会話と束ねるのタブが出ない', !bobTabs.includes('conversation') && !bobTabs.includes('bundles'), bobTabs);

  // 1. 会話で話し、変更チケットの下書きができる
  await tab(alice, 'conversation');
  const t1 = await chatSend(alice, '貸し出しの日数の上限を 7 日から 14 日にしたい');
  check('チャット（会話）: 返事の最初の文字が、返事の終わりより前に出る', t1.firstText !== null && t1.firstText < t1.done - 500, t1);
  check('チャット: ツールの間に、使っているツールと「考えています… N 秒」が出る', t1.tool && t1.waiting, t1);
  await alice.shot('01-conversation');
  let s = await alice.state();
  const c1 = s.tickets.find((t) => t.type === 'change');
  check('会話の AI が、変更チケットの下書きを作る（sub は alice、作ったのは会話のエージェント）', c1?.state === 'draft' && c1.createdBy === 'alice' && /gekko15_conversation/.test(c1.createdVia ?? ''), c1 && { id: c1.id, state: c1.state, createdVia: c1.createdVia });
  const last = s.conv.messages.at(-1);
  check('返事の記録に、代理のトークンの主張（sub、act、scope）が残る', last.token?.sub === 'alice' && /gekko15_conversation/.test(last.token?.act ?? '') && last.token?.scope === 'ticket:read card change:draft', last.token);
  await chatSend(alice, '返却の延長を 1 回だけできるようにしたい');
  s = await alice.state();
  const [c1id, c2id] = s.tickets.filter((t) => t.type === 'change').map((t) => t.id).sort();

  // 2. 下書きのチャットで詰め、起票する
  await openTicket(alice, c1id);
  const t2 = await chatSend(alice, '10 日で貸すと 201、15 日で貸すと 400 を返すこと');
  check('チャット（下書き）: 返事が流れる', t2.firstText !== null && t2.firstText < t2.done, t2);
  s = await alice.state();
  check('下書きのチャットで、AI が要求の文書を書き直す', /15 日で貸すと 400/.test(s.detail.ticket.content.acceptance), s.detail.ticket.content.acceptance);
  check('起票の前は、変更チケットは下書き（作業の対象にならない）', s.detail.ticket.state === 'draft' && !s.detail.ticket.filed);
  await alice.shot('02-draft');
  await signFlow(alice, 'file');
  s = await alice.state();
  check('alice の passkey の起票の署名で、変更チケットが未着手になる（版 1）', s.detail.ticket.state === 'open' && s.detail.ticket.filed?.version === 1 && s.detail.ticket.filed?.signer === 'alice', s.detail.ticket.filed);
  await openTicket(alice, c2id);
  await signFlow(alice, 'file');

  // 3. 束ね方の案を頼み、採用する（R-101）。同じ変更チケットを含む案は取り下げになる（R-100）
  await tab(alice, 'bundles');
  await alice.click('#request-bundles');
  let bundles;
  for (let i = 0; i < 40; i++) {
    await refresh(alice);
    bundles = (await alice.state()).bundles;
    if (bundles.bundles.filter((b) => b.status === 'active').length >= 2) break;
    await sleep(300);
  }
  const active = bundles.bundles.filter((b) => b.status === 'active');
  check('束ね方の案の仕事が、未着手の変更チケットから案を出す', active.length === 2 && bundles.jobs.at(-1)?.status === 'done', active.map((b) => `${b.id}: ${b.changeIds.join(',')}`));
  await alice.shot('03-bundles');
  const solo = active.find((b) => b.changeIds.length === 1);
  await alice.clickText(`[data-bundle="${solo.id}"] button`, 'この案で');
  await alice.until('!document.querySelector(`[data-bundle]`) || window.__gekko.S.bundles.bundles.every((b) => b.status !== "active")', 10000, '案の採用');
  s = await alice.state();
  const work = s.tickets.find((t) => t.type === 'work');
  const others = s.bundles.bundles.filter((b) => b.id !== solo.id);
  check('案を採用すると、作業チケット（下書き）ができ、その変更チケットを含むほかの案が取り下げになる', work?.state === 'draft' && others.every((b) => b.status === 'withdrawn'), { work: work?.id, others: others.map((b) => `${b.id}:${b.status}`) });

  // 一覧で選んで束ねる道（R-101）
  await alice.until(`document.querySelector('input[data-change="${c2id}"]')`);
  await alice.click(`input[data-change="${c2id}"]`);
  await alice.eval('document.querySelector(".panel form.box").requestSubmit(); return true;');
  await alice.until('window.__gekko.S.tickets.filter((t) => t.type === "work").length === 2', 10000, '一覧で選んだ作業チケット');
  check('一覧で選んだ変更チケットでも、作業チケットができる', true);

  // 会話のカードで束ねる道（R-5、R-3）
  await tab(alice, 'conversation');
  await chatSend(alice, '貸し出しの記録に、返した日を残したい');
  s = await alice.state();
  const c3id = s.tickets.filter((t) => t.type === 'change' && t.state === 'draft').map((t) => t.id).at(-1);
  await openTicket(alice, c3id);
  await signFlow(alice, 'file');
  await tab(alice, 'conversation');
  await chatSend(alice, '未着手の変更チケットを作業にまとめたい');
  const r3 = await alice.eval('const b = document.querySelector(".chat form button[type=submit]"); return { disabled: b.disabled, note: document.querySelector(".chat form p")?.textContent ?? null, cards: document.querySelectorAll(".card:not(.answered)").length };');
  check('答えを待つカードがある間は、「送る」が押せない（R-3）', r3.disabled && r3.cards === 1 && /カードに答えて/.test(r3.note ?? ''), r3);
  const card = await alice.eval('const c = document.querySelector(".card:not(.answered)"); return { recommended: c.querySelectorAll(".rec-mark").length, options: c.querySelectorAll(".opt").length, reasons: [...c.querySelectorAll(".reason")].every((r) => r.textContent.length > 0) };');
  check('カードに、2 つ以上の選択肢、推奨の印 1 つ、すべての理由がある（R-6）', card.options >= 2 && card.recommended === 1 && card.reasons, card);
  await alice.shot('04-card');
  await alice.eval('window.__trace = null; return true;');
  await alice.eval('document.querySelector(".card:not(.answered) .opt.rec button").click(); return true;');
  await alice.until('window.__gekko.S.live === null && window.__gekko.S.tickets.filter((t) => t.type === "work").length === 3', 20000, 'カードの答えで作った作業チケット');
  s = await alice.state();
  const answer = s.conv.messages.find((m) => m.answerTo);
  check('カードで選んだ答えが alice の発言として残り、作業チケットができる（R-2、R-5）', answer?.user === 'alice' && s.tickets.filter((t) => t.type === 'work').length === 3, answer && { message: answer.message });

  // 会話のまとめ（判断 24）
  const sum = s.conv.summary;
  const caps = { purpose: 2, open: 4, decided: 5, facts: 4, qa: 3 };
  check('まとめの各節が上限の行数以下で、行に根拠の発言がある', Object.entries(caps).every(([k, n]) => sum.sec[k].length <= n) && Object.values(sum.sec).flat().every((r) => r.src.length > 0), Object.fromEntries(Object.entries(sum.sec).map(([k, v]) => [k, v.length])));
  check('まとめの決まったことの節が、記録から作られる（カードで作った作業チケット）', sum.sec.decided.some((r) => /W-\d+/.test(r.text)), sum.sec.decided.map((r) => r.text));
  const wrongRow = sum.sec.facts[0] ?? sum.sec.purpose[0];
  if (wrongRow) {
    await alice.clickText('.summary li', wrongRow.text);
    await alice.eval(`const li = [...document.querySelectorAll('.summary li')].find((x) => x.textContent.includes(${JSON.stringify(wrongRow.text)})); li.querySelector('button.mini').click(); return true;`);
    await alice.until(`window.__gekko.S.conv.summary.sec.open.some((r) => r.key.startsWith('recheck:'))`, 10000, '確かめ直しの行');
    check('まとめの行を「違う」にすると、行が消え、「確かめ直す」の行ができる（R-11、R-12）', true);
  }
  await alice.shot('05-summary');

  // 4. 計画の下書き（AI の仕事）、確かめ、計画のチャット、提出
  await openTicket(alice, work.id);
  for (let i = 0; i < 40; i++) {
    await refresh(alice);
    if ((await alice.state()).detail.ticket.content.plan) break;
    await sleep(300);
  }
  s = await alice.state();
  check('作業チケットの計画は、報告のエージェントの下書きから始まる（白紙から書かない）', !!s.detail.ticket.content.plan && s.detail.jobs.at(-1)?.status === 'done', s.detail.jobs.map((j) => `${j.id}:${j.status}`));
  const prepSubmit = await alice.eval('const b = document.querySelector("#prepare-submit"); return b ? b.disabled : null;');
  check('確かめていない計画の項目が残る間は、提出の準備が押せない（R-18）', prepSubmit === true, prepSubmit);
  // 書きかけのチャットは、描き直しても残る（判断 29。確かめに答えると、取り直して描き直す）
  await alice.eval('const ta = document.querySelector(".chat textarea"); ta.value = "書きかけ"; ta.dispatchEvent(new Event("input")); return true;');
  for (let i = 0; i < 2; i++) {
    await alice.eval('document.querySelector(".box .card:not(.answered) .opt.rec button").click(); return true;');
    await alice.until(`window.__gekko.S.detail.ticket.content.checks.filter((c) => c.answer).length === ${i + 1}`, 10000, `確かめ ${i + 1}`);
  }
  const kept = await alice.eval('return document.querySelector(".chat textarea").value;');
  check('取り直して描き直しても、書きかけのチャットが残る', kept === '書きかけ', kept);
  await alice.eval('const ta = document.querySelector(".chat textarea"); ta.value = ""; ta.dispatchEvent(new Event("input")); return true;');
  check('「最新にする」のボタンがない（判断 29）', await alice.eval('return !document.querySelector("#refresh");'));
  check('開発者は、確かめに答えるだけで提出できる', !(await alice.eval('return document.querySelector("#prepare-submit").disabled;')));
  const t4 = await chatSend(alice, '手順に、境目の試験を先に書くことを足して');
  s = await alice.state();
  check('チャット（計画）: 返事が流れ、AI が計画の補足を書き直す', t4.firstText !== null && /境目の試験/.test(s.detail.ticket.content.plan.notes), s.detail.ticket.content.plan.notes);
  await alice.shot('06-plan');
  await signFlow(alice, 'submit');
  await waitTicketState(alice, work.id, 'submitted');

  // 5. bob が尋ね、指示と CLAUDE.md を読み、承認する
  await refresh(bob);
  const bobTurn = (await ticket(bob, work.id))?.yourTurn;
  check('一覧の「あなたの番」に、bob の承認が出る', bobTurn === '承認する', bobTurn);
  await openTicket(bob, work.id);
  const before = await bob.eval('const b = document.querySelector("#prepare-approve"); return b ? b.disabled : null;');
  check('指示と CLAUDE.md を開く前は、承認の準備が押せない（R-47）', before === true, before);
  const t5 = await chatSend(bob, 'この計画を承認してよいか');
  s = await bob.state();
  const ask = s.detail.chat.at(-1);
  check('チャット（尋ねる）: AI が推奨と根拠で答え、質問した人と時刻と一緒に記録に残る', t5.firstText !== null && ask.user === 'bob' && /推奨/.test(ask.reply) && ask.token?.scope === 'ticket:read' && !!ask.at, { user: ask.user, scope: ask.token?.scope });
  await bob.click('#read-agent');
  await bob.until('window.__gekko.S.read[window.__gekko.S.detail.ticket.id]?.agent');
  await bob.click('#read-claude');
  await bob.until('window.__gekko.S.read[window.__gekko.S.detail.ticket.id]?.claude');
  const docs = await bob.eval('return [...document.querySelectorAll(".doctabs button")].map((b) => b.textContent);');
  check('承認の画面から、エージェントの指示と出発のコミットの CLAUDE.md を開ける（R-47）', docs.includes('エージェントの指示') && docs.includes('出発の CLAUDE.md'), docs);
  await bob.shot('07-approve');
  await signFlow(bob, 'approve');
  await waitTicketState(alice, work.id, 'review');

  // 6. 採用、マージ、リリース
  await openTicket(alice, work.id);
  await signFlow(alice, 'adopt');
  await waitTicketState(alice, work.id, 'adopted');
  await tab(alice, 'tickets');
  await alice.click('#draft-merge');
  await alice.until('window.__gekko.S.tickets.some((t) => t.type === "merge")');
  const merge = (await alice.state()).tickets.find((t) => t.type === 'merge');
  await openTicket(alice, merge.id);
  await signFlow(alice, 'submit');
  await refresh(bob);
  await openTicket(bob, merge.id);
  await signFlow(bob, 'approve');
  await waitTicketState(alice, merge.id, 'done');
  await openTicket(alice, merge.id);
  await alice.click('#draft-release');
  await alice.until('window.__gekko.S.tickets.some((t) => t.type === "release")');
  const release = (await alice.state()).tickets.find((t) => t.type === 'release');
  await openTicket(alice, release.id);
  const relBlocked = await alice.eval('return document.querySelector("#prepare-submit").disabled;');
  check('「失敗時に戻せる」が空欄の間は、リリースを提出できない（R-39）', relBlocked === true, relBlocked);
  await alice.clickText('.ops .box button', 'はい');
  await alice.until('window.__gekko.S.detail.ticket.content.reversible === "yes"');
  await signFlow(alice, 'submit');
  await refresh(bob);
  await openTicket(bob, release.id);
  await signFlow(bob, 'approve');
  await waitTicketState(alice, release.id, 'done');
  check('本線を最後まで通せる（作業、採用、マージ、リリース）', true);
  {
    await refresh(alice);
    const ts = (await alice.state()).tickets;
    const done = ts.find((t) => t.id === work.content.changeIds[0]);
    const planning = ts.filter((t) => t.type === 'change' && t.filed && ts.some((w) => w.type === 'work' && w.state === 'draft' && w.content.changeIds.includes(t.id)));
    check('リリースが終わると、変更チケットの状態が記録から求めて「完了」になり、下書きの作業に入ったものは「進行中（計画中）」になる（R-69）',
      done?.status?.label === '完了' && planning.length > 0 && planning.every((t) => t.status?.stage === '計画中'),
      { done: done?.status?.label, planning: planning.map((t) => `${t.id}: ${t.status?.label}`) });
  }
  // リリースとマージの結果のタブ（作業の結果と同じ形）と、報告の Markdown の描画
  {
    await refresh(bob);
    await openTicket(bob, release.id);
    await bob.until('document.querySelector(\'[data-doc="result"]\')', 10000, 'リリースの結果のタブ');
    await bob.click('[data-doc="result"]');
    const relView = await bob.eval('const d = document.querySelector(".docbody"); return { text: d.textContent, cards: d.querySelectorAll(".card").length };');
    await bob.shot('10-release-result');
    check('リリースの結果のタブに、デプロイと確かめのステップ、動いているバージョンの一致が出る', relView.cards === 1 && /デプロイと確かめ/.test(relView.text) && /verify/.test(relView.text) && /リリースしたコミットと一致/.test(relView.text), relView.text.slice(0, 160));
    await openTicket(bob, merge.id);
    await bob.until('document.querySelector(\'[data-doc="result"]\')', 10000, 'マージの結果のタブ');
    await bob.click('[data-doc="result"]');
    const merText = await bob.eval('return document.querySelector(".docbody").textContent;');
    await bob.shot('11-merge-result');
    check('マージの結果のタブに、main を進めたコミットとマージのテストの合否が出る', /main を進めたコミット/.test(merText) && /マージのテスト/.test(merText) && /合格/.test(merText), merText.slice(0, 160));
    await openTicket(alice, work.id);
    await alice.until('document.querySelector(\'[data-doc="result"]\')', 10000, '作業の結果のタブ');
    await alice.click('[data-doc="result"]');
    const rep = await alice.eval('const r = document.querySelector(".report"); return { h: r.querySelectorAll("h3,h4").length, li: r.querySelectorAll("li").length, table: r.querySelectorAll("table td").length, code: r.querySelectorAll("code").length, strong: r.querySelectorAll("strong").length, script: document.querySelectorAll(".report script").length, injected: window.__injected === true };');
    await alice.shot('12-work-report');
    check('作業の報告の Markdown が、見出し、入れ子の箇条書き、表、コード、太字で描かれる', rep.h >= 2 && rep.li >= 2 && rep.table === 4 && rep.code >= 1 && rep.strong === 1, rep);
    check('報告の中の HTML は文字のまま出て、画面のコードとして動かない', rep.script === 0 && !rep.injected, rep);
  }

  // 7. 監査: 動いているバージョンから起票の署名まで辿る
  const a = await (await fetch(`${ORIGIN}/local/audit`)).json();
  check('監査が 8 つの署名を辿り、食い違いがない', a.signatureCount === 8 && a.problems.length === 0, { signatures: a.signatureCount, problems: a.problems, steps: a.steps?.map((x) => x.ticketId) });

  // 8. 返事の途中で画面を閉じても、返事の全文が記録に置かれる（R-108）
  await tab(alice, 'conversation');
  const cut = await alice.eval(`
    const token = JSON.parse(sessionStorage.getItem('gekko.session')).access;
    const ac = new AbortController();
    const r = await fetch('/chat', { method: 'POST', signal: ac.signal, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify({ topic: 'conv', message: '途中で閉じる確かめ。延長の回数の上限を 2 回にしたい' }) });
    const reader = r.body.getReader();
    let got = '';
    for (;;) { const { value } = await reader.read(); got += new TextDecoder().decode(value); if (got.includes('"type":"text"')) break; }
    ac.abort();
    return got.length;`);
  await sleep(6000);
  await refresh(alice);
  s = await alice.state();
  const closed = s.conv.messages.find((m) => m.message.startsWith('途中で閉じる'));
  check('返事の途中で閉じても、開き直すと返事の全文が読める', cut > 0 && closed?.status === 'done' && /下書き/.test(closed.reply ?? ''), closed && { status: closed.status, reply: closed.reply?.slice(0, 40) });
} catch (e) {
  failed++;
  console.log(`[不合格] 通しが途中で止まった: ${e.message}`);
} finally {
  ws.close();
  chrome.kill();
}
console.log(failed ? `\n不合格 ${failed} 件` : '\nすべて合格');
process.exit(failed ? 1 : 0);
