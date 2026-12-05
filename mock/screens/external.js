// 画面 10: 外の変更。種類ごとに 2 つのボタン（決まり G）
(function (G) {
  const { esc } = G; const S = G.state; const P = G.p;
  const KIND = { pr: ['外のブランチや PR にある', [['importExt', '取り込む', 'seal'], ['skipExt', '見送る', 'ghost']]], direct: ['main に直接入った', [['importExt', '取り込む', 'seal'], ['revertExt', '打ち消す', 'ghost']]], deploy: ['gekko の外でデプロイされた', [['importDeploy', '取り込む', 'seal'], ['rollbackDeploy', '戻す', 'ghost']]] };
  const ST = { open: P.tag('◆ 未処理', 'wait'), imported: P.tag('✓ 取り込んだ', 'ok'), importing: P.tag('◌ 取り込みの承認待ち', 'ai'), skipped: P.tag('見送った'), reverting: P.tag('◌ 打ち消しの作業中', 'ai'), reverted: P.tag('✓ 打ち消した／戻した', 'ok') };

  G.views.external = () => {
    const lr = S.lastReconcile;
    return `<div class="head"><h1>外の変更</h1>${P.btn('reconcile', '突き合わせを動かす', { cls: 'ghost' })}</div>
      <p class="small muted">GitHub の状態と動いているバージョンを、gekko の記録と突き合わせて見つけたもの。外の作者や PR の承認は参考として示すだけで、承認のチェーンには数えない。</p>
      ${lr ? `<div class="banner ${lr.found.length ? 'wait' : 'ok'}">最後の突き合わせ: ${esc(lr.at)}（${esc(lr.why)}）── ${lr.found.length ? esc(lr.found.join('、')) : '見つからなかった'}</div>` : ''}
      ${G.blocked() ? '<div class="banner ng">✕ main に直接入り、まだ取り込みも打ち消しもしていない変更がある。片づけるまで、マージもリリースも実行しない（打ち消すためのマージチケットは除く）</div>' : ''}
      ${S.externals.map((e) => `<div class="panel ${e.state === 'open' ? 'wait' : ''}"><div class="head"><span class="kind">${KIND[e.kind][0]}</span><b>${esc(e.title)}</b>${ST[e.state]}<span class="spacer"></span><span class="mono">${G.short(e.commit)}</span></div>
        ${P.kv([['作者の表示', esc(e.author)], ['差分', `${e.files.map(esc).join('、')}（${e.lines} 行）`], e.skip && ['見送り', `${esc(e.skip.reason)}（${esc(e.skip.by)}、${esc(e.skip.at)}）`], e.merge && ['マージチケット', P.link(e.merge)], e.work && ['打ち消す作業', P.link(e.work)], e.release && ['リリースチケット', P.link(e.release)]])}
        ${e.state === 'open' && G.can(S.role, 'dev') ? `<div class="row">${KIND[e.kind][1].map(([a, l, c]) => P.btn(a, l, { arg: e.id, cls: c })).join('')}</div>` : ''}</div>`).join('') || '<p class="muted">外の変更はない</p>'}
      <h3>突き合わせのきっかけ</h3><table class="t"><tr><td>マージチケットかリリースチケットを作るとき</td><td>必ず動く</td></tr><tr><td>パイプラインの実行の直前</td><td>必ず動く</td></tr><tr><td>この画面の「突き合わせを動かす」</td><td>いつでも</td></tr><tr><td>定期の実行</td><td>設定で、リポジトリごとに有効にする</td></tr></table>`;
  };

  Object.assign(G.acts, {
    reconcile: () => { const f = G.reconcile('画面から求めた'); G.toast(f.length ? `見つけた: ${f.join('、')}` : '外の変更は見つからなかった'); },
    importExt: (id) => G.importExt(id),
    skipExt: (id) => G.skipExt(id),
    revertExt: (id) => G.revertExt(id),
    importDeploy: (id) => G.importDeploy(id),
    rollbackDeploy: (id) => G.rollbackDeploy(id),
  });
})(window.G);
