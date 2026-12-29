import axios from 'axios';
import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import util from 'util';

const execFilePromise = util.promisify(execFile);
const pythonCmd = process.platform === 'win32' ? 'py' : 'python3';
const DEFAULT_OUT_DIR = path.resolve('./videos');

const BOT_UA = 'TelegramBot (like TwitterBot)';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 13; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

function ensureDir(dir) {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
}

function uniqueId() {
    return `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

function isInstagramUrl(url = '') {
    return /^https?:\/\/(www\.|m\.)?instagram\.com\//i.test(String(url).trim());
}

function isTikTokUrl(url = '') {
    return /^https?:\/\/([a-z0-9-]+\.)?tiktok\.com\//i.test(String(url).trim());
}

function isFacebookUrl(url = '') {
    return /^https?:\/\/([a-z0-9-]+\.)?(facebook\.com|fb\.watch|fb\.com|fb\.gg)\//i.test(String(url).trim());
}

function isYouTubeUrl(url = '') {
    return /^https?:\/\/([a-z0-9-]+\.)?(youtube\.com|youtu\.be|youtube-nocookie\.com)\//i.test(String(url).trim());
}

function normalizeYouTubeUrl(url = '') {
    try {
        const parsed = new URL(String(url).trim());
        const host = parsed.hostname.toLowerCase();
        let videoId = null;

        if (host.includes('youtu.be')) {
            videoId = parsed.pathname.replace(/^\/+/, '').split('/')[0];
        } else if (host.includes('youtube.com') || host.includes('youtube-nocookie.com')) {
            if (parsed.pathname === '/watch') {
                videoId = parsed.searchParams.get('v');
            } else if (/^\/(shorts|embed|live|v)\//.test(parsed.pathname)) {
                videoId = parsed.pathname.split('/')[2];
            }
        }
        if (videoId && /^[a-zA-Z0-9_-]{6,15}$/.test(videoId)) {
            return `https://www.youtube.com/watch?v=${videoId}`;
        }
    } catch {}
    return String(url).trim();
}

async function expandShortUrl(url = '') {
    try {
        const res = await axios.get(url, {
            timeout: 15_000,
            maxRedirects: 8,
            validateStatus: s => s >= 200 && s < 400,
            headers: { 'User-Agent': BROWSER_UA },
            responseType: 'stream'
        });
        const finalUrl = res.request?.res?.responseUrl || res.config?.url || url;
        res.data?.destroy?.();
        return finalUrl;
    } catch {
        return url;
    }
}

function extractInstagramInfo(url = '') {
    const match = String(url).match(/instagram\.com\/(?:[^/]+\/)?(reel|reels|p|tv)\/([a-zA-Z0-9_-]+)/i);
    if (!match) return null;
    const rawType = match[1].toLowerCase();
    const type = rawType === 'reels' ? 'reel' : rawType;
    return { type, shortcode: match[2] };
}

function isInstagramVideoOnlyType(info) {
    return info?.type === 'reel' || info?.type === 'tv';
}

function isInstagramShareUrl(url = '') {
    return /instagram\.com\/share\//i.test(String(url || ''));
}

function shortcodeToMediaId(shortcode = '') {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let id = 0n;
    for (const ch of shortcode) {
        const idx = alphabet.indexOf(ch);
        if (idx < 0) return null;
        id = id * 64n + BigInt(idx);
    }
    return id.toString();
}

function loadNetscapeCookieHeader(candidates = []) {
    for (const filePath of candidates) {
        if (!fs.existsSync(filePath)) continue;
        try {
            const raw = fs.readFileSync(filePath, 'utf8');
            const pairs = [];
            for (const line of raw.split(/\r?\n/)) {
                if (!line || line.startsWith('#')) continue;
                const parts = line.split('\t');
                if (parts.length >= 7) {
                    pairs.push(`${parts[5]}=${parts[6].trim()}`);
                }
            }
            if (pairs.length) return pairs.join('; ');
        } catch {}
    }
    return '';
}

