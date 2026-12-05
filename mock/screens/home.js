// 画面 0: ホーム。ロゴから開く。ログイン中の人の番と、全体の今を 1 画面で見せる
(function (G) {
  const { esc } = G; const S = G.state; const P = G.p;

  G.views.home = () => {
    const u = S.role; const turn = G.myTurn(u);
    const running = S.works.filter((w) => ['running', 'approved'].includes(w.state));
    const waiting = S.changes.filter((c) => G.changeState(c).st === '進行中');
    const fresh = S.changes.filter((c) => G.changeState(c).st === '未着手');
    const open = S.externals.filter((e) => e.state === 'open');
    const run = G.viewRunning(); const rel = run.release ? G.find(run.release) : null;
    return `<div class="head"><h1>ホーム</h1><span class="small muted">${P.who(u)}（${esc(G.USERS[u].label)}）の番と、全体の今</span><span class="spacer"></span>${P.btn('goTalk', 'AI と話す', { cls: 'ai' })}</div>
      <div class="cols" style="margin-top:14px"><div>
        <h2>あなたの番（${turn.length} 件）</h2>
        <div class="tlist">${turn.length ? turn.map(([id, what]) => `<a class="trow turn" href="#/${{ C: 'change', W: 'work', M: 'merge', R: 'release' }[id[0]]}/${id}"><span class="id">${id}</span><span class="kind">${{ C: '変更', W: '作業', M: 'マージ', R: 'リリース' }[id[0]]}</span><span>${esc(what)}</span><span>${esc(G.find(id).title ?? '')}</span></a>`).join('') : '<div class="panel muted">いま、あなたの操作を待つチケットはない</div>'}</div>
        <h2>AI が作業中（${running.length} 件）</h2>
        ${running.map((w) => `<div class="panel ai">${P.link(w.id)} ${esc(w.title)} ${P.wstate(w)} <span class="small muted">ターン ${w.meter.rounds}/${w.plan.cutoff.rounds}、費用 $${w.meter.cost}/$${w.plan.cutoff.cost}</span></div>`).join('') || '<div class="panel muted">なし</div>'}
        <h2>変更チケット</h2>
        <table class="t"><tr><th>状態</th><th>チケット</th></tr>
          <tr><td>${P.tag('進行中', 'wait')}</td><td>${waiting.map((c) => `<div>${P.link(c.id)} ${esc(c.title)} <span class="small muted">${esc(G.changeState(c).sub)}</span></div>`).join('') || '—'}</td></tr>
          <tr><td>${P.tag('未着手')}</td><td>${fresh.map((c) => `<div>${P.link(c.id)} ${esc(c.title)}</div>`).join('') || '—'}</td></tr></table>
      </div><div>
        <div class="panel"><h3>最近の通知</h3>${S.notes.length ? S.notes.slice(0, 6).map((n) => `<div class="small"><span class="muted">${esc(n.at)}</span> ${esc(n.text)}</div>`).join('') : '<span class="muted">なし</span>'}</div>
        <div class="panel ok"><h3>動いているバージョン</h3>${P.kv([['バージョン', `<span class="mono">${G.short(run.commit)}</span>`], ['リリース', rel ? `${P.link(rel.id)}<div class="small">失敗時に戻せる: ${rel.reversible === 'yes' ? 'はい' : 'いいえ'}</div>` : '<span class="sys ng">gekko の記録にない</span>']])}</div>
        <div class="panel ${open.length ? 'wait' : ''}"><h3>外の変更</h3>${open.length ? `<a href="#/external">未処理 ${open.length} 件</a>${G.blocked() ? '<div class="sys ng">✕ マージとリリースが止まっている</div>' : ''}` : '<span class="muted">未処理なし</span>'}</div>
      </div></div>`;
  };

  Object.assign(G.acts, { goTalk: () => { S.route = 'talk'; S.arg = ''; } });
})(window.G);
