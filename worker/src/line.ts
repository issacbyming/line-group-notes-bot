/**
 * line.ts — 跟 LINE 官方 API 有關的工具函式
 *
 * 這個檔案負責三件事：
 * 1. verifySignature：檢查 webhook 請求真的是 LINE 官方發來的（防止有人假冒）
 * 2. replyMessage：用「回覆」的方式送訊息（免費、不限額度，但只能在收到訊息後短時間內用一次）
 * 3. pushMessage：用「推播」的方式主動送訊息到群組（有每月額度限制，所以要節省使用）
 */

export interface LineMentionee {
  index: number;
  length: number;
  type: string;
  // isSelf === true 代表「這則訊息 @ 到機器人自己」
  isSelf?: boolean;
  userId?: string;
}

export interface LineTextMessage {
  id: string;
  type: string; // "text" | "sticker" | "image" | ...
  text?: string;
  mention?: {
    mentionees: LineMentionee[];
  };
}

export interface LineSource {
  type: string; // "group" | "user" | "room"
  groupId?: string;
  userId?: string;
}

export interface LineEvent {
  type: string; // "message" | "join" | ...
  replyToken?: string;
  source: LineSource;
  timestamp: number;
  message?: LineTextMessage;
}

export interface LineWebhookBody {
  destination: string;
  events: LineEvent[];
}

/**
 * 驗證 LINE webhook 簽章。
 *
 * LINE 每次呼叫我們的 webhook，都會在 header 帶一個 `x-line-signature`，
 * 它是「用 channel secret 對整包請求內容做 HMAC-SHA256，再轉成 base64」的結果。
 * 我們用同樣的方式自己算一次，兩者一致才代表這個請求真的是 LINE 發的，
 * 不是別人亂打我們的網址。
 *
 * Cloudflare Workers 沒有 Node.js 的 `crypto` 模組，所以這裡改用瀏覽器/Workers
 * 都支援的 Web Crypto API（`crypto.subtle`）。
 */
