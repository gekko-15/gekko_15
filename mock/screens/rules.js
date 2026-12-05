// 画面: 決まりの表（data.js の表をそのまま見せる）
(function (G) {
  const { esc } = G; const S = G.state; const P = G.p;
  G.views.rules = () => `<div class="head"><h1>決まりの表</h1><span class="small muted">docs/rules.md の E と F と同じ表（正本は rules.md）</span></div>
    <h2>署名の一覧</h2><table class="t"><tr><th>署名</th><th>誰が</th><th>対象</th><th>1 人で足りるか</th></tr>${G.SIGNS.map((s) => `<tr><td>${esc(s.name)}</td><td>${esc(s.who)}</td><td>${esc(s.target)}</td><td>${esc(s.alone)}</td></tr>`).join('')}</table>
    <p class="small">${esc(G.NOSIGN)}</p>
    <h2>チェックリストの全項目</h2><table class="t"><tr><th>場面</th><th>項目</th></tr>${Object.values(G.CHECKLISTS).map((c) => `<tr><td>${esc(c.label)}</td><td>${c.items.map((i) => esc(i.q)).join(' / ')}</td></tr>`).join('')}</table>
    <h2>「はい／いいえ」で明記する事項の洗い出し</h2><table class="t"><tr><th>場面</th><th>候補</th><th>扱い</th><th>理由</th></tr>${G.YESNO.map((y) => `<tr><td>${esc(y.scene)}</td><td>${esc(y.item)}</td><td>${y.adopted ? P.tag('明記する', 'ok') : P.tag('明記しない')}</td><td>${esc(y.effect)}</td></tr>`).join('')}</table>
    <h2>システムが判定するもの（人には尋ねない）</h2><table class="t">${G.SYSCHECKS.map(([a, b]) => `<tr><td>${esc(a)}</td><td>${esc(b)}</td></tr>`).join('')}</table>
    <h2>理由の選択肢</h2><table class="t">${Object.values(G.REASONS).map((r) => `<tr><td>${esc(r.label)}</td><td>${r.opts.map(esc).join(' / ')}</td></tr>`).join('')}</table>`;
})(window.G);
