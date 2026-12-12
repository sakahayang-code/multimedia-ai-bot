# AI Auto Clipper (Telegram + Termux)

Fitur ini menambahkan perintah /clip dengan mesin rendering di Android/Termux. Worker mengambil antrean dari Cloudflare Worker; unduhan, analisis audio Gemini, dan rendering FFmpeg berjalan di HP.

## Instalasi otomatis (disarankan)

Gunakan Termux dari F-Droid atau GitHub. Karena repository ini privat, autentikasi GitHub diperlukan saat clone pertama. Jangan menaruh Personal Access Token di URL, file skrip, atau chat.

~~~bash
pkg update -y
pkg install git -y
git clone https://github.com/sakahayang-code/multimedia-ai-bot.git
cd multimedia-ai-bot/termux-auto-clipper
bash install.sh
~~~

Saat Git meminta autentikasi untuk repository privat, masukkan username GitHub dan gunakan Personal Access Token dengan akses baca repository sebagai password. Jangan bagikan token tersebut. Jika repository sudah ada di HP, cukup jalankan bash install.sh dari folder worker.

Installer akan:
- Memasang Python, FFmpeg, FFprobe, Git, curl, Deno (runtime JavaScript), yt-dlp, dan solver YouTube `yt-dlp-ejs`.
- Meminta URL Worker Cloudflare, CLIPPER_AGENT_TOKEN, GEMINI_API_KEY, dan TELEGRAM_BOT_TOKEN secara interaktif (token tidak ditampilkan saat diketik).
- Menyimpan konfigurasi hanya di ~/.config/multimedia-ai-bot/clipper.env dengan izin direktori 700 dan file 600.
- Membuat perintah lokal untuk diagnostik dan menjalankan worker.

## Diagnostik dan menjalankan worker

Jalankan pemeriksaan kapan saja:

~~~bash
bash ~/multimedia-ai-bot/termux-auto-clipper/diagnose.sh
~~~

Jalankan worker:

~~~bash
bash ~/multimedia-ai-bot/termux-auto-clipper/run.sh
~~~

Diagnostik memeriksa binary lokal, variabel konfigurasi, konektivitas dan autentikasi Worker (tanpa mengambil job), Telegram Bot API melalui getMe, serta akses Gemini API dan daftar model. Probe Worker memakai rute agent yang tidak dikenal; kode saat ini memastikan autentikasi dan binding D1 sebelum mengembalikan 404, sehingga pemeriksaan ini tidak mengklaim atau mengambil pekerjaan antrean.

## Konfigurasi manual (opsional)

~~~bash
pkg update -y
pkg install python ffmpeg git curl deno -y
python -m pip install --upgrade "yt-dlp[default]"
~~~

Atur variabel lingkungan pada sesi shell:

~~~bash
export CLIPPER_WORKER_URL="https://YOUR-WORKER.workers.dev"
export CLIPPER_AGENT_TOKEN="TOKEN_ACAK_PANJANG"
export TELEGRAM_BOT_TOKEN="TOKEN_BOT_TELEGRAM"
export GEMINI_API_KEY="GEMINI_API_KEY"
export GEMINI_MODEL="gemini-3.5-flash-lite"
~~~

Lalu jalankan python worker.py.

### Cookies YouTube untuk pemeriksaan anti-bot (opsional)

Jika YouTube menampilkan pesan `Sign in to confirm you're not a bot`, ekspor cookies dari sesi browser YouTube milik Anda ke file format Netscape cookies di penyimpanan privat Termux. Jangan kirim file ini ke siapa pun, jangan masukkan isinya ke chat, dan jangan commit ke GitHub.

Saat menjalankan installer, isi prompt `Path file cookies YouTube` dengan path file lokal (atau tekan Enter untuk melewati). Jika konfigurasi sudah ada, tambahkan baris berikut ke `~/.config/multimedia-ai-bot/clipper.env` dengan path yang benar:

