#!/bin/bash
# 手元の通し（4c-1d）: 手元のサーバーを起こし、画面の操作（e2e.mjs）を流し、サーバーを止める。AWS にも推論にも何も送らない。
# 使い方（app/ で）: CHROME=<chrome-headless-shell のパス> bash local/run-e2e.sh
# 足りない共有ライブラリは LD_LIBRARY_PATH で渡す。SHOTS=<ディレクトリ> を付けると、要所の画面を撮る。
set -euo pipefail
cd "$(dirname "$0")/.."
LOG=${LOG:-$(mktemp)}
LOCAL_PACE=${LOCAL_PACE:-40} node local/server.ts >"$LOG" 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null || true' EXIT
for _ in $(seq 50); do
  curl -sf http://localhost:8787/local/state >/dev/null 2>&1 && break
  sleep 0.2
done
status=0
node local/e2e.mjs || status=$?
if [ $status -ne 0 ]; then
  echo "--- サーバーのログの末尾（$LOG）"
  grep -v '"chat replied"\|"local flow done"\|ExperimentalWarning\|trace-warnings' "$LOG" | tail -20 | cut -c1-400
fi
exit $status
