import sys
import os
import json
import subprocess
import requests
import time

from urllib.parse import urlparse, parse_qs, quote
try:
    from yt_dlp import YoutubeDL
    HAS_YTDLP = True
except ImportError:
    YoutubeDL = None
    HAS_YTDLP = False

# ============================================================
# CONFIGURATION
# ============================================================

BASE_DIR = os.getcwd()

OUTPUT_DIR = os.path.join(BASE_DIR, "videos")
os.makedirs(OUTPUT_DIR, exist_ok=True)

REQUEST_TIMEOUT = 30

# COOKIE YOUTUBE
YOUTUBE_COOKIE_PATH = os.path.join(
    BASE_DIR,
    "cookiesyt.txt"
)

# COOKIE TIKTOK
TIKTOK_COOKIE_PATH = os.path.join(
    BASE_DIR,
    "tiktok_cookies.txt"
)

# COOKIE INSTAGRAM
IG_COOKIE_PATH = next(
    (
        p for p in (
            os.path.join(BASE_DIR, "ig_cookies"),
            os.path.join(BASE_DIR, "ig_cookies.txt")
        ) if os.path.isfile(p)
    ),
    None
)

# COOKIE FACEBOOK
FB_COOKIE_PATH = next(
    (
        p for p in (
            os.path.join(BASE_DIR, "fb_cookies.txt"),
            os.path.join(BASE_DIR, "cookiesfb.txt"),
            os.path.join(BASE_DIR, "fb_cookies")
        ) if os.path.isfile(p)
    ),
    None
)

# ============================================================
# LOGGER
# ============================================================

class QuietLogger:

    def debug(self, msg):
        pass

    def warning(self, msg):
        pass

    def error(self, msg):
        sys.stderr.write(f"[YTDLP ERROR] {msg}\n")
        sys.stderr.flush()


def log(message):

    sys.stderr.write(str(message) + "\n")
    sys.stderr.flush()


def emit(marker, data):

    if isinstance(data, (dict, list)):
        data = json.dumps(data, ensure_ascii=False)

    print(f"::{marker}::{data}", flush=True)


# ============================================================
# DEBUG
# ============================================================

log("DOWNLOADER START")
log(f"PATH: {BASE_DIR}")
log(f"OUTPUT: {OUTPUT_DIR}")


# ============================================================
# HTTP SESSION
# ============================================================

session = requests.Session()

session.headers.update({
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
    )
})


# ============================================================
# NORMALIZE YOUTUBE URL
# ============================================================

def normalize_youtube_url(url):

    try:

        parsed = urlparse(url)
        host = parsed.netloc.lower()

        video_id = None

        if "youtu.be" in host:

            video_id = parsed.path.strip("/").split("/")[0]

        elif (
            "youtube.com" in host or
            "youtube-nocookie.com" in host
        ):

            if parsed.path == "/watch":

                video_id = parse_qs(
                    parsed.query
                ).get("v", [None])[0]

            elif parsed.path.startswith(
                ("/shorts/", "/embed/", "/live/")
            ):

                parts = parsed.path.strip("/").split("/")

                if len(parts) > 1:
                    video_id = parts[1]

        if video_id:

            return (
                f"https://www.youtube.com/watch?v={video_id}"
            )

    except Exception as e:

        log(f"[URL NORMALIZE ERROR] {e}")

    return url


# ============================================================
# EXPAND URL
# ============================================================

def expand_url(url):

    normalized = normalize_youtube_url(url)

    if normalized != url:
        return normalized

    if (
        "youtube.com" in url or
        "youtu.be" in url
    ):
        return normalized

    try:

        response = session.get(
            url,
            allow_redirects=True,
            timeout=REQUEST_TIMEOUT
        )

        return response.url

    except Exception as e:

        log(f"[URL EXPAND ERROR] {e}")

        return url


# ============================================================
# CONVERT WHATSAPP MP4
# ============================================================

def convert_to_whatsapp_mp4(path):

    output = os.path.splitext(path)[0] + "_wa.mp4"

    cmd = [
        "ffmpeg",
        "-y",
        "-i", path,

        "-c:v", "libx264",
        "-profile:v", "baseline",
        "-level", "3.0",
        "-pix_fmt", "yuv420p",

        "-vf", "scale=480:-2",
        "-r", "30",

        "-c:a", "aac",
        "-b:a", "128k",

        "-movflags", "+faststart",

        output
    ]

    result = subprocess.run(
        cmd,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True
    )

    if (
        result.returncode != 0 or
        not os.path.exists(output)
    ):

        if os.path.exists(output):
            os.remove(output)

        raise Exception(
            "FFMPEG gagal convert: " +
            result.stderr[-1000:]
        )

    if os.path.exists(path):
        os.remove(path)

    return output


