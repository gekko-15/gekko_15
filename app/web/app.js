// gekko の最小の画面（段階 4b-6）。ビルドせず、ブラウザーがそのまま読む。
// ログインは 2 通り。passkey は、署名と同じ passkey で、Cognito のカスタムの認証を画面から呼ぶ（passkey のクライアント。
// InitiateAuth と RespondToAuthChallenge）。パスワードは、Cognito の管理されたログイン（登録のクライアント。認可コードと PKCE）。
// パスワードで入ったトークンは、初めの passkey の登録にしか使えない（R-94）。画面も登録の区画だけを出し、登録が済んだら
// ログアウトして、passkey でログインし直してもらう。トークンは sessionStorage に置き、タブを閉じれば消える。
// AI が書いた文（会話の返事、作業の報告、差分）を出すので、HTML として解釈させない。要素はすべて textContent で作る。
// 進みは、画面が取りに行く（設計書 2 節）。開いたとき、操作の後、「最新にする」を押したとき。

const cfg = await (await fetch('config.json', { cache: 'no-store' })).json();
const REDIRECT = `${location.origin}/`;
const KEY = 'gekko.session';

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
  for (const c of children.flat()) if (c !== undefined && c !== null && c !== false) el.append(c instanceof Node ? c : String(c));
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
  sessionStorage.removeItem(KEY);
  location.assign(`${cfg.loginDomain}/logout?${new URLSearchParams({ client_id: cfg.clientId, logout_uri: REDIRECT })}`);
}