function decodeHtmlAndJsonUrl(raw = '') {
    if (!raw) return '';
    return String(raw)
        .replace(/\\u0025/g, '%')
        .replace(/\\u0026/g, '&')
        .replace(/\\u003d/gi, '=')
        .replace(/\\u002f/gi, '/')
        .replace(/\\\//g, '/')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#x27;/g, "'")
        .replace(/&#039;/g, "'")
        .trim();
}

async function convertToWhatsappMp4(inputPath) {
    const ext = path.extname(inputPath);
    const outPath = `${inputPath.slice(0, inputPath.length - ext.length)}_wa.mp4`;

    try {
        await execFilePromise('ffmpeg', [
            '-y',
            '-i', inputPath,
            '-c:v', 'libx264',
            '-profile:v', 'baseline',
            '-level', '3.0',
            '-pix_fmt', 'yuv420p',
            '-vf', 'scale=trunc(min(iw\\,720)/2)*2:-2',
            '-c:a', 'aac',
            '-b:a', '128k',
            '-movflags', '+faststart',
            outPath
        ], { timeout: 120_000, maxBuffer: 20 * 1024 * 1024 });

        if (fs.existsSync(outPath) && fs.statSync(outPath).size > 10_000) {
            try { fs.unlinkSync(inputPath); } catch {}
            return outPath;
        }
    } catch (err) {
        console.warn('⚠️ FFmpeg WhatsApp convert gagal, pakai file asli:', err.message);
    }

    try {
        if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
    } catch {}
    return inputPath;
}

async function downloadFileToDisk(fileUrl, outPath, headers = {}) {
    const res = await axios.get(fileUrl, {
        responseType: 'arraybuffer',
        timeout: 60_000,
        maxRedirects: 6,
        headers: {
            'User-Agent': BROWSER_UA,
            ...headers
        }
    });
    const buffer = Buffer.from(res.data);
    if (!buffer.length) throw new Error('File kosong.');
    fs.writeFileSync(outPath, buffer);
    return { buffer, contentType: String(res.headers['content-type'] || '') };
}

function parseOgMediaUrls(html = '') {
    const videos = [];
    const images = [];

    const metaVideoNames = 'og:video(?::secure_url|:url)?|twitter:player:stream';
    for (const m of html.matchAll(new RegExp(`<meta[^>]+(?:property|name)=["'](?:${metaVideoNames})["'][^>]+content=["']([^"']+)["']`, 'gi'))) {
        videos.push(decodeHtmlAndJsonUrl(m[1]));
    }
    for (const m of html.matchAll(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:${metaVideoNames})["']`, 'gi'))) {
        videos.push(decodeHtmlAndJsonUrl(m[1]));
    }
    for (const m of html.matchAll(/<(?:video|source)[^>]+src=["']([^"']+)["']/gi)) {
        const u = decodeHtmlAndJsonUrl(m[1]);
        if (/\.(?:mp4|m3u8)(?:\?|$)|video|cdninstagram|fbcdn/i.test(u)) {
            videos.push(u);
        }
    }
    for (const m of html.matchAll(/"(?:video_url|playable_url_quality_hd|playable_url|browser_native_hd_url|browser_native_sd_url)"\s*:\s*"([^"]+)"/g)) {
        const u = decodeHtmlAndJsonUrl(m[1]);
        if (/^https?:\/\//i.test(u)) videos.push(u);
    }

    for (const m of html.matchAll(/<meta[^>]+(?:property|name)=["']og:image(?::secure_url|:url)?["'][^>]+content=["']([^"']+)["']/gi)) {
        images.push(decodeHtmlAndJsonUrl(m[1]));
    }
    for (const m of html.matchAll(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:image(?::secure_url|:url)?["']/gi)) {
        images.push(decodeHtmlAndJsonUrl(m[1]));
    }

    return {
        videos: [...new Set(videos)].filter(u => /^https?:\/\//i.test(u) && !/\.jpg|\.jpeg|\.png|\.webp/i.test(u.split('?')[0])),
        images: [...new Set(images)].filter(u => /^https?:\/\//i.test(u))
    };
}

function isLikelyVideoUrlOrBuffer(contentType = '', buf = null) {
    const ct = String(contentType || '').toLowerCase();
    if (ct.includes('video/')) return true;
    if (ct.includes('application/octet-stream') && buf && buf.length > 10_000) {
        // Check MP4 ftyp box signature
        if (buf.slice(4, 8).toString('ascii') === 'ftyp') return true;
    }
    return false;
}

async function downloadInstagramVideoFromUrl(videoUrl, outDir, info, source, headers = {}) {
    const rawPath = path.join(outDir, `ig_${uniqueId()}.mp4`);
    try {
        const { buffer, contentType } = await downloadFileToDisk(videoUrl, rawPath, {
            'User-Agent': BOT_UA,
            'Referer': 'https://www.instagram.com/',
            ...headers
        });
        const ct = String(contentType || '').toLowerCase();
        if (ct.includes('text/html') || ct.includes('image/') || buffer.length < 10_000) {
            try { fs.unlinkSync(rawPath); } catch {}
            throw new Error(`Respons bukan video valid (${ct || 'unknown'}, ${buffer.length} bytes).`);
        }
        const finalPath = await convertToWhatsappMp4(rawPath);
        return {
            files: [],
            singleFile: finalPath,
            info: { title: `Instagram ${info.type === 'reel' ? 'Reel' : 'Video'}`, uploader: 'Instagram', view_count: 0 },
            source
        };
    } catch (err) {
        try { if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath); } catch {}
        throw err;
    }
}

async function downloadInstagramViaEmbedHtml(info, outDir) {
    const urls = [
        `https://www.instagram.com/${info.type}/${info.shortcode}/embed/captioned/`,
        `https://www.instagram.com/${info.type}/${info.shortcode}/embed/`
    ];
    let lastErr = null;
    for (const embedUrl of urls) {
        try {
            const res = await axios.get(embedUrl, {
                timeout: 20_000,
                maxRedirects: 5,
                headers: {
                    'User-Agent': BROWSER_UA,
                    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                    'Accept-Language': 'en-US,en;q=0.9,id;q=0.8',
                    'Referer': 'https://www.instagram.com/'
                }
            });
            const html = typeof res.data === 'string' ? res.data : '';
            if (!html) continue;
            const { videos } = parseOgMediaUrls(html);
            for (const videoUrl of videos) {
                try {
                    return await downloadInstagramVideoFromUrl(videoUrl, outDir, info, 'instagram-embed-video', { 'User-Agent': BROWSER_UA });
                } catch (e) {
                    lastErr = e;
                }
            }
        } catch (e) {
            lastErr = e;
        }
    }
    throw lastErr || new Error('Embed Instagram tidak berisi video.');
}

// ─── Instagram ──────────────────────────────────────────────────────────────
async function downloadInstagramViaProxy(info, outDir, { allowImageFallback = false } = {}) {
    const proxyCandidates = [
        { name: 'kkinstagram', url: `https://www.kkinstagram.com/${info.type}/${info.shortcode}/` },
        { name: 'd-ddinstagram', url: `https://d.ddinstagram.com/${info.type}/${info.shortcode}/` },
        { name: 'ddinstagram', url: `https://www.ddinstagram.com/${info.type}/${info.shortcode}/` },
        { name: 'd-vxinstagram', url: `https://d.vxinstagram.com/${info.type}/${info.shortcode}/` },
        { name: 'vxinstagram', url: `https://www.vxinstagram.com/${info.type}/${info.shortcode}/` }
    ];

    const videoOnly = isInstagramVideoOnlyType(info);
    let deferredImageCandidate = null;
    const proxyErrors = [];

    for (const candidate of proxyCandidates) {
        try {
            const res = await axios.get(candidate.url, {
                responseType: 'arraybuffer',
                timeout: 25_000,
                maxRedirects: 6,
                headers: { 'User-Agent': BOT_UA }
            });

            const contentType = String(res.headers['content-type'] || '').toLowerCase();
            const buf = Buffer.from(res.data);

            if (isLikelyVideoUrlOrBuffer(contentType, buf) && buf.length > 10_000) {
                const rawPath = path.join(outDir, `ig_${uniqueId()}.mp4`);
                fs.writeFileSync(rawPath, buf);
                const finalPath = await convertToWhatsappMp4(rawPath);
                return {
                    files: [],
                    singleFile: finalPath,
                    info: { title: `Instagram ${info.type === 'reel' ? 'Reel' : 'Video'}`, uploader: 'Instagram', view_count: 0 },
                    source: `${candidate.name}-video`
                };
            }

            if (contentType.includes('image/') && buf.length > 2_000) {
                if (!videoOnly && !deferredImageCandidate) {
                    const ext = contentType.includes('png') ? '.png' : '.jpg';
                    deferredImageCandidate = {
                        kind: 'buffer',
                        buffer: buf,
                        ext,
                        source: `${candidate.name}-image`
                    };
                } else {
                    proxyErrors.push(`${candidate.name}: hanya gambar`);
                }
                continue;
            }

            if (contentType.includes('text/html') && buf.length > 100) {
                const { videos, images } = parseOgMediaUrls(buf.toString('utf8'));
                for (const videoUrl of videos) {
                    try {
                        return await downloadInstagramVideoFromUrl(videoUrl, outDir, info, `${candidate.name}-og-video`);
                    } catch (e) {
                        proxyErrors.push(`${candidate.name}-og-vid: ${e.message}`);
                    }
                }
                if (images.length && !videoOnly && !deferredImageCandidate) {
                    deferredImageCandidate = {
                        kind: 'urls',
                        urls: images.slice(0, 10),
                        source: `${candidate.name}-og-image`
                    };
                } else if (images.length) {
                    proxyErrors.push(`${candidate.name}: hanya og:image`);
                } else {
                    proxyErrors.push(`${candidate.name}: HTML tanpa media`);
                }
                continue;
            }

            proxyErrors.push(`${candidate.name}: respons tidak dikenali (${contentType || 'unknown'}, ${buf.length} bytes)`);
        } catch (err) {
            proxyErrors.push(`${candidate.name}: ${err.message}`);
        }
    }

    if (allowImageFallback && !videoOnly && deferredImageCandidate) {
        if (deferredImageCandidate.kind === 'buffer') {
            const imgPath = path.join(outDir, `ig_${uniqueId()}${deferredImageCandidate.ext}`);
            fs.writeFileSync(imgPath, deferredImageCandidate.buffer);
            return {
                files: [],
                singleFile: imgPath,
                info: { title: 'Instagram Post', uploader: 'Instagram', view_count: 0 },
                source: deferredImageCandidate.source
            };
        }
        if (deferredImageCandidate.kind === 'urls' && deferredImageCandidate.urls.length) {
            const files = [];
            for (let i = 0; i < deferredImageCandidate.urls.length; i++) {
                const imgPath = path.join(outDir, `ig_${uniqueId()}_${i}.jpg`);
                try {
                    const { buffer, contentType } = await downloadFileToDisk(deferredImageCandidate.urls[i], imgPath, { 'User-Agent': BOT_UA });
                    if (contentType.toLowerCase().includes('text/html') || buffer.length < 2_000) {
                        try { fs.unlinkSync(imgPath); } catch {}
                        continue;
                    }
                    files.push(imgPath);
                } catch {
                    try { if (fs.existsSync(imgPath)) fs.unlinkSync(imgPath); } catch {}
                }
            }
            if (files.length) {
                return {
                    files: files.length > 1 ? files : [],
                    singleFile: files.length === 1 ? files[0] : null,
                    info: { title: 'Instagram Post', uploader: 'Instagram', view_count: 0 },
                    source: deferredImageCandidate.source
                };
            }
        }
    }

    return {
        failed: true,
        deferredImageCandidate: !videoOnly ? deferredImageCandidate : null,
        error: proxyErrors.join('; ') || 'Semua proxy Instagram gagal mengembalikan video.'
    };
}

async function downloadInstagramViaCookieApi(info, outDir) {
    const cookieHeader = loadNetscapeCookieHeader([
        path.resolve('./ig_cookies'),
        path.resolve('./ig_cookies.txt')
    ]);
    if (!cookieHeader) {
        throw new Error('Cookie Instagram tidak ditemukan.');
    }
    const mediaId = shortcodeToMediaId(info.shortcode);
    if (!mediaId) {
        throw new Error('Shortcode Instagram tidak valid.');
    }

    const res = await axios.get(`https://i.instagram.com/api/v1/media/${mediaId}/info/`, {
        timeout: 20_000,
        headers: {
            'User-Agent': 'Instagram 275.0.0.27.98 Android',
            'X-IG-App-ID': '936619743392459',
            'Cookie': cookieHeader,
            'Accept': '*/*'
        }
    });

    const item = res.data?.items?.[0];
    if (!item) {
        throw new Error(res.data?.message || 'Media Instagram tidak ditemukan via API.');
    }

    const title = item.caption?.text ? String(item.caption.text).slice(0, 120) : 'Instagram Media';
    const uploader = item.user?.username || 'Instagram';
    const viewCount = item.play_count || item.view_count || 0;

    if (Array.isArray(item.video_versions) && item.video_versions.length) {
        const rawPath = path.join(outDir, `ig_${uniqueId()}.mp4`);
        await downloadFileToDisk(item.video_versions[0].url, rawPath);
        const finalPath = await convertToWhatsappMp4(rawPath);
        return {
            files: [],
            singleFile: finalPath,
            info: { title, uploader, view_count: viewCount },
            source: 'instagram-api-v1'
        };
    }

    if (Array.isArray(item.carousel_media) && item.carousel_media.length) {
        const files = [];
        for (let i = 0; i < Math.min(item.carousel_media.length, 10); i++) {
            const media = item.carousel_media[i];
            if (media?.video_versions?.[0]?.url) {
                const rawPath = path.join(outDir, `ig_${uniqueId()}_${i}.mp4`);
                await downloadFileToDisk(media.video_versions[0].url, rawPath);
                files.push(await convertToWhatsappMp4(rawPath));
            } else if (media?.image_versions2?.candidates?.[0]?.url) {
                const imgPath = path.join(outDir, `ig_${uniqueId()}_${i}.jpg`);
                await downloadFileToDisk(media.image_versions2.candidates[0].url, imgPath);
                files.push(imgPath);
            }
        }
        if (files.length) {
            return {
                files: files.length > 1 ? files : [],
                singleFile: files.length === 1 ? files[0] : null,
                info: { title, uploader, view_count: viewCount },
                source: 'instagram-api-carousel'
            };
        }
    }

    const imgUrl = item.image_versions2?.candidates?.[0]?.url;
    if (imgUrl) {
        const imgPath = path.join(outDir, `ig_${uniqueId()}.jpg`);
        await downloadFileToDisk(imgUrl, imgPath);
        return {
            files: [],
            singleFile: imgPath,
            info: { title, uploader, view_count: viewCount },
            source: 'instagram-api-image'
        };
    }

    throw new Error('Tidak ada URL media dalam respons Instagram API.');
}

// ─── TikTok ─────────────────────────────────────────────────────────────────
function normalizeTikwmUrl(u = '') {
    const s = String(u || '').trim();
    if (!s) return '';
    if (s.startsWith('//')) return `https:${s}`;
    if (s.startsWith('/')) return `https://www.tikwm.com${s}`;
    return s;
}

async function downloadTikTokViaTikwm(rawUrl, outDir) {
    const expanded = await expandShortUrl(rawUrl);
    const candidates = [...new Set([expanded, rawUrl])];
    let payload = null;

    for (const targetUrl of candidates) {
        try {
            const res = await axios.post(
                'https://www.tikwm.com/api/',
                new URLSearchParams({ url: targetUrl, hd: '1' }).toString(),
                {
                    timeout: 25_000,
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                        'User-Agent': BROWSER_UA,
                        'Referer': 'https://www.tikwm.com/'
                    }
                }
            );
            if (res.data?.code === 0 && res.data?.data) {
                payload = res.data;
                break;
            }
        } catch {}

        try {
            const res = await axios.get('https://www.tikwm.com/api/', {
                params: { url: targetUrl, hd: 1 },
                timeout: 25_000,
                headers: {
                    'User-Agent': BROWSER_UA,
                    'Referer': 'https://www.tikwm.com/'
                }
            });
            if (res.data?.code === 0 && res.data?.data) {
                payload = res.data;
                break;
            }
        } catch {}
    }

    if (!payload?.data) {
        throw new Error('TikWM tidak mengembalikan media.');
    }

    const data = payload.data;
    const info = {
        title: data.title || 'TikTok Media',
        uploader: data.author?.nickname || data.author?.unique_id || 'TikTok',
        view_count: data.play_count || 0
    };

    const dlHeaders = {
        'User-Agent': BROWSER_UA,
        'Referer': 'https://www.tikwm.com/'
    };

    if (Array.isArray(data.images) && data.images.length) {
        const files = [];
        for (let i = 0; i < Math.min(data.images.length, 10); i++) {
            const imgUrl = normalizeTikwmUrl(data.images[i]);
            if (!imgUrl) continue;
            const imgPath = path.join(outDir, `tt_${uniqueId()}_${i}.jpg`);
            await downloadFileToDisk(imgUrl, imgPath, dlHeaders);
            files.push(imgPath);
        }
        if (files.length) {
            return {
                files: files.length > 1 ? files : [],
                singleFile: files.length === 1 ? files[0] : null,
                info,
                source: 'tikwm-slideshow'
            };
        }
    }

    const videoCandidates = [data.hdplay, data.play, data.wmplay].map(normalizeTikwmUrl).filter(Boolean);
    for (const playUrl of videoCandidates) {
        const rawPath = path.join(outDir, `tt_${uniqueId()}.mp4`);
        try {
            const { buffer, contentType } = await downloadFileToDisk(playUrl, rawPath, dlHeaders);
            if (contentType.toLowerCase().includes('text/html') || buffer.length < 15_000) {
                try { fs.unlinkSync(rawPath); } catch {}
                continue;
            }
            const finalPath = await convertToWhatsappMp4(rawPath);
            return {
                files: [],
                singleFile: finalPath,
                info,
                source: 'tikwm-video'
            };
        } catch {
            try { if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath); } catch {}
        }
    }

    throw new Error('URL video/gambar TikTok tidak dapat diunduh dari TikWM.');
}

// ─── Facebook ───────────────────────────────────────────────────────────────
function extractFacebookVideoUrlsFromHtml(html = '') {
    const patterns = [
        /"browser_native_hd_url"\s*:\s*"([^"]+)"/g,
        /"playable_url_quality_hd"\s*:\s*"([^"]+)"/g,
        /"hd_src_no_ratelimit"\s*:\s*"([^"]+)"/g,
        /"hd_src"\s*:\s*"([^"]+)"/g,
        /"browser_native_sd_url"\s*:\s*"([^"]+)"/g,
        /"playable_url"\s*:\s*"([^"]+)"/g,
        /"sd_src_no_ratelimit"\s*:\s*"([^"]+)"/g,
        /"sd_src"\s*:\s*"([^"]+)"/g
    ];
    const found = [];
    for (const re of patterns) {
        for (const m of html.matchAll(re)) {
            const decoded = decodeHtmlAndJsonUrl(m[1]);
            if (decoded && /^https?:\/\//i.test(decoded) && !decoded.includes('static.xx.fbcdn.net')) {
                found.push(decoded);
            }
        }
    }
    const og = parseOgMediaUrls(html);
    for (const v of og.videos) {
        if (/^https?:\/\//i.test(v)) found.push(v);
    }
    return [...new Set(found)];
}

