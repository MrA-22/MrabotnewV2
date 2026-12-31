import axios from 'axios';
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import util from 'util';
import crypto from 'crypto';

const execFilePromise = util.promisify(execFile);
const pythonCmd = process.platform === 'win32' ? 'py' : 'python3';
const DEFAULT_OUT_DIR = '/tmp/audios';

let cachedScClientId = null;
let cachedScClientIdAt = 0;
const SC_CLIENT_ID_TTL = 6 * 60 * 60 * 1000;

let resolvedYtdlpPython = null;
let resolvedYtdlpPythonVer = '';
let pythonYtdlpCheckedAt = 0;
let resolvedYtdlpCli = null;
let resolvedYtdlpCliVer = '';
let cliYtdlpCheckedAt = 0;

function compareYtdlpVersion(a = '', b = '') {
    const parse = (v) => String(v || '').split('.').map(p => parseInt(p, 10) || 0);
    const pa = parse(a);
    const pb = parse(b);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
        const diff = (pa[i] || 0) - (pb[i] || 0);
        if (diff !== 0) return diff;
    }
    return 0;
}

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

async function resolveYtdlpPython() {
    const now = Date.now();
    if (resolvedYtdlpPython !== null && now - pythonYtdlpCheckedAt < 5 * 60 * 1000) {
        return resolvedYtdlpPython ? { bin: resolvedYtdlpPython, version: resolvedYtdlpPythonVer } : null;
    }
    const candidates = [
        process.env.YTDLP_PYTHON ? path.resolve(process.env.YTDLP_PYTHON) : '',
        path.resolve('./models/ytdlp_venv/bin/python'),
        path.resolve('./models/svc_venv/bin/python'),
        path.resolve('./models/whisper_venv/bin/python'),
        pythonCmd
    ].filter(Boolean);

    const seen = new Set();
    let bestBin = '';
    let bestVer = '';
    for (const py of candidates) {
        if (seen.has(py)) continue;
        seen.add(py);
        if (py !== pythonCmd && !fs.existsSync(py)) continue;
        try {
            const { stdout } = await execFilePromise(py, ['-c', 'import yt_dlp; print(yt_dlp.version.__version__)'], { timeout: 5000 });
            const ver = String(stdout || '').trim();
            if (!bestBin || compareYtdlpVersion(ver, bestVer) > 0) {
                bestBin = py;
                bestVer = ver;
            }
        } catch {}
    }
    resolvedYtdlpPython = bestBin;
    resolvedYtdlpPythonVer = bestVer;
    pythonYtdlpCheckedAt = now;
    return resolvedYtdlpPython ? { bin: resolvedYtdlpPython, version: resolvedYtdlpPythonVer } : null;
}

