#!/bin/bash
# L4: 本物のランチャー（app/agent/launcher.py）と箱の中のエージェント（app/agent/agent.js）と会話の指示を、手元の docker で起こす。
# 会話のロールでチャットとまとめを、報告のロールで AI の仕事（job）を確かめる。
# claude は推論を呼ばない偽物（fake-claude.cjs）に、STS と IdP は手元の代わり（stubs.mjs）に替える。AWS には何も送らない。
# イメージは run.sh と同じ（既定は gekko15-agent-test:latest）。
set -euo pipefail
cd "$(dirname "$0")"
APP=$(cd ../../app/agent && pwd)
IMAGE=${IMAGE:-gekko15-agent-test:latest}
NAME=gekko15-chat-real
# start <ロール>: コンテナを起こし、ping に答えるまで待つ
start() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker run -d --name "$NAME" -p 127.0.0.1:8080:8080 \
    --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
    -e AWS_REGION=ap-northeast-1 -e GEKKO_AGENT_ROLE="$1" \
    -e GEKKO_IDP_URL=http://127.0.0.1:9001 -e AWS_ENDPOINT_URL_STS=http://127.0.0.1:9001 -e GEKKO_SVID_AUDIENCE=probe \
    -e GEKKO_MCP_URL=https://probe-dummy.example/ \
    -e AGENTCORE_GATEWAY_BOX_URL=https://probe-dummy.gateway.bedrock-agentcore.ap-northeast-1.amazonaws.com \
    -e OTEL_EXPORTER_OTLP_LOGS_HEADERS="x-aws-log-group=probe,x-aws-log-stream=probe" \
    -e AWS_ACCESS_KEY_ID=probe-dummy -e AWS_SECRET_ACCESS_KEY=probe-dummy -e CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-probe-dummy \
    -v "$APP/agent.js:/app/agent.js:ro" -v "$APP/launcher.py:/opt/launcher/launcher.py:ro" -v "$APP/instructions:/opt/gekko/instructions:ro" \
    -v "$PWD/fake-claude.cjs:/usr/local/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe:ro" \
    -v "$PWD/fake-claude-package.json:/usr/local/lib/node_modules/@anthropic-ai/claude-code/bin/package.json:ro" \
    -v "$PWD/stubs.mjs:/probe/stubs.mjs:ro" -v "$PWD/entry-real.sh:/probe/entry-real.sh:ro" \
    --entrypoint /probe/entry-real.sh "$IMAGE" >/dev/null
  for _ in $(seq 90); do
    curl -sf http://127.0.0.1:8080/ping >/dev/null 2>&1 && break
    sleep 1
  done
}
# measure <スクリプト>: 測り、落ちたらログを見せて片付ける
measure() {
  node "$1" || { docker logs "$NAME" 2>&1 | tail -40; docker rm -f "$NAME" >/dev/null; exit 1; }
  docker logs "$NAME" 2>&1 | grep '"stub"' | sort | uniq -c
}
start conversation
measure measure-real.mjs
start report
measure measure-job.mjs
docker rm -f "$NAME" >/dev/null
