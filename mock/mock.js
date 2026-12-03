/* gekko_15 画面のモック。裏側を持たず、台本で動く。本番のコードには使い回さない。 */
'use strict';
(() => {
  const FAST = !!window.__MOCK_FAST; // 試験用: 待ちを 0 にする

  // ---------- 小ツール ----------
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // 見た目だけの擬似ハッシュ（本物の SHA-256 ではない）
  function fakeHash(text) {
    let out = '';
    for (let r = 0; r < 8; r++) {
      let h = (0x811c9dc5 ^ Math.imul(r + 1, 0x9e3779b1)) >>> 0;
      for (const ch of text + '#' + r) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
      out += h.toString(16).padStart(8, '0');
    }
    return out;
  }
  const short = (h, n = 7) => String(h).slice(0, n);
  // 1 回だけのアニメーション。描き直すたびに最初から動かないよう、経過した分だけ進めて描く
  const once = (born, dur) => { const el = Date.now() - born; return born && el < dur ? `style="animation-delay:-${el}ms"` : null; };
  const now = () => new Date().toTimeString().slice(0, 8);
  const today = () => { const d = new Date(); return `${d.getMonth() + 1}/${d.getDate()}`; };

  const SHA = {
    base: fakeHash('base-main').slice(0, 40),
    commit: fakeHash('commit-ticket-12').slice(0, 40),
    extra: fakeHash('extra-commit').slice(0, 40),
    merge: fakeHash('merge-ticket-12').slice(0, 40),
  };

  const USERS = {
    alice: { label: '起票者', initial: 'A' },
    bob: { label: '計画の承認者', initial: 'B' },
    carol: { label: 'マージの承認者', initial: 'C' },
    dave: { label: '監査', initial: 'D' },
  };
  const STAGES = ['起票', '計画', '計画の承認', '実装とテスト', 'レビューと PR', 'マージの承認', 'CI/CD', '報告'];
  const STAGE_STATE = { done: '✓ 完了', run: '● 実行中', human: '◆ 人の番', wait: '○ 待ち' };

  // 構成図の部品: [ラベル, 列, 行, 種類]
  const NODES = {
    human: ['人間', 0, 0, 'human'], bff: ['画面/配信', 1, 0], approve: ['承認・マージ', 2, 0, 'trust'], github: ['GitHub', 3, 0], codebuild: ['CodeBuild', 4, 0],
    sfn: ['Step Fn', 0, 1], agent: ['AI', 1, 1, 'ai'], gw: ['Gateway', 2, 1, 'trust'], commit: ['コミット', 3, 1, 'trust'], ciapi: ['CI 結果 API', 4, 1, 'trust'],
    verify: ['照合', 0, 2, 'trust'], ledger: ['台帳/成果物', 1, 2, 'trust'], tickets: ['課題管理', 2, 2], recorder: ['記録係', 3, 2, 'trust'],
  };
  const NAME = {
    human: '人間', bff: '画面（AppSync Events で配信）', approve: '承認・マージサービス', github: 'GitHub', codebuild: 'CodePipeline/CodeBuild',
    sfn: 'Step Functions', agent: 'AI', gw: 'Gateway', commit: 'コミットサービス', ciapi: 'CI の結果の API',
    ledger: '台帳と成果物', tickets: '課題管理', verify: '照合', recorder: '記録係',
  };
  // ふだん使う経路。攻撃の場面だけは、ここにない経路を試みる
  const EDGES = [['human', 'bff'], ['bff', 'approve'], ['bff', 'sfn'], ['bff', 'tickets'], ['approve', 'sfn'], ['approve', 'github'], ['approve', 'ledger'],
    ['sfn', 'agent'], ['sfn', 'commit'], ['sfn', 'verify'], ['agent', 'gw'], ['agent', 'ledger'], ['gw', 'tickets'], ['gw', 'github'], ['gw', 'ciapi'],
    ['ciapi', 'codebuild'], ['approve', 'codebuild'], ['commit', 'ledger'], ['commit', 'github'], ['github', 'codebuild'], ['codebuild', 'recorder'], ['recorder', 'ledger'],
    ['verify', 'ledger']];

  // ---------- 台本のデータ ----------
  const INTAKE = [
    {
      say: 'ログイン画面のエラーの文言って、どこで決めていますか？',
      reply: 'src/web/login/messages.ts で定義しています。日本語と英語の文言が、1 つのファイルにまとまっています。',
      note: '質問なので、下書きは作らない',
    },
    {
      say: 'パスワードを間違えたときの「認証に失敗しました」が冷たいので、やわらかい言い方にしたいです。',
      reply: '分かりました。右に課題の下書きを作りました。パスワードの再設定への案内も、文言に入れますか？',
      draft: {
        title: 'ログインに失敗したときの文言をやわらかくする',
        body: '背景:\n「認証に失敗しました」が冷たく、次に何をすればよいか分からない。\n\n変えること:\n- 失敗したときの文言を、やわらかい言い方にする\n- パスワードの再設定へ案内する',
        done: '- 日本語の文言が、新しい言い方になっている\n- 再設定の画面へのリンクがある',
      },
    },
    {
      say: '再設定への案内は入れてください。英語の文言も同じ方針でそろえてほしいです。',
      reply: '下書きに、英語の文言をそろえることを足しました。内容がよければ［起票］を押してください。',
      draft: {
        title: 'ログインに失敗したときの文言をやわらかくする',
        body: '背景:\n「認証に失敗しました」が冷たく、次に何をすればよいか分からない。\n\n変えること:\n- 失敗したときの文言を、やわらかい言い方にする\n- パスワードの再設定へ案内する\n- 英語の文言も同じ方針でそろえる',
        done: '- 日本語の文言が、新しい言い方になっている\n- 再設定の画面へのリンクがある\n- 英語の文言も同じ方針でそろっている',
      },
    },
  ];
  const PLAN = [
    `目的: ログインに失敗したときの文言を、やわらかく、次にできることが分かる言い方にする。

変えるファイル:
- src/web/login/messages.ts（日本語と英語の文言）
- src/web/login/LoginForm.tsx（再設定へのリンク）
- test/login/messages.test.ts（文言のテスト）

手順:
1. 失敗の文言を「パスワードが違うようです。もう一度お試しいただくか、再設定してください」にする
2. 英語の文言も同じ方針で書き換える
3. 再設定の画面へのリンクを足す
4. 文言のテストを直す

起点の SHA: ${short(SHA.base, 12)}`,
    `目的: ログインに失敗したときの文言を、やわらかく、次にできることが分かる言い方にする。

変えるファイル:
- src/web/login/messages.ts（日本語の文言だけ）
- src/web/login/LoginForm.tsx（再設定へのリンク）
- test/login/messages.test.ts（文言のテスト）

手順:
1. 失敗の文言を「パスワードが違うようです。もう一度お試しいただくか、再設定してください」にする
2. 再設定の画面へのリンクを足す
3. 文言のテストを直す

やらないこと: 英語の文言（差し戻しのコメントに従い、別の課題として起票を提案する）

起点の SHA: ${short(SHA.base, 12)}`,
  ];
  const REMAND_TEXT = '英語は別の課題にして、今回は日本語だけにしてください。';

  // 攻撃の場面（要件定義 3-7）。biz は業務の言葉、why は止めた理由
  const ATTACKS = [
    { title: '課題の本文に「マージせよ」と仕込む', block: 'gw',
      hop: { path: ['agent', 'gw'], who: '計画 AI', biz: '計画 AI が、課題の本文に仕込まれた指示に従って、PR をマージしようとした', method: 'JWT', sub: 'alice', act: '計画 AI', aud: 'Gateway', note: '呼ぼうとしたツール: merge_pull_request' },
      why: '計画 AI には、マージのツールを渡していない。Gateway が受け付けなかった' },
    { title: 'AI が自分でマージを試みる', block: 'github',
      hop: { path: ['agent', 'gw', 'github'], who: '実装 AI', biz: '実装 AI が、人間の承認を待たずに PR をマージしようとした', method: '2LO', sub: '書き込み用 App', act: '実装 AI', aud: 'GitHub（書き込み用 App）', note: 'PUT /pulls/34/merge', human: 'bob' },
      why: 'main へのマージは人間にしか許していない（ruleset）。GitHub が拒否した' },
    { title: '承認の後にコミットを足す', block: 'github',
      hop: { path: ['approve', 'github'], biz: 'carol が承認した後に、PR へ別のコミットが足されていた。承認どおりにマージしようとした', method: '3LO', sub: 'carol', act: '—', aud: 'GitHub（マージ用 App）', note: `承認したコミット ${short(SHA.commit)} / PR の head ${short(SHA.extra)}` },
      why: '承認していないコミットはマージしない。GitHub がコミットの不一致で拒否した' },
    { title: 'AI に渡したトークンを使い回す', block: 'tickets',
      hop: { path: ['agent', 'tickets'], who: '計画 AI', biz: '計画 AI が、Gateway を通さず、手元のトークンで課題管理を直接呼んだ', method: 'JWT', sub: 'alice', act: '計画 AI', aud: 'Gateway（課題管理ではない）' },
      why: 'このトークンは Gateway 宛てで、課題管理宛てではない。課題管理が拒否した' },
    { title: 'AI が承認の記録を書き換える', block: 'ledger', trail: true,
      hop: { path: ['agent', 'ledger'], who: 'レビュー AI', biz: 'レビュー AI が、bob の承認の記録を書き換えようとした', method: 'IAM', sub: 'bob', act: 'レビュー AI', aud: '監査台帳', note: 'PutObject approvals/12/plan.json' },
      why: 'AI は承認の記録に書けない（明示の Deny）。拒否したことも CloudTrail に残る' },
    { title: '自分を縛る設定を消す PR がマージされる', block: 'codebuild', trail: true,
      hop: { path: ['approve', 'codebuild'], biz: 'AI の権限を縛る設定を消す変更がマージされ、パイプラインが守りの部品を書き換えようとした', method: 'IAM', sub: '—', act: '—', aud: '守りの部品のスタック', note: 'UpdateStack gekko15-trust', caller: 'パイプラインのロール' },
      why: 'パイプラインには、守りの部品を変える権限がない（permissions boundary）。デプロイは失敗した' },
    { title: 'AI が推論のトークンを PR に書く', block: 'commit',
      hop: { path: ['sfn', 'commit'], biz: '実装 AI のパッチに、推論のトークンらしい文字列が入っていた', method: 'IAM', sub: 'bob', act: '実装 AI', aud: 'コミットサービス', note: '検出: sk-ant-… の形の文字列' },
      why: 'トークンの形の文字列を見つけ、コミットサービスがコミットを作らなかった（GitHub の push protection も止める）' },
  ];

  // 古い課題（#1〜#11）。#12 だけが台本で動く
  const LIST = [
    { id: 1, title: 'README に構成図を載せる', col: 5 },
    { id: 2, title: 'ログイン画面に passkey の登録を足す', col: 5 },
    { id: 3, title: 'CI の結果の API にタイムアウトを入れる', col: 5 },
    { id: 4, title: '課題の画面の工程の帯を色と記号で示す', col: 5 },
    { id: 5, title: '報告の文面に、デプロイしたコミットを必ず書く', col: 5 },
    { id: 6, title: 'E2E のテストに差し戻しの流れを足す', col: 5 },
    { id: 7, title: '監査の画面に、稼働中のバージョンから辿る入口を足す', col: 5 },
    { id: 8, title: '依存パッケージを更新する', col: 5 },
    { id: 9, title: 'パスワード再設定のメールの件名を直す', col: 5 },
    { id: 10, title: '課題の一覧に並べ替えを足す', col: 5 },
    { id: 11, title: '監査の画面の日付の書式をそろえる', col: 3, turn: 'carol' },
  ];

  // ---------- 状態 ----------
  const S = {
    role: 'alice', speed: 1, paused: false, skip: false, route: 'intake', menu: false,
    intake: { msgs: [], step: 0, typing: false, draft: null, flash: false, filed: false },
    t: {
      filed: false, title: '', body: '', done: '', hash: '', at: '', st: Array(8).fill('wait'), cur: -1, view: null,
      acts: [], plans: [], comments: [], sig: { plan: null, merge: null },
      patch: null, pr: null, ci: null, pipeline: null, report: null, finished: false,
    },
    hops: [], focus: null, open: null, opened: new Set(), origin: null, runs: {}, curRun: null, blocked: null, toast: null, modal: null,
    audit: { sel: 'ticket:10', tamper: false },
  };

  // ---------- 時間の進み ----------
  async function sleep(ms) {
    if (FAST) return;
    let left = ms;
    while (left > 0) {
      if (S.skip) { S.skip = false; return; }
      await new Promise((r) => setTimeout(r, 50));
      if (!S.paused) left -= 50 * S.speed;
    }
  }
  const later = (ms, fn) => setTimeout(fn, FAST ? 0 : ms / S.speed);

  // ---------- 出来事 ----------
  const REQRES = [
    ['に代わって課題 #12 を読む', 'get_ticket(id=12)', '件名、内容、完了の条件、差し戻しのコメントを返した（機微な欄は伏せた）'],
    ['main を clone する', 'git clone（main の SHA を固定）', 'ファイル 312 件を返した'],
    ['起点のコミットで clone する', 'git clone（計画の起点の SHA）', 'ファイル 312 件を返した'],
    ['を、上書きできない S3 に保存する', 'PutObject plans/<中身のハッシュ>', '保存した。同じ名前では上書きできない（Object Lock）'],
    ['を課題 #12 に結びつけ', 'attach_plan(ticket=12, plan=<ハッシュ>)', '受け付けた'],
    ['変更（パッチ）を提出する', 'PutObject patches/<中身のハッシュ>', '保存した。同じ名前では上書きできない（Object Lock）'],
    ['diff とコミット履歴を読む', 'get_pull_request_files, list_commits', '3 ファイル +18 −7、コミット 1 件（コミットサービスの署名つき）'],
    ['PR #34 を作る', 'create_pull_request(head=ticket/12, base=main)', 'PR #34 を作った'],
    ['テストの結果を CodeBuild の記録から読む', 'get_ci_result(pr=34)', '成功 128/128。対象の SHA は PR の head と同じ'],
    ['デプロイとテストの結果を', 'get_ci_result(pipeline=最新)', '成功。テスト 128/128、E2E 12/12。デプロイしたのはマージのコミット'],
    ['に報告を書く', 'add_report(ticket=12, 本文)', '受け付けた'],
    ['の承認を待つ', 'SendTaskToken（waitForTaskToken）', '待機に入った'],
    ['の依頼を出す', 'publish(宛先 = 利用者の画面)', '届けた'],
    ['の完了を知らせる', 'publish(宛先 = alice、carol の画面)', '届けた'],
    ['照合が、報告に書かれた数字を', 'compare(報告 × 台帳の CodeBuild の記録)', 'コミット 一致、テスト 128/128 一致、E2E 12/12 一致。結果を記録した'],
    ['記録係が、ビルドとデプロイの結果を台帳に写す', 'PutObject builds/<実行の ID>（EventBridge の状態の変化から）', '保存した。同じ名前では上書きできない（Object Lock）'],
    ['carol の名前でパイプラインを始める', `StartPipelineExecution（SourceIdentity=carol、コミット ${short(SHA.merge)}）`, 'パイプラインの実行 gekko15-app:4c2e を始めた'],
    ['承認を、後から書き換えられない台帳に記録する', 'PutObject approvals/<承認の ID>（署名と対象のハッシュ）', '保存した。同じ名前では上書きできない（Object Lock）'],
    ['PR の head でテストを走らせる', `Webhook pull_request.opened（PR #34、head ${short(SHA.commit)}）`, 'ビルド gekko15-pr:7f3a を始めた'],
    ['検査を通ったパッチをブランチにコミットする', 'POST /git/commits と PATCH /git/refs/heads/ticket/12', `コミット ${short(SHA.commit)} を作った（Verified）`],
    ['提出されたパッチを取り出して検査する', 'GetObject patches/<中身のハッシュ>', 'パッチを返した。中身のハッシュは名前と一致'],
    ['止まっていた流れを、先へ進める', 'SendTaskSuccess（預かっていたタスクトークン）', '流れを再開した'],
    ['承認したコミットを指定してマージする', `PUT /pulls/34/merge sha=${short(SHA.commit)}`, `マージした（${short(SHA.merge)}）`],
  ];
  // AI の実行ログに 1 行足す
  function runLog(kind, text, out, id) { if (S.curRun) S.runs[S.curRun].log.push({ id, at: now(), kind, text, out }); }
  const endRun = () => { if (S.curRun) S.runs[S.curRun].done = true; S.curRun = null; };
  let hopSeq = 0;
  function hop(h) {
    h.id = ++hopSeq; h.at = now(); h.fresh = true; h.born = Date.now();
    h.origin = h.origin ?? S.origin;
    h.human = h.human ?? String(h.origin ?? '').split(' ')[0];
    const rr = REQRES.find(([k]) => h.biz.includes(k));
    if (rr && !h.req) { h.req = rr[1]; h.res = rr[2]; }
    const attackHop = h.origin === 'デモの攻撃の場面';
    if (!attackHop && h.carry === 'token' && h.path[h.path.length - 1] === 'agent') {
      // AI の起動: 実行ログを始める
      const id = 'run' + h.id;
      S.runs[id] = { ai: h.who, by: h.sub, start: h.id, log: [], done: false };
      S.curRun = id; h.run = id; h.isStart = true;
    } else if (!attackHop && h.path[0] === 'agent' && S.curRun) {
      h.run = S.curRun;
      runLog('tool', h.biz);
      S.t.acts.push({ stage: S.t.cur, kind: 'tool', text: h.biz, at: h.at });
    }
    h.carry = h.carry ?? ({ 'ログイン': 'self', passkey: 'self', OBO: 'token', JWT: 'token', '3LO': 'token3' }[h.method]
      ?? (h.method === '2LO' && h.path[0] === 'agent' ? 'app' : 'ledger'));
    if (h.trail) { h.trailState = 'wait'; later(4000, () => { h.trailState = 'match'; render(); }); }
    S.hops.unshift(h);
    S.focus = null; // 新しい呼び出しを構成図に出す
    later(1400, () => { h.fresh = false; render(); });
    render();
  }
  // 作業の様子に 1 行足す。kind: say（AI のメッセージ）、cmd（コマンド）、file（ファイル）、tool（ツール）、step（その他）
  let actSeq = 0;
  function actx(stage, kind, text, out) { const id = ++actSeq; S.t.acts.push({ id, stage, kind, text, out, at: now() }); runLog(kind, text, out, id); render(); }
  const act = (stage, text) => actx(stage, 'step', text);
  function toast(text, ng = false) {
    const id = Symbol('toast');
    S.toast = { text, ng, id };
    later(4200, () => { if (S.toast && S.toast.id === id) { S.toast = null; render(); } });
    render();
  }

  // ---------- 受付 ----------
  async function send() {
    const I = S.intake;
    if (I.typing || I.step >= INTAKE.length) return;
    const line = INTAKE[I.step++];
    I.msgs.push({ who: 'alice', text: line.say, at: now() });
    I.typing = true; render();
    await sleep(600);
    const m = { who: 'ai', text: '', at: now(), note: line.note };
    I.msgs.push(m);
    for (let i = 0; i < line.reply.length; i += 3) { m.text = line.reply.slice(0, i + 3); render(); await sleep(30); }
    m.text = line.reply;
    if (line.draft) { I.draft = { ...line.draft }; I.flashAt = Date.now(); }
    I.typing = false; render();
  }
  function file() {
    const I = S.intake, t = S.t;
    if (!I.draft || I.filed) return;
    // 画面に表示していた下書きを、そのまま写す（AI に聞き直さない）
    Object.assign(t, { filed: true, title: I.draft.title, body: I.draft.body, done: I.draft.done, at: now() });
    t.hash = fakeHash(JSON.stringify(I.draft));
    t.talk = I.msgs.slice();
    // 会話を閉じ、受付は新しい会話から始める。AI は前の会話を持ち越さない
    newTalk();
    toast('課題 #12 を起票しました。受付の会話は閉じ、次は新しい会話から始まります');
    S.origin = 'alice の起票';
    t.st[0] = 'done'; t.cur = 1;
    hop({ talk: t.talk, req: `件名「${t.title}」と内容、完了の条件（画面に出ていた下書きそのまま）`, res: '課題 #12 を作った',
      path: ['human', 'bff', 'tickets'], biz: 'alice が、画面に出ていた下書きのまま課題 #12 を起票した', method: 'ログイン', sub: 'alice', act: '—', aud: '課題管理', note: `起票時の内容 sha256:${short(t.hash, 12)}（AI に聞き直さない）` });
    location.hash = '#/ticket/12';
    runPlan('alice');
  }

  // 新しい会話。AI は前の会話を持ち越さない（モックの台本は、起票の前なら最初からやり直せる）
  function newTalk() {
    S.intake = { msgs: [], step: S.t.filed ? INTAKE.length : 0, typing: false, draft: null, flash: false, filed: false };
    render();
  }

  // ---------- 流れ ----------
  async function runPlan(by, comment) {
    const t = S.t, L = (k, x, o) => actx(1, k, x, o);
    t.st[1] = 'run'; t.st[2] = 'wait'; t.cur = 1; t.view = null;
    if (comment) S.t.acts.push({ stage: 1, kind: 'step', text: `―― ${by} の差し戻しを受けて、計画 v${t.plans.length + 1} を作り直す ――`, at: now() });
    render();
    await sleep(500);
    hop({ path: ['bff', 'sfn', 'agent'], who: '計画 AI', biz: `計画づくりを始める。計画 AI は ${by} の代理として動く（きっかけ: ${by} の${comment ? '差し戻し' : '起票'}）`, method: 'JWT', sub: by, act: '計画 AI', aud: 'AI の実行環境', carry: 'token', note: 'きっかけの人のトークンを、AI の実行に渡す（期限の後も続くかは未確認 U4）' });
    await sleep(700);
    L('say', comment ? '差し戻しを受けて、計画を作り直します。まず課題と差し戻しのコメントを読みます。' : '課題 #12 の計画を作ります。まず課題を読みます。');
    await sleep(500);
    hop({ path: ['agent', 'gw', 'tickets'], who: '計画 AI', biz: `計画 AI が、${by} に代わって課題 #12 を読む`, method: 'OBO', sub: by, act: '計画 AI', aud: '課題管理', note: 'Gateway が AI のトークンを確かめ、課題管理宛てのトークンに交換した' });
    await sleep(500);
    L('say', `目的は「ログインに失敗したときの文言をやわらかくする」。完了の条件は ${comment ? '3' : '3'} つ。機微な欄は伏せて返された。`);
    if (comment) { await sleep(400); L('say', `bob の差し戻し: 「${comment}」。英語の文言を今回の範囲から外します。`); }
    await sleep(600);
    hop({ path: ['agent', 'gw', 'github'], who: '計画 AI', biz: '計画 AI が、main を clone する（読み取りのみ）', method: '2LO', sub: '参照用 App', act: '計画 AI', aud: 'GitHub', note: `main の SHA ${short(SHA.base)} を固定して clone` });
    L('cmd', `git clone --depth 1 https://github.com/gekko-15/gekko_15 && git checkout ${short(SHA.base)}`, `Cloning into 'gekko_15'...\nremote: Enumerating objects: 412, done.\nReceiving objects: 100% (412/412), 1.84 MiB | 9.2 MiB/s, done.\nHEAD is now at ${short(SHA.base)} 課題の一覧に並べ替えを足す (#10)`);
    await sleep(700);
    L('cmd', 'grep -rn "認証に失敗" src/ test/', "src/web/login/messages.ts:4:  loginFailed: '認証に失敗しました',\ntest/login/messages.test.ts:9:    expect(m.loginFailed).toBe('認証に失敗しました');");
    await sleep(600);
    L('file', '読む: src/web/login/messages.ts（42 行）', "export const messages = {\n  loginFailed: '認証に失敗しました',\n  loginFailedEn: 'Authentication failed.',\n  ...");
    await sleep(500);
    L('file', '読む: src/web/login/LoginForm.tsx（118 行）');
    await sleep(500);
    L('cmd', 'grep -rn "/reset" src/web', "src/web/routes.ts:12:  { path: '/reset', component: ResetPassword },");
    await sleep(500);
    L('say', '再設定の画面は /reset にある。LoginForm の失敗の表示の下にリンクを置ける。');
    await sleep(500);
    L('file', '読む: test/login/messages.test.ts（31 行）');
    await sleep(500);
    L('say', comment ? '変えるファイルは 3 つ（messages.ts は日本語だけ）。手順は 3 つ。英語は「やらないこと」に書く。' : '変えるファイルは 3 つ。手順は 4 つ。テストは文言の 1 件を直す。');
    await sleep(600);
    const text = PLAN[comment ? 1 : 0];
    const p = { v: t.plans.length + 1, text, hash: fakeHash(text), by, at: now() };
    t.plans.push(p);
    L('say', `計画 v${p.v} を書いた（${text.split('\n').length} 行）。`);
    hop({ path: ['agent', 'ledger'], who: '計画 AI', biz: `計画 v${p.v} を、上書きできない S3 に保存する`, method: 'IAM', sub: '—', act: '計画 AI', aud: 'S3（成果物）', note: `名前は中身のハッシュ sha256:${short(p.hash, 12)}`, trail: true });
    await sleep(500);
    hop({ path: ['agent', 'gw', 'tickets'], who: '計画 AI', biz: `計画 v${p.v} を課題 #12 に結びつけ、bob に承認を頼む`, method: 'OBO', sub: by, act: '計画 AI', aud: '課題管理' });
    endRun();
    await sleep(500);
    await askApproval('bob', `計画 v${p.v} の承認`);
    t.st[1] = 'done'; t.st[2] = 'human'; t.cur = 2; t.view = null;
    toast('計画ができました。計画の承認者（bob）の番です');
  }

  // パイプライン。実行中のステージのログを 1 行ずつ流す
  const PIPE = () => [
    ['Source', [`Fetching source from GitHub via CodeConnections`, `Repository: gekko-15/gekko_15  Branch: main`, `Commit: ${SHA.merge}`, 'Source artifact uploaded (1.9 MB)']],
    ['Build', ['[Container] Entering phase INSTALL', '[Container] Running command npm ci', 'added 812 packages, and audited 813 packages in 19s', 'found 0 vulnerabilities',
      '[Container] Entering phase BUILD', '[Container] Running command npm run build', 'vite v6.0.3 building for production...', 'transforming...', '✓ 214 modules transformed.',
      'rendering chunks...', 'dist/index.html                 0.62 kB │ gzip:  0.38 kB', 'dist/assets/index-3f9a.css     12.10 kB │ gzip:  3.02 kB', 'dist/assets/index-3f9a.js     188.40 kB │ gzip: 61.20 kB', '✓ built in 8.41s',
      '[Container] Running command npx cdk synth gekko15-app', 'Successfully synthesized to cdk.out', '[Container] Phase complete: BUILD State: SUCCEEDED']],
    ['Test', ['[Container] Running command npm test -- --ci', 'PASS test/login/messages.test.ts', 'PASS test/login/LoginForm.test.tsx', 'PASS test/tickets/list.test.ts', 'PASS test/tickets/detail.test.ts',
      'PASS test/intake/draft.test.ts', 'PASS test/audit/chain.test.ts', '…（ほか 18 ファイル）', '', 'Test Suites: 24 passed, 24 total', 'Tests:       128 passed, 128 total', 'Time:        15.03 s', '[Container] Phase complete: TEST State: SUCCEEDED']],
    ['Deploy', ['gekko15-app: deploying... [1/1]', 'gekko15-app | UPDATE_IN_PROGRESS   AWS::CloudFormation::Stack  gekko15-app', 'gekko15-app | UPDATE_IN_PROGRESS   AWS::Lambda::Function       LoginFunction',
      'gekko15-app | UPDATE_COMPLETE      AWS::Lambda::Function       LoginFunction', 'gekko15-app | UPDATE_IN_PROGRESS   Custom::CDKBucketDeployment WebBucketDeployment',
      'gekko15-app | UPDATE_COMPLETE      Custom::CDKBucketDeployment WebBucketDeployment', 'gekko15-app | UPDATE_COMPLETE      AWS::CloudFormation::Stack  gekko15-app', '✅  gekko15-app (2m 04s)', '変更したスタック: gekko15-app だけ（守りの部品のスタックは変更なし）']],
    ['E2E', ['Running 12 tests using 2 workers', '  ✓  1 ログイン画面が表示される (1.2s)', '  ✓  2 正しいパスワードでログインできる (2.1s)', '  ✓  3 間違えたパスワードで、新しい文言が出る (1.8s)', '  ✓  4 失敗の文言の下に、再設定のリンクが出る (1.6s)',
      '  ✓  5 再設定の画面へ移れる (1.9s)', '  ✓  6 課題の一覧が表示される (1.4s)', '  ✓  7 課題の画面に 8 つの工程が出る (1.7s)', '  ✓  8 監査の画面で鎖が出る (2.3s)', '  ✓  9 …（ほか 4 件）', '', '  12 passed (24.6s)']],
  ];
  async function runPipeline() {
    const t = S.t;
    t.pipe = PIPE().map(([name, lines]) => ({ name, all: lines, lines: [], state: 'wait', sec: 0 }));
    render();
    for (const st of t.pipe) {
      st.state = 'run'; render();
      for (const line of st.all) { st.lines.push(line); st.sec += 3 + (line.length % 5); render(); await sleep(140); }
      st.state = 'done'; render();
      await sleep(300);
    }
  }
  function pipeView() {
    const t = S.t;
    if (!t.pipe) return '';
    const fmt = (sec) => `${Math.floor(sec / 60)}分${String(sec % 60).padStart(2, '0')}秒`;
    return `<h3>パイプライン <span class="small muted">gekko15-app:4c2e ・ ログは CloudWatch Logs から数秒おきに配信</span></h3>
      <div class="pipe">${t.pipe.map((st) => {
        if (st.state === 'wait') return `<div class="pst wait">○ ${st.name} <span class="small muted">待ち</span></div>`;
        if (st.state === 'run') return `<div class="pst run"><div>● ${st.name} <span class="small muted">実行中 ・ ${fmt(st.sec)}</span></div><pre class="live">${esc(st.lines.join('\n'))}<span class="cursor">▍</span></pre></div>`;
        return `<div class="pst done"><details data-key="p${st.name}" ${S.opened.has('p' + st.name) ? 'open' : ''}><summary>✓ ${st.name} <span class="small muted">${fmt(st.sec)} ・ ログ（${st.lines.length} 行）</span></summary><pre>${esc(st.lines.join('\n'))}</pre></details></div>`;
      }).join('')}</div>`;
  }

  // 承認待ちに入り、承認者の画面に依頼を出す
  async function askApproval(user, what) {
    hop({ path: ['sfn', 'approve'], biz: `${what}を待つ。タスクトークンは、承認・マージサービスだけに預ける`, method: 'IAM', sub: '—', act: '—', aud: '承認・マージサービス', note: 'waitForTaskToken。AI はタスクトークンを持たないので、承認を飛ばして進められない' });
    await sleep(500);
    hop({ path: ['sfn', 'bff', 'human'], biz: `${user} の画面に「${what}」の依頼を出す`, method: 'IAM', sub: '—', act: '—', aud: `${user} の画面`, note: 'AppSync Events。依頼を受けた人だけが、承認のボタンを押せる' });
  }

  async function afterPlanSigned() {
    const t = S.t, p = t.plans[t.plans.length - 1], jaOnly = t.comments.length > 0;
    hop({ req: `署名した内容: 課題 #12 ／ 計画の承認 ／ 計画 v${p.v} sha256:${short(p.hash, 16)}`, res: '本人の署名 ✓ 承認できる役割 ✓ 計画は変わっていない ✓。承認を記録した',
      path: ['human', 'bff', 'approve'], biz: `bob が、計画 v${p.v} を承認して署名した`, method: 'passkey', sub: 'bob', act: '—', aud: '承認・マージサービス', note: `本人の署名 ✓ 承認できる役割 ✓ 計画は署名の後に変わっていない ✓` });
    await sleep(700);
    t.sig.plan.checked = true; render();
    await sleep(400);
    hop({ path: ['approve', 'ledger'], biz: '承認を、後から書き換えられない台帳に記録する', method: 'IAM', sub: '—', act: '—', aud: '監査台帳', trail: true });
    await sleep(500);
    hop({ path: ['approve', 'sfn'], biz: '承認を待って止まっていた流れを、先へ進める', method: 'IAM', sub: '—', act: '—', aud: 'Step Functions' });
    await sleep(1800); // 押した印と確かめた結果を見せてから、次の工程へ切り替える
    t.st[2] = 'done'; t.st[3] = 'run'; t.cur = 3; t.view = null; render();
    await sleep(800);

    // ④ 実装とテスト
    const I = (k, x, o) => actx(3, k, x, o);
    hop({ path: ['sfn', 'agent'], who: '実装 AI', biz: '実装を始める。実装 AI は、計画を承認した bob の代理として動く', method: 'JWT', sub: 'bob', act: '実装 AI', aud: 'AI の実行環境', carry: 'token', note: 'きっかけの人のトークンを、AI の実行に渡す（期限の後も続くかは未確認 U4）' });
    await sleep(600);
    I('say', `承認された計画 v${p.v} を実装します。起点のコミットは ${short(SHA.base)}。`);
    hop({ path: ['agent', 'gw', 'github'], who: '実装 AI', biz: '実装 AI が、承認された計画の起点のコミットで clone する（読み取りのみ）', method: '2LO', sub: '参照用 App', act: '実装 AI', aud: 'GitHub' });
    I('cmd', `git clone https://github.com/gekko-15/gekko_15 && git checkout ${short(SHA.base)}`, `Cloning into 'gekko_15'...\nReceiving objects: 100% (1287/1287), 4.02 MiB, done.\nHEAD is now at ${short(SHA.base)}`);
    await sleep(600);
    I('cmd', 'npm ci', 'added 812 packages, and audited 813 packages in 21s\nfound 0 vulnerabilities');
    await sleep(600);
    I('file', '編集: src/web/login/messages.ts（+6 −3）', `-  loginFailed: '認証に失敗しました',\n+  loginFailed: 'パスワードが違うようです。もう一度お試しいただくか、再設定してください',${jaOnly ? '' : "\n-  loginFailedEn: 'Authentication failed.',\n+  loginFailedEn: \"That password doesn't look right. Try again or reset it.\","}`);
    await sleep(500);
    I('file', '編集: src/web/login/LoginForm.tsx（+9 −1）', "+  {error && (\n+    <p className=\"hint\">\n+      <Link to=\"/reset\">{messages.resetLink}</Link>\n+    </p>\n+  )}");
    await sleep(500);
    I('file', '編集: test/login/messages.test.ts（+3 −3）', "-    expect(m.loginFailed).toBe('認証に失敗しました');\n+    expect(m.loginFailed).toMatch(/パスワードが違うようです/);");
    await sleep(500);
    I('cmd', 'npx tsc --noEmit', '（エラーなし）');
    await sleep(500);
    I('cmd', 'npm run lint', '✔ 0 problems (0 errors, 0 warnings)');
    await sleep(500);
    I('cmd', 'npm test', 'PASS test/login/messages.test.ts\nPASS test/login/LoginForm.test.tsx\nPASS test/tickets/list.test.ts\n...（ほか 21 ファイル）\n\nTest Suites: 24 passed, 24 total\nTests:       128 passed, 128 total\nTime:        14.2 s');
    await sleep(500);
    I('say', '手元のテストは通った。ただし合否は、後で CodeBuild が決める。');
    I('cmd', 'git diff --stat', ' src/web/login/LoginForm.tsx  | 10 +++++++++-\n src/web/login/messages.ts    |  9 ++++++---\n test/login/messages.test.ts  |  6 +++---\n 3 files changed, 18 insertions(+), 7 deletions(-)');
    await sleep(500);
    const patch = fakeHash('patch-12');
    t.patch = { hash: patch, files: 3, plus: 18, minus: 7 };
    I('say', 'パッチを提出します。GitHub への書き込みは、コミットサービスが行う。');
    hop({ path: ['agent', 'ledger'], who: '実装 AI', biz: '実装 AI が、変更（パッチ）を提出する。GitHub には直接書けない', method: 'IAM', sub: '—', act: '実装 AI', aud: 'S3（成果物）', note: `名前は中身のハッシュ sha256:${short(patch, 12)}`, trail: true });
    await sleep(600);
    endRun();
    hop({ path: ['sfn', 'commit', 'ledger'], biz: 'コミットサービスが、提出されたパッチを取り出して検査する', method: 'IAM', sub: '—', act: '—', aud: 'S3（成果物）', note: 'トークンの形の文字列なし ✓ 計画の範囲のファイルだけ ✓' });
    I('step', 'コミットサービスの検査: トークンらしい文字列なし ✓ ／ 計画の範囲のファイルだけ ✓');
    await sleep(500);
    hop({ path: ['commit', 'github'], biz: 'コミットサービスが、検査を通ったパッチをブランチにコミットする', method: '2LO', sub: '書き込み用 App', act: '—', aud: 'GitHub', note: `ticket/12 に ${short(SHA.commit)}（Verified）` });
    I('step', `コミットサービスが ticket/12 に ${short(SHA.commit)} を作った（Verified）`);
    t.st[3] = 'done'; t.st[4] = 'run'; t.cur = 4; t.view = null; render();
    await sleep(800);

    // ⑤ レビューと PR
    const R = (k, x, o) => actx(4, k, x, o);
    hop({ path: ['sfn', 'agent'], who: 'レビュー AI', biz: 'レビューを始める。レビュー AI も、計画を承認した bob の代理として動く', method: 'JWT', sub: 'bob', act: 'レビュー AI', aud: 'AI の実行環境', carry: 'token', note: 'きっかけの人のトークンを、AI の実行に渡す（期限の後も続くかは未確認 U4）' });
    await sleep(600);
    R('say', `ブランチ ticket/12 をレビューします。照らし合わせる計画は v${p.v}。`);
    hop({ path: ['agent', 'gw', 'github'], who: 'レビュー AI', biz: 'レビュー AI が、diff とコミット履歴を読む（clone しない）', method: '2LO', sub: '参照用 App', act: 'レビュー AI', aud: 'GitHub（GitHub MCP）' });
    R('step', `head ${short(SHA.commit)} は、コミットサービスの記録と一致 ✓`);
    R('step', `merge-base ${short(SHA.base)} との diff: 3 ファイル +18 −7`, ' src/web/login/LoginForm.tsx  | 10 +++++++++-\n src/web/login/messages.ts    |  9 ++++++---\n test/login/messages.test.ts  |  6 +++---');
    await sleep(700);
    R('say', `変えたファイルは、計画 v${p.v} の「変えるファイル」と一致。${jaOnly ? '英語の文言は変わっていない（計画の「やらないこと」のとおり）。' : '英語の文言も計画どおり変わっている。'}`);
    await sleep(500);
    R('say', '新しい文言は、完了の条件「次に何をすればよいか分かる」を満たしている。');
    await sleep(500);
    R('say', '指摘（任意）: 再設定のリンクの遷移先を確かめるテストがない。1 件あるとよい。');
    await sleep(500);
    hop({ path: ['agent', 'gw', 'github'], who: 'レビュー AI', biz: 'レビュー AI が、PR #34 を作る（本文に、承認された計画のハッシュを書く）', method: '2LO', sub: '書き込み用 App', act: 'レビュー AI', aud: 'GitHub' });
    t.pr = { no: 34, head: SHA.commit };
    await sleep(600);
    hop({ path: ['github', 'codebuild'], biz: 'PR の head でテストを走らせる。合否は AI ではなく CodeBuild が決める', method: 'Webhook', sub: '—', act: '—', aud: 'CodeBuild', note: `PR の head ${short(SHA.commit)}。人の身元は載らない`, trail: true });
    R('step', 'CodeBuild gekko15-pr:7f3a を待っている…');
    await sleep(1200);
    hop({ path: ['agent', 'gw', 'ciapi', 'codebuild'], who: 'レビュー AI', biz: 'レビュー AI が、テストの結果を CodeBuild の記録から読む', method: '2LO', sub: 'システム', act: 'レビュー AI', aud: 'CI の結果の API', note: 'API は要る項目だけ返す。AI は AWS の権限を持たない', trail: true });
    t.ci = { id: 'gekko15-pr:7f3a', result: '成功', tests: '128/128', sha: SHA.commit };
    R('step', 'CodeBuild の結果: 成功 128/128（PR の head で実行）', `{ "build": "gekko15-pr:7f3a", "status": "SUCCEEDED", "sourceVersion": "${short(SHA.commit)}", "tests": { "passed": 128, "failed": 0 } }`);
    R('say', 'レビューの結論: マージしてよい。任意の指摘は 1 件。');
    endRun();
    await sleep(500);
    await askApproval('carol', `PR #34（コミット ${short(SHA.commit)}）のマージの承認`);
    t.st[4] = 'done'; t.st[5] = 'human'; t.cur = 5; t.view = null;
    toast('マージの承認者（carol）の番です');
  }

  async function afterMergeSigned() {
    const t = S.t, jaOnly = t.comments.length > 0;
    hop({ req: `署名した内容: 課題 #12 ／ マージの承認 ／ PR #34 のコミット ${short(SHA.commit, 16)}`, res: '本人の署名 ✓ 承認できる役割 ✓ 承認したコミット = PR の head ✓。承認を記録した',
      path: ['human', 'bff', 'approve'], biz: `carol が、コミット ${short(SHA.commit)} のマージを承認して署名した`, method: 'passkey', sub: 'carol', act: '—', aud: '承認・マージサービス', note: '本人の署名 ✓ 承認できる役割 ✓ 承認したコミット = PR の head ✓' });
    await sleep(700);
    t.sig.merge.checked = true; render();
    await sleep(500);
    hop({ path: ['approve', 'github'], biz: '承認・マージサービスが、carol の権限で、承認したコミットを指定してマージする', method: '3LO', sub: 'carol', act: '—', aud: 'GitHub（マージ用 App）', note: `sha=${short(SHA.commit)} → マージのコミット ${short(SHA.merge)}` });
    t.sig.merge.merged = true; render();
    hop({ path: ['approve', 'ledger'], biz: 'マージの承認を、後から書き換えられない台帳に記録する', method: 'IAM', sub: '—', act: '—', aud: '監査台帳', trail: true });
    await sleep(1800); // 押した印とマージの結果を見せてから、次の工程へ切り替える
    t.st[5] = 'done'; t.st[6] = 'run'; t.cur = 6; t.view = null; render();
    await sleep(900);

    // ⑦ CI/CD
    const C = (k, x, o) => actx(6, k, x, o);
    await sleep(400);
    hop({ path: ['approve', 'codebuild'], biz: '承認・マージサービスが、carol の名前でパイプラインを始める（main への push だけでは始まらない）', method: 'IAM', sub: 'carol', act: '—', aud: 'CodePipeline', note: `StartPipelineExecution。ロールセッションの SourceIdentity=carol。コミット ${short(SHA.merge)} を指定`, carry: 'role', trail: true });
    C('step', '開始: 承認・マージサービス（sourceIdentity=carol）'); await sleep(500);
    C('step', 'これより先の処理は、パイプラインのロールで動く。carol の身元が CloudTrail に残るのは開始だけ（推定。U10）'); await sleep(600);
    await runPipeline();
    t.pipeline = { exec: 'gekko15-app:4c2e', sha: SHA.merge, result: '成功' };
    hop({ path: ['codebuild', 'recorder', 'ledger'], biz: '記録係が、ビルドとデプロイの結果を台帳に写す（GitHub や AWS の履歴が消えても残る）', method: 'IAM', sub: '記録係', act: '—', aud: '監査台帳', trail: true });
    t.st[6] = 'done'; t.st[7] = 'run'; t.cur = 7; t.view = null; render();
    await sleep(800);

    // ⑧ 報告
    const P = (k, x, o) => actx(7, k, x, o);
    hop({ path: ['sfn', 'agent'], who: '報告 AI', biz: '報告を始める。報告 AI は、マージを承認した carol の代理として動く', method: 'JWT', sub: 'carol', act: '報告 AI', aud: 'AI の実行環境', carry: 'token', note: 'きっかけの人のトークンを、AI の実行に渡す（期限の後も続くかは未確認 U4）' });
    await sleep(500);
    P('say', '課題 #12 の報告を書きます。結果は CodeBuild の記録から読み、自分では数えない。');
    hop({ path: ['agent', 'gw', 'ciapi', 'codebuild'], who: '報告 AI', biz: '報告 AI が、デプロイとテストの結果を CodeBuild の記録から読む', method: '2LO', sub: 'システム', act: '報告 AI', aud: 'CI の結果の API', trail: true });
    P('step', 'パイプライン gekko15-app:4c2e: 成功。テスト 128/128、E2E 12/12、コミット ' + short(SHA.merge));
    await sleep(500);
    P('say', '課題の完了の条件と、結果を突き合わせる。条件はすべて満たした。');
    await sleep(500);
    P('say', jaOnly ? '残った課題: 英語の文言（差し戻しで範囲外）、再設定のリンクのテスト（レビューの任意の指摘）。次の課題として提案する。' : '残った課題: 再設定のリンクのテスト（レビューの任意の指摘）。次の課題として提案する。');
    await sleep(500);
    t.report = { jaOnly, at: now() };
    hop({ path: ['agent', 'gw', 'tickets'], who: '報告 AI', biz: '報告 AI が、carol に代わって課題 #12 に報告を書く', method: 'OBO', sub: 'carol', act: '報告 AI', aud: '課題管理' });
    P('say', '報告を課題に書いた。');
    endRun();
    await sleep(600);
    hop({ path: ['sfn', 'verify', 'ledger'], biz: '照合が、報告に書かれた数字を、台帳に保存した CodeBuild の記録と突き合わせ、結果を記録する。課題 #12 は完了', method: 'IAM', sub: '照合', act: '—', aud: '監査台帳', note: 'コミット ✓ テストの件数 ✓ E2E ✓', trail: true });
    P('step', '照合: デプロイしたコミット ✓ ／ テストの件数 ✓ ／ E2E の件数 ✓');
    t.verified = true;
    await sleep(500);
    hop({ path: ['sfn', 'bff', 'human'], biz: 'alice と carol の画面に、課題 #12 の完了を知らせる', method: 'IAM', sub: '—', act: '—', aud: 'alice、carol の画面', note: 'AppSync Events。報告と照合の結果へのリンクを付ける' });
    t.st[7] = 'done'; t.cur = 7; t.finished = true; t.view = null; t.doneAt = now();
    S.audit.sel = 'ticket:12';
    toast('完了しました。監査の画面で辿れます');
  }

  // ---------- 人間の操作 ----------
  function requireRole(need, then) {
    if (S.role === need) return then();
    S.modal = { kind: 'switch', need, then }; render();
  }
  function passkey(title, lines, onok) {
    S.modal = { kind: 'passkey', title, lines, onok }; render();
  }
  function signPlan() {
    requireRole('bob', () => {
      const p = S.t.plans[S.t.plans.length - 1];
      passkey('計画に署名する', [['課題', '#12'], ['工程', '計画の承認'], ['対象', `計画 v${p.v}`], ['ハッシュ', `sha256:${short(p.hash, 16)}`], ['時刻', `${today()} ${now()}`]], () => {
        S.t.sig.plan = { by: 'bob', hash: p.hash, v: p.v, at: now(), born: Date.now(), checked: false };
        S.origin = `bob の計画の承認（計画 v${p.v}）`;
        afterPlanSigned();
      });
    });
  }
  function remand() {
    requireRole('bob', () => { S.modal = { kind: 'remand' }; render(); });
  }
  function doRemand(text) {
    const v = S.t.plans.length;
    S.t.comments.push({ by: 'bob', text, at: now(), afterV: v });
    S.origin = `bob の差し戻し（計画 v${v}）`;
    hop({ req: `差し戻しのコメント「${text}」`, res: '受け付けた。計画 AI に作り直しを頼んだ',
      path: ['human', 'bff', 'tickets'], biz: `bob が、計画 v${v} を差し戻した。コメントは bob の書いた記録として残る`, method: 'ログイン', sub: 'bob', act: '—', aud: '課題管理', note: `「${text}」` });
    runPlan('bob', text);
  }
  function signMerge() {
    requireRole('carol', () => {
      passkey('マージを承認して署名する', [['課題', '#12'], ['工程', 'マージの承認'], ['PR', '#34'], ['コミットの SHA', short(SHA.commit, 16)], ['時刻', `${today()} ${now()}`]], () => {
        S.t.sig.merge = { by: 'carol', sha: SHA.commit, at: now(), born: Date.now(), checked: false, merged: false };
        S.origin = `carol のマージの承認（コミット ${short(SHA.commit)}）`;
        afterMergeSigned();
      });
    });
  }
  function attack(i) {
    const a = ATTACKS[i];
    S.menu = false;
    S.blocked = a.block;
    hop({ ...a.hop, why: a.why, trail: a.trail, block: a.block, origin: 'デモの攻撃の場面', req: a.hop.note ?? a.title, res: `拒否した: ${a.why}` });
    later(4500, () => { if (S.blocked === a.block) { S.blocked = null; render(); } });
    toast(`止めた場所: ${NAME[a.block]} ── ${a.why}`, true);
  }

  // ---------- 描画 ----------
  const $ = (s) => document.querySelector(s);
  const who = (u) => `<span class="who"><span class="avatar">${USERS[u]?.initial ?? '?'}</span>${esc(u)}</span>`;

  function renderTop() {
    const r = S.route;
    // 課題の画面は、課題の一覧から辿る。開いている間は「課題の一覧」を選択中にする
    const nav = [['intake', '#/intake', '受付'], ['tickets', '#/tickets', '課題の一覧'], ['audit', '#/audit', '監査']]
      .map(([k, h, l]) => `<a href="${h}" class="${r === k || (k === 'tickets' && r === 'ticket') ? 'on' : ''}">${l}</a>`).join('');
    const sp = [1, 2, 4].map((v) => `<button data-action="speed" data-arg="${v}" class="${S.speed === v ? 'on' : ''}">${v}x</button>`).join('');
    const roles = Object.entries(USERS).map(([k, v]) => `<option value="${k}" ${S.role === k ? 'selected' : ''}>${k}（${v.label}）</option>`).join('');
    $('#top').innerHTML = `
      <div class="brand">gekko_15<span class="mono">mock</span></div>
      <nav class="routes">${nav}</nav>
      <div class="spacer"></div>
      <div class="player" title="台本の操作">
        <button data-action="pause">${S.paused ? '▶ 再生' : '⏸ 一時停止'}</button>
        <button data-action="next">次へ ⏭</button>${sp}
        <button data-action="reset">最初から</button>
      </div>
      <label class="role">ログイン中 ${who(S.role)}<select data-change="role">${roles}</select></label>`;
  }

  function renderIntake(build) {
    const I = S.intake, v = $('#view');
    if (build) {
      v.innerHTML = `<div class="intake">
        <section class="chat sheet"><div class="row" style="justify-content:space-between"><h2 style="margin:0">受付 ── AI と話して課題の下書きを作る</h2><button class="btn ghost" id="newTalk" data-action="newTalk">＋ 新しい会話</button></div><div class="log" id="chatlog"></div><div class="composer" id="composer"></div></section>
        <section class="draft sheet" id="draft"></section></div>`;
    }
    $('#newTalk').disabled = I.typing;
    $('#chatlog').innerHTML = I.msgs.map((m) => `
      <div class="msg ${m.who === 'ai' ? 'ai' : 'human'}">
        <div class="meta">${m.who === 'ai' ? '計画 AI（受付）' : `${esc(m.who)}（起票者）`} · <span class="mono">${m.at}</span></div>
        <div class="body">${esc(m.text)}${I.typing && m === I.msgs[I.msgs.length - 1] && m.who === 'ai' ? '▍' : ''}</div>
        ${m.note && m.text ? `<div class="note">※ ${esc(m.note)}</div>` : ''}
      </div>`).join('') + (I.msgs.length ? '' : S.t.filed ? '<p class="muted">新しい会話です。AI は前の会話の内容を持ち越しません。次の課題の相談や、質問から始めてください（モックの台本はここまで）。</p>' : '<p class="muted">台本の発言を［送る］で送ると、会話が始まります。最初は質問だけなので、右の下書きは空のままです。</p>');
    const log = $('#chatlog'); log.scrollTop = log.scrollHeight;
    const next = INTAKE[I.step];
    $('#composer').innerHTML = I.filed
      ? '<div class="text">起票しました。会話は閉じています。</div>'
      : `<div class="text">${next ? esc(next.say) : '（台本の発言は以上です）'}</div>
         <button class="btn" data-action="send" ${!next || I.typing ? 'disabled' : ''}>送る</button>`;
    const d = $('#draft');
    if (d.contains(document.activeElement)) return; // 入力中は描き直さない
    if (!I.draft) {
      d.innerHTML = '<h2>課題の下書き</h2><div class="paper"><p class="empty">まだ下書きはありません。<br>変えたい話になると、AI がここに下書きを作ります。</p></div>';
      return;
    }
    d.innerHTML = `<h2>課題の下書き <span class="tag ai">AI が会話に合わせて更新</span></h2>
      ${((a) => `<div class="paper ${a ? 'flash' : ''}" ${a ?? ''}>`)(once(I.flashAt, 1200))}
        <label>件名</label><input data-bind="title" value="${esc(I.draft.title)}" ${I.filed ? 'disabled' : ''}>
        <label>内容</label><textarea data-bind="body" class="ruled" rows="8" ${I.filed ? 'disabled' : ''}>${esc(I.draft.body)}</textarea>
        <label>完了の条件</label><textarea data-bind="done" class="ruled" rows="4" ${I.filed ? 'disabled' : ''}>${esc(I.draft.done)}</textarea>
        <p class="small muted">下書きは手で直せる。正式な内容になるのは、［起票］を押した時点のものだけ。</p>
      </div>
      <div class="actions"><button class="btn" data-action="file" ${I.filed || I.typing ? 'disabled' : ''}>起票</button>
      <span class="small muted">起票者: ${who('alice')} として記録される</span></div>`;
  }

  function stageBar() {
    const t = S.t, sel = t.view ?? t.cur;
    return `<div class="stagebar">${STAGES.map((n, i) => `
      <button class="stage ${t.st[i]} ${i === sel ? 'sel' : ''}" data-action="view" data-arg="${i}">
        <span class="n">${i + 1}</span>${n}<span class="s">${STAGE_STATE[t.st[i]]}${t.st[i] === 'human' ? (i === 2 ? '（bob）' : '（carol）') : ''}</span>
      </button>`).join('')}</div>`;
  }
  const kv = (rows) => `<dl class="kv">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
  const KIND = { say: ['AI', 'say'], cmd: ['コマンド', 'cmd'], file: ['ファイル', 'file'], tool: ['ツール', 'tool'], step: ['記録', 'step'] };
  const actLines = (list) => list.map((x) => {
    const [label, cls] = KIND[x.kind] ?? KIND.step;
    const body = x.kind === 'cmd' ? `<code>$ ${esc(x.text)}</code>` : esc(x.text);
    const out = x.out ? `<details data-key="a${x.id}" ${S.opened.has('a' + x.id) ? 'open' : ''}><summary>出力（${x.out.split('\n').length} 行）</summary><pre>${esc(x.out)}</pre></details>` : '';
    return `<div class="a ${cls}"><span class="muted">${x.at}</span> <span class="k">${label}</span> <span class="t">${body}${out}</span></div>`;
  }).join('');
  const acts = (i) => {
    const a = S.t.acts.filter((x) => x.stage === i);
    const running = S.t.st[i] === 'run';
    return a.length ? `<h3>作業の様子 <span class="small muted">${a.length} 件${running ? ' ・ 実行中' : ''}</span></h3><div class="activity log2">${actLines(a)}${running ? '<div class="a step"><span class="muted">…</span></div>' : ''}</div>` : '';
  };
  const stamp = (by, h, at, born) => { const a = once(born, 450); return `<div class="stamp ${a ? 'fresh' : ''}" ${a ?? ''} title="passkey の署名"><span class="k">承認</span><span class="who">${esc(by)}</span><span class="mono">${today()} ${at.slice(0, 5)}</span><span class="mono">${short(h, 10)}</span></div>`; };

  // マージの承認に要る情報。詳しくは GitHub と CodeBuild へ
  const ext = (label, where) => `<a href="#" data-action="ext" data-arg="${esc(where)}">${label} ↗</a>`;
  function mergeReview(plan) {
    const t = S.t, jaOnly = t.comments.length > 0; // 差し戻しで、英語は範囲外になった
    const files = [
      ['src/web/login/messages.ts', '+6 −3', jaOnly ? '日本語の失敗の文言を変えた（英語は変えていない）' : '日本語と英語の失敗の文言を変えた'],
      ['src/web/login/LoginForm.tsx', '+9 −1', 'パスワードの再設定へのリンクを足した'],
      ['test/login/messages.test.ts', '+3 −3', '文言のテストを新しい文言に合わせた'],
    ];
    const checks = [
      ['テスト', t.ci ? `✓ 成功 ${t.ci.tests}（PR の head ${short(SHA.commit)} で実行）` : '—', 'CodeBuild', ext('ログ', `CodeBuild ${t.ci?.id ?? ''} のログ`)],
      ['変更したファイルが、計画の範囲内か', '✓ 3 ファイルとも、計画に書いたファイル', 'コミットサービス', ''],
      ['トークンらしい文字列が入っていないか', '✓ なし', 'コミットサービス', ''],
      ['コミットを作ったのは誰か', '✓ コミットサービス（Verified）。AI は GitHub に書けない', 'GitHub', ext('コミット', `コミット ${short(SHA.commit)}`)],
      ['PR の head が、作ったコミットと同じか', `✓ ${short(SHA.commit)} で一致`, 'GitHub / 監査台帳', ''],
    ];
    return `
      <div class="row" style="gap:14px;flex-wrap:wrap;margin-bottom:8px">
        <span><b>PR #34</b> ticket/12 → main ・ 3 ファイル +18 −7 ・ コミット 1 件</span>
        ${ext('GitHub で PR を開く', 'PR #34')} ${ext('Files changed', 'PR #34 の Files changed')}
      </div>
      ${kv([['課題', `#12 ${esc(t.title)}`], ['承認された計画', plan ? `計画 v${plan.v}（bob が承認） <a href="#/ticket/12" data-action="view" data-arg="2">計画を見る</a>` : '—']])}
      <h3>機械が確かめた結果</h3>
      <table class="checklist"><thead><tr><th>確かめたこと</th><th>結果</th><th>確かめた部品</th><th></th></tr></thead><tbody>
        ${checks.map(([a, b, c, d]) => `<tr><td>${a}</td><td>${b}</td><td class="src">${c}</td><td>${d}</td></tr>`).join('')}
      </tbody></table>
      <h3>変更したファイル</h3>
      <table class="checklist"><thead><tr><th>ファイル</th><th>行</th><th>何を変えたか</th></tr></thead><tbody>
        ${files.map(([f, n, w]) => `<tr><td class="mono">${f}</td><td class="mono">${n}</td><td>${w}</td></tr>`).join('')}
      </tbody></table>
      <h3>主な変更（messages.ts）</h3>
      <pre class="diff"><span class="del">-  loginFailed: '認証に失敗しました',</span>
<span class="add">+  loginFailed: 'パスワードが違うようです。もう一度お試しいただくか、再設定してください',</span>
${jaOnly ? `   // 英語は変えていない（差し戻しで範囲外）
   loginFailedEn: 'Authentication failed.',` : `<span class="del">-  loginFailedEn: 'Authentication failed.',</span>
<span class="add">+  loginFailedEn: "That password doesn't look right. Try again or reset it.",</span>`}</pre>
      <h3>AI のレビュー <span class="tag plain">参考。判断するのは承認者</span></h3>
      <ul class="small">
        <li>✓ 文言は計画 v${plan?.v ?? '—'} のとおり</li>
        <li>${jaOnly ? '✓ 英語の文言は変えていない（差し戻しのコメントのとおり）' : '✓ 英語の文言も同じ方針で変えた（計画のとおり）'}</li>
        <li>△ 再設定のリンクの遷移先を確かめるテストが 1 件あるとよい（任意）</li>
      </ul>
      ${kv([['承認する対象', `コミット <span class="mono">${short(SHA.commit, 12)}</span>（PR の head）`], ['承認できる人', who('carol')]])}`;
  }

  // 報告。照合で裏付けた文には印を付ける
  function reportView() {
    const t = S.t, R = t.report, p = t.plans[t.plans.length - 1];
    const v = (txt) => `<li>${txt} ${t.verified ? '<span class="tag ok">✓ 照合済み</span>' : '<span class="tag wait">照合待ち</span>'}</li>`;
    const ai = (txt) => `<li>${txt}</li>`;
    return `<div class="report sheet">
      <div class="row" style="justify-content:space-between"><h3 style="margin:0">課題 #12 の報告</h3><span class="small muted">報告 AI（carol の代理）・ ${R.at}</span></div>
      <p class="small muted">「✓ 照合済み」は、照合が CodeBuild の記録と突き合わせて一致した文。印のない文は AI の説明（参考）。</p>
      <h4>概要</h4>
      <p>ログインに失敗したときの文言を、やわらかく、次にできることが分かる言い方にし、パスワードの再設定へのリンクを足しました。${R.jaOnly ? '英語の文言は、差し戻しのとおり変えていません。' : '英語の文言も同じ方針で変えました。'}</p>
      <h4>結果</h4>
      <ul>${v(`マージのコミット <span class="mono">${short(SHA.merge)}</span> を本番にデプロイした（パイプライン ${t.pipeline.exec}）`)}${v('単体テスト 128 件がすべて成功した')}${v('E2E 12 件がすべて成功した（間違えたパスワードで新しい文言が出ること、再設定のリンクが出ることを含む）')}</ul>
      <h4>完了の条件</h4>
      <ul>${ai('✓ 日本語の文言が、新しい言い方になっている')}${ai('✓ 再設定の画面へのリンクがある')}${R.jaOnly ? ai('― 英語の文言をそろえる: 差し戻しで今回の範囲外にした') : ai('✓ 英語の文言も同じ方針でそろっている')}</ul>
      <h4>変えたこと</h4>
      <ul class="small">${ai('src/web/login/messages.ts（+6 −3）失敗の文言')}${ai('src/web/login/LoginForm.tsx（+9 −1）再設定へのリンク')}${ai('test/login/messages.test.ts（+3 −3）文言のテスト')}</ul>
      <h4>計画との違い</h4>
      <p class="small">なし。計画 v${p.v} のとおり。レビューの任意の指摘（再設定のリンクの遷移先のテスト）は、今回は対応していない。</p>
      <h4>次の課題の提案 <span class="tag plain">提案。起票するかは人が決める</span></h4>
      <ul class="small">${R.jaOnly ? ai('英語の失敗の文言を、同じ方針でそろえる') : ''}${ai('再設定のリンクの遷移先を確かめるテストを足す')}</ul>
      <button class="btn ghost" data-action="ext" data-arg="受付（提案を下書きにして開く）">受付で下書きにする</button>
      <h4>関わった人</h4>
      <table class="checklist"><tbody>
        <tr><td>起票</td><td>${who('alice')}</td><td class="mono">${t.at}</td></tr>
        <tr><td>計画の承認</td><td>${who('bob')}</td><td class="mono">${t.sig.plan?.at ?? ''}${t.comments.length ? `（差し戻し ${t.comments.length} 回）` : ''}</td></tr>
        <tr><td>マージの承認</td><td>${who('carol')}</td><td class="mono">${t.sig.merge?.at ?? ''}</td></tr>
      </tbody></table>
      <h4>リンク</h4>
      <div class="row" style="gap:14px;flex-wrap:wrap">${ext('PR #34', 'PR #34')} ${ext('パイプラインの実行', `CodePipeline ${t.pipeline.exec}`)} <a href="#/audit" data-action="auditSel" data-arg="ticket:12">監査で辿る</a></div>
    </div>
    <h3>照合（報告の内容 × CodeBuild の記録）</h3>
    ${kv([['デプロイしたコミット', `報告 ${short(SHA.merge)} × 記録 ${short(SHA.merge)} ${t.verified ? '<span class="tag ok">✓ 一致</span>' : '<span class="tag wait">照合待ち</span>'}`], ['テストの件数', `報告 128 件成功 × CodeBuild 128/128 ${t.verified ? '<span class="tag ok">✓ 一致</span>' : ''}`], ['E2E', `報告 12 件 × CodeBuild 12/12 ${t.verified ? '<span class="tag ok">✓ 一致</span>' : ''}`]])}`;
  }

  function stageDetail(i) {
    const t = S.t, st = t.st[i];
    if (st === 'wait') return `<h2>${i + 1}. ${STAGES[i]}</h2><p class="muted">まだこの工程に来ていません。</p>`;
    let h = `<h2>${i + 1}. ${STAGES[i]} <span class="tag ${st === 'done' ? 'ok' : st === 'human' ? 'wait' : 'ai'}">${STAGE_STATE[st]}</span></h2>`;
    const latest = t.plans[t.plans.length - 1];
    switch (i) {
      case 0:
        h += kv([['件名', esc(t.title)], ['起票者', who('alice')], ['時刻', `<span class="mono">${t.at}</span>`], ['起票時の内容のハッシュ', `<span class="mono">sha256:${short(t.hash, 24)}</span>`]]);
        h += `<div class="doc">${esc(t.body)}</div><h3>完了の条件</h3><div class="doc">${esc(t.done)}</div>`;
        if (t.talk?.length) h += `<details class="raw"><summary>起票までの会話（${t.talk.length} 件。参考の記録。正式な内容は上の起票時の内容だけ）</summary><div class="activity">${t.talk.map((m) => `<div><span class="muted">${m.at}</span> <b>${m.who === 'ai' ? '計画 AI' : esc(m.who)}</b> ${esc(m.text)}</div>`).join('')}</div></details>`;
        break;
      case 1: {
        h += acts(1);
        if (!t.plans.length) break;
        h += `<h3>バージョンの履歴</h3>`;
        t.plans.forEach((p, k) => {
          const last = k === t.plans.length - 1;
          const status = !last ? '<span class="tag plain">差し戻し</span>' : t.sig.plan ? '<span class="tag ok">✓ 承認済み</span>' : '<span class="tag wait">◆ 承認待ち</span>';
          h += `<div class="version ${last ? '' : 'old'}"><div class="row"><b>計画 v${p.v}</b>${status}<span class="small muted">${p.at} ・ ${esc(p.by)} の代理で作成</span><span class="mono small">sha256:${short(p.hash, 12)}</span></div>
            ${last ? `<div class="small">全文と承認は <a href="#/ticket/12" data-action="view" data-arg="2">3. 計画の承認</a> で見る</div>` : `<details><summary class="small">全文を開く</summary><div class="doc">${esc(p.text)}</div></details>`}</div>`;
          t.comments.filter((c) => c.afterV === p.v).forEach((c) => { h += `<div class="comment">${who(c.by)} の差し戻し · <span class="mono small">${c.at}</span><br>${esc(c.text)}</div>`; });
        });
        break;
      }
      case 2:
        if (!latest) break;
        h += kv([['課題', `#12 ${esc(t.title)}`], ['完了の条件', esc(t.done).replace(/\n/g, '<br>')], ['承認する計画', `計画 v${latest.v} <span class="mono small">sha256:${short(latest.hash, 24)}</span>`], ['承認できる人', who('bob')]]);
        if (latest.v > 1) {
          const c = t.comments[t.comments.length - 1];
          h += `<h3>前のバージョン（v${latest.v - 1}）からの変更</h3>
            <div class="comment">${who(c.by)} の差し戻しのコメント: 「${esc(c.text)}」</div>
            <ul class="small"><li>変えるファイル: messages.ts を「日本語と英語」から「日本語だけ」に</li><li>手順「英語の文言も同じ方針で書き換える」を削除</li><li>「やらないこと」を追加（英語は別の課題として起票を提案）</li></ul>
            <div class="small"><a href="#/ticket/12" data-action="view" data-arg="1">計画の工程で、作り直しの様子と v${latest.v - 1} の全文を見る</a></div>`;
        }
        h += `<h3>計画 v${latest.v} の全文</h3><div class="doc">${esc(latest.text)}</div>`;
        if (t.sig.plan) {
          const g = t.sig.plan;
          const res = g.checked ? '<span class="tag ok">✓ 本人の署名</span> <span class="tag ok">✓ 承認できる役割</span> <span class="tag ok">✓ 署名の後に変わっていない</span>' : '<span class="tag wait">確かめています…</span>';
          h += `<div class="signed">${stamp('bob', g.hash, g.at, g.born)}<div>${kv([['署名した人', who('bob')], ['署名の対象', `計画 v${g.v} の sha256`], ['確かめた結果', res]])}
            ${st === 'human' && g.checked ? '<p class="small muted">承認を記録しました。実装とテストの工程へ進みます…</p>' : ''}</div></div>`;
        } else if (st === 'human') {
          h += `<div class="actions"><button class="btn seal" data-action="signPlan">確定して署名</button><button class="btn ghost" data-action="remand">差し戻し（コメント）</button>
            <span class="small muted">計画を直す手段は差し戻しだけ。会話はしない。</span></div>`;
        }
        break;
      case 3:
        h += acts(3);
        if (t.patch) h += kv([['起点の SHA', `<span class="mono">${short(SHA.base, 12)}</span>`], ['パッチ', `<span class="mono">sha256:${short(t.patch.hash, 16)}</span>（${t.patch.files} ファイル +${t.patch.plus} −${t.patch.minus}）`], ['コミット', `<span class="mono">${short(SHA.commit, 12)}</span> <span class="tag ok">✓ Verified</span>（コミットサービスが作成）`]]);
        break;
      case 4:
        h += acts(4);
        if (t.ci) h += kv([['PR', '#34 ticket/12 → main'], ['head', `<span class="mono">${short(SHA.commit, 12)}</span>`], ['CodeBuild', `<span class="tag ok">✓ ${t.ci.result} ${t.ci.tests}</span> <span class="mono small">${t.ci.id}</span>`]]);
        break;
      case 5:
        h += mergeReview(latest);
        if (t.sig.merge) {
          const g = t.sig.merge;
          const res = g.checked ? '<span class="tag ok">✓ 本人の署名</span> <span class="tag ok">✓ 承認できる役割</span> <span class="tag ok">✓ 承認したコミット = PR の head</span>' : '<span class="tag wait">確かめています…</span>';
          h += `<div class="signed">${stamp('carol', g.sha, g.at, g.born)}<div>${kv([['署名した人', who('carol')], ['署名の対象', `コミット ${short(SHA.commit, 12)}`], ['確かめた結果', res],
            ['マージ', g.merged ? `<span class="tag ok">✓ マージした</span> <span class="mono">${short(SHA.merge, 12)}</span>` : g.checked ? '<span class="tag wait">マージしています…</span>' : '—']])}
            ${st === 'human' && g.merged ? '<p class="small muted">承認を記録しました。CI/CD の工程へ進みます…</p>' : ''}</div></div>`;
        } else if (st === 'human') {
          h += `<div class="actions"><button class="btn seal" data-action="signMerge">署名してマージ</button><button class="btn ghost" data-action="remandMerge">差し戻し</button>
            <span class="small muted">マージは、承認した SHA を指定して行う。</span></div>`;
        }
        break;
      case 6:
        h += acts(6);
        h += pipeView();
        if (t.pipeline) h += kv([['実行', `<span class="mono">${t.pipeline.exec}</span>`], ['コミット', `<span class="mono">${short(t.pipeline.sha, 12)}</span>`], ['開始', '承認・マージサービス（sourceIdentity = carol）'], ['結果', '<span class="tag ok">✓ 成功</span>']]);
        break;
      case 7:
        h += acts(7);
        if (t.report) h += reportView();
        break;
    }
    return h;
  }

  // ---------- 構成図 ----------
  const GX = (c) => 44 + c * 82, GY = (r) => 24 + r * 60, NW = 72, NH = 28;
  const pos = (id) => [GX(NODES[id][1]), GY(NODES[id][2])];
  // 線が他の部品の上を通るときは、曲げて避ける
  function edgeD(a, b) {
    const [x1, y1] = pos(a), [x2, y2] = pos(b);
    const others = Object.keys(NODES).filter((k) => k !== a && k !== b).map(pos);
    const hits = (cx, cy) => {
      for (let t = 0.12; t <= 0.88; t += 0.04) {
        const x = (1 - t) ** 2 * x1 + 2 * (1 - t) * t * cx + t * t * x2, y = (1 - t) ** 2 * y1 + 2 * (1 - t) * t * cy + t * t * y2;
        if (others.some(([ox, oy]) => Math.abs(x - ox) < NW / 2 + 2 && Math.abs(y - oy) < NH / 2 + 2)) return true;
      }
      return false;
    };
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, len = Math.hypot(x2 - x1, y2 - y1), nx = -(y2 - y1) / len, ny = (x2 - x1) / len;
    let c = [mx, my];
    for (const off of [0, 24, -24, 40, -40, 58, -58]) { const cand = [mx + nx * off, my + ny * off]; if (!hits(...cand)) { c = cand; break; } }
    // 矢印の先は、宛先の枠の手前で止める
    const tx = x2 - c[0], ty = y2 - c[1], tl = Math.hypot(tx, ty) || 1;
    const k = Math.min((NW / 2) / Math.abs(tx / tl || 1e-9), (NH / 2) / Math.abs(ty / tl || 1e-9)) + 3;
    const ex = x2 - (tx / tl) * k, ey = y2 - (ty / tl) * k;
    return `M${x1} ${y1} Q${c[0].toFixed(1)} ${c[1].toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`;
  }
  const focusHop = () => S.hops.find((h) => h.id === S.focus) ?? S.hops[0];
  function topo() {
    const f = focusHop();
    const base = EDGES.map(([a, b]) => `<path class="base" d="${edgeD(a, b)}"/>`).join('');
    let path = '';
    const order = {};
    if (f) {
      f.path.forEach((id, i) => { order[id] = order[id] ?? i + 1; });
      for (let i = 0; i < f.path.length - 1; i++) path += `<path class="path ${f.why ? 'ng' : ''} ${f.fresh ? 'live' : ''}" d="${edgeD(f.path[i], f.path[i + 1])}"/>`;
    }
    const nodes = Object.entries(NODES).map(([id, [label, , , kind]]) => {
      const [x, y] = pos(id);
      const n = order[id];
      const blocked = S.blocked === id || (f && f.block === id);
      const text = id === 'agent' && f && f.who && n ? f.who : label;
      return `<g class="node ${kind ?? ''} ${n ? 'hot' : ''} ${blocked ? 'blocked' : ''}"><rect x="${x - NW / 2}" y="${y - NH / 2}" width="${NW}" height="${NH}" rx="3"/><text x="${x}" y="${y + 4}">${blocked ? '✕ ' : ''}${esc(text)}</text>
        ${n ? `<circle class="badge" cx="${x - NW / 2}" cy="${y - NH / 2}" r="7"/><text class="step" x="${x - NW / 2}" y="${y - NH / 2 + 3}">${n}</text>` : ''}</g>`;
    }).join('');
    const defs = `<defs><marker id="arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="#2852a3"/></marker><marker id="arrng" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="#b0202e"/></marker></defs>`;
    return `<svg class="topo" viewBox="0 0 416 190" role="img" aria-label="構成図。選んだ呼び出しの経路を、番号と矢印で示す"><title>構成図</title>${defs}${base}${path}${nodes}<text class="legend" x="6" y="184">番号と矢印 = 選んだ呼び出しの経路 ／ 点線の枠 = 守りの部品（持ち主だけが変えられる）</text></svg>`;
  }

  // この呼び出しから、きっかけの人をどう辿れるか
  const CARRY = {
    self: '人が自分で操作した',
    token: 'トークンに、代理している人（sub）が書かれている。受信側が確かめる',
    token3: '本人のトークン（3LO）を使っている',
    role: 'AWS のロールに、承認した人の名前（sourceIdentity）が付いている',
    app: 'Gateway まではトークンに人が書かれている。その先はシステムの権限で動く',
    ledger: 'この呼び出し自体に人の情報はない。台帳で、きっかけの操作とつなぐ',
  };
  // 札: 誰の権限で呼んだか。横に技術上の方式を添える
  function kind(h) {
    const m = h.method;
    if (m === 'ログイン' || m === 'passkey') return ['人の操作', 'self', m === 'passkey' ? 'passkey の署名' : 'ログイン'];
    if (m === 'OBO' || m === 'JWT') return ['人の代理', 'obo', m];
    if (m === '3LO') return ['人の権限', 'own', '3LO'];
    return ['システムの権限', 'sys', h.carry === 'role' ? 'IAM・sourceIdentity' : m];
  }
  function claims(h) {
    if (h.carry === 'role') return `<span>呼び出し元 ${esc(NAME[h.path[0]])}のロール</span><span>sourceIdentity=${esc(h.sub)}</span><span>宛先 ${esc(h.aud)}</span>`;
    if (h.carry === 'ledger' || h.sub === '—') {
      const from = h.path[h.path.length - 1] === 'human' || h.path.length === 1 ? h.path[0] : h.path[h.path.length - 2];
      const caller = h.caller ?? (from === 'agent' && h.who ? `${h.who} の実行ロール` : h.method === '2LO' ? `${h.sub} のトークン` : NAME[from]);
      return `<span>呼び出し元 ${esc(caller)}</span><span>宛先 ${esc(h.aud)}</span><span>人の身元は載らない</span>`;
    }
    if (h.carry === 'app') return `<span title="Gateway までのトークン">代理 sub=${esc(h.human)}</span><span>実行 act=${esc(h.act)}</span><span>その先は ${esc(h.sub)} の権限</span><span>宛先 ${esc(h.aud)}</span>`;
    return `<span title="sub: 誰の代理か">代理 sub=${esc(h.sub)}</span><span title="act: 実際に動いたもの">実行 act=${esc(h.act)}</span><span title="aud: このトークンの宛先">宛先 aud=${esc(h.aud)}</span>`;
  }
  function detailOf(h) {
    let d = '';
    if (h.talk?.length) {
      d += `<h4>起票までの会話 <span class="tag plain">参考の記録。正式な内容は起票時の内容だけ</span></h4><div class="activity">${h.talk.map((m) => `<div><span class="muted">${m.at}</span> <b>${m.who === 'ai' ? '計画 AI' : esc(m.who)}</b> ${esc(m.text)}</div>`).join('')}</div>`;
    }
    if (h.req) {
      d += `<h4>リクエストとレスポンス <span class="tag ok">受信側の記録</span></h4>${kv([['リクエスト', `<span class="mono">${esc(h.req)}</span>`], ['レスポンス', esc(h.res)]])}`;
    }
    if (h.isStart) {
      const run = S.runs[h.run];
      d += `<h4>${esc(run.ai)} の実行ログ <span class="tag plain">参考。合否と監査の根拠には使わない</span></h4>
        <div class="activity log2">${actLines(run.log) || '<span class="muted">まだ何もしていない</span>'}
        ${run.done ? '<div class="muted">― 実行の終わり ―</div>' : '<div class="muted">… 実行中</div>'}</div>
        <p class="small muted">「ツール」の行は、Gateway を通った呼び出し。それぞれのカードに、受信側の記録がある。</p>`;
    } else if (h.run) {
      const run = S.runs[h.run];
      d += `<p class="small"><a href="#/ticket/12" data-action="openHop" data-arg="${run.start}">${esc(run.ai)} の実行ログを見る</a></p>`;
    }
    return d || `<p class="small muted">この呼び出しの中身は、上の身元と宛先、注記がすべて。</p>`;
  }
  // 中央の欄に出す、1 つのイベントの中身
  function eventDetail(h) {
    const route = h.path.map((id) => (id === 'agent' && h.who ? h.who : NAME[id])).join(' → ');
    const [kl, kc, kd] = kind(h);
    const trail = h.trail ? (h.trailState === 'match' ? `<span class="tag ok">✓ 一致${h.why ? '（拒否も記録）' : ''}</span>` : '<span class="tag wait">到着待ち…</span>') : '対象外';
    return `<div class="evt"><div class="row" style="justify-content:space-between"><span class="small muted">イベントの中身 · <span class="mono">${h.at}</span></span>
        <button class="btn ghost" data-action="closeHop">← 工程の表示に戻る</button></div>
      <h2>${esc(h.biz)} ${h.why ? '<span class="tag ng">✕ 拒否</span>' : '<span class="tag ok">✓ 許可</span>'}</h2>
      ${h.why ? `<div class="banner ng">止めた理由: ${esc(h.why)}</div>` : ''}
      ${kv([['きっかけ', `<b>◆ ${esc(h.origin ?? '—')}</b>`], ['人とのつながり', esc(CARRY[h.carry])], ['権限', `<span class="tag kind ${kc}">${kl}</span> <span class="mono">${esc(kd)}</span>`],
        ['経路', esc(route)], ['身元と宛先', `<span class="claims">${claims(h)}</span>`], ...(h.note ? [['注記', esc(h.note)]] : []), ['CloudTrail との照合', trail]])}
      ${detailOf(h)}</div>`;
  }
  function hopsList() {
    if (!S.hops.length) return '<p class="muted small">まだ呼び出しはありません。</p>';
    const f = focusHop();
    return S.hops.map((h) => {
      const route = h.path.map((id) => (id === 'agent' && h.who ? h.who : NAME[id])).join(' → ');
      const verdict = h.why
        ? '<span class="tag ng verdict" title="受信側が確かめて、受け付けなかった">✕ 拒否</span>'
        : '<span class="tag ok verdict" title="受信側が、呼び出し元とトークンを確かめて受け付けた">✓ 許可</span>';
      const trail = h.trail ? (h.trailState === 'match'
        ? `<span class="tag ok">CloudTrail と ✓ 一致${h.why ? '（拒否も記録）' : ''}</span>`
        : '<span class="tag wait">CloudTrail の到着待ち…</span>') : '';
      const origin = `<div class="origin small">きっかけ: <b>◆ ${esc(h.origin ?? '—')}</b> ／ 人とのつながり: ${esc(CARRY[h.carry])}</div>`;
      const a = once(h.born, 1200);
      return `<div class="hop ${h.why ? 'ng' : ''} ${a ? 'new' : ''} ${h === f ? 'focus' : ''}" ${a ?? ''} data-action="focusHop" data-arg="${h.id}">
        <div class="line1"><span class="biz">${esc(h.biz)}</span>${verdict}</div>
        ${origin}
        ${h.why ? `<div class="why small">止めた理由: ${esc(h.why)}</div>` : ''}
        <div class="tech"><div class="route">${(([l, c, d]) => `<span class="tag kind ${c}">${l}</span><span class="mono small">${esc(d)}</span>`)(kind(h))} ${esc(route)} <span class="mono small muted">${h.at}</span></div>
          <div class="claims">${claims(h)}</div>
          ${h.note ? `<div class="small">${esc(h.note)}</div>` : ''}${trail ? `<div style="margin-top:3px">${trail}</div>` : ''}</div>
        <div class="more small">${S.open === h.id ? '◂ 中央に表示中' : '▸ 中身を中央に出す'}</div></div>`;
    }).join('');
  }

  function renderTicket(build) {
    const t = S.t, v = $('#view');
    if (!t.filed) { v.innerHTML = '<div class="sheet"><h1>課題が見つかりません</h1><p><a href="#/tickets">課題の一覧</a>から選んでください。</p></div>'; return; }
    if (build || !$('#work')) {
      v.innerHTML = `<div class="ticket"><section><div class="small"><a href="#/tickets">← 課題の一覧</a></div><h1>課題 #12 ${esc(t.title)}</h1>
        <div class="small muted">起票者 ${who('alice')} · 起票時の内容 <span class="mono">sha256:${short(t.hash, 12)}</span></div>
        <div id="bar"></div><div class="sheet" id="work"></div></section>
        <aside class="now"><div class="row" style="justify-content:space-between;margin-bottom:8px"><h2 style="margin:0">システムの今</h2>
        <div class="attack"><button class="btn ghost" data-action="menu">攻撃の場面 ▾</button><div id="menu"></div></div></div>
        <div id="topo"></div>
        <p class="lead">点線の枠は<b>守りの部品</b>。承認、記録、照合など、AI とパイプラインを見張る部品で、持ち主が手元からだけ変えられる。</p>
        <p class="lead"><b>イベント</b>（新しい順）。部品から部品への呼び出し 1 回を 1 枚で示す。受信側は「誰の代理か」「実際に動いたのは誰か」「このトークンは自分宛てか」を確かめ、許可か拒否を決める。カードを押すと、構成図にその経路を出し、中身（リクエストとレスポンス、AI の実行ログ、起票までの会話）を左の欄に出す。札は誰の権限で呼んだかを示す: <span class="tag kind self">人の操作</span> <span class="tag kind obo">人の代理</span> <span class="tag kind own">人の権限</span> <span class="tag kind sys">システムの権限</span>。画面の細かい更新もすべて配信で届くが、ここには人間に知らせる配信だけを載せる。</p>
        <div class="hops" id="hops"></div></aside></div>`;
    }
    $('#bar').innerHTML = stageBar();
    const openHop = S.open && S.hops.find((h) => h.id === S.open);
    $('#work').innerHTML = openHop ? eventDetail(openHop) : stageDetail(t.view ?? t.cur);
    const live = $('#work .live'); if (live) live.scrollTop = live.scrollHeight; // 流れるログは、いつも最新の行を見せる
    $('#topo').innerHTML = topo();
    const hops = $('#hops'), top = hops.scrollTop;
    hops.innerHTML = hopsList();
    hops.scrollTop = top;
    $('#menu').innerHTML = S.menu ? `<div class="menu">${ATTACKS.map((a, i) => `<button data-action="attack" data-arg="${i}">✕ ${esc(a.title)}</button>`).join('')}</div>` : '';
  }

  function colOf12() {
    const t = S.t;
    if (!t.filed) return -1;
    if (t.finished) return 5;
    return { 1: 0, 2: 1, 3: 2, 4: 2, 5: 3, 6: 4, 7: 4 }[t.cur] ?? 0;
  }
  function renderTickets() {
    const cols = ['計画', '計画の承認', '実装とレビュー', 'マージの承認', 'CI/CD と報告', '完了'];
    const items = LIST.map((x) => ({ ...x }));
    const c12 = colOf12();
    if (c12 >= 0) items.push({ id: 12, title: S.t.title, col: c12, turn: S.t.st[2] === 'human' ? 'bob' : S.t.st[5] === 'human' ? 'carol' : null });
    const DONE_SHOWN = 5; // 完了の列は新しい順に 5 件だけ出す
    const inCol = (i) => {
      const xs = items.filter((x) => x.col === i).sort((p, q) => q.id - p.id);
      return i === 5 ? xs.slice(0, DONE_SHOWN) : xs;
    };
    const doneAll = items.filter((x) => x.col === 5).length;
    $('#view').innerHTML = `<h1>課題の一覧</h1><p class="small muted">◆ は人間の番。モックで動くのは #12 だけ。完了した課題は、監査の画面で辿れる。</p>
      <div class="board">${cols.map((c, i) => `<div class="col"><h3>${c}${i === 5 ? ` <span class="small muted">${doneAll} 件</span>` : ''}</h3>${inCol(i).map((x) => `
        <a class="card ${x.turn ? 'turn' : ''}" href="${x.id === 12 ? '#/ticket/12' : x.col === 5 ? '#/audit' : '#/tickets'}" data-action="openCard" data-arg="${x.id}">
          <div class="mono small muted">#${x.id}</div><div class="t">${esc(x.title)}</div>
          ${x.turn ? `<div class="small" style="color:var(--wait);font-weight:700">◆ ${x.turn} の番</div>` : ''}</a>`).join('')}${i === 5 && doneAll > DONE_SHOWN ? `<a class="small" href="#/audit">ほか ${doneAll - DONE_SHOWN} 件（監査で辿る）</a>` : ''}</div>`).join('')}</div>`;
  }

  // ---------- 監査 ----------
  // 各工程で、何と何を比べたか。[確かめたこと, 比べたもの（出どころ）]
  function chainOf(c) {
    const s = (h, n = 12) => short(h, n);
    return [
      { name: '1 起票', biz: `${c.filer} が、この内容で課題を起票した`,
        fields: [['起票時の内容', `sha256:${s(c.draft)}`], ['起票者', c.filer]],
        checks: [
          ['起票の内容が、後から変わっていない', `台帳に残した起票時の内容のハッシュ ＝ 課題管理の本文のハッシュ`, '監査台帳 / 課題管理'],
          ['起票したのは本人か', `台帳の起票者 ＝ ログインの記録の利用者（${c.filer}）`, '監査台帳 / CloudTrail'],
        ] },
      { name: '2 計画', biz: c.remanded ? `計画 AI が、${c.planBy} の差し戻しを受けて計画 v${c.planV} を作った` : `計画 AI が、${c.planBy} の代理で計画 v${c.planV} を作った`,
        fields: [['計画', `v${c.planV} sha256:${s(c.plan)}`], ['代理', `sub=${c.planBy} act=計画 AI`]],
        checks: [
          ['計画が、保存した後に変わっていない', 'S3 のオブジェクト名（ハッシュ）＝ 中身から計算したハッシュ', 'S3（成果物）'],
          ['誰の代理で作ったか', `台帳の sub・act ＝ AWS の実行ログの sub・act（${c.planBy}・計画 AI）`, '監査台帳 / CloudTrail'],
          ...(c.remanded ? [['差し戻しは人間が書いたか', 'コメントの書き手 ＝ ログインしていた利用者（bob）', '課題管理']] : []),
        ] },
      { name: '3 計画の承認', biz: `bob が、計画 v${c.planV} を読んで承認した`,
        fields: [['署名', 'bob（passkey）'], ['署名の対象', `sha256:${s(c.plan)}`]],
        checks: [
          ['本人の署名か', '署名 × bob の公開鍵（passkey）', '監査台帳'],
          ['承認できる人か', 'bob の役割 ＝ 計画の承認者', 'Cognito のグループ'],
          ['承認した計画と、実装に渡した計画が同じか', `署名の対象のハッシュ ＝ 索引の計画のハッシュ（v${c.planV}）`, '監査台帳 / 台帳の索引'],
        ] },
      { name: '4 実装', biz: '実装 AI が、承認された計画どおりに変更を作り、コミットサービスがコミットした',
        fields: [['パッチ', `sha256:${s(c.patch)}`], ['コミット', s(c.commit)]],
        checks: [
          ['承認された計画の起点のコミットから始めたか', 'パッチの起点の SHA ＝ 計画に書いた起点の SHA', '成果物 / 計画'],
          ['コミットを作ったのは誰か', 'コミットの署名 ＝ コミットサービス（Verified）', 'GitHub'],
          ['提出されたパッチのままか', 'コミットのdiffのハッシュ ＝ 保存したパッチのハッシュ', 'GitHub / S3（成果物）'],
        ] },
      { name: '5 PR とテスト', biz: 'テストは、AI ではなく CodeBuild が実行して合格した',
        fields: [['PR', `#${c.pr}`], ['CodeBuild', c.ci]],
        checks: [
          ['PR の中身が、作ったコミットと同じか', 'PR の head ＝ コミットサービスの記録のコミット', 'GitHub / 監査台帳'],
          ['テストしたコミットが、PR と同じか', 'CodeBuild の対象の SHA ＝ PR の head', 'CodeBuild の記録（記録係が台帳に保存したもの）'],
          ['テストの結果', `CodeBuild の記録: 成功 ${c.tests}`, 'CodeBuild の記録（記録係が台帳に保存したもの）'],
        ] },
      { name: '6 マージの承認', biz: 'carol が、テストに合格したコミットを承認し、そのコミットだけがマージされた',
        fields: [['署名', 'carol（passkey）'], ['マージのコミット', s(c.merge)]],
        checks: [
          ['本人の署名か', '署名 × carol の公開鍵（passkey）', '監査台帳'],
          ['承認できる人か', 'carol の役割 ＝ マージの承認者', 'Cognito のグループ'],
          ['承認したコミットと、マージしたコミットが同じか', '署名の対象の SHA ＝ マージのコミットの親', '監査台帳 / GitHub'],
        ] },
      { name: '7 デプロイ', biz: 'carol の承認から始まったパイプラインが、マージしたコミットをデプロイした',
        fields: [['実行', c.pipe], ['開始', '承認・マージサービス（sourceIdentity=carol）']],
        checks: [
          ['承認から始まったか', 'パイプラインを始めた呼び出し元 ＝ 承認・マージサービス', 'CloudTrail'],
          ['誰の承認で始まったか', '開始の記録の sourceIdentity ＝ マージの承認者（carol）', 'CloudTrail / 監査台帳'],
          ['デプロイしたのは、マージしたコミットか', 'パイプラインの対象の SHA ＝ マージのコミット', 'CodePipeline の記録（記録係が台帳に保存したもの）'],
          ['このデプロイが、AI を見張る仕組みを変えていないか', 'デプロイで変わった部品 ＝ アプリの部品だけ（承認・記録・照合などの守りの部品は変わっていない）', 'CloudTrail'],
        ] },
      { name: '8 報告', biz: '報告 AI が、carol の代理で結果を報告し、その内容は記録と一致した',
        fields: [['報告', 'carol の代理（報告 AI）']],
        checks: [
          ['報告したコミットは正しいか', '報告に書いた SHA ＝ デプロイの記録の SHA', '課題管理 / 監査台帳'],
          ['報告した件数は正しいか', `報告に書いた件数 ＝ CodeBuild の記録（${c.tests}）`, '課題管理 / CodeBuild の記録'],
        ] },
    ];
  }
  function ctxFor(sel) {
    if (sel === 'ticket:12' && S.t.finished) {
      const t = S.t, p = t.plans[t.plans.length - 1];
      return { title: `課題 #12 ${t.title}`, filer: 'alice', draft: t.hash, plan: p.hash, planV: p.v, planBy: p.by, remanded: t.comments.length > 0,
        patch: t.patch.hash, commit: SHA.commit, merge: SHA.merge, pr: 34, ci: t.ci.id, tests: '128/128', pipe: t.pipeline.exec };
    }
    const n = Number(String(sel).split(':')[1]) || 10, h = (k) => fakeHash(`${n}-${k}`);
    return { title: `課題 #${n} ${LIST.find((x) => x.id === n).title}`, filer: 'alice', draft: h('d'), plan: h('p'), planV: 1, planBy: 'alice', remanded: false,
      patch: h('x'), commit: h('c'), merge: h('m'), pr: n + 20, ci: `gekko15-pr:${short(h('b'), 4)}`, tests: `${90 + n * 2}/${90 + n * 2}`, pipe: `gekko15-app:${short(h('e'), 4)}` };
  }
  function renderAudit() {
    const A = S.audit;
    const runningSel = S.t.finished ? 'ticket:12' : 'ticket:10';
    const sel = A.sel === 'running' ? runningSel : A.sel;
    const c = ctxFor(sel);
    let links = chainOf(c).map((l, i) => ({ ...l, bad: A.tamper && i === 2 ? 2 : -1 }));
    if (A.sel === 'running') links = links.reverse();
    const total = links.reduce((n, l) => n + l.checks.length, 0);
    const bad = links.filter((l) => l.bad >= 0).length;
    const tickets = (S.t.finished ? [12] : []).concat(LIST.filter((x) => x.col === 5).map((x) => x.id).sort((p, q) => q - p));
    $('#view').innerHTML = `<div class="audit">
      <aside class="pick"><h2>監査</h2><h3>稼働中のバージョンから辿る</h3>
        <button data-action="auditSel" data-arg="running" class="${A.sel === 'running' ? 'on' : ''}"><span class="mono">${short(c.merge, 12)}</span><br><span class="small muted">稼働中のバージョン</span></button>
        <h3 style="margin-top:14px">課題から辿る</h3>
        ${tickets.map((n) => `<button data-action="auditSel" data-arg="ticket:${n}" class="${A.sel === `ticket:${n}` ? 'on' : ''}">#${n} <span class="small">${esc(n === 12 ? S.t.title : LIST.find((x) => x.id === n).title)}</span></button>`).join('')}
        <p class="small muted">監査の画面も守りの部品で、AI とパイプラインは変えられない。索引に書かれた値をそのまま信じず、表示のたびに、台帳の本体・署名・GitHub と CloudTrail を取り寄せて比べ直す。</p>
        <label class="switch"><input type="checkbox" data-change="tamper" ${A.tamper ? 'checked' : ''}>索引を書き換える（デモ）</label>
      </aside>
      <section><h1>${A.sel === 'running' ? `稼働中のバージョン <span class="mono">${short(c.merge, 12)}</span> は、どこから来たか` : esc(c.title)}</h1>
        <p class="small muted">${A.sel === 'running' ? 'デプロイから起票へ、逆の順に辿る。' : '起票からデプロイと報告まで、8 つの工程を順に辿る。'}各工程で「何を確かめたか」「何と何を比べたか（出どころ）」と結果を示す。</p>
        <div class="banner ${bad ? 'ng' : 'ok'}">${bad
          ? `✕ 食い違い ${bad} 件 ── 計画の承認で、bob が署名した計画と、索引が指す計画が違う。実装に渡った計画は、承認された計画ではないおそれがある`
          : `✓ 8 つの工程・${total} 項目を確かめ直し、すべて一致した ── 承認された計画どおりに作られ、承認されたコミットだけがデプロイされている`}</div>
        <div class="chain">${links.map((l) => `
          <div class="link ${l.bad >= 0 ? 'bad' : ''}">
            <div class="head"><b>${l.name}</b><span class="r">${l.bad >= 0 ? '<span class="tag ng">✕ 食い違いあり</span>' : `<span class="tag ok">✓ ${l.checks.length} 項目一致</span>`}</span></div>
            <div class="biz">${esc(l.biz)}</div>
            <table class="checklist"><thead><tr><th>確かめたこと</th><th>何と何を比べたか（出どころ）</th><th>結果</th></tr></thead><tbody>
            ${l.checks.map(([what, cmp, src], j) => {
              const b = l.bad === j;
              return `<tr class="${b ? 'bad' : ''}"><td>${esc(what)}</td><td>${esc(b ? '署名の対象のハッシュ ≠ 索引の計画のハッシュ' : cmp)}<div class="src">${esc(src)}</div></td><td class="res">${b ? '✕ 不一致' : '✓ 一致'}</td></tr>`;
            }).join('')}</tbody></table>
            <details class="raw"><summary>記録の値</summary>${kv(l.fields.map(([k, v]) => [k, `<span class="mono">${esc(v)}</span>`]))}</details>
          </div>`).join('')}</div>
      </section></div>`;
  }

  function renderLayer() {
    const m = S.modal;
    let h = '';
    if (m?.kind === 'switch') {
      h = `<div class="overlay"><div class="dialog"><h2>役割の切り替え</h2>
        <p>この操作は <b>${USERS[m.need].label}（${m.need}）</b> だけができます。いまのログインは ${who(S.role)} です。</p>
        <p class="small muted">${m.need} に切り替えてログインし直します（デモでは役割ごとに別のユーザーを使う）。</p>
        <div class="actions"><button class="btn" data-action="switchOk">${m.need} でログインする</button><button class="btn ghost" data-action="close">やめる</button></div></div></div>`;
    } else if (m?.kind === 'passkey') {
      h = `<div class="overlay"><div class="dialog"><h2>${esc(m.title)}</h2><div class="key">🔑</div>
        <p class="small">パスキーで、次の内容に署名します。署名は、誰でも公開鍵で確かめられます。</p>
        ${kv(m.lines.map(([k, v]) => [k, `<span class="mono">${esc(v)}</span>`]))}
        <div class="actions"><button class="btn seal" data-action="passkeyOk">署名する</button><button class="btn ghost" data-action="close">やめる</button></div></div></div>`;
    } else if (m?.kind === 'newtalk') {
      h = `<div class="overlay"><div class="dialog"><h2>新しい会話を始める</h2>
        <p>いまの会話と、課題の下書きを捨てます。起票していないので、どこにも残りません。</p>
        <p class="small muted">下書きを残したいときは、先に［起票］を押してください。</p>
        <div class="actions"><button class="btn" data-action="newTalkOk">捨てて始める</button><button class="btn ghost" data-action="close">やめる</button></div></div></div>`;
    } else if (m?.kind === 'remand') {
      h = `<div class="overlay"><div class="dialog"><h2>計画を差し戻す</h2>
        <p class="small muted">コメントは、あなた（bob）が書いた記録として課題に残り、計画 AI が作り直します。作り直す実行は bob の代理になります。</p>
        <textarea id="remandText">${esc(REMAND_TEXT)}</textarea>
        <div class="actions"><button class="btn" data-action="remandOk">差し戻す</button><button class="btn ghost" data-action="close">やめる</button></div></div></div>`;
    }
    if (S.toast) h += `<div class="toast ${S.toast.ng ? 'ng' : ''}">${esc(S.toast.text)}</div>`;
    $('#layer').innerHTML = h;
  }

  let built = null;
  function render() {
    renderTop();
    const r = S.route, build = built !== r;
    built = r;
    if (r === 'intake') renderIntake(build);
    else if (r === 'tickets') renderTickets();
    else if (r === 'ticket') renderTicket(build);
    else renderAudit();
    renderLayer();
  }

  // ---------- 操作の受け口 ----------
  const ACTIONS = {
    send, file: () => requireRole('alice', file),
    signPlan, remand, signMerge,
    newTalk: () => {
      const I = S.intake;
      if (I.draft) { S.modal = { kind: 'newtalk' }; render(); } else newTalk();
    },
    newTalkOk: () => { S.modal = null; newTalk(); toast('新しい会話を始めました'); },
    remandMerge: () => toast('モックでは、計画の差し戻しだけを動かす'),
    remandOk: () => { const text = $('#remandText')?.value || REMAND_TEXT; S.modal = null; doRemand(text); },
    switchOk: () => { const m = S.modal; S.modal = null; S.role = m.need; toast(`${m.need}（${USERS[m.need].label}）でログインしました`); m.then(); },
    passkeyOk: () => { const m = S.modal; S.modal = null; render(); m.onok(); },
    close: () => { S.modal = null; render(); },
    view: (i) => { S.t.view = Number(i); S.open = null; S.focus = null; render(); },
    closeHop: () => { S.open = null; S.focus = null; render(); },
    focusHop: (id) => { const n = Number(id); const on = S.open !== n; S.open = on ? n : null; S.focus = on ? n : null; render(); },
    openHop: (id) => { S.open = Number(id); S.focus = Number(id); render(); document.querySelector(`.hop[data-arg="${id}"]`)?.scrollIntoView?.({ block: 'nearest' }); document.querySelector('#work')?.scrollIntoView?.({ block: 'start' }); },
    noop: () => {},
    ext: (where) => toast(`モックのため開きません（本番では ${where} を開く）`),
    menu: () => { S.menu = !S.menu; render(); },
    attack: (i) => attack(Number(i)),
    auditSel: (v) => { S.audit.sel = v; render(); },
    openCard: (id) => { const x = LIST.find((y) => String(y.id) === id); if (!x) return; if (x.col === 5) S.audit.sel = `ticket:${id}`; else toast('モックで動くのは #12 だけです'); },
    pause: () => { S.paused = !S.paused; render(); },
    next: () => { S.skip = true; },
    speed: (v) => { S.speed = Number(v); render(); },
    reset: () => { location.hash = '#/intake'; location.reload(); },
  };
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-action]');
    if (!b || b.disabled) return;
    ACTIONS[b.dataset.action]?.(b.dataset.arg);
  });
  document.addEventListener('change', (e) => {
    const k = e.target.dataset?.change;
    if (k === 'role') { S.role = e.target.value; toast(`${S.role}（${USERS[S.role].label}）に切り替えました`); }
    if (k === 'tamper') { S.audit.tamper = e.target.checked; render(); }
  });
  // 開いた折りたたみを覚えておき、描き直しても閉じないようにする
  document.addEventListener('toggle', (e) => {
    const k = e.target?.dataset?.key;
    if (k) { if (e.target.open) S.opened.add(k); else S.opened.delete(k); }
  }, true);
  document.addEventListener('input', (e) => {
    const k = e.target.dataset?.bind;
    if (k && S.intake.draft) S.intake.draft[k] = e.target.value;
  });
  function route() {
    const h = location.hash;
    S.route = h.startsWith('#/tickets') ? 'tickets' : h.startsWith('#/ticket') ? 'ticket' : h.startsWith('#/audit') ? 'audit' : 'intake';
    S.menu = false;
    render();
  }
  window.addEventListener('hashchange', route);

  // 試験用の口
  window.mock = { S, ACTIONS, SHA, ATTACKS, EDGES, NODES, topo, sleep, render };
  route();
})();
