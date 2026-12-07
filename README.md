# gekko_15

GitHub のリポジトリの変更、コミット、マージ、リリースを、AI のエージェントと数人の人間で管理するアプリのデモ。AI が誰の代理か、どの承認に基づいて、どこから、何をしたかを、AI の言い分に頼らず、実行時と事後の両方で確かめられることを見せる。

**読み手:** このデモに後から加わる開発者、数か月後の持ち主、新しい会話の AI エージェント。AWS と OAuth の基礎は知っている前提。読むと、何を作るか、今どの段階か、次に何をするかが分かる。

## 答え
- **何を作るか:** 開発者が AI との会話で変更と作業の計画を作り、承認された作業を AI が人手なしで仕上げ、署名つきの承認でマージとリリースをするアプリ（[PRFAQ](docs/prfaq.md)）。
- **どう進めるか:** 範囲で切らず、全体を粗いバージョンから細かいバージョンへ書き進める。PRFAQ、モック、要件と設計、薄い実装、厚い実装の順（[計画](work/plan.md)）。
- **現在地:** 段階 4（全体を薄く通す実装）の途中である。中核の部品、エージェント、最小の画面を AWS に置き、確かめを通した（4b まで）。次は、変更チケットからリリースまでを画面から 1 回通す（4c）。通す流れと合格の基準は [計画の 7 節](work/plan.md#7-全体を薄く通す段階-4)、実装とデプロイの手順は [app/README.md](app/README.md) にある。

## 読む順番
| 知りたいこと | 読む文書 |
|---|---|
| 何を作り、誰がどう使うか | [docs/prfaq.md](docs/prfaq.md) |
| チケット、署名、外の変更の規則 | [docs/rules.md](docs/rules.md) |
| 画面と操作の流れ | [mock/README.md](mock/README.md) |
| 何を満たせば完成か | [docs/requirements.md](docs/requirements.md) |
| 用語の意味 | [docs/glossary.md](docs/glossary.md) |
| AI の身元と権限の確かめ方、作業とパイプラインの進みの見せ方 | [docs/design.md](docs/design.md) |
| gekko の実装、デプロイ、確かめ、片付け | [app/README.md](app/README.md) |
| 確かめた事実、設計の判断、未確認の事項 | [docs/knowledge/README.md](docs/knowledge/README.md) |
| 次に何をし、何を合格とするか | [work/plan.md](work/plan.md) |
| いつ、何を決めたか | [work/log.md](work/log.md) |

## 最短の使い方
[mock/index.html](mock/index.html) をブラウザーで開く。右の台本の欄が次の操作を示す。モックはバックエンドを持たない。AWS に置いた実物の画面の使い方は [app/README.md](app/README.md#画面を使う) にある。

## 持ち主と、更新のきっかけ
- **持ち主:** GitHub の組織 gekko-15 の持ち主。
- **更新のきっかけ:** 段階を進めたら、答えの現在地と、読む順番を直す。
