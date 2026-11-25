-- Migration 0010: Kolom Penyimpanan Berkas Internal untuk Produk Digital
ALTER TABLE digital_products ADD COLUMN file_id TEXT;
ALTER TABLE digital_products ADD COLUMN file_size INTEGER DEFAULT 0;
ALTER TABLE digital_products ADD COLUMN file_data BLOB;
