// 画面 12: 設定（リポジトリの接続、gekko.yml、gekko 側の設定）と、決まりの表（data.js の表をそのまま見せる）
(function (G) {
  const { esc } = G; const S = G.state; const P = G.p;
  // gekko.yml は対象のリポジトリにあり、gekko は main の先頭のものを読むだけ。変えるときは、普通のコードと同じく作業チケットで変える
  const ymlPanel = () => { const c = S.repoConfig; return `<div class="panel"><h3>gekko.yml（対象のリポジトリの直下。読み取り専用）</h3>
    ${P.kv([['main に入ったコミット', `<span class="mono">${G.short(c.commit)}</span> <span class="small muted">${esc(c.merge)} のマージの承認を経た</span>`], ['変えるとき', '<span class="small">ほかのコードと同じく、作業チケットで変え、マージとリリースの承認を通す</span>']])}
    <pre class="diff">${esc(c.yml)}</pre>
    <p class="small muted">gekko が起動するのはこのコマンドだけで、中身はリポジトリの IaC とスクリプトにある。gekko.yml はパイプラインが読むもので、AI が読む指示（CLAUDE.md、エージェントのスキル）とは分けてある。リリースは、リリースするコミットの gekko.yml で動く。戻すときは、戻す先のスナップショットの gekko.yml でデプロイし直す。作業中のテストは、署名した出発のコミットの gekko.yml で走らせる。</p></div>`; };

  G.views.settings = () => `<div class="head"><h1>設定</h1></div>
    <div class="cols2"><div>
      <div class="panel ok"><h3>つないだリポジトリ</h3>${P.kv([['リポジトリ', esc(G.APP.repo)], ['サンプルアプリ', `${esc(G.APP.name)} <span class="small muted">段階 2.5 で決める</span>`], ['ブランチ保護', 'main と gekko が使うブランチは、外から書けない']])}</div>
      ${ymlPanel()}
      <div class="panel"><h3>つなぐときのシステムの確認</h3>${P.sys([['main に gekko.yml がある', true], ['テストのコマンドが 1 回通った', true], [`動いているバージョンを返せた（${G.short(S.running.commit)}）`, true]])}<div class="sys">${P.tag('試していない', 'wait')} <span class="small muted">デプロイは、最初のリリースまで試せない</span></div></div>
    </div><div>
      <div class="panel"><h3>gekko 側の設定（持ち主が決める。AI とリポジトリは触れない）</h3>${P.kv(S.repoConfig.gekkoSide.map(([k, v]) => [esc(k), esc(v)]))}</div>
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
