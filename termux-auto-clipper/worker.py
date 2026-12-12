#!/usr/bin/env python3
"""Termux worker for Multimedia AI Bot Auto Clipper. Uses Gemini audio understanding + FFmpeg."""
import base64, json, os, re, shutil, signal, subprocess, tempfile, threading, time, urllib.error, urllib.parse, urllib.request

WORKER_URL = os.environ.get("CLIPPER_WORKER_URL", "").rstrip("/")
AGENT_TOKEN = os.environ.get("CLIPPER_AGENT_TOKEN", "")
TELEGRAM_TOKEN = os.environ.get("TELEGRAM_BOT_TOKEN", "")
GEMINI_KEY = os.environ.get("GEMINI_API_KEY", "")
GEMINI_KEYS = []
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite")
FALLBACK_GEMINI_MODELS = ("gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.5-flash-lite")
POLL_SECONDS = max(3, int(os.environ.get("CLIPPER_POLL_SECONDS", "8")))
MAX_CLIPS = 8
MAX_CLIP_SECONDS = 60
MAX_AUDIO_BYTES = 14 * 1024 * 1024
SEGMENT_SECONDS = 8 * 60
SEGMENT_OVERLAP_SECONDS = 5
MIN_SEGMENT_TAIL_SECONDS = 15
HEARTBEAT_SECONDS = 20
# Set while a job is active; subprocesses poll it so lost leases stop expensive work.
ACTIVE_LEASE_LOST_EVENT = None

def run(args, timeout=3600):
    """Run a subprocess, stopping promptly if the Cloudflare processing lease is lost."""
    command = os.path.basename(str(args[0])) if args else "proses"
    if ACTIVE_LEASE_LOST_EVENT is not None and ACTIVE_LEASE_LOST_EVENT.is_set():
        raise RuntimeError("Lease pekerjaan hilang; proses dihentikan agar tidak mengunggah hasil kedaluwarsa.")
    process = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, errors="replace", start_new_session=True)
    started = time.monotonic()
    while True:
        if ACTIVE_LEASE_LOST_EVENT is not None and ACTIVE_LEASE_LOST_EVENT.is_set():
            try:
                os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                process.communicate(timeout=5)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.communicate()
            raise RuntimeError("Lease pekerjaan hilang; proses dihentikan agar tidak mengunggah hasil kedaluwarsa.")
        remaining = timeout - (time.monotonic() - started)
        if remaining <= 0:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.communicate()
            raise RuntimeError(f"{command} melewati batas waktu {timeout} detik.")
        try:
            stdout, stderr = process.communicate(timeout=min(1, remaining))
            break
        except subprocess.TimeoutExpired:
            continue
    if process.returncode:
        detail = (stderr or stdout or "").strip()
        if len(detail) > 1800:
            detail = detail[-1800:]
        raise RuntimeError(f"{command} gagal (exit {process.returncode}). Detail: {detail or 'tidak ada keluaran diagnostik'}")
    return subprocess.CompletedProcess(args, process.returncode, stdout, stderr)

MAX_HTTP_RETRIES = 3
RETRYABLE_HTTP_STATUS = {408, 429, 500, 502, 503, 504}


def _safe_endpoint(url):
    """Return an endpoint label without query strings or Telegram bot tokens."""
    parts = urllib.parse.urlsplit(url)
    path = re.sub(r"(?i)/bot[^/]+", "/bot[REDACTED]", parts.path)
    return f"{parts.scheme}://{parts.netloc}{path}"


def _format_http_error(error, url, body=None):
    """Build a useful HTTP diagnostic while redacting credentials and long bodies."""
    if body is None:
        try:
            body = error.read().decode("utf-8", "replace").strip()
        except Exception:
            body = ""
    for secret in tuple(dict.fromkeys([GEMINI_KEY, *GEMINI_KEYS, AGENT_TOKEN, TELEGRAM_TOKEN])):
        if secret:
            body = body.replace(secret, "[REDACTED]")
    body = re.sub(r"(?i)(key=)[^&\s]+", r"\1[REDACTED]", body)
    body = re.sub(r"(?i)(bot)[0-9]{5,}:[A-Za-z0-9_-]+", r"\1[REDACTED]", body)
    if len(body) > 600:
        body = body[:600] + "..."
    detail = body or str(getattr(error, "reason", "tanpa detail respons"))
    return RuntimeError(f"HTTP {error.code} pada {_safe_endpoint(url)}: {detail}")


