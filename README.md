# gekko_15

このリポジトリ自身の課題を、役割別の AI エージェントと人間が、起票から CI/CD と報告まで回すデモ。AI が誰の代理で、どこから、何をしたかを、AI の言い分に頼らず、実行時と事後の両方で確かめられることを見せる。gekko_08〜14 の検証で得た知見をまとめたものである。

**読み手:** このデモに後から加わる開発者、数か月後の持ち主、新しい会話の AI エージェント。AWS と OAuth の基礎は知っている前提。読むと、何を作るか、なぜその形か、次に何をするかが分かる。

## 答え
- **何を作るか:** 4 つの AI（計画、実装、レビュー、報告）と承認する人間が、課題をレビューまで回し、束ねて 1 回でリリースする（[要件定義](docs/requirements.md)）。
- **どう守るか:** AI には推論のトークンしか持たせず、人間の承認は passkey で対象のハッシュに署名させ、AI の通らないサービスがマージする（[設計書](docs/design.md)）。
- **現在地:** 設計の段階で、動くものはまだない。設計が頼る 12 件の前提を、実機で確かめている（[計画](work/plan.md)）。U4 は外れ、裏で動く AI の起こし方を変えた（[判断 28](docs/knowledge/decisions/28.md)）。

## 読む順番
| 知りたいこと | 読む文書 |
|---|---|
| 何を作り、何を満たせば完成か | [docs/requirements.md](docs/requirements.md) |
| 構成と処理の流れ | [docs/design.md](docs/design.md) |
| 判断の理由と退けた案 | [docs/knowledge/README.md](docs/knowledge/README.md) |
| 確かめていない前提 | [docs/knowledge/unknowns.md](docs/knowledge/unknowns.md) |
| 次に何を確かめるか | [work/plan.md](work/plan.md) |
| いつ、何を決めたか | [work/log.md](work/log.md) |
| 用語の意味 | [docs/glossary.md](docs/glossary.md) |
| 画面の流れを触って確かめる | [mock/index.html](mock/index.html)（裏側を持たない試作。ブラウザで開く） |

## 最短の使い方
まだ動かせるものはない。

## 持ち主と、更新のきっかけ
- **持ち主:** GitHub の組織 gekko-15 の持ち主。
- **更新のきっかけ:** 判断を足すか変えたら、設計書と、判断の索引を直す。前提を確かめたら、事実を足し、未確認の事項の行に事実の番号を書く。
