// gekko の画面（段階 4c）。ビルドせず、ブラウザーがそのまま読む。
// ログインは 2 通り。passkey は、署名と同じ passkey で、Cognito のカスタムの認証を画面から呼ぶ（passkey のクライアント。
// InitiateAuth と RespondToAuthChallenge）。パスワードは、Cognito の管理されたログイン（登録のクライアント。認可コードと PKCE）。
// パスワードで入ったトークンは、初めの passkey の登録にしか使えない（R-94）。画面も登録の区画だけを出し、登録が済んだら
// ログアウトして、passkey でログインし直してもらう。トークンは sessionStorage に置き、タブを閉じれば消える。
// AI が書いた文（チャットの返事、計画、作業の報告、差分）を出すので、HTML として解釈させない。要素はすべて textContent で作る。
// 進みは、画面が取りに行く（設計書 2 節、判断 29）。開いたとき、操作の後、画面が見えている間は 10 秒ごと。
// 取り直して中身が変わったときだけ描き直し、書きかけの文、選んだもの、スクロールの位置は保つ。
// AI とのやり取りはすべてチャットで、返事は関数 URL から SSE で流れてくる（判断 27）。チャットの部品は 1 つで、
// 全体の会話と、チケットのチャット（下書き、計画、尋ねる）で同じものを使う。

const cfg = await (await fetch('config.json', { cache: 'no-store' })).json();
const REDIRECT = `${location.origin}/`;
const KEY = 'gekko.session';
const RAW_BASE = cfg.rawBase ?? 'https://raw.githubusercontent.com';

// --- 小さな道具 ---
const $ = (id) => document.getElementById(id);
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat(Infinity)) if (c !== undefined && c !== null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
const random = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));
const short = (s, n = 12) => (s && s.length > n ? `${s.slice(0, n)}…` : s ?? '');
const time = (iso) => (iso ? new Date(iso).toLocaleString('ja-JP') : '');

function notice(msg, kind = 'error') {
  const n = $('notice');
  n.textContent = msg;
  n.className = `notice ${kind}`;
  n.hidden = !msg;
}

// --- ログイン ---
const session = () => JSON.parse(sessionStorage.getItem(KEY) ?? 'null');

const keep = (access, expiresIn) => sessionStorage.setItem(KEY, JSON.stringify({ access, exp: Date.now() + (expiresIn - 60) * 1000 }));

// パスワードでのログイン（管理されたログイン）
async function login() {
  const verifier = random(32);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const state = random(16);
  sessionStorage.setItem('gekko.pkce', JSON.stringify({ verifier, state }));
  const q = new URLSearchParams({ response_type: 'code', client_id: cfg.clientId, redirect_uri: REDIRECT, scope: 'openid profile', code_challenge_method: 'S256', code_challenge: challenge, state });
  location.assign(`${cfg.loginDomain}/oauth2/authorize?${q}`);
}

