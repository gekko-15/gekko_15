// 会話のまとめ（会話の画面の右）。会話のコンテキストを、節ごとの上限の中に収めて持つ。
// 履歴ではなく今の状態として持ち、足すより置き換える。上限を超えたら縮める。縮めても、各行は根拠の発言の番号（src）を持ち続ける。
// 起きたことの全件は、左の会話とチケットの記録にある。まとめから外した行は S.talkLog に持ち続ける（画面には出さない）
(function (G) {
  const S = G.state;
  // 節と上限（行）。未決は縮めない（片付けるまで残す）
  G.CTX = [
    { k: 'purpose', title: 'この会話の目的', cap: 2 },
    { k: 'open', title: '未決と次にすること', cap: 4, keep: true },
    { k: 'decided', title: '決まったこと', cap: 5 },
    { k: 'facts', title: '分かったこと', cap: 4 },
    { k: 'qa', title: '質問と答え', cap: 3 },
  ];
  G.CTX_TOTAL = G.CTX.reduce((n, s) => n + s.cap, 0);
  const blank = () => ({ at: '', n: 0, packs: 0, sec: Object.fromEntries(G.CTX.map((s) => [s.k, []])) });
  G.ctx = (u) => ((S.ctx ??= {})[u] ??= blank());
  const uniq = (xs) => [...new Set(xs)].sort((a, b) => a - b);
  const log = (u, text) => ((S.talkLog ??= {})[u] ??= []).push({ at: G.clock(), id: '', text });

  // 縮める。決まったことは古いものを「ほか N 件」に畳み、分かったことは古いものを外し、質問と答えは古い 2 件を 1 行にまとめる
  const cap = (k) => G.CTX.find((s) => s.k === k).cap;
  const pack = (u, c) => {
    const d = c.sec.decided;
    while (d.length > cap('decided')) {
      const i = d.findIndex((r) => !r.pin && !r.fold); if (i < 0) break;
      const [r] = d.splice(i, 1);
      let f = d.find((x) => x.fold);
      if (!f) { f = { key: 'fold', fold: true, text: '', ids: [], src: [] }; d.unshift(f); }
      f.ids = [...new Set([...f.ids, ...(r.ids ?? [])])]; f.src = uniq([...f.src, ...r.src]); f.mark = 'upd';
      f.text = `ほか ${f.ids.length} 件（チケットの一覧にある）`; c.packs++;
    }
    const fx = c.sec.facts;
    while (fx.length > cap('facts')) {
      const i = fx.findIndex((r) => !r.pin); if (i < 0) break;
      const [r] = fx.splice(i, 1); c.packs++; log(u, `まとめの「分かったこと」から外した: ${r.text}`);
    }
    const q = c.sec.qa;
    while (q.length > cap('qa')) {
      const free = q.filter((r) => !r.pin); if (free.length < 2) break;
      const [a, b] = free; const at = q.indexOf(a);
      q.splice(q.indexOf(b), 1); q.splice(at, 1);
      // まとめた行は、それぞれの答えの短い言い方（short）だけを並べ、元より短くする
      const part = (r) => (r.packed ? r.text : r.short ?? r.text);
      const cnt = (a.cnt ?? 1) + (b.cnt ?? 1);
      q.splice(at, 0, { key: `${a.key}+${b.key}`, topic: `これまでの質問 ${cnt} 件`, text: `${part(a)}、${part(b)}`, cnt, src: uniq([...a.src, ...b.src]), ids: [...(a.ids ?? []), ...(b.ids ?? [])], mark: 'upd', packed: true });
      c.packs++;
    }
    const p = c.sec.purpose;
    while (p.length > cap('purpose')) p.shift();
  };

  // 答えを待つ選択肢のカードを、未決の行にそろえる（答えたカードの行は消す。答えは、呼ぶ側が「質問と答え」に足す）
  const syncOpen = (u, c) => {
    const conv = S.conv[u] ?? [];
    const want = conv.map((m, i) => [m, i]).filter(([m]) => m.choice && !m.done);
    c.sec.open = c.sec.open.filter((r) => !r.key.startsWith('card:') || want.some(([, i]) => r.key === `card:${i}`));
    c.sec.open = c.sec.open.filter((r) => !(r.until && G.find(r.until) && G.find(r.until).state !== 'draft')); // 片付いた次の作業（提出済み）は外す
    for (const [m, i] of want) if (!c.sec.open.some((r) => r.key === `card:${i}`)) {
      const rec = m.choice.opts.find((o) => o.rec);
      c.sec.open.push({ key: `card:${i}`, text: `${m.choice.q}${rec ? `（AI の推奨: ${rec.label}）` : ''}`, src: [i], mark: 'new' });
    }
  };

  // ops を当てる。op: set（同じ key があれば書き換え、なければ足す）、replace（keys の行を 1 行に置き換える）、drop（外す）
  G.ctxApply = (u, ops = []) => {
    const c = G.ctx(u);
    for (const s of Object.values(c.sec)) s.forEach((r) => { delete r.mark; });
    for (const o of ops) {
      const sec = c.sec[o.sec];
      if (o.op === 'set') {
        const r = sec.find((x) => x.key === o.key);
        if (r) Object.assign(r, { text: o.text, topic: o.topic ?? r.topic, ids: o.ids ?? r.ids, src: uniq([...r.src, ...(o.src ?? [])]), mark: 'upd' });
        else sec.push({ key: o.key, text: o.text, short: o.short, topic: o.topic, ids: o.ids ?? [], src: uniq(o.src ?? []), until: o.until, mark: 'new' });
      } else if (o.op === 'replace') {
        const olds = sec.filter((x) => o.keys.includes(x.key)); const at = olds.length ? sec.indexOf(olds[0]) : sec.length;
        c.sec[o.sec] = sec.filter((x) => !o.keys.includes(x.key));
        c.sec[o.sec].splice(Math.min(at, c.sec[o.sec].length), 0, { key: o.key, text: o.text, topic: o.topic, ids: o.ids ?? [], src: uniq([...olds.flatMap((x) => x.src), ...(o.src ?? [])]), pin: olds.some((x) => x.pin), mark: 'upd' });
      } else if (o.op === 'drop') {
        const r = sec.find((x) => x.key === o.key);
        if (r) { c.sec[o.sec] = sec.filter((x) => x !== r); log(u, `まとめから外した（${o.why}）: ${r.text}`); }
      }
    }
    syncOpen(u, c); pack(u, c);
    c.n++; c.at = G.clock();
  };
  G.ctxLines = (u) => Object.values(G.ctx(u).sec).reduce((n, s) => n + s.length, 0);
})(window.G);
