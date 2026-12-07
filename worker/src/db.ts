/**
 * db.ts — Cloudflare D1 資料庫存取函式
 *
 * D1 是 Cloudflare 提供的 SQLite 資料庫服務，直接在 Worker 裡用 SQL 存取。
 * 這裡把所有跟資料庫有關的操作集中寫在這個檔案，
 * index.ts 只要呼叫這些函式，不用自己組 SQL 字串。
 */

export interface MessageRow {
  id: number;
  group_id: string;
  user_id: string;
  display_name: string;
  text: string;
  created_at: string; // ISO8601
  line_message_id: string;
}

export interface NewMessage {
  group_id: string;
  user_id: string;
  display_name: string;
  text: string;
  created_at: string; // ISO8601
  line_message_id: string;
}

/** 把一則新訊息存進 messages 表 */
export async function saveMessage(db: D1Database, msg: NewMessage): Promise<void> {
  await db
    .prepare(
      `INSERT INTO messages (group_id, user_id, display_name, text, created_at, line_message_id)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`
    )
    .bind(
      msg.group_id,
      msg.user_id,
      msg.display_name,
      msg.text,
      msg.created_at,
      msg.line_message_id
    )
    .run();
}

/**
 * 查詢「某個時間點之後」的所有訊息，依時間由舊到新排序。
 * 給 GitHub Actions 拉取新訊息時用。
 */
export async function getMessagesSince(
  db: D1Database,
  since: string
): Promise<MessageRow[]> {
  const result = await db
    .prepare(
      `SELECT id, group_id, user_id, display_name, text, created_at, line_message_id
       FROM messages
       WHERE created_at > ?1
       ORDER BY created_at ASC`
    )
    .bind(since)
    .all<MessageRow>();

  return result.results ?? [];
}

/**
 * 存（覆蓋）目前最新的報名表網頁 HTML。
 * pages 表固定只有一筆資料，id 永遠是 'current'，用 UPSERT 覆蓋舊內容。
 */
export async function savePage(db: D1Database, html: string): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO pages (id, html, updated_at)
       VALUES ('current', ?1, ?2)
       ON CONFLICT(id) DO UPDATE SET html = excluded.html, updated_at = excluded.updated_at`
    )
    .bind(html, now)
    .run();
}

/** 取得目前存的報名表網頁 HTML，若還沒有任何內容則回傳 null */
export async function getPage(db: D1Database): Promise<string | null> {
  const row = await db
    .prepare(`SELECT html FROM pages WHERE id = 'current'`)
    .first<{ html: string }>();

  return row?.html ?? null;
}

/**
 * 從快取取得某個群組成員的 LINE 暱稱；沒查過的人回傳 null。
 *
 * LINE webhook 不會附上發話者的暱稱，只給 userId。這張快取表讓我們
 * 「同一個人只跟 LINE 要一次暱稱」，之後都直接讀資料庫。
 */
export async function getMemberName(
  db: D1Database,
  groupId: string,
  userId: string
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT display_name FROM members WHERE group_id = ?1 AND user_id = ?2`
    )
    .bind(groupId, userId)
    .first<{ display_name: string }>();

  return row?.display_name ?? null;
}

/** 把查到的暱稱寫進快取（同一個人再查到不同暱稱時覆蓋，因為對方可能改了暱稱）。 */
export async function saveMemberName(
  db: D1Database,
  groupId: string,
  userId: string,
  displayName: string
): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO members (group_id, user_id, display_name, updated_at)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(group_id, user_id) DO UPDATE SET
         display_name = excluded.display_name,
         updated_at = excluded.updated_at`
    )
    .bind(groupId, userId, displayName, now)
    .run();
}
