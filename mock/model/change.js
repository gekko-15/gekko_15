// 変更チケット
(function (G) {
  const { sha } = G; const S = G.state;
  const { clock, adv, nid, toast, hist, ai, addCommit, seriesHead, runPipe, lastDone } = G.u;
  G.fileChange = (user, title, why) => {
    const c = { id: nid('C'), title, why, by: user, at: clock(), conv: { user, idx: S.conv[user].findLastIndex((m) => m.me && !m.answer) } /* きっかけは、選んだ答えでなく元の発言 */, withdrawn: null };
    S.changes.push(c); hist(c, user, '起票した');
    ai(user, `${c.id}「${title}」を作成しました。チケットを開いて、AI と中身を直せます。`);
    return c;
  };
  // 取り下げを記録する（署名は求めない）。会話の中の選択肢からも、チケットの画面からも呼ぶ
  G.recordWithdraw = (cid, reason, into, note = '') => {
    const c = G.find(cid);
    c.withdrawn = { reason: reason + (into && reason === '別の変更チケットに吸収' ? `（${into}）` : ''), note, by: S.role, at: clock() };
    hist(c, S.role, `取り下げた: ${c.withdrawn.reason}`);
  };
  // チケットの画面から: 理由をダイアログで選ぶ
  G.withdraw = (cid) => {
    G.askReason({ title: `${cid} を取り下げる`, reason: 'withdraw', targetId: cid, onSign: ({ reason, note }) => G.recordWithdraw(cid, reason, null, note) });
  };
  // 変更チケットの状態（決まり H）。チェーンから求める
  G.changeState = (c) => {
    if (c.withdrawn) return { st: '取り下げ', sub: c.withdrawn.reason, cls: 'plain' };
    const ws = S.works.filter((w) => w.changes.includes(c.id) && !['discarded'].includes(w.state));
    if (!ws.length) return { st: '未着手', sub: '', cls: 'plain' };
    const live = ws.filter((w) => !G.series(w.series)?.abandoned);
    if (!live.length) return { st: '未着手', sub: '系列を放棄した', cls: 'plain' };
    const running = live.find((w) => ['draft', 'submitted', 'approved', 'running', 'review'].includes(w.state));
    if (running) {
      const sub = { draft: `${running.by} が計画を詰めている`, submitted: '承認者の承認待ち', approved: 'AI が作業を始める', running: 'AI が作業中', review: `${running.by} のレビュー待ち` }[running.state];
      return { st: '進行中', sub, cls: running.state === 'running' ? 'ai' : 'wait' };
    }
    const adopted = live.filter((w) => w.state === 'adopted').map((w) => w.result.commit).filter((x) => !S.commits[x]?.lost);
    if (!adopted.length) return { st: '未着手', sub: '', cls: 'plain' };
    const rel = adopted.filter((x) => G.releasedCommits().has(x)).length;
    if (rel === adopted.length) return { st: '完了', sub: '', cls: 'ok' };
    const merged = adopted.filter((x) => S.main.includes(x)).length;
    return { st: '進行中', sub: merged === adopted.length ? `リリース待ち、採用した結果 ${adopted.length} 件のうちリリース済み ${rel} 件` : `マージ待ち、採用した結果 ${adopted.length} 件のうちマージ済み ${merged} 件`, cls: 'wait' };
  };
  G.releasedCommits = () => {
    const set = new Set(); const cur = S.running.commit; const i = S.main.indexOf(cur);
    S.main.slice(0, i + 1).forEach((x) => set.add(x)); return set;
  };
})(window.G);
