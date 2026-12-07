/**
 * index.ts — Worker 主入口
 *
 * 這支程式是整個專案的「總機」，負責接收所有外部請求並分派給對應的處理邏輯。
 * 因為只有 4 條路由，這裡不使用額外的路由框架（如 Hono），
 * 直接用一個 fetch handler + if/else 判斷路徑，減少依賴、方便閱讀。
 *
 * 路由列表：
 * - POST   /webhook                    ← LINE 官方伺服器呼叫，群組有新訊息時觸發
 * - GET    /internal/messages          ← GitHub Actions 拉取新訊息用（需要 secret）
 * - PUT    /internal/page              ← GitHub Actions 上傳整理好的報名表網頁用（需要 secret）
 * - GET    /note/:secretPath           ← 同事打開這個網址看報名表網頁（免登入，用亂數路徑當簡易保護）
 */

import {
  verifySignature,
  replyMessage,
  isBotMentioned,
  pickAckReply,
  pickCasualReply,
  classifyMentionIntent,
  fetchGroupMemberName,
  LineWebhookBody,
} from "./line";
import { triggerRepositoryDispatch } from "./github";
import {
  saveMessage,
  getMessagesSince,
  savePage,
  getPage,
  getMemberName,
  saveMemberName,
} from "./db";

export interface Env {
  // D1 資料庫 binding（在 wrangler.toml 裡設定名稱對應到哪個 D1 資料庫）
  DB: D1Database;

  // LINE 官方帳號設定
  LINE_CHANNEL_SECRET: string;
  LINE_CHANNEL_ACCESS_TOKEN: string;

  // 給 GitHub Actions 拉資料 / 傳資料回來時，用來驗證身分的密碼
  INTERNAL_SECRET: string;

  // 報名表網頁的「亂數路徑」，例如 /note/x7f9k2q... ，猜不到就進不去
  NOTE_SECRET_PATH: string;

  // 觸發 GitHub Actions 用的設定
  GITHUB_DISPATCH_TOKEN: string;
  GITHUB_OWNER: string;
  GITHUB_REPO: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    try {
      if (request.method === "POST" && pathname === "/webhook") {
        return await handleWebhook(request, env);
      }

      if (request.method === "GET" && pathname === "/internal/messages") {
        return await handleGetMessages(request, env);
      }

      if (request.method === "PUT" && pathname === "/internal/page") {
        return await handlePutPage(request, env);
      }

      if (request.method === "GET" && pathname.startsWith("/note/")) {
        const secretPath = pathname.slice("/note/".length);
        return await handleGetNote(secretPath, env);
      }

      return new Response("Not Found", { status: 404 });
    } catch (err) {
      // 任何未預期的錯誤都回 500，並在 log 留下訊息方便之後用 `wrangler tail` 除錯
      console.error("Unhandled error:", err);
      return new Response("Internal Server Error", { status: 500 });
    }
  },
};

/**
 * 處理 LINE webhook 進來的請求。
 * 步驟：
 * 1. 驗證簽章，確認真的是 LINE 官方發的
 * 2. 把每一則文字訊息存進 D1
 * 3. 如果訊息裡 @ 到機器人自己，就立刻回覆「收到，整理中」，並觸發 GitHub Actions 去整理
 */
