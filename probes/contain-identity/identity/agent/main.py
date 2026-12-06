"""段階 2.7 の身元の試しのエージェント。

呼ばれるたびに、STS の GetWebIdentityToken を 3 通りに呼び、得たトークンと失敗を返す。
1. AgentCore SDK が用意する、身元つきの資格情報で JWT-SVID を取る（期待: 取れる）
2. 身元のない実行ロールの資格情報で JWT-SVID を取る（期待: 拒まれる）
3. 身元のない実行ロールの資格情報で、ロールの単位のトークン（AWSIdentity）を取る（期待: 取れるが、IdP が拒む）

2 と 3 の資格情報は、AgentCore SDK を import する前に、既定の資格情報の連鎖から取っておく。
"""
import os

import boto3
from botocore.exceptions import ClientError

REGION = os.environ.get("AWS_REGION", "ap-northeast-1")
AUDIENCE = os.environ["PROBE_AUDIENCE"]


def _plain_credentials():
    try:
        creds = boto3.Session().get_credentials()
        return creds.get_frozen_credentials() if creds else None
    except Exception as e:  # noqa: BLE001
        return repr(e)


PLAIN = _plain_credentials()

from bedrock_agentcore import BedrockAgentCoreApp  # noqa: E402  身元の資格情報は、この import の後の client に付く

app = BedrockAgentCoreApp()


def _call(sts, **kwargs):
    try:
        res = sts.get_web_identity_token(Audience=[AUDIENCE], SigningAlgorithm="RS256", DurationSeconds=300, **kwargs)
        return {"token": res["WebIdentityToken"], "expiration": res["Expiration"].isoformat()}
    except ClientError as e:
        return {"error": e.response["Error"]["Code"], "message": e.response["Error"].get("Message", "")}
    except Exception as e:  # noqa: BLE001
        return {"error": type(e).__name__, "message": str(e)}


@app.entrypoint
def handler(payload, context):
    out = {"env": sorted(k for k in os.environ if k.startswith("AWS_"))}

    sts = boto3.client("sts", region_name=REGION)
    out["identity_svid"] = _call(sts, TokenType="JWT_SVID")
    try:
        out["identity_caller"] = sts.get_caller_identity()["Arn"]
    except Exception as e:  # noqa: BLE001
        out["identity_caller"] = repr(e)

    if isinstance(PLAIN, str) or PLAIN is None:
        out["plain"] = {"error": "no plain credentials", "detail": PLAIN}
        return out
    plain_sts = boto3.client(
        "sts",
        region_name=REGION,
        aws_access_key_id=PLAIN.access_key,
        aws_secret_access_key=PLAIN.secret_key,
        aws_session_token=PLAIN.token,
    )
    try:
        out["plain_caller"] = plain_sts.get_caller_identity()["Arn"]
    except Exception as e:  # noqa: BLE001
        out["plain_caller"] = repr(e)
    out["plain_svid"] = _call(plain_sts, TokenType="JWT_SVID")
    out["plain_role_token"] = _call(plain_sts)
    return out


if __name__ == "__main__":
    app.run()
