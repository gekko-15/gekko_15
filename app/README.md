# gekko 自身の実装

**この文書の読み手:** gekko を作る・試す開発者と、デプロイする持ち主。Node.js と AWS の基礎は知っている前提。何を作るかは [設計書](../docs/design.md)、今どこまで作ったかと合格の基準は [計画の 7 節](../work/plan.md#7-全体を薄く通す段階-4) にある。

## 要旨
- **今あるもの:** 中核のスタック（`Gekko15Core`）と、エージェントのスタック（`Gekko15Agents`）。どちらも CDK で、持ち主がデプロイする。画面は中核のスタックが置く。監査の辿りは手元のスクリプトで流す。
- **試験:** `npm test` で回す。AWS も GitHub も呼ばない。passkey と JWT-SVID は、試験の中で作った鍵で模す。画面と本線は、デプロイの前に `local/` で手元で通す。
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
| `local/` | 手元の通し。本物の Lambda の入口を 1 つの手元のサーバーで動かし、画面を headless Chromium で操作する（次の節） |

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
| `scripts/check-chat.mjs` | チャットの返事が、箱の中から関数 URL の受け手まで断片を溜めずに届くか。途中で接続を切っても、返事が記録に置かれるか（U19）。画面の alice のトークンを貼る |
| `scripts/audit.ts` | 動いているバージョンから、リリース、マージ、作業、変更チケットの起票まで辿り、署名とハッシュを確かめ直す。`--tamper-index` は、メモリーの中だけで索引を 1 つ書き換え、食い違いを見つけることを見せる |

手元の AWS CLI（2.38）は、Runtime の身元のテンプレートの項目を応答から落とす。Runtime の状態は SDK で読む（[事実 7-3](../docs/knowledge/findings/7-3.md)）。

## 画面を使う
画面の URL は、中核のスタックの出力 `AppOrigin` にある。利用者 alice と bob（`scripts/users.mjs` で作った）でログインする。

1. 初めは、管理者から受け取った仮のパスワードで「パスワードでログイン」から入る。画面は passkey の登録だけを出すので、すぐに passkey を登録する。登録するとログアウトする。登録すると、パスワードは誰も知らない値に変わり、仮のパスワードではログインできなくなる。
2. 次から、ログインの画面で利用者名を入れ、「passkey でログイン」を押す。passkey を登録した人は、パスワードではログインできない（[設計書 3 節](../docs/design.md#3-構成は署名流れaiパイプラインを分ける)）。提出、承認、採用の署名にも、同じ passkey を使う。passkey は 1 人 1 つで、足せない。
3. 開発者は「会話」で、変えたいことを話す。AI が変更チケットの下書きを作る。開発者は、下書きのチャットで詰めて、passkey で起票する。右の欄に会話のまとめが出る。違う行は「違う」で外す。
4. 「束ねる」で、起票した変更チケットを作業チケットにする。道は 3 つある。AI の案を採用する、一覧で選ぶ、会話で AI が出すカードで選ぶ。作業チケットができると、AI の仕事が計画を下書きする。
5. 作業チケットの画面で、計画の確かめに答え、計画のチャットで詰めて提出する。承認者は、チャットで尋ね、エージェントの指示と出発のコミットの CLAUDE.md を開いてから承認する。署名は、チェックリストのすべてに「はい」を付けてから passkey で行う。

チケットの画面は、左に操作（あなたの番、署名、チャット）、右に文書のタブを置く。AI の返事は流れて出る。本文が来ない間は「考えています… N 秒」を出す。

画面は、見えている間 10 秒ごとに自分で取り直す。ボタンを押す必要はない。タブを隠している間と、15 分操作がない間は止まり、表示か操作で再開する（判断 29）。

確かめのスクリプト（`check-human.mjs`、`check-agents.mjs`）が人間のトークンを求めたら、alice で画面に passkey でログインする。ブラウザーの開発者ツールのコンソールで `JSON.parse(sessionStorage.getItem('gekko.session')).access` を実行し、出た文字列を貼る。トークンは 1 時間で切れる。

## 手元で通す
デプロイの前に、画面と本線を手元で通す。AWS にも推論にも何も送らない。`local/server.ts` は、アプリの API、署名を確かめるサービス、チャット、AI の仕事、MCP サーバーの本物の入口を、1 つの手元のサーバーで動かす。差し替えるのは次のものだけである。

- AWS の SDK の呼び出し（DynamoDB と S3 はメモリーに置く）
- Cognito（passkey のカスタムの認証と、管理されたログイン）と STS
- Runtime の AI（台本で答える）
- 流れ（作業、採用、マージ、リリースの結果を記録に書く）
- GitHub の公開の API

```sh
cd app
CHROME=<chrome-headless-shell のパス> bash local/run-e2e.sh   # 手元のサーバーを起こし、画面の操作を流して止める
node local/server.ts                                          # 手で触るとき。http://localhost:8787/ を開く。パスワードは local-only
```

`local/e2e.mjs` は、利用者ごとに CDP の仮想の認証器を付けたブラウザーで、passkey の登録、4 つの場面のチャット、束ねる 3 つの道、8 つの署名、監査を通す。項目ごとに合否を出す。

AI の振る舞いは、`LOCAL_AI=claude node local/server.ts` で起こしたサーバーに、`node local/try-ai.mjs` で確かめる。手元の Claude Code が、本物の指示と手元の MCP サーバーで、会話、下書き、計画の下書きの仕事、承認者の質問に 1 回ずつ答える。推論は、手元の claude.ai のサブスクリプションで 4 回使う。手元の機械を守るため、組み込みのツールは渡さない。このサーバーには、署名を通さずにトークンを出す口と、起票した扱いにする口（`/local/`）がある。手元の試しだけで使う。

手元の通しは、Box の閉じ込め、IdP と MCP サーバーの HTTP の経路、関数 URL から画面までの流れを確かめない。これらは、デプロイの後の確かめのスクリプトで測る。

## passkey の登録をリセットする
端末をなくしたときや、端末の passkey を消したときは、その人はログインも署名もできない。ほかに passkey を登録していなければ、持ち主が `node scripts/reset-passkeys.mjs <利用者>` を流す。

1. スクリプトが、その人の passkey を一覧で出す。確かめて `yes` を入れると、有効な passkey をすべて失効させる。記録は消さないので、監査は過去の署名を確かめ直せる。
2. 仮のパスワードを入力する。その人に伝える。
3. その人は「画面を使う」の 1 から、passkey を登録し直す。

## 片付ける
消す前に、対象を一覧で確かめる。各段の後に、消えたことを確かめてから次へ進む。

1. `npx cdk destroy Gekko15Agents`: Runtime、身元のテンプレートとプロバイダー、ゲートウェイ、イメージを消す。
2. `node scripts/put-inference-token.mjs --delete`: 推論のトークンの資格情報と、その秘密を消す。claude.ai でトークンも無効にする。
3. `npx cdk destroy Gekko15Core`: 中核のスタックを消す。記録のバケットは Object Lock のため残る。
4. 見本のアプリのスタックを消す: `sample-api`、`sample-api-artifacts`（先にバケットを空にする）、`gekko15-sample-api-test` の順。
5. スタックの外にあるものを消す: GitHub App の鍵の SSM のパラメーター（`/gekko15/github/`）と、名前に gekko か sample を含むロググループ。Runtime が作ったもの（`/aws/bedrock-agentcore/runtimes/gekko15_`）のほか、スタックを消した後に残るものがある。
6. 記録のバケットを、保持（1 日）が過ぎてから消す。急ぐときは、ガバナンスを外す権限で中身を消す。記録は戻せない。

## 試験の文字列の約束
推論のトークンの形の試験の文字列は、コードに完全な形で書かず、`test/helpers.ts` の `fakeInferenceToken()` で実行時に組み立てる。アカウント ID の形の数字も書かない。
