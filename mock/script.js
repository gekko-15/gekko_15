// 台本。本線（場面 1〜7）で 4 種類のチケットを最後まで通し、分岐（B1〜B10）は本線の途中から始める。
// 1 手: [場面, 誰が, 画面, 引数, 何をするか, 操作, 操作の引数, 済んだかの判定]。操作が null の手は待つだけ（代わりに押すと早送り）
(function (G) {
  const S = G.state; const f = (id) => G.find(id);
  const st = (id, s) => () => f(id)?.state === s;
  const has = (id) => () => !!f(id);
  const choiceShown = (u, n) => () => S.conv[u].filter((m) => m.choice).length >= n;

  const M = [
    [1, 'alice', 'talk', '', '会話で「送る」を押し、困りごとを話す', 'talkSay', '', choiceShown('alice', 1)],
    [1, 'alice', 'talk', '', 'AI の推奨「一覧で、期限切れの行を目立たせる」を選ぶ。C-1 ができる', 'talkFile', 'a1', has('C-1')],
    [1, 'alice', 'talk', '', '続けて「送る」を押す。AI が似た C-0 を知らせる', 'talkSay', '', choiceShown('alice', 2)],
    [1, 'alice', 'talk', '', '推奨「新しく起こし、C-0 は取り下げて吸収する」を選ぶ。理由を選んで取り下げを記録する', 'talkFile', 'a2', () => !!f('C-2') && !!f('C-0').withdrawn],
    [1, 'bob', 'talk', '', 'bob に切り替え、「チケットにして」と頼む', 'talkSay', '', choiceShown('bob', 1)],
    [1, 'bob', 'talk', '', '下書きで起票する。C-3 ができる', 'talkFile', 'b1', has('C-3')],
    [2, 'alice', 'tickets', '', 'AI の推奨「C-1 と C-2 を束ねる」を選ぶ。作業チケット W-1 の下書きができる', 'mkWork', '0', has('W-1')],
    [2, 'alice', 'work', 'W-1', 'AI の指摘（測れない達成の基準）に、推奨の直し方で答える', 'fixWarn', 'W-1|0', () => f('W-1')?.warn === null],
    [2, 'alice', 'work', 'W-1', '「提出する」を押し、チェックリストに答えて passkey で署名する', 'submitWork', 'W-1', st('W-1', 'submitted')],
    [3, 'bob', 'tickets', '', 'AI の推奨「C-3 を系列『記録の画面』の上で束ねる」を選ぶ', 'mkWork', '0', has('W-2')],
    [3, 'bob', 'work', 'W-2', 'W-2 を提出する', 'submitWork', 'W-2', st('W-2', 'submitted')],
    [3, 'bob', 'work', 'W-2', '自分で「承認する」を押してみる。署名は受け付けられない', 'approveWork', 'W-2', () => S.ledger.some((s) => s.target === 'W-2' && s.rejected)],
    [3, 'carol', 'work', 'W-1', 'carol に切り替え、W-1 を承認する。全自動の作業が始まる', 'approveWork', 'W-1', () => !!f('W-1').sigs.approve],
    [3, 'carol', 'work', 'W-2', 'W-2 を承認する', 'approveWork', 'W-2', () => !!f('W-2').sigs.approve],
    [4, 'alice', 'work', 'W-1', 'AI の作業を見守る。作る AI と確かめる AI が往復し、テストは AI の外で走る', null, '', () => f('W-1').state !== 'running'],
    [4, 'alice', 'work', 'W-1', 'レビュー待ち。「引き継ぐ」を押す（ここだけ直して）', 'startCont', 'W-1', () => !!S.cont || f('W-1').state === 'inherited'],
    [4, 'alice', 'work', 'W-1', 'AI の範囲の判定を読み、「署名して続ける」。承認者を待たない', 'signCont', '', has('W-3')],
    [4, 'alice', 'work', 'W-3', '引き継いだ作業を待つ', null, '', () => f('W-3').state !== 'running'],
    [4, 'alice', 'work', 'W-3', '差分と証拠を見て「採用する」', 'adopt', 'W-3', st('W-3', 'adopted')],
    [4, 'bob', 'work', 'W-2', 'bob に切り替え、W-2 を採用する', 'adopt', 'W-2', st('W-2', 'adopted')],
    [5, 'alice', 'tickets', '', '「マージチケットを AI と作る」。突き合わせが動き、AI が区切りを推奨する', 'mkMerge', '', has('M-1')],
    [5, 'alice', 'merge', 'M-1', '束ねる結果（前の結果が自動で入る）を確かめ、提出する', 'submitMerge', 'M-1', st('M-1', 'submitted')],
    [5, 'bob', 'merge', 'M-1', 'bob に切り替え、承認する。結果の一部を採用した本人でも承認できる理由を読む', 'approveMerge', 'M-1', () => !!f('M-1').sigs.approve],
    [5, 'bob', 'merge', 'M-1', 'パイプラインを待つ', null, '', () => ['done', 'failed'].includes(f('M-1').state)],
    [6, 'bob', 'tickets', '', '「リリースチケットを AI と作る」', 'mkRelease', '', has('R-2')],
    [6, 'bob', 'release', 'R-2', 'AI の案と根拠のファイルを確かめ、「失敗時に戻せる」に答える', 'setRev', () => `R-2|${f('R-2').proposal}`, () => !!f('R-2').reversible],
    [6, 'bob', 'release', 'R-2', '提出する', 'submitRelease', 'R-2', st('R-2', 'submitted')],
    [6, 'carol', 'release', 'R-2', 'carol に切り替え、承認する', 'approveRelease', 'R-2', () => !!f('R-2').sigs.approve],
    [6, 'carol', 'release', 'R-2', 'デプロイを待ち、AI の報告を読む', null, '', () => ['done', 'failed'].includes(f('R-2').state)],
    [7, 'dave', 'audit', '', 'dave に切り替え、「動いている版から辿る」', 'trace', '', () => !!S.audit],
  ];
  const idx = (pred) => M.findIndex(pred);
  const AFTER_W1_APPROVE = idx((s) => s[5] === 'approveWork' && s[6] === 'W-1') + 1;
  const AFTER_W1_REVIEW = idx((s) => s[5] === null && s[3] === 'W-1') + 1;
  const BEFORE_MERGE = idx((s) => s[5] === 'mkMerge');
  const AT_REL_WAIT = idx((s) => s[5] === null && s[3] === 'R-2');
  const BEFORE_AUDIT = idx((s) => s[5] === 'trace');
  // 直した後にもう一度マージする 4 手（場面の番号 n）
  const mergeAgain = (id, n) => [
    [n, 'alice', 'tickets', '', 'もう一度「マージチケットを AI と作る」', 'mkMerge', '', has(id)],
    [n, 'alice', 'merge', id, '提出する', 'submitMerge', id, st(id, 'submitted')],
    [n, 'bob', 'merge', id, 'bob に切り替え、承認する', 'approveMerge', id, () => !!f(id).sigs.approve],
    [n, 'bob', 'merge', id, 'パイプラインを待つ', null, '', st(id, 'done')],
  ];

  G.SCENES = {
    main: { title: '本線: 4 種類のチケットを最後まで通す', from: 0, steps: M,
      names: { 1: '起票（変更チケット）', 2: '作業の計画と提出', 3: '承認と、自分での承認の拒否', 4: '実行、引き継ぎ、採用', 5: 'マージ', 6: 'リリース', 7: '監査' },
      check: () => [['C-1、C-2、C-3 が完了', ['C-1', 'C-2', 'C-3'].every((c) => G.changeState(f(c)).st === '完了')], ['C-0 が取り下げ', G.changeState(f('C-0')).st === '取り下げ'], ['R-2 が動いている', S.running.release === 'R-2'], ['bob の自分での承認を拒んだ', S.ledger.some((s) => s.rejected)], ['監査の鎖に変更チケットまで出る', JSON.stringify(S.audit?.tree ?? '').includes('C-1')]] },
    B1: { title: 'B1 中断', from: AFTER_W1_APPROVE, names: { 1: '中断' }, steps: [
      [1, 'carol', 'work', 'W-1', '作業中の W-1 を「中断する」。理由を選んで署名する', 'interrupt', 'W-1', () => f('W-1').stop?.kind === 'interrupt'],
      [1, 'alice', 'work', 'W-1', 'alice に切り替え、止まった理由を見て「捨てる」', 'discard', 'W-1', st('W-1', 'discarded')]],
      check: () => [['中断の署名がある', !!f('W-1').sigs.interrupt], ['C-1 が未着手に戻る', G.changeState(f('C-1')).st === '未着手']] },
    B2: { title: 'B2 打ち切り', from: AFTER_W1_APPROVE, setup: () => { S.flags.cutoff = true; }, names: { 1: '打ち切り' }, steps: [
      [1, 'alice', 'work', 'W-1', '費用の計器が上限を超え、AI の外の見張り役が止めるのを見る', null, '', () => f('W-1').state !== 'running'],
      [1, 'alice', 'work', 'W-1', '止まった理由を読み、「捨てる」', 'discard', 'W-1', st('W-1', 'discarded')]],
      check: () => [['打ち切りで止まった', f('W-1').stop?.kind === 'cutoff']] },
    B3: { title: 'B3 捨てる、系列の放棄', from: AFTER_W1_REVIEW, names: { 1: '捨てる、放棄' }, steps: [
      [1, 'alice', 'work', 'W-1', '「捨てる」を押し、理由を選ぶ', 'discard', 'W-1', st('W-1', 'discarded')],
      [1, 'alice', 'series', '', '作業の系列の画面で、系列を放棄する', 'abandon', 'S-1', () => !!G.series('S-1').abandoned]],
      check: () => [['C-1 が未着手に戻る', G.changeState(f('C-1')).st === '未着手'], ['系列を放棄した', !!G.series('S-1').abandoned]] },
    B4: { title: 'B4 目的を変える引き継ぎ', from: AFTER_W1_REVIEW, names: { 1: '目的を変える' }, steps: [
      [1, 'alice', 'work', 'W-1', '「引き継ぐ」を押す', 'startCont', 'W-1', () => !!S.cont],
      [1, 'alice', 'work', 'W-1', '「目的を変える」を押す。提出と承認の流れに移る', 'changePurpose', '', has('W-3')],
      [1, 'alice', 'work', 'W-3', '目的を変えた計画を提出する', 'submitWork', 'W-3', st('W-3', 'submitted')],
      [1, 'carol', 'work', 'W-3', 'carol に切り替え、承認する', 'approveWork', 'W-3', () => !!f('W-3').sigs.approve],
      [1, 'alice', 'work', 'W-3', '作業を待つ', null, '', () => f('W-3').state !== 'running']],
      check: () => [['引き継いだ作業に承認の署名がある', !!f('W-3').sigs.approve], ['範囲内の引き継ぎの署名はない', !f('W-3').sigs.cont]] },
    B5: { title: 'B5 マージの衝突', from: BEFORE_MERGE, setup: () => { S.flags.conflict = true; }, names: { 1: '衝突で失敗', 2: '直す作業', 3: 'もう一度マージ' }, steps: [
      [1, 'alice', 'tickets', '', '「マージチケットを AI と作る」', 'mkMerge', '', has('M-1')],
      [1, 'alice', 'merge', 'M-1', '提出する', 'submitMerge', 'M-1', st('M-1', 'submitted')],
      [1, 'bob', 'merge', 'M-1', 'bob に切り替え、承認する', 'approveMerge', 'M-1', () => !!f('M-1').sigs.approve],
      [1, 'bob', 'merge', 'M-1', 'パイプラインが衝突で失敗する。main は変わらない', null, '', st('M-1', 'failed')],
      [2, 'alice', 'merge', 'M-1', 'alice に切り替え、AI の下書きで直す作業チケットを起こす（根拠は失敗したマージチケット）', 'mkFix', 'M-1', has('W-4')],
      [2, 'alice', 'work', 'W-4', '提出する', 'submitWork', 'W-4', st('W-4', 'submitted')],
      [2, 'carol', 'work', 'W-4', 'carol に切り替え、承認する', 'approveWork', 'W-4', () => !!f('W-4').sigs.approve],
      [2, 'alice', 'work', 'W-4', '作業を待つ', null, '', () => f('W-4').state !== 'running'],
      [2, 'alice', 'work', 'W-4', '衝突を解いた部分の差分に署名して採用する（main を 2 つ目の親に持つ）', 'adopt', 'W-4', st('W-4', 'adopted')],
      ...mergeAgain('M-2', 3)],
      check: () => [['M-1 は失敗', f('M-1').state === 'failed'], ['M-2 でマージした', f('M-2')?.state === 'done'], ['直す作業の採用は 2 つの親', S.commits[f('W-4').result.commit].parents.length === 2]] },
    B6: { title: 'B6 外の変更', from: BEFORE_MERGE, setup: () => { S.flags.ext = true; }, names: { 1: '見つける', 2: '扱いを選ぶ', 3: '取り込みのマージ', 4: 'マージ' }, steps: [
      [1, 'alice', 'tickets', '', '「マージチケットを AI と作る」。突き合わせで外の変更が見つかり、作れない', 'mkMerge', '', () => S.externals.length > 0],
      [2, 'alice', 'external', '', 'PR #41 を「取り込む」（差分に署名）', 'importExt', 'E-1', st('E-1', 'imported')],
      [2, 'alice', 'external', '', 'ブランチ try-dark-theme を「見送る」（理由だけ）', 'skipExt', 'E-2', st('E-2', 'skipped')],
      [2, 'alice', 'external', '', 'main に直接入ったコミットを「取り込む」。取り込みのマージチケットができる', 'importExt', 'E-3', () => !!f('E-3').merge],
      [3, 'alice', 'merge', 'M-1', '取り込みのマージチケットを提出する', 'submitMerge', 'M-1', st('M-1', 'submitted')],
      [3, 'carol', 'merge', 'M-1', 'carol に切り替え、承認する。パイプラインは記録だけ', 'approveMerge', 'M-1', () => !!f('M-1').sigs.approve],
      [3, 'carol', 'merge', 'M-1', 'パイプラインを待つ', null, '', st('M-1', 'done')],
      ...mergeAgain('M-2', 4)],
      check: () => [['止まる理由が片づいた', !G.blocked()], ['外の PR がマージに入った', S.main.includes(f('E-1').commit)], ['見送りは署名なし', !f('E-2').sigs]] },
    B7: { title: 'B7 リリースの失敗', from: AT_REL_WAIT, setup: () => { S.flags.relFail = true; }, names: { 1: '失敗と自動の戻し' }, steps: [
      [1, 'carol', 'release', 'R-2', 'デプロイが失敗し、パイプラインが前の版に戻す。AI の報告を読む', null, '', st('R-2', 'failed')]],
      check: () => [['R-1 に戻った', S.running.release === 'R-1']] },
    B8: { title: 'B8 夜の戻し（1 人で戻せる）', from: BEFORE_AUDIT, setup: () => { S.flags.noMigration = true; }, names: { 1: '1 人で戻す' }, steps: [
      [1, 'bob', 'release', 'R-2', '夜。bob 1 人で「R-1 に戻す」。途中がすべて「はい」なので署名だけで戻る', 'rollback', 'R-1', () => !!f('R-3')?.sigs.rollback],
      [1, 'bob', 'release', 'R-3', '戻しを待つ', null, '', st('R-3', 'done')]],
      check: () => [['R-3 で R-1 の断面に戻った', S.running.release === 'R-3' && S.running.commit === f('R-1').commit]] },
    B9: { title: 'B9 夜の戻し（「いいえ」をまたぐ）', from: BEFORE_AUDIT, names: { 1: '1 人では戻せない' }, steps: [
      [1, 'bob', 'release', 'R-2', '「R-1 に戻す」を押す。R-2 が「いいえ」なので 1 人では戻せない', 'rollback', 'R-1', () => !!f('R-3')?.needApproval],
      [1, 'bob', 'release', 'R-3', '戻すリリースを提出する', 'submitRelease', 'R-3', st('R-3', 'submitted')],
      [1, 'carol', 'release', 'R-3', 'carol に切り替え、承認する', 'approveRelease', 'R-3', () => !!f('R-3').sigs.approve],
      [1, 'carol', 'release', 'R-3', '戻しを待つ', null, '', st('R-3', 'done')]],
      check: () => [['承認を経て戻った', S.running.release === 'R-3' && !!f('R-3').sigs.approve]] },
    B10: { title: 'B10 外でデプロイされた版、失われたコミット', from: BEFORE_AUDIT, after: () => { S.flags.outDeploy = true; }, names: { 1: '見つける', 2: '戻す', 3: '監査' }, steps: [
      [1, 'alice', 'external', '', '「突き合わせを動かす」。外でデプロイされた版と、消されたコミットが見つかる', 'reconcile', '', () => S.externals.some((e) => e.kind === 'deploy')],
      [2, 'alice', 'external', '', '外でデプロイされた版を「戻す」。R-2 の断面へ 1 人で戻すリリースになる', 'rollbackDeploy', 'E-1', () => !!f('R-3')?.sigs.rollback],
      [2, 'alice', 'release', 'R-3', '戻しを待つ', null, '', st('R-3', 'done')],
      [3, 'dave', 'audit', '', 'dave に切り替え、辿る。消されたコミットに「失われた」の印が出る', 'trace', '', () => !!S.audit]],
      check: () => [['R-2 の断面に戻った', S.running.commit === f('R-2').commit], ['失われた印が出る', JSON.stringify(S.audit?.tree ?? '').includes('"lost":true')]] },
  };
})(window.G);
