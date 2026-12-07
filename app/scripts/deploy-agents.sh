#!/usr/bin/env bash
# gekko のエージェントのスタック（Gekko15Agents）をデプロイする。持ち主が流す。
# 先に、中核のスタックと、推論のトークンの資格情報（scripts/put-inference-token.mjs）が要る。
# イメージは CodeBuild（ARM）で作るので、初回は 10 分ほどかかる。
set -euo pipefail
cd "$(dirname "$0")/.."
REGION=ap-northeast-1
aws sts get-caller-identity --query Arn --output text >/dev/null || { echo "AWS の資格情報がない。aws sso login を流す" >&2; exit 1; }
aws cloudformation describe-stacks --region "$REGION" --stack-name Gekko15Core --query 'Stacks[0].StackStatus' --output text >/dev/null \
  || { echo "中核のスタック Gekko15Core がない。先に scripts/deploy-core.sh を流す" >&2; exit 1; }
aws bedrock-agentcore-control get-api-key-credential-provider --region "$REGION" --name gekko15-anthropic --query name --output text >/dev/null \
  || { echo "推論のトークンの資格情報がない。先に scripts/put-inference-token.mjs を流す" >&2; exit 1; }
npm ci --no-audit --no-fund
# IAM の変更は一覧が出て、承認を求められる。中身を見てから y を押す
npx cdk deploy Gekko15Agents
