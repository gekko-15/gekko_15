// リリースチケット
(function (G) {
  const { sha } = G; const S = G.state;
  const { clock, adv, nid, toast, hist, ai, addCommit, seriesHead, runPipe, lastDone } = G.u;
  G.releasedSet = (rid) => { const r = G.find(rid); const i = S.main.indexOf(r.commit); return new Set(S.main.slice(0, i + 1)); };
  G.mkRelease = (user) => {
    G.reconcile('リリースチケットを作る');
    if (G.blocked()) { toast('main に直接入った外の変更があるので、リリースチケットは作れない', true); S.route = 'external'; S.arg = ''; return null; }
    const prev = S.releases.filter((r) => r.state === 'done').slice(-1)[0];
    const from = S.main.indexOf(prev.commit);
    const news = S.main.slice(from + 1).filter((c) => S.commits[c].from.kind !== 'merge');
    const works = news.map((c) => S.commits[c].from.kind === 'adopt' ? G.find(S.commits[c].from.id) : null).filter(Boolean);
    const changes = [...new Set(works.flatMap((w) => w.changes.length ? w.changes : []))];
    const mig = news.map((c) => S.commits[c].migration).filter(Boolean);
    const r = { id: nid('R'), kind: 'normal', by: user, state: 'draft', commit: G.head(), reversible: null, sigs: {}, pipe: [],
      proposal: S.flags.noMigration ? 'yes' : (mig.length ? 'no' : 'yes'), evidence: S.flags.noMigration ? [] : mig,
      summary: changes.map((id) => `${id} ${G.find(id).title}`), since: prev.id };
    S.releases.push(r); hist(r, user, 'AI の下書きで作成した');
    return r;
  };
  G.setReversible = (rid, v) => { const r = G.find(rid); r.reversible = v; };
  const relSys = (r) => [[r.kind === 'import' ? `バージョンのコミット ${G.short(r.commit)} が main にある（ないときは、外のブランチの変更として先に取り込んでマージする）` : `スナップショット ${G.short(r.commit)} が main にある`, S.main.includes(r.commit)], ['突き合わせ: main に直接入った知らない変更がない', !G.blocked()], ['「失敗時に戻せる」が答えてある', !!r.reversible]];
  G.submitRelease = (rid) => {
    const r = G.find(rid);
    if (!r.reversible) { toast('「失敗時に戻せる」が空欄のままでは提出できない', true); return; }
    G.askSign({ kind: 'relSubmit', title: `${r.id} を提出する`, targetId: r.id, checklist: 'relSubmit', yesno: ['失敗時に戻せる', r.reversible === 'yes' ? 'はい' : 'いいえ'], system: relSys(r),
      target: [['リリースするスナップショット', G.short(r.commit)], ['失敗時に戻せる', r.reversible === 'yes' ? 'はい' : 'いいえ']],
      onSign: (id) => { r.sigs.submit = id; r.state = 'submitted'; hist(r, S.role, '提出した（署名）', 'seal'); } });
  };
  G.approveRelease = (rid) => {
    const r = G.find(rid);
    G.askSign({ kind: 'relApprove', title: `${r.id} を承認する`, targetId: r.id, checklist: 'relApprove', prev: r.sigs.submit, system: [...relSys(r), ['中身が提出のときと同じ', true]],
      target: [['提出の署名', `${G.sig(r.sigs.submit).by}、${G.sig(r.sigs.submit).at}`], ['リリースするスナップショット', G.short(r.commit)], ['失敗時に戻せる', r.reversible === 'yes' ? 'はい' : 'いいえ']],
      onSign: (id, s) => {
        if (G.sig(r.sigs.submit).by === S.role) { s.rejected = '提出した人と同じ人の承認'; toast(`受け付けなかった: ${r.id} を提出したのは ${S.role} なので、承認できない`, true); return; }
        r.sigs.approve = id; r.state = 'running'; hist(r, S.role, '承認した（署名）', 'seal'); G.runRelease(r);
      } });
  };
  G.runRelease = (r) => {
    const prev = lastDone(); const fail = S.flags.relFail && r.kind === 'normal';
    r.was = { ...S.running }; // 切り替える前に動いていたバージョン（結果の報告に書く。gekko の外でデプロイされたバージョンのこともある）
    const stages = ['実行の直前の突き合わせ', 'デプロイ（gekko.yml の手順）', '動いているバージョンを確かめる'];
    if (fail) stages.push(`${prev.id} のスナップショットに戻す（${prev.id} の gekko.yml でデプロイし直す）`);
    runPipe(r, stages, fail ? [2, 'ヘルスチェックが 5 回続けて失敗した'] : null, (ok) => {
      if (!ok) {
        r.pipe[3].st = 'run';
        G.later(900, () => { r.pipe[3].st = 'done'; r.state = 'failed'; S.running = { release: prev.id, commit: prev.commit }; hist(r, 'パイプライン', `失敗した。${prev.id} のスナップショットに自動で戻した`, 'ng');
          r.report = `AI の報告: 失敗したステップは「動いているバージョンを確かめる」。新しいバージョンは起動したが、貸し出しの一覧の API が 500 を返した（延長の回数の列がない）。デプロイのスクリプトにデータの移行のステップがないことが原因の見込み。パイプラインが ${prev.id} に戻し、いまは ${prev.id} が動いている。移行は走っていないので、戻してもデータは失われていない。次は、デプロイのスクリプトにデータの移行のステップを足す作業チケットを通してから、もう一度リリースチケットを作る。`; });
        return;
      }
      r.state = 'done'; S.running = { release: r.id, commit: r.commit };
      if (r.ext) G.find(r.ext).state = 'imported';
      hist(r, 'パイプライン', 'デプロイした'); r.report = r.kind === 'rollback' ? `AI の報告: ${r.to} のスナップショットに戻した。動いているバージョンを確かめた。${(r.path || []).some((x) => x.reversible !== 'yes') ? 'データの移行で足した延長の回数の列は、データベースに残っている。' + r.to + ' のバージョンはこの列を読まないので、そのまま動く。もう一度出すときは、列が残っている前提で移行を書き直す。' : ''}` : `AI の報告: デプロイし、動いているバージョンが ${G.short(r.commit)} であることを確かめた。${r.reversible === 'no' ? 'データの移行（延長の回数の列）を含むので、このバージョンより前へ 1 人では戻せない。' : ''}`;
    });
  };
  // 戻すリリース: 戻す先から今までが、すべて「はい」なら 1 人で
  G.rollbackPath = (toId) => {
    const done = S.releases.filter((r) => r.state === 'done' && r.kind !== 'import');
    const i = done.findIndex((r) => r.id === toId);
    return done.slice(i + 1);
  };
  G.rollbackAlone = (toId) => G.rollbackPath(toId).every((r) => r.reversible === 'yes');
  G.rollback = (toId) => {
    const to = G.find(toId); const path = G.rollbackPath(toId); const alone = G.rollbackAlone(toId);
    const r = { id: nid('R'), kind: 'rollback', to: toId, by: S.role, state: 'draft', commit: to.commit, reversible: to.reversible, sigs: {}, pipe: [], summary: [`${toId} のスナップショットに戻す`], proposal: to.reversible, path: path.map((x) => ({ id: x.id, reversible: x.reversible })) };
    S.releases.push(r);
    if (!alone) { hist(r, 'システム', `1 人では戻せない: ${path.filter((x) => x.reversible !== 'yes').map((x) => x.id).join('、')} が「失敗時に戻せる: いいえ」。通常の提出と承認が要る`, 'ng'); r.needApproval = true; S.route = 'release'; S.arg = r.id; return r; }
    G.askSign({ kind: 'rollback', title: `${toId} のスナップショットに戻す`, targetId: r.id, checklist: 'rollback', system: [[`${toId} は gekko がリリースしたスナップショット`, true], [`戻す先から今まで（${path.map((x) => x.id).join('、') || 'なし'}）が、すべて「失敗時に戻せる: はい」`, alone]],
      target: [['戻す先のリリース', `${toId}（${G.short(to.commit)}）`], ['戻す先の承認', `${G.sig(to.sigs.approve)?.by ?? '—'} の署名`]],
      onSign: (id) => { r.sigs.rollback = id; r.state = 'running'; hist(r, S.role, '1 人の署名で戻した（例外 2）', 'seal'); hist(r, 'IdP', '戻す先の承認と開発者の署名がそろい、途中がすべて「はい」なので、パイプラインにトークンを発行した'); G.runRelease(r); } });
    S.route = 'release'; S.arg = r.id;
    return r;
  };
})(window.G);
