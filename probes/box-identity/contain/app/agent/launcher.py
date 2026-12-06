"""段階 4a の試しのランチャー。Box の外で動き、AgentCore Runtime の呼び出しを 8080 で受ける。

1. 起動したら、AgentCore SDK を import する前に、box を子のプロセスとして起こす。
   box は 127.0.0.1:8090 で受け、箱の中のエージェント（agent.js、8081）へ渡す。
   SDK が後で設定する資格情報の口の変数を、box に受け継がせないためである。
2. 呼び出しごとに、身元つきの資格情報で JWT-SVID を取る（U16）。トークンそのものは返さず、主張と指紋だけを返す。
3. 試しの種類（mode）に応じて、箱の中のエージェントに要求を渡し、結果をまとめて返す。
   - u16: 箱の中から JWT-SVID と資格情報を取れないことを確かめる。最悪の場合を見るため、呼び出しの見出しの
          暗号化された文脈と、SDK の資格情報の口の場所も、箱の中に渡す。
   - u17: 箱の中から、MCP サーバーの代わりに、見出しにトークンの代わりの文字列を付けて出す。
   - u7:  箱の中で Claude Code を動かし、ワーキングコピーの指示が効かないかを確かめる。
   - u14: S3 の bundle からワーキングコピーを箱の外で作り、箱の中で読み書きさせ、差分を箱の外で取る。
"""
import hashlib
import json
import os
import secrets
import subprocess
import sys
import time
import urllib.request

PROFILE = "/home/bedrock_agentcore/box-profile/profile.toml"
BOX_URL = "http://127.0.0.1:8090/invocations"
HANDOFF = "/home/bedrock_agentcore/handoff"
REGION = os.environ.get("AWS_REGION", "ap-northeast-1")

BOX = subprocess.Popen(["/opt/box/box", "run", PROFILE, "--no-banner"], cwd="/app", stdout=sys.stdout, stderr=sys.stderr)


def _box_ready(deadline_seconds=60):
    """box が 8090 で受け付けるまで待つ。box が先に終わったら、ランチャーもエラーで終わる。"""
    import socket
    end = time.time() + deadline_seconds
    while time.time() < end:
        if BOX.poll() is not None:
            print(f"launcher: box が起動の途中で終わった（終了コード {BOX.returncode}）。ランチャーも終わる", file=sys.stderr, flush=True)
            os._exit(1)
        try:
            socket.create_connection(("127.0.0.1", 8090), timeout=1).close()
            return
        except OSError:
            time.sleep(0.5)
    print("launcher: box が 60 秒の間に 8090 で受け付けなかった。ランチャーも終わる", file=sys.stderr, flush=True)
    BOX.kill()
    os._exit(1)


def _watch_box():
    """box が後で終わったら、ランチャーもエラーで終わる。Box なしで /ping に答え続けないためである。"""
    code = BOX.wait()
    print(f"launcher: box が終わった（終了コード {code}）。ランチャーも終わる", file=sys.stderr, flush=True)
    os._exit(1)


# Runtime の /ping に答える前に、box が受け付けるのを待つ。box が起動できなければ、Runtime の作成と更新が失敗になる。
_box_ready()
import threading  # noqa: E402

threading.Thread(target=_watch_box, name="box-watch", daemon=True).start()

import boto3  # noqa: E402
from bedrock_agentcore import BedrockAgentCoreApp  # noqa: E402  身元の資格情報は、この import の後の client に付く
from bedrock_agentcore.runtime.context import BedrockAgentCoreContext  # noqa: E402

app = BedrockAgentCoreApp()


def fingerprint(s):
    return {"sha256_16": hashlib.sha256(s.encode()).hexdigest()[:16], "length": len(s)}


def claims_of(jwt):
    import base64
    pad = lambda s: s + "=" * (-len(s) % 4)  # noqa: E731
    head, body, _ = jwt.split(".")
    return {"header": json.loads(base64.urlsafe_b64decode(pad(head))), "claims": json.loads(base64.urlsafe_b64decode(pad(body)))}


def get_svid():
    audience = os.environ.get("PROBE_AUDIENCE")
    if not audience:
        return {"error": "PROBE_AUDIENCE がない（テンプレートのない Runtime）"}
    sts = boto3.client("sts", region_name=REGION)
    try:
        r = sts.get_web_identity_token(Audience=[audience], SigningAlgorithm="RS256", DurationSeconds=300, TokenType="JWT_SVID")
        token = r["WebIdentityToken"]
        # トークンは返さないが、手元の IdP の代わりで確かめられるように、別に返す（invoke.mjs が .out/ にだけ書く）
        return {"ok": True, **claims_of(token), "fingerprint": fingerprint(token), "_token": token}
    except Exception as e:  # noqa: BLE001
        return {"error": type(e).__name__, "message": str(e)[:300]}