async function downloadFacebookViaHtml(rawUrl, outDir) {
    const expanded = await expandShortUrl(rawUrl);
    const urlsToTry = [
        { url: expanded, ua: BROWSER_UA },
        { url: `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(expanded)}&show_text=false`, ua: BROWSER_UA },
        { url: expanded.replace(/^https?:\/\/(www|web)\./i, 'https://m.'), ua: MOBILE_UA }
    ];

    const fbCookie = loadNetscapeCookieHeader([
        path.resolve('./fb_cookies.txt'),
        path.resolve('./cookiesfb.txt')
    ]);

    for (const target of urlsToTry) {
        try {
            const headers = {
                'User-Agent': target.ua,
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'en-US,en;q=0.9,id;q=0.8',
                'Sec-Fetch-Dest': 'document',
                'Sec-Fetch-Mode': 'navigate'
            };
            if (fbCookie) headers['Cookie'] = fbCookie;

            const res = await axios.get(target.url, {
                timeout: 25_000,
                maxRedirects: 6,
                headers
            });
            const html = typeof res.data === 'string' ? res.data : '';
            if (!html) continue;

            const titleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
                || html.match(/<title[^>]*>([^<]+)<\/title>/i);
            const title = titleMatch ? decodeHtmlAndJsonUrl(titleMatch[1]).slice(0, 120) : 'Facebook Video';

            const videoUrls = extractFacebookVideoUrlsFromHtml(html);
            for (const videoUrl of videoUrls) {
                const rawPath = path.join(outDir, `fb_${uniqueId()}.mp4`);
                try {
                    const { buffer, contentType } = await downloadFileToDisk(videoUrl, rawPath, {
                        'User-Agent': BROWSER_UA,
                        'Referer': 'https://www.facebook.com/'
                    });
                    if (contentType.toLowerCase().includes('text/html') || buffer.length < 15_000) {
                        try { fs.unlinkSync(rawPath); } catch {}
                        continue;
                    }
                    const finalPath = await convertToWhatsappMp4(rawPath);
                    return {
                        files: [],
                        singleFile: finalPath,
                        info: { title, uploader: 'Facebook', view_count: 0 },
                        source: 'facebook-html'
                    };
                } catch {
                    try { if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath); } catch {}
                }
            }
        } catch {}
    }

    throw new Error('Tidak dapat mengambil URL video Facebook dari halaman.');
}

