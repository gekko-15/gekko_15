// 監査: 動いているバージョンから逆にたどる
(function (G) {
  const { sha } = G; const S = G.state;
  const { clock, adv, nid, toast, hist, ai, addCommit, seriesHead, runPipe, lastDone } = G.u;
  G.trace = () => {
    const out = []; const run = S.running;
    const rel = run.release ? G.find(run.release) : null;
    const sigLine = (id, label) => { const s = G.sig(id); if (!s) return null; return { label, by: s.by, at: s.at, hash: s.hash, answers: s.answers, reason: s.reason, ok: !s.rejected }; };
    const node = { lv: 1, title: rel ? `動いているバージョン ${G.short(run.commit)} ← ${rel.id}（${rel.kind === 'rollback' ? `${rel.to} のスナップショットに戻す` : rel.kind === 'import' ? '外でデプロイされたバージョンの取り込み' : 'リリース'}）` : `動いているバージョン ${G.short(run.commit)}（gekko の記録にない）`,
      bad: !rel, sigs: rel ? [sigLine(rel.sigs.submit, '提出'), sigLine(rel.sigs.approve, '承認'), sigLine(rel.sigs.rollback, '1 人で戻す')].filter(Boolean) : [], note: rel ? `失敗時に戻せる: ${rel.reversible === 'yes' ? 'はい' : 'いいえ'}` : 'gekko の外でデプロイされた。「外の変更」で取り込むか戻す', kids: [] };
    out.push(node);
    if (!rel) return out;
    const base = rel.kind === 'rollback' ? G.find(rel.to) : rel;
    const prevRel = S.releases.filter((r) => r.state === 'done' && r.kind === 'normal' && S.main.indexOf(r.commit) < S.main.indexOf(base.commit)).slice(-1)[0];
    const lo = prevRel ? S.main.indexOf(prevRel.commit) : -1;
    const span = S.main.slice(lo + 1, S.main.indexOf(base.commit) + 1);
    const merges = S.merges.filter((m) => m.state === 'done' && span.includes(m.mergeCommit ?? m.ext?.commit));
    for (const m of merges) {
      const mn = { lv: 2, title: `${m.id}（${m.kind === 'import' ? 'main に直接入った変更の取り込み' : m.kind === 'revert' ? '打ち消し' : 'マージ'}）`, sigs: [sigLine(m.sigs.submit, '提出'), sigLine(m.sigs.approve, '承認')].filter(Boolean), kids: [] };
      node.kids.push(mn);
      for (const c of (m.commits || [])) {
        const cm = S.commits[c];
        if (cm.from.kind === 'adopt') {
          const w = G.find(cm.from.id);
          const wn = { lv: 3, title: `コミット ${G.short(c)} ← ${w.id} の採用${cm.parents.length > 1 ? '（main を 2 つ目の親に持つマージのコミット。衝突を解いた部分に署名）' : ''}`, bad: cm.lost, lost: cm.lost, sigs: [sigLine(w.sigs.adopt, '採用')].filter(Boolean), kids: [] };
          mn.kids.push(wn);
          let cur = w; const ws = [];
          while (cur) { ws.push(cur); cur = cur.from ? G.find(cur.from.work) : null; }
          for (const x of ws) {
            const k4 = { lv: 4, title: `${x.id}「${x.title}」 出発 ${G.short(x.plan.start.commit)}、エージェント ${x.plan.start.agent}${x.basis ? `、根拠 ${x.basis}` : ''}${x.from ? `。${x.from.work} の結果の続き（下の行）` : ''}`, sigs: [sigLine(x.sigs.submit, '提出'), sigLine(x.sigs.approve, '承認'), sigLine(x.sigs.cont, '範囲内の続きの作業（元の承認につなぐ）'), sigLine(x.sigs.interrupt, '中断')].filter(Boolean), kids: [] };
            wn.kids.push(k4);
            if (x.from) continue; // 変更チケットは、続きの作業の元の作業の下に 1 度だけ出す
            for (const cid of x.changes) { const ch = G.find(cid); k4.kids.push({ lv: 5, title: `${cid}「${ch.title}」 起票 ${ch.by}、${ch.at}`, sigs: [], note: ch.conv ? `きっかけの会話: 「${S.conv[ch.conv.user][ch.conv.idx]?.text ?? ''}」` : 'きっかけの会話: 物語の前に起票', kids: [] }); }
          }
        } else if (cm.from.kind === 'ext' || cm.from.kind === 'direct') {
          const e = S.externals.find((x) => x.commit === c);
          mn.kids.push({ lv: 3, title: `コミット ${G.short(c)} ← ${cm.from.kind === 'direct' ? 'main に直接入った' : '外から取り込み'}（計画の承認を経ていない）`, ext: true, sigs: [sigLine(e?.sigs?.import, '取り込み')].filter(Boolean), note: `作者の表示: ${e?.author ?? '不明'}（参考。承認のチェーンには数えない）`, kids: [] });
        }
      }
    }
    return out;
  };
})(window.G);
