#!/usr/bin/env bash
#
# setup_line_secrets.sh — 把 .env 裡的 LINE 密鑰一次設定到 Worker 和 GitHub Actions
#
# 用法：
#   1. 先在 LINE Developers 後台建好 Messaging API channel
#   2. 把 Channel secret / Channel access token 填進專案根目錄的 .env
#   3. 在專案根目錄執行：bash scripts/setup_line_secrets.sh
#
# LINE_GROUP_ID 要等機器人被加進群組、群組裡有人講過話之後才查得到，
# 所以這支腳本可以跑第二次（只補 LINE_GROUP_ID），已經設過的會直接覆蓋。
#
# 刻意不用 `set -e`：某一個 secret 設定失敗時，希望其他的照樣設完再一起回報，
# 而不是中途整支腳本停掉、留下設一半的狀態。

cd "$(dirname "$0")/.." || exit 1

if [ ! -f .env ]; then
  echo "❌ 找不到 .env，請先建立並填入 LINE 的密鑰"
  exit 1
fi

set -a
# shellcheck disable=SC1091
. ./.env
set +a

failed=0

# 這些要設進 Cloudflare Worker（webhook 簽章驗證、呼叫 reply/push API 用）
worker_secrets=(LINE_CHANNEL_SECRET LINE_CHANNEL_ACCESS_TOKEN)
# 這些要設進 GitHub Actions（整理完之後發群組通知用）
actions_secrets=(LINE_CHANNEL_ACCESS_TOKEN LINE_GROUP_ID)

echo "── 設定 Cloudflare Worker 的密鑰 ──"
for name in "${worker_secrets[@]}"; do
  value="${!name}"
  if [ -z "$value" ]; then
    echo "⏭  $name（.env 裡還是空的，跳過）"
    continue
  fi
  if printf '%s' "$value" | (cd worker && npx wrangler secret put "$name" >/dev/null 2>&1); then
    echo "✅ $name"
  else
    echo "❌ $name 設定失敗"
    failed=1
  fi
done

echo
echo "── 設定 GitHub Actions 的密鑰 ──"
for name in "${actions_secrets[@]}"; do
  value="${!name}"
  if [ -z "$value" ]; then
    echo "⏭  $name（.env 裡還是空的，跳過）"
    continue
  fi
  if printf '%s' "$value" | gh secret set "$name" >/dev/null 2>&1; then
    echo "✅ $name"
  else
    echo "❌ $name 設定失敗"
    failed=1
  fi
done

echo
if [ "$failed" -eq 0 ]; then
  echo "全部設定完成。"
else
  echo "有項目設定失敗，請看上面的訊息。"
fi

echo
echo "下一步："
echo "  1. 到 LINE Developers 後台把 webhook URL 設成："
echo "     ${WORKER_BASE_URL:-<你的 Worker 網址>}/webhook"
echo "  2. 把機器人加進你的群組，在群組裡隨便講一句話"
echo "  3. 用這個指令查出群組 ID，填回 .env 的 LINE_GROUP_ID，再跑一次這支腳本："
echo "     bash scripts/find_group_id.sh"

exit "$failed"