async function finishLogin(params) {
  const pkce = JSON.parse(sessionStorage.getItem('gekko.pkce') ?? 'null');
  sessionStorage.removeItem('gekko.pkce');
  history.replaceState(null, '', '/');
  if (!pkce || params.get('state') !== pkce.state) throw new Error('ログインの戻りが、始めたログインと合わない。もう一度ログインする');
  const r = await fetch(`${cfg.loginDomain}/oauth2/token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: cfg.clientId, code: params.get('code'), redirect_uri: REDIRECT, code_verifier: pkce.verifier }),
  });
  if (!r.ok) throw new Error(`トークンを取れない（${r.status}）。もう一度ログインする`);
  const t = await r.json();
  keep(t.access_token, t.expires_in);
}

// passkey でのログイン。Cognito のユーザープールの API を、認証なしで呼ぶ（公開のクライアント）
const COGNITO = cfg.cognitoEndpoint ?? `https://cognito-idp.${cfg.region}.amazonaws.com/`;
async function cognito(op, body) {
  const r = await fetch(COGNITO, {
    method: 'POST',
    headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': `AWSCognitoIdentityProviderService.${op}` },
    body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`ログインできない: ${data.message ?? data.__type ?? r.status}`);
  return data;
}

// passkey のログインの始め。challenge と、その人の有効な passkey の資格情報の ID を受け取る
async function startPasskey(u) {
  const start = await cognito('InitiateAuth', { AuthFlow: 'CUSTOM_AUTH', ClientId: cfg.passkeyClientId, AuthParameters: { USERNAME: u } });
  const p = start.ChallengeParameters ?? {};
  if (start.ChallengeName !== 'CUSTOM_CHALLENGE' || !p.challenge) throw new Error('passkey のログインを始められない');
  return { start, p, ids: JSON.parse(p.credentialIds ?? '[]') };
}

// パスワードでのログイン。passkey を持つ人は管理されたログインで拒まれ、Cognito のエラーのページから画面へ戻れない。
// そのため、移る前に passkey があるかを確かめ、あれば移らずに passkey でのログインを案内する
async function passwordLogin(username) {
  const u = username.trim();
  if (!u) throw new Error('利用者名を入れる');
  const { ids } = await startPasskey(u);
  if (ids.length) throw new Error('この利用者名には passkey が登録されている。パスワードでは入れないので、「passkey でログイン」を押す');
  localStorage.setItem('gekko.user', u);
  await login();
}

async function passkeyLogin(username) {
  const u = username.trim();
  if (!u) throw new Error('利用者名を入れる');
  const { start, p, ids } = await startPasskey(u);
  if (!ids.length) throw new Error('この利用者名には passkey が登録されていない。初めて使うときは、パスワードでログインして passkey を登録する');
  const cred = await navigator.credentials.get({
    publicKey: {
      challenge: fromB64url(p.challenge), rpId: location.hostname, userVerification: 'required', timeout: 120000,
      allowCredentials: ids.map((id) => ({ type: 'public-key', id: fromB64url(id) })),
    },
  });
  const r = cred.response;
  const done = await cognito('RespondToAuthChallenge', {
    ChallengeName: 'CUSTOM_CHALLENGE', ClientId: cfg.passkeyClientId, Session: start.Session,
    ChallengeResponses: {
      USERNAME: p.USERNAME ?? u,
      ANSWER: JSON.stringify({ credentialId: cred.id, clientDataJSON: b64url(r.clientDataJSON), authenticatorData: b64url(r.authenticatorData), signature: b64url(r.signature) }),
    },
  });
  if (!done.AuthenticationResult) throw new Error('passkey を確かめられなかった。もう一度試す');
  keep(done.AuthenticationResult.AccessToken, done.AuthenticationResult.ExpiresIn);
  localStorage.setItem('gekko.user', u);
}

function logout() {
  summarizeOnClose();
  sessionStorage.removeItem(KEY);
  location.assign(`${cfg.loginDomain}/logout?${new URLSearchParams({ client_id: cfg.clientId, logout_uri: REDIRECT })}`);
}

// --- API ---
function bearer() {
  const s = session();
  if (!s || s.exp < Date.now()) {
    sessionStorage.removeItem(KEY);
    showLogin('ログインの期限が切れた。もう一度ログインする');
    throw new Error('ログインの期限が切れた');
  }
  return `Bearer ${s.access}`;
}

async function api(method, path, body) {
  const r = await fetch(`${cfg.apiUrl}/api${path}`, {
    method, headers: { authorization: bearer(), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error ? `${data.error}${data.reason ? `（${data.step ?? ''} ${data.reason}）` : ''}` : `${method} ${path} が ${r.status}`);
  return data;
}

// --- 状態 ---
const S = {
  tab: 'tickets', me: null, tickets: [], detail: null, docTab: null, result: null, diff: null, fetchedAt: null, signing: null,
  conv: { messages: [], summary: null }, bundles: { bundles: [], jobs: [] },
  /** 流れている返事（1 度に 1 つ）。 */ live: null,
  /** 承認の前に開いた文書（R-47）。チケットごと。 */ read: {},
  /** 書きかけのチャット（話題ごと）。自動の取り直しで描き直しても消さない。 */ drafts: {},
  /** 束ねる欄で選んだ変更チケットと題名。 */ pick: { ids: new Set(), title: '' },
};
const has = (...roles) => roles.some((g) => S.me?.groups.includes(g));

// 自動の取り直し（判断 29）。見えている間だけ、10 秒ごと。15 分操作がなければ止め、操作か表示で再開する
const POLL_MS = 10_000;
const IDLE_MS = 15 * 60_000;
let lastInput = Date.now();
let polling = false;
/** 署名や送信の最中（passkey の確認を含む）は取り直さない。 */
let busy = 0;
let lastPrint = '';
const idle = () => Date.now() - lastInput > IDLE_MS;
async function poll() {
  if (document.hidden || polling || busy || S.live || !S.me?.viaPasskey || !(session()?.exp > Date.now())) return;
  if (idle()) {
    $('fetched').textContent = `取得 ${time(S.fetchedAt)}（操作がないので自動の取り直しを止めた。操作すると再開する）`;
    return;
  }
  polling = true;
  try {
    await refresh({ quiet: true });
  } finally {
    polling = false;
  }
}
for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
  addEventListener(ev, () => {
    const was = idle();
    lastInput = Date.now();
    if (was) poll();
  }, { passive: true });
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
setInterval(poll, POLL_MS);

/** 取り直した中身の指紋。同じなら描き直さない。 */
const print = () => JSON.stringify([S.me, S.tickets, S.detail, S.result, S.conv, S.bundles]);

async function refresh({ quiet = false } = {}) {
  try {
    const me = await api('GET', '/me');
    if (!me.viaPasskey) {
      S.me = me;
      return showEnroll();
    }
    const dev = me.groups.includes('developer');
    const [list, conv, bundles] = await Promise.all([
      api('GET', '/tickets'), dev ? api('GET', '/conversation') : null, dev ? api('GET', '/bundles') : null,
    ]);
    S.me = me;
    S.tickets = list.tickets;
    if (conv) S.conv = { messages: conv.messages, summary: conv.summary };
    if (bundles) S.bundles = bundles;
    // 取り直しても、同じチケットの署名の準備（チェックリストの答え）は保つ。状態が変われば、署名の欄が出し分ける
    const keepSign = S.signing;
    if (S.detail) await loadDetail(openId ?? S.detail.ticket.id, false);
    if (keepSign && keepSign.ticketId === S.detail?.ticket.id) S.signing = keepSign;
    S.fetchedAt = new Date().toISOString();
    if (!quiet) notice('');
  } catch (e) {
    notice(quiet ? `自動の取り直しに失敗した: ${e.message}` : e.message);
  }
  const p = print();
  if (quiet && p === lastPrint) {
    $('fetched').textContent = `取得 ${time(S.fetchedAt)}`;
    return;
  }
  lastPrint = p;
  render();
}

// 人が最後に開いたチケット。自動の取り直しが前のチケットを読んでいる間に別のチケットを開いても、遅れて届いた前のチケットで上書きしない
let openId = null;
async function loadDetail(id, draw = true) {
  if (draw) openId = id;
  const detail = await api('GET', `/tickets/${id}`);
  const t = detail.ticket;
  // 作業、マージ、リリースの結果（報告、差分、AI の外のビルド、失敗の理由）。下書きと承認待ちの間は、まだ何もない
  const result = t.type !== 'change' && !['draft', 'submitted'].includes(t.state) ? await api('GET', `/tickets/${id}/result`) : null;
  if (openId && id !== openId) return;
  const same = S.detail?.ticket.id === id;
  S.detail = detail;
  S.result = result;
  if (!same) {
    S.signing = null;
    S.diff = null;
    S.docTab = null;
  }
  if (draw) render();
}

// 操作の後は、返事を出し、今の状態を取り直す
async function act(fn, done) {
  busy++;
  try {
    await fn();
    await refresh();
    if (done) notice(done, 'ok');
  } catch (e) {
    notice(e.name === 'NotAllowedError' ? 'passkey の確認が取り消されたか、時間切れになった。もう一度押す' : e.message);
    render();
  } finally {
    busy--;
  }
}

// --- passkey ---
async function registerPasskey() {
  const o = await api('POST', '/passkeys/options');
  const cred = await navigator.credentials.create({
    publicKey: {
      ...o,
      challenge: fromB64url(o.challenge),
      user: { ...o.user, id: fromB64url(o.user.id) },
      excludeCredentials: (o.excludeCredentials ?? []).map((c) => ({ ...c, id: fromB64url(c.id) })),
    },
  });
  await api('POST', '/passkeys', {
    id: cred.id, rawId: b64url(cred.rawId), type: cred.type,
    response: {
      clientDataJSON: b64url(cred.response.clientDataJSON), attestationObject: b64url(cred.response.attestationObject),
      transports: cred.response.getTransports?.() ?? [],
    },
    clientExtensionResults: cred.getClientExtensionResults(), authenticatorAttachment: cred.authenticatorAttachment ?? undefined,
  });
}

// 署名: チェックリストを取り、全項目に「はい」を付けたら、対象のハッシュの challenge に passkey で署名する
const SIGN_LABEL = { file: '起票する', submit: '提出する', approve: '承認する', adopt: '採用する' };
const SIGN_DONE = { file: '起票', submit: '提出', approve: '承認', adopt: '採用' };
const SIGN_ROLES = {
  'change:file': ['developer'], 'work:submit': ['developer'], 'work:approve': ['approver'], 'work:adopt': ['developer'],
  'merge:submit': ['librarian', 'developer'], 'merge:approve': ['approver'], 'release:submit': ['librarian', 'developer'], 'release:approve': ['approver'],
};
const unanswered = (t) => (t.content.checks ?? []).filter((c) => !c.answer).length;

/** 今このチケットで自分がする署名と、まだできない理由。 */
function signKindOf(t) {
  const mine = t.createdBy === S.me.user;
  let kind = null;
  if (t.type === 'change') kind = mine && (t.state === 'draft' || t.state === 'open') ? 'file' : null;
  else if (t.state === 'draft') kind = mine || t.type !== 'work' ? 'submit' : null;
  else if (t.state === 'submitted') kind = t.submittedBy !== S.me.user ? 'approve' : null;
  else if (t.state === 'review' && t.type === 'work') kind = mine ? 'adopt' : null;
  if (!kind || !has(...SIGN_ROLES[`${t.type}:${kind}`])) return { kind: null };
  // 画面でも止める理由（署名を確かめるサービスも、同じ理由で拒む）
  let blocked;
  if (t.type === 'work' && kind === 'submit') {
    if (!t.content.plan) blocked = '計画の下書きがまだない';
    else if (unanswered(t)) blocked = `計画の確かめが ${unanswered(t)} 問残っている（R-18）`;
  }
  if (t.type === 'release' && kind === 'submit' && !t.content.reversible) blocked = '「失敗時に戻せる」に答える（R-39）';
  if (t.type === 'work' && kind === 'approve') {
    const r = S.read[t.id] ?? {};
    if (!r.agent || !r.claude) blocked = 'エージェントの指示と、出発のコミットの CLAUDE.md を開いて読む（R-47）';
  }
  return { kind, blocked };
}

async function prepareSign(t, kind) {
  const c = await api('POST', `/tickets/${t.id}/challenge`, { kind, answers: {} });
  S.signing = { ticketId: t.id, kind, items: c.checklist, answers: {} };
  render();
}

async function sign() {
  const { ticketId, kind, items, answers } = S.signing;
  if (!items.every((i) => answers[i] === 'yes')) throw new Error('チェックリストのすべてに「はい」を付ける');
  const c = await api('POST', `/tickets/${ticketId}/challenge`, { kind, answers });
  if (!S.me.passkeys.length) throw new Error('passkey がない。先に「passkey」のタブで登録する');
  const cred = await navigator.credentials.get({
    publicKey: {
      challenge: fromB64url(c.challenge), rpId: location.hostname, userVerification: 'required', timeout: 120000,
      allowCredentials: S.me.passkeys.map((p) => ({ type: 'public-key', id: fromB64url(p.credentialId) })),
    },
  });
  const r = cred.response;
  await api('POST', `/tickets/${ticketId}/sign`, {
    kind, answers, credentialId: cred.id,
    assertion: { clientDataJSON: b64url(r.clientDataJSON), authenticatorData: b64url(r.authenticatorData), signature: b64url(r.signature) },
  });
  S.signing = null;
}

// --- チャット（判断 27） ---
// 返事は、関数 URL から SSE で流れてくる。届いた本文は、溜まった量に応じて打つ速さを変えて出す（事実 8-5: ツールの後の本文は
// 数秒待った後にまとめて届く）。本文が来ない間は「考えています… N 秒」を出す。途中で切れても、返事はサーバーが記録に置く（R-108）。

/** 打つ表示。溜まった字数が多いほど、1 回に多く出す（およそ 0.5 秒で追いつく）。 */
function typer(onText) {
  let queue = '';
  let shown = '';
  let timer = null;
  const tick = () => {
    if (!queue) {
      timer = null;
      return;
    }
    const n = Math.max(1, Math.ceil(queue.length / 30));
    shown += queue.slice(0, n);
    queue = queue.slice(n);
    onText(shown);
    timer = setTimeout(tick, 16);
  };
  return {
    push(s) {
      queue += s;
      timer ??= setTimeout(tick, 0);
    },
    get idle() {
      return !queue;
    },
    flush() {
      shown += queue;
      queue = '';
      onText(shown);
    },
  };
}

/** チャットに送り、流れる返事を S.live に映す。終わったら記録を取り直す。 */
async function sendChat(topic, body) {
  if (S.live) throw new Error('前の返事が流れている');
  const live = { topic, text: '', tool: null, state: 'sending', startedAt: Date.now(), waitingSince: Date.now(), message: body.message ?? null, error: null };
  S.live = live;
  render();
  const paint = () => drawLive();
  const t = typer((s) => {
    live.text = s;
    paint();
  });
  const clock = setInterval(paint, 1000);
  let finished = false;
  try {
    const r = await fetch(cfg.chatUrl, {
      method: 'POST', headers: { authorization: bearer(), 'content-type': 'application/json' },
      body: JSON.stringify({ topic, ...body }),
    });
    if (!(r.headers.get('content-type') ?? '').includes('text/event-stream')) {
      const j = await r.json().catch(() => ({}));
      throw new Error(j.error ?? `チャットが ${r.status} で答えた`);
    }
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const data = buf.slice(0, i).split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('');
        buf = buf.slice(i + 2);
        if (!data) continue;
        const e = JSON.parse(data);
        if (e.type === 'accepted') {
          live.state = 'thinking';
          live.message = e.message.message;
          live.waitingSince = Date.now();
        } else if (e.type === 'text') {
          live.state = 'writing';
          t.push(e.text);
        } else if (e.type === 'tool_start') {
          live.tool = e.name;
          live.state = 'tool';
        } else if (e.type === 'tool_end') {
          live.tool = null;
          live.state = 'thinking';
          live.waitingSince = Date.now();
        } else if (e.type === 'done') {
          finished = true;
        } else if (e.type === 'error') {
          finished = true;
          live.error = e.error;
        } else if (e.type === 'summary') {
          S.conv.summary = e.summary;
        }
        paint();
      }
    }
    if (!finished) live.error = '返事の途中で接続が切れた。返事はサーバーが記録に置くので、少し待つと自動で出る';
  } catch (e) {
    live.error = e.message;
  } finally {
    clearInterval(clock);
    // 出しきってから記録に切り替える
    while (!t.idle) await new Promise((ok) => setTimeout(ok, 50));
    const error = live.error;
    S.live = null;
    await refresh();
    if (error) notice(error);
  }
}

/** 流れている返事の欄だけを描き直す（入力欄を消さないため、全体は描き直さない）。 */
function drawLive() {
  const el = document.getElementById('live');
  if (!el || !S.live) return;
  el.replaceChildren(...liveNodes(S.live));
  el.scrollIntoView({ block: 'nearest' });
}

function liveNodes(l) {
  const secs = Math.floor((Date.now() - l.waitingSince) / 1000);
  const status = l.state === 'sending' ? '送っています…'
    : l.state === 'tool' ? `ツール ${l.tool} を使っています…`
      : l.state === 'thinking' ? `考えています… ${secs} 秒` : '';
  return [
    l.message ? h('div', { class: 'human' }, h('span', { class: 'muted' }, `${S.me.user}  いま`), h('pre', {}, l.message)) : null,
    h('div', { class: 'ai' },
      h('span', { class: 'muted' }, 'AI'),
      l.text ? h('pre', {}, l.text) : null,
      status ? h('p', { class: 'wait' }, status) : null),
  ];
}

/** カード。答えたカードは、選んだ答えを示す。答えていないカードは、選ぶボタンを出す（R-2、R-6）。 */
function cardView(topic, m, card, ci, answers) {
  const a = answers.get(`${m.id}#${ci}`);
  return h('div', { class: `card${a ? ' answered' : ''}` },
    h('p', { class: 'q' }, card.question),
    card.options.map((o, oi) => h('div', { class: `opt${o.recommended ? ' rec' : ''}${a?.option === oi ? ' chosen' : ''}` },
      a ? h('span', { class: 'label' }, a.option === oi ? '✔ ' : '', o.label) : h('button', {
        type: 'button', disabled: !!S.live || m.user !== S.me.user,
        onclick: () => sendChat(topic, { answerTo: { messageId: m.id, card: ci, option: oi } }),
      }, o.label),
      o.recommended ? h('span', { class: 'rec-mark' }, '推奨') : null,
      o.changeIds?.length ? h('span', { class: 'mono muted' }, o.changeIds.join('、')) : null,
      h('span', { class: 'reason muted' }, o.reason))));
}

/** チャットの部品。topic は 'conv' か 'ticket:<ID>'。 */
function chatView(topic, messages, opts = {}) {
  const answers = new Map(messages.filter((m) => m.answerTo).map((m) => [`${m.answerTo.messageId}#${m.answerTo.card}`, m.answerTo]));
  const waitingCards = messages.flatMap((m) => (m.cards ?? []).map((_, ci) => `${m.id}#${ci}`)).filter((k) => !answers.has(k));
  const pending = messages.some((m) => m.status === 'pending');
  const liveHere = S.live?.topic === topic;
  const input = h('textarea', { rows: 3, placeholder: opts.placeholder ?? '書いて送る', 'data-keep': `chat:${topic}`, oninput: (e) => { S.drafts[topic] = e.target.value; } });
  input.value = S.drafts[topic] ?? '';
  const blocked = waitingCards.length ? 'カードに答えてから送る（R-3）' : pending && !liveHere ? '前の発言の返事を作っている。できたら自動で出る' : S.live ? '返事が流れている' : null;
  const items = messages.map((m) => h('div', { class: 'msg', id: `m-${topic}-${m.seq}`, 'data-seq': m.seq },
    h('div', { class: m.answerTo ? 'human answer' : 'human' },
      h('span', { class: 'muted' }, `#${m.seq}  ${m.user}  ${time(m.at)}${m.answerTo ? '  カードの答え' : ''}`), h('pre', {}, m.message)),
    m.status === 'pending' ? (liveHere ? null : h('div', { class: 'ai muted' }, '返事を作っている。できたら自動で出る'))
      : h('div', { class: m.status === 'error' ? 'ai ng' : 'ai' },
        h('span', { class: 'muted', title: m.token?.act ?? '' }, `AI  ${time(m.repliedAt)}${m.turns ? `  ${m.turns} ターン` : ''}${m.token?.act ? `  ${m.token.sub} の代理（${agentName(m.token.act)}、${m.token.scope}）` : ''}`),
        h('pre', {}, m.status === 'error' ? `失敗した: ${m.error}` : m.reply),
        (m.cards ?? []).map((c, ci) => cardView(topic, m, c, ci, answers)))));
  const send = (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    delete S.drafts[topic];
    sendChat(topic, { message: text });
  };
  return h('div', { class: 'chat' },
    items.length || liveHere ? items : h('p', { class: 'muted' }, 'まだ発言がない'),
    liveHere ? h('div', { class: 'msg live', id: 'live' }, liveNodes(S.live)) : null,
    opts.readOnly ? h('p', { class: 'muted' }, opts.readOnly)
      : h('form', { class: 'box', onsubmit: send },
        input,
        blocked ? h('p', { class: 'muted' }, blocked) : null,
        h('button', { type: 'submit', class: 'primary', disabled: !!blocked }, '送る')));
}

// 会話を閉じるとき（タブを移る、ログアウト、ページを離れる）、まとめに入れていない発言があれば更新を頼む（R-10）
function summarizeOnClose() {
  const last = Math.max(0, ...S.conv.messages.map((m) => m.seq));
  if (!has('developer') || !S.conv.summary || last <= (S.conv.summary.lastSeq ?? 0)) return;
  const s = session();
  if (!s || s.exp < Date.now()) return;
  fetch(cfg.chatUrl, { method: 'POST', keepalive: true, headers: { authorization: `Bearer ${s.access}`, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'summarize' }) }).catch(() => undefined);
  S.conv.summary.lastSeq = last;
}

// --- 描画 ---
function showLogin(msg) {
  S.me = null;
  $('tabs').hidden = $('logout').hidden = true;
  $('who').textContent = '';
  $('fetched').textContent = '';
  const name = h('input', { type: 'text', id: 'username', autocomplete: 'username', placeholder: '利用者名', value: localStorage.getItem('gekko.user') ?? '' });
  const viaPasskey = async (e) => {
    e.preventDefault();
    try {
      await passkeyLogin(name.value);
      await refresh();
    } catch (err) {
      notice(err.name === 'NotAllowedError' ? 'passkey の確認が取り消されたか、時間切れになった。もう一度押す' : err.message);
    }
  };
  $('main').replaceChildren(h('section', { class: 'login' },
    h('p', {}, 'gekko を使うには、ログインする。'),
    msg ? h('p', { class: 'muted' }, msg) : null,
    h('form', { class: 'box', onsubmit: viaPasskey },
      name, h('button', { type: 'submit', class: 'seal', id: 'passkey-login' }, 'passkey でログイン')),
    h('p', { class: 'muted' }, '初めて使うときは、管理者から受け取ったパスワードでログインし、passkey を登録する。'),
    h('button', { type: 'button', id: 'password-login', onclick: async () => { try { await passwordLogin(name.value); } catch (err) { notice(err.message); } } }, 'パスワードでログイン')));
}

// パスワードで入ったとき: passkey の登録だけを出す。登録が済んだら、ログアウトして passkey でログインし直してもらう
function showEnroll() {
  $('tabs').hidden = true;
  $('logout').hidden = false;
  $('who').textContent = S.me.user;
  $('fetched').textContent = '';
  const enroll = async () => {
    try {
      await registerPasskey();
      localStorage.setItem('gekko.user', S.me.user);
      sessionStorage.setItem('gekko.enrolled', '1');
      logout();
    } catch (e) {
      notice(e.name === 'NotAllowedError' ? 'passkey の作成が取り消されたか、時間切れになった。もう一度押す' : e.message);
    }
  };
  $('main').replaceChildren(S.me.passkeys.length
    ? h('section', { class: 'login' },
      h('p', {}, 'この利用者には passkey が登録されている。パスワードでは使えないので、ログアウトして「passkey でログイン」で入る。'),
      h('button', { type: 'button', class: 'primary', onclick: logout }, 'ログアウトする'))
    : h('section', { class: 'login' },
      h('p', {}, 'gekko を使う前に、この端末で passkey を登録する。'),
      h('p', { class: 'muted' }, 'passkey は、ログインと、起票、提出、承認、採用の署名に使う。登録すると、パスワードではログインできなくなる。端末をなくしたときは、管理者に passkey を失効させてもらい、登録し直す。'),
      h('button', { type: 'button', class: 'seal', id: 'enroll', onclick: enroll }, 'passkey を登録する')));
}

function render() {
  if (!S.me || !S.me.viaPasskey) return;
  $('tabs').hidden = $('logout').hidden = false;
  $('who').textContent = `${S.me.user}（${S.me.groups.join('、') || '役なし'}）`;
  $('fetched').textContent = S.fetchedAt ? `取得 ${time(S.fetchedAt)}` : '';
  for (const b of document.querySelectorAll('#tabs button')) {
    b.classList.toggle('on', b.dataset.tab === S.tab);
    b.hidden = (b.dataset.tab === 'conversation' || b.dataset.tab === 'bundles') && !has('developer');
  }
  const view = { tickets: ticketsView, conversation: conversationView, bundles: bundlesView, passkeys: passkeysView }[S.tab]();
  // 描き直しても、スクロールの位置と、入力の欄のフォーカスとカーソルを保つ
  const scrolls = [...document.querySelectorAll('#main pre, #main .chat')].map((e) => e.scrollTop);
  const y = scrollY;
  const f = document.activeElement?.dataset?.keep ? { key: document.activeElement.dataset.keep, a: document.activeElement.selectionStart, b: document.activeElement.selectionEnd } : null;
  $('main').replaceChildren(view);
  [...document.querySelectorAll('#main pre, #main .chat')].forEach((e, i) => { if (scrolls[i]) e.scrollTop = scrolls[i]; });
  scrollTo(0, y);
  const el = f && document.querySelector(`[data-keep="${f.key}"]`);
  if (el) {
    el.focus({ preventScroll: true });
    el.setSelectionRange?.(f.a, f.b);
  }
}

const STATE_LABEL = { open: '未着手', draft: '下書き', submitted: '承認待ち', approved: '動いている', review: 'レビュー待ち', adopting: '採用中', adopted: '採用済み', done: '終わった', failed: '失敗した' };
const TYPE_LABEL = { change: '変更', work: '作業', merge: 'マージ', release: 'リリース' };
/** SPIFFE ID から、Runtime の名前（gekko15_conversation など）を取り出す。全体は title で読める。 */
const agentName = (spiffe) => /runtime\/([^/]+)/.exec(spiffe ?? '')?.[1] ?? short(spiffe, 30);
// 起票した変更チケットは、API が記録から求めた状態（決まり H）を出す
const stateTag = (s, status) => (status ? h('span', { class: `state c-${status.state}` }, status.label) : h('span', { class: `state s-${s}` }, STATE_LABEL[s] ?? s));

function ticketsView() {
  // 自分の番のチケットを上に出す
  const sorted = [...S.tickets].sort((a, b) => (a.yourTurn ? 0 : 1) - (b.yourTurn ? 0 : 1));
  const rows = sorted.map((t) => h('tr', { class: S.detail?.ticket.id === t.id ? 'sel' : '', 'data-id': t.id, onclick: () => act(() => loadDetail(t.id)) },
    h('td', { class: 'mono' }, t.id), h('td', {}, TYPE_LABEL[t.type] ?? t.type), h('td', {}, stateTag(t.state, t.status)), h('td', {}, t.title),
    h('td', {}, t.yourTurn ? h('span', { class: 'turn' }, t.yourTurn) : '')));
  const list = h('section', { class: 'panel' },
    h('h2', {}, 'チケット'),
    rows.length ? h('table', { class: 'list' }, h('thead', {}, h('tr', {}, h('th', {}, 'ID'), h('th', {}, '種類'), h('th', {}, '状態'), h('th', {}, '題名'), h('th', {}, 'あなたの番'))), h('tbody', {}, rows))
      : h('p', { class: 'muted' }, 'チケットはまだない。変更チケットは「会話」で AI に話すと、下書きができる。'),
    mergeForm());
  return S.detail ? h('div', { class: 'stack-gap' }, list, detailView()) : list;
}

function mergeForm() {
  if (!has('librarian', 'developer')) return null;
  if (!S.tickets.some((t) => t.type === 'work' && t.state === 'adopted')) return null;
  return h('div', { class: 'box' },
    h('button', { type: 'button', id: 'draft-merge', onclick: () => act(() => api('POST', '/tickets', { type: 'merge' }), 'マージチケットを下書きした') }, '採用した作業のマージチケットを下書きする'));
}

const field = (label, value) => h('div', { class: 'field' }, h('div', { class: 'k' }, label), h('div', { class: 'v' }, value ?? ''));
const PLAN_LABEL = { purpose: '目的', goal: '目標', done: '達成の基準', cutoff: '打ち切りの基準', steps: '手順' };
const planValue = (section, v) => (section === 'cutoff' ? `ターン ${v.maxTurns} 回、期限 ${v.deadlineMinutes} 分` : Array.isArray(v) ? v.map((x, i) => `${i + 1}. ${x}`).join('\n') : v);

/** チケットの画面: 左に操作（自分の番、署名、チャット）、右に文書のタブ。 */
function detailView() {
  const t = S.detail.ticket;
  const tabs = docTabs(t);
  const cur = tabs.find((x) => x.key === S.docTab) ?? tabs[0];
  return h('section', { class: 'panel' },
    h('h2', {}, `${t.id} ${t.title}`),
    h('p', {}, stateTag(t.state, t.status), ` ${TYPE_LABEL[t.type]}チケット。作った人 ${t.createdBy}${t.createdVia ? `（AI の代理: ${short(t.createdVia.replace(/^spiffe:\/\/[^/]+/, 'spiffe://…'), 60)}）` : ''}、${time(t.createdAt)}`,
      t.yourTurn ? h('span', { class: 'turn' }, ` あなたの番: ${t.yourTurn}`) : ''),
    h('div', { class: 'detail' },
      h('div', { class: 'ops' }, opsView(t)),
      h('div', { class: 'doc' },
        h('nav', { class: 'doctabs' }, tabs.map((x) => h('button', { type: 'button', class: x.key === cur.key ? 'on' : '', 'data-doc': x.key, onclick: () => { S.docTab = x.key; render(); } }, x.label))),
        h('div', { class: 'docbody' }, cur.view()))));
}

function docTabs(t) {
  const tabs = [];
  if (t.type === 'change') {
    tabs.push({ key: 'request', label: '要求の文書', view: () => changeDoc(t) });
  }
  if (t.type === 'work') {
    tabs.push({ key: 'plan', label: '計画', view: () => planDoc(t) });
    tabs.push({ key: 'changes', label: '変更チケット', view: () => h('div', {}, t.content.changes.map((c) => field(c.id, h('span', { class: 'mono' }, `版 ${c.version}  ${short(c.contentHash, 16)}`))),
      field('系列', t.content.series), field('出発のコミット', h('span', { class: 'mono' }, t.content.startCommit))) });
    if (t.state === 'submitted' || S.read[t.id]) {
      tabs.push({ key: 'agent', label: 'エージェントの指示', view: () => readDoc(t, 'agent') });
      tabs.push({ key: 'claude', label: '出発の CLAUDE.md', view: () => readDoc(t, 'claude') });
    }
    if (S.result && (S.result.report !== undefined || S.result.builds?.length || S.result.failure)) tabs.push({ key: 'result', label: '作業の結果', view: () => resultDoc(t) });
  }
  if (t.type === 'merge' || t.type === 'release') {
    tabs.push({ key: 'content', label: t.type === 'merge' ? 'マージの内容' : 'リリースの内容', view: () => mergeDoc(t) });
    tabs.push({ key: 'diff', label: '差分', view: () => diffDoc(t) });
    if (S.result) tabs.push({ key: 'result', label: t.type === 'merge' ? 'マージの結果' : 'リリースの結果', view: () => resultDoc(t) });
  }
  tabs.push({ key: 'record', label: '署名と記録', view: () => recordDoc(t) });
  return tabs;
}

function changeDoc(t) {
  const c = t.content;
  return h('div', {},
    field('題名', c.title), field('何を変えたいか', h('pre', {}, c.what)), field('背景', h('pre', {}, c.background)),
    field('きっかけの会話の抜き書き', h('pre', {}, c.excerpt)), field('受け入れの目安', h('pre', {}, c.acceptance)),
    field('きっかけの発言', `${c.trigger?.user ?? ''} の会話の #${c.trigger?.seq ?? '?'}`),
    t.filed ? field('起票した版', h('span', { class: 'mono' }, `版 ${t.filed.version}  ${short(t.filed.contentHash, 16)}  ${t.filed.signer}  ${time(t.filed.at)}`))
      : field('起票', h('span', { class: 'wait' }, 'まだ起票していない。起票するまで作業の対象にならない')));
}

function planDoc(t) {
  const p = t.content.plan;
  if (!p) return h('p', { class: 'muted' }, '計画は、AI の仕事が下書きする。下書きができたら、自動で出る。');
  const answered = new Map((t.content.checks ?? []).filter((c) => c.answer).map((c) => [c.section, c]));
  return h('div', {},
    Object.entries(PLAN_LABEL).map(([k, l]) => field(l, h('div', {},
      h('pre', {}, planValue(k, p[k])),
      (t.content.checks ?? []).some((c) => c.section === k) ? h('span', { class: answered.has(k) ? 'ok' : 'wait' }, answered.has(k) ? `確かめた（${answered.get(k).answer.by}）` : '確かめていない') : null))),
    p.notes ? field('補足', h('pre', {}, p.notes)) : null);
}

const mono = (v) => h('span', { class: 'mono' }, v ?? '');
const PURPOSE_LABEL = { test: '作業の中のテスト', 'merge-test': 'マージのテスト', deploy: 'デプロイと確かめ', bundle: 'ワーキングコピーの bundle', materialize: '採用のコミットのファイル' };

/** 作業、マージ、リリースの結果。どれも同じ形で、失敗の理由、結末、AI の報告、AI の外のビルド、差分の順に描く。 */
function resultDoc(t) {
  const r = S.result;
  const failed = t.state === 'failed'
    ? h('div', { class: 'box' }, h('h3', { class: 'ng' }, '失敗した'),
      r.failure ? [h('p', {}, r.failure.reason), r.failure.buildId ? field('止まったビルド', mono(r.failure.buildId)) : null, field('時刻', time(r.failure.at))]
        : h('p', { class: 'muted' }, '失敗の理由は記録していない（理由を残すようにした版より前に失敗した）'))
    : null;
  let outcome = null;
  if (t.type === 'merge' && r.outcome) {
    outcome = h('div', {}, field('main を進めたコミット', mono(r.outcome.commit)), field('進める前の main', mono(r.outcome.mainBefore)),
      field('マージのブランチ', mono(r.outcome.branch)), field('合否の根拠のビルド', mono(r.outcome.buildId)));
  }
  if (t.type === 'release' && r.outcome) {
    const same = r.outcome.runningVersion === t.content.commit;
    outcome = h('div', {}, field('動いているバージョン', h('span', {}, mono(r.outcome.runningVersion), h('span', { class: same ? 'ok' : 'ng' }, same ? '  リリースしたコミットと一致' : '  リリースしたコミットと違う'))),
      field('デプロイのビルド', mono(r.outcome.buildId)), field('終わった時刻', time(r.outcome.at)));
  }
  const report = r.report !== undefined
    ? [h('h3', { class: 'ai' }, '作業の報告（AI が書いた）'), h('div', { class: 'ai report' }, md(r.report)), h('details', {}, h('summary', {}, '元の Markdown'), h('pre', {}, r.report))]
    : null;
  const builds = r.builds?.length ? [h('h3', {}, 'ビルド（AI の外で走らせた）'), r.builds.map(buildView)]
    : h('p', { class: 'muted' }, t.type === 'work' ? 'AI の外のテストのビルドはない（作業の AI がテストを頼まなかったか、頼みが届かなかった）' : 'ビルドの記録はない');
  const diff = r.diff !== undefined ? [h('h3', {}, `差分（sha256 ${short(r.diffSha256, 16)}）`), h('pre', { class: 'diff' }, r.diff || '（変更なし）')] : null;
  return h('div', {}, failed, outcome, report, builds, diff);
}

function buildView(b) {
  const r = b.result;
  const passed = r ? r.passed : b.status === 'SUCCEEDED';
  return h('div', { class: 'card' },
    h('p', { class: 'q' }, h('span', { class: passed ? 'ok' : 'ng' }, passed ? '合格' : '不合格'), `  ${PURPOSE_LABEL[b.purpose] ?? b.purpose}  `, mono(b.buildId), `  ${time(b.at)}`),
    r?.command ? field('コマンド', mono(r.command)) : null,
    r?.steps ? r.steps.map((s) => field(`${s.exitCode === 0 ? '✔' : '✘'} ${s.name}`, h('pre', {}, s.tail || '（出力なし）'))) : null,
    r?.runningVersion ? field('動いているバージョン', mono(r.runningVersion)) : null,
    r && !r.steps && r.tail ? h('pre', {}, r.tail) : null,
    r ? null : h('p', { class: 'muted' }, 'ランナーの結果はない（ビルドの元を読む前に止まったなど）'));
}

/** Markdown を、HTML を使わずに部品で描く（AI の書いた文を、画面のコードとして動かさないため）。
 *  見出し、段落、箇条書き（字下げで入れ子）、番号つきの箇条書き、引用、コードの区切り、表、太字、コード、リンクの文字を扱う。 */
function md(src) {
  const lines = String(src ?? '').replace(/\r\n/g, '\n').split('\n');
  const isItem = (x) => /^\s*([-*]|\d+\.)\s+/.test(x);
  const isRow = (x) => /^\s*\|.*\|\s*$/.test(x);
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^\s*```/.test(l)) {
      const buf = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      out.push(h('pre', {}, buf.join('\n')));
      continue;
    }
    const hm = /^(#{1,6})\s+(.*)$/.exec(l);
    if (hm) {
      out.push(h(`h${Math.min(6, hm[1].length + 2)}`, {}, mdInline(hm[2])));
      i++;
      continue;
    }
    if (isRow(l) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      const cells = (x) => x.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const head = cells(l);
      const body = [];
      i += 2;
      while (i < lines.length && isRow(lines[i])) body.push(cells(lines[i++]));
      out.push(h('table', { class: 'md' }, h('thead', {}, h('tr', {}, head.map((c) => h('th', {}, mdInline(c))))), h('tbody', {}, body.map((r) => h('tr', {}, r.map((c) => h('td', {}, mdInline(c))))))));
      continue;
    }
    if (isItem(l)) {
      const [node, next] = mdList(lines, i);
      out.push(node);
      i = next;
      continue;
    }
    if (/^>\s?/.test(l)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      out.push(h('blockquote', {}, md(buf.join('\n'))));
      continue;
    }
    if (!l.trim()) {
      i++;
      continue;
    }
    const buf = [lines[i++]];
    while (i < lines.length && lines[i].trim() && !isItem(lines[i]) && !/^(#{1,6}\s|\s*```|>)/.test(lines[i]) && !isRow(lines[i])) buf.push(lines[i++]);
    out.push(h('p', {}, mdInline(buf.join(' '))));
  }
  return h('div', { class: 'md' }, out);
}

