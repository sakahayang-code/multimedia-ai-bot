-- Batalkan transaksi testing yang keliru dan hapus log verifikasi yang tidak valid
UPDATE transactions 
SET status = 'CANCELLED', updated_at = datetime('now') 
WHERE invoice_number = 'INV-DANA-698123-6Y8T';

DELETE FROM receipt_verifications 
WHERE invoice_number = 'INV-DANA-698123-6Y8T' OR reference_id = '046907860821152';

DELETE FROM settings 
WHERE key LIKE 'user_extra_quota_%085318766057%';
