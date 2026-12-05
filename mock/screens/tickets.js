// 画面 2: チケットの一覧と、画面 3: 変更チケット（決まり A、H）
(function (G) {
  const { esc } = G; const S = G.state; const P = G.p;

  const rows = () => {
    const out = [];
    for (const c of S.changes) out.push({ id: c.id, k: '変更', o: c, title: c.title, st: P.cstate(c), by: c.by });
    for (const w of S.works) out.push({ id: w.id, k: '作業', o: w, title: w.title, st: P.wstate(w), by: w.by });
    for (const m of S.merges) out.push({ id: m.id, k: 'マージ', o: m, title: m.kind === 'import' ? 'main に直接入った変更の取り込み' : m.kind === 'revert' ? '外の変更の打ち消し' : `${(m.commits ?? G.mergeCommits(m)).length} 件の結果を main に取り込む`, st: P.mstate(m), by: m.by });
    for (const r of S.releases) out.push({ id: r.id, k: 'リリース', o: r, title: r.kind === 'rollback' ? `${r.to} の断面に戻す` : r.kind === 'import' ? '外でデプロイされた版の取り込み' : `断面 ${G.short(r.commit)}`, st: P.mstate(r.state === 'done' ? { state: 'done' } : r), by: r.by });
    return out;
  };

  // 看板ボード: チケットを段の列に分ける。採用済みでまだ main にない作業は「マージ待ち」に置く。種類はカードの札で見分ける。
  // 進行中の変更チケットはカードにせず、作業カードの中に出す（1 つの仕事を 2 枚に分けない）
  const COLS = [['todo', '未着手'], ['prep', '準備中'], ['appr', '承認待ち'], ['run', '実行中'], ['review', 'レビュー待ち'], ['merge', 'マージ待ち'], ['done', '済み']];
  const DONE_SHOW = 5;
  const col = (r) => {
    const o = r.o; const st = o.state;
    if (r.k === '変更') { const c = G.changeState(o).st; return c === '未着手' ? 'todo' : c === '進行中' ? null : 'done'; }
    if (r.k === '作業') {
      if (st === 'adopted') { const c = o.result?.commit; const lost = c && S.commits[c]?.lost; const gone = G.series(o.series)?.abandoned; return c && !S.main.includes(c) && !lost && !gone ? 'merge' : 'done'; } // 採用済みで、まだ main にない結果
      return { draft: 'prep', submitted: 'appr', approved: 'run', running: 'run', review: 'review' }[st] ?? 'done';
    }
    if (st === 'failed') return r.k === 'マージ' && !o.fixedBy ? 'review' : 'done';
    return { draft: 'prep', submitted: 'appr', running: 'run' }[st] ?? 'done';
  };
  const card = (r, turn) => `<a class="kcard ${turn.has(r.id) ? 'turn' : ''}" href="#/${{ 変更: 'change', 作業: 'work', マージ: 'merge', リリース: 'release' }[r.k]}/${r.id}">
      <div class="kh"><span class="id">${r.id}</span><span class="kind">${r.k}</span><span class="small muted">${esc(r.by)}</span></div>
      <div class="kt">${esc(r.title)}</div>
      ${r.k === '作業' && r.o.changes.length ? `<div class="small muted">${r.o.changes.join('、')}</div>` : ''}
      ${turn.has(r.id) ? `<div class="small turnnote">◆ ${esc(turn.get(r.id))}</div>` : `<div>${r.st}</div>`}</a>`;
  const board = (list, turn) => {
    const by = Object.fromEntries(COLS.map(([k]) => [k, []]));
    for (const r of list) { const k = col(r); if (k) by[k].push(r); }
    return `<div class="kanban">${COLS.map(([k, l]) => {
      const last = (r) => r.o.hist?.at(-1)?.at ?? ''; // 済みは、最後に動いた時刻の新しい順
      const rs = k === 'done' ? [...by[k]].sort((a, b) => last(b).localeCompare(last(a))).slice(0, DONE_SHOW) : by[k]; const more = k === 'done' ? by[k].length - rs.length : 0;
      return `<div class="kcol"><h3>${l} <span class="small muted">${by[k].length}</span></h3>${rs.map((r) => card(r, turn)).join('') || '<div class="small muted kempty">なし</div>'}${more ? `<a href="#" class="small" data-act="tview" data-arg="table">ほか ${more} 件（表で見る）</a>` : ''}</div>`;
    }).join('')}</div>`;
  };

  // 表: 1 行 1 チケット。列は番号、種類、題名、担当、段、状態、最後に動いた時刻
  const table = (list, turn) => `<table class="t tickets"><tr><th>番号</th><th>種類</th><th>題名</th><th>担当</th><th>段</th><th>状態</th><th>最後に動いた</th></tr>
    ${list.map((r) => { const c = col(r); return `<tr class="${turn.has(r.id) ? 'turn' : ''}"><td class="mono">${P.link(r.id)}</td><td>${r.k}</td><td>${esc(r.title)}${r.k === '作業' && r.o.changes.length ? ` <span class="small muted">（${r.o.changes.join('、')}）</span>` : ''}${turn.has(r.id) ? `<div class="small turnnote">◆ あなたの番: ${esc(turn.get(r.id))}</div>` : ''}</td><td>${esc(r.by)}</td><td class="small">${c ? COLS.find(([k]) => k === c)[1] : '進行中'}</td><td>${r.st}</td><td class="mono small">${esc(r.o.hist?.at(-1)?.at ?? r.o.at ?? '')}</td></tr>`; }).join('')}</table>`;

  G.views.tickets = () => {
    const u = S.role; const turn = new Map(G.myTurn(u));
    const tabs = [['all', '全部'], ['変更', '変更'], ['作業', '作業'], ['マージ', 'マージ'], ['リリース', 'リリース']];
    const list = rows().filter((r) => S.tab === 'all' || r.k === S.tab).sort((a, b) => (turn.has(b.id) - turn.has(a.id)));
    const fresh = G.can(u, 'dev') ? S.changes.filter((c) => c.by === u && G.changeState(c).st === '未着手') : [];
    return `<div class="head"><h1>チケット</h1>
        ${G.can(u, 'dev') ? `${P.btn('mkMerge', 'マージチケットを AI と作る', { cls: 'ghost' })} ${P.btn('mkRelease', 'リリースチケットを AI と作る', { cls: 'ghost' })}` : ''}</div>
      ${fresh.length ? `<div class="panel"><span class="small">${esc(u)} が起票した未着手の変更チケットが ${fresh.length} 件ある（${fresh.map((c) => P.link(c.id)).join('、')}）。AI が会話で、作業チケットへのまとめ方を提案している。</span> ${P.btn('goTalkWork', '会話を開く', { cls: 'ghost small' })}</div>` : ''}
      ${turn.size ? `<div class="panel wait"><h3>あなたの番（${turn.size} 件）</h3>${[...turn].map(([id, w]) => `<div>${P.link(id)} ${esc(w)}</div>`).join('')}</div>` : ''}
      <div class="tbar"><div class="tabs">${tabs.map(([k, l]) => `<a href="#" data-act="tab" data-arg="${k}" class="${S.tab === k ? 'on' : ''}">${l}</a>`).join('')}</div><span class="spacer"></span>
        <div class="tabs">${[['board', 'ボード'], ['table', '表']].map(([k, l]) => `<a href="#" data-act="tview" data-arg="${k}" class="${(S.tview ?? 'board') === k ? 'on' : ''}">${l}</a>`).join('')}</div></div>
      ${(S.tview ?? 'board') === 'board' ? board(list, turn) : table(list, turn)}`;
  };

  G.views.change = (id) => {
    const c = G.find(id); if (!c) return '<p>見つからない</p>';
    const ws = S.works.filter((w) => w.changes.includes(c.id));
    const conv = c.conv ? S.conv[c.conv.user] : null;
    return `<div class="head"><span class="kind">変更チケット</span><h1>${c.id} ${esc(c.title)}</h1>${P.cstate(c)}</div>
      <div class="cols" style="margin-top:12px"><div>
        <div class="panel ai">${P.kv([['何を変えたいか', esc(c.title)], ['理由', esc(c.why)], ['起票', `${esc(c.by)}、${esc(c.at)}`], c.withdrawn && ['取り下げ', `${esc(c.withdrawn.reason)}（${esc(c.withdrawn.by)}、${esc(c.withdrawn.at)}）`]])}</div>
        <h3>進み具合 <span class="small muted">このチケットを入れた作業チケットと、その結果</span></h3>
        <div class="panel">${ws.length ? ws.map((w) => `<div>${P.link(w.id)} ${esc(w.title)} ${P.wstate(w)} ${w.result?.commit ? `<span class="mono">${G.short(w.result.commit)}</span> ${S.main.includes(w.result.commit) ? P.tag('main にある', 'ok') : P.tag('マージ待ち', 'wait')} ${G.releasedCommits().has(w.result.commit) ? P.tag('リリース済み', 'ok') : ''}` : ''}</div>`).join('') : (c.withdrawn ? '<span class="muted">取り下げたので、作業には入らない。</span>' : '<span class="muted">未着手。まだどの作業チケットにも入っていない。作業チケットに入れると、ここに作業の進み具合が出る。</span>')}</div>
        ${!c.withdrawn && G.changeState(c).st === '未着手' && G.can(S.role, 'dev') ? `<div class="row">${c.by === S.role ? P.btn('goTalkWork', '作業を始める（会話で）', { cls: 'ai' }) : ''}${P.btn('withdraw', '取り下げる', { arg: c.id, cls: 'ghost' })}</div>` : ''}
        ${P.hist(c)}
      </div><div>
        ${conv ? `<div class="panel"><h3>きっかけの会話（${esc(c.conv.user)}）</h3><div class="small">${esc(conv[c.conv.idx]?.text ?? '')}</div></div>` : '<div class="panel small muted">物語の前に起票したチケット</div>'}
      </div></div>`;
  };

  Object.assign(G.acts, {
    tab: (k) => { S.tab = k; },
    tview: (k) => { S.tview = k; },
    goTalkWork: () => { S.route = 'talk'; S.arg = ''; },
    mkMerge: () => { const m = G.mkMerge(S.role); if (m) { S.route = 'merge'; S.arg = m.id; } },
    mkRelease: () => { const r = G.mkRelease(S.role); if (r) { S.route = 'release'; S.arg = r.id; } },
    withdraw: (id) => G.withdraw(id),
  });
})(window.G);
