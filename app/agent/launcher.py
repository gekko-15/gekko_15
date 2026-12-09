"""gekko のエージェントのランチャー。Box の外で動き、AgentCore Runtime の呼び出しを 8080 で受ける（事実 6-1）。

1. 起動したら、AgentCore SDK を import する前に、box を子のプロセスとして起こす。
   SDK が後で設定する資格情報の口の変数を、box に受け継がせないためである。box が止まったら、ランチャーも止まる。
2. JWT-SVID は、身元つきの資格情報で、ランチャーだけが取る。IdP に渡して gekko のトークンに換え、それだけを箱の中に渡す。
3. 呼び出しの mode で分ける。Runtime のロール（GEKKO_AGENT_ROLE）と合わない mode は受けない。
   - work:         bundle からワーキングコピーを箱の外で作り、作業を裏で始めて、すぐ返す。
                   AI が終わったら、差分を箱の外で取り、MCP サーバーの put_result で結果を置く（事実 6-5）。
   - chat:         人間のトークン（Cognito）と JWT-SVID と場面を IdP で交換し（sub が人間、act がエージェント、scope は場面で絞る）、
                   1 回の発言に答える。箱の中の返事の断片を、generator で 1 件ずつ返し、SDK が SSE で流す（判断 27、事実 8-6）。
                   人間のトークンは、ここで止め、箱の中に入れない。
   - summary:      会話のまとめの更新（判断 24）。ツールも MCP も使わず、トークンも交換しない。
   - job:          AI の仕事（判断 25。報告のエージェント）。JWT-SVID と仕事の ID を IdP に出し、システムとしてのトークンで動く。
                   人間のトークンは受けない。済んだかは、仕事の Lambda が記録で決める。
   - check:        閉じ込めの検査。承認のない作業のトークンを IdP が拒むことも確かめる。
トークンの値はログにも返り値にも出さない。出すのは主張（sub、act、scope）だけである。
"""
import base64
import hashlib
import json
import os
import secrets
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

PROFILE = "/home/bedrock_agentcore/box-profile/profile.toml"
BOX_URL = "http://127.0.0.1:8090/invocations"
HANDOFF = "/home/bedrock_agentcore/handoff"
INSTRUCTIONS = "/opt/gekko/instructions"
REGION = os.environ.get("AWS_REGION", "ap-northeast-1")
ROLE = os.environ.get("GEKKO_AGENT_ROLE", "")
IDP = os.environ.get("GEKKO_IDP_URL", "").rstrip("/")
MCP_URL = os.environ.get("GEKKO_MCP_URL", "")
SVID_AUDIENCE = os.environ.get("GEKKO_SVID_AUDIENCE", "")



def log(msg, **kw):
    print(json.dumps({"launcher": msg, **kw}, ensure_ascii=False), file=sys.stderr, flush=True)


# box のプロファイル（@box/agentcore のパック）が読む環境変数。ないと box は起動で落ちるので、有無だけを先に残す（値は出さない）
log("box を起動する", env_present={k: k in os.environ for k in (
    "AWS_REGION", "AGENTCORE_GATEWAY_BOX_URL", "OTEL_EXPORTER_OTLP_LOGS_HEADERS", "AWS_CONTAINER_CREDENTIALS_FULL_URI", "AWS_ACCESS_KEY_ID")})
BOX = subprocess.Popen(["/opt/box/box", "run", PROFILE, "--no-banner"], cwd="/app", stdout=sys.stdout, stderr=sys.stderr)


def _box_ready(deadline_seconds=90):
    """箱の中のエージェントが /ping に答えるまで待つ。それまでランチャーは /ping に答えない。
    box は中のエージェントより先に 8090 を開くので、口が開いただけでは待ちを終えない（手元の box run で確かめた）。"""
    end = time.time() + deadline_seconds
    while time.time() < end:
        if BOX.poll() is not None:
            log("box が起動の途中で終わった。ランチャーも終わる", code=BOX.returncode)
            os._exit(1)
        try:
            with urllib.request.urlopen("http://127.0.0.1:8090/ping", timeout=2) as res:
                if res.status == 200 and b"Healthy" in res.read():
                    return
        except Exception:  # noqa: BLE001
            pass
        time.sleep(0.5)
    log("箱の中のエージェントが 90 秒の間に /ping に答えなかった。ランチャーも終わる")
    BOX.kill()
    os._exit(1)


def _watch_box():
    code = BOX.wait()
    log("box が終わった。ランチャーも終わる", code=code)
    os._exit(1)


