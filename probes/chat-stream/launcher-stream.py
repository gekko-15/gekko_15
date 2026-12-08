"""流す形のランチャーの試し。app/agent/launcher.py の box の起こし方を写し、会話だけを generator で流す。
身元（JWT-SVID）と IdP の交換は、この試しでは呼ばない。確かめるのは、Box の受け口から 8080 の SSE までの流れだけである。
- L2: box の 8090 から、行が届いた時刻（boxAt）を記録する。
- L3: 行ごとに yield し、SDK が SSE の event として 8080 から出す。
"""
import json
import os
import subprocess
import sys
import time
import urllib.request

PROFILE = "/home/bedrock_agentcore/box-profile/profile.toml"
BOX_URL = "http://127.0.0.1:8090/invocations"


def log(msg, **kw):
    print(json.dumps({"launcher": msg, **kw}, ensure_ascii=False), file=sys.stderr, flush=True)


BOX = subprocess.Popen(["/opt/box/box", "run", PROFILE, "--no-banner"], cwd="/app", stdout=sys.stdout, stderr=sys.stderr)
end = time.time() + 90
while time.time() < end:
    if BOX.poll() is not None:
        log("box が起動の途中で終わった", code=BOX.returncode)
        os._exit(1)
    try:
        with urllib.request.urlopen("http://127.0.0.1:8090/ping", timeout=2) as res:
            if res.status == 200 and b"Healthy" in res.read():
                break
    except Exception:  # noqa: BLE001
        pass
    time.sleep(0.5)
else:
    log("箱の中のエージェントが /ping に答えなかった")
    os._exit(1)

from bedrock_agentcore import BedrockAgentCoreApp  # noqa: E402

app = BedrockAgentCoreApp()


def stream_box(body):
    req = urllib.request.Request(BOX_URL, data=json.dumps(body).encode(), headers={"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=330) as res:
        while True:
            line = res.readline()
            if not line:
                return
            if line.strip():
                yield json.loads(line)


@app.entrypoint
def handler(payload, context):
    def gen():
        for item in stream_box({"mode": "conversation", "message": str(payload.get("message", ""))}):
            item["boxAt"] = int(time.time() * 1000)
            yield item
    return gen()


if __name__ == "__main__":
    app.run()