// ─── yt-dlp CLI (terbaik untuk YouTube, FB & TikTok di VPS) ─────────────────
async function runYtDlpAttempt(cmd, baseArgs, targetUrl, outDir, cookieFile = null, extraArgs = []) {
    const baseName = `dl_${uniqueId()}`;
    const outTpl = path.join(outDir, `${baseName}.%(ext)s`);
    const args = [
        ...baseArgs,
        '--no-playlist',
        '--no-warnings',
        '--socket-timeout', '30',
        '--retries', '2',
        '--fragment-retries', '2',
        '-f', 'best[ext=mp4][height<=720]/bestvideo[ext=mp4][height<=720]+bestaudio[ext=m4a]/best[ext=mp4]/best',
        '--merge-output-format', 'mp4',
        '-o', outTpl,
        '--print', 'after_move:filepath',
        '--print', '%(title)s|||%(uploader)s|||%(view_count)s',
        ...extraArgs
    ];
    if (cookieFile && fs.existsSync(cookieFile)) {
        args.push('--cookies', cookieFile);
    }
    args.push(targetUrl);

    const { stdout } = await execFilePromise(cmd, args, { timeout: 180_000, maxBuffer: 25 * 1024 * 1024 });
    const lines = String(stdout || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);

    let filePath = null;
    let infoLine = '';
    for (const line of lines) {
        if (line.includes('|||')) {
            infoLine = line;
        } else if (fs.existsSync(line)) {
            filePath = line;
        }
    }
    if (!filePath) {
        const match = fs.readdirSync(outDir).find(f => f.startsWith(baseName));
        if (match) filePath = path.join(outDir, match);
    }
    if (!filePath || !fs.existsSync(filePath)) {
        throw new Error('File hasil yt-dlp tidak ditemukan.');
    }

    const [titleRaw, uploaderRaw, viewsRaw] = infoLine.split('|||');
    const ext = path.extname(filePath).toLowerCase();
    const finalPath = ['.mp4', '.mkv', '.webm', '.mov'].includes(ext)
        ? await convertToWhatsappMp4(filePath)
        : filePath;

    return {
        files: [],
        singleFile: finalPath,
        info: {
            title: titleRaw && titleRaw !== 'NA' ? titleRaw.slice(0, 120) : 'Media Video',
            uploader: uploaderRaw && uploaderRaw !== 'NA' ? uploaderRaw : '-',
            view_count: Number(viewsRaw) || 0
        },
        source: 'yt-dlp'
    };
}

