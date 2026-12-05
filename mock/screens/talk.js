// 画面 1: 会話。AI が起票を提案し、選択肢、推奨、理由で尋ねる（決まり A）
(function (G) {
  const { esc } = G; const S = G.state; const P = G.p;

  // ユーザーごとの、次に送る発言と、AI の返事。モックなので発言は決まっている
  const TALK = {
    alice: [
      { say: '貸し出しの一覧で、どれが期限切れか分からないと言われた。毎朝、紙に写して確かめているらしい。',
        reply: '変更のきっかけになりそうです。変更チケットにしますか？',
        q: 'どの変更として起こしますか',
        opts: [
          { label: '一覧で、期限切れの行を目立たせる', why: '利用者が毎朝見る画面で解決でき、紙に写す手作業がなくなる', rec: true, act: 'talkFile', arg: 'a1' },
          { label: '期限切れをメールで知らせる', why: '画面を見ない人にも届くが、送り先の設定が要り、毎朝の手作業は残る', act: 'talkOther' },
          { label: '今はチケットにしない', why: '話の続きを聞いてから決める', act: 'talkOther' },
        ] },
      { say: 'あと、返却の期限を延ばしてほしいという電話も多い。',
        reply: '変更チケットにしますか？ 似た変更チケット C-0「返却の期限を変えられるようにする」があります（先週、alice が起票。未着手）。',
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
  const FILE = {
    a1: ['alice', '貸し出しの一覧で、期限切れの行を目立たせる', '毎朝、紙に写して期限切れを確かめている'],
    a2: ['alice', '利用者が自分で返却の期限を延ばせるようにする', '期限の延長の電話が多い'],
    b1: ['bob', '貸し出しの記録を CSV で書き出せるようにする', '月末の集計に使う'],
  };
  const talkPos = (u) => (S.talkPos ??= {})[u] ?? 0;

  G.views.talk = () => {
    const u = S.role; const msgs = S.conv[u]; const t = TALK[u]?.[talkPos(u)];
    const waiting = S.talkWait?.[u];
    return `<div class="head"><h1>会話</h1><span class="small muted">AI と話して、変更チケットを起こす。AI は自由に書かせず、選択肢と推奨と理由を出す</span></div>
      <div class="chat" style="margin-top:14px">
      ${msgs.map((m, i) => `<div class="msg ${m.me ? 'me' : 'ai'}"><span class="avatar ${m.me ? '' : 'ai'}">${m.me ? esc(u[0].toUpperCase()) : 'AI'}</span><div><div class="body">${esc(m.text)}</div>${m.choice && i === msgs.length - 1 && !m.done ? P.choice(m.choice.q, m.choice.opts) : ''}</div></div>`).join('')}
      ${waiting ? '<div class="typing">◌ AI が返事を書いている</div>' : ''}
      </div>
      <div class="composer"><div class="text">${t ? esc(t.say) : '（このユーザーの台本の発言は終わり）'}</div>${P.btn('talkSay', '送る', { dis: !t || waiting })}</div>
      ${G.myTurn(u).length ? `<div class="panel wait" style="margin-top:16px;max-width:760px"><h3>あなたの番</h3>${G.myTurn(u).map(([id, what]) => `<div>${P.link(id)} ${esc(what)}</div>`).join('')}</div>` : ''}`;
  };

  Object.assign(G.acts, {
    talkSay: () => {
      const u = S.role; const t = TALK[u][talkPos(u)];
      S.conv[u].push({ me: true, text: t.say }); (S.talkWait ??= {})[u] = true;
      G.later(900, () => { S.talkWait[u] = false; S.conv[u].push({ me: false, text: t.reply, choice: { q: t.q, opts: t.opts } }); });
      S.talkPos[u] = talkPos(u) + 1;
    },
    talkFile: (k) => {
      const [u, title, why] = FILE[k]; S.conv[u][S.conv[u].length - 1].done = true;
      const c = G.fileChange(u, title, why);
      if (k === 'a2') { G.withdraw('C-0', c.id); }
    },
    talkOther: () => { const u = S.role; S.conv[u][S.conv[u].length - 1].done = true; S.conv[u].push({ me: false, text: 'モックでは、この案の先は作っていない。台本の推奨の案で進める。' }); S.talkPos[u] -= 1; },
  });
})(window.G);
