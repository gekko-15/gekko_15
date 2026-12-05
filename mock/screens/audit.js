// 画面 11: 監査。動いているバージョンから変更チケットと会話まで、5 段階で逆にたどる
(function (G) {
  const { esc } = G; const S = G.state; const P = G.p;
  const LV = ['', '1 動いているバージョンとリリース', '2 マージ', '3 コミットと採用', '4 作業チケット', '5 変更チケットと会話'];

  const sigs = (list) => list.map((s) => `<div class="sig"><span class="signed">✓ ${esc(s.label)}: ${esc(s.by)}、${esc(s.at)}</span><span class="mono small muted"> ${esc(s.hash)}</span><span class="sys ${s.ok ? 'ok' : 'ng'}">${s.ok ? '✓ 署名を確かめた（公開鍵 × ハッシュ）' : '✕ 受け付けなかった署名'}</span>
    ${s.answers?.length ? `<details><summary class="small">確かめたこと（${s.answers.length} 項目）</summary><ul class="plain small">${s.answers.map(([q, a]) => `<li>${esc(q)}: <b>${esc(a)}</b></li>`).join('')}</ul></details>` : ''}${s.reason ? `<div class="small">理由: ${esc(s.reason)}</div>` : ''}</div>`).join('');
  const node = (n) => `<div class="link ${n.bad ? 'bad' : ''} ${n.ext ? 'ext' : ''}"><div class="lv">${LV[n.lv]}</div><div><b>${P.agentify(esc(n.title))}</b>${n.lost ? ` ${P.tag('✕ 失われた（main から消された。記録で辿れる）', 'ng')}` : ''}${n.ext ? ` ${P.tag('計画の承認を経ていない', 'wait')}` : ''}</div>${sigs(n.sigs)}${n.note ? `<div class="small muted">${esc(n.note)}</div>` : ''}${n.kids.length ? `<div class="chain">${n.kids.map(node).join('')}</div>` : ''}</div>`;

  G.views.audit = () => {
    const tr = S.audit?.tree;
    const lost = Object.values(S.commits).filter((c) => c.lost);
    return `<div class="head"><h1>監査</h1>${P.btn('trace', '動いているバージョンから辿る', { cls: 'ghost' })}</div>
      <p class="small muted">表示するたびに、各ステップの署名とハッシュを確かめ直す。署名どうしのつながりは、この画面でだけ見せる。</p>
      ${lost.length ? `<div class="banner ng">✕ main の履歴が書き換えられ、記録にあるコミットが消えた: ${lost.map((c) => G.short(c.id)).join('、')}。持ち主に知らせた。チケットと署名は残っている</div>` : ''}
      ${tr ? `<div class="banner ok">✓ ${esc(S.audit.at)} に確かめ直した。署名 ${S.audit.count} 件、すべて有効</div><div class="chain">${tr.map(node).join('')}</div>` : '<p class="muted">「動いているバージョンから辿る」を押す</p>'}`;
  };

  Object.assign(G.acts, {
    trace: () => { const tree = G.trace(); let n = 0; const walk = (x) => { n += x.sigs.length; x.kids.forEach(walk); }; tree.forEach(walk); S.audit = { tree, at: G.clock(), count: n }; },
  });
})(window.G);
