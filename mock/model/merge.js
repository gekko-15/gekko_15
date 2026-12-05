// マージチケット
(function (G) {
  const { sha } = G; const S = G.state;
  const { clock, adv, nid, toast, hist, ai, addCommit, seriesHead, runPipe, lastDone } = G.u;
  // 候補: 系列ごとの、まだ main にない採用済みの結果と、取り込んだ外の変更
  G.candidates = () => {
    const out = [];
    for (const s of S.series) {
      if (s.abandoned) continue;
      const un = s.adopted.filter((c) => !S.main.includes(c) && !S.commits[c].lost);
      if (un.length) out.push({ key: s.id, name: `系列「${s.name}」（${s.by}）`, commits: un });
    }
    for (const e of S.externals) if (e.kind === 'pr' && e.state === 'imported' && !S.main.includes(e.commit)) out.push({ key: e.id, name: `外から取り込み: ${e.title}`, commits: [e.commit], ext: true });
    return out;
  };
  G.mkMerge = (user, kind = 'normal', ext = null) => {
    G.reconcile('マージチケットを作る');
    if (kind === 'normal' && G.blocked()) { toast('main に直接入った外の変更があるので、マージチケットは作れない。「外の変更」で取り込むか打ち消す', true); S.route = 'external'; S.arg = ''; return null; }
    const m = { id: nid('M'), kind, by: user, state: 'draft', picks: {}, sigs: {}, pipe: [], ext };
    if (kind === 'normal') for (const c of G.candidates()) m.picks[c.key] = c.commits.length; // AI の推奨: 達成の基準でまとまる区切りとして、各系列の最後まで
    m.why = kind === 'normal' ? 'どの結果も達成の基準を満たして採用済みで、同じファイルを触る組み合わせはない。系列ごとに最後の結果までを推奨する' : '';
    // 衝突の分岐（B5）: W-0 と、alice の系列が、同じ一覧の画面のファイルを触る
    if (kind === 'normal' && S.flags.conflict) {
      const w0 = G.find('W-0').result.commit;
      if (!S.main.includes(w0)) {
        for (const k of Object.keys(m.picks)) if (k !== 'S-0') m.picks[k] = 0;
        m.recLabel = '系列「記録の画面」だけを先に入れる（いまの選択）';
        m.why = '系列「記録の画面」の W-0 と、系列「期限切れの見える化と、期限の延長」の W-3 が、同じ web/loans/LoanList.tsx を触る。行が重なるかは、一時のマージのコミットを作るまで分からない。先に系列「記録の画面」だけを入れるのを推奨する。ぶつかったときに、直す範囲を 1 つの系列に絞れる';
      } else m.why = '先に main に入った W-0 と、同じ web/loans/LoanList.tsx を触る。ぶつかったときは、パイプラインが失敗し、main は変わらない。失敗したら、直す作業を下書きする';
    }
    S.merges.push(m); hist(m, user, kind === 'import' ? 'main に直接入った変更を取り込むマージチケットを起こした' : 'AI の下書きで起こした');
    return m;
  };
  G.mergeCommits = (m) => {
    if (m.kind === 'import') return [m.ext.commit];
    const out = [];
    for (const c of G.candidates()) { const n = m.picks[c.key] ?? 0; out.push(...c.commits.slice(0, n)); }
    return out;
  };
  G.pick = (mid, key, n) => { const m = G.find(mid); const cur = m.picks[key] ?? 0; m.picks[key] = cur === n ? n - 1 : n; };
  const mergeSys = (m, phase) => {
    const cs = G.mergeCommits(m);
    const out = [[`マージに入れるコミット ${cs.length} 件に、すべて採用か取り込みの署名がある`, cs.length > 0 && cs.every((c) => ['adopt', 'ext', 'direct'].includes(S.commits[c].from.kind))]];
    if (m.kind === 'normal') out.push(['突き合わせ: main に直接入った知らない変更がない', !G.blocked()]);
    return out;
  };
  G.submitMerge = (mid) => {
    const m = G.find(mid); const cs = G.mergeCommits(m);
    G.askSign({ kind: 'mergeSubmit', title: `${m.id} を提出する`, targetId: m.id, checklist: 'mergeSubmit', system: mergeSys(m), target: [['マージに入れるコミット', cs.map(G.short).join('、')]],
      onSign: (id) => { m.sigs.submit = id; m.commits = cs; m.state = 'submitted'; hist(m, S.role, '提出した（署名）', 'seal'); } });
  };
  G.approveMerge = (mid) => {
    const m = G.find(mid);
    G.askSign({ kind: 'mergeApprove', title: `${m.id} を承認する`, targetId: m.id, checklist: 'mergeApprove', prev: m.sigs.submit, system: [...mergeSys(m), ['中身が提出のときと同じ', true]],
      target: [['提出の署名', `${G.sig(m.sigs.submit).by}、${G.sig(m.sigs.submit).at}`], ['マージに入れるコミット', m.commits.map(G.short).join('、')]],
      onSign: (id, s) => {
        if (G.sig(m.sigs.submit).by === S.role) { s.rejected = '提出した人と同じ人の承認'; hist(m, 'システム', `${S.role} の承認の署名を受け付けなかった: 提出した人と同じ人`, 'ng'); toast(`受け付けなかった: ${m.id} を提出したのは ${S.role} なので、承認できない`, true); return; }
        m.sigs.approve = id; m.state = 'running'; hist(m, S.role, '承認した（署名）', 'seal'); G.runMerge(m);
      } });
  };
  G.runMerge = (m) => {
    if (m.kind === 'import') {
      runPipe(m, ['実行の直前の突き合わせ', '承認を記録する（main はすでに含む。マージはしない）'], null, () => { m.state = 'done'; m.ext.state = 'imported'; m.ext.merge = m.id; hist(m, 'パイプライン', '取り込みを記録した'); });
      return;
    }
    if (m.kind === 'revert') {
      runPipe(m, ['実行の直前の突き合わせ（打ち消す対象を挙げたマージは、止める規則の例外）', '一時のマージのコミットでビルドとテスト', 'main を進める'], null, () => { mergeIn(m); m.ext.state = 'reverted'; m.ext.merge = m.id; m.state = 'done'; hist(m, 'パイプライン', 'マージした。打ち消し済みと記録した'); });
      return;
    }
    const conflict = S.flags.conflict && S.main.includes(G.find('W-0').result.commit) && m.commits.some((c) => S.commits[c].from.kind === 'adopt' && G.find(S.commits[c].from.id).by === 'alice');
    runPipe(m, ['実行の直前の突き合わせ', '一時のマージのコミットを作る', 'ビルド', 'テスト', 'main を進める'], conflict ? [1, 'web/loans/LoanList.tsx で衝突（系列「期限切れの見える化と、期限の延長」と、先に main に入った W-0）'] : (G.blocked() ? [0, 'main に直接入った知らない変更が見つかった'] : null), (ok) => {
      if (!ok) { m.state = 'failed'; hist(m, 'パイプライン', '失敗した。main は変わっていない', 'ng'); m.report = conflict ? 'AI の分析: 系列「期限切れの見える化と、期限の延長」の W-3 と、先に main に入った W-0（記録の絞り込み）が、web/loans/LoanList.tsx の一覧の見出しの同じ行を直している。main を系列に取り込み、衝突を解く作業チケットを下書きできる。' : 'AI の分析: 外の変更を片づけてから、もう一度出す。'; return; }
      mergeIn(m); m.state = 'done'; hist(m, 'パイプライン', 'マージした。main を進めた');
    });
  };
  const mergeIn = (m) => {
    const cs = m.commits; const mc = addCommit(m.id, `${m.id} のマージ`, { kind: 'merge', id: m.id }, [G.head(), ...cs]);
    for (const c of cs) if (!S.main.includes(c)) S.main.push(c);
    S.main.push(mc); m.mergeCommit = mc;
  };
  G.mkFixWork = (mid) => {
    const m = G.find(mid); const s = S.series.find((x) => x.adopted.some((c) => m.commits.includes(c)) && x.by === 'alice') || S.series[S.series.length - 1];
    const w = G.mkWork(S.role, [], s.id, { kind: 'fix', basis: mid, title: `${mid} の衝突を直す`,
      plan: { purpose: `${mid} の衝突を解き、系列の結果を main に取り込めるようにする`, goal: 'main を系列に取り込み、両方の変更を残す', done: ['main を取り込んだ系列で、テストがすべて通る'], steps: ['main を系列に取り込む', 'web/loans/LoanList.tsx の衝突を、両方の変更を残す形で解く', 'テストを走らせる'], cutoff: { cost: 3, time: 45, rounds: 3 }, files: ['web/loans/LoanList.tsx'] } });
    w.warn = null; m.fixedBy = w.id; return w;
  };
})(window.G);
