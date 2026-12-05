// 突き合わせ
(function (G) {
  const { sha } = G; const S = G.state;
  const { clock, adv, nid, toast, hist, ai, addCommit, seriesHead, runPipe, lastDone } = G.u;
  G.reconcile = (why) => {
    const found = [];
    if (S.flags.ext && !S.flags.extDone) {
      S.flags.extDone = true;
      const e1 = addCommit('e1', '一覧の日付の書式を直す', { kind: 'ext' }, [G.head()]);
      S.externals.push({ id: nid('E'), kind: 'pr', title: 'PR #41 一覧の日付の書式を直す', author: 'outside-dev（GitHub の作者の表示。自己申告）', commit: e1, state: 'open', files: ['web/common/formatDate.ts'], lines: 6 });
      const e2 = addCommit('e2', '試しのブランチ', { kind: 'ext' }, [G.head()]);
      S.externals.push({ id: nid('E'), kind: 'pr', title: 'ブランチ try-dark-theme（PR なし）', author: 'outside-dev（自己申告）', commit: e2, state: 'open', files: ['web/theme.css'], lines: 120 });
      const d1 = addCommit('d1', '設定の値を直接直した', { kind: 'direct' }, [G.head()]);
      S.main.push(d1);
      S.externals.push({ id: nid('E'), kind: 'direct', title: 'main に直接入ったコミット「設定の値を直接直した」', author: 'admin（ブランチ保護を外して push。自己申告）', commit: d1, state: 'open', files: ['config/app.json'], lines: 2 });
      found.push('外の PR とブランチ 2 件', 'main に直接入ったコミット 1 件');
    }
    if (S.flags.outDeploy && !S.flags.outDone) {
      S.flags.outDone = true;
      const h1 = addCommit('h1', '夜間の応急処置（外でデプロイ）', { kind: 'ext' }, [G.head()]);
      S.running = { release: null, commit: h1, external: true };
      S.externals.push({ id: nid('E'), kind: 'deploy', title: 'gekko の外でデプロイされたバージョン', author: 'ops（デプロイの記録の作者。自己申告）', commit: h1, state: 'open', files: ['api/loans.ts'], lines: 4 });
      const lost = S.series.find((s) => s.id === 'S-0')?.adopted[0];
      if (lost) S.commits[lost].lost = true;
      found.push('gekko の外でデプロイされたバージョン 1 件', `main から消されたコミット 1 件（${G.short(lost)}）`);
    }
    S.lastReconcile = { at: clock(), why, found };
    return found;
  };
  G.blockingDirect = () => S.externals.filter((e) => e.kind === 'direct' && !['imported', 'reverted'].includes(e.state) && !(e.state === 'importing'));
  G.blocked = () => S.externals.some((e) => e.kind === 'direct' && e.state === 'open');
})(window.G);
