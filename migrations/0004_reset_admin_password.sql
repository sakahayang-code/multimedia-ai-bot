-- Reset admin password in settings to 'admin123' to guarantee administrator access
INSERT INTO settings(key, value) VALUES ('admin_password', 'admin123')
ON CONFLICT(key) DO UPDATE SET value='admin123';
