// チケットに紐づく文書（要求、計画、作業の報告、マージの内容、リリースの要約、結果の報告）と、Markdown の描画。
// 文書は Markdown の文字列で持ち、チケットのデータから組み立てる。画面の右の文書の領域に、タブで並べる（screens/common.js の P.split）
(function (G) {
  const { esc } = G; const S = G.state; const P = G.p;
  const c = (s) => '`' + s + '`'; // コードの印
  const list = (xs) => xs.map((x) => `- ${x}`).join('\n');
  const nums = (xs) => xs.map((x, i) => `${i + 1}. ${x}`).join('\n');
  const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

  // ---------- Markdown の描画（見出し、段落、引用、箇条、番号の箇条、表、強調、コード、チケットの番号のリンク） ----------
  const inl = (t) => {
    const codes = [];
    let s = esc(t).replace(/`([^`]+)`/g, (_, x) => { codes.push(x); return `\u0000${codes.length - 1}\u0000`; });
    s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\b([CWMRE]-\d+)\b/g, (id) => (G.find(id) ? P.link(id) : id));
    return P.agentify(s).replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
  };
  // 見出しの後ろの印: {fixed} はシステムが読む決まった節、{asking} は AI が尋ねている節
  const head = (lv, t) => {
    const fixed = /\{fixed\}/.test(t); const asking = /\{asking\}/.test(t); const x = t.replace(/\s*\{(fixed|asking)\}/g, '');
    return `<h${lv} class="${asking ? 'asking' : ''}">${inl(x)}${fixed ? '<span class="fixed">システムが読む節</span>' : ''}${asking ? '<span class="askmark">◆ AI が尋ねている</span>' : ''}</h${lv}>`;
  };
  P.md = (md) => {
    const out = []; const L = md.split('\n'); let i = 0;
    while (i < L.length) {
      const l = L[i];
      if (!l.trim()) { i++; continue; }
      const h = l.match(/^(#{1,3}) (.*)$/); if (h) { out.push(head(h[1].length + 1, h[2])); i++; continue; }
      if (l.startsWith('> ')) { const b = []; while (i < L.length && L[i].startsWith('> ')) b.push(L[i++].slice(2)); out.push(`<blockquote>${inl(b.join(' '))}</blockquote>`); continue; }
      if (l.startsWith('|')) {
        const rows = []; while (i < L.length && L[i].startsWith('|')) rows.push(L[i++]);
        const cells = (r) => r.replace(/^\||\|$/g, '').split('|').map((x) => x.trim());
        out.push(`<table class="t"><tr>${cells(rows[0]).map((x) => `<th>${inl(x)}</th>`).join('')}</tr>${rows.slice(2).map((r) => `<tr>${cells(r).map((x) => `<td>${inl(x)}</td>`).join('')}</tr>`).join('')}</table>`);
        continue;
      }
      if (/^- /.test(l)) { const b = []; while (i < L.length && /^- /.test(L[i])) b.push(L[i++].slice(2)); out.push(`<ul>${b.map((x) => `<li>${inl(x)}</li>`).join('')}</ul>`); continue; }
      if (/^\d+\. /.test(l)) { const b = []; while (i < L.length && /^\d+\. /.test(L[i])) b.push(L[i++].replace(/^\d+\. /, '')); out.push(`<ol>${b.map((x) => `<li>${inl(x)}</li>`).join('')}</ol>`); continue; }
      const p = []; while (i < L.length && L[i].trim() && !/^(#{1,3} |> |\||- |\d+\. )/.test(L[i])) p.push(L[i++]); out.push(`<p>${inl(p.join(''))}</p>`);
    }
    return `<div class="md">${out.join('')}</div>`;
  };

  // ---------- 変更チケット: 要求 ----------
  const REQ = {
    'C-0': { bg: ['利用者から、返却の期限を延ばしたいという電話が来る。窓口が台帳の日付を手で書き換えている。', '書き換えの誤りで、延ばしたはずの貸し出しが期限切れの扱いになったことがある。'], ok: ['利用者が、画面から自分で期限を延ばせる。', '延ばした記録が、貸し出しの記録に残る。'] },
    'C-1': { bg: ['貸し出しの一覧では、返却の期限を過ぎた行が、ほかの行と同じ見た目で並ぶ。', '期限切れの行を見落とすと、督促が遅れる。'], ok: ['一覧を開いただけで、期限切れの行が分かる。', '色の見分けにくい人にも分かる（色だけに頼らない）。'] },
    'C-2': { bg: ['期限の延長は、利用者からの電話で窓口が受け、日付を手で書き換えている。', '延長の回数を数えていないので、何度も延ばす利用者を止められない。', '取り下げた C-0 の中身を、このチケットに吸収した。'], ok: ['利用者が、貸し出しの画面から期限を延ばせる。', '延長は 1 回まで、7 日ずつ。', '延ばした記録が残る。'] },
    'C-3': { bg: ['月末の集計で、貸し出しの記録を表計算に写している。今は画面から 1 行ずつ写している。', '記録の画面には、絞り込み（W-0）がすでにある。'], ok: ['絞り込んだ結果を、そのまま CSV で書き出せる。', '日本語の列名が、表計算で文字化けしない。'] },
    'C-9': { bg: ['貸し出しの記録が増え、特定の人や期間の記録を探しにくい。'], ok: ['人と期間で、記録を絞り込める。'] },
  };
  const reqDoc = (o) => {
    const r = REQ[o.id] ?? { bg: [o.why], ok: ['変えたいことが画面で確かめられる。'] };
    const conv = o.conv ? S.conv[o.conv.user]?.[o.conv.idx] : null;
    const ws = S.works.filter((w) => w.changes.includes(o.id));
    return `# 要求: ${o.title}

> ${o.conv ? `${o.by} との会話から、AI が下書きした。` : '物語の前に起票した。'}何を作るかは作業チケットの計画で決める。ここには、変えたいことと、その理由だけを書く。

## 何を変えたいか
${o.title}。

## 背景
${list([o.why + '。', ...r.bg])}

## きっかけの会話
${conv ? `> ${o.conv.user}: ${conv.text}` : '会話からではなく、画面から起票した。'}

## 受け入れの目安
${list(r.ok)}

## 関係するチケット
${ws.length ? list(ws.map((w) => `${w.id} ${w.title}`)) : 'まだ、作業チケットに入っていない。'}${o.withdrawn ? `

## 取り下げ
${o.withdrawn.by} が取り下げた。理由: ${o.withdrawn.reason}。` : ''}`;
  };

  // ---------- 作業チケット: 計画（決まった見出しの節と、自由な節） ----------
  const FREE = {
    'C-1': {
      bg: ['貸し出しの一覧では、期限を過ぎた行がほかの行と同じ見た目で並び、窓口が毎朝紙に写して確かめている（C-1）。', '期限の延長は電話で受け、窓口が日付を手で書き換えている（C-2。取り下げた C-0 を吸収した）。', '2 つの変更チケットは、同じ一覧の画面と貸し出しの API を触るので、1 つの作業にまとめた。'],
      policy: [`期限切れの判定は API で行い、一覧の行に ${c('overdue')} の印を返す。画面は印を見て、記号と「期限切れ」の文字を出す。色だけに頼らない。`, `延長は、貸し出しごとに延長の回数を持ち、1 回までに限る。回数を持つため、貸し出しの表に列 ${c('extend_count')} を足す（データの移行）。`, '延長のボタンは貸し出しの画面に置き、押すと期限を 7 日延ばす。'],
      risk: ['手順 2 はデータの移行で、戻せない。この作業を入れたリリースは「失敗時に戻せる: いいえ」になり、夜に 1 人では戻せない。', '既存の貸し出しの延長の回数は 0 で埋める。', '期限切れの貸し出しを延長できるかは、C-2 に書かれていない。この計画では決めていない。'],
      verify: ['達成の基準 1〜3 は、AI の外のビルド環境で E2E テストを走らせて確かめる。', '移行は、空のデータベースと、本番に近い件数の写しの両方で走らせる。', '費用の見積もりは、SDK のログから AI の外の見張り役が数える。'],
    },
    'C-3': {
      bg: ['月末の集計で、貸し出しの記録を画面から 1 行ずつ表計算に写している（C-3）。', '記録の画面には、W-0 で足した絞り込みがある。その上に作る。'],
      policy: [`書き出しの API ${c('GET /records/export')} は、絞り込みと同じ条件を受け取る。`, '文字の符号は BOM つきの UTF-8 にする。表計算で開いたときに日本語の列名が化けない。', '件数が多いときも、画面を待たせないよう、API は行を流しながら返す。'],
      risk: ['データの移行はない。リリースは「失敗時に戻せる: はい」の見込み。', '書き出しは読み取り専用で、記録を変えない。'],
      verify: ['E2E テストで、絞り込みの結果と CSV の行が同じかを比べる。', '列名の文字化けは、BOM の有無をテストで確かめる。'],
    },
    'C-9': {
      bg: ['貸し出しの記録が増え、特定の人や期間の記録を探しにくい（C-9）。'],
      policy: ['一覧の上に、人と期間の絞り込みの欄を置く。条件は API に渡す。'],
      risk: ['データの移行はない。画面と API だけの変更。'],
      verify: ['人と期間で絞り込む E2E テストを足す。'],
    },
  };
  const ASKING = { purpose: ['目的', '目標'], done: ['達成の基準'], cutoff: ['打ち切りの基準'], steps: ['手順'] };
  // marks: 尋ねている節に印を付けるか（ハッシュを取るときは付けない）
  const planMd = (w, marks = true) => {
    const p = w.plan; const asking = marks && w.qs && w.qi < w.qs.length ? ASKING[w.qs[w.qi].item] ?? [] : [];
    const h = (t) => `## ${t} {fixed}${asking.includes(t) ? ' {asking}' : ''}`;
    const s = G.series(w.series); const from = w.from ? G.find(w.from.work) : null;
    const f = FREE[w.changes[0]];
    const free = w.kind === 'cont' ? `## 続きの作業であること
${w.from.work} の承認の範囲で、手順を足して続ける。目的、目標、達成の基準は ${w.from.work} の承認のまま変えられない。打ち切りの基準は、${w.from.work} で使った残りである。

## 足した手順
${p.steps[p.steps.length - 1]}

## 続きのメモ
${w.from.memo || 'なし'}` : w.kind === 'fix' ? `## 背景
${w.basis} のマージが、衝突で失敗した。main は変わっていない。

## 方針
${list(['main を系列に取り込み、衝突した箇所は両方の変更を残す形で解く。', '採用では、衝突を解いた部分の差分に署名する。採用の結果は main を 2 つ目の親に持つ。'])}

## 危ないところ
${list(['衝突を解いた行が、どちらかの変更の意図を消していないか。採用の前に、解いた部分だけの差分で確かめる。'])}` : f ? `## 背景
${list(f.bg)}

## 方針
${list(f.policy)}

## 危ないところ
${list(f.risk)}

## 確かめ方
${list(f.verify)}` : `## 背景
${list(w.changes.map((id) => `${id}: ${G.find(id)?.why ?? ''}`))}`;
    const lim = G.LIMIT;
    return `# 計画: ${w.title}

> AI の下書きを ${w.by} が確かめた。「システムが読む節」は、続きの作業の範囲の判定と、打ち切りの判定に使う。ほかの節は、承認者が判断するための説明である。承認の署名は、この文書全体のハッシュに付ける。

${h('目的')}
${p.purpose}

${h('目標')}
${p.goal}

${h('達成の基準')}
${nums(p.done)}

${h('打ち切りの基準')}
${table(['項目', 'この作業', 'システム全体の上限'], [['費用の見積もり', `$${p.cutoff.cost}`, `$${lim.cost}`], ['経過', `${p.cutoff.time} 分`, `${lim.time} 分`], ['ターンの回数', `${p.cutoff.rounds} 回`, `${lim.rounds} 回`]])}

判定は AI の外の見張り役が行う。AI の自己申告には頼らない。

${h('手順')}
${nums(p.steps)}

${h('出発点')}
${list([`コミット ${c(G.short(p.start.commit))}（${s.adopted.includes(p.start.commit) ? `系列「${s.name}」の採用済みの結果` : '作り始めたときの main の先頭'}）`, `エージェント ${p.start.agent}`, ...(from ? [`元の作業 ${from.id} の差分 ${c(G.short(w.from.diff))}`] : []), `対象の変更チケット: ${w.changes.length ? w.changes.join('、') : `なし（根拠: ${w.basis}）`}`])}

${free}`;
  };
  G.planDocHash = (w) => G.sha(planMd(w, false), 16);

  // ---------- 作業チケット: 作業の報告（止まった後に、作業の AI が書く） ----------
  const reportMd = (w) => {
    const st = w.stop; const r = w.result; const p = w.plan; const m = w.meter;
    const did = w.log.filter((l) => l.who === 'make').map((l) => l.text.replace(/^作る AI: /, ''));
    const judge = st.kind === 'done' ? p.done.map((d) => [d, '満たした', 'E2E テスト（AI の外のビルド環境）']) : p.done.map((d) => [d, '判定していない', '—']);
    const open = w.kind === 'cont' || w.changes[0] !== 'C-1' ? ['なし。'] : ['期限切れの貸し出しを延長できるか。計画で決めていないので、作った画面では、期限切れの行にも延長のボタンが出る。'];
    const head = { done: '達成の基準をすべて満たしたので止まった。採用するか、捨てるか、続けて作業させるかを、レビューで決める。', cutoff: '打ち切りの基準（費用）に当たり、AI の外の見張り役が止めた。結果は途中までで、採用できない。', interrupt: `${st.text}。結果は途中までである。` }[st.kind];
    return `# 作業の報告: ${w.title}

> 作業の AI（${w.plan.start.agent}）が、止まったときに書いた。達成の判定は AI の判定で、テストの結果だけは AI の外のビルド環境の記録である。判断はレビューで人が行う。

## 結論
${head}

## したこと
${did.length ? list(did) : '記録なし。'}

## 達成の基準の判定
${table(['達成の基準', '判定', '証拠'], judge)}

## テストの結果
${r.tests}（AI の外のビルド環境）。

## 変えたファイル
${list(r.files.map((x) => c(x)))}

合わせて ${r.lines} 行。差分は「差分」のタブにある。

## 確かめていないこと
${list(open)}

## 打ち切りの基準の使った分
${table(['項目', '使った分', '基準'], [['費用の見積もり', `$${m.cost}`, `$${p.cutoff.cost}`], ['経過', `${m.time} 分`, `${p.cutoff.time} 分`], ['ターンの回数', `${m.rounds} 回`, `${p.cutoff.rounds} 回`]])}`;
  };

  // ---------- マージチケット: マージの内容、失敗の報告 ----------
  const mergeMd = (m) => {
    const cs = m.commits ?? G.mergeCommits(m);
    if (m.kind === 'import') return `# マージの内容: main に直接入った変更の取り込み

> main はすでにこの変更を含む。マージはせず、承認を記録するだけである。

## 取り込む変更
${list(cs.map((x) => `${c(G.short(x))} ${S.commits[x].msg}`))}

## 計画の承認を経ていないこと
この変更は、作業チケットの計画と承認を経ずに main に入った。取り込みの署名で、誰が中身を認めたかを残す。`;
    if (m.kind === 'revert') return `# マージの内容: 外の変更の打ち消し

## 打ち消す対象
${c(G.short(m.revertOf))}

打ち消す対象を挙げたマージチケットは、外の変更で止まる規則の例外として実行できる。`;
    const rows = cs.map((x) => { const cm = S.commits[x]; const o = cm.from?.id ? G.find(cm.from.id) : null; const d = G.commitFiles(x); return [c(G.short(x)), cm.from.kind === 'adopt' ? cm.from.id : '外から取り込み', cm.msg, `${d.files.length}（${d.lines} 行）`, o?.result?.tests ?? '外の変更の画面'] ; });
    const per = cs.filter((x) => S.commits[x].from.kind === 'adopt').map((x) => { const o = G.find(S.commits[x].from.id); return `### ${o.id} ${o.title}
${o.plan.purpose}。触るファイルは ${G.commitFiles(x).files.map((f) => c(f)).join('、')}。${o.plan.migration ? `データの移行 ${c(o.plan.migration)} を含む。` : ''}`; }).join('\n\n');
    const hit = G.ASKQ.merge.find((q) => q.k === 'conflict').a(m);
    return `# マージの内容: ${cs.length} 件の結果を main に取り込む

> ${m.by} が AI と作った。入れる結果の区切りは AI が推奨し、${m.by} が確かめた。

## 区切り
${m.recLabel ?? '各系列の最後の結果まで入れる'}。

${m.why ? m.why.replace(/。?$/, '。') : ''}

## 入れる結果
${table(['コミット', '出どころ', '内容', 'ファイル', 'テスト'], rows)}

## 結果ごとの要約
${per || '採用の結果はない。'}

## ぶつかる見込み
${hit.why}。推奨: ${hit.rec}。

## パイプラインで確かめること
${nums(['実行の直前の突き合わせ（外の変更がないか）', '一時のマージのコミットを作る', 'ビルド', 'テスト', '成功したときだけ main を進める'])}`;
  };
  const mergeFailMd = (m) => `# 失敗の報告: マージ

> パイプラインの記録を、AI（${G.agentNow("reporter")}）が読んで書いた。

## 結論
マージは失敗し、main は変わっていない。一時のマージのコミットでビルドとテストをし、成功したときだけ main を進めるためである。

## ステップごとの結果
${table(['ステップ', '結果', '出力'], m.pipe.map((p) => [p.n, { done: '済み', fail: '失敗', run: '途中', wait: '走っていない' }[p.st] ?? p.st, p.out || '—']))}

## 分析
${m.report}

## 次にできること
${list([m.fixedBy ? `直す作業 ${m.fixedBy} を作成した。` : '直す作業チケットを、AI の下書きで作成する（根拠はこのマージチケット）。', '直す作業を採用した後、もう一度マージチケットを作る。'])}`;

  // ---------- リリースチケット: リリースの要約、結果の報告 ----------
  const relMd = (r) => {
    if (r.kind === 'rollback') {
      const path = r.path ?? G.rollbackPath(r.to);
      return `# リリースの要約: ${r.to} のスナップショットに戻す

> 戻すリリースは、${r.to} がリリースしたスナップショットをもう一度デプロイする。新しいコミットは作らない。

## 戻す先
${r.to}（スナップショット ${c(G.short(r.commit))}）。

## 戻す先から今まで
${table(['リリース', '失敗時に戻せる'], path.map((x) => [x.id, x.reversible === 'yes' ? 'はい' : 'いいえ']))}

## 1 人で戻せるか
${path.every((x) => x.reversible === 'yes') ? '途中がすべて「はい」なので、1 人の署名で戻せる。' : '途中に「いいえ」があるので、1 人では戻せない。通常の提出と承認が要る。データの移行で足した列は、戻してもデータベースに残る。'}`;
    }
    if (r.kind === 'import') return `# リリースの要約: 外でデプロイされたバージョンの取り込み

## 取り込むバージョン
${c(G.short(r.commit))}（gekko の外でデプロイされた）。`;
    const cs = G.releaseCommits(r);
    const per = r.summary.map((s) => { const id = s.split(' ')[0]; const o = G.find(id); return `### ${s}
${o?.why ? `${o.why}。` : ''}${REQ[id]?.ok ? `受け入れの目安: ${REQ[id].ok.join(' ')}` : ''}`; }).join('\n\n');
    const rev = r.reversible ?? r.proposal;
    return `# リリースの要約: ${r.since ?? '前のバージョン'} からの変更

> ${r.by} が AI と作った。変更点と、「失敗時に戻せる」の根拠を書く。

## 変更点
${per}

## 入るコミット
${cs.length ? table(['コミット', '出どころ', '内容'], cs.map((x) => [c(G.short(x)), S.commits[x].from.id ?? '外から取り込み', S.commits[x].msg])) : 'なし。'}

## データの移行
${r.evidence?.length ? `${list(r.evidence.map((x) => c(x)))}

差分から見つけた（${c('db/migrate/')} の下はデータの移行）。移行の後は、前のスナップショットに戻しても足した列が残る。` : 'なし。差分に、データの移行などの戻せない変更はない。'}

## 失敗時に戻せる
**${rev === 'yes' ? 'はい' : rev === 'no' ? 'いいえ' : '未回答'}**（AI の案: ${r.proposal === 'yes' ? 'はい' : 'いいえ'}）。${rev === 'no' ? '夜に戻すときは、1 人ではできず、承認者の署名が要る。' : '夜に戻すときは、1 人の署名で戻せる。'}

## デプロイの手順
${nums(['実行の直前の突き合わせ', 'デプロイ（gekko.yml の手順）', '動いているバージョンを確かめる', '失敗したら、前のリリースのスナップショットに自動で戻す'])}`;
  };
  // 結果の報告: パイプラインの記録（Step Functions の実行の履歴、CodeBuild のログ、 gekko.yml の確かめ方の結果）を、AI が読んで書く。
  // 値はモックの例で、チケットのデータから決まる形で作る（同じチケットなら同じ値）
  const hm = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
  const fmt = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const resultMd = (r) => {
    const i = S.releases.indexOf(G.find(r.id));
    const prev = r.was ? { id: r.was.release ?? '外でデプロイされたバージョン', commit: r.was.commit, ext: !r.was.release }
      : [...S.releases.slice(0, i)].reverse().find((x) => x.state === 'done') ?? { id: '前のバージョン', commit: r.commit };
    const start = hm((r.hist ?? []).filter((h) => h.kind === 'seal').at(-1)?.at ?? '00:00');
    const failAt = r.pipe.findIndex((p) => p.st === 'fail');
    const back = r.kind === 'rollback';
    const img = (x) => `sha256:${G.sha(`image:${x}`, 12)}…`;
    const exec = `release-${r.id}-${G.sha(r.id + r.commit, 6)}`;
    const build = `gekko-deploy:${G.sha(`build:${r.id}`, 8)}`;
    const mig = r.kind === 'normal' && (r.evidence?.length ?? 0) > 0;
    const until = (k) => fmt(start + 3 * (k + 1));
    // ステップごとの詳しい結果（gekko.yml の手順の、どのステップを、何で確かめたか）
    const detail = (p, k) => {
      if (p.st === 'fail') return `**失敗:** ${p.out}`;
      if (p.st === 'wait') return '走っていない';
      if (p.n.startsWith('実行の直前')) return back ? `戻す先のスナップショット ${c(G.short(r.commit))} は、${r.to} がリリースしたスナップショットと同じ。main に直接入った知らない変更は 0 件。動いているバージョンは ${prev.id}（${c(G.short(prev.commit))}）${prev.ext ? '。gekko の外でデプロイされたバージョンで、突き合わせで見つけて「外の変更」に記録してある' : 'で、記録と一致'}` : `main の先頭 ${c(G.short(r.commit))} が、承認したスナップショットと同じ。main に直接入った知らない変更は 0 件。動いているバージョンは ${prev.id}（${c(G.short(prev.commit))}）${prev.ext ? '。gekko の外でデプロイされたバージョンで、突き合わせで見つけて「外の変更」に記録してある' : 'で、記録と一致'}`;
      if (p.n.startsWith('デプロイ')) return back
        ? `${r.to} のときのイメージ ${c(img(r.commit))} を、作り直さずに使った。戻す先のバージョンを 1 台ずつ立て、${prev.ext ? prev.id : `${prev.id} のバージョン`}を止めた`
        : `CodeBuild ${c(build)} でビルドし、イメージ ${c(img(r.commit))} を作った。${r.state === 'failed' ? `デプロイのスクリプト（scripts/deploy.sh）にデータの移行のステップがないので、移行（${r.evidence?.map((x) => c(x.split('/').pop())).join('、') || 'なし'}）は走っていない。` : mig ? `データの移行 ${r.evidence.map((x) => c(x.split('/').pop())).join('、')} を当てた（1 件、約 4 秒）。` : 'データの移行はない。'}新しいバージョンを 1 台ずつ立て、古いバージョンを止めた`;
      if (p.n.startsWith('動いているバージョン')) return `ヘルスチェック 5 回すべて成功。スモークテスト 4 件が通った。バージョンを返す手順が ${c(G.short(r.commit))} を返した。監視期間 2 分で、監視の閾値（infra/alarms.ts）を超えた指標はない`;
      return `${prev.id} のイメージ ${c(img(prev.commit))} へ切り替えた。ヘルスチェック 5 回すべて成功。バージョンを返す手順が ${c(G.short(prev.commit))} を返した`;
    };
    const stages = table(['ステップ', '終わった時刻', '結果'], r.pipe.map((p, k) => [p.n, ['wait', 'run'].includes(p.st) ? '—' : until(Math.min(k, failAt < 0 ? k : failAt)), p.st === 'done' ? `済み。${detail(p, k)}` : p.st === 'run' ? '途中' : detail(p, k)]));
    const signs = [['提出', r.sigs.submit], ['承認', r.sigs.approve], ['1 人で戻す', r.sigs.rollback]].filter(([, id]) => id).map(([k, id]) => `${k}: ${G.sig(id).by}（${G.sig(id).at}）`);
    const head = `# 結果の報告: ${back ? `${r.to} のスナップショットに戻す` : `スナップショット ${c(G.short(r.commit))} のデプロイ`}

> パイプラインの記録（Step Functions の実行の履歴、CodeBuild のログ、gekko.yml の確かめ方の結果）を、AI（${G.agentNow("reporter")}）が読んで書いた。デプロイと戻しは、パイプラインが gekko.yml の手順どおりに行い、AI は間に入っていない。`;
    if (r.state === 'running') return `${head}

## 結論
デプロイの途中である。「最新にする」で、取りに行った時点のステップの状態を出す。

## ステップごとの結果
${stages}`;
    if (r.state === 'failed') return `${head}

## 結論
**デプロイは失敗し、パイプラインが ${prev.id} のスナップショットに自動で戻した。** いま動いているバージョンは ${prev.id}（${c(G.short(prev.commit))}）で、利用者への影響は、切り替えの間の約 3 分に限られる。データの移行は走っていないので、データは変わっていない。

## 実行
${table(['項目', '値'], [['実行', c(exec)], ['実行の根拠の署名', signs.join(' / ')], ['始まり', fmt(start)], ['戻し終わり', until(failAt)]])}

## ステップごとの結果
${stages}

## 失敗したステップのログの抜き書き
${list([c('GET /health 200'), c('GET /api/loans 500  column "extend_count" does not exist'), c('GET /api/loans 500  column "extend_count" does not exist（5 回続けて）'), c('health check failed: 5 consecutive failures → rollback')])}

## 原因の見込み
新しいバージョンは、データの移行で足す列（延長の回数）を読む。gekko.yml の deploy が起動する scripts/deploy.sh に、データの移行のステップがない。そのため、列がないまま新しいバージョンが動き、貸し出しの一覧の API が 500 を返した。推定であり、scripts/deploy.sh の中身で確かめられる。

## 次にすること
${nums(['scripts/deploy.sh で、デプロイの前にデータの移行のステップを足す作業チケットを作る。デプロイのスクリプトもリポジトリのコードなので、ほかの変更と同じく承認とマージを通す。', 'マージの後、もう一度リリースチケットを作る。「失敗時に戻せる」は「いいえ」になる。'])}

## 記録の場所
実行の履歴と CodeBuild のログは、gekko の記録に写してある。監査の画面で、このリリースチケットから辿れる。`;
    const obs = table(['指標', `前のバージョン（${prev.id}、直前の 1 時間）`, '新しいバージョン（監視期間 2 分）', '監視の閾値（infra/alarms.ts）'], [['エラーの率', '0.2%', '0.1%', '1% 未満'], ['応答の時間（p95）', '180 ms', '210 ms', '800 ms 未満'], ['貸し出しの一覧の API（p95）', '240 ms', '260 ms', '800 ms 未満']]);
    const smoke = table(['スモークテスト（gekko.yml の verify が走らせたもの）', '結果'], [['トップの画面が開く', '通った'], ['貸し出しの一覧が返る', '通った'], ['期限切れの行に印が付く', back && r.commit === G.find('R-1')?.commit ? '対象外（戻したバージョンにない機能）' : '通った'], ['貸し出しを 1 件作って消す', '通った']]);
    const done = r.state === 'done';
    return `${head}

## 結論
${done ? `**デプロイは成功した。** いま動いているバージョンは ${r.id}（${c(G.short(r.commit))}）で、${prev.id}（${c(G.short(prev.commit))}）から切り替わった。gekko.yml の確かめ方（ヘルスチェック、スモークテスト、監視期間）は、すべて通った。` : 'まだ走っていない。'}${back && (r.path || []).some((x) => x.reversible !== 'yes') ? ' データの移行で足した延長の回数の列は、データベースに残っている。' : ''}

## 実行
${table(['項目', '値'], [['実行', c(exec)], ['実行の根拠の署名', signs.join(' / ') || '—'], ['始まり', fmt(start)], ['終わり', until(r.pipe.length - 1)], ['イメージ', c(img(r.commit))]])}

## ステップごとの結果
${stages}

## 動いているバージョンを確かめた結果
${smoke}

${obs}

## 変わったもの
${r.kind === 'import' ? list([`gekko の外でデプロイされたバージョン ${c(G.short(r.commit))} を、動いているバージョンとして記録した。中身は変えていない。`, '取り込みの差分と署名は、「外の変更」の画面と監査の画面から辿れる。']) : back ? list([`戻す先: ${r.to}（${c(G.short(r.commit))}）。新しいコミットは作っていない。`, prev.ext ? `外でデプロイされたバージョン（${c(G.short(prev.commit))}）は、動いているバージョンから外れた。取り込むかどうかは「外の変更」で決める。` : `戻す前のバージョン ${prev.id} で入った変更は、動いているバージョンから外れた。main には残っている。`]) : list([...r.summary.map((x) => `${x.split(' ')[0]}: ${x.split(' ').slice(1).join(' ')}`), `入ったコミットと差分は、「リリースの要約」と「差分」のタブにある。`])}

## 戻すとき
${back ? `${r.to} のスナップショットが動いている。もう一度前へ出すときは、新しいリリースチケットを作る。${(r.path || []).some((x) => x.reversible !== 'yes') ? '列が残っている前提で、データの移行を書き直す。' : ''}` : r.reversible === 'no' ? `「失敗時に戻せる」は**いいえ**。${prev.id} のスナップショットへ戻すと、足した列は残るが、${prev.id} のバージョンはこの列を読まないので動く見込み。夜に戻すときは、1 人ではできず、承認者の署名が要る。` : `「失敗時に戻せる」は**はい**。${prev.id} のスナップショットへ、開発者 1 人の署名で戻せる。`}

## AI の所見
${back ? `- ${prev.ext ? '外でデプロイされたバージョンにあった変更' : `${prev.id} で入った機能`}は、動いているバージョンから外れた。利用者に知らせるかは、人が決める。\n` : `${mig ? '- データの移行は、既存の貸し出しの行すべてに、延長の回数 0 を入れた。移行の後の行の数は、移行の前と同じ。\n' : ''}- 応答の時間（p95）は前のバージョンより 30 ms ほど遅い。閾値の 4 分の 1 ほどで、利用者が気づく差ではない見込み（推定）。\n`}- 確かめていないこと: 利用の多い時間帯の負荷。監視期間は利用の少ない時間帯だった。明日の昼の指標を、監査の画面で見られる。

## 記録の場所
実行の履歴と CodeBuild のログは、gekko の記録に写してある。監査の画面で、動いているバージョンからこのリリースチケットと署名へ辿れる。`;
  };

  // ---------- チケットごとの文書の一覧 ----------
  // 返すもの: [{ k, title, by, at, md }]。o は、取得した時点の値（G.view）を渡す
  const first = (o) => o.hist?.[0]?.at ?? '';
  const last = (o) => o.hist?.at(-1)?.at ?? '';
  G.docs = (o) => {
    if (!o) return [];
    const t = o.id[0];
    if (t === 'C') return [{ k: 'req', title: '要求', by: `${o.by}（AI の下書き）`, at: o.at, md: reqDoc(o) }];
    if (t === 'W') {
      const out = [{ k: 'plan', title: '計画', by: `${o.by}（AI の下書き）`, at: first(o), md: planMd(o), hash: G.planDocHash(o) }];
      if (o.stop && o.result) out.push({ k: 'report', title: '作業の報告', by: '作業の AI', at: last(o), md: reportMd(o) });
      return out;
    }
    if (t === 'M') {
      const out = [{ k: 'content', title: 'マージの内容', by: `${o.by}（AI の下書き）`, at: first(o), md: mergeMd(o) }];
      if (o.state === 'failed' && o.report) out.push({ k: 'fail', title: '失敗の報告', by: 'AI（パイプラインの記録から）', at: last(o), md: mergeFailMd(o) });
      return out;
    }
    if (t === 'R') {
      const out = [{ k: 'summary', title: 'リリースの要約', by: `${o.by}（AI の下書き）`, at: first(o), md: relMd(o) }];
      if (o.report && ['done', 'failed'].includes(o.state)) out.push({ k: 'result', title: '結果の報告', by: 'AI（パイプラインの記録から）', at: last(o), md: resultMd(o) });
      return out;
    }
    return [];
  };
})(window.G);
