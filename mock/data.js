// 定義と初期の状態。署名、チェックリスト、理由などの表は、docs/rules.md の E と F と一致させる（正本は rules.md）。
window.G = window.G || {};
(function (G) {
  G.USERS = {
    alice: { name: 'alice', roles: ['dev'], label: '開発者' },
    bob: { name: 'bob', roles: ['dev', 'appr'], label: '開発者・承認者' },
    carol: { name: 'carol', roles: ['appr'], label: '承認者' },
    dave: { name: 'dave', roles: ['audit'], label: '監査' },
    erin: { name: 'erin', roles: ['dev'], label: '開発者' },
  };
  G.can = (u, role) => G.USERS[u].roles.includes(role);

  // サンプルアプリ（仮）。段階 2.5 で決める
  G.APP = { name: '備品の貸し出し（仮）', repo: 'sample-lending-app（仮）' };
  // システム全体の打ち切りの上限（例の値）
  G.LIMIT = { cost: 20, time: 240, rounds: 12 };

  // チェックリスト。1 つの場面で 3〜5 個まで。rec は AI の推奨の答え、why はその根拠
  G.CHECKLISTS = {
    workSubmit: {
      label: '作業の提出',
      items: [
        { q: '達成の基準は、結果を見て満たしたかを確かめられる書き方か', rec: 'はい', why: '基準は、どれも E2E テストか画面の確認で判定できる' },
        { q: '対象の変更チケットを、目的がすべて覆っているか', rec: 'はい', why: '目的の文が、対象の変更チケットの「何を変えたいか」をそれぞれ言い換えている' },
        { q: '触る範囲（機能、ファイル）は、目的に見合うか', rec: 'はい', why: '手順が触るのは、対象の変更チケットに関わる画面と処理だけ' },
      ],
    },
    workApprove: {
      label: '作業の承認',
      items: [
        { q: '目的は、対象の変更チケットに合うか', rec: 'はい', why: '変更チケットの「何を変えたいか」を目的が言い換えている' },
        { q: '達成の基準を満たせば、目的を果たせるか', rec: 'はい', why: '基準に、利用者から見える振る舞いのテストが入っている' },
        { q: '打ち切りの基準は、作業の大きさに見合うか', rec: 'はい', why: '似た大きさの W-0 は、ターン 3 回、費用の見積もり $4.1 で済んだ。計画の値はその倍までに収まる' },
        { q: '手順に、目的の外の作業がないか', rec: 'はい', why: '手順は、どれも目的のどれかの文に対応する' },
      ],
    },
    cont: {
      label: '範囲内の続きの作業',
      items: [
        { q: '足した手順は、目的の範囲内か', rec: 'はい', why: 'AI の判定: 範囲内。足した手順は、目的の「利用者が自分で返却の期限を延ばせる」の条件の直しにとどまる' },
        { q: '元の作業の結果の差分を見たか', rec: 'はい', why: '差分は 3 ファイル、42 行' },
      ],
    },
    adopt: {
      label: '採用',
      items: [
        { q: '差分を読んだ', rec: 'はい', why: '' },
        { q: 'テストの結果を見た', rec: 'はい', why: 'AI の外のビルド環境で、全 48 件が通った' },
        { q: 'AI の達成の判定を、証拠を見て確かめた', rec: 'はい', why: '基準ごとに、テストの名前と結果を添えている' },
        { q: '目的の外の変更が混ざっていない', rec: 'はい', why: '差分のファイルは、すべて手順で挙げた範囲にある' },
      ],
    },
    mergeSubmit: {
      label: 'マージの提出',
      items: [
        { q: 'マージに入れる結果と、自動で入る前の結果を確かめた', rec: 'はい', why: '前の結果が 1 件、自動で入る' },
        { q: 'ぶつかりうる組み合わせを、AI に確かめた', rec: 'はい', why: 'AI の判定: 同じファイルを触る組み合わせはない' },
      ],
    },
    mergeApprove: {
      label: 'マージの承認',
      items: [
        { q: 'マージに入れたコミットの差分を読んだ', rec: 'はい', why: '' },
        { q: '外から取り込んだものがあれば、出どころを確かめた', rec: 'はい', why: '外から取り込んだものは、このマージにはない' },
      ],
    },
    relSubmit: {
      label: 'リリースの提出',
      items: [
        { q: '前のリリースからの変更の要約を読んだ', rec: 'はい', why: '' },
        { q: '戻せない変更の根拠のファイルを確かめた', rec: 'はい', why: '' },
      ],
    },
    relApprove: {
      label: 'リリースの承認',
      items: [
        { q: '前のリリースからの変更の要約を読んだ', rec: 'はい', why: '' },
        { q: '「失敗時に戻せる」の答えを、根拠のファイルと照らして確かめた', rec: 'はい', why: '' },
      ],
    },
    rollback: {
      label: '戻すリリース',
      items: [
        { q: '戻す先のスナップショットと、そこで動いていた期間を確かめた', rec: 'はい', why: '' },
        { q: '戻した後に要る作業（直す作業チケットなど）を決めた', rec: 'はい', why: 'AI が、直す作業チケットの下書きを用意している' },
      ],
    },
    extImport: {
      label: '外の変更の取り込み',
      items: [
        { q: '差分を読んだ（秘密の情報を含まないかを含む）', rec: 'はい', why: '' },
        { q: '出どころ（作者、PR、入った経路）を確かめた', rec: 'はい', why: '外の記録は参考で、承認のチェーンには数えない' },
        { q: 'テストの結果を見た', rec: 'はい', why: 'AI の外のビルド環境で、取り込む差分のテストが通った' },
      ],
    },
    deployImport: {
      label: '外でデプロイされたバージョンの取り込み',
      items: [
        { q: '動いているバージョンのコミットと、main との差を確かめた', rec: 'はい', why: '' },
        { q: 'デプロイした人と理由を確かめた', rec: 'はい', why: '' },
      ],
    },
  };

  // 「はい／いいえ」で明記する事項。答えで、後のシステムの動きが変わるものに限る
  G.YESNO = [
    { scene: 'リリースの提出', item: '失敗時に戻せる', effect: '戻す先から今までがすべて「はい」のときだけ、開発者 1 人の署名で戻せる', adopted: true },
    { scene: '作業の提出', item: '戻せない変更（データの移行など）を含みうる', effect: '置かない。後の動きを変えない。リリースの「失敗時に戻せる」で扱う', adopted: false },
    { scene: '外の変更の取り込み', item: '秘密の情報を含まない', effect: 'チェックリストに含める。後の動きを変えない。差分を読む確認に含まれる', adopted: false },
    { scene: '採用', item: '達成の基準を満たした', effect: '置かない。採用そのものが、満たしたという判断である', adopted: false },
  ];

  // 理由の選択肢（決まり F-4）
  G.REASONS = {
    withdraw: { label: '取り下げ', opts: ['やらない', '別の変更チケットに吸収', '重複していた', 'その他'] },
    interrupt: { label: '中断', opts: ['方針が違うと分かった', '費用か時間が見合わない', '急ぎの別の作業を先にする', 'その他'] },
    discard: { label: '捨てる', opts: ['目的を満たしていない', '方針が違う', 'やり直したほうが早い', 'その他'] },
    skip: { label: '見送り', opts: ['要らない', 'gekko の中で作り直す', '作者に直してもらう', 'その他'] },
    abandon: { label: '系列の放棄', opts: ['もう使わない', '方針を変えた', '別の系列で続ける', 'その他'] },
  };

  // 署名の一覧（決まり E に書き戻す）
  G.SIGNS = [
    { k: 'workSubmit', name: '作業の提出', who: '開発者', target: '計画、出発のコミット、エージェントのバージョン、チェックリストの答え（続きの作業では、元のワーキングコピーの差分のハッシュ）', alone: '承認が要る' },
    { k: 'workApprove', name: '作業の承認', who: '提出した人以外の承認者', target: '提出の署名と、承認したときのチケット、チェックリストの答え', alone: '—' },
    { k: 'cont', name: '範囲内の続きの作業', who: '開発者', target: '元の承認への参照、足した手順、元の作業の差分のハッシュ、チェックリストの答え', alone: '1 人（例外 1）' },
    { k: 'interrupt', name: '中断', who: '作業を承認した承認者か、提出した開発者', target: '作業チケット、理由', alone: '1 人' },
    { k: 'adopt', name: '採用', who: '開発者', target: '差分のハッシュ（衝突を直す作業では、解いた部分）、チェックリストの答え', alone: '1 人（マージで別の目が入る）' },
    { k: 'mergeSubmit', name: 'マージの提出', who: '開発者', target: 'マージに入れるコミットの ID の並び（取り込む、打ち消す対象を含む）、チェックリストの答え', alone: '承認が要る' },
    { k: 'mergeApprove', name: 'マージの承認', who: '提出した人以外の承認者', target: '提出の署名と、承認したときのチケット、チェックリストの答え', alone: '—' },
    { k: 'relSubmit', name: 'リリースの提出', who: '開発者', target: 'main のコミット、「失敗時に戻せる」、チェックリストの答え', alone: '承認が要る' },
    { k: 'relApprove', name: 'リリースの承認', who: '提出した人以外の承認者', target: '提出の署名と、承認したときのチケット、チェックリストの答え', alone: '—' },
    { k: 'rollback', name: '戻すリリース', who: '開発者', target: '戻す先のリリース、チェックリストの答え', alone: '1 人（例外 2。途中がすべて「はい」のとき）' },
    { k: 'extImport', name: '外の変更の取り込み', who: '開発者', target: '差分のハッシュ、チェックリストの答え', alone: '1 人（採用と同じ。マージで別の目が入る）' },
    { k: 'deployImport', name: '外でデプロイされたバージョンの取り込み', who: '開発者が提出し、別の承認者が承認', target: '動いているバージョンのコミット、チェックリストの答え', alone: '承認が要る' },
  ];
  G.NOSIGN = '取り下げ、捨てる、見送り、系列の放棄は、署名を求めず、誰が、いつ、どの理由でしたかを記録する。どれもコードをチェーンに入れない向きの操作で、後から同じ流れでやり直せるため。';

  // システムが判定し、人には尋ねないもの（決まり F-2）
  G.SYSCHECKS = [
    ['作業の提出', '打ち切りの基準が、システム全体の上限の内か / 出発のコミットが、系列の最後の採用と同じか'],
    ['作業の承認', '承認する人が、提出した人と違うか / 出発のコミットが、まだ系列の最後の採用か / 中身が提出のときと同じか'],
    ['範囲内の続きの作業', '目的、目標、達成の基準が、元の承認とハッシュで同じか / 打ち切りの基準の残りに収まるか'],
    ['採用', '差分に gekko.yml の変更があれば目立たせる'],
    ['マージの提出、承認', 'gekko.yml の変更を含めば目立たせる / マージに入れるコミットに、すべて採用か取り込みの署名があるか / 突き合わせで、main に直接入った知らない変更がないか / 承認する人が提出した人と違うか'],
    ['リリースの提出、承認', 'スナップショットが main にあるか / 突き合わせの結果 / AI の案と答えが食い違わないか（食い違えば目立たせる）'],
    ['戻すリリース', '戻す先が gekko のリリースしたスナップショットか / 戻す先から今までが、すべて「失敗時に戻せる: はい」か'],
    ['リポジトリの接続', 'main に gekko.yml があるか / テストのコマンドが 1 回通ったか / 動いているバージョンを返せたか（デプロイは、最初のリリースまで試していないと示す）'],
  ];

  // 小さなユーティリティ
  G.esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  G.sha = (s, n = 7) => { let h = 0x811c9dc5; for (const c of String(s)) { h ^= c.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; } let x = h.toString(16).padStart(8, '0'); while (x.length < n) { h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0; x += h.toString(16).padStart(8, '0'); } return x.slice(0, n); };

  // 初期の状態。物語の前に、bob の作業 W-0 が採用済みで、R-1 が動いている
  G.seed = function () {
    const sha = G.sha;
    const C = (id, msg, from, parents) => ({ id: sha(id), label: id, msg, from, parents: parents ?? [], lost: false });
    const commits = {};
    const add = (c) => { commits[c.id] = c; return c.id; };
    const m0 = add(C('m0', '最初のリリース', { kind: 'merge', id: 'M-0' }));
    const m1 = add(C('m1', '貸し出しの一覧を足す', { kind: 'merge', id: 'M-00' }, [m0]));
    const b0 = add(C('b0', '貸し出しの記録を画面で絞り込めるようにする', { kind: 'adopt', id: 'W-0' }, [m1]));
    const L = [];
    const sig = (kind, by, at, target, extra = {}) => { const s = { id: 'sig-' + (L.length + 1), kind, by, at, target, hash: sha(kind + by + target, 16), answers: extra.answers ?? null, prev: extra.prev ?? null, reason: extra.reason ?? null }; L.push(s); return s.id; };
    const yes = (k) => G.CHECKLISTS[k].items.map((i) => [i.q, 'はい']);
    const s1 = sig('relSubmit', 'alice', '前の週', 'R-1', { answers: [['失敗時に戻せる', 'はい'], ...yes('relSubmit')] });
    const s2 = sig('relApprove', 'carol', '前の週', 'R-1', { prev: s1, answers: yes('relApprove') });
    const w0s = sig('workSubmit', 'bob', '昨日', 'W-0', { answers: yes('workSubmit') });
    const w0a = sig('workApprove', 'carol', '昨日', 'W-0', { prev: w0s, answers: yes('workApprove') });
    const w0d = sig('adopt', 'bob', '昨日', 'W-0', { answers: yes('adopt') });
    return {
      role: 'alice', route: 'home', arg: '', tab: 'all', clock: 600, // 10:00 からの分
      flags: {},
      conv: {
        alice: [{ me: false, text: 'こんにちは。サンプルアプリ「' + G.APP.name + '」について、何でも話してください。変更のきっかけになりそうな話題が出たら、チケットにするかを尋ねます。' }],
        bob: [{ me: false, text: 'こんにちは。変えたいことがあれば「チケットにして」と頼んでください。' }],
        carol: [{ me: false, text: '承認を待つチケットについて、危ないところや、ほかの作業とぶつかる点を尋ねられます。' }],
        dave: [{ me: false, text: '監査の画面で、動いているバージョンから逆にたどれます。' }],
        erin: [{ me: false, text: 'マージとリリースの区切り方や、外の変更の扱いについて尋ねられます。' }],
      },
      changes: [
        { id: 'C-0', title: '返却の期限を変えられるようにする', why: '期限の延長を電話で受けている', by: 'alice', at: '先週', conv: null, withdrawn: null },
        { id: 'C-9', title: '貸し出しの記録を画面で絞り込めるようにする', why: '記録が増えて探しにくい', by: 'bob', at: '先週', conv: null, withdrawn: null },
      ],
      works: [
        { id: 'W-0', title: '貸し出しの記録の絞り込み', changes: ['C-9'], basis: null, by: 'bob', series: 'S-0', state: 'adopted', from: null,
          qa: [{ k: 'risk', q: 'この計画の危ないところは？', by: 'carol', n: 0, a: { rec: '承認してよい', why: '手順は画面と API だけで、データの移行を含まない（3 手順を読んだ）' } }],
          plan: { purpose: '貸し出しの記録を、人と期間で絞り込めるようにする', goal: '一覧の上に絞り込みの欄を置く', done: ['人と期間で絞り込む E2E テストが通る'], cutoff: { cost: 6, time: 90, rounds: 6 }, steps: ['絞り込みの欄を足す', 'API に条件を足す', 'E2E テストを足す'], start: { commit: m1, agent: 'worker 1.4.0' } },
          sigs: { submit: w0s, approve: w0a, adopt: w0d }, log: [], meter: { cost: 4.1, time: 52, rounds: 3 }, stop: { kind: 'done', text: '達成の基準をすべて満たした' },
          result: { commit: b0, files: ['web/records/Filter.tsx', 'api/records.ts', 'e2e/records.spec.ts'], lines: 88, tests: '46 件すべて通過' } },
      ],
      series: [{ id: 'S-0', by: 'bob', name: '記録の画面', adopted: [b0], abandoned: null }],
      merges: [],
      releases: [
        { id: 'R-1', commit: m1, reversible: 'yes', state: 'done', by: 'alice', sigs: { submit: s1, approve: s2 }, qa: [{ k: 'risk', q: 'このリリースの危ないところは？', by: 'carol', n: 0, a: { rec: 'このまま承認してよい', why: '変更は画面と API だけで、データの移行を含まない。失敗しても、パイプラインが前のバージョンに戻す' } }], summary: ['貸し出しの一覧を足す'], pipe: [], report: '前の週にリリースした。', kind: 'normal' },
      ],
      main: [m0, m1],
      // 対象のリポジトリの直下の gekko.yml。パイプラインが起動するコマンドだけを書き、中身はリポジトリの IaC とスクリプトにある。普通のコードと同じく、作業、採用、マージ、リリースの承認を通る
      repoConfig: { commit: m0, merge: 'M-0', yml: [
        '# パイプラインが起動するコマンド。AI 向けの指示は CLAUDE.md とエージェントのスキルにある。ビルドの環境、依存サービス、監視期間などは infra/ と scripts/ にある',
        'test: npm test                      # 依存サービスは docker-compose.test.yml',
        'deploy: scripts/deploy.sh $COMMIT   # infra/stack.ts を CDK で適用する',
        'verify: scripts/verify.sh           # GET /healthz と e2e/smoke.spec.ts。監視期間と閾値は infra/alarms.ts',
        'version: curl -s $APP_URL/version   # 動いているコミットの ID を返す（api/version.ts）',
      ].join('\n'),
        gekkoSide: [['デプロイ先の環境', 'サンプルアプリの検証環境（例）'], ['デプロイに使う権限', 'gekko のパイプラインのロール（例: gekko-deploy）']] },
      running: { release: 'R-1', commit: m1, external: null },
      commits,
      externals: [],
      ledger: L,
      events: [],
      timers: [],
      modal: null, toast: null,
      guide: { scene: 'dev', step: 0, open: false },
      notes: [], seen: {},
      audit: null,
      seq: { C: 0, W: 0, M: 0, R: 1, S: 0, E: 0 },
    };
  };
})(window.G);
