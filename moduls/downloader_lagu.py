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
fallback_title = ""
query = ""

i = 0
while i < len(args):
    if args[i] == "--url" and i + 1 < len(args):
        direct_url = args[i + 1].strip()
        i += 2
    elif args[i] == "--title" and i + 1 < len(args):
        fallback_title = args[i + 1].strip()
        i += 2
    else:
        query = (query + " " + args[i]).strip()
        i += 1

if not direct_url and query.startswith(("http://", "https://")):
    direct_url = query
    query = ""

if not fallback_title and query:
    fallback_title = query

if not direct_url and not query:
    print("::ERROR::Query atau URL kosong", flush=True)
    sys.exit(1)


# ============================================================
# HELPERS
# ============================================================

def clean_search_title(raw_title):
    cleaned = str(raw_title or "")
    # Remove noisy YouTube suffixes like "| Official Music Video", "(Lyrics)", "[HD]"
    cleaned = re.sub(r"[\(\[\{][^)\]\}]*(official|music video|lyric|lirik|audio|mv|hd|4k|video|klip|ft\.?)[^)\]\}]*[\)\]\}]", " ", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\|\s*(official|music video|lyric|lirik|audio|mv|hd|4k).*", " ", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned or str(raw_title or "").strip()


def get_cookie_file():
    for candidate in ("cookiesyt.txt", "ytcookies.txt"):
        p = os.path.abspath(candidate)
        if os.path.isfile(p) and os.path.getsize(p) > 0:
            return p
    return None


def find_downloaded_file(filepath, filename_prefix):
    if filepath and os.path.isfile(filepath):
        return filepath
    for ext in (".webm", ".m4a", ".opus", ".mp3", ".mp4", ".ogg", ".aac"):
        candidate = os.path.join(OUTPUT_DIR, filename_prefix + ext)
        if os.path.isfile(candidate):
            return candidate
    return None


def run_ytdlp_download(target_url, outtmpl, cookie_file=None, extractor_args=None):
    opts = {
        "quiet": True,
        "no_warnings": True,
        "format": "bestaudio[ext=m4a]/bestaudio/best",
        "outtmpl": outtmpl,
        "noplaylist": True,
        "socket_timeout": 25,
        "retries": 2,
        "fragment_retries": 2,
        "overwrites": True,
        "geo_bypass": True,
    }
    if cookie_file:
        opts["cookiefile"] = cookie_file
    if extractor_args:
        opts["extractor_args"] = extractor_args

    with YoutubeDL(opts) as ydl:
        info = ydl.extract_info(target_url, download=True)
        filepath = ydl.prepare_filename(info)
        return info, filepath


def search_soundcloud_best(search_term):
    opts = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "noplaylist": True,
        "socket_timeout": 25,
    }
    term_lower = search_term.lower()
    penalized = ("cover", "metal", "remix", "slowed", "reverb", "karaoke", "instrumental", "mashup", "parody", "koplo", "sped up", "nightcore", "dj ")
    words = [w for w in re.findall(r"[a-z0-9]+", term_lower) if len(w) >= 2]

    with YoutubeDL(opts) as ydl:
        res = ydl.extract_info(f"scsearch10:{search_term}", download=False)
        entries = [e for e in (res.get("entries") or []) if e and e.get("webpage_url")]
        if not entries:
            return None

        singles = [e for e in entries if 30 <= (e.get("duration") or 0) <= 720] or entries

        def score(entry):
            t = str(entry.get("title") or "").lower()
            s = sum(3 for w in words if w in t)
            for bad in penalized:
                if bad in t and bad not in term_lower:
                    s -= 5
            if "official" in t:
                s += 2
            return s

        singles.sort(key=score, reverse=True)
        return singles[0]


def convert_to_mp3(input_path, mp3_path):
    result = subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i", input_path,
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


# ============================================================
# MAIN PROCESS
# ============================================================

video_url = direct_url
title = fallback_title or query or direct_url or ""
video = {}
source_used = "youtube"
cookie_file = get_cookie_file()
errors = []

try:
    filename = uuid.uuid4().hex
    outtmpl = os.path.join(OUTPUT_DIR, filename + ".%(ext)s")
    info = None
    filepath = None

    # If no direct URL, try searching YouTube first
    if not video_url:
        try:
            search_opts = {
                "quiet": True,
                "no_warnings": True,
                "skip_download": True,
                "noplaylist": True,
                "socket_timeout": 25,
            }
            if cookie_file:
                search_opts["cookiefile"] = cookie_file
            with YoutubeDL(search_opts) as ydl:
                sr = ydl.extract_info(f"ytsearch1:{query}", download=False)
                entries = sr.get("entries") or []
                if entries:
                    video = entries[0]
                    video_url = video.get("webpage_url") or (
                        f"https://www.youtube.com/watch?v={video['id']}" if video.get("id") else None
                    )
                    title = video.get("title", title)
        except Exception as e:
            errors.append(f"ytsearch: {e}")

    # Attempts 1–3: YouTube strategies (cookies + alternate player clients)
    if video_url:
        strategies = []
        if cookie_file:
            strategies.append(("yt-cookies", cookie_file, None))
            strategies.append(("yt-cookies-tv", cookie_file, {"youtube": {"player_client": ["tv", "mweb", "web_safari"]}}))
        strategies.append(("yt-nocookie-alt", None, {"youtube": {"player_client": ["android_vr", "ios", "tv"]}}))

        for label, cfile, eargs in strategies:
            try:
                info, raw_path = run_ytdlp_download(video_url, outtmpl, cfile, eargs)
                filepath = find_downloaded_file(raw_path, filename)
                if filepath:
                    source_used = "youtube"
                    break
            except Exception as err:
                errors.append(f"{label}: {str(err)[:220]}")

    # Attempt 4: SoundCloud fallback (works reliably on Oracle Cloud / datacenter IPs)
    if not filepath:
        search_term = clean_search_title(fallback_title or title or query)
        if search_term:
            try:
                sc_entry = search_soundcloud_best(search_term)
                if sc_entry and sc_entry.get("webpage_url"):
                    sc_url = sc_entry["webpage_url"]
                    info, raw_path = run_ytdlp_download(sc_url, outtmpl, None, None)
                    filepath = find_downloaded_file(raw_path, filename)
                    if filepath:
                        source_used = "soundcloud"
                        video_url = sc_url
                        title = info.get("title") or sc_entry.get("title") or title
                        video["thumbnail"] = info.get("thumbnail") or sc_entry.get("thumbnail") or video.get("thumbnail", "")
                        video["uploader"] = info.get("uploader") or sc_entry.get("uploader") or "SoundCloud"
                        video["duration"] = info.get("duration") or sc_entry.get("duration") or 0
            except Exception as err:
                errors.append(f"soundcloud: {str(err)[:220]}")

    if not filepath:
        raise Exception(" | ".join(errors) if errors else "Audio tidak dapat diunduh")

    # Convert to MP3 128kbps
    mp3_path = os.path.join(OUTPUT_DIR, filename + ".mp3")
    convert_to_mp3(filepath, mp3_path)

    if os.path.exists(filepath) and os.path.abspath(filepath) != os.path.abspath(mp3_path):
        os.remove(filepath)

    if info:
        title = info.get("title", title)
        video_url = info.get("webpage_url", video_url)
        video["title"] = title
        video["thumbnail"] = info.get("thumbnail") or video.get("thumbnail", "")
        video["uploader"] = info.get("uploader") or info.get("channel") or video.get("uploader", "-")
        video["duration"] = info.get("duration") or video.get("duration", 0)

    print(f"::SOURCE::{source_used}", flush=True)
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