```bash
export YTDLP_COOKIES_FILE="$HOME/cookies-youtube.txt"
```

Pastikan file benar-benar ada dan batasi izinnya:

```bash
chmod 600 "$HOME/cookies-youtube.txt"
```

Worker mencoba unduh normal terlebih dahulu. Hanya ketika YouTube meminta login/verifikasi anti-bot, worker mencoba ulang dengan file cookies tersebut. Cookies tidak diperlukan untuk video yang bisa diunduh tanpa autentikasi. Jika pemeriksaan tetap gagal, perbarui/ekspor ulang cookies dari sesi yang masih aktif dan pastikan akun tersebut berhak menonton videonya.

## Alur penggunaan

1. Kirim /clip lalu unggah video Telegram (maksimum unduhan Bot API 20 MB), atau kirim /clip https://youtu.be/....
2. Periksa antrean dan hasil kapan saja dengan mengirim /clipstatus. Bot menampilkan hingga lima pekerjaan terakhir milik pengguna tersebut beserta statusnya. Untuk pekerjaan gagal, ringkasan penyebab juga ditampilkan setelah informasi sensitif dan alamat URL disamarkan.
3. Jika pekerjaan gagal, kirim /clipretry ID dengan minimal delapan karakter ID dari /clipstatus. Bot membuat pekerjaan baru dari sumber yang sama; pekerjaan asli tetap berstatus gagal dan batas antrean tetap berlaku.
4. Batalkan pekerjaan yang masih antre dengan /clipcancel ID, menggunakan minimal delapan karakter ID dari /clipstatus. Pekerjaan yang sudah diproses worker tidak dapat dibatalkan. ID harus unik; tambahkan karakter jika bot menyatakan ID terlalu pendek.
5. Worker memasukkan pekerjaan ke antrean D1.
5. Worker Termux mengambil pekerjaan, mengunduh sumber, membagi audio menjadi segmen 8 menit (overlap 5 detik), lalu meminta Gemini menilai momen pada setiap segmen.
6. FFmpeg membuat video vertikal 9:16 dan membakar teks subtitle yang dihasilkan AI.
7. Setiap klip dikirim kembali ke chat Telegram.

Untuk menampilkan perintah Auto Clipper di menu Telegram:
1. Pastikan ID Telegram administrator sudah tercantum pada Worker variable `ADMIN_TELEGRAM_IDS` (pisahkan beberapa ID dengan koma).
2. Setelah Worker versi terbaru di-deploy, kirim `/clipmenu` sekali dari akun administrator.
3. Bot membaca daftar perintah Telegram yang sudah ada, mempertahankannya, lalu menambahkan atau memperbarui `/clip`, `/clipstatus`, `/clipcancel`, `/clipretry`, dan `/cliphelp` pada menu semua chat pribadi.
4. Buka ikon `/` di Telegram untuk memilih perintah. Jika menu belum terlihat, tutup lalu buka kembali chat atau ketik `/clipmenu` lagi.

Perintah `/clipmenu` hanya untuk administrator. Pendaftaran menu tidak berjalan otomatis saat setiap pesan masuk dan tidak mengubah webhook.

Gunakan /cliphelp di Telegram untuk melihat daftar perintah Auto Clipper.

## Persyaratan dan konfigurasi Cloudflare

- Android dengan Termux; Termux harus tetap berjalan dan tidak dibatasi optimasi baterai.
- Bot Telegram yang webhook-nya mengarah ke Worker ini.
- Cloudflare D1 binding DB.
- Worker Cloudflare harus sudah di-deploy dan secret CLIPPER_AGENT_TOKEN harus sama dengan nilai lokal.
- Gemini API key dan token bot Telegram.
- Gunakan hanya video yang Anda miliki atau memiliki izin untuk diproses.

Atur secret Worker melalui Cloudflare Dashboard atau:

~~~bash
wrangler secret put CLIPPER_AGENT_TOKEN
~~~