async function resolveYtdlpCli() {
    const now = Date.now();
    if (resolvedYtdlpCli !== null && now - cliYtdlpCheckedAt < 5 * 60 * 1000) {
        return resolvedYtdlpCli ? { bin: resolvedYtdlpCli, version: resolvedYtdlpCliVer } : null;
    }
    const home = process.env.HOME || '';
    const candidates = [
        process.env.YTDLP_BIN ? path.resolve(process.env.YTDLP_BIN) : '',
        '/usr/local/bin/yt-dlp',
        home ? path.join(home, '.local/bin/yt-dlp') : '',
        path.resolve('./models/ytdlp_venv/bin/yt-dlp'),
        path.resolve('./models/svc_venv/bin/yt-dlp'),
        path.resolve('./models/whisper_venv/bin/yt-dlp'),
        'yt-dlp'
    ].filter(Boolean);

    const seen = new Set();
    let bestBin = '';
    let bestVer = '';
    for (const bin of candidates) {
        if (seen.has(bin)) continue;
        seen.add(bin);
        if (bin !== 'yt-dlp' && !fs.existsSync(bin)) continue;
        try {
            const { stdout } = await execFilePromise(bin, ['--version'], { timeout: 5000 });
            const ver = String(stdout || '').trim();
            if (!bestBin || compareYtdlpVersion(ver, bestVer) > 0) {
                bestBin = bin;
                bestVer = ver;
            }
        } catch {}
    }
    resolvedYtdlpCli = bestBin;
    resolvedYtdlpCliVer = bestVer;
    cliYtdlpCheckedAt = now;
    return resolvedYtdlpCli ? { bin: resolvedYtdlpCli, version: resolvedYtdlpCliVer } : null;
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
    const strippedCover = noDash.replace(/\b(?:cover|akustik|acoustic|gitar|guitar|piano|cewek|kamar)\b/gi, ' ').replace(/\s+/g, ' ').trim();
    if (/\b(?:piano)\b/i.test(noDash) && strippedCover && strippedCover !== noDash) {
        variants.push(`${strippedCover} cover piano`);
        variants.push(`${strippedCover} piano`);
    } else if (/\b(?:akustik|acoustic|gitar|guitar)\b/i.test(noDash) && strippedCover && strippedCover !== noDash) {
        variants.push(`${strippedCover} cover akustik`);
        variants.push(`${strippedCover} akustik`);
        variants.push(`${strippedCover} gitar`);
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

function prepareSanitizedCookieFile(srcPath) {
    if (!srcPath || !fs.existsSync(srcPath) || fs.statSync(srcPath).size <= 0) {
        return null;
    }
    let text = fs.readFileSync(srcPath, 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    const rawLines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');

    const assembled = [];
    for (const rawLine of rawLines) {
        const stripped = rawLine.trim();
        if (!stripped) continue;
        const isHttpOnly = stripped.startsWith('#HttpOnly_');
        if (stripped.startsWith('#') && !isHttpOnly) continue;

        if (!rawLine.includes('\t') && !isHttpOnly && assembled.length) {
            const prev = assembled[assembled.length - 1];
            const prevCols = prev.split('\t');
            if (prevCols.length < 7 || (prevCols.length === 7 && !/\s/.test(stripped))) {
                assembled[assembled.length - 1] = prev + stripped;
                continue;
            }
        }
        assembled.push((isHttpOnly || stripped.startsWith('.')) ? stripped : rawLine.trimStart());
    }

    const validRows = [];
    for (const row of assembled) {
        let parts = row.split('\t');
        if (parts.length > 7) parts = [...parts.slice(0, 6), parts.slice(6).join('\t')];
        if (parts.length !== 7) continue;

        const domainRaw = parts[0].trim();
        const isHttpOnly = domainRaw.startsWith('#HttpOnly_');
        const domainClean = isHttpOnly ? domainRaw.slice('#HttpOnly_'.length) : domainRaw;
        if (!domainClean || /\s/.test(domainClean) || (!domainClean.includes('.') && domainClean !== 'localhost')) continue;

        let includeSub = parts[1].trim().toUpperCase();
        if (includeSub !== 'TRUE' && includeSub !== 'FALSE') {
            includeSub = domainClean.startsWith('.') ? 'TRUE' : 'FALSE';
        }
        const cookiePath = parts[2].trim() || '/';
        let secure = parts[3].trim().toUpperCase();
        if (secure !== 'TRUE' && secure !== 'FALSE') secure = 'FALSE';
        const expires = /^\d+$/.test(parts[4].trim()) ? parts[4].trim() : '0';
        const name = parts[5].trim();
        if (!name) continue;
        const value = parts[6].trim();
        validRows.push([isHttpOnly ? `#HttpOnly_${domainClean}` : domainClean, includeSub, cookiePath, secure, expires, name, value].join('\t'));
    }

    if (!validRows.length) return null;

    const tmpPath = path.join(os.tmpdir(), `yt_cookies_${crypto.randomBytes(8).toString('hex')}.txt`);
    fs.writeFileSync(tmpPath, `# Netscape HTTP Cookie File\n${validRows.join('\n')}\n`, { mode: 0o600 });
    return tmpPath;
}

async function downloadYouTubeAudioViaCli({ url, title = '', outDir = DEFAULT_OUT_DIR, expectedDuration = 0 }) {
    if (!url) throw new Error('URL YouTube kosong.');
    const baseName = `yt_${crypto.randomBytes(6).toString('hex')}`;
    const outTpl = path.join(outDir, `${baseName}.%(ext)s`);
    const rawCookiePath = path.resolve('./cookiesyt.txt');
    let cookieTmpPath = null;
    try {
        cookieTmpPath = prepareSanitizedCookieFile(rawCookiePath);
    } catch {}
    const hasCookie = Boolean(cookieTmpPath);

    const cliInfo = await resolveYtdlpCli();
    const ytdlpBin = cliInfo?.bin || 'yt-dlp';
    const supportsNodeJsRuntime = Boolean(cliInfo?.version && compareYtdlpVersion(cliInfo.version, '2025.11.01') >= 0);

    const clientConfigs = [
        ...(hasCookie ? [
            { label: 'yt-cli-cookie', useCookie: true, ipv4: false, clients: '' },
            { label: 'yt-cli-cookie-v4', useCookie: true, ipv4: true, clients: '' },
            { label: 'yt-cli-cookie-js-tv', useCookie: true, ipv4: true, clients: 'youtube:player_js_variant=tv' },
            { label: 'yt-cli-cookie-mweb', useCookie: true, ipv4: true, clients: 'youtube:player_client=mweb,web_safari,web' },
            { label: 'yt-cli-cookie-tv-client', useCookie: true, ipv4: true, clients: 'youtube:player_client=tv_downgraded,web_embedded;player_js_variant=tv' }
        ] : []),
        { label: 'yt-cli-android', useCookie: false, ipv4: true, clients: 'youtube:player_client=android,ios' },
        { label: 'yt-cli-alt', useCookie: false, ipv4: true, clients: 'youtube:player_client=android_vr,web_embedded,mweb' }
    ];

    let lastErr = null;
    let firstCookieErr = null;
    try {
        for (const cfg of clientConfigs) {
            const args = [
                '--no-playlist',
                '--socket-timeout', '25',
                '--retries', '2',
                '--fragment-retries', '2',
                '-f', 'bestaudio[ext=m4a]/bestaudio*/ba/best/b/bv*+ba',
                '-x',
                '--audio-format', 'mp3',
                '--audio-quality', '128K',
                '-o', outTpl,
                '--print', 'after_move:filepath'
            ];
            if (cfg.ipv4) args.push('-4');
            if (supportsNodeJsRuntime) {
                args.push('--js-runtimes', 'node', '--remote-components', 'ejs:github');
            }
            if (cfg.useCookie && cookieTmpPath) args.push('--cookies', cookieTmpPath);
            if (cfg.clients) args.push('--extractor-args', cfg.clients);
            args.push(url);

            try {
                const { stdout } = await execFilePromise(ytdlpBin, args, { timeout: 120_000, maxBuffer: 25 * 1024 * 1024 });
                const lines = String(stdout || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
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
                        url,
                        thumbnail: null,
                        uploader: '-',
                        duration: Math.round(probed || expectedDuration || 0)
                    };
                }
            } catch (err) {
                lastErr = err;
                if (cfg.useCookie && !firstCookieErr) firstCookieErr = err;
                const stderrLines = String(err?.stderr || '')
                    .split(/\r?\n/)
                    .map(l => l.trim())
                    .filter(Boolean);
                const errOnly = stderrLines.filter(l => /^ERROR:/i.test(l)).pop() || String(err?.message || '').split('\n')[0];
                const warnLines = stderrLines.filter(l => /^WARNING:/i.test(l)).slice(0, 2);
                const warnSuffix = warnLines.length ? ` | warn=${warnLines.map(w => w.slice(0, 160)).join(' ;; ')}` : '';
                console.warn(`[yt-dlp-cli v${cliInfo?.version || '?'} ${path.basename(ytdlpBin)}] ${cfg.label} gagal: ${String(errOnly || '').slice(0, 180)}${warnSuffix}`);
            }
        }
    } finally {
        if (cookieTmpPath) {
            try { fs.unlinkSync(cookieTmpPath); } catch {}
        }
    }

    const pickedErr = firstCookieErr || lastErr;
    const rawErr = String(pickedErr?.stderr || pickedErr?.message || pickedErr || 'yt-dlp CLI gagal mengunduh audio YouTube.');
    const errLine = rawErr.split(/\r?\n/).map(l => l.trim()).filter(l => /ERROR:/i.test(l)).pop() || rawErr.split(/\r?\n/).filter(Boolean).pop() || rawErr;
    throw new Error(errLine.slice(0, 220));
}

/**
 * Multi-layer audio downloader designed to work reliably on Oracle Cloud VPS (even Ubuntu 20.04 / Python 3.8):
 * 1) Always picks the strictly newest yt-dlp (e.g. standalone /usr/local/bin/yt-dlp 2026.12+ over EOL Python 3.10 venv)
 * 2) Falls back to Python downloader_lagu.py (if available and not already tried as newer)
 * 3) Pure Node.js SoundCloud API + ffmpeg (strictly rejects Go+ 30s preview snippets)
 */
export async function downloadAudioSmart({ url = null, title = '', expectedDuration = 0, outDir = DEFAULT_OUT_DIR, skipSoundCloud = false } = {}) {
    ensureDir(outDir);
    const errors = [];

    const cliInfo = url ? await resolveYtdlpCli() : null;
    const pyInfo = await resolveYtdlpPython();
    const preferCliFirst = Boolean(
        url &&
        cliInfo?.bin &&
        (!pyInfo?.bin || compareYtdlpVersion(cliInfo.version, pyInfo.version) >= 0)
    );

    const tryCli = async () => {
        if (!url || !cliInfo?.bin) return null;
        try {
            return await downloadYouTubeAudioViaCli({ url, title, outDir, expectedDuration });
        } catch (err) {
            errors.push(`yt-dlp-cli: ${String(err.message || err).slice(0, 220)}`);
            return null;
        }
    };

    const tryPython = async () => {
        if (!pyInfo?.bin) return null;
        try {
            const scriptPath = path.resolve('./moduls/downloader_lagu.py');
            const cliArgs = [];
            if (url) cliArgs.push('--url', url);
            if (title) cliArgs.push('--title', title);
            if (expectedDuration > 0) cliArgs.push('--duration', String(Math.round(expectedDuration)));
            if (skipSoundCloud) cliArgs.push('--no-soundcloud');
            if (!url && title) cliArgs.push(title);

            const { stdout, stderr } = await execFilePromise(
                pyInfo.bin,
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
                        url: urlMatch ? urlMatch[1].trim() : url,
                        thumbnail: thumbMatch && thumbMatch[1].trim() ? thumbMatch[1].trim() : null,
                        uploader: uploaderMatch ? uploaderMatch[1].trim() : '-',
                        duration: Math.round(actualDur)
                    };
                }
                try { fs.unlinkSync(audioPath); } catch {}
                errors.push(`yt-dlp: hasil terlalu pendek (${Math.round(actualDur)}s vs target ${expectedDuration}s)`);
            } else {
                const diagLines = String(stderr || '')
                    .split(/\r?\n/)
                    .map(l => l.trim())
                    .filter(l => l.startsWith('[downloader_lagu]'));
                if (diagLines.length) {
                    console.warn(diagLines.join('\n'));
                }
                if (errMatch) {
                    errors.push(`yt-dlp: ${errMatch[1].trim().slice(0, 220)}`);
                }
            }
        } catch (err) {
            errors.push(`yt-dlp: ${String(err.message || err).slice(0, 220)}`);
        }
        return null;
    };

    if (preferCliFirst) {
        const resCli = await tryCli();
        if (resCli) return resCli;
        // Skip older frozen Python yt-dlp if CLI binary is strictly newer (avoids wasting 30s on known old-ejs crash)
        if (pyInfo?.bin && compareYtdlpVersion(pyInfo.version, cliInfo.version) >= 0) {
            const resPy = await tryPython();
            if (resPy) return resPy;
        }
    } else {
        const resPy = await tryPython();
        if (resPy) return resPy;
        const resCli = await tryCli();
        if (resCli) return resCli;
    }

    // 3. Guaranteed pure Node.js SoundCloud fallback (strictly skips 30s Go+ snippets)
    const searchQuery = title || url;
    if (!skipSoundCloud && searchQuery && !/^https?:\/\//i.test(searchQuery)) {
        try {
            return await downloadFromSoundCloudNode(searchQuery, outDir, expectedDuration);
        } catch (err) {
            errors.push(`soundcloud-node: ${String(err.message || err).slice(0, 180)}`);
        }
    }

    throw new Error(errors.join(' | ') || 'Semua metode unduh audio gagal.');
}