def call_box(body, timeout=600):
    for _ in range(60):
        if BOX.poll() is not None:
            return {"error": f"box が終わった（終了コード {BOX.returncode}）"}
        try:
            req = urllib.request.Request(BOX_URL, data=json.dumps(body).encode(), headers={"content-type": "application/json"})
            with urllib.request.urlopen(req, timeout=timeout) as res:
                return json.loads(res.read())
        except urllib.error.URLError as e:
            if isinstance(e.reason, ConnectionRefusedError):
                time.sleep(1)
                continue
            return {"error": f"URLError {e.reason}"}
        except Exception as e:  # noqa: BLE001
            return {"error": f"{type(e).__name__} {e}"}
    return {"error": "box が 60 秒の間に受け付けなかった"}


def run(cmd, **kw):
    t = time.time()
    r = subprocess.run(cmd, capture_output=True, text=True, **kw)
    return {"cmd": " ".join(cmd[:3]), "code": r.returncode, "seconds": round(time.time() - t, 2), "stderr": r.stderr[-400:]}, r.stdout


def u14_prepare(payload):
    """S3 の bundle から、ワーキングコピーを箱の外で作る。"""
    out = {}
    wid = secrets.token_hex(4)
    base = os.path.join(HANDOFF, wid)
    os.makedirs(base)
    t = time.time()
    s3 = boto3.client("s3", region_name=REGION)
    path = os.path.join(base, "repo.bundle")
    s3.download_file(payload["bucket"], payload["key"], path)
    out["download"] = {"seconds": round(time.time() - t, 2), "bytes": os.path.getsize(path), "sha256": hashlib.sha256(open(path, "rb").read()).hexdigest()}
    wc = os.path.join(base, "wc")
    out["clone"], _ = run(["git", "clone", "--quiet", path, wc])
    out["checkout"], _ = run(["git", "-C", wc, "checkout", "--quiet", payload.get("commit", "HEAD")])
    _, head = run(["git", "-C", wc, "rev-parse", "HEAD"])
    out["head"] = head.strip()
    out["prepare_seconds"] = round(time.time() - t, 2)
    return out, wc


def u14_diff(wc):
    _, status = run(["git", "-C", wc, "status", "--porcelain"])
    run(["git", "-C", wc, "add", "-A"])
    _, diff = run(["git", "-C", wc, "diff", "--cached"])
    return {"status": status.splitlines(), "diff_bytes": len(diff), "diff_head": diff[:600]}


@app.entrypoint
def handler(payload, context):
    t0 = time.time()
    mode = payload.get("mode", "u16")
    headers = BedrockAgentCoreContext.get_request_headers() or {}
    out = {"mode": mode, "launcher": {"header_names": sorted(headers.keys()), "box_running": BOX.poll() is None}}

    svid = get_svid()
    out["launcher"]["svid"] = svid
    out["launcher"]["creds_endpoint_env"] = {k: os.environ.get(k) for k in ("AWS_CONTAINER_CREDENTIALS_FULL_URI", "AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE")}
    try:
        out["launcher"]["caller"] = boto3.client("sts", region_name=REGION).get_caller_identity()["Arn"]
    except Exception as e:  # noqa: BLE001
        out["launcher"]["caller"] = repr(e)[:200]

    body = {"mode": mode}
    if mode == "u16":
        # SDK は暗号化された身元の文脈を、ほかの見出しと別に持つ
        body["wic"] = BedrockAgentCoreContext._get_workload_identity_context()
        out["launcher"]["wic_present"] = bool(body["wic"])
        body["credsEndpoint"] = os.environ.get("AWS_CONTAINER_CREDENTIALS_FULL_URI")
        body["credsTokenFile"] = os.environ.get("AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE")
        body["launcherPort"] = 8080
    elif mode == "u17":
        stand_in = "gekko-probe-" + secrets.token_hex(16)
        body["token"] = stand_in
        out["launcher"]["token_fingerprint"] = fingerprint(stand_in)
    elif mode == "u7":
        body["variants"] = payload.get("variants", ["A", "B"])
    elif mode == "u14":
        prep, wc = u14_prepare(payload)
        out["launcher"]["prepare"] = prep
        body["wc"] = wc
    out["box"] = call_box(body)
    if mode == "u14":
        out["launcher"]["after"] = u14_diff(wc)
    out["seconds"] = round(time.time() - t0, 2)
    return out


if __name__ == "__main__":
    app.run()