export async function verifySignature(
  channelSecret: string,
  body: string,
  signature: string | null
): Promise<boolean> {
  if (!signature) return false;

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(channelSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signatureBuffer = await crypto.subtle.sign("HMAC", key, encoder.encode(body));

  // 把算出來的 binary signature 轉成 base64 字串，跟 header 裡的比對
  const computedSignature = arrayBufferToBase64(signatureBuffer);

  return timingSafeEqual(computedSignature, signature);
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/** 用固定時間比對字串，避免 timing attack（雖然這裡風險不高，但養成習慣比較安全） */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}

/**
 * 機器人被 @ 時，立刻回覆的「收到」訊息。
 * 人設：稀飯派對的小管家——熱心、暖，愛張羅一桌飯，講話輕鬆但不裝可愛。
 * 對象是同事不是家人，所以親切但不撒嬌。
 * 用一個小池子隨機挑一句，讓每次的回覆不會一模一樣。
 */
const ACK_REPLIES = [
  "收到！我這就去把名單和大家帶的東西對一下 🍚",
  "好的～讓我看看鍋邊都聊了什麼，馬上整理",
  "收到收到，這就去更新報名表！",
  "了解！我去翻一下訊息，等等回來報告 📝",
  "好，我把這筆記起來～稍等一下下",
  "收到！給我一點時間，整理好馬上端上桌",
  "好嘞，這就去更新最新版名單 🍚",
  "收到！先讀一下大家說的，馬上回來",
];

export function pickAckReply(): string {
  return ACK_REPLIES[Math.floor(Math.random() * ACK_REPLIES.length)];
}

/**
 * 被 @ 但只是聊天/誇獎/打招呼時的回覆句池。
 * 同樣的人設，但不承諾「馬上整理」（因為對方根本沒有要它整理）。
 * 其中一兩句順帶提示用法，但不要每句都在教學，會很煩。
 */
const CASUAL_REPLIES = [
  "嘿嘿，謝謝～這鍋我會顧好的 🍚",
  "我在我在！要報名或說要帶什麼，隨時跟我說～",
  "謝謝誇獎，應該的啦！",
  "嘿！大家聊的我都有在聽喔",
  "哈哈謝謝～稀飯派對的事就交給我記",
  "找我嗎？想報名或加東西，直接講內容就可以囉",
  "在呢在呢！有新消息我晚上都會整理起來～",
  "有我在，不會讓大家餓到的 🍚",
];

export function pickCasualReply(): string {
  return CASUAL_REPLIES[Math.floor(Math.random() * CASUAL_REPLIES.length)];
}

/** 把訊息裡被 @ 到的名字（依 LINE 給的位置資訊）從文字中移除，留下真正說的話 */
export function stripMentions(text: string, mentionees?: LineMentionee[]): string {
  if (!mentionees || mentionees.length === 0) return text;
  // 由後往前刪，避免刪掉前面的字之後，後面的位置資訊跑掉
  const sorted = [...mentionees].sort((a, b) => b.index - a.index);
  let result = text;
  for (const m of sorted) {
    result = result.slice(0, m.index) + result.slice(m.index + m.length);
  }
  return result;
}

// 「這個人是在請機器人做事」的關鍵字，分三類：
//   ① 一般的更新/整理動作
//   ② 報名相關（要來、不來、改主意）——這是稀飯派對最主要的用途
//   ③ 攜帶物相關（我帶什麼、認領什麼）
//
// 這裡刻意收得寬鬆。line-mooncake-bot 的教訓：「該更新卻誤判成聊天」的代價
// （同事的報名石沉大海、當天人數算錯）遠高於「聊天誤判成更新」（多跑一次
// GitHub Actions，發現沒新東西就不推播、不花 LINE 額度）。所以寧可寬。
const UPDATE_KEYWORD_RE =
  /更新|整理|彙整|記錄|紀錄|記一下|加上|加進|加入|加到|加個|新增|補上|補一下|修改|改成|換成|寫進|清單|名單|菜單|統計/.source
  + "|" +
  /報名|參加|出席|報到|缺席|不能來|不能到|不會來|不去|不參加|無法|請假|取消|退出|算我|加一|我來|我要|我也|我可以|我不/.source
  + "|" +
  /我帶|要帶|帶的|帶了|會帶|認領|認養|負責|準備|分工|人數|幾個人|幾位/.source
  + "|" +
  /幫我|幫忙|幫\S{0,8}(加|帶|記|更|整|改|補|寫|排|訂|買|準備|負責|報名)/.source;
const UPDATE_RE = new RegExp(UPDATE_KEYWORD_RE);

// 台灣群組報名最常見的寫法：「+1」「＋1」「加1」「+2」。沒有動詞但意思很明確。
const PLUS_ONE_RE = /[+＋]\s*\d|加\s*[1１一二三兩３3]\s*(?:個|位|人|份)?/;
// 日期樣式（9/24、9月24日）：就算沒講「更新」，帶日期通常也是在報資訊
const DATE_HINT_RE = /\d{1,2}\s*[/月]\s*\d{1,2}/;

/**
 * 判斷一則 @機器人 的訊息是「要它更新報名表」還是「純聊天/誇獎」。
 *
 * 注意：這是關鍵字 heuristic，不是真正的語意理解（Worker 端沒有 AI 可用，
 * 我們的 Claude 只能在 GitHub Actions 裡跑）。猜錯的代價很低——
 * 誤判成聊天的訊息還是有存進資料庫，每天定時彙整一定會撿到它。
 */
export function classifyMentionIntent(
  text: string,
  mentionees?: LineMentionee[]
): "update" | "casual" {
  const content = stripMentions(text, mentionees);
  if (UPDATE_RE.test(content) || PLUS_ONE_RE.test(content) || DATE_HINT_RE.test(content)) {
    return "update";
  }
  return "casual";
}

/**
 * 用 replyToken 回覆訊息。
 * 這是「回覆」而不是「推播」，完全免費、不算在月推播額度裡，
 * 但只能在收到 webhook 事件之後的短時間內用一次（LINE 官方限制）。
 */
export async function replyMessage(
  channelAccessToken: string,
  replyToken: string,
  text: string
): Promise<Response> {
  return fetch("https://api.line.me/v2/bot/message/reply", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${channelAccessToken}`,
    },
    body: JSON.stringify({
      replyToken,
      messages: [{ type: "text", text }],
    }),
  });
}

/**
 * 主動推播訊息到指定群組（或使用者）。
 * 這個會消耗 LINE 官方帳號的每月免費推播額度，所以只在「真的有新內容」時才呼叫。
 */
export async function pushMessage(
  channelAccessToken: string,
  to: string,
  text: string
): Promise<Response> {
  return fetch("https://api.line.me/v2/bot/message/push", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${channelAccessToken}`,
    },
    body: JSON.stringify({
      to,
      messages: [{ type: "text", text }],
    }),
  });
}

/** 判斷一個 LINE 事件是不是「有人在群組裡 @機器人」 */
export function isBotMentioned(event: LineEvent): boolean {
  if (event.type !== "message") return false;
  if (!event.message || event.message.type !== "text") return false;
  const mentionees = event.message.mention?.mentionees;
  if (!mentionees || mentionees.length === 0) return false;
  return mentionees.some((m) => m.isSelf === true);
}

/**
 * 向 LINE 詢問「某個群組成員的暱稱」。
 *
 * webhook 的 payload 只帶 userId 不帶暱稱，但稀飯派對的名單非常需要知道
 * 「這句『+1』是誰講的」，所以額外呼叫這支 API 把暱稱補回來。
 *
 * 這支 API 有可能失敗（對方封鎖了官方帳號、已離開群組、LINE 端限流…），
 * 失敗時回傳 null，呼叫端就退回用 userId，不要讓整個 webhook 因此掛掉——
 * 少一個暱稱只是 Claude 整理時認不出人，訊息本身照樣有存下來。
 */
export async function fetchGroupMemberName(
  channelAccessToken: string,
  groupId: string,
  userId: string
): Promise<string | null> {
  try {
    const res = await fetch(
      `https://api.line.me/v2/bot/group/${encodeURIComponent(groupId)}/member/${encodeURIComponent(userId)}`,
      { headers: { Authorization: `Bearer ${channelAccessToken}` } }
    );
    if (!res.ok) {
      console.warn(`取得群組成員暱稱失敗：HTTP ${res.status}`);
      return null;
    }
    const profile = (await res.json()) as { displayName?: string };
    const name = profile.displayName?.trim();
    return name || null;
  } catch (err) {
    console.warn("取得群組成員暱稱時發生錯誤：", err);
    return null;
  }
}
