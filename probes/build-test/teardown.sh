#!/usr/bin/env bash
# 段階 2.5 の試しの資源を消す。作った順の逆で消し、消えたことを確かめる。
set -euo pipefail
REGION=ap-northeast-1
APP_STACK=gekko15-sample-api-test
PROBE_STACK=gekko15-build-test

BUCKET=$(aws cloudformation describe-stacks --region "$REGION" --stack-name "$PROBE_STACK" \
  --query "Stacks[0].Outputs[?OutputKey=='BucketName'].OutputValue" --output text 2>/dev/null || true)
if [ -n "$BUCKET" ] && [ "$BUCKET" != "None" ]; then
  aws s3 rm --region "$REGION" "s3://$BUCKET" --recursive
fi
for S in "$PROBE_STACK" "$APP_STACK"; do
  aws cloudformation delete-stack --region "$REGION" --stack-name "$S"
  aws cloudformation wait stack-delete-complete --region "$REGION" --stack-name "$S"
  echo "消した: $S"
done
echo "残っているスタック（gekko15 で始まるもの）:"
aws cloudformation list-stacks --region "$REGION" \
  --stack-status-filter CREATE_COMPLETE UPDATE_COMPLETE DELETE_FAILED ROLLBACK_COMPLETE \
  --query "StackSummaries[?starts_with(StackName,'gekko15')].[StackName,StackStatus]" --output text
if [ -n "$BUCKET" ] && [ "$BUCKET" != "None" ]; then
  aws s3api head-bucket --bucket "$BUCKET" 2>/dev/null && echo "残っている: $BUCKET" || echo "バケットは消えた: $BUCKET"
fi
rm -f "$(dirname "$0")/.probe.json"
