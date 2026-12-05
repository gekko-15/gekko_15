// 作業チケット
(function (G) {
  const { sha } = G; const S = G.state;
  const { clock, adv, nid, toast, hist, ai, addCommit, seriesHead, runPipe, lastDone } = G.u;
  const PLANS = {
    'C-1': {
      title: '期限切れの見える化と、期限の延長',
      purpose: '期限切れの貸し出しを一覧で分かるようにし、利用者が自分で返却の期限を延ばせるようにする',
      goal: '一覧で期限切れの行が分かり、貸し出しの画面から期限を 1 回だけ 7 日延ばせる',
      done: ['期限切れの行に印と「期限切れ」の文字が出る E2E テストが通る', '利用者が期限を 1 回だけ 7 日延ばせる E2E テストが通る', '一覧が見やすくなる'],
      cutoff: { cost: 8, time: 120, rounds: 6 },
      steps: ['一覧の行に、期限切れの判定を足す', '貸し出しに延長の回数の列を足す（データの移行）', '延長のボタンと API を足す', 'E2E テストを足す'],
      warn: { idx: 2, text: '「一覧が見やすくなる」は、結果を見て満たしたかを判定できません。', opts: [['「期限切れの行が、色だけに頼らず記号と文字でも分かる」に直す', '画面の確認で判定でき、色の見分けにくい人にも届く', true], ['基準から外す', '残りの 2 つで目的は確かめられるが、見せ方の質は問わなくなる', false]] },
      files: ['web/loans/LoanList.tsx', 'web/loans/ExtendButton.tsx', 'api/loans.ts', 'db/migrate/0007_add_extend_count.sql', 'e2e/loans-overdue.spec.ts', 'e2e/extend.spec.ts'], migration: 'db/migrate/0007_add_extend_count.sql',
    },
    'C-3': {
      title: '貸し出しの記録の CSV の書き出し',
      purpose: '絞り込んだ貸し出しの記録を、CSV で書き出せるようにする',
      goal: '記録の画面の「CSV で書き出す」で、絞り込みの結果がそのまま CSV になる',
      done: ['絞り込みの結果と同じ行の CSV が書き出せる E2E テストが通る', '日本語の列名が文字化けしない（BOM つき UTF-8）'],
      cutoff: { cost: 6, time: 90, rounds: 5 },
      steps: ['書き出しの API を足す', '記録の画面にボタンを足す', 'E2E テストを足す'],
      files: ['api/records-export.ts', 'web/records/ExportButton.tsx', 'e2e/records-export.spec.ts'],
    },
  };
  const runProfile = (w) => {
    if (w.kind === 'cont') return [[['make', `作る AI: 足した手順「${w.plan.steps[w.plan.steps.length - 1]}」に取りかかる`], ['make', '作る AI: web/loans/ExtendButton.tsx と api/loans.ts を直し、期限切れなら延長を断る E2E テストを e2e/extend.spec.ts に足した'], ['tool', 'MCP サーバーの run_tests を呼んだ（ワーキングコピーを渡す）'], ['ext', 'ビルド環境（AI の外）: 依存を取得、ビルド、テスト 49 件すべて通過', 'ok'], ['check', '確かめる AI: 達成の基準 1〜3 と、足した手順を満たしたと判定。証拠: e2e/loans-overdue.spec.ts、e2e/extend.spec.ts']]];
    if (w.kind === 'fix') return [[['make', '作る AI: main の変更を系列に取り込む。衝突は web/loans/LoanList.tsx の 1 か所'], ['make', '作る AI: 両方の変更を残す形で衝突を解いた'], ['tool', 'MCP サーバーの run_tests を呼んだ'], ['ext', 'ビルド環境（AI の外）: テスト 52 件すべて通過', 'ok'], ['check', '確かめる AI: 達成の基準を満たしたと判定。証拠: テストの結果']]];
    if (w.kind === 'revert') return [[['make', '作る AI: 打ち消す対象のコミットを revert した'], ['tool', 'MCP サーバーの run_tests を呼んだ'], ['ext', 'ビルド環境（AI の外）: テストすべて通過', 'ok'], ['check', '確かめる AI: 達成の基準を満たしたと判定']]];
    const f = w.plan.files || [];
    // 1 回目のターンで見つかる不具合。作業の中身に合わせる
    const bug = w.id === 'W-2' ? ['1 件失敗（日本語の列名が文字化け）', '文字化けは、達成の基準 2（BOM つき UTF-8）に合わない', 'BOM を付け'] : ['1 件失敗（期限の境界の日）', '境界の日の扱いが達成の基準に合わない', '境界の日を直し'];
    return [
      [['make', `作る AI: 手順 1「${w.plan.steps[0]}」に取りかかる`], ['make', `作る AI: ${f[0] ?? 'ファイル'} を書いた`], ['tool', 'MCP サーバーの run_tests を呼んだ（ワーキングコピーを渡す）'], ['ext', `ビルド環境（AI の外）: 依存を取得、ビルド、テスト 46 件中 45 件通過、${bug[0]}`, 'ng'], ['check', `確かめる AI: ${bug[1]}。作る AI に戻す`]],
      [['make', `作る AI: ${bug[2]}、残りの手順を進めた（${f.slice(1, 4).join('、')}）${w.id === 'W-1' ? '。延長のボタンは、貸し出しのすべての行に出す' : ''}`], ['tool', 'MCP サーバーの run_tests を呼んだ'], ['ext', `ビルド環境（AI の外）: テスト ${w.id === 'W-1' ? 48 : 47} 件すべて通過`, 'ok'], ['check', '確かめる AI: 達成の基準をすべて満たしたと判定。基準ごとに、テストの名前と結果を添えた']],
    ];
  };
  // 計画を写して作成するとき（続きの作業、直す作業）は、元の下書きの AI の指摘を持ち込まない
  G.mkWork = (user, changes, seriesId, opts = {}) => {
    const p = PLANS[changes[0]] || { title: G.find(changes[0])?.title ?? '作業', purpose: '', goal: '', done: [], cutoff: { cost: 6, time: 90, rounds: 5 }, steps: [], files: [] };
    let s = seriesId ? G.series(seriesId) : null;
    if (!s) { s = { id: nid('S'), by: user, name: p.title, adopted: [], base: G.head(), abandoned: null }; S.series.push(s); }
    const w = { id: nid('W'), title: p.title, changes, basis: opts.basis ?? null, by: user, series: s.id, state: 'draft', from: opts.from ?? null, kind: opts.kind ?? 'normal',
      plan: { purpose: p.purpose, goal: p.goal, done: [...p.done], cutoff: { ...p.cutoff }, steps: [...p.steps], start: { commit: seriesHead(s), agent: G.agentNow('worker') }, files: p.files, migration: p.migration },
      warn: p.warn && !opts.plan ? { ...p.warn } : null, sigs: {}, log: [], meter: { cost: 0, time: 0, rounds: 0 }, stop: null, result: null };
    Object.assign(w.plan, opts.plan || {});
    if (opts.title) w.title = opts.title;
    S.works.push(w); hist(w, user, 'AI の下書きで作成した');
    if (!opts.plan && !opts.kind) G.startPlanTalk(w); // 計画を AI との会話で詰める（model/plan.js）
    return w;
  };
  G.fixWarn = (wid, k) => {
    const w = G.find(wid);
    if (k === 0) w.plan.done[w.warn.idx] = '期限切れの行が、色だけに頼らず記号と文字でも分かる'; else w.plan.done.splice(w.warn.idx, 1);
    w.warn = null; // 記録は、計画の会話の答え（model/plan.js）として残す
  };
  const planHash = (p) => sha(JSON.stringify([p.purpose, p.goal, p.done]), 16);
  G.workSys = (w, phase) => {
    const s = G.series(w.series); const head = seriesHead(s);
    const out = [];
    if (phase === 'submit') {
      out.push([`打ち切りの基準が上限の内（費用 $${w.plan.cutoff.cost} ≦ $${G.LIMIT.cost}、${w.plan.cutoff.time} 分 ≦ ${G.LIMIT.time} 分、ターン ${w.plan.cutoff.rounds} ≦ ${G.LIMIT.rounds}）`, w.plan.cutoff.cost <= G.LIMIT.cost && w.plan.cutoff.time <= G.LIMIT.time && w.plan.cutoff.rounds <= G.LIMIT.rounds]);
      out.push([`出発のコミット ${G.short(w.plan.start.commit)} が、系列の最後の採用と同じ`, w.plan.start.commit === head]);
    } else if (phase === 'approve') {
      out.push([`出発のコミット ${G.short(w.plan.start.commit)} が、まだ系列の最後の採用`, w.plan.start.commit === head]);
      out.push(['中身が提出のときと同じ（ハッシュ）', true]);
    }
    return out;
  };
  G.submitWork = (wid) => {
    const w = G.find(wid);
    if (!G.planDone(w)) { toast('計画の項目を AI と確かめ終えてから提出する', true); return; }
    G.askSign({ kind: 'workSubmit', title: `${w.id} を提出する`, targetId: w.id, checklist: 'workSubmit', system: G.workSys(w, 'submit'),
      target: [['計画の文書のハッシュ', G.planDocHash(w)], ['出発のコミット', G.short(w.plan.start.commit)], ['エージェントのバージョン', w.plan.start.agent], ...(w.from ? [['元の作業の差分', w.from.diff]] : [])],
      onSign: (id) => { w.sigs.submit = id; w.state = 'submitted'; hist(w, S.role, '提出した（署名）', 'seal'); } });
  };
  G.approveWork = (wid) => {
    const w = G.find(wid);
    G.askSign({ kind: 'workApprove', title: `${w.id} を承認する`, targetId: w.id, checklist: 'workApprove', prev: w.sigs.submit, system: G.workSys(w, 'approve'),
      target: [['提出の署名', `${G.sig(w.sigs.submit).by}、${G.sig(w.sigs.submit).at}`], ['計画の文書のハッシュ', G.planDocHash(w)], ['出発のコミット', G.short(w.plan.start.commit)], ['エージェントのバージョン', w.plan.start.agent]],
      onSign: (id, s) => {
        if (G.sig(w.sigs.submit).by === S.role) { s.rejected = '提出した人と同じ人の承認'; hist(w, 'システム', `${S.role} の承認の署名を受け付けなかった: 提出した人と同じ人`, 'ng'); toast(`受け付けなかった: ${w.id} を提出したのは ${S.role} なので、承認できない（AI の外で確かめた）`, true); return; }
        w.sigs.approve = id; w.state = 'approved'; hist(w, S.role, '承認した（署名）', 'seal');
        hist(w, 'IdP', `作業のエージェントにトークンを発行した（scope: 作業、承認 ${id}、出発 ${G.short(w.plan.start.commit)}）`);
        G.startRun(w);
      } });
  };
  G.startRun = (w) => {
    w.state = 'running'; const run = w.run = sha(w.id + Math.random());
    const prof = runProfile(w); let t = 0;
    const lim = w.plan.cutoff; const cutoff = S.flags.cutoff && w.id === 'W-1';
    prof.forEach((round, ri) => {
      round.forEach(([who, text, res], li) => {
        t += 700;
        G.later(t, () => {
          if (w.run !== run || w.state !== 'running') return;
          if (cutoff && w.meter.cost > lim.cost) return;
          adv(2); w.log.push({ at: clock(), who, text, res });
          // 打ち切りの分岐では、費用を 1 行ごとに数え、ターンの途中でも上限を超えたら止める
          if (cutoff) w.meter.cost = +(w.meter.cost + 1.1).toFixed(1);
          if (li === round.length - 1 || (cutoff && w.meter.cost > lim.cost)) {
            if (li === round.length - 1) w.meter.rounds += 1;
            if (!cutoff) w.meter.cost = +(w.meter.cost + (w.kind === 'cont' ? 1.1 : 2.3)).toFixed(1);
            w.meter.time += 14;
            if (w.meter.cost > lim.cost || w.meter.rounds > lim.rounds || w.meter.time > lim.time) {
              w.log.push({ at: clock(), who: 'watch', text: `見張り役（AI の外）: 費用の見積もり $${w.meter.cost} が、打ち切りの基準 $${lim.cost} を超えた。作業を止めた`, res: 'ng' });
              w.stop = { kind: 'cutoff', text: `打ち切りの基準（費用 $${lim.cost}）に当たった。判定: AI の外の見張り役` }; w.state = 'review'; w.run = null;
              w.result = { commit: null, files: (w.plan.files || []).slice(0, 2), lines: 31, tests: '46 件中 45 件通過、1 件失敗', partial: true };
              hist(w, '見張り役', '打ち切りの基準に当たって止めた'); return;
            }
            if (ri === prof.length - 1) {
              w.stop = { kind: 'done', text: '達成の基準をすべて満たした（AI の判定）。証拠: AI の外のビルド環境で走らせたテストの結果' };
              w.state = 'review'; w.run = null;
              const files = w.kind === 'cont' ? ['web/loans/LoanList.tsx'] : (w.plan.files || []);
              w.result = { commit: null, files: w.from ? [...new Set([...(G.find(w.from.work).result?.files || []), ...files])] : files, lines: w.kind === 'cont' ? 54 : 42 + files.length * 7, tests: w.kind === 'cont' ? '49 件すべて通過' : 'すべて通過', migration: w.plan.migration };
              hist(w, '作業の AI', '達成の基準で止まり、レビュー待ちになった');
            }
          }
        });
      });
    });
  };
  G.interrupt = (wid) => {
    const w = G.find(wid); if (w.state !== 'running') { G.u.toast('作業はもう止まっていた。「最新にする」で今の状態を取りに行ってから操作する', true); return; } // 画面は取得した時点の値なので、押したときの今の状態で判定する
    G.askSign({ kind: 'interrupt', title: `${w.id} を中断する`, targetId: w.id, reason: 'interrupt', target: [['作業チケット', w.id], ['いまのターン', `${w.meter.rounds} 回目`]],
      onSign: (id) => { w.sigs.interrupt = id; w.run = null; w.state = 'review'; w.stop = { kind: 'interrupt', text: `${S.role} が中断した（理由: ${G.sig(id).reason}）` }; w.result = { commit: null, files: (w.plan.files || []).slice(0, 1), lines: 12, tests: '未実行', partial: true }; hist(w, S.role, '中断した（署名）', 'seal'); } });
  };
  G.canInterrupt = (w, u) => w.state === 'running' && ((w.sigs.approve && G.sig(w.sigs.approve).by === u) || (w.sigs.submit && G.sig(w.sigs.submit).by === u) || (w.sigs.cont && G.sig(w.sigs.cont).by === u));
  G.adopt = (wid) => {
    const w = G.find(wid); const s = G.series(w.series);
    const fix = w.kind === 'fix';
    G.askSign({ kind: 'adopt', title: `${w.id} の結果を採用する`, targetId: w.id, checklist: 'adopt', system: [['作業が系列の最後の採用の上にある', true]],
      target: [['差分のハッシュ', sha(w.id + 'diff', 16)], ['署名する差分', fix ? '衝突を解いた部分だけ（web/loans/LoanList.tsx の 1 か所）' : `${w.result.files.length} ファイル、${w.result.lines} 行`]],
      onSign: (id) => {
        const parents = fix ? [seriesHead(s), G.head()] : [seriesHead(s)];
        const c = addCommit(w.id, w.title + (fix ? '（main を取り込み、衝突を解いた）' : ''), { kind: 'adopt', id: w.id }, parents, { migration: w.result.migration });
        w.result.commit = c; s.adopted.push(c); w.sigs.adopt = id; w.state = 'adopted'; hist(w, S.role, '採用した（署名）', 'seal');
        if (S.flags.conflict && fix) S.flags.conflict = false;
      } });
  };
  G.discard = (wid) => {
    const w = G.find(wid);
    G.askReason({ title: `${w.id} の結果を捨てる`, reason: 'discard', targetId: w.id, reasonPick: w.stop?.kind === 'cutoff' ? 'やり直したほうが早い' : '方針が違う', onSign: ({ reason }) => { w.state = 'discarded'; w.discard = { reason, by: S.role, at: clock() }; hist(w, S.role, `捨てた: ${reason}`); } });
  };
  G.abandon = (sid) => {
    const s = G.series(sid);
    G.askReason({ title: `系列「${s.name}」を放棄する`, reason: 'abandon', targetId: sid, onSign: ({ reason }) => { s.abandoned = { reason, by: S.role, at: clock() }; } });
  };
  // 続きの作業: 読み取り専用の項目を写し、手順とメモだけを直す
  G.startCont = (wid) => { const w = G.find(wid); S.cont = { from: wid, add: w.id === 'W-1' ? '期限切れの貸し出しでは、延長のボタンを出さず、API も延長を断る' : '指摘の箇所を直す', memo: w.id === 'W-1' ? 'レビューで、期限切れの行にも延長のボタンが出ているのを見つけた。達成の基準には書いていなかったが、期限切れの後に延ばせてしまう' : '採用の前に、指摘の箇所だけ直したい', judged: null }; G.judgeCont(); };
  // 足した手順が目的の範囲内かを、AI が判定する。手順を書き換えるたびに判定し直す。モックでは「予告」を含む手順を範囲外とする
  G.judgeCont = () => {
    if (!S.cont) return; S.cont.judged = null; const add = S.cont.add;
    G.later(900, () => {
      if (!S.cont || S.cont.add !== add) return;
      S.cont.judged = /予告/.test(add)
        ? { ok: false, text: '範囲外。期限の前の予告は、目的（期限切れを一覧で分かるようにする、利用者が期限を延ばせる）に含まれない新しい機能。目的を変えて、提出と承認に移るのを推奨する' }
        : { ok: true, text: '範囲内。足した手順は、目的の「利用者が自分で返却の期限を延ばせる」の条件を直すだけで、触るのは同じファイル（延長のボタンと API）。新しい機能やファイルの種類を足さない' };
    });
  };
  G.contSys = (w) => { const used = w.meter; const c = w.plan.cutoff; return [[`計画の文書の目的、目標、達成の基準の節が元の承認と同じ（ハッシュ ${G.short(planHash(w.plan))}）`, true], [`打ち切りの基準の残りに収まる（費用の残り $${(c.cost - used.cost).toFixed(1)}、ターンの残り ${c.rounds - used.rounds}）`, c.cost - used.cost > 0 && c.rounds - used.rounds > 0]]; };
  G.signCont = () => {
    if (!S.cont?.judged?.ok) { G.u.toast('範囲外の手順は、開発者の署名だけでは続けられない。「目的を変える」で提出と承認に移る', true); return; }
    const w = G.find(S.cont.from); const add = S.cont.add;
    G.askSign({ kind: 'cont', title: `${w.id} の続きを作業させる`, targetId: w.id, checklist: 'cont', prev: w.sigs.approve, system: G.contSys(w),
      target: [['元の承認', `${G.sig(w.sigs.approve).by} の承認の署名につなぐ`], ['足した手順', add], ['元の作業の差分', sha(w.id + 'wip', 16)]],
      onSign: (id) => {
        const c = w.plan.cutoff;
        const n = G.mkWork(S.role, w.changes, w.series, { kind: 'cont', from: { work: w.id, diff: sha(w.id + 'wip', 16), memo: S.cont.memo }, title: w.title + '（続き）',
          plan: { purpose: w.plan.purpose, goal: w.plan.goal, done: [...w.plan.done], steps: [...w.plan.steps, add], cutoff: { cost: +(c.cost - w.meter.cost).toFixed(1), time: c.time - w.meter.time, rounds: c.rounds - w.meter.rounds }, files: w.plan.files, migration: w.plan.migration } });
        n.state = 'approved'; n.sigs.cont = id; n.approvedBy = w.sigs.approve; w.state = 'inherited'; w.next = n.id; S.cont = null;
        hist(n, S.role, '範囲内の続きの作業として署名した（承認者を待たない）', 'seal'); hist(w, S.role, `${n.id} で続きの作業を始めた`);
        hist(n, 'IdP', '元の承認と開発者の署名がそろったので、作業のエージェントにトークンを発行した');
        G.startRun(n); S.route = 'work'; S.arg = n.id;
      } });
  };
  G.changePurpose = () => { // 目的を変える: 提出と承認の流れに移る
    const w = G.find(S.cont.from);
    const n = G.mkWork(S.role, w.changes, w.series, { kind: 'normal', from: { work: w.id, diff: sha(w.id + 'wip', 16), memo: S.cont.memo }, title: w.title + '（目的を変えた続き）',
      plan: { purpose: w.plan.purpose + '。あわせて、期限の 3 日前に一覧で予告する', goal: w.plan.goal, done: [...w.plan.done, '期限の 3 日前の行に予告の印が出る E2E テストが通る'], steps: [...w.plan.steps, S.cont.add], cutoff: { ...w.plan.cutoff }, files: w.plan.files, migration: w.plan.migration } });
    w.state = 'inherited'; w.next = n.id; S.cont = null; hist(w, S.role, `${n.id} で、目的を変えて続きの作業を始めた`);
    S.route = 'work'; S.arg = n.id;
  };
})(window.G);
