// 状態、時間、署名、共通のユーティリティ。チケットごとの遷移は model/、画面は screens/、台本は script.js。
(function (G) {
  const { esc, sha } = G;
  const S = G.state = {};

  // ---------- 時間（台本の早送りのために、待ちを 1 か所で扱う） ----------
  let Q = [], now = 0, speed = 1;
  G.later = (ms, fn) => { Q.push({ due: now + ms / speed, fn, n: Q.length }); };
  G.tick = (dt) => { now += dt; let ran = false; for (;;) { Q.sort((a, b) => a.due - b.due || a.n - b.n); if (!Q.length || Q[0].due > now) break; Q.shift().fn(); ran = true; } return ran; };
  G.flush = () => { let guard = 0; while (Q.length && guard++ < 5000) { Q.sort((a, b) => a.due - b.due || a.n - b.n); const t = Q.shift(); now = Math.max(now, t.due); t.fn(); } };
  G.busy = () => Q.length > 0;
  G.setSpeed = (v) => { speed = v; };
  const clock = () => { const m = S.clock; return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
  const adv = (m) => { S.clock += m; };
  G.clock = clock;

  G.reset = () => { Q = []; now = 0; for (const k of Object.keys(S)) delete S[k]; Object.assign(S, G.seed()); };

  // ---------- 小さなユーティリティ ----------
  const nid = (p) => `${p}-${++S.seq[p]}`;
  G.find = (id) => S.changes.find((x) => x.id === id) || S.works.find((x) => x.id === id) || S.merges.find((x) => x.id === id) || S.releases.find((x) => x.id === id) || S.externals.find((x) => x.id === id);
  G.series = (id) => S.series.find((x) => x.id === id);
  G.sig = (id) => S.ledger.find((x) => x.id === id);
  G.short = (h) => String(h).slice(0, 7);
  const toast = (text, ng = false) => { S.toast = { text, ng }; G.later(3800, () => { if (S.toast?.text === text) S.toast = null; }); };
  G.toast = toast;
  const hist = (o, who, text, kind = '') => { (o.hist ??= []).push({ at: clock(), who, text, kind }); };
  const ai = (user, text, choice) => { S.conv[user].push({ me: false, text, choice }); };
  const addCommit = (label, msg, from, parents, extra = {}) => { const id = sha(label + S.clock + Math.random()); S.commits[id] = { id, label, msg, from, parents, lost: false, ...extra }; return id; };
  G.head = () => S.main[S.main.length - 1];
  const seriesHead = (s) => s.adopted.length ? s.adopted[s.adopted.length - 1] : s.base;

  // ---------- 署名（passkey）。auto（代わりに押す、自己試験、ほかの人の自動のステップ）のときだけ、推奨の答えで即座に署名する。人の画面には、推奨の答えで署名するボタンを置かない ----------
  // spec: { kind, title, target: [[k, v]], checklist, reason, yesno, system: [[label, ok]], onSign(sigId) }
  const dkey = (m) => `${m.kind ?? m.reason}|${m.targetId ?? m.title}`;
  const draft = (spec) => S.signDraft?.[dkey(spec)];
  G.askSign = (spec) => {
    const cl = spec.checklist ? G.CHECKLISTS[spec.checklist].items : [];
    const d = draft(spec); // 閉じる前に選んだ答え（同じチケットの同じ署名なら戻す）
    S.modal = { ...spec, at: `${S.role}:${S.route}/${S.arg}`, answers: d?.answers ?? cl.map(() => null), reasonSel: d?.reasonSel ?? null, reasonText: d?.reasonText ?? '' };
    if (G.auto) G.confirmSign(true);
  };
  G.askReason = (spec) => { // 署名を求めない記録: 理由だけを選ぶ
    const d = draft(spec);
    S.modal = { ...spec, at: `${S.role}:${S.route}/${S.arg}`, record: true, reasonSel: d?.reasonSel ?? null, reasonText: d?.reasonText ?? '' };
    if (G.auto) G.confirmSign(true);
  };
  G.confirmSign = (useRec) => {
    const m = S.modal; if (!m) return;
    const cl = m.checklist ? G.CHECKLISTS[m.checklist].items : [];
    if (useRec) { m.answers = cl.map((i) => i.rec); if (m.reason) m.reasonSel = m.reasonPick ?? G.REASONS[m.reason].opts[0]; }
    if (m.answers?.some((a) => a == null) || (m.reason && !m.reasonSel)) { toast('すべての項目に答えてください', true); return; }
    if ((m.system || []).some(([, ok]) => !ok)) { toast('システムの確認を満たさないので、署名できない', true); return; }
    if (m.answers?.some((a) => a === 'いいえ')) { toast('「いいえ」の項目があるので、署名できない（決まり F）。直してから、もう一度署名する', true); return; } // 項目は、どれも署名の前に満たすべきこと
    S.modal = null; if (S.signDraft) delete S.signDraft[dkey(m)];
    if (m.record) { m.onSign({ reason: m.reasonSel, note: m.reasonText }); return; }
    const answers = [...(m.yesno ? [[m.yesno[0], m.yesno[1]]] : []), ...cl.map((i, k) => [i.q, m.answers[k]])];
    const s = { id: 'sig-' + (S.ledger.length + 1), kind: m.kind, by: S.role, at: clock(), target: m.targetId, hash: sha(m.kind + S.role + m.targetId + JSON.stringify(m.target) + S.clock, 16), answers, prev: m.prev ?? null, reason: m.reasonSel ?? null };
    S.ledger.push(s);
    m.onSign(s.id, s);
  };
  G.cancelSign = () => { const m = S.modal; if (m) (S.signDraft ??= {})[dkey(m)] = { answers: m.answers, reasonSel: m.reasonSel, reasonText: m.reasonText }; S.modal = null; };

  // ---------- 共通のステップの流れ ----------
  const runPipe = (o, stages, failAt, done) => {
    o.pipe = stages.map((n) => ({ n, st: 'wait', out: '' })); let t = 0;
    for (let i = 0; i < stages.length; i++) {
      t += 900;
      G.later(t - 450, () => { if (o.pipe[i]) o.pipe[i].st = 'run'; });
      G.later(t, () => {
        if (o.halted) return;
        adv(3);
        if (failAt && failAt[0] === i) { o.pipe[i].st = 'fail'; o.pipe[i].out = failAt[1]; o.halted = true; done(false, i); return; }
        o.pipe[i].st = 'done'; if (i === stages.length - 1) done(true);
      });
    }
  };
  const lastDone = () => [...S.releases].reverse().find((r) => r.state === 'done' && r.kind !== 'import');

  // ---------- 取得（バックグラウンドで動くものは、画面が取りに行った時点の値で見せる） ----------
  // AI の作業はアプリと別の隔離された場所で、パイプラインは Step Functions や CodeBuild で動く。画面は、アプリの API を通して取りに行くしかない。
  // 取りに行くのは、画面を開いたとき、自分の操作の後、「最新にする」、自動の更新（入れているときだけ）。自分の操作の結果は、取得を待たずに出す
  const JOB = ['state', 'log', 'meter', 'stop', 'result', 'pipe', 'report', 'halted'];
  const pick = (o) => JSON.stringify(Object.fromEntries(JOB.filter((k) => k in o).map((k) => [k, o[k]])));
  const jobs = () => [...S.works, ...S.merges, ...S.releases];
  G.fetch = (u = S.role) => {
    const m = ((S.snap ??= {})[u] = {});
    for (const o of jobs()) m[o.id] = { f: pick(o), hist: o.hist?.length ?? 0 };
    (S.snapRun ??= {})[u] = { ...S.running }; (S.snapAt ??= {})[u] = clock();
  };
  // 写しがあれば、バックグラウンドで動く項目だけを写しの値に重ねる。記録は、取得までの行と、自分の操作の行を出す
  G.view = (o) => {
    const x = o && S.snap?.[S.role]?.[o.id]; if (!x) return o;
    return { ...o, ...JSON.parse(x.f), hist: (o.hist ?? []).filter((h, i) => i < x.hist || h.who === S.role) };
  };
  G.viewRunning = () => S.snapRun?.[S.role] ?? S.running;
  G.fetchedAt = () => S.snapAt?.[S.role] ?? '';
  G.fresh = (u, id) => { const o = G.find(id); const x = S.snap?.[u]?.[id]; return !!o && !!x && x.f === pick(o); };
  G.busyJobs = () => jobs().some((o) => { const v = G.view(o); return v.state === 'running' || (v.state === 'approved' && o.id[0] === 'W'); });

  // 分けたファイルが使う共通のユーティリティ
  G.u = { clock, adv, nid, toast, hist, ai, addCommit, seriesHead, runPipe, lastDone };
})(window.G);
