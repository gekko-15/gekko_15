// 画面 1: 会話。AI が起票を提案し、選択肢、推奨、理由で尋ねる（決まり A）
(function (G) {
  const { esc } = G; const S = G.state; const P = G.p;

  // ユーザーごとの、次に送る発言と、AI の返事。モックなので発言は決まっている
  const TALK = {
    alice: [
      { say: '貸し出しの一覧で、どれが期限切れか分からないと言われた。毎朝、紙に写して確かめているらしい。',
        reply: '変更のきっかけになりそうです。変更チケットにしますか？ するなら、どの変更として起こすかを選んでください。',
        q: 'チケットにするか、どの変更として起こすか',
        opts: [
          { label: '一覧で、期限切れの行を目立たせる', why: '利用者が毎朝見る画面で解決でき、紙に写す手作業がなくなる', rec: true, act: 'talkFile', arg: 'a1' },
          { label: '期限切れをメールで知らせる', why: '画面を見ない人にも届くが、送り先の設定が要り、毎朝の手作業は残る', act: 'talkOther' },
          { label: '今はチケットにしない', why: '話の続きを聞いてから決める', act: 'talkOther' },
        ] },
      { say: 'あと、返却の期限を延ばしてほしいという電話も多い。',
        reply: '変更チケットにしますか？ 似た変更チケット C-0「返却の期限を変えられるようにする」があります（先週、alice が起票。未着手）。C-0 との関係を選んでください。',
        q: 'C-0 との関係をどうしますか',
        opts: [
          { label: '新しく起こし、C-0 は取り下げて吸収する', why: 'C-0 は「職員が期限を変える」前提で、今回の話（利用者が自分で延ばす）を含まない', rec: true, act: 'talkFile', arg: 'a2' },
          { label: 'C-0 に書き足す', why: '1 件にまとまるが、C-0 の理由と今回の理由が混ざる', act: 'talkOther' },
          { label: 'チケットにしない', why: '電話の件数を数えてから決める', act: 'talkOther' },
        ] },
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
  Object.values(TALK).flat().forEach((t) => t.opts.forEach((o, i) => { o.arg ??= `o${i}`; }));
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
    alice: { ids: ['C-1', 'C-2'], text: 'C-1 と C-2 は、どちらも貸し出しの一覧と期限の処理を触るので、1 つの作業チケットにまとめるのを推奨します。作業チケットにしますか？ 選ぶと、計画の下書きを作ります。今決めなくても、2 つは未着手のまま残ります。',
      q: '作業チケットにまとめる変更チケット',
      opts: [
        { label: 'C-1 と C-2 を 1 つの作業チケットにまとめる', why: '別々にすると、同じファイル（一覧の画面）でぶつかる', rec: true, act: 'talkWork', arg: 'C-1,C-2|' },
        { label: 'C-1 だけで作業チケットを作る', why: '一覧だけ先に出せるが、期限の延長で同じ画面をもう一度触ることになる', act: 'talkOther', arg: 'p1' },
        { label: '今は作業チケットにしない', why: 'ほかの変更チケットがそろうのを待つ。C-1 と C-2 は未着手のまま残る', act: 'talkOther', arg: 'p2' },
      ] },
    bob: { ids: ['C-3'], text: 'C-3 は、系列「記録の画面」で採用済みの絞り込み（W-0）とつながるので、その上で作業チケットにするのを推奨します。作業チケットにしますか？ 今決めなくても、C-3 は未着手のまま残ります。',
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
        if (pending(u)) return { text: '上の問いが、まだ答えを待っています。先に答えてください。' };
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
    { k: 'live', label: '動いている版は、どの変更を含む？', note: '動いている版と、まだ出していない変更チケット',
      reply: () => {
        const rel = S.running.release ? G.find(S.running.release) : null;
        const done = S.changes.filter((c) => G.changeState(c).st === '完了').map((c) => c.id);
        const going = S.changes.filter((c) => G.changeState(c).st === '進行中').map((c) => c.id);
        return { text: `動いている版は ${G.short(S.running.commit)} です（${rel ? `${rel.id} でリリース。失敗時に戻せる: ${rel.reversible === 'yes' ? 'はい' : 'いいえ'}` : 'gekko の記録にない版'}）。完了した変更チケット: ${done.join('、') || 'なし'}。進行中でまだ出していないもの: ${going.join('、') || 'なし'}。` };
      } },
  ];
  const FILE = {
    a1: ['alice', '貸し出しの一覧で、期限切れの行を目立たせる', '毎朝、紙に写して期限切れを確かめている'],
    a2: ['alice', '利用者が自分で返却の期限を延ばせるようにする', '期限の延長の電話が多い'],
    b1: ['bob', '貸し出しの記録を CSV で書き出せるようにする', '月末の集計に使う'],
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

  G.views.talk = () => {
    const u = S.role; const msgs = S.conv[u]; const t = TALK[u]?.[talkPos(u)];
    const waiting = S.talkWait?.[u];
    return `<div class="head"><h1>会話</h1><span class="small muted">AI と話して、変更チケットや作業チケットを起こす。AI は自由に書かせず、選択肢と推奨と理由を出す</span></div>
      <div class="talk"><div class="talkmain"><div class="chatbox" data-key="talk:${esc(u)}" data-n="${msgs.length}">
      <div class="chat">
      ${P.msgs(msgs, u)}
      ${waiting ? '<div class="typing">◌ AI が返事を書いている</div>' : ''}
      </div></div>
      <div class="composer"><div class="text">${t ? esc(t.say) : '（台本の発言は終わり。右の「よく頼むこと」は押せる）'}${t && pending(u) ? '<div class="small muted">上の問いに答えると、次を送れる</div>' : ''}</div>${P.btn('talkSay', '送る', { dis: !t || waiting || pending(u) })}</div>
      </div><div>
      <div class="panel asks"><h3>よく頼むこと</h3><p class="small muted">押すと、その依頼を送る。AI が今の状態を調べて答える</p>
      ${ASK.map((a) => `<button class="ask" data-act="talkAsk" data-arg="${a.k}" ${waiting ? 'disabled' : ''}><b>${esc(a.label)}</b><span class="small muted">${esc(a.note)}</span></button>`).join('')}
      </div>
      <div class="panel"><h3>この会話で起きたこと</h3>${(S.talkLog?.[u] ?? []).length ? `<div class="chatbox evbox" data-key="talklog:${esc(u)}" data-n="${S.talkLog[u].length}"><table class="t evs">${S.talkLog[u].map((e) => `<tr><td class="mono small">${esc(e.at)}</td><td>${P.link(e.id)} ${esc(e.text)}<div>${state(e.id)}</div></td></tr>`).join('')}</table></div>` : '<p class="small muted">まだない。起票、取り下げ、作業チケットの下書きを、ここに残す</p>'}</div>
      </div></div>`;
  };

  Object.assign(G.acts, {
    talkAsk: (k) => {
      const u = S.role; const a = ASK.find((x) => x.k === k);
      S.conv[u].push({ me: true, text: a.label }); (S.talkWait ??= {})[u] = true;
      G.later(900, () => { S.talkWait[u] = false; const r = a.reply(u); S.conv[u].push({ me: false, ...r }); });
    },
    talkSay: () => {
      const u = S.role; const t = TALK[u][talkPos(u)];
      S.conv[u].push({ me: true, text: t.say }); (S.talkWait ??= {})[u] = true;
      G.later(900, () => { S.talkWait[u] = false; S.conv[u].push({ me: false, text: t.reply, choice: { q: t.q, opts: t.opts } }); });
      S.talkPos[u] = talkPos(u) + 1;
    },
    talkFile: (k) => {
      const [u, title, why] = FILE[k]; answer(u, 'talkFile', k);
      const c = G.fileChange(u, title, why); ev(u, c.id, `を起票した「${title}」`);
      // 吸収した C-0 の取り下げの理由は、ダイアログでなく会話の中で選ぶ。経緯を見ながら選べるように
      if (k === 'b1') propose(u);
      if (k === 'a2') S.conv[u].push({ me: false, text: `続けて、${'C-0'} を取り下げる理由を選んでください。選ぶまで C-0 は未着手のまま残ります。`, choice: { q: 'C-0「返却の期限を変えられるようにする」を取り下げる理由', opts: withdrawOpts('C-0', c.id) } });
    },
    // 変更チケットを作業チケットにまとめ、計画の下書きを作る。計画は作業チケットの画面で AI と詰める
    talkWork: (a) => {
      const u = S.role; answer(u, 'talkWork', a);
      const [ids, series] = a.split('|'); const w = G.mkWork(u, ids.split(','), series || null); { const cs = ids.split(','); ev(u, w.id, `の下書きを作った（${cs.length > 1 ? `${cs.join('、')} をまとめた` : `${cs[0]} から`}）`); }
      S.conv[u].push({ me: false, text: `作業チケット ${w.id}「${w.title}」の下書きを作りました。${w.id} を開くと、計画の項目を順に一緒に確かめます。` });
    },
    talkWithdraw: (a) => {
      const [cid, into, reason] = a.split('|'); const u = S.role; answer(u, 'talkWithdraw', a);
      G.recordWithdraw(cid, reason, into); ev(u, cid, 'を取り下げた');
      S.conv[u].push({ me: false, text: `${cid} を取り下げました（理由: ${G.find(cid).withdrawn.reason}）。署名は求めず、誰が、いつ、どの理由で取り下げたかを記録しました。` });
      propose(u);
    },
    talkKeep: (cid) => { const u = S.role; answer(u, 'talkKeep', cid); ev(u, cid, 'を取り下げずに残した'); S.conv[u].push({ me: false, text: `${cid} は未着手のまま残しました。` }); },
    // モックで先を作っていない案: AI が同じカードを出し直す（選び直しの形）
    talkOther: (arg) => { const u = S.role; const m = answer(u, 'talkOther', arg); S.conv[u].push({ me: false, text: 'モックでは、この案の先は作っていません。もう一度選んでください。', choice: m.choice }); },
  });
})(window.G);
