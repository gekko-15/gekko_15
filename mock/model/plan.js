// 作業チケットの計画を、AI との会話で詰める。AI が項目を順に、選択肢と推奨と理由で尋ねる（決まり A、B）
(function (G) {
  const S = G.state;
  const { hist } = G.u;

  // 計画の下書きごとの質問。fx は答えの効き方: ok（そのまま）、warn（測れない基準を直す）、cutoff（値を入れる）、other（モックでは先がない。出し直す）
  const CUT = (cost, time, rounds) => ({ cost, time, rounds });
  G.PLAN_QS = {
    'C-1': [
      { text: '計画を下書きしました。上から順に確かめます。まず、目的と目標はこれでよいですか。', item: 'purpose', q: '目的と目標',
        opts: [
          { label: 'この目的と目標でよい', why: 'C-1 と C-2 の「何を変えたいか」を、1 文ずつ言い換えている', rec: true, fx: 'ok' },
          { label: '目標から延長を外し、一覧だけにする', why: '作業は小さくなるが、C-2 が残り、同じ画面をもう一度触ることになる', fx: 'other' },
        ] },
      { text: '達成の基準の 3 つ目「一覧が見やすくなる」は、結果を見ても満たしたかを判定できません。どう直しますか。', item: 'done', q: '達成の基準の 3 つ目',
        opts: [
          { label: '「期限切れの行が、色だけに頼らず記号と文字でも分かる」に直す', why: '画面の確認で判定でき、色の見分けにくい人にも届く', rec: true, fx: 'warn', k: 0 },
          { label: '基準から外す', why: '残りの 2 つで目的は確かめられるが、見せ方の質は問わなくなる', fx: 'warn', k: 1 },
        ] },
      { text: '打ち切りの基準を決めます。似た大きさの W-0 は、ターン 3 回、費用の見積もり $4.1 で済みました。', item: 'cutoff', q: '打ち切りの基準（費用の見積もり、経過、ターンの回数）',
        opts: [
          { label: '$8、120 分、ターン 6 回', why: 'W-0 の倍の余裕。データの移行がある分、ターンが増えうる', rec: true, fx: 'cutoff', cutoff: CUT(8, 120, 6) },
          { label: '$5、60 分、ターン 3 回', why: 'W-0 と同じ。移行の分の余裕がなく、途中で止まりやすい', fx: 'cutoff', cutoff: CUT(5, 60, 3) },
          { label: '$16、240 分、ターン 12 回', why: 'システム全体の上限に近い。止まりにくいが、暴走したときの費用が大きい', fx: 'cutoff', cutoff: CUT(16, 240, 12) },
        ] },
      { text: '手順 2 は、貸し出しに延長の回数の列を足すデータの移行です。移行は戻せないので、この作業をリリースするとき「失敗時に戻せる」は「いいえ」になる見込みです。', item: 'steps', q: 'データの移行を手順に含めるか',
        opts: [
          { label: '含めたまま進める', why: '延長を 1 回に限るには、回数を保存する列が要る', rec: true, fx: 'ok' },
          { label: '延長の回数の列は、別の変更チケットに分ける', why: 'この作業は戻せるままになるが、回数を数えられず、達成の基準 2 を満たせない', fx: 'other' },
        ] },
    ],
    'C-3': [
      { text: '計画を下書きしました。系列「記録の画面」の絞り込みの上に作ります。目的と目標はこれでよいですか。', item: 'purpose', q: '目的と目標',
        opts: [
          { label: 'この目的と目標でよい', why: 'C-3 の「何を変えたいか」と、絞り込みの結果を書き出す範囲が合っている', rec: true, fx: 'ok' },
          { label: '絞り込みに関係なく、全件を書き出す', why: '作業は小さくなるが、月末の集計で毎回絞り込み直すことになる', fx: 'other' },
        ] },
      { text: '打ち切りの基準を決めます。同じ画面を触った W-0 は、ターン 3 回、費用の見積もり $4.1 で済みました。', item: 'cutoff', q: '打ち切りの基準（費用の見積もり、経過、ターンの回数）',
        opts: [
          { label: '$6、90 分、ターン 5 回', why: 'W-0 より少し余裕を持たせた。書き出しは小さな変更', rec: true, fx: 'cutoff', cutoff: CUT(6, 90, 5) },
          { label: '$3、45 分、ターン 2 回', why: '小さな変更だが、文字化けの確認でターンが増えると止まる', fx: 'cutoff', cutoff: CUT(3, 45, 2) },
        ] },
    ],
  };

  // 下書きを作ったときに、計画の会話を始める
  G.startPlanTalk = (w) => {
    const qs = G.PLAN_QS[w.changes[0]];
    w.qs = qs ?? []; w.qi = 0; w.talk = [];
    if (qs) w.talk.push({ me: false, text: qs[0].text, choice: { q: qs[0].q, opts: qs[0].opts.map((o, k) => ({ ...o, act: 'planAns', arg: `${w.id}|${k}` })) } });
  };
  G.planDone = (w) => !w.qs || w.qi >= w.qs.length;

  // 答えを会話に残し、計画に効かせ、次の質問へ進む
  G.planAnswer = (wid, k) => {
    const w = G.find(wid); const q = w.qs[w.qi]; const o = q.opts[k];
    const m = w.talk[w.talk.length - 1]; m.done = true;
    w.talk.push({ me: true, answer: true, text: o.label });
    if (o.fx === 'other') { w.talk.push({ me: false, text: 'モックでは、この案の先は作っていません。もう一度選んでください。', choice: m.choice }); return; }
    if (o.fx === 'warn') G.fixWarn(wid, o.k);
    if (o.fx === 'cutoff') w.plan.cutoff = { ...o.cutoff };
    hist(w, S.role, `計画の「${q.q}」を確かめた: ${o.label}`);
    w.qi += 1;
    const n = w.qs[w.qi];
    if (n) w.talk.push({ me: false, text: n.text, choice: { q: n.q, opts: n.opts.map((x, j) => ({ ...x, act: 'planAns', arg: `${w.id}|${j}` })) } });
    else w.talk.push({ me: false, text: '計画を確かめ終えました。提出すると、チェックリストに答えて passkey で署名します。' });
  };
})(window.G);
