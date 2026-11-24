-- Set administrator password to Muhdir@1200723476
INSERT INTO settings(key, value) VALUES ('admin_password', 'Muhdir@1200723476')
ON CONFLICT(key) DO UPDATE SET value='Muhdir@1200723476';
