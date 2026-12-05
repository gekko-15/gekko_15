// 起動、画面の切り替え（ハッシュの URL）、押した操作の振り分け、時間の刻み
(function (G) {
  const S = G.state;
  const syncHash = () => { const h = `#/${S.route}${S.arg ? '/' + S.arg : ''}`; if (location.hash !== h) history.replaceState(null, '', h); };
  const after = () => { G.advance(); syncHash(); G.render(); };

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
  window.addEventListener('hashchange', () => { const [, r, a] = location.hash.split('/'); S.route = r || 'talk'; S.arg = a || ''; G.render(); });

  G.reset();
  const q = new URLSearchParams(location.search);
  if (q.get('autorun')) {
    const res = G.selftest(q.get('autorun'));
    document.getElementById('view').innerHTML = `<pre id="selftest">${G.esc(res)}</pre>`;
    return;
  }
  if (q.get('scene')) G.startScene(q.get('scene'));
  if (q.get('steps')) { for (let i = +q.get('steps'); i > 0 && G.runStep(); i--); }
  if (q.get('press')) G.pressStep();
  if (!q.get('scene') && !q.get('steps') && location.hash) { const [, r, a] = location.hash.split('/'); S.route = r || 'talk'; S.arg = a || ''; }
  if (q.get('speed')) G.setSpeed(+q.get('speed'));
  after();
  setInterval(() => { if (G.tick(100)) after(); }, 100);
})(window.G);
