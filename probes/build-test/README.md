# 段階 2.5 の試し: AI の外でテストを走らせる

**この文書の読み手:** 段階 2.5 の試しを流す・片付ける開発者。AWS の CLI と CloudFormation の基礎は知っている前提。何を確かめ、何を合格とするかは [計画の 5 節](../../work/plan.md#5-サンプルアプリのテストをai-の外で回す段階-25)、結果は [log.md](../../work/log.md) にある。

## 要旨
- **作るもの:** 2 つのスタックを作る。1 つは sample-api のテスト用のテーブルで、もう 1 つはビルド環境（S3 のバケット、CodeBuild のプロジェクト、IAM のロール、ログ）である。どちらも使った分だけの課金で、月額の固定費はない。
- **流れ:** MCP サーバーの `run_tests` が、ワーキングコピーと出発のコミットの差分をパッチにして S3 に置く。CodeBuild が、出発のコミットを clone し、そのコミットの `gekko.yml` の test を読み、パッチを当てて走らせる。
- **測る値:** ツールの時間、ビルドの時間、段階ごとの秒数を、手元の `results.jsonl` に 1 行ずつ足す。

## 流し方
1. `aws sso login` で、持ち主の資格情報を有効にする。
2. `npm ci` の後、`./setup.sh <sample-api を clone した場所>` を流す。手元に `.probe.json`（資源の名前だけ）ができる。
3. Claude Code に、`claude mcp add gekko-build-test -- node <このディレクトリ>/server.mjs` で MCP サーバーを登録する。
4. Claude Code から `run_tests` を呼ぶ。

## 片付け方
`./teardown.sh` を流す。バケットを空にし、ビルド環境、テスト用のテーブルの順にスタックを消し、残っていないことを一覧で示す。MCP サーバーの登録は `claude mcp remove gekko-build-test` で外す。