async function downloadViaYtDlpCli(url, outDir) {
    const runners = [
        { cmd: 'yt-dlp', baseArgs: [] },
        { cmd: pythonCmd, baseArgs: ['-m', 'yt_dlp'] }
    ];

    let cookieFile = null;
    const extraArgs = [];
    let targetUrl = url;

    if (isYouTubeUrl(url)) {
        targetUrl = normalizeYouTubeUrl(url);
        cookieFile = path.resolve('./cookiesyt.txt');
        extraArgs.push('--extractor-args', 'youtube:player_client=android,ios,web');
    } else if (isTikTokUrl(url)) {
        cookieFile = path.resolve('./tiktok_cookies.txt');
    } else if (isFacebookUrl(url)) {
        cookieFile = fs.existsSync(path.resolve('./fb_cookies.txt'))
            ? path.resolve('./fb_cookies.txt')
            : path.resolve('./cookiesfb.txt');
    } else if (isInstagramUrl(url)) {
        cookieFile = fs.existsSync(path.resolve('./ig_cookies'))
            ? path.resolve('./ig_cookies')
            : path.resolve('./ig_cookies.txt');
    }

    let lastErr = null;
    for (const runner of runners) {
        try {
            return await runYtDlpAttempt(runner.cmd, runner.baseArgs, targetUrl, outDir, cookieFile, extraArgs);
        } catch (err) {
            lastErr = err;
            const msg = String(err?.message || err);
            // If runner itself doesn't exist, skip to next runner
            if (/ENOENT|No module named yt_dlp/i.test(msg)) continue;
            // If cookie caused auth/invalid error, retry once without cookies
            if (cookieFile && fs.existsSync(cookieFile)) {
                try {
                    return await runYtDlpAttempt(runner.cmd, runner.baseArgs, targetUrl, outDir, null, extraArgs);
                } catch (err2) {
                    lastErr = err2;
                }
            }
        }
    }

    throw lastErr || new Error('yt-dlp tidak tersedia.');
}

