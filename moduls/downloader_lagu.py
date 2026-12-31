import sys
import os
import re
import subprocess
import tempfile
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
expected_duration = 0
query = ""
allow_soundcloud = True

i = 0
while i < len(args):
    if args[i] == "--url" and i + 1 < len(args):
        direct_url = args[i + 1].strip()
        i += 2
    elif args[i] == "--title" and i + 1 < len(args):
        fallback_title = args[i + 1].strip()
        i += 2
    elif args[i] == "--duration" and i + 1 < len(args):
        try:
            expected_duration = max(0, int(float(args[i + 1].strip())))
        except Exception:
            expected_duration = 0
        i += 2
    elif args[i] == "--no-soundcloud":
        allow_soundcloud = False
        i += 1
    else:
        query = (query + " " + args[i]).strip()
        i += 1

if not direct_url and query.startswith(("http://", "https://")):
    direct_url = query
    query = ""

if not fallback_title and query:
    fallback_title = query

if not direct_url and not query and fallback_title:
    query = fallback_title

if not direct_url and not query:
    print("::ERROR::Query atau URL kosong", flush=True)
    sys.exit(1)


# ============================================================
# HELPERS
# ============================================================

def clean_search_title(raw_title):
    cleaned = str(raw_title or "")
    cleaned = re.sub(r"[\(\[\{][^)\]\}]*(official|music video|lyric|lirik|audio|mv|hd|4k|video|klip|ft\.?|feat\.?)[^)\]\}]*[\)\]\}]", " ", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\|\s*(official|music video|lyric|lirik|audio|mv|hd|4k).*", " ", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\b(official\s*(music\s*video|lyric\s*video|video|audio|mv|visualizer)|lyric\s*video|video\s*lirik)\b", " ", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned or str(raw_title or "").strip()


def get_cookie_file():
    project_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    for base in (os.getcwd(), project_root):
        for candidate in ("cookiesyt.txt", "ytcookies.txt"):
            p = os.path.abspath(os.path.join(base, candidate))
            if os.path.isfile(p) and os.path.getsize(p) > 0:
                return p
    return None


LOGIN_COOKIE_NAMES = {"LOGIN_INFO", "SID", "SAPISID", "__Secure-1PSID", "__Secure-3PSID"}


def sanitize_netscape_cookie_file(src_path):
    """Normalize a Netscape cookie file (BOM, CRLF, header, wrapped lines) into a 0600 temp file.

    Returns (temp_path_or_None, stats_dict). Never returns or logs cookie values.
    """
    stats = {
        "rows": 0,
        "dropped": 0,
        "wrapped": 0,
        "header_ok": False,
        "has_bom": False,
        "has_login": False,
    }
    if not src_path or not os.path.isfile(src_path):
        return None, stats

    with open(src_path, "rb") as f:
        raw_bytes = f.read()

    if raw_bytes.startswith(b"\xef\xbb\xbf"):
        stats["has_bom"] = True
        raw_bytes = raw_bytes[3:]

    text = raw_bytes.decode("utf-8", errors="ignore")
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    raw_lines = text.split("\n")

    if raw_lines:
        first_line = raw_lines[0].strip()
        if re.match(r"^#\s*(?:Netscape\s+)?HTTP\s+Cookie\s+File\b", first_line, flags=re.IGNORECASE):
            stats["header_ok"] = True

    assembled = []
    for raw_ln in raw_lines:
        line = raw_ln.rstrip("\n")
        stripped = line.strip()
        if not stripped:
            continue
        is_httponly = stripped.startswith("#HttpOnly_")
        if stripped.startswith("#") and not is_httponly:
            continue

        # Repair accidental line-wraps produced when pasting long cookie rows in nano/editors
        if "\t" not in line and not is_httponly and assembled:
            prev = assembled[-1]
            prev_cols = prev.split("\t")
            is_single_token = not re.search(r"\s", stripped)
            if len(prev_cols) < 7 or (len(prev_cols) == 7 and is_single_token):
                assembled[-1] = prev + stripped
                stats["wrapped"] += 1
                continue

        # Handle pasted rows where leading whitespace preceded domain/#HttpOnly_
        if is_httponly or stripped.startswith("."):
            assembled.append(stripped)
        else:
            assembled.append(line.lstrip())

    valid_rows = []
    cookie_names = set()
    for row in assembled:
        parts = row.split("\t")
        if len(parts) > 7:
            parts = parts[:6] + ["\t".join(parts[6:])]
        if len(parts) != 7:
            stats["dropped"] += 1
            continue

        domain_raw = parts[0].strip()
        http_only = False
        if domain_raw.startswith("#HttpOnly_"):
            http_only = True
            domain_clean = domain_raw[len("#HttpOnly_"):]
        else:
            domain_clean = domain_raw

        if not domain_clean or re.search(r"\s", domain_clean) or ("." not in domain_clean and domain_clean != "localhost"):
            stats["dropped"] += 1
            continue

        include_sub = parts[1].strip().upper()
        if include_sub not in ("TRUE", "FALSE"):
            include_sub = "TRUE" if domain_clean.startswith(".") else "FALSE"

        cookie_path = parts[2].strip() or "/"
        secure = parts[3].strip().upper()
        if secure not in ("TRUE", "FALSE"):
            secure = "FALSE"

        expires_raw = parts[4].strip()
        expires = expires_raw if expires_raw.isdigit() else "0"

        name = parts[5].strip()
        if not name:
            stats["dropped"] += 1
            continue

        value = parts[6].strip()
        domain_out = f"#HttpOnly_{domain_clean}" if http_only else domain_clean
        valid_rows.append("\t".join([domain_out, include_sub, cookie_path, secure, expires, name, value]))
        cookie_names.add(name)

    stats["rows"] = len(valid_rows)
    stats["has_login"] = bool(cookie_names & LOGIN_COOKIE_NAMES)

    if not valid_rows:
        return None, stats

    fd, tmp_path = tempfile.mkstemp(prefix="yt_cookies_", suffix=".txt")
    try:
        os.chmod(tmp_path, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as out:
            out.write("# Netscape HTTP Cookie File\n")
            for r in valid_rows:
                out.write(r + "\n")
    except Exception:
        try:
            os.close(fd)
        except Exception:
            pass
        try:
            os.unlink(tmp_path)
        except Exception:
            pass
        raise

    return tmp_path, stats


def find_downloaded_file(filepath, filename_prefix):
    if filepath and os.path.isfile(filepath):
        return filepath
    for ext in (".webm", ".m4a", ".opus", ".mp3", ".mp4", ".ogg", ".aac"):
        candidate = os.path.join(OUTPUT_DIR, filename_prefix + ext)
        if os.path.isfile(candidate):
            return candidate
    return None


def probe_duration_seconds(file_path):
    try:
        res = subprocess.run(
            [
                "ffprobe",
                "-v", "error",
                "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1",
                file_path,
            ],
            capture_output=True,
            text=True,
            timeout=15,
        )
        val = float((res.stdout or "").strip() or 0)
        return val if val > 0 else 0
    except Exception:
        return 0


def is_snipped_preview(actual_duration, target_duration=0):
    try:
        actual = float(actual_duration or 0)
    except Exception:
        actual = 0
    if actual <= 0:
        return False
    if target_duration >= 60:
        return actual < max(45.0, target_duration * 0.45)
    return actual <= 32.0


_JS_RUNTIME_CACHE = None


def detect_js_runtime_info():
    global _JS_RUNTIME_CACHE
    if _JS_RUNTIME_CACHE is not None:
        return _JS_RUNTIME_CACHE
    import importlib.util
    import shutil
    home = os.path.expanduser("~")
    candidates = [
        ("deno", [shutil.which("deno"), os.path.join(home, ".deno/bin/deno"), "/usr/local/bin/deno"]),
        ("node", [shutil.which("node"), "/usr/local/bin/node", "/usr/bin/node"]),
        ("bun", [shutil.which("bun"), os.path.join(home, ".bun/bin/bun")]),
        ("quickjs", [shutil.which("qjs")]),
    ]
    runtimes = {}
    summary_parts = []
    for name, paths in candidates:
        exe = next((p for p in paths if p and os.path.isfile(p) and os.access(p, os.X_OK)), None)
        if not exe:
            continue
        ver = "?"
        try:
            res = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=4)
            out = (res.stdout or res.stderr or "").strip().splitlines()
            if out:
                ver = out[0].strip()[:24]
        except Exception:
            pass
        runtimes[name] = {"path": exe}
        summary_parts.append(f"{name}={ver}")
    has_ejs = importlib.util.find_spec("yt_dlp_ejs") is not None
    ejs_ver = ""
    if has_ejs:
        try:
            import importlib.metadata as _ilm
            ejs_ver = _ilm.version("yt-dlp-ejs")
        except Exception:
            ejs_ver = "yes"
    summary = (" ".join(summary_parts) if summary_parts else "none") + (f" ejs={ejs_ver}" if ejs_ver else " ejs=False")
    _JS_RUNTIME_CACHE = (runtimes, summary)
    return _JS_RUNTIME_CACHE


class _YtdlpWarnLogger:
    def __init__(self):
        self.warnings = []

    def debug(self, msg):
        pass

    def info(self, msg):
        pass

    def warning(self, msg):
        clean = str(msg or "").replace("\n", " ").strip()
        if clean and clean not in self.warnings and len(self.warnings) < 6:
            self.warnings.append(clean[:200])

    def error(self, msg):
        pass


def run_ytdlp_download(target_url, outtmpl, cookie_file=None, extractor_args=None):
    import yt_dlp as _ytdlp_mod
    yt_ver = str(getattr(getattr(_ytdlp_mod, "version", None), "__version__", "") or "")
    runtimes, _ = detect_js_runtime_info()
    warn_logger = _YtdlpWarnLogger()
    opts = {
        "quiet": True,
        "no_warnings": False,
        "logger": warn_logger,
        "format": "bestaudio[ext=m4a]/bestaudio*/ba/best/b/bv*+ba",
        "outtmpl": outtmpl,
        "noplaylist": True,
        "socket_timeout": 25,
        "retries": 2,
        "fragment_retries": 2,
        "overwrites": True,
        "geo_bypass": True,
    }
    if yt_ver >= "2025.11.01" and runtimes:
        opts["js_runtimes"] = runtimes
        opts["remote_components"] = {"ejs:github"}
    if cookie_file:
        opts["cookiefile"] = cookie_file
    if extractor_args:
        opts["extractor_args"] = extractor_args

    try:
        with YoutubeDL(opts) as ydl:
            info = ydl.extract_info(target_url, download=True)
            filepath = ydl.prepare_filename(info)
            return info, filepath, warn_logger.warnings
    except Exception as exc:
        exc._ytdlp_warnings = warn_logger.warnings  # type: ignore[attr-defined]
        raise


def is_full_soundcloud_entry(entry, target_duration=0):
    if not entry or not entry.get("webpage_url"):
        return False
    dur = float(entry.get("duration") or 0)
    if dur < 45 or dur > 720:
        return False
    if target_duration >= 60 and dur < max(45.0, target_duration * 0.45):
        return False
    url = str(entry.get("url") or "")
    if "/preview/" in url:
        return False
    formats = entry.get("formats") or []
    if formats:
        has_full_fmt = any(
            "/preview/" not in str(f.get("url") or "")
            and "preview" not in str(f.get("format_id") or "").lower()
            for f in formats
        )
        if not has_full_fmt:
            return False
    return True


def search_soundcloud_candidates(search_term, target_duration=0):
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

    queries = [search_term]
    no_dash = re.sub(r"\s*[-–|]\s*", " ", search_term).strip()
    if no_dash and no_dash not in queries:
        queries.append(no_dash)
    parts = [p.strip() for p in re.split(r"\s*[-–]\s*", search_term) if p.strip()]
    if len(parts) >= 2 and len(parts[1]) >= 3:
        queries.append(f"{parts[1]} {parts[0]}")

    collected = []
    seen_urls = set()

    with YoutubeDL(opts) as ydl:
        for q in queries:
            try:
                res = ydl.extract_info(f"scsearch15:{q}", download=False)
                for e in (res.get("entries") or []):
                    if not is_full_soundcloud_entry(e, target_duration):
                        continue
                    wurl = e.get("webpage_url")
                    if wurl in seen_urls:
                        continue
                    seen_urls.add(wurl)
                    collected.append(e)
            except Exception:
                pass
            if len(collected) >= 5:
                break

    if not collected:
        return []

    def score(entry):
        t = str(entry.get("title") or "").lower()
        s = sum(3 for w in words if w in t)
        for bad in penalized:
            if bad in t and bad not in term_lower:
                s -= 5
        if "official" in t:
            s += 2
        if target_duration >= 60 and entry.get("duration"):
            diff = abs(float(entry.get("duration")) - target_duration)
            if diff <= 15:
                s += 5
            elif diff <= 35:
                s += 2
        return s

    collected.sort(key=score, reverse=True)
    return collected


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
raw_cookie_file = get_cookie_file()
cookie_file = None
cookie_tmp_file = None
cookie_stats = None
errors = []

try:
    if raw_cookie_file:
        try:
            cookie_tmp_file, cookie_stats = sanitize_netscape_cookie_file(raw_cookie_file)
            cookie_file = cookie_tmp_file
        except Exception as ce:
            sys.stderr.write(f"[downloader_lagu] cookie sanitize gagal: {str(ce)[:120]}\n")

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
                    if not expected_duration and video.get("duration"):
                        expected_duration = int(video.get("duration") or 0)
        except Exception as e:
            errors.append(f"ytsearch: {e}")

    # Attempts 1–6: YouTube strategies (cookies + alternate player clients)
    if video_url:
        try:
            import yt_dlp as _yt_dbg
            cs = cookie_stats or {}
            has_login = bool(cs.get("has_login"))
            extra_diag = (
                f" rows={cs.get('rows', 0)} dropped={cs.get('dropped', 0)}"
                f" wrapped={cs.get('wrapped', 0)} header_ok={cs.get('header_ok', False)}"
                f" bom={cs.get('has_bom', False)}"
                if raw_cookie_file else ""
            )
            _, rt_summary = detect_js_runtime_info()
            sys.stderr.write(
                f"[downloader_lagu] py={sys.version.split()[0]}"
                f" yt-dlp={getattr(getattr(_yt_dbg, 'version', None), '__version__', '?')}"
                f" cookie={bool(cookie_file)} login_cookie={has_login}{extra_diag} js=({rt_summary})\n"
            )
        except Exception:
            pass
        strategies = []
        if cookie_file:
            strategies.append(("yt-cookies", cookie_file, None))
            strategies.append(("yt-cookies-js-tv", cookie_file, {"youtube": {"player_js_variant": ["tv"]}}))
            strategies.append(("yt-cookies-js-tce", cookie_file, {"youtube": {"player_client": ["mweb", "web_safari", "web"], "player_js_variant": ["tce"]}}))
            strategies.append(("yt-cookies-tv-es6", cookie_file, {"youtube": {"player_client": ["tv_downgraded", "web_embedded"], "player_js_variant": ["tv_es6"]}}))
        strategies.append(("yt-nocookie-android", None, {"youtube": {"player_client": ["android", "ios"]}}))
        strategies.append(("yt-nocookie-alt", None, {"youtube": {"player_client": ["android_vr", "web_embedded", "mweb"]}}))
        strategies.append(("yt-nocookie-web", None, {"youtube": {"player_client": ["web_safari", "mweb"]}}))

        logged_warns = False
        for label, cfile, eargs in strategies:
            try:
                info, raw_path, _warns = run_ytdlp_download(video_url, outtmpl, cfile, eargs)
                filepath = find_downloaded_file(raw_path, filename)
                if filepath:
                    source_used = "youtube"
                    break
            except Exception as err:
                short_err = str(err).replace("\n", " ")[:180]
                warns = list(getattr(err, "_ytdlp_warnings", None) or [])
                warn_suffix = ""
                if warns and (not logged_warns or "Requested format" in short_err):
                    logged_warns = True
                    warn_suffix = " | warn=" + " ;; ".join(warns[:3])
                sys.stderr.write(f"[downloader_lagu] {label} gagal: {short_err}{warn_suffix}\n")
                errors.append(f"{label}: {short_err}")

    # Attempt 5: SoundCloud full-track fallback (skipped when --no-soundcloud is set)
    if allow_soundcloud and not filepath:
        search_term = clean_search_title(fallback_title or title or query)
        if search_term:
            try:
                sc_candidates = search_soundcloud_candidates(search_term, expected_duration)
                for idx, sc_entry in enumerate(sc_candidates[:5]):
                    sc_url = sc_entry.get("webpage_url")
                    if not sc_url:
                        continue
                    try:
                        cand_prefix = f"{filename}_sc{idx}"
                        cand_tmpl = os.path.join(OUTPUT_DIR, cand_prefix + ".%(ext)s")
                        cand_info, cand_raw, _sc_warns = run_ytdlp_download(sc_url, cand_tmpl, None, None)
                        cand_path = find_downloaded_file(cand_raw, cand_prefix)
                        if not cand_path:
                            continue
                        actual_dur = probe_duration_seconds(cand_path) or float(cand_info.get("duration") or sc_entry.get("duration") or 0)
                        if is_snipped_preview(actual_dur, expected_duration):
                            try:
                                os.remove(cand_path)
                            except Exception:
                                pass
                            errors.append(f"soundcloud-preview-skipped: {int(actual_dur)}s")
                            continue

                        filepath = cand_path
                        info = cand_info
                        source_used = "soundcloud"
                        video_url = sc_url
                        title = info.get("title") or sc_entry.get("title") or title
                        video["thumbnail"] = info.get("thumbnail") or sc_entry.get("thumbnail") or video.get("thumbnail", "")
                        video["uploader"] = info.get("uploader") or sc_entry.get("uploader") or "SoundCloud"
                        video["duration"] = int(actual_dur or info.get("duration") or sc_entry.get("duration") or 0)
                        break
                    except Exception as inner_err:
                        errors.append(f"soundcloud-cand{idx}: {str(inner_err)[:160]}")
            except Exception as err:
                errors.append(f"soundcloud: {str(err)[:220]}")

    if not filepath:
        raise Exception(" | ".join(errors) if errors else "Audio tidak dapat diunduh")

    # Convert to MP3 128kbps
    mp3_path = os.path.join(OUTPUT_DIR, filename + ".mp3")
    convert_to_mp3(filepath, mp3_path)

    if os.path.exists(filepath) and os.path.abspath(filepath) != os.path.abspath(mp3_path):
        os.remove(filepath)

    final_dur = probe_duration_seconds(mp3_path)
    if is_snipped_preview(final_dur, expected_duration):
        try:
            os.remove(mp3_path)
        except Exception:
            pass
        raise Exception(f"Audio hasil download hanya potongan preview ({int(final_dur)}s)")

    if info:
        title = info.get("title", title)
        video_url = info.get("webpage_url", video_url)
        video["title"] = title
        video["thumbnail"] = info.get("thumbnail") or video.get("thumbnail", "")
        video["uploader"] = info.get("uploader") or info.get("channel") or video.get("uploader", "-")
        video["duration"] = int(final_dur or info.get("duration") or video.get("duration", 0))

    print(f"::SOURCE::{source_used}", flush=True)
    print(f"::SUCCESS::{mp3_path}", flush=True)

except Exception as e:
    print(f"::ERROR::{str(e)}", flush=True)

finally:
    if cookie_tmp_file and os.path.exists(cookie_tmp_file):
        try:
            os.remove(cookie_tmp_file)
        except Exception:
            pass
    if video_url:
        print(f"::TITLE::{title}", flush=True)
        print(f"::URL::{video_url}", flush=True)
        print(f"::THUMB::{video.get('thumbnail', '')}", flush=True)
        print(f"::UPLOADER::{video.get('uploader', '-')}", flush=True)
        print(f"::DURATION::{video.get('duration', 0)}", flush=True)
