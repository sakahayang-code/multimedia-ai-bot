#!/usr/bin/env python3
"""Read-only diagnostics for the Termux AI Auto Clipper worker."""
import json
import os
import importlib.metadata
import shutil
import sys
import urllib.error
import urllib.parse
import urllib.request
from worker import FALLBACK_GEMINI_MODELS, available_gemini_models

checks = []

def report(name, ok, detail):
    checks.append(bool(ok))
    print(("[OK] " if ok else "[GAGAL] ") + name + ": " + detail)

def http_json(url, headers=None, timeout=15):
    request_headers = {"User-Agent": "curl/8.0.0"}
    request_headers.update(headers or {})
    request = urllib.request.Request(url, headers=request_headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read()
            return response.status, json.loads(raw.decode("utf-8")) if raw else {}
    except urllib.error.HTTPError as error:
        raw = error.read().decode("utf-8", "replace")
        try:
            body = json.loads(raw) if raw else {}
        except ValueError:
            body = {}
        return error.code, body
    except Exception as error:
        raise RuntimeError(type(error).__name__) from None

print("\n=== DIAGNOSTIK AI AUTO CLIPPER ===")
for binary in ("python", "ffmpeg", "ffprobe", "yt-dlp", "deno"):
    path = shutil.which(binary)
    report(binary, bool(path), path or "belum terpasang; pasang melalui pkg/pip")

try:
    yt_dlp_version = importlib.metadata.version("yt-dlp")
    report("yt-dlp Python package", True, "versi " + yt_dlp_version)
except importlib.metadata.PackageNotFoundError:
    report("yt-dlp Python package", False, "paket Python yt-dlp tidak ditemukan")

try:
    ejs_version = importlib.metadata.version("yt-dlp-ejs")
    report("yt-dlp-ejs", True, "solver YouTube tersedia, versi " + ejs_version)
except importlib.metadata.PackageNotFoundError:
    report("yt-dlp-ejs", False, "solver YouTube tidak ditemukan; pasang yt-dlp[default]")

worker_url = os.environ.get("CLIPPER_WORKER_URL", "").rstrip("/")
agent_token = os.environ.get("CLIPPER_AGENT_TOKEN", "")
gemini_key = os.environ.get("GEMINI_API_KEY", "")
telegram_token = os.environ.get("TELEGRAM_BOT_TOKEN", "")
model = os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite")

for name, value in (
    ("CLIPPER_WORKER_URL", worker_url),
    ("CLIPPER_AGENT_TOKEN", agent_token),
    ("GEMINI_API_KEY", gemini_key),
    ("TELEGRAM_BOT_TOKEN", telegram_token),
):
    report(name, bool(value), "terkonfigurasi" if value else "belum diisi")

if worker_url and agent_token:
    try:
        status, body = http_json(
            worker_url + "/api/clipper/agent/health",
            {"Authorization": "Bearer " + agent_token},
        )
        # The current API has no health endpoint. An authenticated 404 from
        # this reserved path proves the request passed auth and D1 initialization.
        if status == 404 and body.get("error") == "Not found":
            report("Cloudflare Worker + token + D1", True, "terjangkau; autentikasi diterima; D1 dapat diinisialisasi (probe read-only)")
        elif status == 401:
            report("Cloudflare Worker token", False, "Unauthorized; samakan secret CLIPPER_AGENT_TOKEN di Cloudflare dan Termux")
        elif status == 503:
            report("Cloudflare D1", False, "Worker merespons tetapi binding D1 tidak tersedia")
        else:
            report("Cloudflare Worker", False, "respons HTTP " + str(status) + "; periksa URL dan deployment")
    except Exception as error:
        report("Cloudflare Worker", False, "koneksi gagal (" + str(error) + ")")

if telegram_token:
    try:
        status, body = http_json(
            "https://api.telegram.org/bot" + urllib.parse.quote(telegram_token, safe=":") + "/getMe"
        )
        ok = status == 200 and body.get("ok") is True
        username = body.get("result", {}).get("username", "")
        report("Telegram Bot API", ok, "token valid" + ((" untuk @" + username) if username else "") if ok else "token ditolak oleh Telegram")
    except Exception as error:
        report("Telegram Bot API", False, "koneksi gagal (" + str(error) + ")")

if gemini_key:
    try:
        url = "https://generativelanguage.googleapis.com/v1beta/models?key=" + urllib.parse.quote(gemini_key)
        status, body = http_json(url)
        models = body.get("models", []) if isinstance(body, dict) else []
        candidates = [model, *FALLBACK_GEMINI_MODELS]
        available = available_gemini_models(models, candidates)
        if status == 200 and available:
            if model in available:
                detail = "API key diterima; model " + model + " mendukung generateContent"
            else:
                detail = "API key diterima; model utama " + model + " tidak tersedia, tetapi fallback tersedia: " + ", ".join(available)
            report("Gemini API", True, detail)
        elif status == 200:
            report("Gemini API", False, "API key diterima, tetapi model utama dan seluruh model fallback tidak mendukung generateContent")
        else:
            report("Gemini API", False, "HTTP " + str(status) + "; periksa API key, akses, kuota, atau billing")
    except Exception as error:
        report("Gemini API", False, "koneksi gagal (" + str(error) + ")")

print("\nRingkasan: " + str(sum(checks)) + "/" + str(len(checks)) + " pemeriksaan berhasil.")
if not all(checks):
    print("Perbaiki item [GAGAL], lalu jalankan kembali: bash diagnose.sh")
    sys.exit(1)
print("Semua pemeriksaan lulus. Worker siap dijalankan dengan: bash run.sh")
