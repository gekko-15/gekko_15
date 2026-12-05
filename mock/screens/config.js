// 画面: 構成。つないだリポジトリ、AI が読むもの（エージェント、対象のリポジトリの CLAUDE.md）、パイプラインが読むもの（gekko.yml、gekko 側の設定）、人と権限を並べて見せる。
// 承認者が署名する「エージェントのバージョン」の中身を、ここで読める。チケットや監査のエージェントのバージョンは、ここへのリンクになる
(function (G) {
  const { esc } = G; const S = G.state; const P = G.p;
  // エスケープ済みの文の中の「worker 1.4.0」などを、構成のタブへのリンクにする
  P.agentify = (html) => html.replace(/\b(talk|worker|reporter) (\d+\.\d+\.\d+)\b/g, (m) => P.agentLink(m));
  // 記録にあるバージョンが今と違っても、構成のタブの今のエージェントへ飛ぶ（構成のタブは今の構成だけを出す）
  P.agentLink = (label) => (G.agent(label) ? `<a href="#/config/${esc(G.agent(label).k)}">${esc(label)}</a>` : esc(label));

  const item = (arg, label, sub, on) => `<a class="cfgitem ${on ? 'on' : ''}" href="#/config/${esc(arg)}"><div>${label}</div>${sub ? `<div class="small muted">${sub}</div>` : ''}</a>`;
  const list = (cur) => `<div class="cfglist">
    <h3>リポジトリ</h3>
    ${item('repo', `<span class="mono">${esc(G.APP.repo)}</span>`, 'つないだリポジトリと、つなぐときの確認', cur === 'repo')}
    <h3>AI が読むもの</h3>
    ${G.AGENTS.map((a) => item(a.k, `${esc(a.name)} <span class="mono small">${esc(a.k)} ${esc(a.ver)}</span>`, '', cur === a.k)).join('')}
    <div class="small"><b>対象のリポジトリの指示</b></div>
    ${item('claude-md', '<span class="mono">CLAUDE.md</span>', '対象のリポジトリの AI 向けの指示（main の先頭）', cur === 'claude-md')}
    <h3>パイプラインが読むもの</h3>
    ${item('gekko-yml', '<span class="mono">gekko.yml</span>', '対象のリポジトリの直下（main の先頭）', cur === 'gekko-yml')}
    ${item('gekko', 'gekko 側の設定', 'デプロイ先、権限、突き合わせ、打ち切りの上限', cur === 'gekko')}
    <h3>人と権限</h3>
    ${item('users', 'ユーザーと役', '', cur === 'users')}
  </div>`;

  // 左に一覧、右に文書の領域（チケットの画面と同じ部品）。プロンプトとスキルは長くなるので、ファイルのまま右のタブで読む
  const agentInfo = (a) => `<div class="docinfo"><h2>${esc(a.name)} <span class="mono">${esc(a.k)} ${esc(a.ver)}</span></h2>
    <p class="small">${esc(a.role)}</p>
    ${P.kv([['デプロイ', `持ち主 <span class="small muted">${esc(a.at)}</span>`], ['ロール（IdP に登録）', `<span class="mono">${esc(a.scope)}</span>`], ['モデル', esc(a.model)]])}
    <h4>スキル</h4><table class="t">${a.skills.map((k) => `<tr><td class="mono small">${esc(k.k)}</td><td class="small">${esc(k.use)}</td></tr>`).join('')}</table>
    <h4>使える MCP のツール</h4><div>${a.tools.map((t) => `<span class="mono small chip">${esc(t)}</span>`).join('')}</div>
    <p class="small muted">このタブは今の構成だけを出し、ここからは変えない。中身は、持ち主がデプロイしたイメージにあり、AI は変えられない。変えるときは、持ち主が新しいバージョンをデプロイする。作業の承認は、そのときのバージョンに署名し、作業チケットに記録する。CLAUDE.md とスキルは、ほかのタブで読める（例の値）。</p></div>`;
  const agentTabs = (a) => [{ k: 'info', title: '概要', html: agentInfo(a) }, { k: 'claude', title: 'CLAUDE.md', md: a.prompt, by: `${a.k} ${a.ver}` }, ...a.skills.map((k) => ({ k: k.k, title: `${k.k}/SKILL.md`, md: k.md, by: `${a.k} ${a.ver}` }))];

  const repoInfo = (what) => { const c = S.repoConfig; return `<div class="docinfo"><h2><span class="mono">${what === 'claude-md' ? 'CLAUDE.md' : 'gekko.yml'}</span>（対象のリポジトリ）</h2>
    ${P.kv([['読むもの', what === 'claude-md' ? 'AI（どのエージェントも）' : 'パイプライン（AI は読まない）'], ['main に入ったコミット', `<span class="mono">${G.short(c.commit)}</span> <span class="small muted">${esc(c.merge)} のマージの承認を経た</span>`], ['変えるとき', '<span class="small">ほかのコードと同じく、作業チケットで変え、マージとリリースの承認を通す</span>']])}
    <p class="small muted">${what === 'claude-md' ? '作業のエージェントは、署名した出発のコミットにある CLAUDE.md を読む。ここには main の先頭のものを出す。' : 'パイプラインが起動するのはこのコマンドだけで、中身はリポジトリの IaC とスクリプトにある。AI が読む指示（CLAUDE.md、エージェントのスキル）とは分けてある。リリースは、リリースするコミットの gekko.yml で動く。戻すときは、戻す先のスナップショットの gekko.yml でデプロイし直す。作業中のテストは、署名した出発のコミットの gekko.yml で走らせる。'}</p></div>`; };

  // 持ち主が決めるもの（リポジトリの接続、gekko 側の設定、ユーザー）。AI もリポジトリも触れない
  const OTHER = {
    repo: () => `<div class="docinfo"><h2>つないだリポジトリ</h2>${P.kv([['リポジトリ', `<span class="mono">${esc(G.APP.repo)}</span>`], ['サンプルアプリ', `${esc(G.APP.name)} <span class="small muted">段階 2.5 で決める</span>`], ['ブランチ保護', 'main と gekko が使うブランチは、外から書けない'], ['変えるとき', '<span class="small">つなぐリポジトリは gekko 側の設定で、持ち主がデプロイして変える</span>']])}
      <h4>つなぐときのシステムの確認</h4>${P.sys([['main に gekko.yml がある', true], ['テストのコマンドが 1 回通った', true], [`動いているバージョンを返せた（${G.short(S.running.commit)}）`, true]])}<div class="sys">${P.tag('試していない', 'wait')} <span class="small muted">デプロイは、最初のリリースまで試せない</span></div></div>`,
    gekko: () => `<div class="docinfo"><h2>gekko 側の設定</h2><p class="small">gekko 自身の IaC にあり、変えるときは持ち主がデプロイする。AI もリポジトリも触れない。</p>
      ${P.kv(S.repoConfig.gekkoSide.map(([k, v]) => [esc(k), esc(v)]))}
      <h4>突き合わせ</h4><label class="row small"><input type="checkbox" checked disabled> 定期の実行（1 時間ごと、例の値）</label>
      <h4>システム全体の打ち切りの上限（計画はこれを超えられない）</h4>${P.kv([['費用の見積もり', `$${G.LIMIT.cost}（例の値）`], ['経過', `${G.LIMIT.time} 分`], ['ターン', `${G.LIMIT.rounds} 回`]])}</div>`,
    users: () => `<div class="docinfo"><h2>ユーザーと役</h2><p class="small">役ごとに、できる署名が決まる。署名は本人の passkey でしか作れない。ユーザーと役は IdP で管理する。</p><table class="t">${Object.values(G.USERS).map((u) => `<tr><td>${P.who(u.name)}</td><td>${esc(u.label)}</td><td class="small muted">passkey で署名</td></tr>`).join('')}</table></div>`,
  };

  G.views.config = (arg) => {
    const cur = arg || 'worker';
    const av = G.AGENTS.find((a) => a.k === cur); const c = S.repoConfig;
    // 左は一覧だけ。右の一番左のタブは概要（メタ情報）で、その右にファイルを並べる
    const left = list(cur) + (av || cur === 'claude-md' || cur === 'gekko-yml' || OTHER[cur] ? '' : '<p class="muted">見つからない</p>');
    const tabs = av ? agentTabs(av) : cur === 'claude-md' ? [{ k: 'info', title: '概要', html: repoInfo(cur) }, { k: 'claude', title: 'CLAUDE.md', md: c.claudeMd.join('\n'), by: `main ${G.short(c.commit)}` }] : cur === 'gekko-yml' ? [{ k: 'info', title: '概要', html: repoInfo(cur) }, { k: 'yml', title: 'gekko.yml', html: `<pre class="diff">${esc(c.yml)}</pre>` }] : OTHER[cur] ? [{ k: 'info', title: '概要', html: OTHER[cur]() }] : [];
    return `<div class="head"><h1>構成</h1><span class="small muted">gekko がこのリポジトリをどう動かすか（今の構成）</span></div>
      ${P.split(left, { id: `cfg:${cur}` }, tabs, tabs[0]?.k)}`;
  };
})(window.G);
