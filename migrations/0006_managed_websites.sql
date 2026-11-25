-- Migration 0006: Fitur Kelola Akses Website AI (Web Intelligence)
CREATE TABLE IF NOT EXISTS managed_websites (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  login_url TEXT,
  username TEXT,
  password TEXT,
  auth_type TEXT NOT NULL DEFAULT 'form',
  auth_headers TEXT,
  auth_cookie TEXT,
  description TEXT NOT NULL DEFAULT '',
  cached_content TEXT NOT NULL DEFAULT '',
  cached_summary TEXT NOT NULL DEFAULT '',
  cached_at TEXT,
  allowed_users TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_managed_web_created ON managed_websites(created_at DESC);
