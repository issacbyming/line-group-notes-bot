#!/usr/bin/env bash
#
# find_group_id.sh — 從 D1 資料庫查出機器人待過哪些群組的 ID
#
# LINE 後台不會直接告訴你群組 ID，要等機器人被加進群組、群組裡有人講過話，
# 那則訊息的 group_id 才會被 Worker 存進 D1。這支腳本就是去把它撈出來。
#
# 用法（在專案根目錄執行）：
#   bash scripts/find_group_id.sh

cd "$(dirname "$0")/../worker" || exit 1

echo "查詢機器人待過的群組（依最近發言時間排序）…"
echo

npx wrangler d1 execute line-congee-party-bot-db --remote --command \
  "SELECT group_id, COUNT(*) AS 訊息數, MAX(created_at) AS 最近發言 \
   FROM messages GROUP BY group_id ORDER BY 最近發言 DESC;"

echo
echo "把上面的 group_id 填進專案根目錄 .env 的 LINE_GROUP_ID，"
echo "然後執行：bash scripts/setup_line_secrets.sh"