function mdList(lines, start) {
  const indent = (x) => /^\s*/.exec(x)[0].length;
  const base = indent(lines[start]);
  const ordered = /^\s*\d+\./.test(lines[start]);
  const items = [];
  let i = start;
  while (i < lines.length) {
    const l = lines[i];
    const m = /^\s*([-*]|\d+\.)\s+(.*)$/.exec(l);
    if (!l.trim()) {
      if (i + 1 < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i + 1]) && indent(lines[i + 1]) >= base) { i++; continue; }
      break;
    }
    const ind = indent(l);
    if (m && ind === base) { items.push({ text: m[2], kids: [] }); i++; continue; }
    if (m && ind > base && items.length) { const [node, next] = mdList(lines, i); items.at(-1).kids.push(node); i = next; continue; }
    if (!m && ind > base && items.length) { items.at(-1).text += ` ${l.trim()}`; i++; continue; }
    break;
  }
  return [h(ordered ? 'ol' : 'ul', {}, items.map((it) => h('li', {}, mdInline(it.text), it.kids))), i];
}

/** 行の中: `コード`、**太字**、[文字](URL)。リンクは押せる形にせず、文字と、title に URL を出す。 */
function mdInline(s) {
  const parts = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0;
  let m;
  while ((m = re.exec(s))) {
    if (m.index > last) parts.push(s.slice(last, m.index));
    const t = m[0];
    if (t.startsWith('`')) parts.push(h('code', {}, t.slice(1, -1)));
    else if (t.startsWith('**')) parts.push(h('strong', {}, mdInline(t.slice(2, -2))));
    else {
      const lm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(t);
      parts.push(h('span', { class: 'mdlink', title: lm[2] }, lm[1]));
    }
    last = re.lastIndex;
  }
  if (last < s.length) parts.push(s.slice(last));
  return parts;
}

