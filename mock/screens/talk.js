// 画面 1: 会話。AI が起票を提案し、選択肢、推奨、理由で尋ねる（決まり A）
(function (G) {
  const { esc } = G; const S = G.state; const P = G.p;

  // ユーザーごとの、次に送る発言と、AI の返事。モックなので発言は決まっている
  const TALK = {
    alice: [
      { say: '貸し出しの一覧で、どれが期限切れか分からないと言われた。毎朝、紙に写して確かめているらしい。',
        reply: '変更のきっかけになりそうです。変更チケットにしますか？ するなら、どの変更として作成するかを選んでください。',
        q: 'チケットにするか、どの変更として作成するか',
        opts: [
          { label: '一覧で、期限切れの行を目立たせる', why: '利用者が毎朝見る画面で解決でき、紙に写す手作業がなくなる', rec: true, act: 'talkFile', arg: 'a1' },
          { label: '期限切れをメールで知らせる', why: '画面を見ない人にも届くが、送り先の設定が要り、毎朝の手作業は残る', act: 'talkOther' },
          { label: '今はチケットにしない', why: '話の続きを聞いてから決める', act: 'talkOther' },
        ] },
      { say: 'あと、返却の期限を延ばしてほしいという電話も多い。',
        reply: '変更チケットにしますか？ 似た変更チケット C-0「返却の期限を変えられるようにする」があります（先週、alice が起票。未着手）。C-0 との関係を選んでください。',
        q: 'C-0 との関係をどうしますか',
        opts: [
          { label: '新しく作成し、C-0 は取り下げて吸収する', why: 'C-0 は「職員が期限を変える」前提で、今回の話（利用者が自分で延ばす）を含まない', rec: true, act: 'talkFile', arg: 'a2' },
          { label: 'C-0 に書き足す', why: '1 件にまとまるが、C-0 の理由と今回の理由が混ざる', act: 'talkOther' },
          { label: 'チケットにしない', why: '電話の件数を数えてから決める', act: 'talkOther' },
        ] },
      // 選択肢のカードを出さない返事（確かめた結果を伝えるだけ）
      { say: '延長は 1 回だけ、7 日まで。図書室の決まりでそうなっている。',
        reply: 'W-1 の計画の下書きを確かめました。目標「貸し出しの画面から期限を 1 回だけ 7 日延ばせる」は、この決まりと合います。計画を詰めるときに、背景の節にこの決まりを書き足します。' },
    ],
    bob: [
      { say: 'チケットにして: 貸し出しの記録を CSV で書き出したい。月末の集計に使う。',
        reply: '下書きしました。何を変えたいか:「貸し出しの記録を CSV で書き出せるようにする」。理由:「月末の集計に使う」。似た変更チケットはありません。',
        q: 'この下書きで起票しますか',
        opts: [
          { label: 'この下書きで起票する', why: '依頼の文を、何を変えたいかと理由に分けただけで、足したことはない', rec: true, act: 'talkFile', arg: 'b1' },
          { label: '理由に「経理に渡す」を足す', why: '誰が使うかが分かるが、今の話には出ていない', act: 'talkOther' },
        ] },
    ],
  };
  // 選択肢を区別できるように、引数のない選択肢に番号を振る
  Object.values(TALK).flat().forEach((t) => (t.opts ?? []).forEach((o, i) => { o.arg ??= `o${i}`; }));
  // 発言ごとの、会話のまとめの更新（s: 人の発言の番号、r: AI の返事の番号）。実物では AI が発言ごとに書き直す
  const SAYCTX = {
    alice: [
      (s) => [{ sec: 'purpose', op: 'set', key: 'p', text: '貸し出しの一覧で期限切れが分からない困りごとを、変更チケットにするか決める', src: [s] },
        { sec: 'facts', op: 'set', key: 'f-paper', text: '利用者は毎朝、一覧を紙に写して期限切れを確かめている', src: [s] }],
      (s, r) => [{ sec: 'purpose', op: 'set', key: 'p', text: '貸し出しの期限まわりの困りごと 2 件（期限切れが分からない、延長の電話が多い）を、変更チケットにする', src: [s] },
        { sec: 'facts', op: 'set', key: 'f-phone', text: '返却の期限の延長を求める電話が多い', src: [s] },
        { sec: 'facts', op: 'set', key: 'f-c0', text: '似た C-0 は「職員が期限を変える」前提で、利用者が自分で延ばす話を含まない', src: [r], ids: ['C-0'] }],
      (s, r) => [{ sec: 'facts', op: 'set', key: 'f-rule', text: '延長は 1 回、7 日まで（図書室の決まり）', src: [s] },
        { sec: 'qa', op: 'set', key: 'q-rule', topic: '延長の決まりと計画', text: 'W-1 の計画の目標（1 回、7 日）と合う。背景の節に書き足す', short: '延長の決まりは計画と合う', src: [r], ids: ['W-1'] }],
    ],
    bob: [
      (s) => [{ sec: 'purpose', op: 'set', key: 'p', text: '貸し出しの記録を CSV で書き出せるようにする変更を、チケットにする', src: [s] },
        { sec: 'facts', op: 'set', key: 'f-csv', text: '月末の集計に、貸し出しの記録を使っている', src: [s] }],
    ],
  };
  // 選んだ答えを、ユーザーの発言として会話に残す。カードは閉じる
  const answer = (u, act, arg) => {
    // 押した選択肢を持つカードに答える（答えを待つカードが 2 つあっても取り違えない）
    const hit = (x) => x.choice && !x.done && x.choice.opts.some((o) => o.act === act && String(o.arg) === String(arg));
    const m = [...S.conv[u]].reverse().find(hit) ?? [...S.conv[u]].reverse().find((x) => x.choice && !x.done); if (!m) return null;
    m.done = true; const o = m.choice.opts.find((x) => x.act === act && String(x.arg) === String(arg));
    S.conv[u].push({ me: true, answer: true, text: o?.label ?? '' }); return m;
  };
  // 作業チケットへのまとめ方の提案（決まり A）。AI から出すときは、起票や取り下げの返事に続けて、なぜ今かを添えて出す。
  // 唐突な別の発言にしない。開発者が「よく頼むこと」から頼んだときは、調べた結果として出す
  const PROPOSE = {
    alice: { purpose: '貸し出しの期限まわりの困りごと 2 件を、作業チケット 1 つで進める', ids: ['C-1', 'C-2'], text: 'C-1 と C-2 は、どちらも貸し出しの一覧と期限の処理を触るので、1 つの作業チケットにまとめるのを推奨します。作業チケットにしますか？ 選ぶと、計画の下書きを作ります。今決めなくても、2 つは未着手のまま残ります。',
      q: '作業チケットにまとめる変更チケット',
      opts: [
        { label: 'C-1 と C-2 を 1 つの作業チケットにまとめる', why: '別々にすると、同じファイル（一覧の画面）でぶつかる', rec: true, act: 'talkWork', arg: 'C-1,C-2|' },
        { label: 'C-1 だけで作業チケットを作る', why: '一覧だけ先に出せるが、期限の延長で同じ画面をもう一度触ることになる', act: 'talkOther', arg: 'p1' },
        { label: '今は作業チケットにしない', why: 'ほかの変更チケットがそろうのを待つ。C-1 と C-2 は未着手のまま残る', act: 'talkOther', arg: 'p2' },
      ] },
    bob: { purpose: 'CSV の書き出しを、系列「記録の画面」の上の作業チケットで進める', ids: ['C-3'], text: 'C-3 は、系列「記録の画面」で採用済みの絞り込み（W-0）とつながるので、その上で作業チケットにするのを推奨します。作業チケットにしますか？ 今決めなくても、C-3 は未着手のまま残ります。',
      q: '作り始める場所',
      opts: [
        { label: '系列「記録の画面」の上で、C-3 の作業チケットを作る', why: '絞り込みの結果を、そのまま書き出せる', rec: true, act: 'talkWork', arg: 'C-3|S-0' },
        { label: '新しい系列で作る', why: 'W-0 と切り離せるが、絞り込みを使えず、全件の書き出しになる', act: 'talkOther', arg: 'p1' },
        { label: '今は作業チケットにしない', why: 'C-3 は未着手のまま残る', act: 'talkOther', arg: 'p2' },
      ] },
  };
  const canPropose = (u) => { const p = PROPOSE[u]; return p && p.ids.every((id) => G.find(id) && G.changeState(G.find(id)).st === '未着手'); };
  const propose = (u) => {
    const p = PROPOSE[u]; if (!canPropose(u)) return;
    const m = S.conv[u].at(-1);
    if (m && !m.me && !m.choice) { m.text += `続けて、${p.ids.join(' と ')} を作業に入れられるかを確かめました。${p.text}`; m.choice = { q: p.q, opts: p.opts }; }
    else S.conv[u].push({ me: false, text: p.text, choice: { q: p.q, opts: p.opts } });
  };
  const pending = (u) => S.conv[u].some((m) => m.choice && !m.done);

  // よく頼むこと。押すと依頼が会話に入り、AI が今の状態を調べて答える。答えの中のチケットの番号はリンクになる
  const KIND = { C: '変更', W: '作業', M: 'マージ', R: 'リリース' };
  const ASK = [
    { k: 'work', label: '作業チケットにまとめる案を出して', note: '未着手の変更チケットを調べ、まとめ方を選択肢で出す',
      reply: (u) => {
        if (pending(u)) return { text: '上の質問が、まだ答えを待っています。先に答えてください。' };
        const fresh = S.changes.filter((c) => G.changeState(c).st === '未着手');
        if (!fresh.length) return { text: '未着手の変更チケットはありません。' };
        const p = PROPOSE[u];
        if (canPropose(u)) return { text: `未着手の変更チケットを調べました。${p.text}`, choice: { q: p.q, opts: p.opts } };
        return { text: `未着手の変更チケットは ${fresh.map((c) => c.id).join('、')} です。モックでは、この組み合わせのまとめ方の案は作っていません。` };
      } },
    { k: 'turn', label: 'わたしの番を教えて', note: '自分の操作を待つチケットを並べる',
      reply: (u) => { const t = G.myTurn(u); return { text: t.length ? `${u} さんの操作を待つチケットは ${t.length} 件です。${t.map(([id, what]) => `${id}（${KIND[id[0]]}）: ${what}`).join('。')}。` : 'いま、あなたの操作を待つチケットはありません。' }; } },
    { k: 'stop', label: '止まっている作業を教えて', note: 'レビュー待ちの作業チケットと、止まった理由',
      reply: () => { const ws = S.works.filter((w) => w.state === 'review'); return { text: ws.length ? `レビュー待ちの作業チケットは ${ws.length} 件です。${ws.map((w) => `${w.id}「${w.title}」: ${w.stop?.text ?? ''}`).join('。')}` : 'レビュー待ちの作業チケットはありません。AI が動いている作業は、ホームで見られます。' }; } },
    { k: 'live', label: '動いているバージョンは、どの変更を含む？', note: '動いているバージョンと、まだ出していない変更チケット',
      reply: () => {
        const rel = S.running.release ? G.find(S.running.release) : null;
        const done = S.changes.filter((c) => G.changeState(c).st === '完了').map((c) => c.id);
        const going = S.changes.filter((c) => G.changeState(c).st === '進行中').map((c) => c.id);
        return { text: `動いているバージョンは ${G.short(S.running.commit)} です（${rel ? `${rel.id} でリリース。失敗時に戻せる: ${rel.reversible === 'yes' ? 'はい' : 'いいえ'}` : 'gekko の記録にないバージョン'}）。完了した変更チケット: ${done.join('、') || 'なし'}。進行中でまだ出していないもの: ${going.join('、') || 'なし'}。` };
      } },
  ];
  const FILE = {
    a1: ['alice', '貸し出しの一覧で、期限切れの行を目立たせる', '毎朝、紙に写して期限切れを確かめている', 'チケットにするか', '一覧で期限切れの行を目立たせる変更として作成（推奨どおり）', 'C-1 は一覧で目立たせる'],
    a2: ['alice', '利用者が自分で返却の期限を延ばせるようにする', '期限の延長の電話が多い', 'C-0 との関係', '新しく作成し、C-0 は取り下げて吸収する（推奨どおり）', 'C-2 を新しく作成'],
    b1: ['bob', '貸し出しの記録を CSV で書き出せるようにする', '月末の集計に使う', 'この下書きで起票するか', '下書きのまま起票（推奨どおり）', 'C-3 は下書きのまま'],
  };
  // 取り下げの理由の選択肢（決まり F-4 の選択肢に、推奨と根拠を添える）
  const WHY = { やらない: '今回の話とは別に、職員が期限を変える必要が残っていないかを確かめてから選ぶ', 別の変更チケットに吸収: '今回の C-2 が、C-0 の「期限を変える」を利用者の側から実現する', 重複していた: 'C-0 と C-2 は、変える人（職員か利用者か）が違うので、重複とは言いにくい', その他: '理由を文で書く' };
  const withdrawOpts = (cid, into) => [
    ...G.REASONS.withdraw.opts.map((r) => ({ label: r === '別の変更チケットに吸収' ? `${r}（${into}）` : r, why: WHY[r], rec: r === '別の変更チケットに吸収', act: 'talkWithdraw', arg: `${cid}|${into}|${r}` })),
    { label: '取り下げない（C-0 を残す）', why: '職員が期限を変える話は別に進める', act: 'talkKeep', arg: cid },
  ];
  // AI の発言の中のチケットの番号を、そのチケットへのリンクにする
  const talkPos = (u) => (S.talkPos ??= {})[u] ?? 0;
  // この会話で起きたこと（起票、取り下げ、作業チケットの下書き）。チケットの記録と同じく、時刻と中身を残す
  const ev = (u, id, text) => ((S.talkLog ??= {})[u] ??= []).push({ at: G.clock(), id, text });
  const state = (id) => { const x = G.find(id); return !x ? '' : id[0] === 'C' ? P.cstate(x) : id[0] === 'W' ? P.wstate(x) : ''; };

  // 右の列: まとめ（会話の今の状態。上限の中に収める）。起きたことの全件は、左の会話とチケットの記録にある。
  // まとめから外した行は S.talkLog に持ち続ける（画面には出さない。監査で辿れるようにするため）
  const right = (u) => {
    const c = G.ctx(u);
    return `<aside class="docpane talkside"><div class="docbody" data-keep="ctx:${esc(u)}">
      <h3 class="cxtitle">この会話のまとめ</h3><div class="docmeta small muted">AI が会話から更新${c.at ? ` ・ ${esc(c.at)}` : ''} ・ 更新 ${c.n} 回 ・ 圧縮 ${c.packs} 回 ・ ${G.ctxLines(u)}/${G.CTX_TOTAL} 行</div>
      <p class="small muted">会話の今の状態。上限の中に収まるよう、置き換えて縮める。各行の「↗」で根拠の発言へ飛べる。</p>
      ${G.CTX.map((sec) => { const rows = c.sec[sec.k];
        return `<section class="cxsec"><h4>${sec.title} <span class="muted small">${rows.length}/${sec.cap}${sec.keep ? '（縮めない）' : ''}</span></h4>${rows.length ? `<ul class="cx">${rows.map((r) => cxRow(sec, r)).join('')}</ul>` : '<p class="small muted">まだない</p>'}</section>`; }).join('')}</div></aside>`;
  };
  const cxRow = (sec, r) => {
    const done = r.until && G.find(r.until) && G.find(r.until).state !== 'draft';
    const tags = sec.k === 'decided' && !r.fold ? (r.ids ?? []).slice(0, 1).map(state).join('') : '';
    return `<li class="${r.mark ?? ''} ${r.pin ? 'pin' : ''} ${done ? 'done' : ''}">
      <div class="cxt">${r.mark ? `<span class="cxmark">${r.mark === 'new' ? '新' : '更新'}</span>` : ''}${r.pin ? '<span class="cxpin">ピン留め</span>' : ''}${r.topic ? `<b>${esc(r.topic)}</b>: ` : ''}${P.linkify(r.text)}${r.fold ? ` ${r.ids.map(P.link).join('、')}` : ''}${done ? ' <span class="small muted">（提出済み。次の更新で外す）</span>' : ''} ${tags}</div>
      <div class="cxsub"><span class="small muted">↗ 発言 ${r.src.map((i) => `<a href="#" data-act="ctxJump" data-arg="${i}">${i + 1}</a>`).join('、')}</span>
      ${sec.keep ? '' : `<span class="cxops">${P.btn('ctxPin', r.pin ? 'ピンを外す' : 'ピン留め', { arg: `${sec.k}|${r.key}`, cls: 'small ghost', title: '縮めるときに外さない' })}${P.btn('ctxWrong', '違う', { arg: `${sec.k}|${r.key}`, cls: 'small ghost', title: 'この要約は違う。まとめから外し、未決に確かめ直しを足す' })}</span>`}</div></li>`;
  };

  G.views.talk = () => {
    const u = S.role; const msgs = S.conv[u]; const t = TALK[u]?.[talkPos(u)];
    const waiting = S.talkWait?.[u];
    return `<div class="head"><h1>会話</h1><span class="small muted">AI と話して、変更チケットや作業チケットを作成する。AI は自由に書かせず、選択肢と推奨と理由を出す</span></div>
      <div class="talk"><div class="talkmain"><div class="chatbox" data-key="talk:${esc(u)}" data-n="${msgs.length}">
      <div class="chat">
      ${P.msgs(msgs, u, S.flash?.u === u && Date.now() < S.flash.until ? S.flash.i : -1)}
      ${waiting ? '<div class="typing">◌ AI が返事を書いている</div>' : ''}
      </div></div>
      <div class="asks-q"><span class="small muted">よく頼むこと:</span> ${ASK.map((a) => `<button class="btn small ghost" data-act="talkAsk" data-arg="${a.k}" title="${esc(a.note)}" ${waiting ? 'disabled' : ''}>${esc(a.label)}</button>`).join('')}</div>
      <div class="composer"><div class="text">${t ? esc(t.say) : '（台本の発言は終わり。上の「よく頼むこと」は押せる）'}${t && pending(u) ? '<div class="small muted">上の質問に答えると、次を送れる</div>' : ''}</div>${P.btn('talkSay', '送る', { dis: !t || waiting || pending(u) })}</div>
      </div>${right(u)}
      </div></div>`;
  };

  Object.assign(G.acts, {
    talkAsk: (k) => {
      const u = S.role; const a = ASK.find((x) => x.k === k);
      const i = S.conv[u].length; S.conv[u].push({ me: true, text: a.label }); (S.talkWait ??= {})[u] = true;
      G.later(900, () => { S.talkWait[u] = false; const r = a.reply(u); S.conv[u].push({ me: false, ...r });
        G.ctxApply(u, [{ sec: 'qa', op: 'set', key: `ask:${a.k}`, topic: a.label, text: r.text.split('。')[0], short: a.label, src: [i, i + 1] }]); });
    },
    talkSay: () => {
      const u = S.role; const t = TALK[u][talkPos(u)];
      const n = talkPos(u); const i = S.conv[u].length; S.conv[u].push({ me: true, text: t.say }); (S.talkWait ??= {})[u] = true;
      G.later(900, () => { S.talkWait[u] = false; S.conv[u].push({ me: false, text: t.reply, choice: t.opts ? { q: t.q, opts: t.opts } : undefined });
        G.ctxApply(u, SAYCTX[u]?.[n]?.(i, i + 1) ?? []); });
      S.talkPos[u] = n + 1;
    },
    talkFile: (k) => {
      const [u, title, why, topic, said, short] = FILE[k]; const m = answer(u, 'talkFile', k); const card = S.conv[u].indexOf(m); const ans = S.conv[u].length - 1;
      const c = G.fileChange(u, title, why); ev(u, c.id, `を起票した「${title}」`);
      const ops = [{ sec: 'qa', op: 'set', key: `q-${c.id}`, topic, text: said, short, src: [card, ans], ids: [c.id] }, { sec: 'decided', op: 'set', key: c.id, text: `${c.id} を起票: ${title}`, src: [card, ans], ids: [c.id] }];
      // 吸収した C-0 の取り下げの理由は、ダイアログでなく会話の中で選ぶ。経緯を見ながら選べるように
      if (k === 'b1') propose(u);
      if (k === 'a2') S.conv[u].push({ me: false, text: `続けて、${'C-0'} を取り下げる理由を選んでください。選ぶまで C-0 は未着手のまま残ります。`, choice: { q: 'C-0「返却の期限を変えられるようにする」を取り下げる理由', opts: withdrawOpts('C-0', c.id) } });
      G.ctxApply(u, ops);
    },
    // 変更チケットを作業チケットにまとめ、計画の下書きを作る。計画は作業チケットの画面で AI と詰める
    talkWork: (a) => {
      const u = S.role; const m = answer(u, 'talkWork', a); const card = S.conv[u].indexOf(m); const ans = S.conv[u].length - 1;
      const [ids, series] = a.split('|'); const cs = ids.split(','); const w = G.mkWork(u, cs, series || null); ev(u, w.id, `の下書きを作った（${cs.length > 1 ? `${cs.join('、')} をまとめた` : `${cs[0]} から`}）`);
      S.conv[u].push({ me: false, text: `作業チケット ${w.id}「${w.title}」の下書きを作りました。${w.id} を開くと、計画の項目を順に一緒に確かめます。` });
      const said = m?.choice.opts.find((o) => o.act === 'talkWork' && o.arg === a)?.label ?? '';
      // 起票の行を、作業チケットへまとめた 1 行に置き換える
      G.ctxApply(u, [{ sec: 'purpose', op: 'set', key: 'p', text: PROPOSE[u]?.purpose ?? w.title, src: [ans] },
        { sec: 'qa', op: 'set', key: 'q-work', topic: m?.choice.q ?? '作業チケット', text: said, short: `${w.id} にまとめる`, src: [card, ans], ids: [w.id] },
        { sec: 'decided', op: 'replace', keys: cs, key: w.id, text: `${cs.join('、')} → ${w.id} にまとめた（計画の下書き）${series ? `。系列「${S.series.find((x) => x.id === series)?.name ?? series}」の上で作る` : ''}`, src: [ans + 1], ids: [w.id, ...cs] },
        { sec: 'open', op: 'set', key: `next:${w.id}`, text: `${w.id} の計画を、作業チケットの画面で AI と詰めて提出する`, src: [ans + 1], ids: [w.id], until: w.id }]);
    },
    talkWithdraw: (a) => {
      const [cid, into, reason] = a.split('|'); const u = S.role; answer(u, 'talkWithdraw', a);
      const card = S.conv[u].findLastIndex((x) => x.choice?.opts.some((o) => o.act === 'talkWithdraw'));
      G.recordWithdraw(cid, reason, into); ev(u, cid, 'を取り下げた'); const ans = S.conv[u].length - 1;
      S.conv[u].push({ me: false, text: `${cid} を取り下げました（理由: ${G.find(cid).withdrawn.reason}）。署名は求めず、誰が、いつ、どの理由で取り下げたかを記録しました。` });
      propose(u);
      G.ctxApply(u, [{ sec: 'qa', op: 'set', key: `q-wd-${cid}`, topic: `${cid} を取り下げる理由`, text: reason, short: `${cid} は ${into} に吸収`, src: [card, ans], ids: [cid] },
        { sec: 'decided', op: 'set', key: cid, text: `${cid} を取り下げた`, src: [ans + 1], ids: [cid] },
        { sec: 'facts', op: 'drop', key: `f-${cid.toLowerCase().replace('-', '')}`, why: `${cid} を取り下げたので、この事実は要らなくなった` }]);
    },
    talkKeep: (cid) => { const u = S.role; answer(u, 'talkKeep', cid); const ans = S.conv[u].length - 1; ev(u, cid, 'を取り下げずに残した'); S.conv[u].push({ me: false, text: `${cid} は未着手のまま残しました。` });
      G.ctxApply(u, [{ sec: 'qa', op: 'set', key: `q-wd-${cid}`, topic: `${cid} を取り下げるか`, text: '取り下げずに残す', short: `${cid} は残す`, src: [ans], ids: [cid] }, { sec: 'decided', op: 'set', key: cid, text: `${cid} は取り下げずに残した`, src: [ans], ids: [cid] }]); },
    // モックで先を作っていない案: AI が同じカードを出し直す（選び直しの形）
    talkOther: (arg) => { const u = S.role; const m = answer(u, 'talkOther', arg); S.conv[u].push({ me: false, text: 'モックでは、この案の先は作っていません。もう一度選んでください。', choice: m.choice }); G.ctxApply(u); },
    // まとめの操作
    ctxPin: (a) => { const [k, key] = a.split('|'); const r = G.ctx(S.role).sec[k].find((x) => x.key === key); if (r) r.pin = !r.pin; },
    ctxWrong: (a) => {
      const u = S.role; const [k, key] = a.split('|'); const c = G.ctx(u); const r = c.sec[k].find((x) => x.key === key); if (!r) return;
      c.sec[k] = c.sec[k].filter((x) => x !== r); ev(u, '', `人が「違う」と指摘し、まとめから外した: ${r.text}`);
      G.ctxApply(u, [{ sec: 'open', op: 'set', key: `wrong:${key}`, text: `要約を確かめ直す:「${r.topic ? `${r.topic}: ` : ''}${r.text}」`, src: r.src }]);
    },
    // 根拠の発言へ飛ぶ。発言を少しの間、強調する
    ctxJump: (i) => {
      const u = S.role; S.flash = { u, i: +i, until: Date.now() + 2500 };
      if (typeof document !== 'undefined') setTimeout(() => document.querySelector(`.chatbox[data-key="talk:${u}"] .msg[data-i="${i}"]`)?.scrollIntoView({ block: 'center' }), 0);
    },
  });
})(window.G);