def _retry_delay(attempt, retry_after=None):
    """Return a bounded delay, honoring numeric Retry-After when provided."""
    try:
        if retry_after is not None:
            return min(60.0, max(0.0, float(retry_after)))
    except (TypeError, ValueError):
        pass
    return min(30.0, 2 ** attempt)


def request_json(url, method="GET", data=None, headers=None, timeout=60):
    """Retry transient HTTP/network failures; never retry permanent 4xx responses."""
    request_headers = {"User-Agent": "curl/8.0.0"}
    request_headers.update(headers or {})
    req = urllib.request.Request(url, data=data, method=method, headers=request_headers)
    for attempt in range(MAX_HTTP_RETRIES + 1):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as response:
                raw = response.read()
                return json.loads(raw.decode("utf-8")) if raw else {}
        except urllib.error.HTTPError as error:
            try:
                error_body = error.read().decode("utf-8", "replace").strip()
            except Exception:
                error_body = ""
            formatted_error = _format_http_error(error, url, error_body)
            quota_text = error_body.lower()
            is_gemini_daily_quota = (
                error.code == 429
                and "generativelanguage.googleapis.com" in url.lower()
                and ("quota exceeded" in quota_text or "resource_exhausted" in quota_text)
                and (
                    "per day" in quota_text
                    or "free_tier_requests" in quota_text
                    or "daily" in quota_text
                )
            )
            if is_gemini_daily_quota:
                # Daily quota cannot recover with short HTTP retries. Let model
                # fallback try once per distinct model instead of burning requests.
                raise RuntimeError("GEMINI_QUOTA_EXCEEDED: " + str(formatted_error)) from None
            if error.code not in RETRYABLE_HTTP_STATUS or attempt >= MAX_HTTP_RETRIES:
                raise formatted_error from None
            delay = _retry_delay(attempt, error.headers.get("Retry-After") if error.headers else None)
            print(f"HTTP {error.code} pada {_safe_endpoint(url)}; mencoba ulang {attempt + 1}/{MAX_HTTP_RETRIES} dalam {delay:g} detik.")
        except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
            if attempt >= MAX_HTTP_RETRIES:
                raise
            delay = _retry_delay(attempt)
            print(f"Koneksi sementara gagal ({error}); mencoba ulang {attempt + 1}/{MAX_HTTP_RETRIES} dalam {delay:g} detik.")
        time.sleep(delay)
    raise RuntimeError("Permintaan jaringan gagal setelah seluruh percobaan ulang.")


def available_gemini_models(models, candidates):
    """Return candidate model names that explicitly support generateContent."""
    by_name = {
        str(item.get("name", "")): item
        for item in models
        if isinstance(item, dict)
    }
    available = []
    for candidate in dict.fromkeys(str(name).removeprefix("models/") for name in candidates):
        item = by_name.get("models/" + candidate) or by_name.get(candidate)
        methods = item.get("supportedGenerationMethods", []) if item else []
        if isinstance(methods, list) and "generateContent" in methods:
            available.append(candidate)
    return available


def load_gemini_keys():
    """Fetch the complete Gemini key pool from the authenticated Cloudflare agent endpoint."""
    global GEMINI_KEYS, GEMINI_KEY
    result = request_json(
        WORKER_URL + "/api/clipper/agent/gemini-keys",
        headers={"Authorization": "Bearer " + AGENT_TOKEN},
        timeout=30,
    )
    keys = result.get("keys", [])
    if not isinstance(keys, list):
        raise RuntimeError("Server mengembalikan daftar Gemini API key yang tidak valid.")
    clean = list(dict.fromkeys(str(key).strip() for key in keys if isinstance(key, str) and len(key.strip()) >= 15))
    if not clean and GEMINI_KEY:
        clean = [GEMINI_KEY]
    if not clean:
        raise RuntimeError("Tidak ada Gemini API key yang tersedia untuk Auto Clipper.")
    GEMINI_KEYS = clean
    GEMINI_KEY = clean[0]
    print(f"Pool Gemini Auto Clipper dimuat: {len(GEMINI_KEYS)} API key tersedia.")
    return GEMINI_KEYS


