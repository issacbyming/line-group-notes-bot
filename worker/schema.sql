-- schema.sql — Cloudflare D1 資料庫結構
--
-- 之後部署時用這個指令建立資料表（需要先 wrangler login 並建立 D1 資料庫）：
--   wrangler d1 execute <你的DB名稱> --file=./schema.sql
--
-- messages：存群組裡的每一則文字訊息
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL, -- ISO8601 格式時間字串，例如 2026-09-07T12:30:00.000Z
  line_message_id TEXT NOT NULL
);

-- 依時間查詢訊息時會用到，先建索引加速
CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages (created_at);
CREATE INDEX IF NOT EXISTS idx_messages_group_id ON messages (group_id);

-- pages：存目前「最新版」的報名表網頁 HTML
-- 這張表固定只會有一筆資料，id 永遠是 'current'，每次整理完就覆蓋掉舊內容
CREATE TABLE IF NOT EXISTS pages (
  id TEXT PRIMARY KEY, -- 固定值 'current'
  html TEXT NOT NULL,
  updated_at TEXT NOT NULL -- ISO8601 格式時間字串
);
-- members：群組成員的 LINE 暱稱快取
--
-- 為什麼需要這張表：LINE webhook 送過來的訊息「只有 userId，沒有暱稱」。
-- 在家庭群組裡這還好（家人會在訊息裡自己講名字），但稀飯派對是同事群，
-- 常常有人只回一句「+1」或「我帶皮蛋」——沒有暱稱的話，Claude 根本不知道
-- 這是誰報名、誰要帶東西，名單就會整個失準。
--
-- 所以 Worker 收到訊息時會呼叫 LINE 的「取得群組成員資料」API 把暱稱抓回來。
-- 那個 API 有頻率限制、也可能失敗，所以查到的結果存在這張表當快取，
-- 同一個人只會查第一次，之後直接讀這裡。
CREATE TABLE IF NOT EXISTS members (
  group_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  updated_at TEXT NOT NULL, -- ISO8601 格式時間字串
  PRIMARY KEY (group_id, user_id)
);
