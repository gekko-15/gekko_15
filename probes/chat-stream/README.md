# チャットの返事を流す経路の試し（L2、L3、L4）

**この文書の読み手:** 判断 27 の流す経路を手元で確かめ直す開発者と、ランチャーや箱の中のエージェントを直した後に確かめる開発者。docker と Box の基礎を知っている前提。何を確かめるかは [計画](../../work/plan.md) と [U19](../../docs/knowledge/unknowns.md)、結果は [事実 8-6](../../docs/knowledge/findings/8-6.md) と [log.md](../../work/log.md) にある。

## 要旨
- **確かめること:** 箱の中のエージェントが行ごとに流した返事を、Box の受け口（8090）とランチャーが溜めずに通し、8080 から SSE の event として出すか。
- **形:** 箱の中に、推論を呼ばずに 0.4 秒ごとに行を出す偽のエージェント（`agent-stream.js`）を置く。箱の外に、流す形のランチャーの試し（`launcher-stream.py`）を置く。`measure.mjs` が 8080 を呼び、行ごとに、送った時刻、ランチャーに届いた時刻、SSE で届いた時刻を並べる。
- **合格の基準:** 最初と最後の行が、ランチャーにも SSE の受け手にも、2 秒以上離れて届く。
- **L4（本物のランチャー）:** `run-real.sh` は、本物の `app/agent/launcher.py` と `agent.js` と会話の指示を起こす。claude を推論のない偽物（`fake-claude.cjs`）に、STS と IdP を手元の代わり（`stubs.mjs`）に替える。会話のロールで確かめることは次の 6 つである。トークンの主張が最初に流れる。stream-json の行を変換する。場面の指示の節が渡る。まとめの mode が答える。IdP が拒むと流さずに答える。前の mode を受けない。続けて、報告のロールで起こし直し、`measure-job.mjs` で AI の仕事の mode の 4 つを確かめる。仕事のトークンを得て AI が終わる。IdP が仕事を拒むと AI を起こさない。指示のない種類を拒む。チャットの mode を受けない。
- **費用:** 手元だけで動き、AWS にも推論にも何も送らない。

## 用意するもの
- docker と Node 24。
- エージェントのイメージを手元で作ったもの。`app/agent/Dockerfile` の Box を x86 版（`box/box-release.env` のアーカイブ）に替え、`MCP_HOST` に任意のホスト名を渡して作る。名前は既定で `gekko15-agent-test:latest`。

## 流し方
```sh
./run.sh                       # 別のイメージなら IMAGE=<名前> ./run.sh
```

コンテナを起こし、測り、消す。最後に、L2 と L3 の合否を出す。

```sh
./run-real.sh                  # L4。同じイメージを使う
```

L4 は、項目ごとに合格と不合格を出し、最後に「すべて合格」か不合格の件数を出す。

## 気をつけること
- Box はユーザーの名前空間を作る。docker の既定の seccomp と AppArmor の下では作れず、起動で止まる（H0401）。そのため、この試しの間だけ、両方を外して起こす。AgentCore Runtime の上では要らない。
- ゲートウェイの URL と AWS の資格情報は、Box の入力の形に合わせた代用の文字列である。偽のエージェントは外へ出ないので、どこにも届かない。テレメトリーの送り先にも届かず、警告（T0101）が出るが、試しには関わらない。
- 偽の claude は、イメージの `claude.exe` の場所に置く。Node 24 は、`"type": "module"` の包みの中の知らない拡張子を読まないので、隣に `{"type":"commonjs"}` の `package.json` を重ねる。
- L4 のランチャーは、`AWS_ENDPOINT_URL_STS` で手元の STS の代わりを呼ぶ。ランチャーのコードは変えていない。
- L2 と L3 には、身元（JWT-SVID）と IdP の交換を入れていない。推論から Claude Code までの流れは [事実 8-5](../../docs/knowledge/findings/8-5.md) で確かめた。

## 片付け方
`run.sh` と `run-real.sh` は、終わるとコンテナを消す。途中で止めたときは `docker rm -f gekko15-chat-stream gekko15-chat-real` を流す。イメージは消さない。
