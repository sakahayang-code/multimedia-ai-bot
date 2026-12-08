# AI Application Factory

## Status
Tahap pertama menyediakan blueprint planner, pemeriksaan kompatibilitas hosting, penyimpanan proyek, dan halaman admin. Tahap kedua menambahkan generator source code PHP/MySQL untuk target cPanel dengan allowlist path, batas ukuran, pemeriksaan fungsi berisiko, dan penyimpanan source di D1. Source code yang sudah lolos validasi dapat dikemas menjadi ZIP dan diunduh melalui halaman admin. Ini belum generator universal dan belum melakukan upload/deployment, pembelian hosting, perubahan DNS, atau migrasi database pelanggan.

## Admin
Buka /admin/application-factory dengan autentikasi admin yang sama.
- GET /admin/api/application-factory/catalog
- POST /admin/api/application-factory/plan
- GET /admin/api/application-factory/projects
- GET /admin/api/application-factory/projects/:id
- POST /admin/api/application-factory/projects/:id/build: generate source code (cPanel PHP/MySQL only)
- GET /admin/api/application-factory/projects/:id/build: retrieve generated source
- GET /admin/api/application-factory/projects/:id/package: download source as ZIP

Contoh body:
{
  "description": "Buat aplikasi PPDB sekolah dengan formulir, unggah dokumen, dashboard admin, seleksi, dan laporan.",
  "targetHosting": "rumahweb-cpanel",
  "hostingCapabilities": { "php": true, "mysql": true, "ssh": false, "nodejs": false, "phpVersion": "8.2" }
}

Jangan kirim kredensial hosting, token, atau API key. Hanya kapabilitas non-rahasia.

## Target hosting
- RumahWeb cPanel/shared hosting: prioritaskan PHP/MySQL atau static bila sesuai. Fitur aktual bergantung paket. Node.js, SSH, cron, ekstensi PHP, ukuran upload, dan batas resource tidak boleh diasumsikan.
- cPanel/Hostinger: kompatibilitas mengikuti fitur paket.
- VPS: runtime sesuai OS, RAM, akses SSH, firewall, dan konfigurasi.
- Cloudflare: Workers/Pages dengan D1/R2/Queues sesuai kebutuhan.

## Security
- Blueprint disimpan di D1; kredensial hosting tidak disimpan.
- Input dan keluaran Gemini diperlakukan sebagai data tidak tepercaya.
- Tahap ini tidak menjalankan shell, SSH, FTP, SFTP, API provider, upload, DNS, atau deployment.
- Build berikutnya harus memakai workspace terisolasi, lint/test/security scan, dan menghasilkan artefak.
- Deployment memerlukan adapter provider, least-privilege credentials, audit trail, dry-run, backup/rollback, dan persetujuan admin.
- Status "siap pakai" hanya setelah pengujian, pemeriksaan keamanan, dokumentasi, dan verifikasi deployment.

## Milestone berikutnya
1. Build engine dengan template terverifikasi dan AI code generation di workspace terisolasi.
2. Test engine: unit/integration, static analysis, dependency audit, secret scanning.
3. Improve package engine with release manifest, checksums, installation wizard, and ZIP integrity verification.
4. Deployment adapters: cPanel package, provider APIs bila tersedia, VPS SSH, Cloudflare.
5. Health checks, backup/rollback, dan update manager.
