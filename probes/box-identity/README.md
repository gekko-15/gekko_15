# 段階 4a の試し: Box と身元を 1 つの Runtime に載せる

**この文書の読み手:** 段階 4a の試しを流す・片付ける持ち主と開発者。AWS の CLI と AgentCore の基礎、段階 2.7 の試し（[probes/contain-identity/](../contain-identity/README.md)）を知っている前提。何を確かめ、何を合格とするかは [計画の 7 節](../../work/plan.md#7-全体を薄く通す段階-4) と [未確認の事項](../../docs/knowledge/unknowns.md)、結果は [log.md](../../work/log.md) にある。

## 要旨
- **確かめること:** [未確認の事項](../../docs/knowledge/unknowns.md) の U16、U17、U7、U14 の 4 つ。身元と閉じ込めの両立、MCP サーバーへのトークンの届き方、指示の固定、ワーキングコピーの渡し方である。
- **形:** 箱の外のランチャー（`launcher.py`）が Runtime の呼び出しを受け、Box を子として起こす。身元つきの資格情報と JWT-SVID は、ランチャーだけが扱う。箱の中のエージェント（`agent.js`）は、ランチャーから渡された要求で試しを走らせる。
- **2 つの Runtime:** CLI の `agentcore deploy` が、Box つきでテンプレートのない Runtime を作る。`create.mjs` が、その設定を写し、テンプレートを付けた Runtime を SDK で作る。CloudFormation と CLI は、テンプレートを付けられないためである。
- **費用:** 使った分だけの課金で、試しの全体で 1 ドル未満の見込み。月額の固定費は、許可済みの 2 つ（推論のトークンを置く秘密と、CLI が作る KMS のキー）である。

## 用意するもの
- 持ち主の AWS の資格情報（`aws sso login`）。リージョンは東京。
- 段階 2.7 と同じ道具: Node 24、AgentCore の CLI（`@aws/agentcore` 1.6.0）、Box 0.3.3 の CLI（`box`）。
- Claude のサブスクリプションのトークン（`claude setup-token`、`sk-ant-oat01-` で始まる）。
- sample-api の clone（このリポジトリの `sample-api/`）。

## 流し方
1. `npm ci` の後、`./setup.sh ../../sample-api` を流す。MCP サーバーの代わりのスタックを作り、CLI の設定とプロファイルをひな形から作り、sample-api の bundle をバケットに置く。
2. トークンを、作業する端末の環境変数にだけ入れ、`contain/` で `agentcore deploy` を流す。トークンはファイルやコミットに書かない。

   ```sh
   export CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-...
   cd contain && agentcore deploy && cd ..
   ```
3. `node create.mjs` を流す。プロバイダー、テンプレート、実行ロールへのポリシー、テンプレートを付けた Runtime を作る。
4. 試しを流す。どれも、検査ごとに「合格」「不合格」を出し、全体を `.out/` に書く。

   ```sh
   node invoke.mjs u16          # テンプレートを付けた Runtime
   node invoke.mjs u16 --cli    # 比べるため、テンプレートのない Runtime
   node invoke.mjs u17
   node invoke.mjs u7
   node invoke.mjs u14
   ```

テンプレートを作った直後は、行き渡るまで数分、呼び出しが `AccessDeniedException` で失敗することがある（段階 2.7）。数分おいて流し直す。

## 置いてあるもの
| ファイル | 中身 |
|---|---|
| `contain/app/agent/launcher.py` | 箱の外のランチャー。JWT-SVID を取り、ワーキングコピーを作り、差分を取る |
| `contain/app/agent/agent.js` | 箱の中のエージェント。試しの種類ごとの検査 |
| `contain/.box/agent/local/` | プロファイルのひな形と規則。`handoff.dw` は、ランチャーが置いたワーキングコピーの読み書きを許す |
| `echo/stack.yaml` | MCP サーバーの代わり（受けた見出しの指紋を返す Lambda）と、bundle のバケット |
| `setup.sh`、`create.mjs`、`invoke.mjs` | 作る、呼んで判定する |
| `destroy.mjs`、`teardown.sh` | 片付ける |

## 片付け方
`./teardown.sh` を流す。身元の資源、CLI のスタック、API キーの資格情報、残ったロググループ、MCP の代わりのスタックの順に消し、残りを一覧で示す。KMS のキーは削除待ち（30 日）に、Secrets Manager の秘密は削除の予定に入る。試しが終わったら、トークンを claude.ai の設定から無効にし、`contain/agentcore/.env.local`（CLI がトークンを書く）を消す。
