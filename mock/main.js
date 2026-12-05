// 起動、画面の切り替え（ハッシュの URL）、押した操作の振り分け、時間の刻み
(function (G) {
  const S = G.state;
  const syncHash = () => { const h = `#/${S.route}${S.arg ? '/' + S.arg : ''}`; if (location.hash !== h) history.replaceState(null, '', h); };
  const after = () => { G.markSeen(); G.advance(); syncHash(); G.render(); };

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]'); if (!el || el.disabled) return;
    e.preventDefault();
    const fn = G.acts[el.dataset.act]; if (!fn) return;
    fn(el.dataset.arg ?? ''); after();
  });
  document.addEventListener('change', (e) => {
    const el = e.target.closest('[data-change]'); if (!el) return;
    G.changes[el.dataset.change]?.(el.value); after();
  });
  // 畳める欄の開閉を覚える（描き直しで閉じないように）
  document.addEventListener('toggle', (e) => { const d = e.target; if (d.tagName === 'DETAILS' && d.dataset.key) (S.opened ??= {})[d.dataset.key] = d.open; }, true);
  window.addEventListener('hashchange', () => { const [, r, a] = location.hash.split('/'); S.route = r || 'home'; S.arg = a || ''; G.markSeen(); G.advance(); G.render(); });

  G.reset();
  const q = new URLSearchParams(location.search);
  if (q.get('autorun')) {
    const res = G.selftest(q.get('autorun'));
    document.getElementById('view').innerHTML = `<pre id="selftest">${G.esc(res)}</pre>`;
    return;
  }
  G.startScene(q.get('scene') || 'dev');
  G.live = true; // ここから、ほかの人の手を自動で進める
  if (q.get('steps')) { for (let i = +q.get('steps'); i > 0 && G.runStep(); i--); }
  if (q.get('press')) G.pressStep();
  if (q.get('dock') === 'open') S.guide.open = true;
  if (location.hash) { const [, r, a] = location.hash.split('/'); S.route = r || 'home'; S.arg = a || ''; }
  if (q.get('speed')) G.setSpeed(+q.get('speed'));
  after();
  setInterval(() => { if (G.tick(100)) after(); }, 100);
})(window.G);
