import axios from 'axios';
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import util from 'util';
import crypto from 'crypto';

const execFilePromise = util.promisify(execFile);
const pythonCmd = process.platform === 'win32' ? 'py' : 'python3';
const DEFAULT_OUT_DIR = '/tmp/audios';

let cachedScClientId = null;
let cachedScClientIdAt = 0;
const SC_CLIENT_ID_TTL = 6 * 60 * 60 * 1000;

let pythonYtdlpAvailable = null;
let pythonYtdlpCheckedAt = 0;
let cliYtdlpAvailable = null;
let cliYtdlpCheckedAt = 0;

function ensureDir(dir) {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
}

export function cleanSearchTitle(rawTitle = '') {
    let cleaned = String(rawTitle || '');
    cleaned = cleaned.replace(
        /[\(\[\{][^)\]\}]*(official|music video|lyric|lirik|audio|mv|hd|4k|video|klip|ft\.?|feat\.?)[^)\]\}]*[\)\]\}]|(\|\s*(official|music video|lyric|lirik|audio|mv|hd|4k).*)/gi,
        ' '
    );
    cleaned = cleaned.replace(/\b(official\s*(music\s*video|lyric\s*video|video|audio|mv|visualizer)|lyric\s*video|video\s*lirik)\b/gi, ' ');
    cleaned = cleaned.replace(/[^\p{L}\p{N}\s\-']/gu, ' ');
    cleaned = cleaned.replace(/\s+/g, ' ').trim();
    return cleaned || String(rawTitle || '').trim();
}

async function hasPythonYtdlp() {
    const now = Date.now();
    if (pythonYtdlpAvailable !== null && now - pythonYtdlpCheckedAt < 10 * 60 * 1000) {
        return pythonYtdlpAvailable;
    }
    try {
        await execFilePromise(pythonCmd, ['-c', 'import yt_dlp'], { timeout: 5000 });
        pythonYtdlpAvailable = true;
    } catch {
        pythonYtdlpAvailable = false;
    }
    pythonYtdlpCheckedAt = now;
    return pythonYtdlpAvailable;
}

async function hasCliYtdlp() {
    const now = Date.now();
    if (cliYtdlpAvailable !== null && now - cliYtdlpCheckedAt < 10 * 60 * 1000) {
        return cliYtdlpAvailable;
    }
    try {
        await execFilePromise('yt-dlp', ['--version'], { timeout: 5000 });
        cliYtdlpAvailable = true;
    } catch {
        cliYtdlpAvailable = false;
    }
    cliYtdlpCheckedAt = now;
    return cliYtdlpAvailable;
}

async function probeAudioDurationSeconds(filePath) {
    try {
        const { stdout } = await execFilePromise('ffprobe', [
            '-v', 'error',
            '-show_entries', 'format=duration',
            '-of', 'default=noprint_wrappers=1:nokey=1',
            filePath
        ], { timeout: 10_000 });
        const sec = parseFloat(String(stdout || '').trim());
        return Number.isFinite(sec) && sec > 0 ? sec : 0;
    } catch {
        return 0;
    }
}

export function isSnippedDurationMismatch(actualSeconds = 0, expectedDuration = 0) {
    const actual = Number(actualSeconds) || 0;
    const expected = Number(expectedDuration) || 0;
    if (actual <= 0) return false;
    if (expected >= 60) {
        // SoundCloud Go+ preview snippets are ~30s even though the real song is >1m
        const minAcceptable = Math.max(45, expected * 0.45);
        return actual < minAcceptable;
    }
    // Even if expected duration is unknown, a 28-31s track is almost always a Go+ preview
    return actual <= 32;
}

export function isPlayableFullSoundCloudTrack(track, expectedDuration = 0) {
    if (!track || !Array.isArray(track.media?.transcodings) || !track.media.transcodings.length) {
        return false;
    }
    if (String(track.policy || '').toUpperCase() === 'SNIP' || track.snipped === true) {
        return false;
    }
    const durSec = (Number(track.duration) || 0) / 1000;
    if (durSec < 45 || durSec > 900) return false;
    if (expectedDuration >= 60 && durSec < Math.max(45, expectedDuration * 0.45)) {
        return false;
    }
    const fullTranscodings = getFullSoundCloudTranscodings(track);
    return fullTranscodings.length > 0;
}

export function getFullSoundCloudTranscodings(track) {
    const list = Array.isArray(track?.media?.transcodings) ? track.media.transcodings : [];
    const nonSnipped = list.filter(t =>
        t &&
        t.url &&
        t.snipped !== true &&
        !/\/preview\//i.test(String(t.url))
    );
    return [
        ...nonSnipped.filter(t => t.format?.protocol === 'progressive'),
        ...nonSnipped.filter(t => t.format?.protocol === 'hls' && String(t.format?.mime_type || '').includes('mpeg')),
        ...nonSnipped
    ];
}

async function getSoundCloudClientId(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && cachedScClientId && now - cachedScClientIdAt < SC_CLIENT_ID_TTL) {
        return cachedScClientId;
    }

    const home = await axios.get('https://soundcloud.com', {
        timeout: 12_000,
        headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
    });

    const scriptUrls = [
        ...String(home.data || '').matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"']+\.js/g)
    ].map(m => m[0]);

    for (const sUrl of scriptUrls.reverse().slice(0, 8)) {
        try {
            const js = await axios.get(sUrl, {
                timeout: 12_000,
                headers: { 'User-Agent': 'Mozilla/5.0' }
            });
            const match = String(js.data || '').match(/client_id[:=]["']([a-zA-Z0-9]{32})["']/);
            if (match?.[1]) {
                cachedScClientId = match[1];
                cachedScClientIdAt = now;
                return cachedScClientId;
            }
        } catch {}
    }

    throw new Error('Tidak dapat mengambil client_id SoundCloud.');
}

function scoreTrack(entry, termLower, expectedDuration = 0) {
    const title = String(entry?.title || '').toLowerCase();
    const user = String(entry?.user?.username || '').toLowerCase();
    const combined = `${title} ${user}`;
    const words = termLower.split(/\s+/).filter(w => w.length >= 2);
    const penalized = [
        'cover', 'metal', 'remix', 'slowed', 'reverb', 'karaoke',
        'instrumental', 'mashup', 'parody', 'koplo', 'sped up', 'nightcore', 'dj '
    ];

    let score = 0;
    for (const w of words) {
        if (title.includes(w)) score += 4;
        else if (user.includes(w)) score += 2;
    }
    for (const bad of penalized) {
        if (combined.includes(bad) && !termLower.includes(bad)) {
            score -= 6;
        }
    }
    if (entry?.policy === 'ALLOW' || entry?.streamable) score += 2;
    if (entry?.media?.transcodings?.some(t => t.format?.protocol === 'progressive' && !t.snipped)) score += 2;

    if (expectedDuration >= 60 && entry?.duration) {
        const diff = Math.abs((entry.duration / 1000) - expectedDuration);
        if (diff <= 15) score += 5;
        else if (diff <= 35) score += 2;
    }
    return score;
}

async function searchSoundCloudCandidates(query, clientId, expectedDuration = 0) {
    const res = await axios.get('https://api-v2.soundcloud.com/search/tracks', {
        params: { q: query, client_id: clientId, limit: 20 },
        timeout: 15_000,
        headers: { 'User-Agent': 'Mozilla/5.0' }
    });

    const collection = Array.isArray(res.data?.collection) ? res.data.collection : [];
    const fullCandidates = collection.filter(t => isPlayableFullSoundCloudTrack(t, expectedDuration));
    if (!fullCandidates.length) return [];

    const termLower = query.toLowerCase();
    fullCandidates.sort((a, b) => scoreTrack(b, termLower, expectedDuration) - scoreTrack(a, termLower, expectedDuration));
    return fullCandidates;
}

function buildSearchQueryVariants(rawQuery = '') {
    const base = cleanSearchTitle(rawQuery);
    if (!base) return [];
    const variants = [base];
    const noDash = base.replace(/\s*[-–|]\s*/g, ' ').replace(/\s+/g, ' ').trim();
    if (noDash && noDash !== base) variants.push(noDash);
    const parts = base.split(/\s*[-–]\s*/).map(s => s.trim()).filter(Boolean);
    if (parts.length >= 2 && parts[1].length >= 3) {
        variants.push(`${parts[1]} ${parts[0]}`);
        variants.push(parts[1]);
    }
    // Strip ultra-specific Indonesian YouTube cover adjectives for broader SoundCloud matching
    const strippedAcoustic = noDash
        .replace(/\b(?:cover\s+akustik\s+gitar\s+cewek|cover\s+cewek\s+gitar\s+akustik|acoustic\s+guitar\s+cover\s+female|cover\s+akustik\s+gitar|gitar\s+akustik|akustik\s+gitar|cewek|female)\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (strippedAcoustic && strippedAcoustic.length >= 3) {
        variants.push(`${strippedAcoustic} acoustic`);
        variants.push(`${strippedAcoustic} cover`);
        variants.push(strippedAcoustic);
    }
    return [...new Set(variants)];
}

export async function downloadFromSoundCloudNode(query, outDir = DEFAULT_OUT_DIR, expectedDuration = 0) {
    ensureDir(outDir);
    const variants = buildSearchQueryVariants(query);
    if (!variants.length) throw new Error('Kata kunci pencarian lagu kosong.');

    let clientId = await getSoundCloudClientId(false);
    const seenIds = new Set();
    const candidateTracks = [];

    for (const q of variants) {
        let found = [];
        try {
            found = await searchSoundCloudCandidates(q, clientId, expectedDuration);
        } catch (err) {
            const status = err?.response?.status;
            if (status === 401 || status === 403) {
                clientId = await getSoundCloudClientId(true);
                found = await searchSoundCloudCandidates(q, clientId, expectedDuration);
            }
        }
        for (const t of found) {
            if (t?.id && seenIds.has(t.id)) continue;
            if (t?.id) seenIds.add(t.id);
            candidateTracks.push(t);
        }
        if (candidateTracks.length >= 4) break;
    }

    if (!candidateTracks.length) {
        throw new Error(`Lagu versi full untuk "${variants[0]}" tidak ditemukan di SoundCloud (hanya preview/Go+).`);
    }

    let lastErr = null;
    for (const track of candidateTracks.slice(0, 5)) {
        const ordered = getFullSoundCloudTranscodings(track);
        let streamUrl = null;

        for (const trans of ordered) {
            try {
                const meta = await axios.get(trans.url, {
                    params: { client_id: clientId },
                    timeout: 12_000,
                    headers: { 'User-Agent': 'Mozilla/5.0' }
                });
                const candidateStream = meta.data?.url || '';
                if (candidateStream && !/\/preview\//i.test(candidateStream)) {
                    streamUrl = candidateStream;
                    break;
                }
            } catch {}
        }

        if (!streamUrl) {
            lastErr = new Error('URL stream full SoundCloud tidak tersedia.');
            continue;
        }

        const fileId = crypto.randomBytes(8).toString('hex');
        const mp3Path = path.join(outDir, `sc_${fileId}.mp3`);

        try {
            await execFilePromise('ffmpeg', [
                '-y',
                '-i', streamUrl,
                '-vn',
                '-codec:a', 'libmp3lame',
                '-b:a', '128k',
                '-ar', '44100',
                mp3Path
            ], { timeout: 120_000, maxBuffer: 20 * 1024 * 1024 });

            if (!fs.existsSync(mp3Path) || fs.statSync(mp3Path).size < 10_000) {
                try { fs.unlinkSync(mp3Path); } catch {}
                lastErr = new Error('File MP3 hasil konversi SoundCloud kosong.');
                continue;
            }

            const probedSec = await probeAudioDurationSeconds(mp3Path);
            if (isSnippedDurationMismatch(probedSec, expectedDuration)) {
                try { fs.unlinkSync(mp3Path); } catch {}
                lastErr = new Error(`Track SoundCloud hanya preview (${Math.round(probedSec)}s), dilewati.`);
                continue;
            }

            return {
                filePath: mp3Path,
                source: 'soundcloud-node',
                title: track.title || variants[0],
                url: track.permalink_url || null,
                thumbnail: track.artwork_url ? track.artwork_url.replace('-large.', '-t500x500.') : null,
                uploader: track.user?.username || 'SoundCloud',
                duration: Math.round(probedSec || ((Number(track.duration) || 0) / 1000))
            };
        } catch (err) {
            try { if (fs.existsSync(mp3Path)) fs.unlinkSync(mp3Path); } catch {}
            lastErr = err;
        }
    }

    throw lastErr || new Error(`Tidak menemukan audio versi full untuk "${variants[0]}" di SoundCloud.`);
}

function extractYouTubeVideoId(rawUrl = '') {
    try {
        const parsed = new URL(String(rawUrl || '').trim());
        const host = parsed.hostname.toLowerCase();
        if (host.includes('youtu.be')) {
            const vid = parsed.pathname.replace(/^\/+/, '').split('/')[0];
            return /^[a-zA-Z0-9_-]{6,15}$/.test(vid) ? vid : null;
        }
        if (host.includes('youtube.com') || host.includes('youtube-nocookie.com')) {
            if (parsed.pathname === '/watch') {
                const vid = parsed.searchParams.get('v');
                return vid && /^[a-zA-Z0-9_-]{6,15}$/.test(vid) ? vid : null;
            }
            if (/^\/(?:shorts|embed|live|v)\//.test(parsed.pathname)) {
                const vid = parsed.pathname.split('/')[2];
                return vid && /^[a-zA-Z0-9_-]{6,15}$/.test(vid) ? vid : null;
            }
        }
    } catch {}
    return null;
}

function isYouTubeAudioUrl(url = '') {
    return /^https?:\/\/([a-z0-9-]+\.)?(youtube\.com|youtu\.be|youtube-nocookie\.com)\//i.test(String(url || '').trim());
}

function normalizeYouTubeWatchUrl(url = '') {
    const vid = extractYouTubeVideoId(url);
    return vid ? `https://www.youtube.com/watch?v=${vid}` : String(url || '').trim();
}

async function downloadRemoteStreamToMp3({ streamUrl, outDir = DEFAULT_OUT_DIR, expectedDuration = 0, headers = {} }) {
    ensureDir(outDir);
    const id = crypto.randomBytes(6).toString('hex');
    const rawPath = path.join(outDir, `ytp_${id}.bin`);
    const mp3Path = path.join(outDir, `ytp_${id}.mp3`);

    try {
        const resp = await axios.get(streamUrl, {
            responseType: 'stream',
            timeout: 90_000,
            maxRedirects: 8,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                ...headers
            }
        });

        await new Promise((resolve, reject) => {
            const writer = fs.createWriteStream(rawPath);
            let settled = false;
            const done = (err) => {
                if (settled) return;
                settled = true;
                if (err) reject(err);
                else resolve();
            };
            resp.data.on('error', done);
            writer.on('error', done);
            writer.on('finish', () => done());
            resp.data.pipe(writer);
        });

        if (!fs.existsSync(rawPath) || fs.statSync(rawPath).size < 12_000) {
            throw new Error('File stream YouTube proxy kosong/terlalu kecil.');
        }

        await execFilePromise('ffmpeg', [
            '-y',
            '-i', rawPath,
            '-vn',
            '-codec:a', 'libmp3lame',
            '-b:a', '128k',
            '-ar', '44100',
            mp3Path
        ], { timeout: 120_000, maxBuffer: 20 * 1024 * 1024 });

        if (!fs.existsSync(mp3Path) || fs.statSync(mp3Path).size < 10_000) {
            throw new Error('Konversi MP3 dari proxy gagal.');
        }

        const probedSec = await probeAudioDurationSeconds(mp3Path);
        if (isSnippedDurationMismatch(probedSec, expectedDuration)) {
            throw new Error(`Durasi proxy terlalu pendek (${Math.round(probedSec)}s vs ${expectedDuration}s)`);
        }

        return { filePath: mp3Path, duration: Math.round(probedSec || expectedDuration || 0) };
    } catch (err) {
        try { if (fs.existsSync(mp3Path)) fs.unlinkSync(mp3Path); } catch {}
        throw err;
    } finally {
        try { if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath); } catch {}
    }
}

async function downloadYouTubeViaExternalProxies({ url, title = '', outDir = DEFAULT_OUT_DIR, expectedDuration = 0 }) {
    const normalizedUrl = normalizeYouTubeWatchUrl(url);
    const vid = extractYouTubeVideoId(normalizedUrl);
    const proxyErrors = [];

    // 1. Nayan server-proxied YT audio downloader (works cleanly even when datacenter IP is bot-checked by YouTube)
    try {
        const res = await axios.get('https://nayan-video-downloader.vercel.app/ytdown', {
            params: { url: normalizedUrl },
            timeout: 22_000,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                'Accept': 'application/json'
            }
        });
        const payload = res.data?.data || res.data || {};
        const candidates = [payload.audio, payload.video, payload.video_hd].filter(u => typeof u === 'string' && /^https?:\/\//i.test(u));
        for (const streamUrl of candidates) {
            try {
                const dl = await downloadRemoteStreamToMp3({ streamUrl, outDir, expectedDuration });
                return {
                    filePath: dl.filePath,
                    source: 'yt-proxy-nayan',
                    title: payload.title || title || 'YouTube Audio',
                    url: normalizedUrl,
                    thumbnail: payload.thumb || null,
                    uploader: payload.channel || '-',
                    duration: dl.duration
                };
            } catch (dlErr) {
                proxyErrors.push(`nayan-dl: ${String(dlErr.message || dlErr).slice(0, 120)}`);
            }
        }
        if (!candidates.length) {
            proxyErrors.push('nayan: url audio/video kosong');
        }
    } catch (err) {
        proxyErrors.push(`nayan: ${String(err?.response?.status || err?.message || err).slice(0, 120)}`);
    }

    // 2. Piped / Invidious public mirror fallback (extracts audio stream without local IP bot-wall)
    if (vid) {
        const pipedHosts = [
            'https://pipedapi.kavin.rocks',
            'https://pipedapi.adminforge.de',
            'https://api.piped.private.coffee'
        ];
        for (const host of pipedHosts) {
            try {
                const res = await axios.get(`${host}/streams/${vid}`, {
                    timeout: 7_000,
                    headers: { 'User-Agent': 'Mozilla/5.0' }
                });
                const streams = Array.isArray(res.data?.audioStreams) ? res.data.audioStreams : [];
                const best = streams
                    .filter(s => s?.url && /^https?:\/\//i.test(s.url))
                    .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0))[0];
                if (best?.url) {
                    const dl = await downloadRemoteStreamToMp3({ streamUrl: best.url, outDir, expectedDuration });
                    return {
                        filePath: dl.filePath,
                        source: 'yt-proxy-piped',
                        title: res.data?.title || title || 'YouTube Audio',
                        url: normalizedUrl,
                        thumbnail: res.data?.thumbnailUrl || null,
                        uploader: res.data?.uploader || '-',
                        duration: dl.duration || Number(res.data?.duration || 0)
                    };
                }
            } catch {}
        }

        const invHosts = [
            'https://inv.nadeko.net',
            'https://invidious.nerdvpn.de',
            'https://yewtu.be'
        ];
        for (const host of invHosts) {
            try {
                const res = await axios.get(`${host}/api/v1/videos/${vid}`, {
                    timeout: 7_000,
                    headers: { 'User-Agent': 'Mozilla/5.0' }
                });
                const formats = Array.isArray(res.data?.adaptiveFormats) ? res.data.adaptiveFormats : [];
                const best = formats
                    .filter(f => f?.url && String(f.type || '').startsWith('audio/'))
                    .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0))[0];
                if (best?.url) {
                    const dl = await downloadRemoteStreamToMp3({ streamUrl: best.url, outDir, expectedDuration });
                    return {
                        filePath: dl.filePath,
                        source: 'yt-proxy-invidious',
                        title: res.data?.title || title || 'YouTube Audio',
                        url: normalizedUrl,
                        thumbnail: null,
                        uploader: res.data?.author || '-',
                        duration: dl.duration || Number(res.data?.lengthSeconds || 0)
                    };
                }
            } catch {}
        }
        proxyErrors.push('piped/invidious: tidak tersedia');
    }

    throw new Error(proxyErrors.join(' | ') || 'Semua proxy YouTube gagal.');
}

