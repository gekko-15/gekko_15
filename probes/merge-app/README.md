# 段階 4a の準備: GitHub App 2 つとルールセットを用意する

**この文書の読み手:** sample-api（gekko-15 の Organization の公開リポジトリ）に、GitHub App とルールセットを用意する持ち主。GitHub の Organization の設定画面と、AWS の CLI を使える前提。何を確かめるかは [未確認の事項](../../docs/knowledge/unknowns.md) の U3 と [計画の 7 節](../../work/plan.md#7-全体を薄く通す段階-4) にある。

## 要旨
- **作るもの:** GitHub App 2 つ（書き込み用とマージ用）。sample-api だけに入れる。
- **鍵の置き場所:** App の秘密鍵は、SSM Parameter Store の SecureString に入れ、手元のファイルは消す。標準の階層と AWS 管理のキーを使うので、月額の固定費はない。
- **ルールセット:** main を進められるのはマージ用の App だけ、`gekko/**` を書けるのは書き込み用の App だけにする。持ち主のアカウントも main に直接 push できなくなる。
- **作業の分担:** ここに書く作業は、すべて持ち主が行う。終わったら、作られたかを API で確かめる。U3 の試しは、内容を示して承認を得てから流す。

## 1. App を 2 つ作る
Organization の **Settings → Developer settings → GitHub Apps → New GitHub App** で、次の 2 つを作る。名前は GitHub の全体で重ならないものにする（例: `gekko-15-writer`、`gekko-15-merger`）。

| 項目 | 書き込み用（writer） | マージ用（merger） |
|---|---|---|
| 役割 | 採用したコミットを系列のブランチ（`gekko/**`）に置く。一時的なマージのコミットを `gekko/merge/*` に置く | main の参照を、テストしたマージのコミットへ進める |
| Repository permissions | Contents: Read and write（Metadata: Read は自動で付く） | Contents: Read and write（同じ） |
| ほかの権限 | 付けない | 付けない |

2 つとも、次のように設定する。

- **Homepage URL:** sample-api のリポジトリの URL でよい。
- **Webhook:** 「Active」のチェックを外す。
- **Where can this GitHub App be installed?:** 「Only on this account」を選ぶ。

## 2. sample-api だけに入れる
App ごとに、App の設定画面の **Install App** から gekko-15 に入れる。リポジトリは「Only select repositories」で sample-api だけを選ぶ。

## 3. 秘密鍵を SSM に入れ、手元から消す
App ごとに、設定画面の左の **Credentials** を開き、**Key pairs → New key** で鍵（`.pem`）を作る（Client secrets は使わない）。ダウンロードした鍵と、**General** の **About** にある App ID を、東京の SSM に入れる。鍵はリポジトリの中に置かない。

```sh
aws ssm put-parameter --region ap-northeast-1 --name /gekko15/github/writer/app-id --type String --value '<writer の App ID>'
aws ssm put-parameter --region ap-northeast-1 --name /gekko15/github/writer/private-key --type SecureString --value file://<writer の鍵のパス>
aws ssm put-parameter --region ap-northeast-1 --name /gekko15/github/merger/app-id --type String --value '<merger の App ID>'
aws ssm put-parameter --region ap-northeast-1 --name /gekko15/github/merger/private-key --type SecureString --value file://<merger の鍵のパス>
```

入ったら、ダウンロードした鍵を消す（`shred -u <鍵のパス>`）。鍵をなくしたら、App の設定画面で作り直せる。インストールの ID は App の鍵から引けるので、SSM には入れない。

## 4. ルールセットを 2 つ入れる
sample-api の **Settings → Rules → Rulesets → New branch ruleset** で、次の 2 つを作る。どちらも Enforcement status を「Active」にする。Bypass list に、Repository admin や Organization admin の役割を入れない。入れると、持ち主の直接の push が通ってしまう。

| 名前 | Target branches | Rules | Bypass list |
|---|---|---|---|
| `gekko-main` | Include default branch | Restrict updates、Restrict deletions、Block force pushes | マージ用の App（Always allow） |
| `gekko-series` | Include by pattern: `gekko/**` と `gekko/**/*`（`gekko/**` だけでは 2 段以上のブランチに効かない。事実 6-8） | Restrict creations、Restrict updates、Restrict deletions | 書き込み用の App（Always allow） |

「Require a pull request before merging」などの、ほかのルールは付けない。

## 5. 秘密の push を拒む設定を入れる
sample-api の **Settings → Advanced Security** を開く（画面によっては Code security）。Secret Protection の **Push protection** を有効にする。公開のリポジトリでは無料である。

## 終わったら確かめること
終わったことを伝えてもらえれば、次の点を確かめる。鍵の中身は画面にもファイルにも出さない。

- SSM に 4 つのパラメーターがある（値は見ず、名前と種類だけを見る）。
- 2 つの App が sample-api に入っていて、権限が Contents の読み書きだけである（App の鍵で自分の設定を読む）。
- sample-api のルールセットが 2 つあり、対象とルールが上の表のとおりである（公開の API で読む）。

確かめるスクリプトは `node check-apps.mjs` である。

## U3 の試し
`node u3.mjs` を流す。main に試しのコミットを足すので、流す前に持ち主の承認を得る。

- 書き込み用の App で系列のブランチを 3 つとマージのコミットを作り、マージ用の App で main を進める（系列 1 つと 2 つ）。
- 書き込み用の App で main を進める、main を戻す、マージ用の App で `gekko/` のブランチを作る、の 3 つが拒まれるかを見る。
- 最後に、試しのファイルを消すコミットで main の中身を元に戻し、試しのブランチを消す。結果は `.out/` に書く。

持ち主の直接の push が拒まれるかは、持ち主が手元の clone から空のコミットを push して見る。
