#!/usr/bin/env bash
# デモの利用者 2 人を、ユーザープールに作る。持ち主が流す。メールアドレスは登録しない。
#   alice: 開発者とライブラリアン（起票、作業の提出、採用、マージとリリースの提出）
#   bob:   承認者（作業、マージ、リリースの承認）
# パスワードは画面に出さずに入力し、どこにも書かない。
set -euo pipefail
REGION=ap-northeast-1
POOL=$(aws cloudformation describe-stacks --region "$REGION" --stack-name Gekko15Core --query "Stacks[0].Outputs[?OutputKey=='UserPoolId'].OutputValue" --output text)
make_user() { # $1: 名前、$2...: グループ
  local name=$1; shift
  if ! aws cognito-idp admin-get-user --region "$REGION" --user-pool-id "$POOL" --username "$name" >/dev/null 2>&1; then
    aws cognito-idp admin-create-user --region "$REGION" --user-pool-id "$POOL" --username "$name" --message-action SUPPRESS >/dev/null
  fi
  read -r -s -p "$name のパスワード（8 文字以上、大小の英字、数字、記号）: " pw; echo
  # パスワードはコマンドの引数に載せず、標準入力の JSON で渡す
  PW="$pw" node -e 'process.stdout.write(JSON.stringify({UserPoolId:process.argv[1],Username:process.argv[2],Password:process.env.PW,Permanent:true}))' "$POOL" "$name" \
    | aws cognito-idp admin-set-user-password --region "$REGION" --cli-input-json file:///dev/stdin
  unset pw
  for g in "$@"; do aws cognito-idp admin-add-user-to-group --region "$REGION" --user-pool-id "$POOL" --username "$name" --group-name "$g"; done
  echo "$name: グループ $*"
}
make_user alice developer librarian
make_user bob approver