async function downloadYouTubeAudioViaCli({ url, title = '', outDir = DEFAULT_OUT_DIR, expectedDuration = 0 }) {
    if (!url) throw new Error('URL YouTube kosong.');
    const normalizedUrl = normalizeYouTubeWatchUrl(url);
    const baseName = `yt_${crypto.randomBytes(6).toString('hex')}`;
    const outTpl = path.join(outDir, `${baseName}.%(ext)s`);
    const cookiePath = path.resolve('./cookiesyt.txt');
    const hasCookie = fs.existsSync(cookiePath) && fs.statSync(cookiePath).size > 0;

    const clientConfigs = [
        ...(hasCookie ? [
            { label: 'yt-cli-cookie', useCookie: true, clients: '' },
            { label: 'yt-cli-cookie-tv', useCookie: true, clients: 'youtube:player_client=tv_simply,tv,mweb,web_safari' }
        ] : []),
        { label: 'yt-cli-alt', useCookie: false, clients: 'youtube:player_client=android_vr,ios,tv_simply,tv' },
        { label: 'yt-cli-embed', useCookie: false, clients: 'youtube:player_client=web_embedded,android_sdkless,tv_embedded,web_safari' }
    ];

    let useJsRuntimesFlag = true;
    let lastErr = null;
    for (const cfg of clientConfigs) {
        const buildArgs = (withJsRuntime) => {
            const a = [
                '--no-playlist',
                '--no-warnings',
                '--socket-timeout', '25',
                '--retries', '2',
                '--fragment-retries', '2',
                '-f', 'bestaudio[ext=m4a]/bestaudio/best',
                '-x',
                '--audio-format', 'mp3',
                '--audio-quality', '128K',
                '-o', outTpl,
                '--print', 'after_move:filepath'
            ];
            if (withJsRuntime) a.push('--js-runtimes', 'node');
            if (cfg.useCookie) a.push('--cookies', cookiePath);
            if (cfg.clients) a.push('--extractor-args', cfg.clients);
            a.push(normalizedUrl);
            return a;
        };

        try {
            let execOut;
            try {
                execOut = await execFilePromise('yt-dlp', buildArgs(useJsRuntimesFlag), { timeout: 120_000, maxBuffer: 25 * 1024 * 1024 });
            } catch (firstErr) {
                const msg = String(firstErr?.stderr || firstErr?.message || '');
                if (useJsRuntimesFlag && /no such option:\s*--js-runtimes|unrecognized arguments:\s*--js-runtimes/i.test(msg)) {
                    useJsRuntimesFlag = false;
                    execOut = await execFilePromise('yt-dlp', buildArgs(false), { timeout: 120_000, maxBuffer: 25 * 1024 * 1024 });
                } else {
                    throw firstErr;
                }
            }
            const lines = String(execOut.stdout || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
            let audioPath = lines.find(l => fs.existsSync(l)) || null;
            if (!audioPath) {
                const match = fs.readdirSync(outDir).find(f => f.startsWith(baseName) && f.endsWith('.mp3'));
                if (match) audioPath = path.join(outDir, match);
            }
            if (audioPath && fs.existsSync(audioPath) && fs.statSync(audioPath).size > 10_000) {
                const probed = await probeAudioDurationSeconds(audioPath);
                if (isSnippedDurationMismatch(probed, expectedDuration)) {
                    try { fs.unlinkSync(audioPath); } catch {}
                    lastErr = new Error(`Durasi terlalu pendek (${Math.round(probed)}s)`);
                    continue;
                }
                return {
                    filePath: audioPath,
                    source: cfg.label,
                    title,
                    url: normalizedUrl,
                    thumbnail: null,
                    uploader: '-',
                    duration: Math.round(probed || expectedDuration || 0)
                };
            }
        } catch (err) {
            lastErr = err;
        }
    }

    throw lastErr || new Error('yt-dlp CLI gagal mengunduh audio YouTube.');
}

/**
 * Multi-layer audio downloader designed to work reliably on Oracle Cloud VPS (even Ubuntu 20.04 / Python 3.8):
 * 1) Python yt-dlp (if installed) with YouTube cookies -> alt player clients -> full SoundCloud
 * 2) Standalone yt-dlp CLI binary for direct YouTube URLs (with --js-runtimes node fallback)
 * 3) External YouTube audio proxies (Nayan/yt-down + Piped/Invidious) when VPS IP gets YouTube bot-check
 * 4) Pure Node.js SoundCloud API + ffmpeg (strictly rejects Go+ 30s preview snippets)
 */
export async function downloadAudioSmart({ url = null, title = '', expectedDuration = 0, outDir = DEFAULT_OUT_DIR } = {}) {
    ensureDir(outDir);
    const errors = [];
    const targetUrl = url ? normalizeYouTubeWatchUrl(url) : null;

    // 1. Try Python downloader_lagu.py if yt_dlp is installed
    const canUsePythonYtdlp = await hasPythonYtdlp();
    if (canUsePythonYtdlp) {
        try {
            const scriptPath = path.resolve('./moduls/downloader_lagu.py');
            const cliArgs = [];
            if (targetUrl) cliArgs.push('--url', targetUrl);
            if (title) cliArgs.push('--title', title);
            if (expectedDuration > 0) cliArgs.push('--duration', String(Math.round(expectedDuration)));
            if (!targetUrl && title) cliArgs.push(title);

            const { stdout } = await execFilePromise(
                pythonCmd,
                [scriptPath, ...cliArgs],
                { maxBuffer: 50 * 1024 * 1024, timeout: 110_000 }
            );

            const mp3Match = stdout.match(/::SUCCESS::(.+)/);
            const sourceMatch = stdout.match(/::SOURCE::(.+)/);
            const titleMatch = stdout.match(/::TITLE::(.+)/);
            const urlMatch = stdout.match(/::URL::(.+)/);
            const thumbMatch = stdout.match(/::THUMB::(.+)/);
            const uploaderMatch = stdout.match(/::UPLOADER::(.+)/);
            const durationMatch = stdout.match(/::DURATION::(.+)/);
            const errMatch = stdout.match(/::ERROR::(.+)/);

            const audioPath = mp3Match ? mp3Match[1].trim() : null;
            if (audioPath && fs.existsSync(audioPath) && fs.statSync(audioPath).size > 10_000) {
                const reportedDur = durationMatch ? parseInt(durationMatch[1], 10) || 0 : 0;
                const probedDur = await probeAudioDurationSeconds(audioPath);
                const actualDur = probedDur || reportedDur;
                if (!isSnippedDurationMismatch(actualDur, expectedDuration)) {
                    return {
                        filePath: audioPath,
                        source: sourceMatch ? sourceMatch[1].trim() : 'youtube',
                        title: titleMatch ? titleMatch[1].trim() : title,
                        url: urlMatch ? urlMatch[1].trim() : targetUrl,
                        thumbnail: thumbMatch && thumbMatch[1].trim() ? thumbMatch[1].trim() : null,
                        uploader: uploaderMatch ? uploaderMatch[1].trim() : '-',
                        duration: Math.round(actualDur)
                    };
                }
                try { fs.unlinkSync(audioPath); } catch {}
                errors.push(`yt-dlp: hasil terlalu pendek (${Math.round(actualDur)}s vs target ${expectedDuration}s)`);
            } else if (errMatch) {
                errors.push(`yt-dlp: ${errMatch[1].trim().slice(0, 140)}`);
            }
        } catch (err) {
            errors.push(`yt-dlp: ${String(err.message || err).slice(0, 140)}`);
        }
    }

    // 2. Try standalone yt-dlp CLI binary if Python module failed
    if (targetUrl && await hasCliYtdlp()) {
        try {
            return await downloadYouTubeAudioViaCli({ url: targetUrl, title, outDir, expectedDuration });
        } catch (err) {
            errors.push(`yt-dlp-cli: ${String(err.message || err).slice(0, 140)}`);
        }
    }

    // 3. External YouTube audio proxies (bypasses VPS IP "Sign in to confirm you're not a bot")
    if (targetUrl && isYouTubeAudioUrl(targetUrl)) {
        try {
            return await downloadYouTubeViaExternalProxies({ url: targetUrl, title, outDir, expectedDuration });
        } catch (err) {
            errors.push(`yt-proxy: ${String(err.message || err).slice(0, 160)}`);
        }
    }

    // 4. Pure Node.js SoundCloud fallback (strictly skips Go+ 30s preview snippets)
    const searchQuery = title || targetUrl;
    if (searchQuery && !/^https?:\/\//i.test(searchQuery)) {
        try {
            return await downloadFromSoundCloudNode(searchQuery, outDir, expectedDuration);
        } catch (err) {
            errors.push(`soundcloud-node: ${String(err.message || err).slice(0, 140)}`);
        }
    }

    throw new Error(errors.join(' | ') || 'Semua metode unduh audio gagal.');
}
