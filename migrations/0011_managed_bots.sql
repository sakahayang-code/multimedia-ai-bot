-- Migration 0011: Tabel untuk Pabrik Bot AI (Multi-Bot / Bot Factory)
CREATE TABLE IF NOT EXISTS managed_bots (
  id TEXT PRIMARY KEY,
  bot_token TEXT NOT NULL UNIQUE,
  bot_username TEXT,
  bot_title TEXT,
  owner_id TEXT,
  system_prompt TEXT,
  greeting_message TEXT,
  daily_quota INTEGER NOT NULL DEFAULT 30,
  custom_gemini_key TEXT,
  webhook_secret TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_managed_bots_owner ON managed_bots(owner_id);
CREATE INDEX IF NOT EXISTS idx_managed_bots_active ON managed_bots(is_active);
