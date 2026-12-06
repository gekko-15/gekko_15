// 画面の共通の部品と、描画の振り分け。画面ごとの描画は screens/*.js が G.views に登録する。
(function (G) {
  const { esc } = G; const S = G.state;
  G.views = {}; G.acts = {};

  // ---------- 小さな部品 ----------
  const P = G.p = {};
  P.who = (u) => `<span class="who"><span class="avatar">${esc(u?.[0]?.toUpperCase() ?? '?')}</span>${esc(u)}</span>`;
  P.btn = (act, label, { arg = '', cls = '', dis = false, title = '' } = {}) => `<button class="btn ${cls}" data-act="${act}" data-arg="${esc(arg)}" ${dis ? 'disabled' : ''} title="${esc(title)}">${label}</button>`;
  P.tag = (text, cls = 'plain') => `<span class="tag ${cls}">${text}</span>`;
  P.kv = (rows) => `<dl class="kv">${rows.filter(Boolean).map(([k, v, ro]) => `<dt>${k}</dt><dd class="${ro ? 'ro' : ''}">${v}</dd>`).join('')}</dl>`;
  P.steps = (list) => `<div class="steps">${list.map(([n, st]) => `<div class="step ${st}">${{ done: '✓ ', run: '◌ ', human: '◆ ', fail: '✕ ' }[st] ?? ''}${n}</div>`).join('')}</div>`;
  P.signed = (id, label) => { const s = id && G.sig(id); if (!s) return `<span class="signed none">${label}: まだ</span>`; if (s.rejected) return `<span class="tag ng">✕ ${label}: 受け付けなかった（${esc(s.by)}）</span>`; return `<span class="signed">✓ ${label}済み（${esc(s.by)}、${esc(s.at)}）</span>`; };
  P.sys = (list) => list.map(([t, ok]) => `<div class="sys ${ok ? 'ok' : 'ng'}">${ok ? '✓' : '✕'} ${esc(t)}</div>`).join('');
  P.link = (id) => { const k = id.split('-')[0]; const r = { C: 'change', W: 'work', M: 'merge', R: 'release', E: 'external' }[k]; return `<a href="#/${r}/${id}">${id}</a>`; };
  // 選択肢、推奨、理由のカード。opts: [{label, why, rec, act, arg}]
  P.choice = (q, opts) => `<div class="choice"><div class="q">${esc(q)}</div>${opts.map((o) => `<div class="opt ${o.rec ? 'rec' : ''}"><div>${esc(o.label)}${o.rec ? '<span class="rec-mark">◆ AI の推奨</span>' : ''}</div><div class="why">${esc(o.why)}</div>${P.btn(o.act, 'これにする', { arg: o.arg, cls: o.rec ? 'ai small' : 'ghost small' })}</div>`).join('')}</div>`;
  // AI の発言の中のチケットの番号を、そのチケットへのリンクにする
  P.linkify = (t) => P.agentify(esc(t).replace(/\b([CWMRE]-\d+)\b/g, (id) => (G.find(id) ? P.link(id) : id)));
  // 会話の吹き出し。最後の発言の選択肢のカードだけを、答えられる形で出す
  // 答えを待つ選択肢のカードは、後ろに発言が足されても（よく頼むことの返事など）出したままにする
  P.msgs = (msgs, u, flash = -1) => msgs.map((m, i) => `<div class="msg ${m.me ? 'me' : 'ai'} ${i === flash ? 'flash' : ''}" data-i="${i}"><span class="avatar ${m.me ? '' : 'ai'}">${m.me ? esc(u[0].toUpperCase()) : 'AI'}</span><div><div class="body">${m.me ? esc(m.text) : P.linkify(m.text)}</div>${m.answer ? '<div class="meta">選択肢から選んだ</div>' : ''}${m.choice && !m.done ? P.choice(m.choice.q, m.choice.opts) : ''}</div></div>`).join('');
  // 畳める欄。開いた・畳んだ状態は data-key ごとに覚え、描き直しても保つ（main.js の toggle で記録する）
  P.det = (key, summary, body, open = false, cls = '') => `<details class="fold ${cls}" data-key="${esc(key)}" ${(S.opened?.[key] ?? open) ? 'open' : ''}><summary>${summary}</summary>${body}</details>`;
  P.hist = (o) => (o.hist?.length ? `<h3>記録</h3><table class="t">${o.hist.map((h) => `<tr><td class="mono">${esc(h.at)}</td><td>${esc(h.who)}</td><td class="${h.kind === 'ng' ? 'sys ng' : ''}">${esc(h.text)}</td></tr>`).join('')}</table>` : '');
  P.pipe = (o) => (o.pipe?.length ? P.steps(o.pipe.map((p) => [p.n, p.st === 'wait' ? '' : p.st])) + o.pipe.filter((p) => p.out).map((p) => `<div class="banner ng">✕ ${esc(p.n)}: ${esc(p.out)}</div>`).join('') : '');
  P.diff = (files, lines) => `<div class="diff">${files.map((f) => `<span class="ctx">--- ${esc(f)}</span><span class="add">+ （${f.includes('migrate') ? 'ALTER TABLE loans ADD COLUMN extend_count …' : '追加した行'}）</span>`).join('')}<span class="ctx">${files.length} ファイル、${lines} 行</span></div>`;
  P.cstate = (c) => { const s = G.changeState(c); return P.tag(`${s.st}${s.sub ? `: ${esc(s.sub)}` : ''}`, s.cls); };
  P.wstate = (w) => ({ draft: P.tag('◆ 計画を詰めている', 'wait'), submitted: P.tag('◆ 承認待ち', 'wait'), approved: P.tag('◌ 始まる', 'ai'), running: P.tag('◌ AI が作業中', 'ai'), review: P.tag('◆ レビュー待ち', 'wait'), adopted: P.tag('✓ 採用済み', 'ok'), discarded: P.tag('捨てた'), inherited: P.tag(`→ ${w.next} で続けた`) }[w.state]);
  P.mstate = (m) => ({ draft: P.tag('◆ 下書き', 'wait'), submitted: P.tag('◆ 承認待ち', 'wait'), running: P.tag('◌ パイプライン', 'ai'), done: P.tag('✓ 済み', 'ok'), failed: P.tag('✕ 失敗', 'ng') }[m.state]);

  // ---------- ヘッダー ----------
  // 業務の画面と、参照の画面（業務の操作がなく、読むだけ）を分けて並べる
  const NAV = [['talk', '会話'], ['tickets', 'チケット'], ['series', '作業の系列'], ['external', '外の変更'], ['audit', '監査']];
  const REF = [['config', '構成'], ['rules', '決まりの表']];
  P.refHead = (title, sub) => `<div class="head"><h1>${title}</h1>${P.tag('参照', 'ref')}<span class="small muted">${sub}</span></div>`;
  const top = () => {
    const ext = S.externals.filter((e) => e.state === 'open').length;
    const turn = G.myTurn(S.role).length;
    return `<a class="brand" href="#/home" title="ホームへ">gekko<span class="mono">mock</span></a>
      <nav class="routes">${NAV.map(([k, l]) => `<a href="#/${k}" class="${S.route === k || (k === 'tickets' && ['change', 'work', 'merge', 'release'].includes(S.route)) ? 'on' : ''}">${l}${k === 'external' && ext ? `<span class="count ${G.blocked() ? 'ng' : ''}">${ext}</span>` : ''}${k === 'tickets' && turn ? `<span class="count">${turn}</span>` : ''}</a>`).join('')}</nav>
      <nav class="routes ref" aria-label="参照（読むだけ）"><span class="reflabel">参照</span>${REF.map(([k, l]) => `<a href="#/${k}" class="${S.route === k ? 'on' : ''}">${l}</a>`).join('')}</nav>
      <div class="spacer"></div>
      <span class="small muted">${esc(G.APP.name)} ・ 動いているバージョン ${G.short(G.viewRunning().commit)}${G.viewRunning().release ? `（${G.viewRunning().release}）` : '（外）'} ・ ${G.clock()}</span>
      <span class="role">${P.who(S.role)}<span class="small muted">${G.USERS[S.role].label}</span></span>`;
  };

  // あなたの番: 人の操作を待つチケット
  // 取得の欄: 最後に取得した時刻、「最新にする」、自動の更新（人ごとの設定。動いているものがある間だけポーリングする）
  P.fetchBar = () => { const on = !!S.autoFetch?.[S.role];
    return `<div class="fetchbar small"><span class="muted">最後に取得 <span class="mono">${esc(G.fetchedAt())}</span></span>${P.btn('refresh', '最新にする', { cls: 'ghost small' })}
      <label><input type="checkbox" data-change="autoFetch" ${on ? 'checked' : ''}> 自動で更新する</label>${on ? `<span class="muted">${G.busyJobs() ? '◌ 動いている作業かパイプラインがある間、一定間隔で取りに行く' : '動いているものがないので、ポーリングを止めている'}</span>` : ''}</div>`; };
  G.acts.refresh = () => { G.fetch(); };

  // 左に操作、右に文書の領域。右はタブで文書（G.docs）と、画面が足すタブ（差分、作業のログなど）を切り替える。
  // tabs: [{ k, title, md?, html?, by?, at?, hash? }]。def: 開いたときのタブ（人が選んだタブがあれば、そちらを保つ）
  P.split = (left, o, tabs, def) => {
    const pick = S.docTab?.[o.id]; const cur = tabs.find((t) => t.k === pick) ?? tabs.find((t) => t.k === def) ?? tabs[0];
    const meta = cur && cur.md ? `<div class="docmeta small muted">${esc(cur.title)} ・ ${esc(cur.by ?? '')}${cur.at ? ` ・ ${esc(cur.at)}` : ''} ・ ハッシュ <span class="mono">${esc(cur.hash ?? G.sha(cur.md, 16))}</span></div>` : '';
    return `<div class="split"><div class="sl" data-keep="sl:${o.id}">${left}</div>
      <aside class="docpane"><div class="doctabs">${tabs.map((t) => `<a href="#" data-act="docTab" data-arg="${o.id}|${t.k}" class="${t === cur ? 'on' : ''}">${esc(t.title)}</a>`).join('')}</div>
      <div class="docbody" data-keep="doc:${o.id}:${cur?.k ?? ''}">${meta}${cur ? (cur.md ? P.md(cur.md) : cur.html) : ''}</div></aside></div>`;
  };
  G.acts.docTab = (a) => { const [id, k] = a.split('|'); (S.docTab ??= {})[id] = k; };

  G.myTurn = (u) => {
    const out = [];
    for (const w of S.works.map(G.view)) { // 取得した時点の状態で数える
      if (w.state === 'draft' && w.by === u && G.can(u, 'dev')) out.push([w.id, '計画を詰めて提出する']);
      if (w.state === 'submitted' && G.can(u, 'appr') && G.sig(w.sigs.submit)?.by !== u) out.push([w.id, '計画を承認する']);
      if (w.state === 'review' && w.by === u) out.push([w.id, '結果をレビューする']);
    }
    for (const m of S.merges.map(G.view)) { // 取得した時点の状態で数える
      if (m.state === 'draft' && m.by === u) out.push([m.id, 'マージに入れる結果を確かめて提出する']);
      if (m.state === 'submitted' && G.can(u, 'appr') && G.sig(m.sigs.submit)?.by !== u) out.push([m.id, 'マージを承認する']);
    }
    for (const r of S.releases.map(G.view)) { // 取得した時点の状態で数える
      if (r.state === 'draft' && r.by === u) out.push([r.id, r.kind === 'rollback' ? '戻すリリースを提出する' : '「失敗時に戻せる」に答えて提出する']);
      if (r.state === 'submitted' && G.can(u, 'appr') && G.sig(r.sigs.submit)?.by !== u) out.push([r.id, 'リリースを承認する']);
    }
    return out;
  };

  // ---------- 署名のダイアログ ----------
  const modal = () => {
    const m = S.modal; if (!m) return '';
    const cl = m.checklist ? G.CHECKLISTS[m.checklist].items : [];
    const reason = m.reason ? G.REASONS[m.reason] : null;
    const sysOk = (m.system || []).every(([, ok]) => ok);
    const left = (m.answers || []).filter((a) => a == null).length; // チェックリストの未回答（AI の推奨で埋めない）
    const no = (m.answers || []).filter((a) => a === 'いいえ').length; // 「いいえ」が 1 つでもあれば署名できない（決まり F）
    // 署名パネルは、画面の左端に差し込み、中身を右へ寄せる。署名や承認のボタンがある左の列のすぐ隣に来て、中身（計画、差分）も隠さない
    return `<aside class="dialog drawer">
      ${m.record ? '' : '<div class="key">鍵</div>'}
      <h2>${esc(m.title)}</h2>
      ${m.record ? '<p class="small muted">署名は求めない。誰が、いつ、どの理由でしたかを記録する。</p>' : `<p class="small muted">passkey で、次の中身のハッシュに署名する。ログイン中: ${P.who(S.role)}</p>`}
      ${m.target ? P.kv(m.target.map(([k, v]) => [esc(k), `<span class="mono">${esc(v)}</span>`])) : ''}
      ${m.yesno ? `<div class="ck must"><div class="q">${esc(m.yesno[0])}（はい／いいえで明記する事項）</div><div class="yn"><b>${esc(m.yesno[1])}</b></div></div>` : ''}
      ${m.system?.length ? `<h3>システムの確認（人には尋ねない）</h3>${P.sys(m.system)}` : ''}
      ${cl.length ? `<h3>チェックリスト（答えも署名の対象）</h3>${cl.map((i, k) => `<div class="ck"><div class="q">${esc(i.q)}</div><div class="why">${i.why ? `◆ AI: ${esc(i.why)}` : ''}</div><div class="yn">${['はい', 'いいえ'].map((v) => `<button class="${m.answers[k] === v ? 'on' : ''} ${i.rec === v ? 'rec' : ''}" data-act="answer" data-arg="${k}|${v}">${v}</button>`).join('')}</div></div>`).join('')}` : ''}
      ${reason ? `<h3>理由（選ぶ）</h3><select data-change="reason"><option value="">選ぶ</option>${reason.opts.map((o) => `<option ${m.reasonSel === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select><div class="field"><label>添える文（任意）</label><textarea data-change="reasonText">${esc(m.reasonText)}</textarea></div>` : ''}
      <div class="row" style="margin-top:14px">
        ${P.btn('signOk', m.record ? '記録する' : '署名する', { cls: m.record ? '' : 'seal', dis: !sysOk || left > 0 || no > 0, title: no ? '「いいえ」の項目があると署名できない' : left ? 'チェックリストの全項目に答えると署名できる' : '' })}
        ${no ? `<span class="sys ng">✕ 「いいえ」が ${no} 項目ある。署名の前に満たすべき項目なので、このままでは署名できない。「やめる」で閉じて直すか、AI に尋ねる</span>` : left ? `<span class="small muted">未回答 ${left} 項目。AI の推奨は ◆ の印と根拠で示す。答えは人が選ぶ</span>` : ''}
        ${P.btn('signCancel', '閉じる', { cls: 'ghost' })}
      </div><p class="small muted">閉じても、選んだ答えは残る。チケットの中身を読み返しながら答えられる。</p></aside>`;
  };

  // ---------- 描画 ----------
  const PAGE = ['home', 'series', 'external', 'audit', 'rules'];
  G.render = () => {
    document.getElementById('top').innerHTML = top();
    const v = G.views[S.route] ?? G.views.home;
    // 会話の欄（会話の画面、チケットの中の会話）は、最新の発言を一番下に出す。
    // 上へ読み返している間は、同じ会話に新しい発言が来るまで位置を保つ。欄は data-key（どの会話か）と data-n（発言の数）を持つ
    const prev = {}; // 欄が複数あってもよい（会話と、この会話で起きたこと）
    document.querySelectorAll('.chatbox').forEach((b) => { prev[b.dataset.key] = { n: b.dataset.n, top: b.scrollTop, up: b.scrollHeight - b.scrollTop - b.clientHeight > 40 }; });
    // 中だけがスクロールする領域（data-keep）は、描き直しても同じ位置に戻す
    const keep = {}; document.querySelectorAll('[data-keep]').forEach((b) => { keep[b.dataset.keep] = b.scrollTop; });
    document.body.dataset.route = S.route;
    // 署名パネルは、開いた画面（そのチケット）を見ている間だけ出す。ほかの画面へ移ったら閉じ、選んだ答えは下書きに残す
    if (S.modal && S.modal.at !== `${S.role}:${S.route}/${S.arg}`) G.cancelSign();
    if (S.modal) document.body.dataset.signing = '1'; else delete document.body.dataset.signing;
    document.getElementById('view').innerHTML = v(S.arg);
    // ほかの画面（ホーム、系列、外の変更、監査、設定、決まりの表）は、見出しを残し、下の中身を 1 つの領域にまとめて、その中だけをスクロールする
    if (PAGE.includes(S.route)) {
      const m = document.getElementById('view'); const h = m.querySelector(':scope > .head');
      const box = document.createElement('div'); box.className = 'pscroll'; box.dataset.keep = `page:${S.route}`;
      [...m.children].filter((c) => c !== h).forEach((c) => box.appendChild(c)); m.appendChild(box);
    }
    document.querySelectorAll('[data-keep]').forEach((b) => { if (b.dataset.keep in keep) b.scrollTop = keep[b.dataset.keep]; });
    document.documentElement.style.setProperty('--top-h', `${document.getElementById('top').offsetHeight}px`);
    document.querySelectorAll('.chatbox').forEach((b) => { const p = prev[b.dataset.key]; b.scrollTop = p && p.up && p.n === b.dataset.n ? p.top : b.scrollHeight; });
    const d = document.getElementById('dock'); d.innerHTML = G.renderDock(); d.classList.toggle('open', S.guide.open);
    document.getElementById('layer').innerHTML = modal() + (S.toast ? `<div class="toast ${S.toast.ng ? 'ng' : ''} ${S.toast.note ? 'note' : ''}">${esc(S.toast.text)}</div>` : '');
    G.markCue?.();
  };

  // 共通の操作
  Object.assign(G.acts, {
    guide: () => { S.guide.open = !S.guide.open; },
    answer: (a) => { const [k, v] = a.split('|'); S.modal.answers[+k] = v; },
    signOk: () => G.confirmSign(false),
    signCancel: () => G.cancelSign(),
  });
  G.changes = {
    role: (v) => { S.role = v; },
    reason: (v) => { S.modal.reasonSel = v || null; },
    reasonText: (v) => { S.modal.reasonText = v; },
    autoFetch: () => { (S.autoFetch ??= {})[S.role] = !S.autoFetch?.[S.role]; },
  };
})(window.G);
