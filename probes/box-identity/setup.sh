#!/usr/bin/env bash
# 段階 4a の試しの、最初の資源を作る（東京）。持ち主が流す。
# 1. MCP サーバーの代わり（見出しを返す Lambda と関数 URL）と、bundle を置くバケットのスタック
# 2. CLI の設定とプロファイルを、ひな形から作る（MCP の代わりのホストを入れる。git には入れない）
# 3. sample-api の bundle を作り、バケットに置く
# 使い方: ./setup.sh <sample-api を clone した場所>
set -euo pipefail
APP_DIR=${1:?sample-api の場所を渡す}
HERE=$(cd "$(dirname "$0")" && pwd)
REGION=ap-northeast-1
STACK=gekko15-s4a-echo

aws cloudformation deploy --region "$REGION" --stack-name "$STACK" \
  --template-file "$HERE/echo/stack.yaml" --capabilities CAPABILITY_IAM --no-fail-on-empty-changeset
out() { aws cloudformation describe-stacks --region "$REGION" --stack-name "$STACK" \
  --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }
ECHO_URL=$(out EchoUrl)
ECHO_HOST=$(echo "$ECHO_URL" | sed -E 's#^https://([^/]+)/?.*$#\1#')
BUCKET=$(out BucketName)

sed "s/__ECHO_HOST__/$ECHO_HOST/g" "$HERE/contain/agentcore/agentcore.template.json" > "$HERE/contain/agentcore/agentcore.json"
sed "s/__ECHO_HOST__/$ECHO_HOST/g" "$HERE/contain/.box/agent/local/profile.template.toml" > "$HERE/contain/.box/agent/local/profile.toml"

COMMIT=$(git -C "$APP_DIR" rev-parse HEAD)
BUNDLE=$(mktemp -d)/sample-api.bundle
git -C "$APP_DIR" bundle create "$BUNDLE" HEAD main
aws s3 cp --region "$REGION" "$BUNDLE" "s3://$BUCKET/bundles/sample-api.bundle"

# 資源の名前だけを置き、資格情報は置かない（git の対象外）
cat > "$HERE/.state.json" <<JSON
{ "region": "$REGION", "echoStack": "$STACK", "echoHost": "$ECHO_HOST", "bucket": "$BUCKET",
  "bundleKey": "bundles/sample-api.bundle", "commit": "$COMMIT" }
JSON
echo "作った: $STACK。次は、推論のトークンを入れた端末で contain/ に入り、agentcore deploy を流す"