function mergeDoc(t) {
  const c = t.content;
  return h('div', {},
    t.type === 'merge' ? field('系列と入れるコミット', h('pre', {}, Object.entries(c.heads).map(([s, sha]) => `${s}  ${sha}`).join('\n'))) : field('リリースするコミット', h('span', { class: 'mono' }, c.commit)),
    t.type === 'merge' ? field('main の先頭', h('span', { class: 'mono' }, c.base)) : field('マージチケット', c.mergeId),
    (c.items ?? []).map((i) => field(`系列 ${i.series}`, h('pre', {}, i.works.map((w) => `${w.id} ${w.title}（${w.changeIds.join('、')}）`).join('\n')))),
    t.type === 'release' ? field('失敗時に戻せる', c.reversible === 'yes' ? 'はい' : c.reversible === 'no' ? 'いいえ' : h('span', { class: 'wait' }, '未回答')) : null);
}

function diffDoc(t) {
  if (!S.diff || S.diff.ticketId !== t.id) {
    return h('button', { type: 'button', onclick: () => act(async () => { S.diff = await api('GET', `/tickets/${t.id}/diff`); }) }, '差分を読む（GitHub の公開の API）');
  }
  return h('div', {}, S.diff.diffs.map((d) => h('div', {},
    h('h3', {}, `${d.label ?? ''} ${short(d.base, 10)}…${short(d.head, 10)}${d.truncated ? '（長いので切った）' : ''}`),
    (d.files ?? []).map((f) => h('div', {}, h('p', { class: 'mono' }, `${f.status} ${f.filename} +${f.additions} -${f.deletions}`), h('pre', { class: 'diff' }, f.patch ?? ''))))));
}