# ============================================================
# TIKTOK SLIDESHOW
# ============================================================

def tiktok_slideshow(url):

    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        log("[SLIDESHOW] playwright tidak terpasang, melewati slideshow browser")
        return False

    images = []

    with sync_playwright() as p:

        browser = p.chromium.launch(
            headless=True,
            args=["--no-sandbox"]
        )

        context = browser.new_context(
            user_agent="Mozilla/5.0 (iPhone)",
            viewport={
                "width": 390,
                "height": 844
            },
            is_mobile=True
        )

        page = context.new_page()

        try:

            page.goto(
                url,
                timeout=30000,
                wait_until="domcontentloaded"
            )

            time.sleep(3)

            imgs = page.query_selector_all("img")

            for img in imgs:

                src = img.get_attribute("src")

                if src and "tiktokcdn" in src:
                    images.append(src)

        finally:

            browser.close()

    images = list(dict.fromkeys(images))[:10]

    files = []

    for i, img in enumerate(images):

        filename = os.path.join(
            OUTPUT_DIR,
            f"tiktok_{i}.jpg"
        )

        response = session.get(
            img,
            timeout=REQUEST_TIMEOUT
        )

        response.raise_for_status()

        with open(filename, "wb") as f:
            f.write(response.content)

        files.append(os.path.abspath(filename))

    if not files:
        raise Exception("Slideshow gagal")

    emit("FILES", files)

    emit("INFO", {
        "title": "TikTok Slideshow",
        "uploader": "TikTok"
    })

    return True


# ============================================================
# INSTAGRAM FALLBACK
# ============================================================