def gemini_generate_content(body, timeout=240):
    """Try every configured Gemini key and each supported fallback model before failing."""
    global GEMINI_MODEL
    keys = list(GEMINI_KEYS) or ([GEMINI_KEY] if GEMINI_KEY else [])
    if not keys:
        load_gemini_keys()
        keys = list(GEMINI_KEYS)

    def endpoint(model, key):
        return (
            f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            f"?key={urllib.parse.quote(key)}"
        )

    def is_daily_quota_exceeded(error):
        return "gemini_quota_exceeded:" in str(error).lower()

    def is_model_unavailable(error):
        message = str(error).lower()
        if "http 404" not in message:
            return False
        if "no longer available" in message and "model" in message:
            return True
        if "model is not available" in message or "model not available" in message:
            return True
        return "models/" in message and (
            "is not found for api version" in message
            or "is not supported for generatecontent" in message
        )

    failures = []
    candidates = list(dict.fromkeys([GEMINI_MODEL, *FALLBACK_GEMINI_MODELS]))
    for key_index, api_key in enumerate(keys, 1):
        key_succeeded = False
        for model in candidates:
            try:
                result = request_json(
                    endpoint(model, api_key), "POST", body,
                    {"Content-Type": "application/json"}, timeout=timeout
                )
                GEMINI_MODEL = model
                key_succeeded = True
                if key_index > 1:
                    print(f"Gemini Auto Clipper berhasil beralih ke API key #{key_index}.")
                if model != candidates[0]:
                    print(f"Gemini Auto Clipper menggunakan model cadangan {model}.")
                return result
            except RuntimeError as error:
                if is_model_unavailable(error):
                    failures.append(f"key#{key_index}/{model}: model tidak tersedia")
                    continue
                if is_daily_quota_exceeded(error):
                    failures.append(f"key#{key_index}/{model}: kuota harian habis")
                    # Daily quota applies to the key's owning Google Cloud project;
                    # skip remaining models for this key and try the next key.
                    break
                if "http 429" in str(error).lower():
                    failures.append(f"key#{key_index}/{model}: rate limit sementara")
                    break
                if "http 401" in str(error).lower() or "api key not valid" in str(error).lower():
                    failures.append(f"key#{key_index}: autentikasi ditolak")
                    break
                raise
        if key_succeeded:
            break

    if failures and all("kuota harian habis" in item or "rate limit sementara" in item or "autentikasi ditolak" in item or "model tidak tersedia" in item for item in failures):
        raise RuntimeError(
            "GEMINI_QUOTA_EXHAUSTED: seluruh API key/model yang tersedia sudah dicoba; "
            "tidak ada kuota atau model yang dapat digunakan. " + " | ".join(failures)[:700]
        ) from None
    raise RuntimeError("Semua API key/model Gemini gagal. " + " | ".join(failures)[:700]) from None