function recordDoc(t) {
  const { signatures, builds, calls, jobs = [] } = S.detail;
  const extra = ['approvalId', 'bundle', 'result', 'adoption', 'merge', 'release'].filter((k) => t[k] !== undefined);
  return h('div', {},
    h('h3', {}, '署名'),
    signatures.length ? h('ol', {}, signatures.map((s) => h('li', { class: 'seal' }, `${SIGN_DONE[s.kind] ?? s.kind}  ${s.signer}  ${time(s.at)}  対象 ${short(s.target ?? s.contentHash, 16)}`))) : h('p', { class: 'muted' }, 'まだない'),
    jobs.length ? [h('h3', {}, 'AI の仕事'), h('ul', {}, jobs.map((j) => h('li', { class: j.status === 'failed' ? 'ng' : '' }, `${j.id}  ${j.status}  依頼 ${j.requester}  ${time(j.at)}${j.error ? `  ${j.error}` : ''}${j.note ? `  ${j.note}` : ''}`)))] : null,
    extra.length ? [h('h3', {}, '流れの記録'), h('pre', {}, JSON.stringify(Object.fromEntries(extra.map((k) => [k, t[k]])), null, 2))] : null,
    h('h3', {}, 'ビルド'),
    builds.length ? h('ul', {}, builds.map((b) => h('li', {}, `${b.purpose}  ${b.status}  ${b.buildId}  ${time(b.at)}`))) : h('p', { class: 'muted' }, 'まだない'),
    h('h3', {}, 'MCP サーバーが受けた呼び出し'),
    calls.length ? h('ul', {}, calls.map((c) => h('li', { class: c.ok ? '' : 'ng' }, `${time(c.at)}  ${c.tool}  ${c.ok ? '受けた' : `拒んだ: ${c.reason}`}  sub ${short(c.sub, 40)}  act ${short(c.act, 40)}  scope ${c.scope ?? ''}`))) : h('p', { class: 'muted' }, 'まだない'));
}