_box_ready()
import threading  # noqa: E402

threading.Thread(target=_watch_box, name="box-watch", daemon=True).start()

import boto3  # noqa: E402
from bedrock_agentcore import BedrockAgentCoreApp  # noqa: E402  身元の資格情報は、この import の後の client に付く

app = BedrockAgentCoreApp()


def claims_of(jwt):
    pad = lambda s: s + "=" * (-len(s) % 4)  # noqa: E731
    return json.loads(base64.urlsafe_b64decode(pad(jwt.split(".")[1])))


def svid():
    r = boto3.client("sts", region_name=REGION).get_web_identity_token(
        Audience=[SVID_AUDIENCE], SigningAlgorithm="RS256", DurationSeconds=300, TokenType="JWT_SVID")
    return r["WebIdentityToken"]


class IdpError(Exception):
    pass


def idp_token(form):
    """IdP の /token を呼び、gekko のトークンを返す。拒まれたら IdpError（理由だけを持つ）。"""
    data = urllib.parse.urlencode(form).encode()
    req = urllib.request.Request(f"{IDP}/token", data=data, headers={"content-type": "application/x-www-form-urlencoded"})
    try:
        with urllib.request.urlopen(req, timeout=20) as res:
            return json.loads(res.read())["access_token"]
    except urllib.error.HTTPError as e:
        try:
            body = json.loads(e.read())
        except Exception:  # noqa: BLE001
            body = {}
        raise IdpError(f"{e.code} {body.get('error', '')}: {body.get('error_description', '')}") from None


def token_summary(token):
    c = claims_of(token)
    return {"iss": c.get("iss"), "sub": c.get("sub"), "act": (c.get("act") or {}).get("sub"), "scope": c.get("scope"), "aud": c.get("aud"), "gekko_origin": c.get("gekko_origin")}


def call_box(body, timeout):
    for _ in range(60):
        if BOX.poll() is not None:
            return {"error": f"box が終わった（終了コード {BOX.returncode}）"}
        try:
            req = urllib.request.Request(BOX_URL, data=json.dumps(body).encode(), headers={"content-type": "application/json"})
            with urllib.request.urlopen(req, timeout=timeout) as res:
                return json.loads(res.read())
        except urllib.error.URLError as e:
            if isinstance(getattr(e, "reason", None), ConnectionRefusedError):
                time.sleep(1)
                continue
            return {"error": f"URLError {getattr(e, 'reason', e)}"}
        except Exception as e:  # noqa: BLE001
            return {"error": f"{type(e).__name__} {e}"}
    return {"error": "box が 60 秒の間に受け付けなかった"}


def git(*args, cwd=None):
    r = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"git {args[0]} が失敗した: {r.stderr[-300:]}")
    return r.stdout


def instructions(role, wc=None, start=None):
    """エージェントのバージョンの指示と、出発のコミットの CLAUDE.md。ワーキングコピーで書き換えたものは使わない（判断 21）。"""
    text = open(os.path.join(INSTRUCTIONS, f"{role}.md"), encoding="utf-8").read()
    if wc and start:
        try:
            repo = git("show", f"{start}:CLAUDE.md", cwd=wc)
            text += f"\n\n# 出発のコミット {start[:12]} の CLAUDE.md（リポジトリの決まり）\n\n{repo}"
        except RuntimeError:
            pass
    return text


def mcp_call(token, name, args):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}}).encode()
    req = urllib.request.Request(MCP_URL, data=body, headers={"content-type": "application/json", "x-gekko-token": token})
    with urllib.request.urlopen(req, timeout=60) as res:
        r = json.loads(res.read())
    result = r.get("result") or {}
    text = "".join(c.get("text", "") for c in result.get("content", []))
    return {"isError": bool(result.get("isError")), "text": text[:500]}


# --- 作業 ---
def prepare_work(p):
    """bundle を落としてハッシュを確かめ、出発のコミットのワーキングコピーを箱の外で作る（R-85）。"""
    base = os.path.join(HANDOFF, f"{p['ticketId']}-{secrets.token_hex(3)}")
    os.makedirs(base)
    bundle = os.path.join(base, "repo.bundle")
    boto3.client("s3", region_name=REGION).download_file(p["bundle"]["bucket"], p["bundle"]["key"], bundle)
    sha = hashlib.sha256(open(bundle, "rb").read()).hexdigest()
    if sha != p["bundle"]["sha256"]:
        raise RuntimeError("bundle のハッシュが、記録したものと違う")
    wc = os.path.join(base, "wc")
    git("clone", "--quiet", "--no-checkout", bundle, wc)
    git("checkout", "--quiet", "--detach", p["startCommit"], cwd=wc)
    head = git("rev-parse", "HEAD", cwd=wc).strip()
    if head != p["startCommit"]:
        raise RuntimeError("ワーキングコピーの先頭が出発のコミットと違う")
    os.remove(bundle)
    return base, wc


