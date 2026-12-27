import sys
import os
import re
import subprocess
import uuid

try:
    from yt_dlp import YoutubeDL
except ImportError:
    print("::ERROR::Module yt-dlp belum terpasang. Jalankan: pip3 install -U yt-dlp", flush=True)
    sys.exit(1)


# ============================================================
# CONFIGURATION
# ============================================================

OUTPUT_DIR = "/tmp/audios"
os.makedirs(OUTPUT_DIR, exist_ok=True)


# ============================================================
# PARSE ARGUMENTS
# ============================================================

args = sys.argv[1:]
direct_url = None
query = ""

if "--url" in args:
    idx = args.index("--url")
    if idx + 1 < len(args):
        direct_url = args[idx + 1].strip()
else:
    raw = " ".join(args).strip()
    if raw.startswith("http://") or raw.startswith("https://"):
        direct_url = raw
    else:
        query = raw

if not direct_url and not query:
    print("::ERROR::Query atau URL kosong", flush=True)
    sys.exit(1)


# ============================================================
# HELPERS
# ============================================================

def clean_filename(name):
    name = re.sub(r'[\\/:*?"<>|]', "", str(name))
    return name[:100].strip() or "audio"


def get_cookie_file():
    for candidate in ("cookiesyt.txt", "ytcookies.txt"):
        p = os.path.abspath(candidate)
        if os.path.isfile(p) and os.path.getsize(p) > 0:
            return p
    return None


def download_with_ytdlp(target_url, outtmpl, cookie_file=None):
    opts = {
        "quiet": True,
        "no_warnings": True,
        "format": "bestaudio[ext=m4a]/bestaudio/best",
        "outtmpl": outtmpl,
        "noplaylist": True,
        "socket_timeout": 30,
        "retries": 3,
        "fragment_retries": 3,
        "overwrites": True,
        "geo_bypass": True,
    }
    if cookie_file:
        opts["cookiefile"] = cookie_file

    with YoutubeDL(opts) as ydl:
        info = ydl.extract_info(target_url, download=True)
        filepath = ydl.prepare_filename(info)
        return info, filepath


# ============================================================
# MAIN PROCESS
# ============================================================

video_url = direct_url
title = query or direct_url or ""
video = {}
cookie_file = get_cookie_file()

try:
    # Search first only if no direct URL was provided
    if not video_url:
        search_opts = {
            "quiet": True,
            "no_warnings": True,
            "skip_download": True,
            "noplaylist": True,
            "socket_timeout": 30,
        }
        if cookie_file:
            search_opts["cookiefile"] = cookie_file

        try:
            with YoutubeDL(search_opts) as ydl:
                search_result = ydl.extract_info(f"ytsearch1:{query}", download=False)
        except Exception:
            search_opts.pop("cookiefile", None)
            with YoutubeDL(search_opts) as ydl:
                search_result = ydl.extract_info(f"ytsearch1:{query}", download=False)

        entries = search_result.get("entries") or []
        if not entries:
            raise Exception("Lagu tidak ditemukan")

        video = entries[0]
        video_url = video.get("webpage_url") or (
            f"https://www.youtube.com/watch?v={video['id']}" if video.get("id") else None
        )
        title = video.get("title", query)
        if not video_url:
            raise Exception("URL video tidak ditemukan")

    # Download audio (retry without cookiefile if cookies are expired/rejected)
    filename = uuid.uuid4().hex
    outtmpl = os.path.join(OUTPUT_DIR, filename + ".%(ext)s")

    try:
        info, filepath = download_with_ytdlp(video_url, outtmpl, cookie_file)
    except Exception as first_err:
        if cookie_file:
            info, filepath = download_with_ytdlp(video_url, outtmpl, None)
        else:
            raise first_err

    # Fallback lookup for downloaded extension
    if not os.path.isfile(filepath):
        possible_files = [
            os.path.join(OUTPUT_DIR, filename + ext)
            for ext in (".webm", ".m4a", ".opus", ".mp3", ".mp4", ".ogg")
        ]
        filepath = next((p for p in possible_files if os.path.isfile(p)), None)

    if not filepath:
        raise Exception("File audio hasil download tidak ditemukan")

    # Convert to MP3 128kbps
    mp3_path = os.path.join(OUTPUT_DIR, filename + ".mp3")
    result = subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i", filepath,
            "-vn",
            "-codec:a", "libmp3lame",
            "-b:a", "128k",
            mp3_path,
        ],
        capture_output=True,
        text=True,
        timeout=180,
    )

    if result.returncode != 0:
        raise Exception("FFmpeg: " + result.stderr[-800:])

    if not os.path.exists(mp3_path) or os.path.getsize(mp3_path) == 0:
        raise Exception("File MP3 kosong atau gagal dibuat")

    if os.path.exists(filepath) and os.path.abspath(filepath) != os.path.abspath(mp3_path):
        os.remove(filepath)

    title = info.get("title", title)
    video_url = info.get("webpage_url", video_url)
    video["title"] = title
    video["thumbnail"] = info.get("thumbnail") or video.get("thumbnail", "")
    video["uploader"] = info.get("uploader") or info.get("channel") or video.get("uploader", "-")
    video["duration"] = info.get("duration") or video.get("duration", 0)

    print(f"::SUCCESS::{mp3_path}", flush=True)

except Exception as e:
    print(f"::ERROR::{str(e)}", flush=True)

finally:
    if video_url:
        print(f"::TITLE::{title}", flush=True)
        print(f"::URL::{video_url}", flush=True)
        print(f"::THUMB::{video.get('thumbnail', '')}", flush=True)
        print(f"::UPLOADER::{video.get('uploader', '-')}", flush=True)
        print(f"::DURATION::{video.get('duration', 0)}", flush=True)
