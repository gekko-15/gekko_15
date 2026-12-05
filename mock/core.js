// 状態、時間、署名、共通の道具。チケットごとの遷移は model/、画面は screens/、台本は script.js。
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

  // ---------- 小さな道具 ----------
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

  // ---------- 署名（passkey）。auto のときは推奨の答えで即座に署名する ----------
  // spec: { kind, title, target: [[k, v]], checklist, reason, yesno, system: [[label, ok]], onSign(sigId) }
  G.askSign = (spec) => {
    const cl = spec.checklist ? G.CHECKLISTS[spec.checklist].items : [];
    S.modal = { ...spec, answers: cl.map(() => null), reasonSel: null, reasonText: '' };
    if (G.auto) G.confirmSign(true);
  };
  G.askReason = (spec) => { // 署名を求めない記録: 理由だけを選ぶ
    S.modal = { ...spec, record: true, reasonSel: null, reasonText: '' };
    if (G.auto) G.confirmSign(true);
  };
  G.confirmSign = (useRec) => {
    const m = S.modal; if (!m) return;
    const cl = m.checklist ? G.CHECKLISTS[m.checklist].items : [];
    if (useRec) { m.answers = cl.map((i) => i.rec); if (m.reason) m.reasonSel = m.reasonPick ?? G.REASONS[m.reason].opts[0]; }
    if (m.answers?.some((a) => a == null) || (m.reason && !m.reasonSel)) { toast('すべての項目に答えてください', true); return; }
    if ((m.system || []).some(([, ok]) => !ok)) { toast('システムの確認を満たさないので、署名できない', true); return; }
    S.modal = null;
    if (m.record) { m.onSign({ reason: m.reasonSel, note: m.reasonText }); return; }
    const answers = [...(m.yesno ? [[m.yesno[0], m.yesno[1]]] : []), ...cl.map((i, k) => [i.q, m.answers[k]])];
    const s = { id: 'sig-' + (S.ledger.length + 1), kind: m.kind, by: S.role, at: clock(), target: m.targetId, hash: sha(m.kind + S.role + m.targetId + JSON.stringify(m.target) + S.clock, 16), answers, prev: m.prev ?? null, reason: m.reasonSel ?? null };
    S.ledger.push(s);
    m.onSign(s.id, s);
  };
  G.cancelSign = () => { S.modal = null; };

  // ---------- 共通の段の流れ ----------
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

  // 分けたファイルが使う共通の道具
  G.u = { clock, adv, nid, toast, hist, ai, addCommit, seriesHead, runPipe, lastDone };
})(window.G);
