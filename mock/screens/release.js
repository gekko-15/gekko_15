// 画面 9: リリースチケットと、戻すリリース（決まり D、F）
(function (G) {
  const { esc } = G; const S = G.state; const P = G.p;

  const reversible = (r, u) => {
    const ans = r.reversible; const editable = r.state === 'draft' && r.by === u && r.kind === 'normal';
    const mismatch = ans && r.proposal && ans !== r.proposal;
    return `<div class="panel ${ans ? '' : 'wait'}"><h3>失敗時に戻せる（はい／いいえで明記する。必須。署名の対象）</h3>
      ${r.kind === 'normal' ? `<div class="choice"><div class="q">◆ AI の答えの案: ${r.proposal === 'yes' ? 'はい' : 'いいえ'}</div><div class="small">${r.evidence?.length ? `根拠: データの移行（db/migrate/ の下はデータの移行）で、戻せない変更を含むファイルを見つけた: ${r.evidence.map((f) => `<span class="mono">${esc(f)}</span>`).join('、')}` : '根拠: gekko.yml の規則で、戻せない変更を含むファイルは見つからなかった'}</div></div>` : ''}
      <div class="row">${['yes', 'no'].map((v) => `<button class="btn small ${ans === v ? '' : 'ghost'}" data-act="setRev" data-arg="${r.id}|${v}" ${editable ? '' : 'disabled'}>${v === 'yes' ? 'はい' : 'いいえ'}</button>`).join('')}</div>
      ${mismatch ? '<div class="banner ng">✕ AI の案と答えが食い違う。承認者が根拠のファイルを確かめる</div>' : ''}</div>`;
  };

  G.views.release = (id) => {
    const r = G.view(G.find(id)); if (!r) return '<p>見つからない</p>'; const run = G.viewRunning(); // バックグラウンドで動く項目は、取得した時点の値
    const u = S.role; let body = '';
    if (r.kind === 'rollback') body += `<div class="panel">${P.kv([['戻す先', `${r.to}（スナップショット <span class="mono">${G.short(r.commit)}</span>、${G.find(r.to).sigs.approve ? '提出と承認の 2 人の署名を経ている' : ''}）`], ['戻す先から今まで', (r.path ?? G.rollbackPath(r.to)).map((x) => `${x.id}: ${x.reversible === 'yes' ? 'はい' : 'いいえ'}`).join('、') || 'なし']])}</div>`;
    if (r.needApproval) body += `<div class="banner ng">1 人では戻せない: 戻す先から今までに「失敗時に戻せる: いいえ」のリリースがある。通常の提出と承認が要る</div>`;
    if (r.kind === 'normal') body += `<div class="panel ai">${P.kv([['リリースするスナップショット', `main の先頭 <span class="mono">${G.short(r.commit)}</span>（AI の推奨: 採用済みの結果をすべて含む最新のスナップショット）`], ['変更点', `${r.summary.length} 件。中身は「リリースの要約」と「差分」のタブにある`]])}</div>`;
    if (r.kind === 'import') body += `<div class="panel">${P.kv([['取り込むバージョン', `<span class="mono">${G.short(r.commit)}</span>（gekko の外でデプロイされた）`]])}</div>`;
    if (r.kind === 'normal') body += reversible(r, u);
    if (r.kind === 'normal' || r.needApproval) body += P.askPanel(r); // 承認が要るリリースには、承認者が AI に尋ねる欄を置く
    if (r.state === 'draft' && (r.kind !== 'rollback' || r.needApproval)) {
      if (r.by === u) body += `<div class="row">${P.btn('submitRelease', '提出する', { arg: r.id, cls: 'seal', dis: r.kind === 'normal' && !r.reversible, title: '空欄のままでは提出できない' })}</div>`;
    }
    if (r.state === 'submitted') { body += `<div class="panel wait">◆ 承認を待っている。${P.signed(r.sigs.submit, '提出')}</div>`; if (G.can(u, 'appr')) body += `<div class="row">${P.btn('approveRelease', '承認する', { arg: r.id, cls: 'seal' })}</div>`; }
    if (r.pipe.length) body += `<h3>パイプライン（デプロイと戻しは gekko.yml の手順どおり。AI は間に入らない）</h3>${P.pipe(r)}`;
    if (r.report) body += `<p class="small muted">デプロイの結果と AI の報告は、「結果の報告」のタブにある。</p>`;
    const done = S.releases.map(G.view).filter((x) => x.state === 'done' && x.kind === 'normal' && x.id !== run.release);
    const rb = run.release === r.id && r.state === 'done' && G.can(u, 'dev') && done.length;
    if (rb) body += `<div class="panel"><h3>以前にリリースしたスナップショットへ戻す</h3>${done.map((x) => `<div class="row">${x.id}（${x.reversible === 'yes' ? 'はい' : 'いいえ'}）${P.btn('rollback', `${x.id} に戻す`, { arg: x.id, cls: 'ghost small' })}<span class="small muted">${G.rollbackAlone(x.id) ? '1 人の署名で戻せる' : '提出と承認が要る'}</span></div>`).join('')}</div>`;
    // 右の文書の領域: リリースの要約、差分（通常のリリース）、結果の報告（デプロイの後）
    const docs = G.docs(r);
    const tabs = [docs[0], ...(r.kind === 'normal' ? [{ k: 'diff', title: '差分', html: P.diffs(G.releaseCommits(r), `${r.since} のスナップショットからの差分`) || '<p class="small muted">差分はない</p>' }] : []), ...docs.slice(1)];
    return `<div class="head"><span class="kind">リリースチケット</span><h1>${r.id} ${r.kind === 'rollback' ? `${r.to} のスナップショットに戻す` : r.kind === 'import' ? '外でデプロイされたバージョンの取り込み' : `スナップショット ${G.short(r.commit)} のリリース`}</h1>${P.mstate(r)}${run.release === r.id ? P.tag('▶ 動いている', 'ok') : ''}</div>${P.fetchBar()}
      ${P.split(`${body}<div class="panel"><h3>署名</h3>${r.sigs.rollback ? `<div>${P.signed(r.sigs.rollback, '1 人で戻す')}</div>` : `<div>${P.signed(r.sigs.submit, '提出')}</div><div>${P.signed(r.sigs.approve, '承認')}</div>`}</div><div class="panel"><h3>リリースの履歴</h3>${S.releases.map(G.view).filter((x) => x.state === 'done').map((x) => `<div>${P.link(x.id)} <span class="mono">${G.short(x.commit)}</span> 戻せる: ${x.reversible === 'yes' ? 'はい' : x.reversible === 'no' ? 'いいえ' : '—'}${run.release === x.id ? ' ▶' : ''}</div>`).join('')}</div>${P.hist(r)}`, r, tabs, r.report && ['done', 'failed'].includes(r.state) ? 'result' : 'summary')}`;
  };

  Object.assign(G.acts, {
    setRev: (a) => { const [id, v] = a.split('|'); G.setReversible(id, v); },
    submitRelease: (id) => { const r = G.find(id); if (r.kind !== 'normal') { r.reversible = r.reversible ?? 'yes'; } G.submitRelease(id); },
    approveRelease: (id) => G.approveRelease(id),
    rollback: (id) => G.rollback(id),
  });
})(window.G);
