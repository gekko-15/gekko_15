// 画面 4〜6: 作業チケット（計画、実行中、レビュー待ち、引き継ぎ）。決まり B、C、E
(function (G) {
  const { esc } = G; const S = G.state; const P = G.p;
  const STOP = { done: ['達成の基準', 'ok'], cutoff: ['打ち切りの基準', 'ng'], interrupt: ['中断', 'wait'] };

  const plan = (w, ro) => P.kv([
    ['目的', esc(w.plan.purpose), ro], ['目標', esc(w.plan.goal), ro],
    ['達成の基準', `<ol class="plain">${w.plan.done.map((d, i) => `<li ${w.warn && w.warn.idx === i ? 'class="sys ng"' : ''}>${esc(d)}${w.warn && w.warn.idx === i ? ' ◆ AI の指摘' : ''}</li>`).join('')}</ol>`, ro],
    ['打ち切りの基準', `費用の見積もり $${w.plan.cutoff.cost}（例） / 経過 ${w.plan.cutoff.time} 分 / 往復 ${w.plan.cutoff.rounds} 回 <span class="small muted">判定は AI の外。上限 $${G.LIMIT.cost}、${G.LIMIT.time} 分、${G.LIMIT.rounds} 回</span>`],
    ['手順', `<ol class="plain">${w.plan.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>`],
    ['出発点', `コミット <span class="mono">${G.short(w.plan.start.commit)}</span>（系列「${esc(G.series(w.series).name)}」の${G.series(w.series).adopted.length ? '最後の採用' : '出発点 = main の先頭'}）、エージェント ${esc(w.plan.start.agent)}${w.from ? `、引き継ぐ差分 <span class="mono">${G.short(w.from.diff)}</span>（${P.link(w.from.work)} から）` : ''}`],
    ['束ねた変更チケット', w.changes.length ? w.changes.map(P.link).join('、') : (w.basis ? `なし（根拠: ${P.link(w.basis)}）` : 'なし')],
  ]);

  const meters = (w) => {
    const c = w.plan.cutoff; const m = w.meter;
    const one = (k, v, max, unit, src) => `<div class="meter ${v > max ? 'over' : ''}">${k} ${unit === '$' ? '$' + v : v + unit} / ${unit === '$' ? '$' + max : max + unit}<div class="bar"><i style="width:${Math.min(100, (v / max) * 100)}%"></i></div><div class="src">${src}</div></div>`;
    return `<div class="meters">${one('費用の見積もり', m.cost, c.cost, '$', 'SDK のログから、AI の外の見張り役が読む')}${one('経過', m.time, c.time, ' 分', 'AI の外の時計')}${one('往復', m.rounds, c.rounds, ' 回', 'AI の外で数える')}</div>`;
  };
  const log = (w) => `<div class="log">${w.log.map((l) => `<div class="l ${l.who} ${l.res ?? ''}"><span class="at">${esc(l.at)}</span><span class="w">${{ make: '作る AI', check: '確かめる AI', tool: 'MCP サーバー', ext: 'ビルド環境', watch: '見張り役' }[l.who]}</span><span class="t">${esc(l.text)}</span></div>`).join('') || '<span class="muted small">まだ動いていない</span>'}</div>`;

  const flow = (w) => {
    const st = w.state; const order = ['draft', 'submitted', 'running', 'review', 'adopted'];
    const i = order.indexOf(st === 'approved' ? 'running' : ['discarded', 'inherited'].includes(st) ? 'adopted' : st);
    const names = w.kind === 'cont' ? ['引き継ぎの署名', '—', 'AI の作業', 'レビュー', '採用'] : ['計画', '承認', 'AI の作業', 'レビュー', '採用'];
    return P.steps(names.map((n, k) => [n, k < i ? 'done' : k === i ? (st === 'running' ? 'run' : st === 'adopted' ? 'done' : 'human') : '']));
  };

  const contForm = (w) => {
    const c = S.cont; const j = c.judged;
    return `<div class="panel wait"><h2>引き継ぐ（目的を変えずに続ける）</h2>
      <p class="small muted">目的、目標、達成の基準は元の承認から写し、読むだけにする。直せるのは手順と引き継ぎのメモだけ。範囲内なら、承認者を待たずに開発者の署名だけで続く。</p>
      ${P.kv([['目的', esc(w.plan.purpose), true], ['目標', esc(w.plan.goal), true], ['達成の基準', w.plan.done.map(esc).join(' / '), true], ['打ち切りの基準の残り', `費用 $${(w.plan.cutoff.cost - w.meter.cost).toFixed(1)}、往復 ${w.plan.cutoff.rounds - w.meter.rounds} 回`, true]])}
      <div class="field"><label>足す手順</label><input value="${esc(c.add)}" data-change="contAdd"></div>
      <div class="field"><label>引き継ぎのメモ</label><input value="${esc(c.memo)}" data-change="contMemo"></div>
      ${j ? `<div class="choice"><div class="q">◆ AI の判定: 手順は目的の範囲内か</div><div>${esc(j.text)}</div></div>` : '<div class="typing">◌ AI が手順を読み、目的の範囲内かを判定している</div>'}
      <h3>システムの確認</h3>${P.sys(G.contSys(w))}
      <div class="row" style="margin-top:10px">${P.btn('signCont', '署名して続ける', { cls: 'seal', dis: !j })}${P.btn('changePurpose', '目的を変える（提出と承認に移る）', { cls: 'ghost' })}${P.btn('cancelCont', 'やめる', { cls: 'ghost' })}</div></div>`;
  };

  G.views.work = (id) => {
    const w = G.find(id); if (!w) return '<p>見つからない</p>';
    const u = S.role; const sub = w.sigs.submit && G.sig(w.sigs.submit);
    let main = '';
    if (w.state === 'draft') {
      main += w.warn ? P.choice(`AI の指摘: ${w.warn.text}`, w.warn.opts.map(([l, why, rec], k) => ({ label: l, why, rec, act: 'fixWarn', arg: `${w.id}|${k}` }))) : '';
      main += `<div class="row">${w.by === u ? P.btn('submitWork', '提出する', { arg: w.id, cls: 'seal' }) : `<span class="muted small">${esc(w.by)} が提出する</span>`}</div>`;
    }
    if (w.state === 'submitted') {
      main += `<div class="panel wait">◆ 承認者の承認を待っている。${P.signed(w.sigs.submit, '提出')}</div>`;
      main += G.can(u, 'appr') ? `<div class="row">${P.btn('approveWork', '承認する', { arg: w.id, cls: 'seal' })} <span class="small muted">承認の署名が、全自動の作業を始める唯一のきっかけ</span></div>` : `<p class="small muted">${esc(u)} は承認者ではないので、承認のボタンは出ない。</p>`;
    }
    if (['running', 'approved'].includes(w.state)) {
      main += `<div class="panel ai"><h3>◌ AI が作業中（画面はログを読んで見せるだけ。閉じても作業は続く）</h3>${meters(w)}${log(w)}</div>`;
      main += G.canInterrupt(w, u) ? `<div class="row">${P.btn('interrupt', '中断する', { arg: w.id, cls: 'ng' })}<span class="small muted">中身に口を出す手段はなく、止める手段だけがある</span></div>` : '';
    }
    if (['review', 'adopted', 'discarded', 'inherited'].includes(w.state) && w.stop) {
      const [k, cls] = STOP[w.stop.kind];
      main += `<div class="banner ${cls}">止まった理由: ${k} ── ${esc(w.stop.text)}</div>`;
      main += `<div class="cols2"><div><h3>差分</h3>${P.diff(w.result.files, w.result.lines)}</div><div><h3>証拠</h3>${P.kv([['テストの結果', `${esc(w.result.tests)}（AI の外のビルド環境）`], ['AI の達成の判定', w.stop.kind === 'done' ? w.plan.done.map((d) => `✓ ${esc(d)}`).join('<br>') : '判定していない'], ['残りの打ち切りの基準', `費用 $${(w.plan.cutoff.cost - w.meter.cost).toFixed(1)}、往復 ${w.plan.cutoff.rounds - w.meter.rounds} 回`]])}</div></div>`;
      main += `<details><summary class="small">作業のログ</summary>${meters(w)}${log(w)}</details>`;
      if (w.state === 'review' && w.by === u && !S.cont) main += `<div class="row" style="margin-top:12px">${P.btn('adopt', '採用する', { arg: w.id, cls: 'seal', dis: w.result.partial && w.stop.kind !== 'done', title: '途中の結果は採用できない（モックの決め）' })}${P.btn('startCont', '引き継ぐ', { arg: w.id, cls: 'ghost' })}${P.btn('discard', '捨てる', { arg: w.id, cls: 'ghost' })}<span class="small muted">どれを選ぶときも、AI に相談できる</span></div>`;
      if (S.cont?.from === w.id) main += contForm(w);
      if (w.state === 'review' && w.by !== u) main += `<p class="small muted">${esc(w.by)} のレビュー待ち</p>`;
    }
    if (w.state === 'adopted' && w.kind === 'revert') { const e = S.externals.find((x) => x.work === w.id); if (e && e.state === 'reverting') main += `<div class="row">${P.btn('mkRevertMerge', '打ち消しのマージチケットを起こす', { arg: e.id, cls: 'ghost' })}</div>`; }
    return `<div class="head"><span class="kind">作業チケット</span><h1>${w.id} ${esc(w.title)}</h1>${P.wstate(w)}${w.kind === 'cont' ? P.tag('範囲内の引き継ぎ', 'seal') : ''}${w.kind === 'fix' ? P.tag(`失敗を直す（根拠 ${w.basis}）`, 'wait') : ''}</div>
      ${flow(w)}
      <div class="cols"><div>${main}<div class="panel ai"><h3>計画（項目に分けて持つ）</h3>${plan(w, w.state !== 'draft' || w.kind === 'cont')}</div></div>
      <div><div class="panel"><h3>署名</h3>${w.kind === 'cont' ? `<div>${P.signed(w.approvedBy, '元の承認')}</div><div>${P.signed(w.sigs.cont, '範囲内の引き継ぎ')}</div>` : `<div>${P.signed(w.sigs.submit, '提出')}</div><div>${P.signed(w.sigs.approve, '承認')}</div>`}${w.sigs.interrupt ? `<div>${P.signed(w.sigs.interrupt, '中断')}</div>` : ''}<div>${P.signed(w.sigs.adopt, '採用')}</div>${sub && w.state === 'submitted' && sub.by === u ? '<p class="small muted">提出した人は、このチケットを承認できない。</p>' : ''}</div>${P.hist(w)}</div></div>`;
  };

  G.views.series = () => `<div class="head"><h1>作業の系列</h1><span class="small muted">ブランチは見せず、系列ごとの採用済みの結果を並べる。後の結果は前の結果の上に作られる</span></div>
    ${S.series.map((s) => `<div class="panel ${s.abandoned ? '' : 'ok'}"><div class="head"><h2 style="margin:0">${esc(s.name)}</h2><span class="small muted">${esc(s.by)}</span>${s.abandoned ? P.tag(`放棄（${esc(s.abandoned.reason)}）`) : ''}</div>
      <table class="t"><tr><th>採用済みの結果</th><th>作業</th><th>状態</th></tr>${s.adopted.map((c) => { const cm = S.commits[c]; return `<tr><td class="mono">${G.short(c)}</td><td>${P.link(cm.from.id)} ${esc(cm.msg)}</td><td>${cm.lost ? P.tag('✕ 失われた', 'ng') : S.main.includes(c) ? P.tag('✓ main にある', 'ok') : P.tag('マージ待ち', 'wait')}</td></tr>`; }).join('') || '<tr><td colspan="3" class="muted">まだない</td></tr>'}</table>
      ${S.works.filter((w) => w.series === s.id && ['draft', 'submitted', 'running', 'review', 'approved'].includes(w.state)).map((w) => `<div class="small">進行中: ${P.link(w.id)} ${P.wstate(w)}</div>`).join('')}
      ${!s.abandoned && s.by === S.role ? P.btn('abandon', '系列を放棄する', { arg: s.id, cls: 'ghost small' }) : ''}</div>`).join('')}`;

  Object.assign(G.acts, {
    fixWarn: (a) => { const [id, k] = a.split('|'); G.fixWarn(id, +k); },
    submitWork: (id) => G.submitWork(id),
    approveWork: (id) => G.approveWork(id),
    interrupt: (id) => G.interrupt(id),
    adopt: (id) => G.adopt(id),
    discard: (id) => G.discard(id),
    startCont: (id) => G.startCont(id),
    signCont: () => G.signCont(),
    changePurpose: () => G.changePurpose(),
    cancelCont: () => { S.cont = null; },
    abandon: (id) => G.abandon(id),
    mkRevertMerge: (id) => G.mkRevertMerge(id),
  });
  Object.assign(G.changes, { contAdd: (v) => { S.cont.add = v; }, contMemo: (v) => { S.cont.memo = v; } });
})(window.G);