async function handleWebhook(request: Request, env: Env): Promise<Response> {
  const bodyText = await request.text();
  const signature = request.headers.get("x-line-signature");

  const valid = await verifySignature(env.LINE_CHANNEL_SECRET, bodyText, signature);
  if (!valid) {
    // 簽章不對，可能是有人假冒 LINE 打我們的網址，直接拒絕
    return new Response("Invalid signature", { status: 401 });
  }

  const body = JSON.parse(bodyText) as LineWebhookBody;

  for (const event of body.events) {
    // 只處理群組裡的文字訊息，其他類型（貼圖、圖片、加入群組通知...）先略過
    if (event.type === "message" && event.message?.type === "text" && event.source.groupId) {
      const userId = event.source.userId ?? "unknown";

      await saveMessage(env.DB, {
        group_id: event.source.groupId,
        user_id: userId,
        display_name: await resolveDisplayName(env, event.source.groupId, userId),
        text: event.message.text ?? "",
        created_at: new Date(event.timestamp).toISOString(),
        line_message_id: event.message.id,
      });

      if (isBotMentioned(event) && event.replyToken) {
        // 先猜對方是「要它更新報名表」還是「純聊天/誇獎」——
        // 只是關鍵字判斷（Worker 端沒有 AI 可用），猜錯也沒關係，
        // 因為訊息上面已經存進資料庫了，每天 22:00 的定時彙整一定會撿到。
        const intent = classifyMentionIntent(
          event.message.text ?? "",
          event.message.mention?.mentionees
        );

        if (intent === "update") {
          // 立刻回覆，讓大家知道機器人有收到，不用等（隨機挑一句，不要每次都一樣）
          await replyMessage(env.LINE_CHANNEL_ACCESS_TOKEN, event.replyToken, pickAckReply());

          // 觸發 GitHub Actions 去真正整理訊息、更新報名表
          await triggerRepositoryDispatch({
            owner: env.GITHUB_OWNER,
            repo: env.GITHUB_REPO,
            token: env.GITHUB_DISPATCH_TOKEN,
            eventType: "line-mention",
            clientPayload: {
              groupId: event.source.groupId,
              triggeredAt: new Date().toISOString(),
            },
          });
        } else {
          // 純聊天/誇獎：回應語氣不同，也不觸發整理流程（省 GitHub Actions 額度）
          await replyMessage(env.LINE_CHANNEL_ACCESS_TOKEN, event.replyToken, pickCasualReply());
        }
      }
    }
  }

  // LINE 官方只要求收到 200 就好，內容不重要
  return new Response("OK", { status: 200 });
}

/**
 * 把 userId 換成看得懂的 LINE 暱稱。
 *
 * 為什麼要這麼麻煩：LINE webhook 只給 userId，不給暱稱。在同事群裡很多人
 * 就回一句「+1」或「我帶皮蛋」，沒有暱稱的話 Claude 整理名單時根本認不出是誰。
 *
 * 流程是「先查快取，查不到才問 LINE，問到了存回快取」，所以同一個人
 * 只會真的跟 LINE 要一次。任何一步失敗都退回用 userId——名單少一個名字
 * 總比整個 webhook 掛掉好，而且訊息本身一定有存下來。
 */
async function resolveDisplayName(
  env: Env,
  groupId: string,
  userId: string
): Promise<string> {
  if (userId === "unknown") return userId;

  try {
    const cached = await getMemberName(env.DB, groupId, userId);
    if (cached) return cached;

    const name = await fetchGroupMemberName(
      env.LINE_CHANNEL_ACCESS_TOKEN,
      groupId,
      userId
    );
    if (!name) return userId;

    await saveMemberName(env.DB, groupId, userId, name);
    return name;
  } catch (err) {
    console.warn("解析發話者暱稱失敗，改用 userId：", err);
    return userId;
  }
}

/**
 * 給 GitHub Actions 拉取新訊息用。
 * 例：GET /internal/messages?since=2026-09-01T00:00:00.000Z&secret=xxxx
 */
async function handleGetMessages(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const secret = url.searchParams.get("secret");

  if (!secret || secret !== env.INTERNAL_SECRET) {
    return new Response("Unauthorized", { status: 401 });
  }

  const since = url.searchParams.get("since");
  if (!since) {
    return new Response(JSON.stringify({ error: "missing 'since' query parameter" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const messages = await getMessagesSince(env.DB, since);

  return new Response(JSON.stringify({ messages }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * 給 GitHub Actions 上傳整理好的報名表網頁 HTML 用。
 * 例：PUT /internal/page?secret=xxxx   body: 完整的 HTML 內容
 */
async function handlePutPage(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const secret = url.searchParams.get("secret");

  if (!secret || secret !== env.INTERNAL_SECRET) {
    return new Response("Unauthorized", { status: 401 });
  }

  const html = await request.text();
  if (!html) {
    return new Response(JSON.stringify({ error: "empty body" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  await savePage(env.DB, html);

  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * 同事打開報名表網頁的入口。
 * 用「猜不到的亂數路徑」當簡易保護（不是帳號登入，但足以擋掉隨機亂逛的人）。
 *
 * 安全考量：不管是「路徑對但頁面還沒有內容」還是「路徑根本不對」，
 * 一律回 404，不要讓外人能從錯誤訊息分辨出「這條路徑存在，只是密碼打錯」。
 */
async function handleGetNote(secretPath: string, env: Env): Promise<Response> {
  if (!secretPath || secretPath !== env.NOTE_SECRET_PATH) {
    return new Response("Not Found", { status: 404 });
  }

  const html = await getPage(env.DB);
  if (!html) {
    // 路徑正確，但還沒有任何整理結果，一樣回 404，不洩漏「路徑其實是對的」
    return new Response("Not Found", { status: 404 });
  }

  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}