async function downloadViaPythonScript(url) {
    const scriptPath = path.resolve('./moduls/downloader.py');
    const { stdout, stderr } = await execFilePromise(
        pythonCmd,
        [scriptPath, url],
        { maxBuffer: 50 * 1024 * 1024, timeout: 180_000 }
    );

    if (stderr) {
        console.error('PYTHON STDERR:', stderr);
    }

    let files = [];
    let singleFile = null;
    let info = null;

    for (const line of stdout.split(/\r?\n/)) {
        if (line.startsWith('::FILES::')) {
            try {
                files = JSON.parse(line.replace('::FILES::', ''));
            } catch (e) {
                console.error('Gagal membaca FILES:', e.message);
            }
        } else if (line.startsWith('::FILE::')) {
            singleFile = line.replace('::FILE::', '').trim();
        } else if (line.startsWith('::INFO::')) {
            try {
                info = JSON.parse(line.replace('::INFO::', ''));
            } catch (e) {
                console.error('Gagal membaca INFO:', e.message);
            }
        }
    }

    if (!files.length && !singleFile) {
        throw new Error('Tidak ada file ditemukan dari Python downloader.');
    }

    return { files, singleFile, info, source: 'python-downloader' };
}

/**
 * Smart multi-layer media downloader for Instagram, TikTok, Facebook, and YouTube.
 */