def instagram_fallback(url):

    import re

    m = re.search(r"instagram\.com/(?:[^/]+/)?(reel|reels|p|tv)/([a-zA-Z0-9_-]+)", url)
    media_type = None
    shortcode = None
    if m:
        media_type = "reel" if m.group(1).lower() == "reels" else m.group(1).lower()
        shortcode = m.group(2)
    video_only = media_type in ("reel", "tv")
    deferred_image = None

    def _extract_video_urls_from_html(html):
        found = []
        for pattern in (
            r'<meta[^>]+(?:property|name)=["\'](?:og:video(?::secure_url|:url)?|twitter:player:stream)["\'][^>]+content=["\']([^"\']+)["\']',
            r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+(?:property|name)=["\'](?:og:video(?::secure_url|:url)?|twitter:player:stream)["\']',
            r'<(?:video|source)[^>]+src=["\']([^"\']+)["\']',
            r'"(?:video_url|playable_url_quality_hd|playable_url|browser_native_hd_url|browser_native_sd_url)"\s*:\s*"([^"]+)"'
        ):
            for match in re.findall(pattern, html, flags=re.IGNORECASE):
                u = (
                    match.replace("\\u0025", "%")
                    .replace("\\u0026", "&")
                    .replace("\\u003d", "=")
                    .replace("\\u002f", "/")
                    .replace("\\/", "/")
                    .replace("&amp;", "&")
                    .strip()
                )
                if u.startswith("http") and not re.search(r"\.(?:jpg|jpeg|png|webp)(?:\?|$)", u, flags=re.IGNORECASE):
                    found.append(u)
        return list(dict.fromkeys(found))

    def _save_video_from_url(video_url, headers=None):
        dl = session.get(video_url, headers=headers or {"User-Agent": "TelegramBot (like TwitterBot)", "Referer": "https://www.instagram.com/"}, timeout=REQUEST_TIMEOUT, allow_redirects=True)
        dl.raise_for_status()
        ctype = dl.headers.get("content-type", "").lower()
        if "text/html" in ctype or "image/" in ctype or len(dl.content) < 10000:
            return False
        filename = os.path.join(OUTPUT_DIR, f"instagram_{int(time.time() * 1000)}.mp4")
        with open(filename, "wb") as f:
            f.write(dl.content)
        try:
            final_file = convert_to_whatsapp_mp4(filename)
        except Exception:
            final_file = filename
        emit("FILE", os.path.abspath(final_file))
        emit("INFO", {"title": f"Instagram {'Reel' if media_type == 'reel' else 'Video'}", "uploader": "Instagram"})
        return True

    # 1) Embed HTML direct check (gets real video_url instead of thumbnail)
    if media_type and shortcode:
        for embed_url in (
            f"https://www.instagram.com/{media_type}/{shortcode}/embed/captioned/",
            f"https://www.instagram.com/{media_type}/{shortcode}/embed/"
        ):
            try:
                response = session.get(embed_url, headers={"Referer": "https://www.instagram.com/"}, timeout=20, allow_redirects=True)
                if response.ok and response.text:
                    for v_url in _extract_video_urls_from_html(response.text):
                        try:
                            if _save_video_from_url(v_url, headers={"Referer": "https://www.instagram.com/"}):
                                return True
                        except Exception:
                            pass
            except Exception as e:
                log(f"[IG EMBED ERROR] {e}")

    # 2) Rotating proxy fixers — prefer video strictly
    if media_type and shortcode:
        proxy_domains = (
            "www.kkinstagram.com",
            "d.ddinstagram.com",
            "www.ddinstagram.com",
            "d.vxinstagram.com",
            "www.vxinstagram.com"
        )
        for domain in proxy_domains:
            try:
                proxy_url = f"https://{domain}/{media_type}/{shortcode}/"
                response = session.get(
                    proxy_url,
                    headers={"User-Agent": "TelegramBot (like TwitterBot)"},
                    timeout=25,
                    allow_redirects=True
                )
                ctype = response.headers.get("content-type", "").lower()
                if "video/" in ctype and len(response.content) > 10000:
                    filename = os.path.join(OUTPUT_DIR, f"instagram_{int(time.time() * 1000)}.mp4")
                    with open(filename, "wb") as f:
                        f.write(response.content)
                    try:
                        final_file = convert_to_whatsapp_mp4(filename)
                    except Exception:
                        final_file = filename
                    emit("FILE", os.path.abspath(final_file))
                    emit("INFO", {"title": f"Instagram {'Reel' if media_type == 'reel' else 'Video'}", "uploader": "Instagram"})
                    return True
                if "text/html" in ctype and response.text:
                    for v_url in _extract_video_urls_from_html(response.text):
                        try:
                            if _save_video_from_url(v_url):
                                return True
                        except Exception:
                            pass
                if "image/" in ctype and len(response.content) > 2000 and not video_only and deferred_image is None:
                    ext = ".png" if "png" in ctype else ".jpg"
                    deferred_image = (response.content, ext)
            except Exception as e:
                log(f"[IG PROXY ERROR {domain}] {e}")

    # 3) Legacy web endpoint fallback
    try:
        headers = {"User-Agent": "Mozilla/5.0"}
        api = url.split("?")[0] + "?__a=1&__d=dis"
        response = session.get(api, headers=headers, timeout=15)
        response.raise_for_status()
        data = response.json()
        video_url = data["items"][0]["video_versions"][0]["url"]
        if _save_video_from_url(video_url, headers=headers):
            return True
    except Exception as e:
        log(f"[IG FALLBACK ERROR] {e}")

    # 4) Only return saved image for /p/ photo posts, never for /reel/ or /tv/
    if not video_only and deferred_image is not None:
        raw_bytes, ext = deferred_image
        filename = os.path.join(OUTPUT_DIR, f"instagram_{int(time.time() * 1000)}{ext}")
        with open(filename, "wb") as f:
            f.write(raw_bytes)
        emit("FILE", os.path.abspath(filename))
        emit("INFO", {"title": "Instagram Post", "uploader": "Instagram"})
        return True

    return False


# ============================================================
# YTDLP DOWNLOAD
# ============================================================

def download_video(url):

    if not HAS_YTDLP:
        log("[YTDLP] Modul yt_dlp tidak terpasang, lanjut ke fallback API")
        return False

    is_youtube = (
        "youtube.com" in url or
        "youtu.be" in url
    )

    is_tiktok = "tiktok.com" in url
    is_instagram = "instagram.com" in url
    is_facebook = any(
        d in url.lower() for d in ("facebook.com", "fb.watch", "fb.com", "fb.gg")
    )

    opts = {

        "format": (
            "best[ext=mp4][height<=720]/"
            "bestvideo[ext=mp4][height<=720]+bestaudio[ext=m4a]/"
            "best[ext=mp4]/best"
        ),

        "merge_output_format": "mp4",

        "outtmpl": os.path.join(
            OUTPUT_DIR,
            "%(id)s.%(ext)s"
        ),

        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,

        "logger": QuietLogger(),

        "socket_timeout": 30,

        "retries": 2,
        "fragment_retries": 2,

        "continuedl": True,
        "overwrites": True
    }

    # ========================================================
    # YOUTUBE CONFIGURATION + COOKIE
    # ========================================================

    if is_youtube:

        opts["http_headers"] = {

            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 Chrome/131.0.0.0 "
                "Safari/537.36"
            ),

            "Referer": "https://www.youtube.com/"
        }

        opts["extractor_args"] = {
            "youtube": {
                "player_client": ["android", "ios", "web"]
            }
        }

        if os.path.isfile(YOUTUBE_COOKIE_PATH):

            opts["cookiefile"] = YOUTUBE_COOKIE_PATH

            log("[YOUTUBE] Cookie ditemukan")

        else:

            log(
                "[YOUTUBE] Cookie tidak ditemukan: " +
                YOUTUBE_COOKIE_PATH
            )

    # ========================================================
    # TIKTOK CONFIGURATION + COOKIE
    # ========================================================

    elif is_tiktok:

        opts["http_headers"] = {

            "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",

            "Referer": "https://www.tiktok.com/"
        }

        opts["extractor_args"] = {

            "tiktok": {
                "api_hostname": (
                    "api16-normal-c-useast1a.tiktokv.com"
                )
            }
        }

        if os.path.isfile(TIKTOK_COOKIE_PATH):

            opts["cookiefile"] = TIKTOK_COOKIE_PATH

            log("[TIKTOK] Cookie ditemukan")

    elif is_instagram:

        if IG_COOKIE_PATH:

            opts["cookiefile"] = IG_COOKIE_PATH

            log("[INSTAGRAM] Cookie ditemukan")

    elif is_facebook:

        opts["http_headers"] = {
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 Chrome/131.0.0.0 "
                "Safari/537.36"
            ),
            "Referer": "https://www.facebook.com/"
        }

        if FB_COOKIE_PATH:

            opts["cookiefile"] = FB_COOKIE_PATH

            log("[FACEBOOK] Cookie ditemukan")

    # ========================================================
    # RETRY (WITH COOKIE -> AUTOMATICALLY RETRY WITHOUT COOKIE)
    # ========================================================

    attempt_configs = [dict(opts)]
    if "cookiefile" in opts:
        opts_no_cookie = dict(opts)
        opts_no_cookie.pop("cookiefile", None)
        attempt_configs.append(opts_no_cookie)
    else:
        attempt_configs.append(dict(opts))

    for attempt, current_opts in enumerate(attempt_configs):

        try:

            log(
                f"[YTDLP] Download attempt {attempt + 1}" +
                (" (tanpa cookie)" if ("cookiefile" in opts and "cookiefile" not in current_opts) else "")
            )

            with YoutubeDL(current_opts) as ydl:

                info = ydl.extract_info(
                    url,
                    download=True
                )

                if not info:

                    raise Exception(
                        "Informasi video kosong"
                    )

                candidates = []

                if info.get("requested_downloads"):

                    for item in info["requested_downloads"]:

                        filepath = item.get("filepath")

                        if filepath:
                            candidates.append(filepath)

                if info.get("filepath"):
                    candidates.append(info["filepath"])

                candidates.append(
                    ydl.prepare_filename(info)
                )

                file_path = next(
                    (
                        os.path.abspath(f)
                        for f in candidates
                        if f and os.path.isfile(f)
                    ),
                    None
                )

            if not file_path:

                raise Exception(
                    "File hasil download tidak ditemukan"
                )

            log(f"[DOWNLOADED] {file_path}")

            extension = os.path.splitext(
                file_path
            )[1].lower()

            if extension in (
                ".mp4",
                ".mkv",
                ".webm",
                ".mov",
                ".avi"
            ):

                final_file = convert_to_whatsapp_mp4(
                    file_path
                )

            else:

                final_file = file_path

            emit(
                "FILE",
                os.path.abspath(final_file)
            )

            emit("INFO", {

                "title": info.get("title"),

                "uploader": info.get("uploader"),

                "duration": info.get("duration"),

                "thumbnail": info.get("thumbnail"),

                "view_count": info.get("view_count")
            })

            log("[DOWNLOAD SUCCESS]")

            return True

        except Exception as e:

            error_message = str(e)

            log(
                f"[YTDLP RETRY {attempt}] {error_message}"
            )

            if "429" in error_message and "cookiefile" not in current_opts:

                log(
                    "[RATE LIMIT] YouTube membatasi permintaan."
                )

                return False

            if (
                "Sign in to confirm" in error_message or
                "confirm you're not a bot" in error_message
            ):

                if attempt + 1 < len(attempt_configs) and "cookiefile" in current_opts:
                    log("[YOUTUBE AUTH] Cookie gagal, mencoba ulang tanpa cookie...")
                    continue

                log(
                    "[YOUTUBE AUTH] YouTube meminta verifikasi."
                )

                return False

            if attempt + 1 < len(attempt_configs):

                time.sleep(2)

    return False


