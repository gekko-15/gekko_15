// 画面 12: 設定（リポジトリの接続と設定ファイルの確認）と、決まりの表（data.js の表をそのまま見せる）
(function (G) {
  const { esc } = G; const S = G.state; const P = G.p;

  G.views.settings = () => `<div class="head"><h1>設定</h1></div>
    <div class="cols2"><div>
      <div class="panel ok"><h3>つないだリポジトリ</h3>${P.kv([['リポジトリ', esc(G.APP.repo)], ['サンプルアプリ', `${esc(G.APP.name)} <span class="small muted">段階 2.5 で決める</span>`], ['ブランチ保護', 'main と gekko が使うブランチは、外から書けない']])}</div>
      <div class="panel"><h3>設定ファイルの確認（つなぐときに、システムが確かめる）</h3>
        <table class="t"><tr><th>設定ファイルの項目</th><th>確かめた結果</th></tr>
        <tr><td>ビルドとテストの手順、要るもの（パッケージの置き場所、依存サービス、テスト用の資格情報の名前）</td><td class="sys ok">✓ 埋まっている。試しに 1 回走らせて通った</td></tr>
        <tr><td>デプロイ、動いているバージョンの確かめ方（ヘルスチェック、スモークテスト、監視期間と指標の閾値）、前のバージョンへの戻し方</td><td class="sys ok">✓ 埋まっている</td></tr>
        <tr><td>戻せない変更の見分け方（例: db/migrate/ の下はデータの移行）</td><td class="sys ok">✓ 規則 1 件</td></tr>
        <tr><td>いま動いているバージョンを返す手順</td><td class="sys ok">✓ 返せた（${G.short(S.running.commit)}）</td></tr></table></div>
    </div><div>
      <div class="panel"><h3>突き合わせ</h3><label class="row"><input type="checkbox" checked disabled> 定期の実行（1 時間ごと、例の値）</label></div>
      <div class="panel"><h3>システム全体の打ち切りの上限（計画はこれを超えられない）</h3>${P.kv([['費用の見積もり', `$${G.LIMIT.cost}（例の値）`], ['経過', `${G.LIMIT.time} 分`], ['ターン', `${G.LIMIT.rounds} 回`]])}</div>
      <div class="panel"><h3>ユーザーと役</h3><table class="t">${Object.values(G.USERS).map((u) => `<tr><td>${P.who(u.name)}</td><td>${esc(u.label)}</td><td class="small muted">passkey で署名</td></tr>`).join('')}</table></div>
    </div></div>`;

  G.views.rules = () => `<div class="head"><h1>決まりの表</h1><span class="small muted">docs/rules.md の E と F と同じ表（正本は rules.md）</span></div>
    <h2>署名の一覧</h2><table class="t"><tr><th>署名</th><th>誰が</th><th>対象</th><th>1 人で足りるか</th></tr>${G.SIGNS.map((s) => `<tr><td>${esc(s.name)}</td><td>${esc(s.who)}</td><td>${esc(s.target)}</td><td>${esc(s.alone)}</td></tr>`).join('')}</table>
    <p class="small">${esc(G.NOSIGN)}</p>
    <h2>チェックリストの全項目</h2><table class="t"><tr><th>場面</th><th>項目</th></tr>${Object.values(G.CHECKLISTS).map((c) => `<tr><td>${esc(c.label)}</td><td>${c.items.map((i) => esc(i.q)).join(' / ')}</td></tr>`).join('')}</table>
    <h2>「はい／いいえ」で明記する事項の洗い出し</h2><table class="t"><tr><th>場面</th><th>候補</th><th>扱い</th><th>理由</th></tr>${G.YESNO.map((y) => `<tr><td>${esc(y.scene)}</td><td>${esc(y.item)}</td><td>${y.adopted ? P.tag('明記する', 'ok') : P.tag('明記しない')}</td><td>${esc(y.effect)}</td></tr>`).join('')}</table>
    <h2>システムが判定するもの（人には尋ねない）</h2><table class="t">${G.SYSCHECKS.map(([a, b]) => `<tr><td>${esc(a)}</td><td>${esc(b)}</td></tr>`).join('')}</table>
    <h2>理由の選択肢</h2><table class="t">${Object.values(G.REASONS).map((r) => `<tr><td>${esc(r.label)}</td><td>${r.opts.map(esc).join(' / ')}</td></tr>`).join('')}</table>`;
})(window.G);
