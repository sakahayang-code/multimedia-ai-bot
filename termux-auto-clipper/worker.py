#!/usr/bin/env python3
"""Termux worker for Multimedia AI Bot Auto Clipper. Uses Gemini audio understanding + FFmpeg."""
import base64, json, os, re, shutil, subprocess, tempfile, time, urllib.error, urllib.parse, urllib.request

WORKER_URL = os.environ.get("CLIPPER_WORKER_URL", "").rstrip("/")
AGENT_TOKEN = os.environ.get("CLIPPER_AGENT_TOKEN", "")
TELEGRAM_TOKEN = os.environ.get("TELEGRAM_BOT_TOKEN", "")
GEMINI_KEY = os.environ.get("GEMINI_API_KEY", "")
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")
POLL_SECONDS = max(3, int(os.environ.get("CLIPPER_POLL_SECONDS", "8")))
MAX_CLIPS = 8
MAX_CLIP_SECONDS = 60
MAX_AUDIO_BYTES = 14 * 1024 * 1024

def run(args, timeout=3600):
    return subprocess.run(args, check=True, capture_output=True, text=True, timeout=timeout)

def request_json(url, method="GET", data=None, headers=None, timeout=60):
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    with urllib.request.urlopen(req, timeout=timeout) as response:
        raw = response.read()
        return json.loads(raw.decode("utf-8")) if raw else {}

def download_source(job, folder):
    target = os.path.join(folder, "source.mp4")
    if job["sourceType"] == "youtube":
        run(["yt-dlp", "--no-playlist", "--max-filesize", "1G", "-f", "bv*[height<=1080]+ba/b[height<=1080]", "--merge-output-format", "mp4", "-o", target, job["sourceValue"]], timeout=1800)
    elif job["sourceType"] == "telegram_file":
        if not TELEGRAM_TOKEN:
            raise RuntimeError("TELEGRAM_BOT_TOKEN belum dikonfigurasi pada Termux.")
        meta = request_json(f"https://api.telegram.org/bot{TELEGRAM_TOKEN}/getFile?file_id={urllib.parse.quote(job['sourceValue'])}")
        path = meta.get("result", {}).get("file_path")
        if not path:
            raise RuntimeError("Telegram tidak mengembalikan file_path.")
        req = urllib.request.Request(f"https://api.telegram.org/file/bot{TELEGRAM_TOKEN}/{path}")
        with urllib.request.urlopen(req, timeout=180) as response, open(target, "wb") as output:
            shutil.copyfileobj(response, output)
    else:
        raise RuntimeError("Jenis sumber video tidak didukung.")
    if not os.path.isfile(target) or os.path.getsize(target) < 1024:
        raise RuntimeError("Video sumber gagal diunduh.")
    return target

def probe_duration(path):
    raw = run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", path]).stdout.strip()
    duration = float(raw)
    if duration <= 0 or duration > 4 * 60 * 60:
        raise RuntimeError("Durasi video tidak valid atau melebihi 4 jam.")
    return duration

def analyze_with_gemini(video, duration, folder):
    audio = os.path.join(folder, "analysis.mp3")
    run(["ffmpeg", "-y", "-i", video, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "48k", audio], timeout=900)
    size = os.path.getsize(audio)
    if size > MAX_AUDIO_BYTES:
        raise RuntimeError("Audio analisis melebihi 14 MiB agar payload Base64 tetap berada di bawah batas inline request Gemini. Gunakan video yang lebih pendek.")
    encoded = base64.b64encode(open(audio, "rb").read()).decode("ascii")
    prompt = (
        "Dengarkan audio berbahasa Indonesia atau bahasa lain berikut dan pilih momen terbaik untuk video pendek. "
        "Kembalikan HANYA JSON valid berbentuk {\"clips\":[{\"start\":angka_detik,\"end\":angka_detik,\"title\":\"judul singkat\",\"reason\":\"alasan\",\"subtitle\":\"teks subtitle ringkas\"}]}. "
        f"Durasi sumber {duration:.2f} detik. Pilih maksimal {MAX_CLIPS} klip, tiap klip 15 sampai {MAX_CLIP_SECONDS} detik, "
        "utamakan ide utuh, kalimat kuat, tips, humor, insight, atau momen emosional; hindari jeda dan potongan di tengah kata. "
        "Rentang harus berada dalam durasi sumber, tidak tumpang tindih, dan urut berdasarkan kualitas terbaik. "
        "Subtitle harus berupa transkrip akurat ringkas dalam bahasa asli audio, jangan mengarang."
    )
    body = json.dumps({"contents":[{"parts":[{"text":prompt},{"inline_data":{"mime_type":"audio/mpeg","data":encoded}}]}],"generationConfig":{"temperature":0.2,"responseMimeType":"application/json"}}).encode()
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent?key={urllib.parse.quote(GEMINI_KEY)}"
    result = request_json(url, "POST", body, {"Content-Type":"application/json"}, timeout=240)
    text = result["candidates"][0]["content"]["parts"][0]["text"]
    parsed = json.loads(text)
    clips = []
    for item in parsed.get("clips", []):
        start, end = float(item["start"]), float(item["end"])
        if start < 0 or end <= start or end > duration + 0.5:
            continue
        if end - start < 10 or end - start > MAX_CLIP_SECONDS:
            continue
        clips.append({"start":start,"end":min(end,duration),"title":str(item.get("title","Klip AI"))[:80],"reason":str(item.get("reason",""))[:180],"subtitle":str(item.get("subtitle",""))[:1200]})
    if not clips:
        raise RuntimeError("Gemini tidak menemukan rentang klip valid pada video ini.")
    return clips[:MAX_CLIPS]