// 承認の前に読む文書（R-47）。エージェントの指示は画面と一緒に置いたもの、CLAUDE.md は出発のコミットのもの
async function openRead(t, which) {
  const r = (S.read[t.id] ??= {});
  if (which === 'agent' && r.agent === undefined) {
    const [text, manifest] = await Promise.all([
      fetch('agent/work.md', { cache: 'no-store' }).then((x) => (x.ok ? x.text() : Promise.reject(new Error(`エージェントの指示を読めない（${x.status}）`)))),
      fetch('agent/manifest.json', { cache: 'no-store' }).then((x) => (x.ok ? x.json() : {})),
    ]);
    r.agent = { text, manifest };
  }
  if (which === 'claude' && r.claude === undefined) {
    const x = await fetch(`${RAW_BASE}/${cfg.repo}/${t.content.startCommit}/CLAUDE.md`);
    if (!x.ok && x.status !== 404) throw new Error(`CLAUDE.md を読めない（${x.status}）`);
    r.claude = x.ok ? await x.text() : '（出発のコミットに CLAUDE.md はない）';
  }
  S.docTab = which;
  render();
}

function readDoc(t, which) {
  const r = S.read[t.id] ?? {};
  if (which === 'agent') {
    if (!r.agent) return h('button', { type: 'button', onclick: () => act(() => openRead(t, 'agent')) }, 'エージェントの指示を開く');
    const m = r.agent.manifest ?? {};
    return h('div', {},
      field('モデル', m.model ?? ''), field('ツール', (m.tools ?? []).join('、')), field('スキル', m.skills ?? ''),
      h('h3', {}, '指示（app/agent/instructions/work.md）'), h('pre', { class: 'doctext' }, r.agent.text));
  }
  if (!r.claude) return h('button', { type: 'button', onclick: () => act(() => openRead(t, 'claude')) }, '出発のコミットの CLAUDE.md を開く');
  return h('div', {}, h('p', { class: 'muted mono' }, `${cfg.repo} @ ${t.content.startCommit}`), h('pre', { class: 'doctext' }, r.claude));
}

