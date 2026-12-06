#!/usr/bin/env bash
# 段階 2.5 の試しの資源を作る。1. sample-api のテスト用のテーブル、2. ビルド環境。
# 使い方: ./setup.sh <sample-api を clone した場所>
set -euo pipefail
APP_DIR=${1:?sample-api の場所を渡す}
REGION=ap-northeast-1
APP_STACK=gekko15-sample-api-test
PROBE_STACK=gekko15-build-test
REPO_URL=https://github.com/gekko-15/sample-api.git

aws cloudformation deploy --region "$REGION" --stack-name "$APP_STACK" \
  --template-file "$APP_DIR/infra/test-resources.yaml" --no-fail-on-empty-changeset
out() { aws cloudformation describe-stacks --region "$REGION" --stack-name "$1" \
  --query "Stacks[0].Outputs[?OutputKey=='$2'].OutputValue" --output text; }
TABLE_NAME=$(out "$APP_STACK" TableName)
TABLE_ARN=$(out "$APP_STACK" TableArn)

aws cloudformation deploy --region "$REGION" --stack-name "$PROBE_STACK" \
  --template-file "$(dirname "$0")/stack.yaml" --capabilities CAPABILITY_IAM --no-fail-on-empty-changeset \
  --parameter-overrides RepoUrl="$REPO_URL" TestTableName="$TABLE_NAME" TestTableArn="$TABLE_ARN"

# MCP サーバーが読む設定。資源の名前だけを置き、資格情報は置かない（git の対象外）
cat > "$(dirname "$0")/.probe.json" <<JSON
{ "region": "$REGION",
  "project": "$(out "$PROBE_STACK" ProjectName)",
  "bucket": "$(out "$PROBE_STACK" BucketName)",
  "logGroup": "$(out "$PROBE_STACK" LogGroupName)" }
JSON
echo "作った: $APP_STACK, $PROBE_STACK"
