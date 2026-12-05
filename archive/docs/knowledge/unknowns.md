# 未確認の事項

**この文書の読み手:** このリポジトリで文書やコードを直す AI エージェントと開発者。設計の前提のうち、まだ実機で確かめていない事項と、外れたときの影響を並べる。確かめる順番と合格の基準は [計画](../../work/plan.md)、判断は [索引](README.md#判断の索引)。

## 要旨
- 15 件ある。番号（U1 など）は、確かめた後も変えない。
- 設計を覆しうるのは U4（裏で動く AI の OBO）と U7（ruleset とマージ）である。U4 は外れた（[事実 1-1](findings/1-1.md)）。U2 は当たった（[事実 2-1](findings/2-1.md)）。
- 確かめたら、事実を 1 件足し、ここの行に事実の番号を書く。行は消さない。

## 一覧
| ID | 確かめること | 外れたときの影響 | 関わる判断 |
|---|---|---|---|
| U1 | GitHub が運営する MCP サーバーが、GitHub App のインストールのトークンを受け付けるか | 公開されている GitHub MCP サーバーを、自前の MCP サーバーとして Runtime で動かす | [11](decisions/11.md)、[30](decisions/30.md) |
| U2 | Runtime のセッションストレージ（プレビュー）が、課題 1 件の作業の間ファイルを保つか。アイドルのタイムアウトとセッションの上限の時間 | 作業の途中で複製を作り直す。実装 AI のパッチを、こまめに成果物として置く | [4](decisions/4.md)、[30](decisions/30.md)。当たった（[事実 2-1](findings/2-1.md)）。版を更新すると空になる（[事実 2-2](findings/2-2.md)） |
| U3 | Step Functions から Runtime を直接呼べるか | 間に Lambda を挟む | [19](decisions/19.md)。[判断 28](decisions/28.md) で、Runtime は承認・マージサービスが JWT で呼ぶことになり、確かめなくてよくなった |
| U4 | 裏で動く AI が、人間のトークンの期限の後も OBO を続けられるか（AgentCore Identity の、ユーザーに結びついたワークロードのトークンで足りるか） | 承認のときに、期限の長い委任のトークンを発行する仕組みが要る。委任の期限の設計が変わる | [10](decisions/10.md)、[20](decisions/20.md)。外れた（[事実 1-1](findings/1-1.md)。代わりの材料は [事実 1-3](findings/1-3.md)） |
| U5 | GitHub App が API で作ったコミットに、GitHub が Verified の署名を付けるか。課題のブランチを束ねて API で作ったマージのコミットにも付くか | コミットを作ったのがコミットサービスであることを、外から示す別の手段が要る | [6](decisions/6.md)、[25](decisions/25.md) |
| U6 | 無料の組織で、監査ログをどこまで見られるか（API で取れるのは Enterprise だけの見込み） | 事後の検証で、GitHub の監査ログを画面に出せない。PR とマージの記録（REST API）で代える | [13](decisions/13.md) |
| U7 | main の ruleset（承認 1 件の必須、bypass は人間だけ）の下で、マージサービスが人間の 3LO のトークンで、承認と、`sha` を指定したマージを行えるか。マージのコミットを含むリリースの PR でも行えるか | ruleset の条件か、マージの手順を変える | [9](decisions/9.md)、[13](decisions/13.md)、[25](decisions/25.md) |
| U8 | GitHub App のユーザーのトークンを、AgentCore Identity の 3LO で扱えるか（gekko_14 は GitHub の 3LO を Identity で確かめたが、App の種類は確かめ直す） | マージサービスが、自分でトークンを取って保管する | [9](decisions/9.md)、[11](decisions/11.md) |
| U9 | CloudTrail の記録が届くまでの遅れ | 画面の事後の検証の区画で、照合が終わるまでの見せ方を変える | [12](decisions/12.md) |
| U10 | 承認・マージサービスが、マージの承認者を `SourceIdentity` に持つロールセッションでパイプラインを始めたとき、その身元が、開始の記録と、パイプラインの中の処理（CodeBuild、CloudFormation）の記録のどこまで残るか。推定では、開始の記録にだけ残る | マージの承認者と中の処理は、パイプラインの実行の ID で台帳から結びつける。画面と監査では、身元が残る範囲を開始の記録だけと示す | [10](decisions/10.md)、[21](decisions/21.md) |
| U11 | パイプラインのログを画面に流すときの遅れ（CloudWatch Logs の Live Tail か、記録係が受けて配信する形か）、Live Tail の料金と 1 回の接続の上限の時間、機微な値を伏せる仕組み | 実行中のステージのログを、数秒ごとの取り出しで代える。伏せられないときは、ログを流さずステージの状態だけを示す | [16](decisions/16.md) |
| U12 | IAM の Agent and workload identity（プレビュー）を Runtime に付けたとき、Node のエージェントとその子プロセスが身元つきの資格情報を使えるか。同じ Runtime で AgentCore Identity の OBO が通るか。CloudTrail の `onBehalfOf` に、エージェントとセッションの身元が残るか | AI の身元を、実行ロールの区別だけで示す（今の設計のまま）。採るかを決める材料がなくなるだけで、設計は覆らない | [4](decisions/4.md)、[10](decisions/10.md)、[12](decisions/12.md) |
| U13 | ソースの取得の Lambda で、レイヤーに入れた git が動き、上限の時間と一時領域の中で、このリポジトリの bundle と、前の SHA からの差分の bundle を作れるか | git をコンテナイメージで入れる（ECR の保存料が続くので、持ち主に確かめる）。bundle を作れないときは、tarball を渡す | [30](decisions/30.md) |
| U14 | マージ用の GitHub App のユーザーのトークンで、本人のこのリポジトリへの権限（書き込みの可否）と、noreply のメールアドレスに使う ID とログイン名を取れるか | 権限は、書き込み用の App のインストールのトークンで、協力者の一覧から引く。`Co-authored-by` は、ログイン名から組み立てる | [10](decisions/10.md)、[29](decisions/29.md) |
| U15 | AgentCore Runtime の上の Agent SDK で、`settingSources: []` のとき、作業コピーの CLAUDE.md（ルート、サブディレクトリ、途中で書き換えたもの）、`.claude/skills`、`.claude/settings.json` が読まれず、イメージの管理の設定、管理の CLAUDE.md、管理のスキルが効くか。`allowManagedPermissionRulesOnly` で、スキルによる権限の追加が無視されるか | 取り込んだ CLAUDE.md を `systemPrompt` の `append` で渡し、スキルを Agent SDK の `plugins` でイメージの中の道から渡す。それでも作業コピーの指示が読まれるなら、作業コピーを作業ディレクトリの外に置き、ツールで読ませる | [31](decisions/31.md)、[33](decisions/33.md) |
