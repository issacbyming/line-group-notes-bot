#!/usr/bin/env python3
"""
push_line.py — 用 LINE 官方帳號的「推播 API」發一則訊息到一個或多個群組

注意：這支腳本會消耗 LINE 官方帳號的每月免費推播額度（按「收到的人數」算：推到 12 人的群組就扣 12 則），
所以只應該在「真的有新內容要通知」的時候才呼叫，不要每次都跑。

需要的環境變數：
    LINE_CHANNEL_ACCESS_TOKEN — LINE Developers 後台的 Channel access token
    LINE_TARGET_GROUP_IDS     — 要推播到的群組 ID，多個用逗號隔開（優先使用）
    LINE_GROUP_ID             — 預設群組 ID；LINE_TARGET_GROUP_IDS 沒給或是空的時候退回用這個

用法：
    # 方法一：訊息內容當參數傳入
    python3 push_line.py "🍚 報名表更新囉！"

    # 方法二：訊息內容從 stdin 讀入
    echo "🍚 報名表更新囉！" | python3 push_line.py
"""

import os
import sys

import requests

LINE_PUSH_API_URL = "https://api.line.me/v2/bot/message/push"


def get_message_text() -> str:
    # 優先用命令列參數；沒有的話就從 stdin 讀
    if len(sys.argv) > 1:
        return sys.argv[1]

    stdin_text = sys.stdin.read().strip()
    if stdin_text:
        return stdin_text

    print("錯誤：沒有提供訊息內容（可用參數或 stdin 傳入）", file=sys.stderr)
    sys.exit(1)


def resolve_target_group_ids(env) -> list[str]:
    """決定要推播到哪些群組：優先用 LINE_TARGET_GROUP_IDS（逗號分隔），
    空的話退回 LINE_GROUP_ID。會去掉空白與重複、保持原本順序。"""
    ids: list[str] = []
    for part in (env.get("LINE_TARGET_GROUP_IDS") or "").split(","):
        gid = part.strip()
        if gid and gid not in ids:
            ids.append(gid)

    if not ids:
        fallback = (env.get("LINE_GROUP_ID") or "").strip()
        if fallback:
            ids.append(fallback)

    return ids


def short_id(group_id: str) -> str:
    # log 裡不印完整群組 ID，只留尾巴幾碼夠辨認就好
    return f"…{group_id[-6:]}"


def bot_left_group(channel_access_token: str, group_id: str) -> bool:
    """機器人是不是已經不在這個群組了？

    活動結束後常常有人把機器人踢出群組，或整個群組被刪掉。這時候推播會拿到
    一個很籠統的 `HTTP 400 Failed to send messages`，光看它分不出是「被踢了」
    還是「真的壞了」。查一下群組人數就知道：404 就是已經不在裡面了。

    查詢本身失敗時回傳 False（當作「還在」），讓呼叫端照原本的方式報錯——
    寧可誤報一次，也不要把真正的故障誤判成「反正已經退群了」而靜靜吞掉。
    """
    try:
        res = requests.get(
            f"https://api.line.me/v2/bot/group/{group_id}/members/count",
            headers={"Authorization": f"Bearer {channel_access_token}"},
            timeout=15,
        )
    except requests.RequestException:
        return False
    return res.status_code == 404


def push_to_group(channel_access_token: str, group_id: str, message_text: str) -> str:
    """推播到一個群組。回傳 "ok"／"gone"（已不在群組）／"failed"。"""
    response = requests.post(
        LINE_PUSH_API_URL,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {channel_access_token}",
        },
        json={
            "to": group_id,
            "messages": [{"type": "text", "text": message_text}],
        },
        timeout=15,
    )

    if response.status_code == 200:
        print(f"已推播到群組 {short_id(group_id)}")
        return "ok"

    if bot_left_group(channel_access_token, group_id):
        print(f"機器人已經不在群組 {short_id(group_id)} 裡了，略過這個群組")
        return "gone"

    print(
        f"推播到群組 {short_id(group_id)} 失敗：HTTP {response.status_code} — {response.text}",
        file=sys.stderr,
    )
    return "failed"


def main() -> None:
    channel_access_token = os.environ.get("LINE_CHANNEL_ACCESS_TOKEN")
    if not channel_access_token:
        print("錯誤：缺少環境變數 LINE_CHANNEL_ACCESS_TOKEN", file=sys.stderr)
        sys.exit(1)

    group_ids = resolve_target_group_ids(os.environ)
    if not group_ids:
        print("錯誤：缺少環境變數 LINE_TARGET_GROUP_IDS 或 LINE_GROUP_ID", file=sys.stderr)
        sys.exit(1)

    message_text = get_message_text()

    # 一個群組失敗不影響其他群組照樣送出；全部送完再一起回報結果
    results = {gid: push_to_group(channel_access_token, gid, message_text) for gid in group_ids}

    gone = [g for g, r in results.items() if r == "gone"]
    failed = [g for g, r in results.items() if r == "failed"]

    if gone:
        # 「機器人被踢出群組」不算故障，是活動結束後的正常結局。
        # 如果因此讓整個 GitHub Actions 失敗，排程會每天寄一封錯誤信給維護的人，
        # 而且因為流程中斷，state/last_sync.txt 不會前進，隔天又重跑一次同樣的失敗。
        print(f"（有 {len(gone)} 個群組已經沒有機器人了，如果所有群組都是這樣，可以考慮關掉排程）")

    if failed:
        print(f"有 {len(failed)} 個群組推播失敗（共 {len(group_ids)} 個）", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