export async function downloadMediaSmart(url, outDir = DEFAULT_OUT_DIR) {
    ensureDir(outDir);
    let cleanUrl = String(url || '').trim();
    const errors = [];

    if (isInstagramUrl(cleanUrl)) {
        if (isInstagramShareUrl(cleanUrl)) {
            const expanded = await expandShortUrl(cleanUrl);
            if (expanded && isInstagramUrl(expanded)) {
                cleanUrl = expanded;
            }
        }
        const igInfo = extractInstagramInfo(cleanUrl);
        const videoOnly = isInstagramVideoOnlyType(igInfo);
        let deferredImageCandidate = null;

        // 1. Primary: yt-dlp CLI (uses ig_cookies if present, retries without cookies)
        try {
            return await downloadViaYtDlpCli(cleanUrl, outDir);
        } catch (err) {
            errors.push(`yt-dlp: ${String(err.message || err).slice(0, 260)}`);
        }

        if (igInfo) {
            // 2. Instagram private API with cookie (full HD video, carousel, and original photo)
            try {
                return await downloadInstagramViaCookieApi(igInfo, outDir);
            } catch (err) {
                errors.push(`ig-api: ${err.message}`);
            }

            // 3. Instagram direct embed HTML (extracts video_url / <video> without proxy thumbnail)
            try {
                return await downloadInstagramViaEmbedHtml(igInfo, outDir);
            } catch (err) {
                errors.push(`ig-embed: ${err.message}`);
            }

            // 4. Rotating proxy fixers — strict video-first pass (never return thumbnail on Reels/TV)
            try {
                const proxyRes = await downloadInstagramViaProxy(igInfo, outDir, { allowImageFallback: false });
                if (proxyRes && !proxyRes.failed) {
                    return proxyRes;
                }
                if (proxyRes?.deferredImageCandidate) {
                    deferredImageCandidate = proxyRes.deferredImageCandidate;
                }
                if (proxyRes?.error) {
                    errors.push(`ig-proxy: ${proxyRes.error}`);
                }
            } catch (err) {
                errors.push(`ig-proxy: ${err.message}`);
            }
        }

        // 5. Python downloader fallback
        try {
            const pyRes = await downloadViaPythonScript(cleanUrl);
            const pySingle = String(pyRes?.singleFile || '');
            const pyIsImage = /\.(jpg|jpeg|png|webp)$/i.test(pySingle) && !pyRes?.files?.length;
            if (!videoOnly || !pyIsImage) {
                return pyRes;
            }
            errors.push('python: hanya mengembalikan gambar untuk video Reel/TV');
            try { if (pySingle && fs.existsSync(pySingle)) fs.unlinkSync(pySingle); } catch {}
        } catch (err) {
            errors.push(`python: ${String(err.message || err).slice(0, 260)}`);
        }

        // 6. Genuine photo post fallback (/p/ only, never for /reel/ or /tv/)
        if (!videoOnly && deferredImageCandidate) {
            if (deferredImageCandidate.kind === 'buffer') {
                const imgPath = path.join(outDir, `ig_${uniqueId()}${deferredImageCandidate.ext}`);
                fs.writeFileSync(imgPath, deferredImageCandidate.buffer);
                return {
                    files: [],
                    singleFile: imgPath,
                    info: { title: 'Instagram Post', uploader: 'Instagram', view_count: 0 },
                    source: deferredImageCandidate.source
                };
            }
            if (deferredImageCandidate.kind === 'urls' && deferredImageCandidate.urls.length) {
                const files = [];
                for (let i = 0; i < deferredImageCandidate.urls.length; i++) {
                    const imgPath = path.join(outDir, `ig_${uniqueId()}_${i}.jpg`);
                    try {
                        const { buffer, contentType } = await downloadFileToDisk(deferredImageCandidate.urls[i], imgPath, { 'User-Agent': BOT_UA });
                        if (contentType.toLowerCase().includes('text/html') || buffer.length < 2_000) {
                            try { fs.unlinkSync(imgPath); } catch {}
                            continue;
                        }
                        files.push(imgPath);
                    } catch {
                        try { if (fs.existsSync(imgPath)) fs.unlinkSync(imgPath); } catch {}
                    }
                }
                if (files.length) {
                    return {
                        files: files.length > 1 ? files : [],
                        singleFile: files.length === 1 ? files[0] : null,
                        info: { title: 'Instagram Post', uploader: 'Instagram', view_count: 0 },
                        source: deferredImageCandidate.source
                    };
                }
            }
        }

        throw new Error(errors.join(' | ') || 'Semua metode unduh Instagram gagal.');
    }

    if (isTikTokUrl(cleanUrl)) {
        try {
            return await downloadTikTokViaTikwm(cleanUrl, outDir);
        } catch (err) {
            errors.push(`tikwm: ${err.message}`);
        }
    }

    if (isFacebookUrl(cleanUrl)) {
        try {
            return await downloadFacebookViaHtml(cleanUrl, outDir);
        } catch (err) {
            errors.push(`fb-html: ${err.message}`);
        }
    }

    // Try yt-dlp CLI / python3 -m yt_dlp (primary for YouTube, strong fallback for FB & TikTok)
    try {
        return await downloadViaYtDlpCli(cleanUrl, outDir);
    } catch (err) {
        errors.push(`yt-dlp: ${String(err.message || err).slice(0, 260)}`);
    }

    // Final fallback: moduls/downloader.py
    try {
        return await downloadViaPythonScript(cleanUrl);
    } catch (err) {
        errors.push(`python: ${String(err.message || err).slice(0, 260)}`);
    }

    throw new Error(errors.join(' | ') || 'Semua metode unduh media gagal.');
}
