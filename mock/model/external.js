// 外の変更
(function (G) {
  const { sha } = G; const S = G.state;
  const { clock, adv, nid, toast, hist, ai, addCommit, seriesHead, runPipe, lastDone } = G.u;
  G.importExt = (eid) => {
    const e = G.find(eid);
    G.askSign({ kind: 'extImport', title: `外の変更を取り込む: ${e.title}`, targetId: e.id, checklist: 'extImport', system: [['差分のテストを AI の外のビルド環境で走らせた', true]],
      target: [['差分のハッシュ', sha(e.id + 'diff', 16)], ['出どころ', e.kind === 'direct' ? 'main に直接入った' : '外から取り込み']],
      onSign: (id) => {
        e.sigs = { import: id }; hist(e, S.role, '取り込んだ（署名）', 'seal');
        if (e.kind === 'direct') { e.state = 'importing'; const m = G.mkMerge(S.role, 'import', e); e.merge = m.id; S.route = 'merge'; S.arg = m.id; }
        else e.state = 'imported';
      } });
  };
  G.skipExt = (eid) => { const e = G.find(eid); G.askReason({ title: `見送る: ${e.title}`, reason: 'skip', targetId: eid, onSign: ({ reason }) => { e.state = 'skipped'; e.skip = { reason, by: S.role, at: clock() }; } }); };
  G.revertExt = (eid) => {
    const e = G.find(eid); e.state = 'reverting';
    const s = { id: nid('S'), by: S.role, name: '外の変更の打ち消し', adopted: [], base: G.head(), abandoned: null }; S.series.push(s);
    const w = G.mkWork(S.role, [], s.id, { kind: 'revert', basis: eid, title: `${e.title} を打ち消す`, plan: { purpose: `${e.title} を revert で打ち消す`, goal: 'revert のコミットを作る', done: ['revert の後、テストがすべて通る'], steps: ['対象のコミットを revert する', 'テストを走らせる'], cutoff: { cost: 2, time: 30, rounds: 2 }, files: e.files } });
    w.warn = null; e.work = w.id; S.route = 'work'; S.arg = w.id;
  };
  G.mkRevertMerge = (eid) => { const e = G.find(eid); const w = G.find(e.work); const m = G.mkMerge(S.role, 'revert', e); m.picks = { [w.series]: 1 }; m.commits = [w.result.commit]; m.revertOf = e.commit; S.route = 'merge'; S.arg = m.id; return m; };
  G.importDeploy = (eid) => {
    const e = G.find(eid);
    const r = { id: nid('R'), kind: 'import', by: S.role, state: 'draft', commit: e.commit, reversible: null, sigs: {}, pipe: [], summary: ['gekko の外でデプロイされたバージョンを、動いているバージョンとして記録する'], proposal: 'yes', ext: e.id };
    S.releases.push(r); e.state = 'importing'; e.release = r.id; S.route = 'release'; S.arg = r.id;
  };
  G.rollbackDeploy = (eid) => { const e = G.find(eid); e.state = 'reverted'; const to = lastDone(); return G.rollback(to.id); };
})(window.G);
