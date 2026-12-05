// 台本の欄: 次の 1 手を示し、「代わりに押す」で進め、分岐を途中から始める。自己試験もここで回す
(function (G) {
  const { esc } = G; const S = G.state; const P = G.p;
  const RT = { talk: '会話', tickets: 'チケット', work: '作業チケット', merge: 'マージチケット', release: 'リリースチケット', external: '外の変更', audit: '監査', series: '作業の系列' };
  const sc = () => G.SCENES[S.guide.scene];
  const step = () => sc().steps[S.guide.step];

  // 済んだ手を飛ばして、次の手へ進める
  G.advance = () => { const s = sc(); while (S.guide.step < s.steps.length && s.steps[S.guide.step][7]()) S.guide.step++; };

  // 1 手を代わりに行う。待ちの手は早送りする
  G.runStep = () => {
    const s = step(); if (!s) return false;
    const [, who, route, arg, , act, aarg] = s;
    G.auto = true;
    try {
      G.flush(); S.role = who; S.route = route; S.arg = arg;
      if (act) { if (!G.acts[act]) throw new Error('操作がない: ' + act); G.acts[act](typeof aarg === 'function' ? aarg() : aarg); }
      if (!s[7]()) G.flush(); // 済んでいなければ（AI の返事などを）早送りする。済んでいれば、動き始めた作業はそのまま流す
    } finally { G.auto = false; }
    if (S.modal) S.modal = null;
    const ok = s[7](); G.advance(); return ok;
  };

  // 次の手のボタンを、人と同じに押す（署名のダイアログは開いたまま）。画像で確かめるときに使う
  G.pressStep = () => { const s = step(); if (!s || !s[5]) return; S.role = s[1]; S.route = s[2]; S.arg = s[3]; G.acts[s[5]](typeof s[6] === 'function' ? s[6]() : s[6]); };

  // 場面を始める: 本線を途中まで早送りしてから、分岐の手へ
  G.startScene = (id) => {
    G.reset(); const target = G.SCENES[id];
    target.setup?.();
    S.guide.scene = 'main'; S.guide.step = 0;
    while (S.guide.step < target.from) { const i = S.guide.step; if (!G.runStep()) throw new Error(`本線の ${i + 1} 手目が済まなかった`); }
    target.after?.();
    S.guide.scene = id; S.guide.step = 0; G.advance();
    const s = step(); if (s) { S.role = s[1]; S.route = s[2]; S.arg = s[3]; }
    S.toast = null;
  };

  G.markCue = () => {
    const s = step(); if (!s || !s[5] || s[1] !== S.role) return;
    const a = typeof s[6] === 'function' ? s[6]() : s[6];
    document.querySelectorAll(`[data-act="${s[5]}"]`).forEach((el) => { if ((el.dataset.arg ?? '') === String(a)) el.classList.add('cue'); });
  };

  G.renderGuide = () => {
    const c = sc(); const s = step();
    const cur = s ? `<div class="cur"><div class="sc">${esc(c.title)} ・ 場面 ${s[0]}「${esc(c.names[s[0]])}」 ・ ${S.guide.step + 1}/${c.steps.length}</div>
        <div class="do">${esc(s[4])}</div>
        <div class="where">${P.who(s[1])} で、${RT[s[2]]}${s[3] ? ` ${esc(s[3])}` : ''}${s[1] !== S.role ? ' <span class="sys ng">← ユーザーを切り替える</span>' : ''}</div>
        <div class="row" style="margin-top:8px">${P.btn('gRun', s[5] ? '代わりに押す' : '早送りする', { cls: 'small' })}${P.btn('gGo', 'この画面へ', { cls: 'ghost small' })}</div></div>`
      : `<div class="cur end"><div class="do">✓ この場面は最後まで通った</div>${c.check ? P.sys(c.check()) : ''}</div>`;
    const steps = Object.entries(c.names).map(([n, t]) => { const idx = c.steps.map((x, i) => [x, i]).filter(([x]) => String(x[0]) === n); const done = idx.every(([, i]) => i < S.guide.step); const on = s && String(s[0]) === n; return `<li class="${done ? 'done' : ''} ${on ? 'on' : ''}"><span class="n">${n}</span><span class="t">${esc(t)}</span><span class="small muted">${idx.filter(([, i]) => i < S.guide.step).length}/${idx.length}</span></li>`; }).join('');
    const list = Object.entries(G.SCENES).map(([k, v]) => `<li class="${S.guide.scene === k ? 'on' : ''}"><span class="n">${k === 'main' ? '本' : k}</span><span class="t">${esc(v.title.replace(/^B\d+ /, ''))}</span>${P.btn('gStart', '始める', { arg: k, cls: 'ghost small' })}</li>`).join('');
    return `<h2>台本</h2>${cur}<h3>この場面の流れ</h3><ul class="scenes">${steps}</ul><h3>場面を選んで始める</h3><ul class="scenes">${list}</ul>
      <p class="small muted">人が実際のボタンを押して進める。黄色の枠が次に押すボタン。AI の返事、作業のログ、パイプラインは自動で流れる。</p>`;
  };

  Object.assign(G.acts, {
    gRun: () => { G.runStep(); },
    gGo: () => { const s = step(); if (s) { S.role = s[1]; S.route = s[2]; S.arg = s[3]; } },
    gStart: (k) => { G.startScene(k); },
  });

  // 自己試験: ?autorun=main（または B1〜B10、all）で、場面を最後まで代わりに押し、結果を #selftest に書く
  G.selftest = (which) => {
    const ids = which === 'all' ? Object.keys(G.SCENES) : [which];
    const out = []; let bad = 0;
    for (const id of ids) {
      try {
        G.startScene(id); let n = 0;
        while (step()) { const s = step(); if (!G.runStep()) throw new Error(`${S.guide.step + 1} 手目「${s[4]}」が済まなかった`); if (++n > 200) throw new Error('終わらない'); }
        const ck = G.SCENES[id].check?.() ?? [];
        ck.forEach(([l, ok]) => { if (!ok) bad++; out.push(`${ok ? 'OK' : 'NG'} ${id}: ${l}`); });
        out.push(`OK ${id}: 最後まで通った（署名 ${S.ledger.length} 件）`);
      } catch (e) { bad++; out.push(`NG ${id}: ${e.message}`); }
    }
    out.unshift(bad ? `FAIL ${bad}` : 'PASS');
    return out.join('\n');
  };
})(window.G);
