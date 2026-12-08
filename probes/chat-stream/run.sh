#!/bin/bash
# 手元の docker で、偽のエージェントとランチャーの試しを Box の中と外に置いて起こし、流れを測る。
# イメージは、app/agent/Dockerfile の Box を x86 版に替えて手元で作ったもの（既定は gekko15-agent-test:latest）。
# AWS には何も送らない。ゲートウェイの URL と資格情報は、Box の入力の形に合わせた代用の文字列である。
set -euo pipefail
cd "$(dirname "$0")"
IMAGE=${IMAGE:-gekko15-agent-test:latest}
NAME=gekko15-chat-stream
docker rm -f "$NAME" >/dev/null 2>&1 || true
# Box はユーザーの名前空間を作る。docker の既定の seccomp と AppArmor はそれを拒むので、この試しの間だけ外す。
docker run -d --name "$NAME" -p 127.0.0.1:8080:8080 \
  --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
  -e AWS_REGION=ap-northeast-1 \
  -e AGENTCORE_GATEWAY_BOX_URL=https://probe-dummy.gateway.bedrock-agentcore.ap-northeast-1.amazonaws.com \
  -e OTEL_EXPORTER_OTLP_LOGS_HEADERS="x-aws-log-group=probe,x-aws-log-stream=probe" \
  -e AWS_ACCESS_KEY_ID=probe-dummy -e AWS_SECRET_ACCESS_KEY=probe-dummy -e CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-probe-dummy \
  -v "$PWD/agent-stream.js:/app/agent.js:ro" -v "$PWD/launcher-stream.py:/opt/launcher/launcher-stream.py:ro" \
  --entrypoint /opt/launcher/bin/python "$IMAGE" /opt/launcher/launcher-stream.py >/dev/null
for _ in $(seq 60); do
  curl -sf http://127.0.0.1:8080/ping >/dev/null 2>&1 && break
  sleep 1
done
node measure.mjs
docker rm -f "$NAME" >/dev/null
