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

function scoreTrack(entry, termLower) {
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
    if (entry?.media?.transcodings?.some(t => t.format?.protocol === 'progressive')) score += 2;
    return score;
}

async function searchSoundCloudNode(query, clientId) {
    const res = await axios.get('https://api-v2.soundcloud.com/search/tracks', {
        params: { q: query, client_id: clientId, limit: 15 },
        timeout: 15_000,
        headers: { 'User-Agent': 'Mozilla/5.0' }
    });

    const collection = Array.isArray(res.data?.collection) ? res.data.collection : [];
    const playable = collection.filter(t =>
        t &&
        Array.isArray(t.media?.transcodings) &&
        t.media.transcodings.length > 0 &&
        t.duration >= 20_000 &&
        t.duration <= 900_000
    );

    const candidates = playable.length ? playable : collection.filter(t => t?.media?.transcodings?.length);
    if (!candidates.length) return null;

    const termLower = query.toLowerCase();
    candidates.sort((a, b) => scoreTrack(b, termLower) - scoreTrack(a, termLower));
    return candidates[0];
}

export async function downloadFromSoundCloudNode(query, outDir = DEFAULT_OUT_DIR) {
    ensureDir(outDir);
    const cleanedQuery = cleanSearchTitle(query);
    if (!cleanedQuery) throw new Error('Kata kunci pencarian lagu kosong.');

    let clientId = await getSoundCloudClientId(false);
    let track = null;

    try {
        track = await searchSoundCloudNode(cleanedQuery, clientId);
    } catch (err) {
        const status = err?.response?.status;
        if (status === 401 || status === 403) {
            clientId = await getSoundCloudClientId(true);
            track = await searchSoundCloudNode(cleanedQuery, clientId);
        } else {
            throw err;
        }
    }

    if (!track) {
        throw new Error(`Lagu "${cleanedQuery}" tidak ditemukan di SoundCloud.`);
    }

    const transcodings = track.media?.transcodings || [];
    // Prefer progressive MP3 first, then HLS audio/mpeg, then HLS mp4/opus
    const ordered = [
        ...transcodings.filter(t => t.format?.protocol === 'progressive' && !t.snipped),
        ...transcodings.filter(t => t.format?.protocol === 'hls' && String(t.format?.mime_type || '').includes('mpeg') && !t.snipped),
        ...transcodings.filter(t => !t.snipped),
        ...transcodings
    ];

    let streamUrl = null;
    for (const trans of ordered) {
        if (!trans?.url) continue;
        try {
            const meta = await axios.get(trans.url, {
                params: { client_id: clientId },
                timeout: 12_000,
                headers: { 'User-Agent': 'Mozilla/5.0' }
            });
            if (meta.data?.url) {
                streamUrl = meta.data.url;
                break;
            }
        } catch {}
    }

    if (!streamUrl) {
        throw new Error('URL stream SoundCloud tidak tersedia.');
    }

    const fileId = crypto.randomBytes(8).toString('hex');
    const mp3Path = path.join(outDir, `sc_${fileId}.mp3`);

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
        throw new Error('File MP3 hasil konversi SoundCloud kosong atau gagal.');
    }

    return {
        filePath: mp3Path,
        source: 'soundcloud-node',
        title: track.title || cleanedQuery,
        url: track.permalink_url || null,
        thumbnail: track.artwork_url ? track.artwork_url.replace('-large.', '-t500x500.') : null,
        uploader: track.user?.username || 'SoundCloud',
        duration: Math.round((Number(track.duration) || 0) / 1000)
    };
}

/**
 * Multi-layer audio downloader designed to work reliably on Oracle Cloud VPS (even Ubuntu 20.04 / Python 3.8):
 * 1) Python yt-dlp (if installed) with YouTube cookies -> alt player clients -> SoundCloud
 * 2) Pure Node.js SoundCloud API + ffmpeg (zero Python / yt-dlp / cookies required)
 */
export async function downloadAudioSmart({ url = null, title = '', outDir = DEFAULT_OUT_DIR } = {}) {
    ensureDir(outDir);
    const errors = [];

    // 1. Try Python downloader_lagu.py if yt_dlp is installed
    const canUsePythonYtdlp = await hasPythonYtdlp();
    if (canUsePythonYtdlp) {
        try {
            const scriptPath = path.resolve('./moduls/downloader_lagu.py');
            const cliArgs = [];
            if (url) cliArgs.push('--url', url);
            if (title) cliArgs.push('--title', title);

            const { stdout } = await execFilePromise(
                pythonCmd,
                [scriptPath, ...cliArgs],
                { maxBuffer: 50 * 1024 * 1024, timeout: 90_000 }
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
                return {
                    filePath: audioPath,
                    source: sourceMatch ? sourceMatch[1].trim() : 'youtube',
                    title: titleMatch ? titleMatch[1].trim() : title,
                    url: urlMatch ? urlMatch[1].trim() : url,
                    thumbnail: thumbMatch && thumbMatch[1].trim() ? thumbMatch[1].trim() : null,
                    uploader: uploaderMatch ? uploaderMatch[1].trim() : '-',
                    duration: durationMatch ? parseInt(durationMatch[1], 10) || 0 : 0
                };
            }
            if (errMatch) {
                errors.push(`yt-dlp: ${errMatch[1].trim().slice(0, 180)}`);
            }
        } catch (err) {
            errors.push(`yt-dlp: ${String(err.message || err).slice(0, 180)}`);
        }
    }

    // 2. Guaranteed pure Node.js SoundCloud fallback (no Python, no cookies, no bot block)
    const searchQuery = title || url;
    if (searchQuery && !/^https?:\/\//i.test(searchQuery)) {
        try {
            return await downloadFromSoundCloudNode(searchQuery, outDir);
        } catch (err) {
            errors.push(`soundcloud-node: ${String(err.message || err).slice(0, 180)}`);
        }
    }

    throw new Error(errors.join(' | ') || 'Semua metode unduh audio gagal.');
}