# ============================================================
# TIKTOK API FALLBACK
# ============================================================

def _normalize_tikwm_url(raw_url):
    u = str(raw_url or "").strip()
    if not u:
        return ""
    if u.startswith("//"):
        return "https:" + u
    if u.startswith("/"):
        return "https://www.tikwm.com" + u
    return u


def tiktok_api_fallback(url):

    tikwm_headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
        ),
        "Referer": "https://www.tikwm.com/",
        "Accept": "application/json, text/plain, */*"
    }

    payload = None
    # 1) TikWM API POST (hd=1) -> fallback GET
    for method in ("POST", "GET"):
        try:
            if method == "POST":
                response = session.post(
                    "https://www.tikwm.com/api/",
                    data={"url": url, "hd": 1},
                    headers=tikwm_headers,
                    timeout=20
                )
            else:
                response = session.get(
                    "https://www.tikwm.com/api/",
                    params={"url": url, "hd": 1},
                    headers=tikwm_headers,
                    timeout=20
                )
            response.raise_for_status()
            candidate = response.json()
            if candidate.get("code") == 0 and candidate.get("data"):
                payload = candidate
                break
        except Exception as e:
            log(f"[TIKWM API {method} ERROR] {e}")

    if payload:
        data = payload.get("data") or {}
        images = data.get("images") or []
        if images:
            files = []
            for idx, img_url in enumerate(images[:10]):
                full_img_url = _normalize_tikwm_url(img_url)
                if not full_img_url:
                    continue
                try:
                    filename = os.path.join(OUTPUT_DIR, f"tiktok_{int(time.time() * 1000)}_{idx}.jpg")
                    img_res = session.get(full_img_url, headers={"Referer": "https://www.tikwm.com/"}, timeout=REQUEST_TIMEOUT)
                    img_res.raise_for_status()
                    ctype = img_res.headers.get("content-type", "").lower()
                    if "text/html" in ctype or len(img_res.content) < 2000:
                        continue
                    with open(filename, "wb") as f:
                        f.write(img_res.content)
                    files.append(os.path.abspath(filename))
                except Exception as e:
                    log(f"[TIKWM IMAGE ERROR] {e}")
            if files:
                emit("FILES", files)
                emit("INFO", {
                    "title": data.get("title") or "TikTok Slideshow",
                    "uploader": (data.get("author") or {}).get("nickname") or "TikTok"
                })
                return True

        for key in ("hdplay", "play", "wmplay"):
            play_url = _normalize_tikwm_url(data.get(key))
            if not play_url:
                continue
            try:
                filename = os.path.join(OUTPUT_DIR, f"tiktok_{int(time.time() * 1000)}.mp4")
                video = session.get(play_url, headers={"Referer": "https://www.tikwm.com/"}, timeout=REQUEST_TIMEOUT)
                video.raise_for_status()
                ctype = video.headers.get("content-type", "").lower()
                if "text/html" in ctype or len(video.content) < 20000:
                    log(f"[TIKWM SKIP] Respons {key} bukan video valid ({ctype}, {len(video.content)} bytes)")
                    continue
                with open(filename, "wb") as f:
                    f.write(video.content)
                emit("FILE", os.path.abspath(filename))
                emit("INFO", {
                    "title": data.get("title") or "TikTok Video",
                    "uploader": (data.get("author") or {}).get("nickname") or "TikTok",
                    "view_count": data.get("play_count") or 0
                })
                return True
            except Exception as e:
                log(f"[TIKWM {key.upper()} ERROR] {e}")

    return False


# ============================================================
# MAIN
# ============================================================

if __name__ == "__main__":

    if len(sys.argv) < 2:

        log("[ERROR] URL tidak ditemukan")

        sys.exit(1)

    original_url = sys.argv[1].strip()

    url = expand_url(original_url)

    log(f"[URL] {url}")

    # TIKTOK SLIDESHOW

    if (
        "tiktok.com" in url and
        "/photo/" in url
    ):

        try:

            if tiktok_slideshow(url):
                sys.exit(0)

        except Exception as e:

            log(f"[SLIDESHOW ERROR] {e}")

    # DOWNLOAD UTAMA

    if download_video(url):
        sys.exit(0)

    # TIKTOK FALLBACK

    if "tiktok.com" in url:

        if tiktok_api_fallback(url):
            sys.exit(0)

    # INSTAGRAM FALLBACK

    if "instagram.com" in url:

        if instagram_fallback(url):
            sys.exit(0)

    log("[DOWNLOAD FAILED]")

    sys.exit(1)