def download_source(job, folder):
    target = os.path.join(folder, "source.mp4")
    if job["sourceType"] == "youtube":
        common = [
            "yt-dlp", "--no-playlist", "--js-runtimes", "deno",
            "--retries", "10", "--fragment-retries", "10",
            "--extractor-retries", "3", "--socket-timeout", "30",
            "--max-filesize", "1G", "--merge-output-format", "mp4",
            "-o", target,
        ]
        strategies = [
            ["-f", "bv*[height<=1080]+ba/b[height<=1080]"],
            ["--force-ipv4", "-f", "bv*[height<=720]+ba/b[height<=720]"],
            ["--extractor-args", "youtube:player_client=android",
             "-f", "b[height<=720]/b"],
        ]
        def is_youtube_access_challenge(error):
            message = str(error).lower()
            return any(marker in message for marker in (
                "sign in to confirm", "not a bot", "confirm you're not a bot",
                "confirm you are not a bot", "cookies are required",
                "login required", "http 403", "forbidden",
            ))

        # YouTube may require an authenticated session after detecting automated
        # traffic. Keep cookies outside the repository and supply their path only
        # through the Termux environment variable YTDLP_COOKIES_FILE.
        cookies_file = os.path.expanduser(
            os.environ.get("YTDLP_COOKIES_FILE", "").strip()
        )
        last_error = None
        cookies_mode = False
        for attempt, options in enumerate(strategies, 1):
            command = common + (["--cookies", cookies_file] if cookies_mode else [])
            try:
                run(command + options + [job["sourceValue"]], timeout=1800)
                last_error = None
                break
            except RuntimeError as error:
                last_error = error
                if is_youtube_access_challenge(error):
                    if not cookies_mode:
                        if not cookies_file:
                            raise RuntimeError(
                                "YouTube meminta verifikasi anti-bot untuk mengunduh video ini. "
                                "Worker belum dikonfigurasi dengan cookies. Ekspor cookies "
                                "YouTube milik Anda ke file lokal di Termux, lalu atur "
                                "YTDLP_COOKIES_FILE ke path file tersebut dan jalankan ulang "
                                "pekerjaan. Jangan unggah atau membagikan file cookies; "
                                "jangan simpan di GitHub. Detail: " + str(error)
                            ) from None
                        if not os.path.isfile(cookies_file) or not os.access(cookies_file, os.R_OK):
                            raise RuntimeError(
                                "YTDLP_COOKIES_FILE sudah diatur tetapi file tidak ditemukan "
                                "atau tidak dapat dibaca. Periksa path dan izin file cookies "
                                "di Termux. File harus tetap privat. Path: " + cookies_file
                            ) from None
                        cookies_mode = True
                        print(
                            "YouTube meminta verifikasi anti-bot; mencoba ulang "
                            "menggunakan cookies lokal yang dikonfigurasi."
                        )
                        # Retry this same format strategy with the authenticated session.
                        try:
                            run(
                                common + ["--cookies", cookies_file] + options
                                + [job["sourceValue"]],
                                timeout=1800,
                            )
                            last_error = None
                            break
                        except RuntimeError as cookie_error:
                            last_error = cookie_error
                            if not is_youtube_access_challenge(cookie_error):
                                raise
                            print(
                                "Cookies belum melewati verifikasi YouTube; "
                                f"mencoba strategi format berikutnya ({attempt + 1}/{len(strategies)})."
                            )
                    elif attempt < len(strategies):
                        print(
                            "YouTube masih menolak sesi cookies; "
                            f"mencoba strategi format berikutnya ({attempt + 1}/{len(strategies)})."
                        )
                elif ("403" in str(error).lower() or "forbidden" in str(error).lower()) and attempt < len(strategies):
                    print(
                        f"YouTube menolak unduhan (HTTP 403); "
                        f"mencoba metode alternatif {attempt + 1}/{len(strategies)}."
                    )
                else:
                    raise
        if last_error is not None:
            if cookies_mode:
                raise RuntimeError(
                    "YouTube tetap menolak unduhan setelah mencoba 3 strategi dengan cookies. "
                    "Perbarui yt-dlp dan ekspor ulang cookies dari sesi YouTube yang masih aktif. "
                    "Pastikan akun tersebut memang dapat menonton video ini. Detail: "
                    + str(last_error)
                ) from None
            raise RuntimeError(
                "YouTube tetap menolak unduhan setelah 3 metode. Perbarui yt-dlp dan "
                "coba tautan lain; video mungkin dibatasi oleh YouTube. Detail: "
                + str(last_error)
            ) from None
    elif job["sourceType"] == "telegram_file":
        if not TELEGRAM_TOKEN:
            raise RuntimeError("TELEGRAM_BOT_TOKEN belum dikonfigurasi pada Termux.")
        meta = request_json(f"https://api.telegram.org/bot{TELEGRAM_TOKEN}/getFile?file_id={urllib.parse.quote(job['sourceValue'])}")
        path = meta.get("result", {}).get("file_path")
        if not path:
            raise RuntimeError("Telegram tidak mengembalikan file_path.")
        file_url = f"https://api.telegram.org/file/bot{TELEGRAM_TOKEN}/{path}"
        req = urllib.request.Request(file_url)
        try:
            with urllib.request.urlopen(req, timeout=180) as response, open(target, "wb") as output:
                shutil.copyfileobj(response, output)
        except urllib.error.HTTPError as error:
            raise _format_http_error(error, file_url) from None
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

def segment_window_starts(duration):
    """Return segment offsets with a small overlap for boundary context."""
    starts = []
    start = 0.0
    step = SEGMENT_SECONDS - SEGMENT_OVERLAP_SECONDS
    while start < duration:
        starts.append(start)
        covered_until = start + SEGMENT_SECONDS
        if covered_until >= duration or duration - covered_until <= MIN_SEGMENT_TAIL_SECONDS:
            break
        start += step
    return starts


def select_non_overlapping_clips(clips, limit=MAX_CLIPS):
    """Prefer higher-scored moments and remove duplicates/overlapping ranges."""
    ranked = sorted(
        clips,
        key=lambda item: (float(item.get("score", 50)), item["end"] - item["start"]),
        reverse=True,
    )
    selected = []
    for candidate in ranked:
        overlaps = any(
            min(candidate["end"], current["end"]) - max(candidate["start"], current["start"]) > 0.5
            for current in selected
        )
        if not overlaps:
            selected.append(candidate)
        if len(selected) >= limit:
            break
    return sorted(selected, key=lambda item: float(item.get("score", 50)), reverse=True)


