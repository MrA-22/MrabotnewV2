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
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';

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

function extractInstagramInfo(url = '') {
    const match = String(url).match(/instagram\.com\/(?:[^/]+\/)?(reel|reels|p|tv)\/([a-zA-Z0-9_-]+)/i);
    if (!match) return null;
    const rawType = match[1].toLowerCase();
    const type = rawType === 'reels' ? 'reel' : rawType;
    return { type, shortcode: match[2] };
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
        timeout: 45_000,
        maxRedirects: 5,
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
    const decode = (s) => String(s || '')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#x27;/g, "'");

    const videos = [];
    const images = [];

    for (const m of html.matchAll(/<meta[^>]+(?:property|name)=["']og:video(?::secure_url)?["'][^>]+content=["']([^"']+)["']/gi)) {
        videos.push(decode(m[1]));
    }
    for (const m of html.matchAll(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:video(?::secure_url)?["']/gi)) {
        videos.push(decode(m[1]));
    }
    for (const m of html.matchAll(/<meta[^>]+(?:property|name)=["']og:image["'][^>]+content=["']([^"']+)["']/gi)) {
        images.push(decode(m[1]));
    }
    for (const m of html.matchAll(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:image["']/gi)) {
        images.push(decode(m[1]));
    }

    return {
        videos: [...new Set(videos)],
        images: [...new Set(images)]
    };
}

async function downloadInstagramViaProxy(info, outDir) {
    const proxyUrl = `https://www.kkinstagram.com/${info.type}/${info.shortcode}/`;
    const res = await axios.get(proxyUrl, {
        responseType: 'arraybuffer',
        timeout: 35_000,
        maxRedirects: 6,
        headers: { 'User-Agent': BOT_UA }
    });

    const contentType = String(res.headers['content-type'] || '').toLowerCase();
    const buf = Buffer.from(res.data);

    if (contentType.includes('video/') && buf.length > 10_000) {
        const rawPath = path.join(outDir, `ig_${uniqueId()}.mp4`);
        fs.writeFileSync(rawPath, buf);
        const finalPath = await convertToWhatsappMp4(rawPath);
        return {
            files: [],
            singleFile: finalPath,
            info: { title: `Instagram ${info.type === 'reel' ? 'Reel' : 'Video'}`, uploader: 'Instagram', view_count: 0 },
            source: 'kkinstagram-video'
        };
    }

    if (contentType.includes('image/') && buf.length > 2_000) {
        const ext = contentType.includes('png') ? '.png' : '.jpg';
        const imgPath = path.join(outDir, `ig_${uniqueId()}${ext}`);
        fs.writeFileSync(imgPath, buf);
        return {
            files: [],
            singleFile: imgPath,
            info: { title: 'Instagram Post', uploader: 'Instagram', view_count: 0 },
            source: 'kkinstagram-image'
        };
    }

    // Parse HTML og:video / og:image fallback if proxy served HTML
    if (contentType.includes('text/html') && buf.length > 100) {
        const { videos, images } = parseOgMediaUrls(buf.toString('utf8'));
        if (videos.length) {
            const rawPath = path.join(outDir, `ig_${uniqueId()}.mp4`);
            await downloadFileToDisk(videos[0], rawPath, { 'User-Agent': BOT_UA });
            const finalPath = await convertToWhatsappMp4(rawPath);
            return {
                files: [],
                singleFile: finalPath,
                info: { title: `Instagram ${info.type === 'reel' ? 'Reel' : 'Video'}`, uploader: 'Instagram', view_count: 0 },
                source: 'kkinstagram-og-video'
            };
        }
        if (images.length) {
            const files = [];
            for (let i = 0; i < Math.min(images.length, 10); i++) {
                const imgPath = path.join(outDir, `ig_${uniqueId()}_${i}.jpg`);
                await downloadFileToDisk(images[i], imgPath, { 'User-Agent': BOT_UA });
                files.push(imgPath);
            }
            return {
                files: files.length > 1 ? files : [],
                singleFile: files.length === 1 ? files[0] : null,
                info: { title: 'Instagram Post', uploader: 'Instagram', view_count: 0 },
                source: 'kkinstagram-og-image'
            };
        }
    }

    throw new Error(`kkinstagram tidak mengembalikan media (${contentType || 'unknown'}, ${buf.length} bytes).`);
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

async function downloadTikTokViaTikwm(url, outDir) {
    const res = await axios.post(
        'https://www.tikwm.com/api/',
        new URLSearchParams({ url }).toString(),
        {
            timeout: 25_000,
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'User-Agent': BROWSER_UA
            }
        }
    );

    if (res.data?.code !== 0 || !res.data?.data) {
        throw new Error(res.data?.msg || 'TikWM tidak mengembalikan media.');
    }

    const data = res.data.data;
    const info = {
        title: data.title || 'TikTok Media',
        uploader: data.author?.nickname || data.author?.unique_id || 'TikTok',
        view_count: data.play_count || 0
    };

    if (Array.isArray(data.images) && data.images.length) {
        const files = [];
        for (let i = 0; i < Math.min(data.images.length, 10); i++) {
            const imgPath = path.join(outDir, `tt_${uniqueId()}_${i}.jpg`);
            await downloadFileToDisk(data.images[i], imgPath);
            files.push(imgPath);
        }
        return {
            files,
            singleFile: null,
            info,
            source: 'tikwm-slideshow'
        };
    }

    const playUrl = data.play || data.wmplay;
    if (playUrl) {
        const rawPath = path.join(outDir, `tt_${uniqueId()}.mp4`);
        await downloadFileToDisk(playUrl, rawPath);
        const finalPath = await convertToWhatsappMp4(rawPath);
        return {
            files: [],
            singleFile: finalPath,
            info,
            source: 'tikwm-video'
        };
    }

    throw new Error('URL video/gambar TikTok tidak ditemukan.');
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
 * Smart multi-layer media downloader for Instagram, TikTok, and YouTube/other URLs.
 * Uses pure Node.js fast-paths first for Instagram & TikTok (no Python Playwright/yt-dlp required),
 * then falls back to moduls/downloader.py via safe execFile (no shell interpolation).
 */
export async function downloadMediaSmart(url, outDir = DEFAULT_OUT_DIR) {
    ensureDir(outDir);
    const errors = [];

    if (isInstagramUrl(url)) {
        const igInfo = extractInstagramInfo(url);
        if (igInfo) {
            try {
                return await downloadInstagramViaProxy(igInfo, outDir);
            } catch (err) {
                errors.push(`ig-proxy: ${err.message}`);
            }
            try {
                return await downloadInstagramViaCookieApi(igInfo, outDir);
            } catch (err) {
                errors.push(`ig-api: ${err.message}`);
            }
        }
    }

    if (isTikTokUrl(url)) {
        try {
            return await downloadTikTokViaTikwm(url, outDir);
        } catch (err) {
            errors.push(`tikwm: ${err.message}`);
        }
    }

    try {
        return await downloadViaPythonScript(url);
    } catch (err) {
        errors.push(`python: ${String(err.message || err).slice(0, 300)}`);
    }

    throw new Error(errors.join(' | ') || 'Semua metode unduh media gagal.');
}
