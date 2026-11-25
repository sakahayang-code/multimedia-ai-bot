-- Migration 0008: Tabel Transaksi & Pembayaran DOKU
CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  invoice_number TEXT UNIQUE NOT NULL,
  user_id TEXT NOT NULL,
  platform TEXT NOT NULL, -- 'whatsapp' | 'telegram'
  customer_name TEXT,
  customer_phone TEXT,
  amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING', -- 'PENDING', 'SUCCESS', 'FAILED', 'EXPIRED'
  transaction_type TEXT NOT NULL DEFAULT 'CATALOG_ORDER', -- 'CATALOG_ORDER', 'QUOTA', 'INVOICE', 'PRODUCT'
  items_json TEXT,
  payment_url TEXT,
  doku_payment_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_trans_invoice ON transactions(invoice_number);
CREATE INDEX IF NOT EXISTS idx_trans_user ON transactions(user_id, platform);
CREATE INDEX IF NOT EXISTS idx_trans_status ON transactions(status);