def parse_gemini_json(response_text, segment_index):
    """Parse Gemini JSON robustly, including fenced or prose-wrapped JSON."""
    if not isinstance(response_text, str) or not response_text.strip():
        raise ValueError(f"Gemini mengembalikan respons kosong pada segmen {segment_index}.")

    cleaned = response_text.strip()
    cleaned = re.sub(r"^\s*```(?:json)?\s*", "", cleaned, flags=re.I)
    cleaned = re.sub(r"\s*```\s*$", "", cleaned)

    try:
        parsed = json.loads(cleaned)
    except (TypeError, ValueError):
        # Recover the first complete JSON object while respecting quoted braces.
        start = cleaned.find("{")
        parsed = None
        if start >= 0:
            depth = 0
            in_string = False
            escaped = False
            for index in range(start, len(cleaned)):
                char = cleaned[index]
                if in_string:
                    if escaped:
                        escaped = False
                    elif char == "\\":
                        escaped = True
                    elif char == '"':
                        in_string = False
                    continue
                if char == '"':
                    in_string = True
                elif char == "{":
                    depth += 1
                elif char == "}":
                    depth -= 1
                    if depth == 0:
                        try:
                            parsed = json.loads(cleaned[start:index + 1])
                        except (TypeError, ValueError):
                            parsed = None
                        break
        if parsed is None:
            raise ValueError("Respons bukan JSON lengkap yang valid.")

    if not isinstance(parsed, dict) or not isinstance(parsed.get("clips"), list):
        raise ValueError("Struktur JSON harus berupa objek dengan properti clips berupa array.")
    return parsed


