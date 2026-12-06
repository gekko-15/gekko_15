#!/usr/bin/env bash
# 段階 4a の試しの資源を、すべて消す。持ち主が流す。消した後に、残っていないことを一覧で示す。
# 順番: 身元の資源（destroy.mjs）→ CLI のスタック → API キーの資格情報 → ロググループ → MCP の代わりのスタック
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
REGION=ap-northeast-1
CLI_STACK=AgentCore-gekko15boxid-default
CREDENTIAL=gekko15boxid_default_anthropic-subscription
ECHO_STACK=gekko15-s4a-echo

node "$HERE/destroy.mjs"

echo "- CLI のスタック $CLI_STACK を消す（KMS のキーは削除待ちに入る）"
aws cloudformation delete-stack --region "$REGION" --stack-name "$CLI_STACK"
aws cloudformation wait stack-delete-complete --region "$REGION" --stack-name "$CLI_STACK"

echo "- API キーの資格情報 $CREDENTIAL を消す（Secrets Manager の秘密は削除の予定に入る）"
aws bedrock-agentcore-control delete-api-key-credential-provider --region "$REGION" --name "$CREDENTIAL" || true

echo "- 残ったロググループを消す"
for prefix in /aws/bedrock-agentcore/runtimes/gekko15boxid /aws/codebuild/AgentCore-gekko15boxid /aws/lambda/AgentCore-gekko15boxid; do
  for g in $(aws logs describe-log-groups --region "$REGION" --log-group-name-prefix "$prefix" --query 'logGroups[].logGroupName' --output text); do
    aws logs delete-log-group --region "$REGION" --log-group-name "$g" && echo "  $g"
  done
done

echo "- MCP の代わりのスタック $ECHO_STACK を消す（バケットを空にしてから）"
BUCKET=$(aws cloudformation describe-stacks --region "$REGION" --stack-name "$ECHO_STACK" \
  --query "Stacks[0].Outputs[?OutputKey=='BucketName'].OutputValue" --output text 2>/dev/null || true)
[ -n "$BUCKET" ] && aws s3 rm --region "$REGION" "s3://$BUCKET" --recursive
aws cloudformation delete-stack --region "$REGION" --stack-name "$ECHO_STACK"
aws cloudformation wait stack-delete-complete --region "$REGION" --stack-name "$ECHO_STACK"

echo
echo "残り:"
aws cloudformation list-stacks --region "$REGION" --stack-status-filter CREATE_COMPLETE UPDATE_COMPLETE \
  --query "StackSummaries[?contains(StackName,'gekko15boxid') || StackName=='$ECHO_STACK'].StackName" --output text
aws bedrock-agentcore-control list-agent-runtimes --region "$REGION" \
  --query "agentRuntimes[?starts_with(agentRuntimeName,'gekko15boxid')].agentRuntimeName" --output text
echo "（何も出なければ、残っていない）"