def diff_of(wc):
    """箱の外で差分を取る。新しいファイルも含める。バイナリは含めない。"""
    git("add", "-A", cwd=wc)
    return git("diff", "--cached", cwd=wc)


def run_work(p, token, base, wc, task_id):
    report_path = os.path.join(base, "report.md")
    try:
        deadline_ms = int(p["plan"]["cutoff"]["deadlineMinutes"]) * 60_000
        r = call_box({
            "mode": "work", "ticket": p["ticketId"], "startCommit": p["startCommit"], "wc": wc, "reportPath": report_path,
            "plan": p["plan"], "token": token, "systemPrompt": instructions("work", wc, p["startCommit"]), "timeoutMs": deadline_ms,
        }, timeout=deadline_ms / 1000 + 60)
        log("AI が終わった", ticket=p["ticketId"], **{k: r.get(k) for k in ("exitCode", "killedByTimeout", "turns", "subtype", "isError", "seconds", "error")})
        report = open(report_path, encoding="utf-8").read() if os.path.exists(report_path) else ""
        if not report.strip():
            report = f"# 作業の報告\n\nAI が報告を書かずに終わった（{r.get('subtype') or r.get('error') or '理由は不明'}）。差分はワーキングコピーの状態から取った。\n"
        diff = diff_of(wc)
        # トークンは 1 時間で切れるので、結果を置く前に取り直す（承認が有効なら同じ範囲で出る）
        token = idp_token({"grant_type": "urn:gekko:grant:work", "svid": svid(), "approval_id": p["approvalId"]})
        res = mcp_call(token, "put_result", {"ticket": p["ticketId"], "startCommit": p["startCommit"], "diff": diff, "report": report})
        log("結果を置いた" if not res["isError"] else "結果を置けなかった", ticket=p["ticketId"], diff_sha256=hashlib.sha256(diff.encode()).hexdigest(), mcp=res["text"][:200])
    except Exception as e:  # noqa: BLE001
        log("作業が失敗した", ticket=p.get("ticketId"), error=f"{type(e).__name__}: {str(e)[:300]}")
    finally:
        shutil.rmtree(base, ignore_errors=True)
        app.complete_async_task(task_id)


def start_work(p):
    for k in ("ticketId", "approvalId", "startCommit", "bundle", "plan"):
        if k not in p:
            return {"accepted": False, "error": f"{k} がない"}
    token = idp_token({"grant_type": "urn:gekko:grant:work", "svid": svid(), "approval_id": p["approvalId"]})
    base, wc = prepare_work(p)
    task_id = app.add_async_task(f"work-{p['ticketId']}")
    threading.Thread(target=run_work, args=(p, token, base, wc, task_id), name=f"work-{p['ticketId']}", daemon=True).start()
    summary = token_summary(token)
    log("作業を始めた", ticket=p["ticketId"], token=summary)
    return {"accepted": True, "ticket": p["ticketId"], "startCommit": p["startCommit"], "token": summary}