// --- API ---
async function api(method, path, body) {
  const s = session();
  if (!s || s.exp < Date.now()) {
    sessionStorage.removeItem(KEY);
    showLogin('ログインの期限が切れた。もう一度ログインする');
    throw new Error('ログインの期限が切れた');
  }
  const r = await fetch(`${cfg.apiUrl}/api${path}`, {
    method, headers: { authorization: `Bearer ${s.access}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error ? `${data.error}${data.reason ? `（${data.step ?? ''} ${data.reason}）` : ''}` : `${method} ${path} が ${r.status}`);
  return data;
}

// --- 状態 ---
const S = { tab: 'tickets', me: null, tickets: [], detail: null, result: null, messages: [], fetchedAt: null, signing: null };
const has = (...roles) => roles.some((g) => S.me?.groups.includes(g));

async function refresh() {
  try {
    const me = await api('GET', '/me');
    if (!me.viaPasskey) {
      S.me = me;
      return showEnroll();
    }
    const [list, conv] = await Promise.all([api('GET', '/tickets'), api('GET', '/conversation')]);
    S.me = me;
    S.tickets = list.tickets;
    S.messages = conv.messages;
    // 取り直しても、同じチケットの署名の準備（チェックリストの答え）は保つ。状態が変われば、署名の欄が出し分ける
    const keep = S.signing;
    if (S.detail) await loadDetail(S.detail.ticket.id, false);
    if (keep && keep.ticketId === S.detail?.ticket.id) S.signing = keep;
    S.fetchedAt = new Date().toISOString();
    notice('');
  } catch (e) {
    notice(e.message);
  }
  render();
}

async function loadDetail(id, draw = true) {
  S.detail = await api('GET', `/tickets/${id}`);
  S.result = S.detail.ticket.type === 'work' && S.detail.ticket.result ? await api('GET', `/tickets/${id}/result`) : null;
  S.signing = null;
  if (draw) render();
}

// 操作の後は、返事を出し、今の状態を取り直す
async function act(fn, done) {
  try {
    await fn();
    if (done) notice(done, 'ok');
    await refresh();
    if (done) notice(done, 'ok');
  } catch (e) {
    notice(e.message);
    render();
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
const SIGN_LABEL = { submit: '提出する', approve: '承認する', adopt: '採用する' };
const SIGN_ROLES = { 'work:submit': ['developer'], 'work:approve': ['approver'], 'work:adopt': ['developer'], 'merge:submit': ['librarian', 'developer'], 'merge:approve': ['approver'], 'release:submit': ['librarian', 'developer'], 'release:approve': ['approver'] };
function signKindOf(t) {
  if (t.type === 'change') return null;
  const kind = t.state === 'draft' ? 'submit' : t.state === 'submitted' ? 'approve' : t.state === 'review' && t.type === 'work' ? 'adopt' : null;
  return kind && has(...SIGN_ROLES[`${t.type}:${kind}`]) ? kind : null;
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
}

// --- 描画 ---
function showLogin(msg) {
  S.me = null;
  $('tabs').hidden = $('refresh').hidden = $('logout').hidden = true;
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
      name, h('button', { type: 'submit', class: 'seal' }, 'passkey でログイン')),
    h('p', { class: 'muted' }, '初めて使うときは、管理者から受け取ったパスワードでログインし、passkey を登録する。'),
    h('button', { type: 'button', onclick: async () => { try { await passwordLogin(name.value); } catch (err) { notice(err.message); } } }, 'パスワードでログイン')));
}

// パスワードで入ったとき: passkey の登録だけを出す。登録が済んだら、ログアウトして passkey でログインし直してもらう
function showEnroll() {
  $('tabs').hidden = $('refresh').hidden = true;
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
      h('p', { class: 'muted' }, 'passkey は、ログインと、提出、承認、採用の署名に使う。登録すると、パスワードではログインできなくなる。端末をなくしたときは、管理者に passkey を失効させてもらい、登録し直す。'),
      h('button', { type: 'button', class: 'seal', onclick: enroll }, 'passkey を登録する')));
}

function render() {
  if (!S.me || !S.me.viaPasskey) return;
  $('tabs').hidden = $('refresh').hidden = $('logout').hidden = false;
  $('who').textContent = `${S.me.user}（${S.me.groups.join('、') || '役なし'}）`;
  $('fetched').textContent = S.fetchedAt ? `取得 ${time(S.fetchedAt)}` : '';
  for (const b of document.querySelectorAll('#tabs button')) b.classList.toggle('on', b.dataset.tab === S.tab);
  const view = { tickets: ticketsView, conversation: conversationView, passkeys: passkeysView }[S.tab]();
  $('main').replaceChildren(view);
}

const STATE_LABEL = { open: '未着手', draft: '下書き', submitted: '承認待ち', approved: '動いている', review: 'レビュー待ち', adopting: '採用中', adopted: '採用済み', done: '終わった', failed: '失敗した' };
const TYPE_LABEL = { change: '変更', work: '作業', merge: 'マージ', release: 'リリース' };

function ticketsView() {
  const rows = S.tickets.map((t) => h('tr', { class: S.detail?.ticket.id === t.id ? 'sel' : '', onclick: () => act(() => loadDetail(t.id)) },
    h('td', { class: 'mono' }, t.id), h('td', {}, TYPE_LABEL[t.type] ?? t.type),
    h('td', {}, h('span', { class: `state s-${t.state}` }, STATE_LABEL[t.state] ?? t.state)), h('td', {}, t.title)));
  const list = h('section', { class: 'panel' },
    h('h2', {}, 'チケット'),
    rows.length ? h('table', { class: 'list' }, h('thead', {}, h('tr', {}, h('th', {}, 'ID'), h('th', {}, '種類'), h('th', {}, '状態'), h('th', {}, '題名'))), h('tbody', {}, rows))
      : h('p', { class: 'muted' }, 'チケットはまだない。変更チケットは「会話」で AI に頼んで起票する。'),
    mergeForm());
  return h('div', { class: 'cols' }, list, S.detail ? detailView() : h('section', { class: 'panel muted' }, 'チケットを選ぶと、中身と署名が出る。'));
}

function mergeForm() {
  if (!has('librarian', 'developer')) return null;
  const series = [...new Set(S.tickets.filter((t) => t.type === 'work' && t.state === 'adopted').map((t) => t.content.series))];
  if (!series.length) return null;
  const picked = new Set();
  return h('form', { class: 'box', onsubmit: (e) => { e.preventDefault(); act(() => api('POST', '/tickets', { type: 'merge', series: [...picked] }), 'マージチケットを下書きした'); } },
    h('h3', {}, 'マージチケットを下書きする'),
    series.map((s) => h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: (e) => (e.target.checked ? picked.add(s) : picked.delete(s)) }), s)),
    h('button', { type: 'submit' }, '下書きする'));
}

function field(label, value) {
  return h('div', { class: 'field' }, h('div', { class: 'k' }, label), h('div', { class: 'v' }, value ?? ''));
}

const PLAN_FIELDS = [['goal', '目的'], ['scope', '範囲'], ['done', '終わりの条件'], ['tests', 'テスト'], ['rollback', '戻し方']];

function contentView(t) {
  const c = t.content;
  if (t.type === 'change') return [field('題名', c.title), field('要求', h('pre', {}, c.request))];
  if (t.type === 'work') {
    return [field('変更チケット', c.changeId), field('系列', c.series), field('出発のコミット', h('span', { class: 'mono' }, c.startCommit)),
      ...PLAN_FIELDS.map(([k, l]) => field(l, h('pre', {}, c.plan[k]))),
      field('打ち切り', `ターン ${c.plan.limits.maxTurns} 回、期限 ${c.plan.limits.deadlineMinutes} 分`)];
  }
  if (t.type === 'merge') return [field('系列と入れるコミット', h('pre', {}, Object.entries(c.heads).map(([s, sha]) => `${s}  ${sha}`).join('\n'))), field('main の先頭', h('span', { class: 'mono' }, c.base))];
  return [field('リリースするコミット', h('span', { class: 'mono' }, c.commit)), field('マージチケット', c.mergeId)];
}

function detailView() {
  const { ticket: t, signatures, builds, calls } = S.detail;
  const extra = ['approvalId', 'bundle', 'result', 'adoption', 'merge', 'release'].filter((k) => t[k] !== undefined);
  return h('section', { class: 'panel' },
    h('h2', {}, `${t.id} ${t.title}`),
    h('p', {}, h('span', { class: `state s-${t.state}` }, STATE_LABEL[t.state] ?? t.state), ` ${TYPE_LABEL[t.type]}チケット。作った人 ${t.createdBy}${t.createdVia ? `（代理: ${short(t.createdVia, 60)}）` : ''}、${time(t.createdAt)}`),
    contentView(t),
    extra.length ? field('流れの記録', h('pre', {}, JSON.stringify(Object.fromEntries(extra.map((k) => [k, t[k]])), null, 2))) : null,
    S.result ? [h('h3', { class: 'ai' }, '作業の報告（AI が書いた）'), h('pre', { class: 'ai' }, S.result.report), h('h3', {}, `差分（sha256 ${short(S.result.diffSha256, 16)}）`), h('pre', { class: 'diff' }, S.result.diff || '（変更なし）')] : null,
    signView(t),
    draftForms(t),
    h('h3', {}, '署名'),
    signatures.length ? h('ol', {}, signatures.map((s) => h('li', { class: 'seal' }, `${SIGN_LABEL[s.kind]?.replace('する', '') ?? s.kind}  ${s.signer}  ${time(s.at)}  対象 ${short(s.target, 16)}`))) : h('p', { class: 'muted' }, 'まだない'),
    h('h3', {}, 'ビルド'),
    builds.length ? h('ul', {}, builds.map((b) => h('li', {}, JSON.stringify(b)))) : h('p', { class: 'muted' }, 'まだない'),
    h('h3', {}, 'MCP サーバーが受けた呼び出し'),
    calls.length ? h('ul', {}, calls.map((c) => h('li', { class: c.ok ? '' : 'ng' }, `${time(c.at)}  ${c.tool}  ${c.ok ? '受けた' : `拒んだ: ${c.reason}`}  sub ${c.sub ?? ''}  act ${short(c.act, 60)}${c.dryRun ? '  （空の書き込み）' : ''}`))) : h('p', { class: 'muted' }, 'まだない'));
}

function signView(t) {
  const kind = signKindOf(t);
  if (!kind) return null;
  const s = S.signing?.ticketId === t.id && S.signing.kind === kind ? S.signing : null;
  if (!s) return h('div', { class: 'box seal' }, h('button', { type: 'button', class: 'seal', onclick: () => act(() => prepareSign(t, kind)) }, `${SIGN_LABEL[kind]}（署名の準備）`));
  const all = () => s.items.every((i) => s.answers[i] === 'yes');
  const btn = h('button', { type: 'button', class: 'seal', disabled: !all(), onclick: () => act(sign, `${t.id} に${SIGN_LABEL[kind].replace('する', '')}の署名をした`) }, `passkey で${SIGN_LABEL[kind]}`);
  return h('div', { class: 'box seal' },
    h('h3', {}, `${SIGN_LABEL[kind]}前に確かめる`),
    s.items.map((item) => h('label', { class: 'check' },
      h('input', { type: 'checkbox', checked: s.answers[item] === 'yes', onchange: (e) => { if (e.target.checked) s.answers[item] = 'yes'; else delete s.answers[item]; btn.disabled = !all(); } }), item)),
    h('p', { class: 'muted' }, 'すべてに「はい」を付けると、passkey で署名できる。答えは署名の対象に入る。'),
    btn);
}

function planInputs(plan = {}) {
  const inputs = Object.fromEntries(PLAN_FIELDS.map(([k]) => [k, h('textarea', { rows: 3 })]));
  for (const [k] of PLAN_FIELDS) inputs[k].value = plan[k] ?? '';
  inputs.maxTurns = h('input', { type: 'number', min: 1, max: 200, value: plan.limits?.maxTurns ?? 30 });
  inputs.deadlineMinutes = h('input', { type: 'number', min: 1, max: 120, value: plan.limits?.deadlineMinutes ?? 30 });
  const read = () => ({ ...Object.fromEntries(PLAN_FIELDS.map(([k]) => [k, inputs[k].value])), limits: { maxTurns: Number(inputs.maxTurns.value), deadlineMinutes: Number(inputs.deadlineMinutes.value) } });
  const nodes = [...PLAN_FIELDS.map(([k, l]) => h('label', { class: 'stack' }, l, inputs[k])),
    h('div', { class: 'row' }, h('label', {}, 'ターンの上限 ', inputs.maxTurns), h('label', {}, '期限（分） ', inputs.deadlineMinutes))];
  return { nodes, read };
}

function draftForms(t) {
  if (t.type === 'change' && has('developer')) {
    const title = h('input', { type: 'text', value: t.title });
    const p = planInputs();
    return h('form', { class: 'box', onsubmit: (e) => { e.preventDefault(); act(() => api('POST', '/tickets', { type: 'work', changeId: t.id, title: title.value, plan: p.read() }), '作業チケットを下書きした'); } },
      h('h3', {}, 'この変更の作業チケットを下書きする（計画の 6 節）'), h('label', { class: 'stack' }, '題名', title), p.nodes, h('button', { type: 'submit' }, '下書きする'));
  }
  if (t.type === 'work' && t.state === 'draft' && t.createdBy === S.me.user) {
    const title = h('input', { type: 'text', value: t.title });
    const p = planInputs(t.content.plan);
    return h('form', { class: 'box', onsubmit: (e) => { e.preventDefault(); act(() => api('PUT', `/tickets/${t.id}`, { title: title.value, plan: p.read() }), '計画を直した'); } },
      h('h3', {}, '計画を直す（提出の前だけ）'), h('label', { class: 'stack' }, '題名', title), p.nodes, h('button', { type: 'submit' }, '直す'));
  }
  if (t.type === 'merge' && t.state === 'done' && has('librarian', 'developer')) {
    return h('div', { class: 'box' }, h('button', { type: 'button', onclick: () => act(() => api('POST', '/tickets', { type: 'release', mergeId: t.id }), 'リリースチケットを下書きした') }, 'このマージのリリースチケットを下書きする'));
  }
  return null;
}

function conversationView() {
  const pending = S.messages.some((m) => m.status === 'pending');
  const input = h('textarea', { rows: 3, placeholder: '変えたいことを書く。例: 「/version の応答に起動の時刻を足したい。起票して」' });
  const items = S.messages.map((m) => h('div', { class: 'msg' },
    h('div', { class: 'human' }, h('span', { class: 'muted' }, `${m.user}  ${time(m.at)}`), h('pre', {}, m.message)),
    m.status === 'pending' ? h('div', { class: 'ai muted' }, '返事を待っている。「最新にする」で取りに行く')
      : h('div', { class: m.status === 'error' ? 'ai ng' : 'ai' },
        h('span', { class: 'muted' }, `AI  ${time(m.repliedAt)}${m.turns ? `  ${m.turns} ターン` : ''}${m.token?.act ? `  代理: sub ${m.token.sub}、act ${short(m.token.act, 60)}` : ''}`),
        h('pre', {}, m.status === 'error' ? `失敗した: ${m.error}` : m.reply))));
  return h('section', { class: 'panel' },
    h('h2', {}, '会話'),
    h('p', { class: 'muted' }, 'AI は、あなたの代理のトークンで動く。起票を頼むと、MCP サーバーの「起票する」で変更チケットを作る。1 回の発言に 1 回答える。'),
    items.length ? items : h('p', { class: 'muted' }, 'まだ発言がない'),
    has('developer') ? h('form', { class: 'box', onsubmit: (e) => { e.preventDefault(); const text = input.value; act(() => api('POST', '/conversation', { message: text }), '送った。返事は「最新にする」で取りに行く'); } },
      input, h('button', { type: 'submit', disabled: pending }, pending ? '返事を待っている' : '送る')) : h('p', { class: 'muted' }, '会話で起票できるのは開発者の役だけ'));
}

function passkeysView() {
  return h('section', { class: 'panel' },
    h('h2', {}, 'passkey'),
    h('p', { class: 'muted' }, 'ログインと、提出、承認、採用の署名に使う。この画面のアプリが公開鍵を持ち、ログインと署名を確かめる。'),
    h('p', { class: 'muted' }, 'passkey は 1 人 1 つ。端末をなくしたときや、端末の passkey を消したときは、管理者にリセットを頼み、登録し直す。'),
    h('ul', {}, S.me.passkeys.map((p) => h('li', { class: 'mono' }, `${short(p.credentialId, 20)}  ${time(p.createdAt)}`))));
}

// --- 始める ---
$('refresh').addEventListener('click', refresh);
$('logout').addEventListener('click', logout);
for (const b of document.querySelectorAll('#tabs button')) b.addEventListener('click', () => { S.tab = b.dataset.tab; notice(''); render(); });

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