/** 左の操作の欄。 */
function opsView(t) {
  const parts = [];
  if (t.type === 'work') parts.push(jobView(t), checksView(t));
  if (t.type === 'work' && t.state === 'submitted' && has('approver')) parts.push(readBeforeApprove(t));
  if (t.type === 'release') parts.push(reversibleView(t));
  parts.push(signView(t), releaseForm(t));
  // チケットのチャット（下書き、計画、尋ねる）。マージとリリースのチャットは段階 5
  if (t.type === 'change' || t.type === 'work') {
    const mine = t.createdBy === S.me.user && has('developer');
    const scene = t.type === 'change' && mine && (t.state === 'draft' || t.state === 'open') ? '下書きを詰める'
      : t.type === 'work' && mine && t.state === 'draft' ? '計画を詰める' : '尋ねる（AI は書き換えない）';
    parts.push(h('h3', {}, `チャット: ${scene}`), chatView(`ticket:${t.id}`, S.detail.chat ?? [], {
      placeholder: scene === '下書きを詰める' ? '直したいところを書く。例: 「受け入れの目安に、境目の値を足して」' : scene === '計画を詰める' ? '計画について尋ねるか、直したいところを書く' : 'このチケットについて尋ねる',
    }));
  }
  return parts;
}

function jobView(t) {
  const jobs = S.detail.jobs ?? [];
  const last = jobs.at(-1);
  if (t.content.plan || !last) return null;
  const retry = last.status === 'failed' && t.createdBy === S.me.user && t.state === 'draft'
    ? h('button', { type: 'button', onclick: () => act(() => api('POST', `/tickets/${t.id}/planjob`), '計画の下書きを頼み直した') }, '計画の下書きを頼み直す') : null;
  return h('div', { class: `box ${last.status === 'failed' ? 'ngbox' : 'aibox'}` },
    h('p', {}, last.status === 'failed' ? `計画の下書きの仕事が失敗した: ${last.error ?? ''}` : `AI が計画を下書きしている（${last.status === 'running' ? '動いている' : '積んだ'}）。できたら自動で出る`),
    retry);
}

/** 計画の確かめ（R-18）。上から順に 1 問ずつ答える。 */
function checksView(t) {
  const checks = t.content.checks ?? [];
  if (!t.content.plan || !checks.length) return null;
  const mine = t.createdBy === S.me.user && t.state === 'draft';
  const next = checks.findIndex((c) => !c.answer);
  return h('div', { class: 'box' },
    h('h3', {}, `計画の確かめ（${checks.length - unanswered(t)} / ${checks.length}）`),
    checks.map((c, i) => h('div', { class: `card${c.answer ? ' answered' : ''}` },
      h('p', { class: 'q' }, `${PLAN_LABEL[c.section]}: ${c.question}`),
      c.options.map((o, oi) => h('div', { class: `opt${o.recommended ? ' rec' : ''}${c.answer?.option === oi ? ' chosen' : ''}` },
        c.answer || !mine || i !== next ? h('span', { class: 'label' }, c.answer?.option === oi ? '✔ ' : '', o.label)
          : h('button', { type: 'button', onclick: () => act(() => api('POST', `/tickets/${t.id}/checks`, { index: i, option: oi }), `${PLAN_LABEL[c.section]}を確かめた`) }, o.label),
        o.recommended ? h('span', { class: 'rec-mark' }, '推奨') : null,
        h('span', { class: 'reason muted' }, o.reason))))));
}

function readBeforeApprove(t) {
  const r = S.read[t.id] ?? {};
  return h('div', { class: 'box' },
    h('h3', {}, '承認の前に読む（R-47）'),
    h('p', { class: 'muted' }, '作業の AI に渡るのは、エージェントの指示と、出発のコミットの CLAUDE.md だけである。'),
    h('button', { type: 'button', id: 'read-agent', onclick: () => act(() => openRead(t, 'agent')) }, `${r.agent ? '✔ ' : ''}エージェントの指示を開く`),
    h('button', { type: 'button', id: 'read-claude', onclick: () => act(() => openRead(t, 'claude')) }, `${r.claude ? '✔ ' : ''}出発のコミットの CLAUDE.md を開く`));
}

/** 「失敗時に戻せる」（R-39）。人が「はい」か「いいえ」で答え、答えが提出の署名の対象に入る。AI の案は段階 5。 */
function reversibleView(t) {
  if (t.state !== 'draft' || t.createdBy !== S.me.user) return null;
  const pick = (v) => act(() => api('PUT', `/tickets/${t.id}`, { reversible: v }), `「失敗時に戻せる」に「${v === 'yes' ? 'はい' : 'いいえ'}」と答えた`);
  return h('div', { class: 'box' },
    h('h3', {}, '失敗時に戻せるか（R-39）'),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: t.content.reversible === 'yes' ? 'primary' : '', onclick: () => pick('yes') }, 'はい'),
      h('button', { type: 'button', class: t.content.reversible === 'no' ? 'primary' : '', onclick: () => pick('no') }, 'いいえ')));
}

function signView(t) {
  const { kind, blocked } = signKindOf(t);
  if (!kind) return null;
  const label = t.type === 'change' && t.filed ? '起票し直す' : SIGN_LABEL[kind];
  const s = S.signing?.ticketId === t.id && S.signing.kind === kind ? S.signing : null;
  if (!s) {
    return h('div', { class: 'box seal' },
      blocked ? h('p', { class: 'wait' }, `まだ${label.replace('する', 'できない')}: ${blocked}`) : null,
      h('button', { type: 'button', class: 'seal', id: `prepare-${kind}`, disabled: !!blocked, onclick: () => act(() => prepareSign(t, kind)) }, `${label}（署名の準備）`));
  }
  const all = () => s.items.every((i) => s.answers[i] === 'yes');
  const btn = h('button', { type: 'button', class: 'seal', id: `sign-${kind}`, disabled: !all(), onclick: () => act(sign, `${t.id} に${SIGN_DONE[kind]}の署名をした`) }, `passkey で${label}`);
  return h('div', { class: 'box seal' },
    h('h3', {}, `${label}前に確かめる`),
    s.items.map((item) => h('label', { class: 'check' },
      h('input', { type: 'checkbox', checked: s.answers[item] === 'yes', onchange: (e) => { if (e.target.checked) s.answers[item] = 'yes'; else delete s.answers[item]; btn.disabled = !all(); } }), item)),
    h('p', { class: 'muted' }, 'すべてに「はい」を付けると、passkey で署名できる。答えは署名の対象に入る。'),
    btn);
}

function releaseForm(t) {
  if (t.type === 'merge' && t.state === 'done' && has('librarian', 'developer') && !S.tickets.some((x) => x.type === 'release' && x.content.mergeId === t.id && x.state !== 'failed')) {
    return h('div', { class: 'box' }, h('button', { type: 'button', id: 'draft-release', onclick: () => act(() => api('POST', '/tickets', { type: 'release', mergeId: t.id }), 'リリースチケットを下書きした') }, 'このマージのリリースチケットを下書きする'));
  }
  return null;
}