def analyze_with_gemini(video, duration, folder):
    """Analyze a long video's audio in bounded segments and restore global timestamps."""
    candidates = []
    segment_dir = os.path.join(folder, "analysis-segments")
    os.makedirs(segment_dir, exist_ok=True)

    for segment_index, offset in enumerate(segment_window_starts(duration), 1):
        assert_lease_active()
        audio = os.path.join(segment_dir, f"segment-{segment_index:03}.mp3")
        requested_duration = min(SEGMENT_SECONDS, duration - offset)
        run([
            "ffmpeg", "-y", "-ss", str(offset), "-i", video, "-t", str(requested_duration),
            "-vn", "-ac", "1", "-ar", "16000", "-b:a", "48k", audio
        ], timeout=900)
        size = os.path.getsize(audio)
        if size <= 0:
            raise RuntimeError(f"Segmen audio {segment_index} kosong atau gagal dibuat.")
        if size > MAX_AUDIO_BYTES:
            raise RuntimeError(
                f"Audio segmen {segment_index} melebihi 14 MiB. "
                "Proses dihentikan agar payload inline Gemini tetap aman."
            )

        with open(audio, "rb") as audio_file:
            encoded = base64.b64encode(audio_file.read()).decode("ascii")
        segment_duration = probe_duration(audio)
        prompt = (
            "Dengarkan audio berikut dan pilih momen terbaik untuk video pendek. "
            "Kembalikan HANYA JSON valid berbentuk "
            "{\"clips\":[{\"start\":angka_detik,\"end\":angka_detik,"
            "\"score\":angka_0_sampai_100,\"title\":\"judul singkat\","
            "\"reason\":\"alasan\",\"subtitle\":\"teks subtitle ringkas\"}]}. "
            f"Durasi segmen ini {segment_duration:.2f} detik. "
            f"Pilih maksimal {MAX_CLIPS} klip, tiap klip 10 sampai {MAX_CLIP_SECONDS} detik. "
            "Nilai score berdasarkan kekuatan momen, keutuhan ide, dan potensi menarik penonton. "
            "Utamakan ide utuh, kalimat kuat, tips, humor, insight, atau momen emosional; "
            "hindari jeda dan potongan di tengah kata. Rentang harus berada dalam segmen ini "
            "dan tidak tumpang tindih. Subtitle harus berupa transkrip akurat ringkas dalam "
            "bahasa asli audio, jangan mengarang. Timestamp start/end bersifat lokal terhadap segmen."
        )
        body = json.dumps({
            "contents": [{"parts": [
                {"text": prompt},
                {"inline_data": {"mime_type": "audio/mpeg", "data": encoded}}
            ]}],
            "generationConfig": {"temperature": 0.2, "responseMimeType": "application/json"}
        }).encode()
        parsed = None
        last_parse_error = None
        for attempt in range(3):
            request_body = body
            if attempt:
                retry_prompt = (
                    prompt
                    + " PENTING: respons sebelumnya tidak dapat diparse. "
                    + "Kembalikan tepat satu objek JSON valid, tanpa Markdown, "
                    + "tanpa teks pembuka/penutup, dengan properti clips berupa array."
                )
                request_body = json.dumps({
                    "contents": [{"parts": [
                        {"text": retry_prompt},
                        {"inline_data": {"mime_type": "audio/mpeg", "data": encoded}}
                    ]}],
                    "generationConfig": {
                        "temperature": 0.1,
                        "responseMimeType": "application/json"
                    }
                }).encode()
                print(f"JSON Gemini segmen {segment_index} tidak valid; mengulang analisis ({attempt}/2).")

            result = gemini_generate_content(request_body, timeout=240)
            try:
                response_text = result["candidates"][0]["content"]["parts"][0]["text"]
            except (KeyError, IndexError, TypeError):
                feedback = result.get("promptFeedback", {})
                message = feedback.get("blockReason") or "Gemini tidak mengembalikan kandidat analisis."
                last_parse_error = ValueError(
                    f"Respons Gemini tidak lengkap pada segmen {segment_index}: {message}"
                )
                continue

            try:
                parsed = parse_gemini_json(response_text, segment_index)
                break
            except ValueError as error:
                last_parse_error = error

        if parsed is None:
            raise RuntimeError(
                f"Gemini gagal menghasilkan JSON valid pada segmen {segment_index} "
                f"setelah 3 percobaan: {last_parse_error}"
            )

        for item in parsed.get("clips", []):
            try:
                local_start, local_end = float(item["start"]), float(item["end"])
                score = max(0.0, min(100.0, float(item.get("score", 50))))
            except (KeyError, TypeError, ValueError):
                continue
            if local_start < 0 or local_end <= local_start or local_end > segment_duration + 0.5:
                continue
            if local_end - local_start < 10 or local_end - local_start > MAX_CLIP_SECONDS:
                continue
            global_start = offset + local_start
            global_end = min(offset + local_end, duration)
            candidates.append({
                "start": global_start,
                "end": global_end,
                "score": score,
                "title": str(item.get("title", "Klip AI"))[:80],
                "reason": str(item.get("reason", ""))[:180],
                "subtitle": str(item.get("subtitle", ""))[:1200],
            })

    clips = select_non_overlapping_clips(candidates)
    if not clips:
        raise RuntimeError("Gemini tidak menemukan rentang klip valid pada seluruh segmen video.")
    print(f"Analisis selesai: {len(segment_window_starts(duration))} segmen, {len(clips)} klip terpilih.")
    return clips

def srt_time(seconds):
    ms = int(max(0, seconds) * 1000)
    h, ms = divmod(ms, 3600000); m, ms = divmod(ms, 60000); s, ms = divmod(ms, 1000)
    return f"{h:02}:{m:02}:{s:02},{ms:03}"

