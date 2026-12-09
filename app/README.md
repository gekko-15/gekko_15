# gekko 自身の実装

**この文書の読み手:** gekko を作る・試す開発者と、デプロイする持ち主。Node.js と AWS の基礎は知っている前提。何を作るかは [設計書](../docs/design.md)、今どこまで作ったかと合格の基準は [計画の 7 節](../work/plan.md#7-全体を薄く通す段階-4) にある。

## 要旨
- **今あるもの:** 中核のスタック（`Gekko15Core`）と、エージェントのスタック（`Gekko15Agents`）。どちらも CDK で、持ち主がデプロイする。画面は中核のスタックが置く。監査の辿りは手元のスクリプトで流す。
- **試験:** `npm test` で回す。AWS も GitHub も呼ばない。passkey と JWT-SVID は、試験の中で作った鍵で模す。
- **確かめ:** デプロイの後に `scripts/check-*.mjs` を流す。どれも、合格と不合格を 1 行ずつ出す。
- **動く環境:** Node 24。TypeScript は、ビルドせず、Node が型を外して直に走らせる。エージェントのランチャーだけは Python である。

## 試験を回す
```sh
cd app
npm ci
npm test          # 単体の試験
npm run typecheck # 型の検査
```

## 部品
| 置き場所 | 中身 |
|---|---|
| `lib/` | 署名、IdP、MCP サーバーの判定、`sk-ant-` の拒否、記録、監査の辿りの部品。単体の試験は `test/` |
| `functions/` | Lambda の入口（アプリの API、チャット、AI の仕事、署名を確かめるサービス、passkey でのログインのトリガー、IdP、MCP サーバー、流れ、コミットとマージ）と、カスタムリソース（IdP の鍵、エージェントのイメージ、Runtime）。チャットは関数 URL で返事を流す |
| `infra/` | CDK のスタック 2 つ。`bin/gekko.ts` が組み立てる |
| `agent/` | エージェントのイメージ。箱の外のランチャー（`launcher.py`）、箱の中のエージェント（`agent.js`）、Box のプロファイルと規則（`box/`）、エージェントのバージョンの指示（`instructions/`） |
| `web/` | 画面。ビルドせず、ブラウザーがそのまま読む。設定（API とチャットの URL、クライアント ID、ログインのドメイン）は、デプロイのときに `config.json` として置く |
| `runner/` | CodeBuild で走る手順（bundle、テスト、採用の中身、マージのテスト、デプロイ）。対象のリポジトリのものは使わない |
| `scripts/` | デプロイ、利用者の作成、推論のトークンの登録、確かめ、監査のスクリプト |

## デプロイする
持ち主が、AWS の資格情報（`aws sso login`）を用意して、`app/` で次の順に流す。各スクリプトは、作るものと前提を先頭のコメントに書いている。

1. `bash scripts/deploy-core.sh`: 中核のスタックと画面。GitHub App の鍵は、先に [probes/merge-app の手順](../probes/merge-app/README.md) で SSM に置いておく。
2. `node scripts/users.mjs`: デモの利用者 alice と bob を作る。仮のパスワードを、画面に出さずに入力する。
3. `node scripts/put-inference-token.mjs`: 推論のトークンを AgentCore Identity に置く。トークンは環境変数から読む。
4. `bash scripts/deploy-agents.sh`: エージェントのスタック。イメージを CodeBuild で作るので、初回は 15 分ほどかかる。

エージェントのスタックは、ゲートウェイの資源のポリシーを、Runtime の名前の接頭辞（`gekko15_`）で絞る。Runtime の名前を変えるときは、ポリシーと実行ロールの信頼の条件も合わせて変える。

## デプロイの後に確かめる
| スクリプト | 確かめること |
|---|---|
| `scripts/check-core.mjs` | IdP の JWKS、MCP サーバーの拒否、鍵を読めるロール、bundle とテストのビルド |
| `scripts/check-human.mjs` | 人間のトークンで MCP サーバーを呼べず、JWT-SVID の代わりにも使えない。画面の alice のトークンを貼る |
| `scripts/check-web.mjs` | 画面と `config.json`、アプリの API とチャットのトークンなしの拒否と CORS、ログインの入口、トークンの端点がコードの交換を許すこと、passkey でのログインのトリガー |
| `scripts/check-agents.mjs` | Runtime 3 つ（作業、会話、報告）と身元のテンプレート、実行ロールの拒否、箱の閉じ込め、会話の AI のトークンの交換と返事の SSE。画面の alice のトークンを貼る |
| `scripts/audit.ts` | 動いているバージョンから、リリース、マージ、作業、変更チケットの起票まで辿り、署名とハッシュを確かめ直す。`--tamper-index` は、メモリーの中だけで索引を 1 つ書き換え、食い違いを見つけることを見せる |

手元の AWS CLI（2.38）は、Runtime の身元のテンプレートの項目を応答から落とす。Runtime の状態は SDK で読む（[事実 7-3](../docs/knowledge/findings/7-3.md)）。

## 画面を使う
画面の URL は、中核のスタックの出力 `AppOrigin` にある。利用者 alice と bob（`scripts/users.mjs` で作った）でログインする。

1. 初めは、管理者から受け取った仮のパスワードで「パスワードでログイン」から入る。画面は passkey の登録だけを出すので、すぐに passkey を登録する。登録するとログアウトする。登録すると、パスワードは誰も知らない値に変わり、仮のパスワードではログインできなくなる。
2. 次から、ログインの画面で利用者名を入れ、「passkey でログイン」を押す。passkey を登録した人は、パスワードではログインできない（[設計書 3 節](../docs/design.md#3-構成は署名流れaiパイプラインを分ける)）。提出、承認、採用の署名にも、同じ passkey を使う。passkey は 1 人 1 つで、足せない。
3. 開発者は「会話」で課題を話す。AI が変更チケットの下書きを作り、開発者は下書きのチャットで詰めて、passkey で起票する。
4. 「チケット」で、起票した変更チケットを作業チケットに束ね、計画を詰めて提出する。承認者が承認すると、作業が始まる。署名は、チェックリストのすべてに「はい」を付けてから passkey で行う。

画面は、段階 4c-1d でチャットに作り直すまで、前の形（会話の送信と「最新にする」）のままで、今の API とは合わない。

画面は、自分から取りに行くまで新しい状態を出さない。操作の後と「最新にする」で取り直す（設計書 2 節）。

確かめのスクリプト（`check-human.mjs`、`check-agents.mjs`）が人間のトークンを求めたら、alice で画面に passkey でログインする。ブラウザーの開発者ツールのコンソールで `JSON.parse(sessionStorage.getItem('gekko.session')).access` を実行し、出た文字列を貼る。トークンは 1 時間で切れる。

## passkey の登録をリセットする
端末をなくしたときや、端末の passkey を消したときは、その人はログインも署名もできない。ほかに passkey を登録していなければ、持ち主が `node scripts/reset-passkeys.mjs <利用者>` を流す。

1. スクリプトが、その人の passkey を一覧で出す。確かめて `yes` を入れると、有効な passkey をすべて失効させる。記録は消さないので、監査は過去の署名を確かめ直せる。
2. 仮のパスワードを入力する。その人に伝える。
3. その人は「画面を使う」の 1 から、passkey を登録し直す。

## 片付ける
この手順は、まだ流していない。消す前に、対象を一覧で確かめる。

1. `npx cdk destroy Gekko15Agents`: Runtime、身元のテンプレートとプロバイダー、ゲートウェイ、イメージを消す。
2. `node scripts/put-inference-token.mjs --delete`: 推論のトークンの資格情報と、その秘密を消す。claude.ai でトークンも無効にする。
3. `npx cdk destroy Gekko15Core`: 中核のスタックを消す。記録のバケットは Object Lock のため残る。保持（1 日）が過ぎてから、ガバナンスを外す権限で中身とバケットを消す。
4. スタックの外にあるものを消す: GitHub App の鍵の SSM のパラメーター（`/gekko15/github/`）と、Runtime が作ったロググループ（`/aws/bedrock-agentcore/runtimes/gekko15_`）。

## 試験の文字列の約束
推論のトークンの形の試験の文字列は、コードに完全な形で書かず、`test/helpers.ts` の `fakeInferenceToken()` で実行時に組み立てる。アカウント ID の形の数字も書かない。
