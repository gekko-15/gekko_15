// 画面 8: マージチケット。採用済みの結果を選び、パイプラインがマージする（決まり D、G）
(function (G) {
  const { esc } = G; const S = G.state; const P = G.p;

  const picker = (m) => {
    if (m.kind !== 'normal' || m.state !== 'draft') {
      return `<table class="t"><tr><th>束ねるコミット</th><th>出どころ</th></tr>${(m.commits ?? G.mergeCommits(m)).map((c) => { const cm = S.commits[c]; return `<tr><td class="mono">${G.short(c)}</td><td>${cm.from.kind === 'adopt' ? `${P.link(cm.from.id)} の採用` : cm.from.kind === 'direct' ? 'main に直接入った' : '外から取り込み'} ${esc(cm.msg)}</td></tr>`; }).join('')}</table>`;
    }
    return G.candidates().map((c) => `<div class="panel"><h3>${esc(c.name)}</h3><table class="t">${c.commits.map((x, i) => { const on = i < (m.picks[c.key] ?? 0); const cm = S.commits[x]; return `<tr class="${on ? 'sel' : 'off'}"><td><button class="btn small ${on ? '' : 'ghost'}" data-act="pick" data-arg="${m.id}|${c.key}|${i + 1}">${on ? '✓ 入れる' : '入れない'}</button></td><td class="mono">${G.short(x)}</td><td>${cm.from.kind === 'adopt' ? P.link(cm.from.id) : ''} ${esc(cm.msg)}</td><td class="small muted">${on && i < (m.picks[c.key] ?? 0) - 1 ? '後の結果を選んだので自動で入る' : ''}</td></tr>`; }).join('')}</table></div>`).join('') || '<p class="muted">マージに出せる結果はない</p>';
  };

  G.views.merge = (id) => {
    const m = G.find(id); if (!m) return '<p>見つからない</p>';
    const u = S.role; const sub = m.sigs.submit && G.sig(m.sigs.submit);
    const adopters = [...new Set((m.commits ?? []).map((c) => S.commits[c].from.kind === 'adopt' ? G.sig(G.find(S.commits[c].from.id).sigs.adopt)?.by : null).filter(Boolean))];
    let body = '';
    if (m.kind === 'normal' && m.state === 'draft') body += P.choice('AI の推奨: 束ねる区切り', [{ label: '各系列の最後の結果まで束ねる（いまの選択）', why: m.why, rec: true, act: 'noop' }]);
    if (S.lastReconcile && m.state === 'draft') body += `<div class="banner ${S.lastReconcile.found.length ? 'wait' : 'ok'}">突き合わせ（${esc(S.lastReconcile.at)}、${esc(S.lastReconcile.why)}）: ${S.lastReconcile.found.length ? esc(S.lastReconcile.found.join('、')) : '外の変更なし'}</div>`;
    if (m.kind === 'revert') body += `<div class="banner wait">打ち消す対象: <span class="mono">${G.short(m.revertOf)}</span>。打ち消す対象を挙げたマージチケットは、外の変更で止まる規則の例外として実行できる</div>`;
    body += picker(m);
    if (m.state === 'draft') body += `<div class="row">${m.by === u ? P.btn('submitMerge', '提出する', { arg: m.id, cls: 'seal', dis: !G.mergeCommits(m).length }) : ''}</div>`;
    if (m.state === 'submitted') {
      body += `<div class="panel wait">◆ 承認を待っている。${P.signed(m.sigs.submit, '提出')}</div>`;
      if (G.can(u, 'appr')) {
        const note = sub.by === u ? '' : adopters.includes(u) ? `<div class="banner ok">${esc(u)} は束ねた結果の一部を採用した人だが、提出したのは ${esc(sub.by)} なので承認できる。提出した人が別の目になっている（決まり E）。</div>` : '';
        body += `${note}<div class="row">${P.btn('approveMerge', '承認する', { arg: m.id, cls: 'seal' })}</div>`;
      }
    }
    if (m.pipe.length) body += `<h3>パイプライン（AI は間に入らない）</h3>${P.pipe(m)}`;
    if (m.state === 'failed') body += `<div class="panel ai">${esc(m.report)}<div class="small muted">main は変わっていない（一時のマージのコミットでビルドとテストをし、成功したときだけ main を進める）。</div>${m.fixedBy ? `<div>直す作業: ${P.link(m.fixedBy)}</div>` : G.can(u, 'dev') ? `<div class="row" style="margin-top:6px">${P.btn('mkFix', 'AI の下書きで、直す作業チケットを起こす', { arg: m.id, cls: 'ai' })}</div>` : ''}</div>`;
    if (m.state === 'done') body += `<div class="banner ok">✓ main を進めた${m.mergeCommit ? `（マージのコミット ${G.short(m.mergeCommit)}。束ねたコミットは付け替えていない）` : '（main はすでに含むので、承認を記録しただけ）'}</div>`;
    return `<div class="head"><span class="kind">マージチケット</span><h1>${m.id} ${m.kind === 'import' ? 'main に直接入った変更の取り込み' : m.kind === 'revert' ? '外の変更の打ち消し' : '採用済みの結果を main に取り込む'}</h1>${P.mstate(m)}</div>
      <div class="cols" style="margin-top:12px"><div>${body}${P.hist(m)}</div>
      <div><div class="panel"><h3>署名</h3><div>${P.signed(m.sigs.submit, '提出')}</div><div>${P.signed(m.sigs.approve, '承認')}</div></div></div></div>`;
  };

  Object.assign(G.acts, {
    noop: () => {},
    pick: (a) => { const [id, k, n] = a.split('|'); G.pick(id, k, +n); },
    submitMerge: (id) => G.submitMerge(id),
    approveMerge: (id) => G.approveMerge(id),
    mkFix: (id) => { const w = G.mkFixWork(id); S.route = 'work'; S.arg = w.id; },
  });
})(window.G);
