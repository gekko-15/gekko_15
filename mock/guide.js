// モックの操作（右下に浮かぶ欄）: シナリオを選び、主役の次の 1 ステップを示し、「代わりに押す」で進める。
// ほかの人のステップは自動で進め、通知で見せる。主役の役と画面は動かさない。自己試験もここで回す
(function (G) {
  const { esc } = G; const S = G.state; const P = G.p;
  const RT = { talk: '会話', tickets: 'チケット', work: '作業チケット', merge: 'マージチケット', release: 'リリースチケット', external: '外の変更', audit: '監査', series: '作業の系列' };
  const FLOW = { steps: null, person: null }; // 始まりより前を早送りするときの、全体の流れ（主役なし）
  const sc = () => (S.guide.scene === '_flow' ? { ...FLOW, steps: G.FLOW } : G.SCENES[S.guide.scene]);
  const step = () => sc().steps[S.guide.step];
  const person = () => sc().person;
  const arg = (s) => (typeof s[6] === 'function' ? s[6]() : s[6]);
  // 済んだか。待つステップ（付け足しの wait）は、主役のステップなら、バックグラウンドの処理が終わった後に主役の画面が取りに行くまで済まない
  const done = (s) => s[7]() && (!s[8]?.wait || s[1] !== person() || G.fresh(s[1], s[8].wait));
  let replaying = false; let pending = null; let acted = new WeakSet(); // 自動で行ったステップ（AI の返事を待つ間に、もう一度押さない）

  // ほかの人のステップが済んだら、通知を出す（主役のステップ、早送りの間は出さない）
  const notify = (s) => {
    if (replaying || !person() || s[1] === person() || !s[8]?.note) return;
    S.notes.unshift({ at: G.clock(), text: s[8].note }); S.toast = { text: s[8].note, note: true };
    const t = s[8].note; G.later(4200, () => { if (S.toast?.text === t) S.toast = null; });
    if (S.autoFetch?.[person()]) G.fetch(person()); // 自動の更新を入れていれば、通知が来たときにも取りに行く
  };
  // 済んだステップを飛ばして、次のステップへ進める。次がほかの人の手なら、少し間をおいて自動で行う
  G.advance = () => {
    const c = sc();
    const skip = (x) => x[8]?.solo && c.person && x[1] !== c.person; // 見せる相手のいないシナリオでは行わないステップ
    while (S.guide.step < c.steps.length && (done(c.steps[S.guide.step]) || skip(c.steps[S.guide.step]))) { notify(c.steps[S.guide.step]); S.guide.step++; }
    if (G.live && !replaying) autoNext();
  };

  // 1 ステップの操作を行う。ほかの人のステップは、その人の役で行ってから、主役の役と画面に戻す
  const doAct = (s) => {
    const [, who, route, a, , act] = s; const me = person(); const mine = !me || who === me;
    const keep = { route: S.route, arg: S.arg, toast: S.toast };
    S.role = who; S.route = route; S.arg = a;
    G.auto = true;
    try { if (act) { if (!G.acts[act]) throw new Error('操作がない: ' + act); G.acts[act](arg(s)); if (mine && act !== 'refresh') G.fetch(); } } // 主役の操作の結果は、API の返事で返ってくる
    finally { G.auto = false; if (!mine) { S.role = me; S.route = keep.route; S.arg = keep.arg; S.toast = keep.toast; } if (S.modal) S.modal = null; } // ほかの人のステップの画面の通知は、主役には出さない（出すのは note だけ）
  };
  const autoNext = () => {
    const s = step(); if (!s || pending === s || acted.has(s) || s[1] === person() || !s[5] || s[8]?.wait) return; // 待つステップは、時間が進めば済む
    pending = s;
    G.later(s[8]?.note ? 1500 : 600, () => { if (pending !== s) return; pending = null; if (step() === s && !done(s)) { acted.add(s); doAct(s); } G.advance(); });
  };

  // 1 ステップを代わりに行う。待ちのステップは早送りする
  G.runStep = () => {
    const s = step(); if (!s) return false;
    pending = null;
    if (s[8]?.live && (!s[5] || s[8].wait)) { let n = 0; while (!s[7]() && n++ < 2000) G.tick(100); } // 動いている作業を、条件まで進める
    else if (!s[8]?.live) G.flush(); // live のステップは、動いている作業に働きかけるので早送りしない
    if (!done(s) && !acted.has(s)) {
      if (s[1] === person() || !person()) { S.route = s[2]; S.arg = s[3]; }
      doAct(s);
      if (!done(s)) G.flush(); // 済んでいなければ（AI の返事などを）早送りする。済んでいれば、動き始めた作業はそのまま流す
    }
    if (person()) S.role = person();
    const ok = done(s); G.advance(); return ok;
  };

  // 次のステップのボタンを、人と同じに押す（署名のダイアログは開いたまま）。画像で確かめるときに使う
  G.pressStep = () => { const s = step(); if (!s || !s[5]) return; S.route = s[2]; S.arg = s[3]; G.acts[s[5]](arg(s)); };

  // シナリオを始める: 全体の流れを始まりまで黙って早送りしてから、主役のステップへ
  G.startScene = (id) => {
    G.reset(); pending = null; acted = new WeakSet(); const target = G.SCENES[id];
    replaying = true;
    try {
      target.setup?.();
      S.guide.scene = '_flow'; S.guide.step = 0;
      while (S.guide.step < target.from) { const i = S.guide.step; if (!G.runStep()) throw new Error(`全体の流れの ${i + 1} ステップ目が済まなかった`); }
      target.after?.();
      S.guide.scene = id; S.guide.step = 0; S.role = target.person; G.advance();
    } finally { replaying = false; }
    const s = step(); const go = s && s[1] === target.person && s[5] !== 'look'; S.route = go ? s[2] : 'home'; S.arg = go ? s[3] : ''; // 「開いて確かめる」ステップは、人が開くまで済ませない
    S.toast = null; S.notes = [];
    G.advance();
  };

  // 画面を開いたことを記録する（品質管理と監査の「確かめる」ステップ）
  G.markSeen = () => { S.seen[`${S.role}:${S.route}${S.arg ? '/' + S.arg : ''}`] = true; };
  G.acts.look = (k) => { S.route = k.split('/')[0]; S.arg = k.split('/')[1] ?? ''; G.markSeen(); };

  G.markCue = () => {
    const s = step(); if (!s || !s[5] || s[1] !== S.role) return;
    if (s[5] === 'look' || S.modal) return; // 署名パネルが開いている間は、欄の中で答える
    const a = arg(s);
    document.querySelectorAll(`[data-act="${s[5]}"]`).forEach((el) => { if ((el.dataset.arg ?? '') === String(a)) el.classList.add('cue'); });
  };

  // 右下に浮かぶ「モックの操作」。アプリの画面の外のもので、本物の画面にはない。既定は 1 行に畳む
  G.renderDock = () => {
    const c = sc(); const s = step(); const open = S.guide.open; const me = person();
    const who = `<span class="role">${P.who(me)}<span class="small muted">${esc(c.who)}のシナリオ</span></span>`;
    const others = s && s[1] !== me;
    const run = s ? P.btn('gRun', s[5] && !others ? '代わりに押す' : '早送りする', { cls: 'small' }) : '';
    const line = s ? `<span class="pos">${S.guide.step + 1}/${c.steps.length}</span> ${others ? `<span class="sys">◌ ${esc(s[1])} の番（自動で進む）</span> ` : ''}${esc(others && s[8]?.wait ? s[4].split('。「最新にする」')[0] : s[4])}` : '<span class="sys ok">✓ このシナリオは最後まで通った</span>';
    const head = `<div class="dh"><span class="dl">モックの操作</span>${who}<span class="sp"></span>${P.btn('guide', open ? '畳む' : '台本を開く', { cls: 'ghost small' })}</div>
      <div class="dline">${line}</div><div class="row">${run}${s && !others ? P.btn('gGo', 'この画面へ', { cls: 'ghost small' }) : ''}</div>`;
    if (!open) return head;
    const cur = s ? `<div class="cur"><div class="sc">${esc(c.who)}: ${esc(c.title)} ・ 場面 ${s[0]}「${esc(c.names[s[0]])}」</div><div class="where">${P.who(s[1])} で、${RT[s[2]]}${s[3] ? ` ${esc(s[3])}` : ''}</div></div>`
      : `<div class="cur end">${c.check ? P.sys(c.check()) : ''}</div>`;
    const steps = Object.entries(c.names).map(([n, t]) => { const idx = c.steps.map((x, i) => [x, i]).filter(([x]) => String(x[0]) === n); const done = idx.every(([, i]) => i < S.guide.step); const on = s && String(s[0]) === n; return `<li class="${done ? 'done' : ''} ${on ? 'on' : ''}"><span class="n">${n}</span><span class="t">${esc(t)}</span><span class="small muted">${idx.filter(([, i]) => i < S.guide.step).length}/${idx.length}</span></li>`; }).join('');
    const list = G.SCENARIOS.map((p) => {
      const items = Object.entries(G.SCENES).filter(([, v]) => v.person === p.person);
      return `<li class="grp"><span class="t"><b>${esc(p.who)}</b> ${P.who(p.person)}</span></li>${items.map(([k, v], i) => `<li class="${S.guide.scene === k ? 'on' : ''}"><span class="n">${i ? '分岐' : '本'}</span><span class="t">${esc(v.title)}</span>${P.btn('gStart', '始める', { arg: k, cls: 'ghost small' })}</li>`).join('')}`;
    }).join('');
    return `${head}<div class="dbody">${cur}<h3>このシナリオの流れ</h3><ul class="scenes">${steps}</ul><h3>シナリオを選んで始める</h3><ul class="scenes">${list}</ul>
      <p class="small muted">主役のステップは、人が実際のボタンを押して進める。黄色の枠が次に押すボタン（モックだけの印）。ほかの人のステップ、AI の返事、作業のログ、パイプラインは自動で流れ、通知が出る。</p></div>`;
  };

  Object.assign(G.acts, {
    gRun: () => { G.runStep(); },
    gGo: () => { const s = step(); if (s) { S.route = s[2]; S.arg = s[3]; } },
    gStart: (k) => { G.startScene(k); },
  });

  // 自己試験: ?autorun=all（またはシナリオの名前）で、最後まで代わりに押し、結果を #selftest に書く。主役の役が変わらないことも確かめる
  G.selftest = (which) => {
    const ids = which === 'all' ? Object.keys(G.SCENES) : [which];
    const out = []; let bad = 0;
    for (const id of ids) {
      try {
        G.startScene(id); let n = 0; const me = G.SCENES[id].person;
        while (step()) {
          const s = step(); if (!G.runStep()) throw new Error(`${S.guide.step + 1} ステップ目「${s[4]}」が済まなかった`);
          if (S.role !== me) throw new Error(`「${s[4]}」の後、演じる人が ${S.role} に変わった`);
          if (++n > 200) throw new Error('終わらない');
          // 会話のまとめは、どの時点でも節ごとの上限に収まり（未決は除く）、どの行も根拠の発言を持つ
          for (const [u, c] of Object.entries(S.ctx ?? {})) for (const sec of G.CTX) {
            const rows = c.sec[sec.k];
            if (!sec.keep && rows.length > sec.cap) throw new Error(`「${s[4]}」の後、${u} のまとめの「${sec.title}」が上限 ${sec.cap} 行を超えた`);
            if (rows.some((r) => !r.src?.length)) throw new Error(`「${s[4]}」の後、${u} のまとめの「${sec.title}」に、根拠の発言のない行がある`);
          }
        }
        // どのシナリオでも、承認の署名の前に、承認した人がそのチケットについて AI に尋ねている（自分での承認の試みで断られたものは除く）
        const APPROVE = ['workApprove', 'mergeApprove', 'relApprove'];
        S.ledger.forEach((g, i) => { if (!APPROVE.includes(g.kind) || g.rejected) return; const asked = (G.find(g.target)?.qa ?? []).some((x) => x.by === g.by && x.a && x.n <= i);
          if (!asked) bad++; out.push(`${asked ? 'OK' : 'NG'} ${id}: ${g.by} は ${g.target} を承認する前に AI に尋ねた`); });
        // どのチケットの画面も、右の文書の領域のどのタブも、例外なく描ける
        const keepTab = S.docTab; const R = { C: 'change', W: 'work', M: 'merge', R: 'release' }; let drawn = 0;
        for (const o of [...S.changes, ...S.works, ...S.merges, ...S.releases]) {
          const v = G.views[R[o.id[0]]]; const html = v(o.id); drawn++;
          for (const k of [...html.matchAll(/data-act="docTab" data-arg="[^|"]+\|([^"]+)"/g)].map((m) => m[1])) { S.docTab = { [o.id]: k }; if (!v(o.id).includes('class="docbody"')) throw new Error(`${o.id} の「${k}」のタブが描けない`); drawn++; }
          S.docTab = keepTab;
        }
        out.push(`OK ${id}: チケットの画面とタブを ${drawn} 枚描けた`);
        // 作業チケットが署名したエージェントは、どれも構成のタブにある。構成のタブは、どの項目でも描ける
        const noAgent = S.works.filter((w) => w.plan?.start?.agent && !G.agent(w.plan.start.agent)).map((w) => w.id);
        if (noAgent.length) throw new Error(`${noAgent.join('、')} のエージェントのバージョンが構成のタブにない`);
        const cfgArgs = [...G.AGENTS.map((a) => a.k), 'repo', 'claude-md', 'gekko-yml', 'gekko', 'users', ''];
        for (const a of cfgArgs) if (!G.views.config(a).includes('class="docbody"') || G.views.config(a).includes('見つからない')) throw new Error(`構成のタブの「${a}」が描けない`);
        // どの人の会話の画面も描ける。開発者のシナリオでは、まとめが 1 回以上縮む
        const keepRole = S.role;
        for (const u of Object.keys(S.conv)) { S.role = u; G.views.talk(); }
        S.role = keepRole;
        if (id === 'dev') { const ok = (S.ctx?.alice?.packs ?? 0) > 0; if (!ok) bad++; out.push(`${ok ? 'OK' : 'NG'} ${id}: 会話のまとめが上限の中に縮んだ（圧縮 ${S.ctx?.alice?.packs ?? 0} 回）`); }
        const ck = G.SCENES[id].check?.() ?? [];
        ck.forEach(([l, ok]) => { if (!ok) bad++; out.push(`${ok ? 'OK' : 'NG'} ${id}: ${l}`); });
        out.push(`OK ${id}: 最後まで通った（署名 ${S.ledger.length} 件、通知 ${S.notes.length} 件）`);
      } catch (e) { bad++; out.push(`NG ${id}: ${e.message}`); }
    }
    out.unshift(bad ? `FAIL ${bad}` : 'PASS');
    return out.join('\n');
  };
})(window.G);
