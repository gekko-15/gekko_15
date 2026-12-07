#!/usr/bin/env bash
# gekko の中核のスタック（Gekko15Core）をデプロイする。持ち主が流す。
# 対象のアプリのテスト用のテーブルは、段階 2.5 のスタック gekko15-sample-api-test から引く。
set -euo pipefail
cd "$(dirname "$0")/.."
REGION=ap-northeast-1
aws sts get-caller-identity --query Arn --output text >/dev/null || { echo "AWS の資格情報がない。aws sso login を流す" >&2; exit 1; }
TT=$(aws cloudformation describe-stacks --region "$REGION" --stack-name gekko15-sample-api-test \
  --query "Stacks[0].Outputs[?OutputKey=='TableName'].OutputValue" --output text)
npm ci --no-audit --no-fund
npm run build:runner
# IAM の変更は一覧が出て、承認を求められる。中身を見てから y を押す
npx cdk deploy Gekko15Core -c testTableName="$TT"