// --- 全体の会話と、まとめ ---
function conversationView() {
  const chat = h('section', { class: 'panel' },
    h('h2', {}, '会話'),
    h('p', { class: 'muted' }, 'AI は、あなたの代理のトークンで動く。変えたいことを話すと、AI が変更チケットの下書きを作る。起票は、下書きを詰めて、あなたが passkey で署名する。'),
    chatView('conv', S.conv.messages, { placeholder: '変えたいことを書く。例: 「貸し出しの日数の上限を 14 日に延ばしたい」' }));
  return h('div', { class: 'cols' }, chat, summaryView());
}

const SECS = [['purpose', 'この会話の目的'], ['open', '未決と次にすること'], ['decided', '決まったこと'], ['facts', '分かったこと'], ['qa', '質問と答え']];
const MODEL_SECS = ['purpose', 'facts', 'qa'];

/** 会話のまとめ（判断 24）。各行から根拠の発言へ移れる（R-8）。モデルが書いた行は「違う」にできる（R-11）。 */
function summaryView() {
  const c = S.conv.summary;
  const jump = (seq) => document.getElementById(`m-conv-${seq}`)?.scrollIntoView({ block: 'center' });
  const post = (path, body) => act(async () => { S.conv.summary = (await api('POST', `/conversation/${path}`, body)).summary; });
  return h('aside', { class: 'panel summary' },
    h('h2', {}, '会話のまとめ'),
    !c ? h('p', { class: 'muted' }, 'まだない')
      : SECS.map(([k, title]) => h('div', { class: 'sec', 'data-sec': k },
        h('h3', {}, title),
        c.sec[k].length ? h('ul', {}, c.sec[k].map((r) => h('li', {},
          h('span', {}, r.topic && !r.packed ? `${r.topic}: ` : r.topic ? `${r.topic}: ` : '', r.text),
          ' ', r.src.slice(-3).map((n) => h('a', { href: `#m-conv-${n}`, class: 'src', onclick: (e) => { e.preventDefault(); jump(n); } }, `#${n}`)),
          MODEL_SECS.includes(k) && !r.packed ? h('button', { type: 'button', class: 'mini', title: 'この行は違う', onclick: () => post('wrong', { sec: k, key: r.key }) }, '違う') : null,
          r.key.startsWith('recheck:') && !r.fold ? h('button', { type: 'button', class: 'mini', onclick: () => post('dismiss', { key: r.key }) }, '外す') : null)))
          : h('p', { class: 'muted' }, 'なし'))),
    c?.updatedAt ? h('p', { class: 'muted' }, `更新 ${time(c.updatedAt)}（#${c.lastSeq} まで）`) : null);
}

// --- 束ねる（判断 26。案の採用、一覧で選ぶ。会話のカードは会話のタブ） ---
function bundlesView() {
  const open = S.tickets.filter((t) => t.type === 'change' && t.status?.state === 'open');
  // 選んだものは S に置き、自動の取り直しで描き直しても保つ。起票の取り消しなどで一覧から消えたものは外す
  const picked = S.pick.ids;
  for (const id of [...picked]) if (!open.some((t) => t.id === id)) picked.delete(id);
  const title = h('input', { type: 'text', placeholder: '作業チケットの題名（空なら変更チケットの題名から作る）', 'data-keep': 'bundle-title', oninput: (e) => { S.pick.title = e.target.value; } });
  title.value = S.pick.title;
  const pickForm = h('form', { class: 'box', onsubmit: (e) => { e.preventDefault(); act(async () => { await api('POST', '/work', { changeIds: [...picked], title: title.value || undefined }); S.pick = { ids: new Set(), title: '' }; }, '作業チケットを作った。計画は AI の仕事が下書きする'); } },
    h('h3', {}, '一覧で選んで束ねる'),
    open.length ? open.map((t) => h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-change': t.id, checked: picked.has(t.id), onchange: (e) => (e.target.checked ? picked.add(t.id) : picked.delete(t.id)) }), `${t.id} ${t.title}`))
      : h('p', { class: 'muted' }, '起票した未着手の変更チケットはない'),
    title,
    h('button', { type: 'submit', class: 'primary', disabled: !open.length }, '作業チケットを作る'));
  const jobs = S.bundles.jobs ?? [];
  const running = jobs.some((j) => j.status === 'requested' || j.status === 'running');
  const active = S.bundles.bundles.filter((b) => b.status === 'active');
  const others = S.bundles.bundles.filter((b) => b.status !== 'active').slice(0, 10);
  const proposals = h('section', { class: 'panel' },
    h('h2', {}, '束ね方の案'),
    h('p', { class: 'muted' }, 'AI の仕事が、起票した未着手の変更チケットから案を出す（5 つまで）。案は、作業チケットができると取り下げになる。'),
    h('button', { type: 'button', id: 'request-bundles', disabled: running, onclick: () => act(() => api('POST', '/bundles/request'), '束ね方の案を頼んだ。案ができたら自動で出る') }, running ? '案を作っている' : '案を頼む'),
    jobs.length ? h('p', { class: 'muted' }, `最後の仕事: ${jobs.at(-1).status}${jobs.at(-1).note ? `（${jobs.at(-1).note}）` : ''}${jobs.at(-1).error ? `（${jobs.at(-1).error}）` : ''}  ${time(jobs.at(-1).at)}`) : null,
    active.length ? active.map((b) => h('div', { class: 'card', 'data-bundle': b.id },
      h('p', { class: 'q' }, `${b.id}  ${b.viewpoint}`),
      field('変更チケット', h('span', { class: 'mono' }, b.changeIds.join('、'))), field('ほかの案との違い', b.difference), field('理由', b.reason),
      b.replaces ? field('直した案', b.replaces) : null,
      h('button', { type: 'button', class: 'primary', onclick: () => act(() => api('POST', `/bundles/${b.id}/adopt`, {}), `${b.id} を採用して作業チケットを作った`) }, 'この案で作業チケットを作る')))
      : h('p', { class: 'muted' }, '出ている案はない'),
    others.length ? [h('h3', {}, '前の案'), h('ul', {}, others.map((b) => h('li', { class: 'muted' }, `${b.id}  ${b.status === 'adopted' ? `採用（${b.adoptedAs}）` : `取り下げ: ${b.withdrawnReason ?? ''}`}  ${b.changeIds.join('、')}`)))] : null);
  return h('div', { class: 'cols' }, h('section', { class: 'panel' }, h('h2', {}, '作業チケットに束ねる'), pickForm), proposals);
}

function passkeysView() {
  return h('section', { class: 'panel' },
    h('h2', {}, 'passkey'),
    h('p', { class: 'muted' }, 'ログインと、起票、提出、承認、採用の署名に使う。この画面のアプリが公開鍵を持ち、ログインと署名を確かめる。'),
    h('p', { class: 'muted' }, 'passkey は 1 人 1 つ。端末をなくしたときや、端末の passkey を消したときは、管理者にリセットを頼み、登録し直す。'),
    h('ul', {}, S.me.passkeys.map((p) => h('li', { class: 'mono' }, `${short(p.credentialId, 20)}  ${time(p.createdAt)}`))));
}

// --- 始める ---
$('logout').addEventListener('click', logout);
for (const b of document.querySelectorAll('#tabs button')) {
  b.addEventListener('click', () => {
    if (S.tab === 'conversation' && b.dataset.tab !== 'conversation') summarizeOnClose();
    S.tab = b.dataset.tab;
    notice('');
    render();
  });
}
addEventListener('pagehide', summarizeOnClose);
// 試験の道具（tests/e2e が状態を読む）。画面の動きには使わない
window.__gekko = { S };

const params = new URLSearchParams(location.search);
try {
  if (params.has('error')) {
    history.replaceState(null, '', '/');
    throw new Error(`ログインに失敗した: ${params.get('error_description') ?? params.get('error')}`);
  }
  if (params.has('code')) await finishLogin(params);
  if (session()?.exp > Date.now()) await refresh();
  else if (sessionStorage.getItem('gekko.enrolled')) {
    sessionStorage.removeItem('gekko.enrolled');
    showLogin('passkey を登録した。次からは「passkey でログイン」で入る。');
    notice('passkey を登録した。passkey でログインする', 'ok');
  } else showLogin();
} catch (e) {
  showLogin(e.message);
}
