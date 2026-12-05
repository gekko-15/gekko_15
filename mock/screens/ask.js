// マージチケットとリリースチケットの共通の部品: 差分（アプリの中で見せ、GitHub へのリンクを添える）と、AI に尋ねる欄（決まり A）
(function (G) {
  const { esc } = G; const S = G.state; const P = G.p;

  // コミットが触るファイル。採用の結果か、外の変更から引く
  G.commitFiles = (c) => {
    const cm = S.commits[c]; if (!cm) return { files: [], lines: 0 };
    const o = cm.from?.id ? G.find(cm.from.id) : null;
    if (o?.result) return { files: o.result.files, lines: o.result.lines };
    const e = S.externals.find((x) => x.commit === c);
    if (e) return { files: e.files ?? [], lines: e.lines ?? 12 };
    return { files: [], lines: 0 };
  };
  const from = (c) => { const cm = S.commits[c]; return cm.from.kind === 'adopt' ? `${P.link(cm.from.id)} の採用` : cm.from.kind === 'direct' ? 'main に直接入った' : '外から取り込み'; };

  // 差分の一覧。コミットごとに畳む。リンクはコミットの番号で指すので、後から中身は変わらない
  G.p.diffs = (commits, title) => commits.length ? `<div class="panel"><h3>${esc(title)}</h3>
    <p class="small muted">署名するのは、ここに出した中身のハッシュ。GitHub のリンクは参考（コミットの番号で指す）</p>
    ${commits.map((c) => { const d = G.commitFiles(c); return P.det(`diff:${c}`, `<span class="mono">${G.short(c)}</span> ${from(c)} ${esc(S.commits[c].msg)} <span class="small muted">${d.files.length} ファイル、${d.lines} 行</span>
      <a href="#" class="small" data-act="ghLink" data-arg="${c}">GitHub で見る ↗</a>`, P.diff(d.files, d.lines), false, 'cdiff'); }).join('')}</div>` : '';

  // リリースの差分: 前のリリースのスナップショットから、このスナップショットまでのコミット（マージのコミットは除く）
  G.releaseCommits = (r) => {
    if (r.kind !== 'normal' || !r.since) return [];
    const a = S.main.indexOf(G.find(r.since).commit); const b = S.main.indexOf(r.commit);
    return S.main.slice(a + 1, b + 1).filter((c) => S.commits[c].from.kind !== 'merge');
  };

  // AI に尋ねる。答えは、選択肢でなく、推奨と根拠で返す（決まり A）。質問と答えはチケットの記録に残す
  const overlap = (cs) => {
    const seen = new Map(); const hit = [];
    for (const c of cs) for (const f of G.commitFiles(c).files) { if (seen.has(f) && seen.get(f) !== c) hit.push([f, seen.get(f), c]); else seen.set(f, c); }
    return hit;
  };
  const who = (c) => S.commits[c].from.id ?? G.short(c);
  const Q = {
    merge: [
      { k: 'conflict', q: 'このマージで、ほかの作業とぶつかるものは？', a: (m) => {
        const cs = m.commits ?? G.mergeCommits(m); const inMain = S.main.filter((c) => S.commits[c].from.kind === 'adopt');
        const hit = overlap([...inMain.slice(-3), ...cs]).filter(([, a, b]) => cs.includes(a) || cs.includes(b));
        return hit.length
          ? { rec: '分けてマージするか、直す作業を先に入れる', why: `同じファイルを触る組み合わせがある: ${hit.map(([f, a, b]) => `${who(a)} と ${who(b)}（${f}）`).join('、')}` }
          : { rec: 'このまま承認してよい', why: `入れる ${cs.length} 件と、main の最近の採用の、触るファイルに重なりはない（${[...new Set(cs.flatMap((c) => G.commitFiles(c).files))].length} ファイルを照らした）` };
      } },
      { k: 'outside', q: '計画の承認を経ていないものは含まれるか？', a: (m) => {
        const cs = m.commits ?? G.mergeCommits(m); const ext = cs.filter((c) => S.commits[c].from.kind !== 'adopt');
        return ext.length
          ? { rec: '差分と出どころを、外の変更の画面で確かめてから承認する', why: `外から取り込んだもの ${ext.length} 件: ${ext.map((c) => `${G.short(c)}「${S.commits[c].msg}」`).join('、')}。取り込みの署名はあるが、計画の承認は経ていない` }
          : { rec: 'このまま承認してよい', why: `入れる ${cs.length} 件は、すべて作業チケットの採用で、計画の承認の署名がある` };
      } },
      { k: 'tests', q: '各結果のテストは通っているか？', a: (m) => {
        const cs = m.commits ?? G.mergeCommits(m);
        return { rec: 'マージのパイプラインでも、まとめてテストを走らせる', why: cs.map((c) => { const o = G.find(S.commits[c].from.id ?? ''); return `${who(c)}: ${o?.result?.tests ?? '外から取り込み（テストの結果は外の変更の画面）'}`; }).join('。') };
      } },
    ],
    release: [
      { k: 'risk', q: 'このリリースの危ないところは？', a: (r) => r.evidence?.length
        ? { rec: '承認するなら、利用の少ない時間に出し、戻すときは承認が要ると心得ておく', why: `データの移行（${r.evidence.join('、')}）を含む。移行の後は、前のスナップショットに戻しても足した列が残る。ほかの変更は画面と API だけ` }
        : { rec: 'このまま承認してよい', why: `変更は画面と API だけで、データの移行を含まない。失敗しても、パイプラインが前のバージョンに戻す` } },
      { k: 'irrev', q: '戻せない変更はどれか？', a: (r) => r.evidence?.length
        ? { rec: '「失敗時に戻せる: いいえ」が正しい', why: `設定ファイルの規則（db/migrate/ の下はデータの移行）で、${r.evidence.join('、')} を見つけた。答えは「${r.reversible === 'no' ? 'いいえ' : r.reversible === 'yes' ? 'はい' : '未回答'}」` }
        : { rec: '「失敗時に戻せる: はい」が正しい', why: '設定ファイルの規則に当たるファイルはない' } },
      { k: 'fail', q: 'デプロイが失敗したら、どうなるか？', a: (r) => ({ rec: '承認の判断は変えなくてよい', why: `パイプラインが、前のリリース（${r.since}）のバージョンに自動で戻す。${r.evidence?.length ? '移行のステップより前で失敗すれば、データは変わらない。移行の後で失敗すれば、足した列は残る' : 'データの移行がないので、戻しても何も残らない'}` }) },
    ],
  };
  // 作業チケットの計画への質問（承認者が「この計画の危ないところは何か」と尋ねる。決まり A）
  const W0 = () => G.find('W-0');
  Q.work = [
    { k: 'risk', q: 'この計画の危ないところは？', a: (w) => {
      const mig = w.plan.steps.find((x) => x.includes('移行'));
      return mig
        ? { rec: '承認してよい。ただし、この作業をリリースするとき「失敗時に戻せる: いいえ」になる', why: `手順「${mig}」はデータの移行で、戻しても足した列が残る。ほかの手順は画面と API だけ` }
        : { rec: '承認してよい', why: `手順は画面と API だけで、データの移行を含まない（${w.plan.steps.length} 手順を読んだ）` };
    } },
    { k: 'scope', q: '手順に、目的の外の作業はないか？', a: (w) => ({ rec: '目的の外の作業はない', why: `手順 ${w.plan.steps.length} つは、どれも目的「${w.plan.purpose}」のどれかの文に対応する。対象の変更チケット（${w.changes.join('、') || 'なし'}）の外のファイルは触らない見込み` }) },
    { k: 'cutoff', q: '打ち切りの基準は、作業の大きさに見合うか？', a: (w) => {
      const b = W0().meter; const c = w.plan.cutoff; const r = (c.cost / b.cost).toFixed(1);
      return { rec: c.cost <= b.cost * 2.5 ? '見合う' : '大きすぎる。下げてから承認する', why: `似た大きさの W-0 は、ターン ${b.rounds} 回、費用の見積もり $${b.cost} で済んだ。この計画は $${c.cost}、ターン ${c.rounds} 回で、W-0 の ${r} 倍。システム全体の上限（$${G.LIMIT.cost}）の内` };
    } },
  ];
  // 戻すリリース（1 人では戻せず、承認が要るもの）への質問
  Q.rollback = [
    { k: 'remain', q: '戻すと、何が残るか？', a: (r) => {
      const no = (r.path ?? []).filter((x) => x.reversible !== 'yes').map((x) => x.id);
      return no.length
        ? { rec: '承認して戻してよい。ただし、データの移行で足した列はデータベースに残る', why: `${no.join('、')} が「失敗時に戻せる: いいえ」。${r.to} のバージョンは足した列を読まないので、戻しても動く。もう一度出すときは、列が残っている前提で移行を書き直す` }
        : { rec: '承認して戻してよい', why: `${r.to} から今までは、すべて「失敗時に戻せる: はい」。戻しても何も残らない` };
    } },
  ];
  G.ASKQ = Q; // 文書（マージの内容）も、同じ分析を使う
  const kindOf = (o) => (o.kind === 'rollback' ? 'rollback' : ({ M: 'merge', R: 'release', W: 'work' })[o.id[0]]);

  // 台本の質問: 会話の画面と同じく、決まった文を入力欄に出し、「送る」で尋ねる。答えは、その時点の中身から作る
  const qf = (kind, k) => (o) => Q[kind].find((y) => y.k === k).a(o);
  const SAY = {
    'W-1': [{ say: '手順にデータの移行がありますね。リリースの後で不具合が出たら、元に戻せますか？', a: (w) => {
      const mig = w.plan.steps.find((x) => x.includes('移行'));
      return { rec: '承認してよい。ただし、戻すには承認が要ると心得ておく', why: `手順「${mig}」で列を足す。リリースでは「失敗時に戻せる: いいえ」になり、前のスナップショットに戻しても足した列は残る。夜の戻しは 1 人ではできず、承認者の署名が要る（決まり）。ほかの手順は画面と API だけで、戻せる` };
    } }],
    'M-1': [{ say: '同じ一覧の画面を触る作業が重なっていそうですが、ぶつかりませんか？', a: qf('merge', 'conflict') }],
    'R-2': [{ say: 'このリリースで一番危ないところはどこですか？ 夜に出しても大丈夫？', a: qf('release', 'risk') }],
  };
  const sayOf = (o) => SAY[o.id]?.[o.askPos ?? 0];
  const answerText = (a) => `推奨: ${a.rec}。根拠: ${a.why}`;

  // チケットの中の会話。新しいものを一番下に出す。下の「よく尋ねること」は、近道のボタン
  G.p.askPanel = (o) => {
    const qs = Q[kindOf(o)]; const asked = o.qa ?? []; const wait = asked.some((x) => !x.a); const t = sayOf(o);
    const msgs = asked.map((x) => `${P.msgs([{ me: true, text: x.q }], x.by ?? S.role)}${x.a ? P.msgs([{ me: false, text: answerText(x.a) }], x.by ?? S.role) : '<div class="typing">◌ AI が調べている</div>'}`).join('');
    return `<div class="panel ai"><h3>◆ AI に尋ねる</h3><p class="small muted">AI が今の中身を調べて、推奨と根拠で答える。質問と答えはチケットの記録に残る</p>
      ${asked.length ? `<div class="chatbox plan" data-key="ask:${o.id}" data-n="${asked.length}:${asked.filter((x) => x.a).length}"><div class="chat">${msgs}</div></div>` : ''}
      <div class="asks-q"><span class="small muted">よく尋ねること:</span> ${qs.map((x) => `<button class="btn small ghost" data-act="askTicket" data-arg="${o.id}|${x.k}" ${wait ? 'disabled' : ''}>${esc(x.q)}</button>`).join('')}</div>
      <div class="composer"><div class="text">${t ? esc(t.say) : SAY[o.id] ? '（台本の質問は終わり。上の「よく尋ねること」は押せる）' : '（このチケットに台本の質問はない。上の「よく尋ねること」は押せる）'}</div>${P.btn('askSay', '送る', { arg: o.id, dis: !t || wait })}</div></div>`;
  };

  const ask = (o, k, q, fn) => {
    const by = S.role; const item = { k, q, a: null, by }; (o.qa ??= []).push(item);
    G.later(900, () => { item.a = fn(o); item.n = S.ledger.length; /* 答えた時点の署名の数（承認より前に尋ねたかを、自己テストが確かめる） */ (o.hist ??= []).push({ at: G.clock(), who: by, text: `AI に尋ねた「${q}」。推奨: ${item.a.rec}` }); });
  };
  Object.assign(G.acts, {
    askTicket: (a) => {
      const [id, k] = a.split('|'); const o = G.find(id); const x = Q[kindOf(o)].find((y) => y.k === k);
      ask(o, k, x.q, x.a);
    },
    askSay: (id) => { const o = G.find(id); const t = sayOf(o); if (!t) return; o.askPos = (o.askPos ?? 0) + 1; ask(o, 'say', t.say, t.a); },
    ghLink: () => { G.toast('モックでは GitHub を開かない。本物では、コミットの番号で GitHub の差分の画面を開く'); },
  });
})(window.G);