def srt_time(seconds):
    ms = int(max(0, seconds) * 1000)
    h, ms = divmod(ms, 3600000); m, ms = divmod(ms, 60000); s, ms = divmod(ms, 1000)
    return f"{h:02}:{m:02}:{s:02},{ms:03}"

def render_clip(source, clip, index, folder):
    output = os.path.join(folder, f"clip-{index:02}.mp4")
    subtitle = os.path.join(folder, f"clip-{index:02}.srt")
    words = clip["subtitle"].strip()
    if words:
        with open(subtitle, "w", encoding="utf-8") as f:
            f.write(f"1\n{srt_time(0)} --> {srt_time(clip['end']-clip['start'])}\n{words}\n")
        sub_filter = "subtitles=" + subtitle.replace("\\", "/").replace(":", "\\:")
        vf = f"scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,{sub_filter}"
    else:
        vf = "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920"
    run(["ffmpeg","-y","-ss",str(clip["start"]),"-i",source,"-t",str(clip["end"]-clip["start"]),"-vf",vf,"-c:v","libx264","-preset","veryfast","-crf","23","-c:a","aac","-b:a","128k","-movflags","+faststart",output],timeout=900)
    if os.path.getsize(output) > 48 * 1024 * 1024:
        raise RuntimeError("Ukuran klip melebihi batas pengiriman 48 MB.")
    return output

def upload_clip(job_id, path, title, reason):
    boundary = "----AutoClipperBoundary7MA4YWxkTrZu0gW"
    filename = os.path.basename(path)
    parts = []
    def field(name, value):
        parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode())
    field("jobId", job_id)
    field("caption", f"🎬 {title}\n🤖 Dipilih otomatis oleh AI Auto Clipper.\n{reason}")
    parts.append((f"--{boundary}\r\nContent-Disposition: form-data; name=\"video\"; filename=\"{filename}\"\r\nContent-Type: video/mp4\r\n\r\n").encode())
    parts.append(open(path,"rb").read())
    parts.append(f"\r\n--{boundary}--\r\n".encode())
    data = b"".join(parts)
    req = urllib.request.Request(WORKER_URL + "/api/clipper/agent/complete", data=data, method="POST", headers={"Authorization":"Bearer "+AGENT_TOKEN,"Content-Type":f"multipart/form-data; boundary={boundary}"})
    with urllib.request.urlopen(req, timeout=180) as response:
        result = json.loads(response.read().decode())
    if not result.get("ok"):
        raise RuntimeError(result.get("error","Pengiriman klip gagal."))

def finish_job(job_id):
    payload = json.dumps({"jobId":job_id}).encode()
    result = request_json(WORKER_URL + "/api/clipper/agent/finish","POST",payload,{"Authorization":"Bearer "+AGENT_TOKEN,"Content-Type":"application/json"},timeout=30)
    if not result.get("completed"):
        raise RuntimeError("Worker tidak dapat menandai pekerjaan selesai.")

def report_failure(job_id, error):
    payload = json.dumps({"jobId":job_id,"error":str(error)[:450]}).encode()
    request_json(WORKER_URL + "/api/clipper/agent/fail","POST",payload,{"Authorization":"Bearer "+AGENT_TOKEN,"Content-Type":"application/json"},timeout=30)

def process(job):
    with tempfile.TemporaryDirectory(prefix="ai-clipper-") as folder:
        source = download_source(job, folder)
        duration = probe_duration(source)
        clips = analyze_with_gemini(source, duration, folder)
        for index, clip in enumerate(clips, 1):
            output = render_clip(source, clip, index, folder)
            upload_clip(job["id"], output, clip["title"], clip["reason"])
        finish_job(job["id"])
        print(f"Job {job['id']} selesai: {len(clips)} klip.")

def main():
    missing = [name for name, value in [("CLIPPER_WORKER_URL",WORKER_URL),("CLIPPER_AGENT_TOKEN",AGENT_TOKEN),("GEMINI_API_KEY",GEMINI_KEY)] if not value]
    if missing:
        raise SystemExit("Konfigurasi belum lengkap: " + ", ".join(missing))
    for binary in ("ffmpeg","ffprobe","yt-dlp"):
        if not shutil.which(binary):
            raise SystemExit(f"Perintah {binary} belum terpasang.")
    print("AI Auto Clipper Termux aktif. Tekan Ctrl+C untuk berhenti.")
    while True:
        try:
            data = request_json(WORKER_URL + "/api/clipper/agent/jobs",headers={"Authorization":"Bearer "+AGENT_TOKEN},timeout=30)
            job = data.get("job")
            if job:
                print("Memproses job", job["id"], job["sourceType"])
                try:
                    process(job)
                except Exception as error:
                    print("Job gagal:", error)
                    try: report_failure(job["id"], error)
                    except Exception as report_error: print("Gagal melaporkan error:", report_error)
            else:
                time.sleep(POLL_SECONDS)
        except KeyboardInterrupt:
            break
        except Exception as error:
            print("Koneksi worker bermasalah:", error)
            time.sleep(max(POLL_SECONDS, 15))

if __name__ == "__main__":
    main()
