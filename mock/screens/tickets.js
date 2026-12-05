// 画面 2: チケットの一覧と、画面 3: 変更チケット（決まり A、H）
(function (G) {
  const { esc } = G; const S = G.state; const P = G.p;

  const rows = () => {
    const out = [];
    for (const c of S.changes) out.push({ id: c.id, k: '変更', title: c.title, st: P.cstate(c), by: c.by });
    for (const w of S.works) out.push({ id: w.id, k: '作業', title: w.title, st: P.wstate(w), by: w.by });
    for (const m of S.merges) out.push({ id: m.id, k: 'マージ', title: m.kind === 'import' ? 'main に直接入った変更の取り込み' : m.kind === 'revert' ? '外の変更の打ち消し' : `${(m.commits ?? G.mergeCommits(m)).length} 件の結果を main に取り込む`, st: P.mstate(m), by: m.by });
    for (const r of S.releases) out.push({ id: r.id, k: 'リリース', title: r.kind === 'rollback' ? `${r.to} の断面に戻す` : r.kind === 'import' ? '外でデプロイされた版の取り込み' : `断面 ${G.short(r.commit)}`, st: P.mstate(r.state === 'done' ? { state: 'done' } : r), by: r.by });
    return out;
  };

  G.views.tickets = () => {
    const u = S.role; const turn = new Map(G.myTurn(u));
    const tabs = [['all', '全部'], ['変更', '変更'], ['作業', '作業'], ['マージ', 'マージ'], ['リリース', 'リリース']];
    const list = rows().filter((r) => S.tab === 'all' || r.k === S.tab).sort((a, b) => (turn.has(b.id) - turn.has(a.id)));
    const recs = G.can(u, 'dev') ? G.recommendBundles(u) : [];
    return `<div class="head"><h1>チケット</h1>
        ${G.can(u, 'dev') ? `${P.btn('mkMerge', 'マージチケットを AI と作る', { cls: 'ghost' })} ${P.btn('mkRelease', 'リリースチケットを AI と作る', { cls: 'ghost' })}` : ''}</div>
      ${recs.length ? P.choice('AI の推奨: 未着手の変更チケットを、作業チケットに束ねる', recs.map((r, i) => ({ label: `${r.changes.join(' と ')} を束ねる${r.series ? `（系列「${G.series(r.series).name}」の上で）` : '（新しい系列）'}`, why: r.why, rec: r.rec, act: 'mkWork', arg: i }))) : ''}
      ${turn.size ? `<div class="panel wait"><h3>あなたの番（${turn.size} 件）</h3>${[...turn].map(([id, w]) => `<div>${P.link(id)} ${esc(w)}</div>`).join('')}</div>` : ''}
      <div class="tabs">${tabs.map(([k, l]) => `<a href="#" data-act="tab" data-arg="${k}" class="${S.tab === k ? 'on' : ''}">${l}</a>`).join('')}</div>
      <div class="tlist">${list.map((r) => `<a class="trow ${turn.has(r.id) ? 'turn' : ''}" href="#/${{ 変更: 'change', 作業: 'work', マージ: 'merge', リリース: 'release' }[r.k]}/${r.id}"><span class="id">${r.id}</span><span class="kind">${r.k}</span><span>${esc(r.title)} <span class="small muted">${esc(r.by)}</span></span><span>${r.st}</span></a>`).join('')}</div>`;
  };

  G.views.change = (id) => {
    const c = G.find(id); if (!c) return '<p>見つからない</p>';
    const ws = S.works.filter((w) => w.changes.includes(c.id));
    const conv = c.conv ? S.conv[c.conv.user] : null;
    return `<div class="head"><span class="kind">変更チケット</span><h1>${c.id} ${esc(c.title)}</h1>${P.cstate(c)}</div>
      <div class="cols" style="margin-top:12px"><div>
        <div class="panel ai">${P.kv([['何を変えたいか', esc(c.title)], ['理由', esc(c.why)], ['起票', `${esc(c.by)}、${esc(c.at)}`], c.withdrawn && ['取り下げ', `${esc(c.withdrawn.reason)}（${esc(c.withdrawn.by)}、${esc(c.withdrawn.at)}）`]])}</div>
        <h3>状態の由来（監査の鎖から求める）</h3>
        <div class="panel">${ws.length ? ws.map((w) => `<div>${P.link(w.id)} ${esc(w.title)} ${P.wstate(w)} ${w.result?.commit ? `<span class="mono">${G.short(w.result.commit)}</span> ${S.main.includes(w.result.commit) ? P.tag('main にある', 'ok') : P.tag('マージ待ち', 'wait')} ${G.releasedCommits().has(w.result.commit) ? P.tag('リリース済み', 'ok') : ''}` : ''}</div>`).join('') : '<span class="muted">まだ作業に束ねていない</span>'}</div>
        ${!c.withdrawn && G.changeState(c).st === '未着手' && G.can(S.role, 'dev') ? `<div class="row">${P.btn('withdraw', '取り下げる', { arg: c.id, cls: 'ghost' })}</div>` : ''}
        ${P.hist(c)}
      </div><div>
        ${conv ? `<div class="panel"><h3>きっかけの会話（${esc(c.conv.user)}）</h3><div class="small">${esc(conv[Math.max(0, c.conv.idx - 1)]?.text ?? '')}</div></div>` : '<div class="panel small muted">物語の前に起票したチケット</div>'}
      </div></div>`;
  };

  Object.assign(G.acts, {
    tab: (k) => { S.tab = k; },
    mkWork: (i) => { const r = G.recommendBundles(S.role)[+i]; const w = G.mkWork(S.role, r.changes, r.series); S.route = 'work'; S.arg = w.id; },
    mkMerge: () => { const m = G.mkMerge(S.role); if (m) { S.route = 'merge'; S.arg = m.id; } },
    mkRelease: () => { const r = G.mkRelease(S.role); if (r) { S.route = 'release'; S.arg = r.id; } },
    withdraw: (id) => G.withdraw(id),
  });
})(window.G);