def render_clip(source, clip, index, folder):
    output = os.path.join(folder, f"clip-{index:02}.mp4")
    partial = os.path.join(folder, f"clip-{index:02}.partial.mp4")
    subtitle = os.path.join(folder, f"clip-{index:02}.srt")
    words = str(clip.get("subtitle") or "").strip()
    base_filter = "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920"
    duration = float(clip["end"]) - float(clip["start"])
    if duration <= 0:
        raise RuntimeError(f"Durasi klip {index} tidak valid.")

    if words:
        with open(subtitle, "w", encoding="utf-8") as f:
            f.write(f"1\n{srt_time(0)} --> {srt_time(duration)}\n{words}\n")
        sub_path = os.path.abspath(subtitle).replace("\\", "/").replace(":", "\\:")
        vf = f"{base_filter},subtitles='{sub_path}'"
    else:
        vf = base_filter

    command = [
        "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
        "-ss", str(clip["start"]), "-i", source, "-t", str(duration),
        "-vf", vf, "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
        "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", partial
    ]
    try:
        try:
            run(command, timeout=900)
        except RuntimeError as error:
            if not words or "subtitle" not in str(error).lower():
                raise
            print(f"Subtitle klip {index} gagal; mencoba render tanpa subtitle: {error}")
            if os.path.exists(partial):
                os.remove(partial)
            command[command.index("-vf") + 1] = base_filter
            run(command, timeout=900)

        if not os.path.isfile(partial) or os.path.getsize(partial) < 1024:
            raise RuntimeError(f"Output klip {index} kosong atau terlalu kecil.")
        probe = run([
            "ffprobe", "-v", "error", "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1", partial
        ], timeout=60)
        try:
            rendered_duration = float(probe.stdout.strip())
        except (TypeError, ValueError):
            raise RuntimeError(f"FFprobe tidak dapat membaca hasil klip {index}.") from None
        if rendered_duration < 1:
            raise RuntimeError(f"Durasi hasil klip {index} tidak valid.")
        if os.path.getsize(partial) > 48 * 1024 * 1024:
            raise RuntimeError("Ukuran klip melebihi batas pengiriman 48 MB.")
        os.replace(partial, output)
        return output
    except Exception:
        if os.path.exists(partial):
            failed = os.path.join(folder, f"clip-{index:02}.failed.mp4")
            try:
                os.replace(partial, failed)
            except OSError:
                pass
        raise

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
    req = urllib.request.Request(WORKER_URL + "/api/clipper/agent/complete", data=data, method="POST", headers={"Authorization":"Bearer "+AGENT_TOKEN,"Content-Type":f"multipart/form-data; boundary={boundary}","User-Agent":"curl/8.0.0"})
    try:
        with urllib.request.urlopen(req, timeout=180) as response:
            result = json.loads(response.read().decode())
    except urllib.error.HTTPError as error:
        raise _format_http_error(error, req.full_url) from None
    if not result.get("ok"):
        raise RuntimeError(result.get("error","Pengiriman klip gagal."))

def finish_job(job_id):
    payload = json.dumps({"jobId":job_id}).encode()
    result = request_json(WORKER_URL + "/api/clipper/agent/finish","POST",payload,{"Authorization":"Bearer "+AGENT_TOKEN,"Content-Type":"application/json"},timeout=30)
    if not result.get("completed"):
        raise RuntimeError("Worker tidak dapat menandai pekerjaan selesai.")

def heartbeat_job(job_id):
    payload = json.dumps({"jobId": job_id}).encode()
    result = request_json(
        WORKER_URL + "/api/clipper/agent/heartbeat",
        "POST",
        payload,
        {"Authorization": "Bearer " + AGENT_TOKEN, "Content-Type": "application/json"},
        timeout=10,
    )
    if not result.get("renewed"):
        raise RuntimeError("Server memastikan lease pekerjaan sudah tidak aktif.")


def heartbeat_loop(job_id, stop_event, lease_lost_event):
    """Renew the lease; fail closed if renewal cannot be confirmed."""
    while not stop_event.is_set():
        try:
            heartbeat_job(job_id)
        except Exception as error:
            lease_lost_event.set()
            print(
                f"Lease job {str(job_id)[:8]} tidak dapat dipastikan; "
                f"proses akan dihentikan dan file recovery dipertahankan: {error}"
            )
            return
        stop_event.wait(HEARTBEAT_SECONDS)


def assert_lease_active():
    if ACTIVE_LEASE_LOST_EVENT is not None and ACTIVE_LEASE_LOST_EVENT.is_set():
        raise RuntimeError("Lease pekerjaan hilang atau heartbeat gagal; hasil tidak akan diunggah.")


def report_failure(job_id, error):
    payload = json.dumps({"jobId":job_id,"error":str(error)[:900]}).encode()
    request_json(WORKER_URL + "/api/clipper/agent/fail","POST",payload,{"Authorization":"Bearer "+AGENT_TOKEN,"Content-Type":"application/json"},timeout=30)

def process(job):
    # Preserve source, analysis and rendered files if a job fails.
    folder = tempfile.mkdtemp(prefix=f"ai-clipper-{str(job['id'])[:8]}-")
    print(f"Direktori kerja job: {folder}")
    try:
        print("[TAHAP 1/5] Mengunduh video sumber...")
        source = download_source(job, folder)
        print("[TAHAP 2/5] Memeriksa durasi video...")
        duration = probe_duration(source)
        print("[TAHAP 3/5] Menganalisis audio dengan Gemini...")
        clips = analyze_with_gemini(source, duration, folder)
        for index, clip in enumerate(clips, 1):
            print(f"[TAHAP 4/5] Merender klip {index}/{len(clips)}...")
            output = render_clip(source, clip, index, folder)
            assert_lease_active()
            print(f"[TAHAP 4/5] Mengunggah klip {index}/{len(clips)} ke Cloudflare...")
            upload_clip(job["id"], output, clip["title"], clip["reason"])
        assert_lease_active()
        print("[TAHAP 5/5] Menandai job selesai di Cloudflare...")
        finish_job(job["id"])
        shutil.rmtree(folder, ignore_errors=True)
        print(f"Job {job['id']} selesai: {len(clips)} klip.")
    except Exception:
        print(f"RECOVERY: seluruh file job dipertahankan di {folder}")
        raise


