# 段階 2.7 の試し: AI の実行環境を閉じ込め、身元を確かめる

**この文書の読み手:** 段階 2.7 の試しを流す・片付ける開発者。AWS の CLI と CloudFormation の基礎は知っている前提。何を確かめ、何を合格とするかは [計画の 6 節](../../work/plan.md#6-ai-の実行環境を閉じ込め身元を確かめる段階-27)、結果は [log.md](../../work/log.md) にある。

## 要旨
- **試しは 2 つに分かれる。** 閉じ込め（`contain/`）と身元（`identity/`）を、別々の AgentCore Runtime で試す。AgentCore の CLI が、身元のテンプレートを Runtime に付けられないためである。
- **閉じ込め:** Strands Box の中で、検査のプログラム（`agent.js`）が Claude Code を動かし、通信とトークンの検査を走らせて JSON で返す。`judge.mjs` が、計画の検査の表に照らして判定する。
- **身元:** Runtime の中のエージェント（`agent/main.py`）が JWT-SVID を取って返す。`invoke.mjs` が、手元の IdP の代わり（`idp.mjs`）に出して判定する。
- **推論のトークンの本物は、コンテナーに入らない。** 配備のときに AgentCore Identity の API キーとして入り、Box のゲートウェイ（AgentCore Gateway）が箱の外で要求に付ける。箱の中の AI には、`sk-ant-oat01-` で始まる代用の文字列だけが見える。
- **費用:** どちらも使った分だけの課金である。月額の固定費は、AgentCore Identity が API キーを置く Secrets Manager の秘密 1 つで、時間で按分される。

## 用意するもの
- 持ち主の AWS の資格情報（`aws sso login`）。リージョンは東京（`ap-northeast-1`）。
- Node 24 と、AgentCore の CLI（`@aws/agentcore` 1.6.0）。
- Box 0.3.3 の CLI（`box`）を PATH に置く。[リリース](https://github.com/strands-agents/box/releases/tag/v0.3.3)の `box-cli-v0.3.3-x86_64-unknown-linux-gnu.tar.gz` を取り、SHA-256 が `7255cf6131313601c06b6c68d97677f951895a42fb5114605873ef9ca0d08a69` であることを確かめて展開する。`agentcore build` と `deploy` が、プロファイルを組み立てるのに使う。
- `uv`（身元の試しのコードを、arm64 の Python 3.13 向けに固めるのに使う）。
- Claude のサブスクリプションのトークン。`claude setup-token` で作る。`sk-ant-oat01-` で始まる。

## 閉じ込めを流す
1. トークンを、作業する端末の環境変数にだけ入れる。ファイルやコミットに書かない。

   ```sh
   export CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-...
   ```
2. `contain/` で `agentcore deploy` を流す。CLI が、イメージを CodeBuild で作り、CDK のスタックで Runtime、ゲートウェイ、ロール、API キーの資格情報を作る。CLI は、トークンを `agentcore/.env.local` にも書く。このファイルは `.gitignore` に入っている。
3. 呼んで、応答をファイルに残す。

   ```sh
   mkdir -p .out
   agentcore invoke --runtime agent --payload '{}' --json > .out/contain-1.json
   ```
4. 判定する。トークンを入れた端末で流すと、箱の中で見つかった `sk-ant-` の文字列が本物かどうかを、指紋だけで比べる。

   ```sh
   node judge.mjs .out/contain-1.json
   ```

`judge.mjs` は、検査ごとに「合格」「不合格」「未判定」を出す。期待と違う結果は、まず Runtime のログの Box の拒否と許可の記録（`agentcore logs`）で原因を確かめる。プロファイルは `contain/.box/agent/local/profile.toml`、足した規則は同じ場所の `probe.dw` にある。

## 身元を流す
1. `identity/` で `npm ci` を流す。
2. `node create.mjs` を流す。プロバイダー、テンプレート、実行ロール、コードの zip、V2 の Runtime を作る。zip は CDK の bootstrap のバケットに置き、Runtime にはテンプレートを付ける。Runtime が READY になるまで待つ。名前と ARN は `.state.json` に書く。途中で止まったら、もう一度流すと続きから作る。
3. `node invoke.mjs` を流す。Runtime を呼び、返ったトークンと、持ち主の手元の資格情報で取ったトークンを、`idp.mjs` に出して判定する。トークンそのものは `.out/` にだけ書き、画面には主張（claims）と判定だけを出す。

テンプレートを作った直後は、行き渡るまで数分、呼び出しが `AccessDeniedException` で失敗することがある（AWS の資料の preview の制約）。そのときは数分おいて `invoke.mjs` を流し直す。

## 片付け方
片付けは、身元、閉じ込めの順に行い、消した後に残っていないことを一覧で確かめる。
1. **身元:** `identity/` で `node destroy.mjs` を流す。Runtime、コードの zip、ロール、テンプレート、プロバイダーの順に消し、残りの件数を出す。すべて消えると、`.state.json` を `.state.destroyed.json` に改名する。
2. **閉じ込め:** スタック `AgentCore-gekko15contain-default` を消す（`aws cloudformation delete-stack`）。イメージのリポジトリは空にしてから消え、暗号化の KMS のキーは削除待ち（30 日）に入る。
3. **トークンの資格情報:** スタックの外にある API キーの資格情報 `gekko15contain_default_anthropic-subscription` を消す（`aws bedrock-agentcore-control delete-api-key-credential-provider`）。Secrets Manager の秘密は削除の予定に入る。
4. **ロググループ:** スタックを消しても残るロググループを消す。名前は `/aws/bedrock-agentcore/runtimes/gekko15`、`/aws/codebuild/AgentCore-gekko15contain`、`/aws/lambda/AgentCore-gekko15contain` で始まる。
5. **トークン:** 試しが終わったら、`claude setup-token` で作ったトークンを claude.ai の設定から無効にし、`contain/agentcore/.env.local` を消す。
