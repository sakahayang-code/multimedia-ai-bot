-- Migration 0009: Tabel Produk Digital & Pengiriman Berkas Otomatis
CREATE TABLE IF NOT EXISTS digital_products (
  id TEXT PRIMARY KEY,
  product_code TEXT UNIQUE NOT NULL,      -- Kode produk, e.g. 'PROSNAP'
  product_name TEXT NOT NULL,             -- Nama produk, e.g. 'PROSNAP SMART STUDIO'
  file_url TEXT,                          -- URL download berkas (Direct link, Google Drive, Dropbox, dll)
  file_name TEXT,                         -- Nama file saat dikirim (e.g. 'Prosnap_Smart_Studio.zip')
  mime_type TEXT,                         -- MIME type dokumen (e.g. 'application/zip', 'application/pdf')
  direct_send INTEGER DEFAULT 1,          -- 1 = kirim dokumen fisik via WA, 0 = kirim link download saja
  message_template TEXT,                  -- Petunjuk pemakaian / serial number / lisensi
  price INTEGER DEFAULT 0,                -- Harga default
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_dp_code ON digital_products(product_code);
CREATE INDEX IF NOT EXISTS idx_dp_name ON digital_products(product_name);