def cleanup_completed_job_folders():
    """Delete only old temp folders whose Cloudflare job status is confirmed completed."""
    try:
        result = request_json(
            WORKER_URL + "/api/clipper/agent/cleanup-list",
            headers={"Authorization": "Bearer " + AGENT_TOKEN},
            timeout=30
        )
        completed = {
            str(job_id)[:8]
            for job_id in result.get("completedIds", [])
            if re.fullmatch(r"[0-9a-f-]{36}", str(job_id), re.I)
        }
        protected = {
            str(job_id)[:8]
            for job_id in result.get("protectedIds", [])
            if re.fullmatch(r"[0-9a-f-]{36}", str(job_id), re.I)
        }
        safe_prefixes = completed - protected
        if not safe_prefixes:
            print("Pembersihan: tidak ada folder job lama berstatus selesai.")
            return

        temp_root = os.path.realpath(tempfile.gettempdir())
        removed = 0
        for entry in os.scandir(temp_root):
            if not entry.is_dir(follow_symlinks=False):
                continue
            match = re.fullmatch(r"ai-clipper-([0-9a-f]{8})-[^/]+", entry.name, re.I)
            if not match or match.group(1).lower() not in safe_prefixes:
                continue
            folder = os.path.realpath(entry.path)
            if os.path.dirname(folder) != temp_root:
                continue
            shutil.rmtree(folder)
            removed += 1
        print(f"Pembersihan: {removed} folder job lama yang sudah selesai dihapus.")
    except Exception as error:
        # Cleanup must never prevent the worker from processing queued jobs.
        print(f"Pembersihan file job lama dilewati: {error}")


def main():
    global ACTIVE_LEASE_LOST_EVENT
    missing = [name for name, value in [("CLIPPER_WORKER_URL",WORKER_URL),("CLIPPER_AGENT_TOKEN",AGENT_TOKEN)] if not value]
    if missing:
        raise SystemExit("Konfigurasi belum lengkap: " + ", ".join(missing))
    for binary in ("ffmpeg","ffprobe","yt-dlp"):
        if not shutil.which(binary):
            raise SystemExit(f"Perintah {binary} belum terpasang.")
    print("AI Auto Clipper Termux aktif. Tekan Ctrl+C untuk berhenti.")
    cleanup_completed_job_folders()
    try:
        load_gemini_keys()
    except Exception as error:
        print("Gagal memuat pool Gemini:", error)
    while True:
        try:
            data = request_json(WORKER_URL + "/api/clipper/agent/jobs",headers={"Authorization":"Bearer "+AGENT_TOKEN},timeout=30)
            job = data.get("job")
            if job:
                try:
                    load_gemini_keys()
                except Exception as key_error:
                    print("Gagal memperbarui pool Gemini; menggunakan key yang sudah dimuat:", key_error)
                print("Memproses job", job["id"], job["sourceType"])
                stop_heartbeat = threading.Event()
                lease_lost = threading.Event()
                ACTIVE_LEASE_LOST_EVENT = lease_lost
                heartbeat = threading.Thread(
                    target=heartbeat_loop,
                    args=(job["id"], stop_heartbeat, lease_lost),
                    name=f"clipper-heartbeat-{str(job['id'])[:8]}",
                    daemon=True,
                )
                heartbeat.start()
                try:
                    process(job)
                except Exception as error:
                    print("Job gagal:", error)
                    try: report_failure(job["id"], error)
                    except Exception as report_error: print("Gagal melaporkan error:", report_error)
                finally:
                    stop_heartbeat.set()
                    heartbeat.join(timeout=12)
                    ACTIVE_LEASE_LOST_EVENT = None
            else:
                time.sleep(POLL_SECONDS)
        except KeyboardInterrupt:
            break
        except Exception as error:
            print("Koneksi worker bermasalah:", error)
            time.sleep(max(POLL_SECONDS, 15))

if __name__ == "__main__":
    main()