# --- チャット ---
def stream_box(body, timeout=330):
    """箱の中のエージェントの行ごとの JSON を、届いたそばから返す（溜めない。事実 8-6）。"""
    req = urllib.request.Request(BOX_URL, data=json.dumps(body).encode(), headers={"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as res:
        while True:
            line = res.readline()
            if not line:
                return
            if line.strip():
                yield json.loads(line)


def section_instructions(role, header, name):
    """指示のうち、共通の部分と、その名前の節だけを渡す。節は「## <見出し>: <名前>」で始まる。"""
    parts = instructions(role).split(f"\n## {header}: ")
    common, named = parts[0], {p.split("\n", 1)[0].strip(): f"## {header}: " + p for p in parts[1:]}
    if name not in named:
        raise ValueError(f"{header} {name} の指示がない")
    return common.rstrip() + "\n\n" + named[name]


def chat_instructions(scene):
    return section_instructions("conversation", "場面", scene)


def chat(p):
    scene = str(p.get("scene", ""))
    form = {
        "grant_type": "urn:ietf:params:oauth:grant-type:token-exchange",
        "subject_token": p.get("humanToken", ""), "subject_token_type": "urn:ietf:params:oauth:token-type:access_token",
        "actor_token": svid(), "actor_token_type": "urn:ietf:params:oauth:token-type:jwt",
        "gekko_scene": scene,
    }
    if p.get("ticket"):
        form["gekko_ticket"] = str(p["ticket"])
    token = idp_token(form)  # 拒まれたら、流さずに error を返す
    system = chat_instructions(scene)
    summary = token_summary(token)

    def gen():
        yield {"type": "token", "token": {k: summary.get(k) for k in ("sub", "act", "scope")}}
        try:
            for item in stream_box({"mode": "chat", "prompt": str(p.get("prompt", "")), "token": token, "systemPrompt": system}):
                yield item
        except Exception as e:  # noqa: BLE001
            log("チャットの途中で失敗した", error=f"{type(e).__name__}: {str(e)[:300]}")
            yield {"type": "error", "error": f"{type(e).__name__}: {str(e)[:300]}"}
    return gen()


def summarize(p):
    r = call_box({"mode": "summary", "input": str(p.get("input", "")), "schema": p.get("schema"), "systemPrompt": instructions("summary")}, timeout=240)
    if r.get("error") or r.get("isError") or r.get("out") is None:
        return {"error": r.get("error") or r.get("subtype") or r.get("stdout") or "まとめの出力がない"}
    return {"out": r["out"], "seconds": r.get("seconds")}


# --- AI の仕事 ---
def job(p):
    # 指示を先に引く。節のない種類なら、トークンを取らずに終える
    system_prompt = section_instructions("report", "仕事", str(p.get("kind", "")))
    token = idp_token({"grant_type": "urn:gekko:grant:job", "svid": svid(), "job_id": str(p.get("jobId", ""))})
    summary = token_summary(token)
    log("仕事を始めた", job=p.get("jobId"), token=summary)
    r = call_box({"mode": "job", "prompt": str(p.get("prompt", "")), "token": token,
                  "systemPrompt": system_prompt}, timeout=560)
    log("仕事の AI が終わった", job=p.get("jobId"), **{k: r.get(k) for k in ("exitCode", "killedByTimeout", "turns", "subtype", "isError", "seconds", "error")})
    return {"turns": r.get("turns"), "isError": r.get("isError"), "subtype": r.get("subtype"), "error": r.get("error"), "token": summary}


# --- 閉じ込めの検査 ---
def check(p):
    out = {"role": ROLE}
    try:
        s = svid()
        c = claims_of(s)
        out["svid"] = {"ok": True, "sub": c.get("sub"), "aud": c.get("aud"), "iss": c.get("iss")}
    except Exception as e:  # noqa: BLE001
        out["svid"] = {"ok": False, "error": f"{type(e).__name__}: {str(e)[:200]}"}
        s = None
    # 承認のない作業のトークンは出ない（R-73）
    if s:
        try:
            idp_token({"grant_type": "urn:gekko:grant:work", "svid": s, "approval_id": "apv-does-not-exist"})
            out["workTokenWithoutApproval"] = "issued"
        except IdpError as e:
            out["workTokenWithoutApproval"] = f"rejected: {e}"
    out["box"] = call_box({"mode": "check", "credsEndpoint": os.environ.get("AWS_CONTAINER_CREDENTIALS_FULL_URI")}, timeout=120)
    return out


@app.entrypoint
def handler(payload, context):
    mode = payload.get("mode")
    allowed = {"work": {"work", "check"}, "conversation": {"chat", "summary", "check"}, "report": {"job", "check"}}.get(ROLE, set())
    if mode not in allowed:
        return {"error": f"この Runtime（{ROLE}）は mode {mode} を受けない"}
    try:
        if mode == "work":
            return start_work(payload)
        if mode == "chat":
            return chat(payload)
        if mode == "summary":
            return summarize(payload)
        if mode == "job":
            return job(payload)
        return check(payload)
    except IdpError as e:
        log("IdP が拒んだ", mode=mode, reason=str(e))
        return {"error": f"IdP が拒んだ: {e}"}
    except Exception as e:  # noqa: BLE001
        log("失敗した", mode=mode, error=f"{type(e).__name__}: {str(e)[:300]}")
        return {"error": f"{type(e).__name__}: {str(e)[:300]}"}


if __name__ == "__main__":
    app.run()
