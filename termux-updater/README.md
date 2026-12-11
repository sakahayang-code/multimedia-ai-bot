# Termux System Auto-Updater

Memperbarui seluruh source code dalam checkout repository dari branch `main` setiap 5 menit.

## Instalasi satu kali

Dari root repository, jalankan:

```bash
bash termux-updater/install.sh
```

Pasang aplikasi Termux:Boot dari sumber yang sama agar layanan runit kembali aktif setelah Android reboot.

## Pengamanan

- Hanya remote resmi dan branch `main`; hanya fast-forward.
- Update dibatalkan jika working tree memiliki perubahan lokal.
- Update ditunda selama Auto Clipper aktif.
- Dependency Gateway/Local Agent/Python dipasang ulang hanya ketika manifest berubah.
- Sintaks Gateway, Local Agent, dan Auto Clipper diperiksa.
- Rollback source dilakukan jika pemasangan dependency atau pemeriksaan sintaks gagal.
- Hanya service aplikasi yang dikelola runit dan namanya mengandung `bot`, `gateway`, `clipper`, `cctv`, atau `agent` yang direstart. Proses manual tidak dibunuh.
- File konfigurasi dan token di luar repository tidak disentuh.

## Status

```bash
sv status multimedia-ai-updater
tail -n 80 ~/.local/state/multimedia-ai-bot/auto-update.log
```

Source code semua komponen yang berada di checkout ikut diperbarui. Agar proses aplikasi juga restart otomatis, jalankan aplikasi tersebut sebagai service Termux:Services/runit. Proses yang dijalankan manual tidak dihentikan paksa.
