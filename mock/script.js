// 台本。1 本の「全体の流れ」（G.FLOW）を、人ごとのシナリオが範囲で切り出す。シナリオは主役 1 人で進め、ほかの人のステップは自動で進む。
// 1 ステップ: [場面, 誰が, 画面, 引数, 何をするか, 操作, 操作の引数, 済んだかの判定, 付け足し]。
// 操作が null のステップは待つだけ（代わりに押すと早送り）。付け足し: live（動いている作業に働きかける）、note（主役でない人のステップのときに出す通知）、
// solo（その人が主役のシナリオでだけ行う。ほかのシナリオでは飛ばす）
(function (G) {
  const S = G.state; const f = (id) => G.find(id);
  const st = (id, s) => () => f(id)?.state === s;
  const has = (id) => () => !!f(id);
  const qi = (id, n) => () => (f(id)?.qi ?? 0) >= n; // 計画の会話で n 項目まで確かめた
  const choiceShown = (u, n) => () => S.conv[u].filter((m) => m.choice).length >= n;
  const seen = (u, k) => () => !!S.seen[`${u}:${k}`];
  const note = (text) => ({ note: text });

  // 全体の流れ。alice（開発）、bob（開発と承認）、carol（承認）、erin（ライブラリアン。役は開発者）、dave（品質管理と監査。役は監査）
  const M = [
    [1, 'alice', 'talk', '', '会話で「送る」を押し、困りごとを話す', 'talkSay', '', choiceShown('alice', 1)],
    [1, 'alice', 'talk', '', 'AI の推奨「一覧で、期限切れの行を目立たせる」を選ぶ。C-1 ができる', 'talkFile', 'a1', has('C-1')],
    [1, 'alice', 'talk', '', '続けて「送る」を押す。AI が似た C-0 を知らせる', 'talkSay', '', choiceShown('alice', 2)],
    [1, 'alice', 'talk', '', '推奨「新しく作成し、C-0 は取り下げて吸収する」を選ぶ。C-2 ができる', 'talkFile', 'a2', has('C-2')],
    [1, 'alice', 'talk', '', '会話の中のカードで、C-0 を取り下げる理由を選ぶ（推奨: 別の変更チケットに吸収）', 'talkWithdraw', 'C-0|C-2|別の変更チケットに吸収', () => !!f('C-0').withdrawn],
    [1, 'bob', 'talk', '', '「チケットにして」と頼む', 'talkSay', '', choiceShown('bob', 1)],
    [1, 'bob', 'talk', '', '下書きで起票する。C-3 ができる', 'talkFile', 'b1', has('C-3'), note('bob が、会話から C-3 を起票した')],
    [2, 'alice', 'talk', '', '取り下げの返事に続く AI の提案を読み、推奨「1 つの作業チケットにまとめる」を選ぶ。W-1 の下書きができる。右の「まとめ」で、C-1 と C-2 の行が W-1 の 1 行に置き換わる', 'talkWork', 'C-1,C-2|', has('W-1')],
    [2, 'alice', 'talk', '', '続けて「送る」を押し、延長の決まりを話す。右の「まとめ」の「質問と答え」が上限を超え、古い 2 件が 1 行に縮む。「↗」で根拠の発言へ飛べる', 'talkSay', '', () => (S.talkPos?.alice ?? 0) >= 3 && !S.talkWait?.alice],
    [2, 'alice', 'work', 'W-1', 'W-1 を開き、目的と目標を確かめる（推奨: この目的と目標でよい）', 'planAns', 'W-1|0', qi('W-1', 1)],
    [2, 'alice', 'work', 'W-1', '測れない達成の基準の直し方を選ぶ', 'planAns', 'W-1|0', qi('W-1', 2)],
    [2, 'alice', 'work', 'W-1', '打ち切りの基準の値を選ぶ（過去の作業をもとにした推奨）', 'planAns', 'W-1|0', qi('W-1', 3)],
    [2, 'alice', 'work', 'W-1', 'データの移行を手順に含めるかを選ぶ（リリースで「失敗時に戻せる: いいえ」になる見込み）', 'planAns', 'W-1|0', qi('W-1', 4)],
    [2, 'alice', 'work', 'W-1', '「提出する」を押し、チェックリストに答えて passkey で署名する', 'submitWork', 'W-1', st('W-1', 'submitted'), note('alice が W-1 を提出した。承認を待っている')],
    [2, 'bob', 'talk', '', 'AI の提案を読み、推奨「系列『記録の画面』の上で作る」を選ぶ', 'talkWork', 'C-3|S-0', has('W-2')],
    [2, 'bob', 'work', 'W-2', 'W-2 の目的と目標を確かめる', 'planAns', 'W-2|0', qi('W-2', 1)],
    [2, 'bob', 'work', 'W-2', '打ち切りの基準の値を選ぶ', 'planAns', 'W-2|0', qi('W-2', 2)],
    [2, 'bob', 'work', 'W-2', 'W-2 を提出する', 'submitWork', 'W-2', st('W-2', 'submitted')],
    [3, 'bob', 'work', 'W-2', '自分が提出した W-2 は「あなたの番」に出ない。開いて「承認する」を押してみる。署名は受け付けられない', 'approveWork', 'W-2', () => S.ledger.some((s) => s.target === 'W-2' && s.rejected), { solo: true }],
    [3, 'bob', 'work', 'W-1', '「あなたの番」から、alice が提出した W-1 を開き、「計画」のタブを読む。「AI に尋ねる」の入力欄の質問（データの移行を戻せるか）を「送る」で尋ねる', 'askSay', 'W-1', () => !!f('W-1').qa?.some((x) => x.k === 'say' && x.a)],
    [3, 'bob', 'work', 'W-1', 'AI の答え（戻せるが、戻すには承認が要る。足した列は残る）を読み、チェックリストに答えて承認する。全自動の作業が始まる', 'approveWork', 'W-1', () => !!f('W-1').sigs.approve, note('bob が W-1 を承認した。AI の作業が始まった')],
    [3, 'carol', 'work', 'W-2', 'W-2 を開き、「AI に尋ねる」で計画の危ないところを尋ねる', 'askTicket', 'W-2|risk', () => !!f('W-2').qa?.some((x) => x.by === 'carol' && x.a)],
    [3, 'carol', 'work', 'W-2', 'W-2 を承認する', 'approveWork', 'W-2', () => !!f('W-2').sigs.approve, note('carol が bob の W-2 を承認した。AI の作業が始まった')],
    [4, 'alice', 'work', 'W-1', 'AI の作業を見守る。作る AI と確かめる AI がやり取りを繰り返し、テストは AI の外で走る。「最新にする」で進みを取りに行く（自動で更新を入れてもよい）', 'refresh', '', () => f('W-1').state !== 'running', { wait: 'W-1' }],
    [4, 'alice', 'work', 'W-1', 'レビュー待ち。AI は基準をすべて満たしたと判定したが、「作業の報告」のタブの「確かめていないこと」に、期限切れの行にも延長のボタンが出るとある。採用せず「続けて作業させる」を押す', 'startCont', 'W-1', () => !!S.cont || f('W-1').state === 'inherited'],
    [4, 'alice', 'work', 'W-1', 'AI の範囲の判定を読み、「署名して続ける」。承認者を待たない', 'signCont', '', has('W-3'), note('alice が、W-1 の続きの作業 W-3 を範囲内で始めた（承認者を待たない）')],
    [4, 'alice', 'work', 'W-3', '続きの作業を待つ。「最新にする」で進みを取りに行く（自動で更新を入れてもよい）', 'refresh', '', () => f('W-3').state !== 'running', { wait: 'W-3' }],
    [4, 'alice', 'work', 'W-3', '「作業の報告」と「差分」のタブを読んで「採用する」', 'adopt', 'W-3', st('W-3', 'adopted'), note('alice が W-3 を採用した')],
    [4, 'bob', 'work', 'W-2', '自分の作業 W-2 の「作業の報告」と「差分」を読んで「採用する」', 'adopt', 'W-2', st('W-2', 'adopted'), note('bob が W-2 を採用した')],
    [5, 'erin', 'tickets', '', '「マージチケットを AI と作る」。突き合わせが動き、AI が区切りを推奨する', 'mkMerge', '', has('M-1')],
    [5, 'erin', 'merge', 'M-1', 'マージに入れる結果（前の結果が自動で入る）を確かめ、提出する', 'submitMerge', 'M-1', st('M-1', 'submitted'), note('erin が M-1 を提出した。承認を待っている')],
    [5, 'bob', 'merge', 'M-1', 'M-1 を開き、「マージの内容」と「差分」のタブを読む。迷ったので「AI に尋ねる」の入力欄の質問（ほかの作業とぶつからないか）を「送る」で尋ねる', 'askSay', 'M-1', () => !!f('M-1').qa?.some((x) => x.k === 'say' && x.a)],
    [5, 'bob', 'merge', 'M-1', 'AI の推奨と根拠を読む。W-2 を採用したのは自分だが、提出したのは erin なので承認できる。その理由を読み、承認する', 'approveMerge', 'M-1', () => !!f('M-1').sigs.approve, note('bob が M-1 を承認した。パイプラインがマージを始めた')],
    [5, 'erin', 'merge', 'M-1', 'パイプラインを待つ。「最新にする」で進みを取りに行く（自動で更新を入れてもよい）', 'refresh', '', () => ['done', 'failed'].includes(f('M-1').state), { wait: 'M-1' }],
    [6, 'erin', 'tickets', '', '「リリースチケットを AI と作る」', 'mkRelease', '', has('R-2')],
    [6, 'erin', 'release', 'R-2', '「リリースの要約」のタブで、AI の案と根拠のファイル（データの移行）を確かめ、「失敗時に戻せる」に答える', 'setRev', () => `R-2|${f('R-2').proposal}`, () => !!f('R-2').reversible],
    [6, 'erin', 'release', 'R-2', '提出する', 'submitRelease', 'R-2', st('R-2', 'submitted'), note('erin が R-2 を提出した。承認を待っている')],
    [6, 'bob', 'release', 'R-2', 'R-2 を開き、「リリースの要約」と「差分」のタブを読む。「AI に尋ねる」の入力欄の質問（一番危ないところと、夜に出してよいか）を「送る」で尋ねる', 'askSay', 'R-2', () => !!f('R-2').qa?.some((x) => x.k === 'say' && x.a)],
    [6, 'bob', 'release', 'R-2', 'AI の答えと、「失敗時に戻せる: いいえ」の根拠のファイルを確かめて承認する', 'approveRelease', 'R-2', () => !!f('R-2').sigs.approve, note('bob が R-2 を承認した。デプロイが始まった')],
    [6, 'erin', 'release', 'R-2', 'デプロイを待ち、「結果の報告」のタブを読む。「最新にする」で進みを取りに行く（自動で更新を入れてもよい）', 'refresh', '', () => ['done', 'failed'].includes(f('R-2').state), { ...note('R-2 のデプロイが終わった'), wait: 'R-2' }],
    [7, 'dave', 'release', 'R-2', '動いているバージョンのリリース R-2 を開き、「リリースの要約」のタブの「失敗時に戻せる: いいえ」の根拠と、「結果の報告」を確かめる', 'look', 'release/R-2', seen('dave', 'release/R-2')],
    [7, 'dave', 'work', 'W-3', '採用された W-3 を開き、「作業の報告」のタブで、AI の外のビルド環境で走ったテストの結果と、AI の達成の判定を確かめる', 'look', 'work/W-3', seen('dave', 'work/W-3')],
    [7, 'dave', 'audit', '', '監査の画面で「動いているバージョンから辿る」。各ステップの署名を確かめ直し、起票の会話まで辿る', 'trace', '', () => !!S.audit],
  ];
  G.FLOW = M;
  const idx = (pred) => M.findIndex(pred);
  const at = (act, arg) => idx((s) => s[5] === act && (arg === undefined || s[6] === arg));
  const APPR_FROM = at('approveWork', 'W-2'); // W-1 と W-2 の提出がそろった後（bob の、自分での承認の試み）
  const AFTER_W1_APPROVE = at('approveWork', 'W-1') + 1;
  const AFTER_W1_REVIEW = idx((s) => s[8]?.wait === 'W-1') + 1; // W-1 の作業が止まり、alice が取りに行った後
  const W3_ADOPT = at('adopt', 'W-3');
  const BEFORE_MERGE = at('mkMerge');
  const R2_APPROVE = at('approveRelease', 'R-2');
  const AT_REL_WAIT = R2_APPROVE + 1;
  const BEFORE_QA = idx((s) => s[1] === 'dave');
  const range = (a, b) => M.slice(a, b + 1);
  // 承認の前に、承認者が AI に尋ねるステップ（分岐の承認の前に置く。質問は決まった質問のボタン）
  const askFirst = (n, route, id, k) => [n, 'bob', route, id, `${id} を開き、「AI に尋ねる」の「よく尋ねること」から尋ねる`, 'askTicket', `${id}|${k}`, () => !!f(id).qa?.some((x) => x.k === k && x.a)];
  // 直した後にもう一度マージする 4 ステップ（場面の番号 n）
  const mergeAgain = (id, n) => [
    [n, 'erin', 'tickets', '', 'もう一度「マージチケットを AI と作る」', 'mkMerge', '', has(id)],
    [n, 'erin', 'merge', id, '提出する', 'submitMerge', id, st(id, 'submitted')],
    askFirst(n, 'merge', id, 'conflict'),
    [n, 'bob', 'merge', id, '承認する', 'approveMerge', id, () => !!f(id).sigs.approve, note(`bob が ${id} を承認した。パイプラインがマージを始めた`)],
    [n, 'erin', 'merge', id, 'パイプラインを待つ。「最新にする」で進みを取りに行く（自動で更新を入れてもよい）', 'refresh', '', st(id, 'done'), { wait: id }],
  ];

  // シナリオの主役。who はシナリオの呼び名（決まりの役ではない）
  const DEV = { person: 'alice', who: '開発者' };
  const APPR = { person: 'bob', who: '承認者' };
  const LIB = { person: 'erin', who: 'ライブラリアン' };
  const QA = { person: 'dave', who: '品質管理と監査' };
  G.SCENARIOS = [DEV, APPR, LIB, QA];

  G.SCENES = {
    dev: { ...DEV, title: '話から変更チケットを作成し、作業を採用するまで', from: 0, steps: range(0, W3_ADOPT),
      names: { 1: '起票（変更チケット）', 2: '作業チケットにまとめ、計画を詰めて提出', 3: '承認を待つ', 4: '実行、続きの作業、採用' },
      check: () => [['C-0 が取り下げ', G.changeState(f('C-0')).st === '取り下げ'], ['W-3 を採用した', f('W-3').state === 'adopted'], ['範囲内の続きの作業に承認の署名はない', !f('W-3').sigs.approve]] },
    'dev-cutoff': { ...DEV, title: '打ち切り', from: AFTER_W1_APPROVE, setup: () => { S.flags.cutoff = true; }, names: { 1: '打ち切り' }, steps: [
      [1, 'alice', 'work', 'W-1', '費用のメーターが上限を超え、AI の外の見張り役が止めるのを見る。「最新にする」で進みを取りに行く（自動で更新を入れてもよい）', 'refresh', '', () => f('W-1').state !== 'running', { wait: 'W-1' }],
      [1, 'alice', 'work', 'W-1', '止まった理由を読み、「捨てる」', 'discard', 'W-1', st('W-1', 'discarded')]],
      check: () => [['打ち切りで止まった', f('W-1').stop?.kind === 'cutoff']] },
    'dev-discard': { ...DEV, title: '捨てる、系列の放棄', from: AFTER_W1_REVIEW, names: { 1: '捨てる、放棄' }, steps: [
      [1, 'alice', 'work', 'W-1', '「捨てる」を押し、理由を選ぶ', 'discard', 'W-1', st('W-1', 'discarded')],
      [1, 'alice', 'series', '', '作業の系列の画面で、系列を放棄する', 'abandon', 'S-1', () => !!G.series('S-1').abandoned]],
      check: () => [['C-1 が未着手に戻る', G.changeState(f('C-1')).st === '未着手'], ['系列を放棄した', !!G.series('S-1').abandoned]] },
    'dev-purpose': { ...DEV, title: '目的を変えた続きの作業', from: AFTER_W1_REVIEW, names: { 1: '目的を変える' }, steps: [
      [1, 'alice', 'work', 'W-1', '「続けて作業させる」を押す', 'startCont', 'W-1', () => !!S.cont],
      [1, 'alice', 'work', 'W-1', '足す手順に「期限の 3 日前に、一覧で予告の印を出す」と書く。AI が範囲外と判定し、「署名して続ける」が押せなくなる', 'contType', '期限の 3 日前に、一覧で予告の印を出す', () => S.cont?.judged?.ok === false],
      [1, 'alice', 'work', 'W-1', '「目的を変える」を押す。提出と承認の流れに移る', 'changePurpose', '', has('W-3')],
      [1, 'alice', 'work', 'W-3', '目的を変えた計画を提出する', 'submitWork', 'W-3', st('W-3', 'submitted')],
      askFirst(1, 'work', 'W-3', 'scope'),
      [1, 'bob', 'work', 'W-3', '承認する', 'approveWork', 'W-3', () => !!f('W-3').sigs.approve, note('bob が W-3 を承認した。AI の作業が始まった')],
      [1, 'alice', 'work', 'W-3', '作業を待つ。「最新にする」で進みを取りに行く（自動で更新を入れてもよい）', 'refresh', '', () => f('W-3').state !== 'running', { wait: 'W-3' }]],
      check: () => [['続きの作業に承認の署名がある', !!f('W-3').sigs.approve], ['範囲内の続きの作業の署名はない', !f('W-3').sigs.cont]] },

    appr: { ...APPR, title: '計画、マージ、リリースを承認する', from: APPR_FROM, steps: range(APPR_FROM, R2_APPROVE),
      names: { 3: '計画を読み、AI に尋ねて承認。自分での承認の拒否', 4: '作業を見守り、自分の作業を採用', 5: '差分を読み、AI に尋ねてマージを承認', 6: '差分を読み、AI に尋ねてリリースを承認' },
      check: () => [['自分での承認を拒んだ', S.ledger.some((s) => s.rejected && s.by === 'bob')], ['W-1 を bob が承認した', G.sig(f('W-1').sigs.approve)?.by === 'bob'], ['R-2 が承認された', !!f('R-2').sigs.approve], ['承認の前に AI に尋ねた', ['W-1', 'M-1', 'R-2'].every((id) => !!f(id).qa?.length)]] },
    'appr-interrupt': { ...APPR, title: '作業を中断する', from: AFTER_W1_APPROVE, names: { 1: '中断' }, steps: [
      [1, 'bob', 'work', 'W-1', '自分が承認した W-1 の作業を見る。「最新にする」でログを取りに行き、確かめる AI が 1 度戻したところで、方針が違うと気づく', 'refresh', '', () => f('W-1').log.length >= 5, { live: true, wait: 'W-1' }],
      [1, 'bob', 'work', 'W-1', '作業中の W-1 を「中断する」。理由を選んで署名する', 'interrupt', 'W-1', () => f('W-1').stop?.kind === 'interrupt', { live: true }],
      [1, 'alice', 'work', 'W-1', '止まった理由を見て「捨てる」', 'discard', 'W-1', st('W-1', 'discarded'), note('alice が、中断された W-1 の結果を捨てた')]],
      check: () => [['中断の署名がある', !!f('W-1').sigs.interrupt], ['C-1 が未着手に戻る', G.changeState(f('C-1')).st === '未着手']] },

    lib: { ...LIB, title: 'マージとリリース', from: BEFORE_MERGE, steps: range(BEFORE_MERGE, AT_REL_WAIT),
      names: { 5: 'マージ', 6: 'リリース' },
      check: () => [['C-1、C-2、C-3 が完了', ['C-1', 'C-2', 'C-3'].every((c) => G.changeState(f(c)).st === '完了')], ['R-2 が動いている', S.running.release === 'R-2']] },
    'lib-conflict': { ...LIB, title: 'マージの衝突', from: BEFORE_MERGE, setup: () => { S.flags.conflict = true; G.find('W-0').result.files.push('web/loans/LoanList.tsx'); }, names: { 1: '先に片方をマージ', 2: '衝突で失敗', 3: '直す作業', 4: 'もう一度マージ' }, steps: [
      [1, 'erin', 'tickets', '', '「マージチケットを AI と作る」。AI は、W-0 と W-3 が同じファイルを触るので、系列「記録の画面」だけを先に入れるよう推奨する', 'mkMerge', '', has('M-1')],
      [1, 'erin', 'merge', 'M-1', '推奨のまま提出する', 'submitMerge', 'M-1', st('M-1', 'submitted')],
      askFirst(1, 'merge', 'M-1', 'conflict'),
      [1, 'bob', 'merge', 'M-1', '承認する', 'approveMerge', 'M-1', () => !!f('M-1').sigs.approve, note('bob が M-1 を承認した。パイプラインがマージを始めた')],
      [1, 'erin', 'merge', 'M-1', 'パイプラインを待つ。W-0 と W-2 が main に入る。「最新にする」で進みを取りに行く（自動で更新を入れてもよい）', 'refresh', '', st('M-1', 'done'), { wait: 'M-1' }],
      [2, 'erin', 'tickets', '', '残りの系列で「マージチケットを AI と作る」', 'mkMerge', '', has('M-2')],
      [2, 'erin', 'merge', 'M-2', '提出する', 'submitMerge', 'M-2', st('M-2', 'submitted')],
      askFirst(2, 'merge', 'M-2', 'conflict'),
      [2, 'bob', 'merge', 'M-2', '承認する', 'approveMerge', 'M-2', () => !!f('M-2').sigs.approve, note('bob が M-2 を承認した。パイプラインがマージを始めた')],
      [2, 'erin', 'merge', 'M-2', 'パイプラインが衝突で失敗する。main は変わらない。「最新にする」で進みを取りに行く（自動で更新を入れてもよい）', 'refresh', '', st('M-2', 'failed'), { wait: 'M-2' }],
      [3, 'erin', 'merge', 'M-2', 'AI の下書きで直す作業チケットを作成する（根拠は失敗したマージチケット）', 'mkFix', 'M-2', has('W-4')],
      [3, 'erin', 'work', 'W-4', '提出する', 'submitWork', 'W-4', st('W-4', 'submitted')],
      askFirst(3, 'work', 'W-4', 'scope'),
      [3, 'bob', 'work', 'W-4', '承認する', 'approveWork', 'W-4', () => !!f('W-4').sigs.approve, note('bob が W-4 を承認した。AI の作業が始まった')],
      [3, 'erin', 'work', 'W-4', '作業を待つ。「最新にする」で進みを取りに行く（自動で更新を入れてもよい）', 'refresh', '', () => f('W-4').state !== 'running', { wait: 'W-4' }],
      [3, 'erin', 'work', 'W-4', '衝突を解いた部分の差分に署名して採用する（main を 2 つ目の親に持つ）', 'adopt', 'W-4', st('W-4', 'adopted')],
      ...mergeAgain('M-3', 4)],
      check: () => [['M-1 でマージした', f('M-1').state === 'done'], ['M-2 は失敗', f('M-2').state === 'failed'], ['M-3 でマージした', f('M-3')?.state === 'done'], ['直す作業の採用は 2 つの親', S.commits[f('W-4').result.commit].parents.length === 2]] },
    'lib-ext': { ...LIB, title: '外の変更', from: BEFORE_MERGE, setup: () => { S.flags.ext = true; }, names: { 1: '見つける', 2: '扱いを選ぶ', 3: '取り込みのマージ', 4: 'マージ' }, steps: [
      [1, 'erin', 'tickets', '', '「マージチケットを AI と作る」。突き合わせで外の変更が見つかり、作れない', 'mkMerge', '', () => S.externals.length > 0],
      [2, 'erin', 'external', '', 'PR #41 を「取り込む」（差分に署名）', 'importExt', 'E-1', st('E-1', 'imported')],
      [2, 'erin', 'external', '', 'ブランチ try-dark-theme を「見送る」（理由だけ）', 'skipExt', 'E-2', st('E-2', 'skipped')],
      [2, 'erin', 'external', '', 'main に直接入ったコミットを「取り込む」。取り込みのマージチケットができる', 'importExt', 'E-3', () => !!f('E-3').merge],
      [3, 'erin', 'merge', 'M-1', '取り込みのマージチケットを提出する', 'submitMerge', 'M-1', st('M-1', 'submitted')],
      askFirst(3, 'merge', 'M-1', 'outside'),
      [3, 'bob', 'merge', 'M-1', '承認する', 'approveMerge', 'M-1', () => !!f('M-1').sigs.approve, note('bob が取り込みの M-1 を承認した。パイプラインは記録だけする')],
      [3, 'erin', 'merge', 'M-1', 'パイプラインを待つ。「最新にする」で進みを取りに行く（自動で更新を入れてもよい）', 'refresh', '', st('M-1', 'done'), { wait: 'M-1' }],
      ...mergeAgain('M-2', 4)],
      check: () => [['止まる理由が片づいた', !G.blocked()], ['外の PR がマージに入った', S.main.includes(f('E-1').commit)], ['見送りは署名なし', !f('E-2').sigs]] },
    'lib-relfail': { ...LIB, title: 'リリースの失敗', from: AT_REL_WAIT, setup: () => { S.flags.relFail = true; }, names: { 1: '失敗と自動の戻し' }, steps: [
      [1, 'erin', 'release', 'R-2', 'デプロイが失敗し、パイプラインが前のバージョンに戻す。「結果の報告」のタブを読む。「最新にする」で進みを取りに行く（自動で更新を入れてもよい）', 'refresh', '', st('R-2', 'failed'), { wait: 'R-2' }]],
      check: () => [['R-1 に戻った', S.running.release === 'R-1']] },
    'lib-night': { ...LIB, title: '夜の戻し（1 人で戻せる）', from: BEFORE_QA, setup: () => { S.flags.noMigration = true; }, names: { 1: '1 人で戻す' }, steps: [
      [1, 'erin', 'release', 'R-2', '夜、R-2 にしてから一覧の表示が遅いと連絡が来た。「R-1 に戻す」を押す。途中がすべて「はい」なので、erin の署名だけで戻る', 'rollback', 'R-1', () => !!f('R-3')?.sigs.rollback],
      [1, 'erin', 'release', 'R-3', '戻しを待つ。「最新にする」で進みを取りに行く（自動で更新を入れてもよい）', 'refresh', '', st('R-3', 'done'), { wait: 'R-3' }]],
      check: () => [['R-3 で R-1 のスナップショットに戻った', S.running.release === 'R-3' && S.running.commit === f('R-1').commit]] },
    'lib-night-no': { ...LIB, title: '夜の戻し（「いいえ」をまたぐ）', from: BEFORE_QA, names: { 1: '1 人では戻せない' }, steps: [
      [1, 'erin', 'release', 'R-2', '夜、R-2 にしてから一覧の表示が遅いと連絡が来た。「R-1 に戻す」を押す。R-2 が「いいえ」なので、1 人では戻せない', 'rollback', 'R-1', () => !!f('R-3')?.needApproval],
      [1, 'erin', 'release', 'R-3', '戻すリリースを提出する', 'submitRelease', 'R-3', st('R-3', 'submitted')],
      askFirst(1, 'release', 'R-3', 'remain'),
      [1, 'bob', 'release', 'R-3', '承認する', 'approveRelease', 'R-3', () => !!f('R-3').sigs.approve, note('bob が、戻すリリース R-3 を承認した。戻しが始まった')],
      [1, 'erin', 'release', 'R-3', '戻しを待つ。「最新にする」で進みを取りに行く（自動で更新を入れてもよい）', 'refresh', '', st('R-3', 'done'), { wait: 'R-3' }]],
      check: () => [['承認を経て戻った', S.running.release === 'R-3' && !!f('R-3').sigs.approve]] },
    'lib-outdeploy': { ...LIB, title: '外でデプロイされたバージョン', from: BEFORE_QA, after: () => { S.flags.outDeploy = true; }, names: { 1: '見つける', 2: '戻す' }, steps: [
      [1, 'erin', 'external', '', '「突き合わせを動かす」。外でデプロイされたバージョンと、main から消されたコミットが見つかる', 'reconcile', '', () => S.externals.some((e) => e.kind === 'deploy')],
      [2, 'erin', 'external', '', '外でデプロイされたバージョンを「戻す」。R-2 のスナップショットへ 1 人で戻すリリースになる', 'rollbackDeploy', 'E-1', () => !!f('R-3')?.sigs.rollback],
      [2, 'erin', 'release', 'R-3', '戻しを待つ。「最新にする」で進みを取りに行く（自動で更新を入れてもよい）', 'refresh', '', st('R-3', 'done'), { wait: 'R-3' }]],
      check: () => [['R-2 のスナップショットに戻った', S.running.commit === f('R-2').commit]] },

    qa: { ...QA, title: '動いているバージョンから、証拠と署名を辿る', from: BEFORE_QA, steps: M.slice(BEFORE_QA),
      names: { 7: '証拠と署名を辿る' },
      check: () => [['監査のチェーンに変更チケットまで出る', JSON.stringify(S.audit?.tree ?? '').includes('C-1')]] },
    'qa-relfail': { ...QA, title: 'リリースの失敗を調べる', from: AT_REL_WAIT, setup: () => { S.flags.relFail = true; }, names: { 1: '失敗の報告を読む' }, steps: [
      [1, 'erin', 'release', 'R-2', 'デプロイを待つ。「最新にする」で進みを取りに行く（自動で更新を入れてもよい）', 'refresh', '', st('R-2', 'failed'), { ...note('R-2 のデプロイが失敗し、パイプラインが R-1 に自動で戻した'), wait: 'R-2' }],
      [1, 'dave', 'release', 'R-2', 'R-2 を開き、「結果の報告」のタブで、失敗したステップと AI の分析を読む。データの移行が走る前に戻ったことを確かめる', 'look', 'release/R-2', seen('dave', 'release/R-2')]],
      check: () => [['R-1 に戻った', S.running.release === 'R-1']] },
    'qa-lost': { ...QA, title: '失われたコミット', from: BEFORE_QA, after: () => { S.flags.outDeploy = true; }, names: { 1: '外の変更の片づけを待つ', 2: '辿る' }, steps: [
      [1, 'erin', 'external', '', '突き合わせを動かす', 'reconcile', '', () => S.externals.some((e) => e.kind === 'deploy'), note('突き合わせで、外でデプロイされたバージョンと、main から消されたコミットが見つかった')],
      [1, 'erin', 'external', '', '外でデプロイされたバージョンを戻す', 'rollbackDeploy', 'E-1', () => !!f('R-3')?.sigs.rollback, note('erin が、外でデプロイされたバージョンを、R-2 のスナップショットへ戻し始めた')],
      [1, 'erin', 'release', 'R-3', '戻しを待つ。「最新にする」で進みを取りに行く（自動で更新を入れてもよい）', 'refresh', '', st('R-3', 'done'), { ...note('戻しが終わった。動いているバージョンは R-3（R-2 のスナップショット）'), wait: 'R-3' }],
      [2, 'dave', 'audit', '', '監査の画面で「動いているバージョンから辿る」。消されたコミットに「失われた」の印が出る', 'trace', '', () => !!S.audit]],
      check: () => [['失われた印が出る', JSON.stringify(S.audit?.tree ?? '').includes('"lost":true')]] },
  };
})(window.G);