Merge PR tidak otomatis men-deploy Worker. Deployment tetap melalui prosedur produksi yang disetujui pemilik repository. Tidak ada token yang disimpan dalam source code.

## Endpoint internal agent

Semua endpoint agent memerlukan header Authorization: Bearer CLIPPER_AGENT_TOKEN.

- GET /api/clipper/agent/jobs — klaim satu pekerjaan antrean.
- POST /api/clipper/agent/complete — unggah satu klip MP4 (multipart: jobId, caption, video).
- POST /api/clipper/agent/finish — tandai pekerjaan selesai setelah semua klip terkirim.
- POST /api/clipper/agent/fail — laporkan kegagalan.

Pekerjaan yang macet akan dikembalikan ke antrean setelah enam jam.

## Batasan MVP

- Telegram Bot API standar membatasi unduhan file bot hingga 20 MB; untuk video lebih besar gunakan YouTube.
- Audio dianalisis per segmen maksimal 8 menit dengan overlap 5 detik. Setiap segmen dikirim terpisah ke Gemini, sehingga video panjang tidak perlu dimuat sebagai satu payload audio. Batas pengaman 14 MiB tetap berlaku untuk setiap segmen. Timestamp lokal dikonversi ke waktu video asli; klip duplikat atau bertumpang tindih disaring berdasarkan skor AI. Durasi total video maksimum tetap 4 jam.
- Maksimum 8 klip per video, masing-masing 10–60 detik.
- Subtitle MVP berupa teks ringkas hasil AI pada klip, bukan subtitle kata-per-kata dengan sinkronisasi presisi.
- Video hasil dibatasi 48 MB per klip.
- Termux harus online, memiliki ruang penyimpanan cukup, dan tetap aktif. Proses berhenti jika Android mematikan Termux.

## Ketahanan koneksi

Worker otomatis mencoba ulang hingga 3 kali untuk gangguan jaringan sementara dan respons HTTP 408, 429, 500, 502, 503, atau 504. Jeda meningkat bertahap (1, 2, lalu 4 detik), dan nilai Retry-After numerik dari server dihormati hingga maksimum 60 detik. Respons 4xx permanen seperti 400/401 tidak diulang. Pengiriman klip multipart tidak diulang otomatis untuk menghindari risiko klip terkirim ganda jika koneksi terputus setelah server menerima unggahan.

## Troubleshooting

- Unauthorized: samakan secret CLIPPER_AGENT_TOKEN di Cloudflare dan Termux.
- D1 tidak tersedia: pastikan binding D1 DB dikonfigurasi pada Worker.
- Tidak ada job diproses: pastikan webhook Telegram menuju Worker dan kirim perintah /clip.
- ffmpeg/ffprobe tidak ditemukan: jalankan pkg install ffmpeg.
- YouTube gagal diekstrak: pastikan `deno --version` menunjukkan Deno 2.3.0 atau lebih baru dan `yt-dlp-ejs` terpasang. Jalankan `pkg install deno -y` lalu `python -m pip install -U "yt-dlp[default]"`. Worker secara eksplisit mengaktifkan Deno dan mengulang kegagalan jaringan/fragmen yang bersifat sementara. Jika muncul pesan `Sign in to confirm you're not a bot`, konfigurasi `YTDLP_COOKIES_FILE` seperti bagian cookies di atas; jangan pernah membagikan file cookies. Jika tidak menggunakan cookies, worker akan memberi pesan konfigurasi yang jelas. Cookies yang kedaluwarsa atau akun yang tidak berhak menonton video tetap akan ditolak.
- yt-dlp tidak ditemukan: jalankan `python -m pip install -U "yt-dlp[default]"`.
- Gemini gagal: periksa API key, kuota, billing, dan ketersediaan model.
- Konfigurasi lokal tersimpan di ~/.config/multimedia-ai-bot/clipper.env; jangan unggah atau kirim file tersebut.
