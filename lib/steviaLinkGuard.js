import axios from 'axios';
import dns from 'dns/promises';
import net from 'net';

const URL_REGEX = /(?:https?:\/\/[^\s<>"'`]+|\b(?:bit\.ly|tinyurl\.com|s\.id|t\.co|cutt\.ly|rebrand\.ly|shorturl\.at|tiny\.cc|is\.gd|v\.gd|rb\.gy|wa\.me|chat\.whatsapp\.com|t\.me|linktr\.ee)\/[a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=%-]+)/gi;

const SHORTENER_DOMAINS = new Set([
    'bit.ly', 'tinyurl.com', 's.id', 't.co', 'cutt.ly', 'rebrand.ly',
    'shorturl.at', 'tiny.cc', 'is.gd', 'v.gd', 'rb.gy', 'shrtco.de',
    'gg.gg', 'ow.ly', 'clk.sh', 'ouo.io', 'short.io', 't.ly', 'lnkd.in',
    'buff.ly', 'goo.gl', 'tiny.one', 'urlz.fr', 'surl.li', 'clck.ru'
]);

const MAJOR_TRUSTED_DOMAINS = new Set([
    'youtube.com', 'youtu.be', 'music.youtube.com',
    'instagram.com', 'tiktok.com', 'vt.tiktok.com', 'vm.tiktok.com',
    'facebook.com', 'fb.watch', 'x.com', 'twitter.com',
    'spotify.com', 'open.spotify.com',
    'whatsapp.com', 'wa.me', 'chat.whatsapp.com',
    'github.com', 'wikipedia.org', 'id.wikipedia.org', 'en.wikipedia.org',
    'google.com', 'maps.google.com', 'drive.google.com', 'docs.google.com'
]);

const RISKY_TLDS = new Set([
    'xyz', 'top', 'click', 'tk', 'ml', 'ga', 'cf', 'gq',
    'cfd', 'sbs', 'cyou', 'icu', 'rest', 'bar', 'buzz', 'loan', 'win'
]);

const OFFICIAL_BRAND_DOMAINS = {
    bca: ['bca.co.id', 'klikbca.com'],
    bri: ['bri.co.id'],
    bni: ['bni.co.id'],
    mandiri: ['bankmandiri.co.id', 'livin.bankmandiri.co.id'],
    bsi: ['bankbsi.co.id'],
    dana: ['dana.id'],
    ovo: ['ovo.id'],
    gopay: ['gopay.co.id', 'gojek.com'],
    shopeepay: ['shopee.co.id', 'shopeepay.co.id'],
    shopee: ['shopee.co.id', 'shp.ee', 's.shopee.co.id'],
    tokopedia: ['tokopedia.com', 'tokopedia.link'],
    linkaja: ['linkaja.id'],
    jne: ['jne.co.id'],
    jnt: ['jet.co.id', 'jtexpress.id'],
    posindonesia: ['posindonesia.co.id'],
    whatsapp: ['whatsapp.com', 'wa.me', 'chat.whatsapp.com'],
    instagram: ['instagram.com'],
    facebook: ['facebook.com', 'fb.com', 'fb.watch'],
    tiktok: ['tiktok.com', 'vt.tiktok.com', 'vm.tiktok.com'],
    google: ['google.com', 'google.co.id', 'goo.gl', 'accounts.google.com'],
    telegram: ['telegram.org', 't.me'],
    pajak: ['pajak.go.id'],
    bpjs: ['bpjs-kesehatan.go.id', 'bpjsketenagakerjaan.go.id']
};

const DANGEROUS_EXT_RE = /\.(?:apk|exe|msi|bat|cmd|scr|vbs|js|jar|ps1)(?:$|[?#])/i;
const PHISHING_TITLE_RE = /(?:undangan\s+(?:pernikahan|nikah)|cek\s+resi|paket\s+(?:anda|terkendala|kurir)|klaim\s+(?:saldo|hadiah|dana\s*kaget)|verifikasi\s+(?:akun|rekening|blokir)|bantuan\s+sosial|bansos|e-?tilang)/i;

// Cache ringan 45 detik agar link yang sama di grup tidak dicek berulang dalam waktu singkat
const recentAutoCheckCache = new Map();
const AUTO_CHECK_DEDUPE_MS = 45_000;

function matchesDomainOrSub(hostname = '', domain = '') {
    const h = hostname.toLowerCase();
    const d = domain.toLowerCase();
    return h === d || h.endsWith(`.${d}`);
}

function matchesDomainSet(hostname = '', set = new Set()) {
    for (const d of set) {
        if (matchesDomainOrSub(hostname, d)) return true;
    }
    return false;
}

function isPrivateOrLocalIp(ip = '') {
    const clean = String(ip || '').trim().toLowerCase();
    if (!clean) return true;
    if (clean === '::1' || clean === '0:0:0:0:0:0:0:1') return true;
    if (clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd')) return true;
    const v4Match = clean.match(/^(?:.*:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
    const v4 = v4Match ? v4Match[1] : clean;
    if (!net.isIPv4(v4)) return net.isIP(clean) !== 6;
    const parts = v4.split('.').map(Number);
    if (parts.some(n => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
}

async function assertPublicHost(hostname = '') {
    const host = String(hostname || '').trim().toLowerCase();
    if (!host) throw new Error('Host URL tidak valid.');
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
        throw new Error('Alamat lokal tidak diizinkan.');
    }
    if (net.isIP(host)) {
        if (isPrivateOrLocalIp(host)) throw new Error('IP internal/lokal tidak diizinkan.');
        return;
    }
    const records = await dns.lookup(host, { all: true, verbatim: true });
    if (!records?.length) throw new Error('Domain tidak ditemukan (DNS gagal).');
    for (const r of records) {
        if (isPrivateOrLocalIp(r.address)) {
            throw new Error('Domain mengarah ke jaringan lokal/internal.');
        }
    }
}

export function normalizeInputUrl(raw = '') {
    let clean = String(raw || '').trim().replace(/[),.;!?\]>]+$/g, '');
    if (!clean) return '';
    if (!/^https?:\/\//i.test(clean)) {
        clean = `https://${clean}`;
    }
    try {
        const u = new URL(clean);
        if (!['http:', 'https:'].includes(u.protocol) || !u.hostname || !u.hostname.includes('.')) {
            return '';
        }
        return u.toString();
    } catch {
        return '';
    }
}

export function extractUrlsFromText(text = '') {
    const matches = String(text || '').match(URL_REGEX) || [];
    const out = [];
    const seen = new Set();
    for (const m of matches) {
        const norm = normalizeInputUrl(m);
        if (norm && !seen.has(norm)) {
            seen.add(norm);
            out.push(norm);
        }
    }
    return out;
}

export function getQuotedTextFromMsg(msg, unwrappedMsg) {
    const ctx = unwrappedMsg?.extendedTextMessage?.contextInfo
        || msg?.message?.extendedTextMessage?.contextInfo
        || unwrappedMsg?.imageMessage?.contextInfo
        || unwrappedMsg?.videoMessage?.contextInfo
        || null;
    const q = ctx?.quotedMessage;
    if (!q) return '';
    return String(
        q.conversation
        || q.extendedTextMessage?.text
        || q.imageMessage?.caption
        || q.videoMessage?.caption
        || q.documentMessage?.caption
        || ctx?.quotedMessage?.ephemeralMessage?.message?.extendedTextMessage?.text
        || ''
    ).trim();
}

/**
 * Deteksi perintah natural Stevia untuk shortlink dan cek link manual:
 * - "stevia short link ini", "stevia shortin https://...", "stevia perpendek link ..."
 * - "stevia cek link https://...", "stevia cekin link ini"
 */
export function parseSteviaLinkIntent(rawText = '') {
    const text = String(rawText || '').trim();
    if (!text) return null;
    const lead = text.match(/^(?:[!./#@])?stevia?[\s,:\-!]+(.+)$/i);
    if (!lead) return null;

    const body = lead[1]
        .trim()
        .replace(/^(?:(?:tolong|coba|dong|bisa|mohon|please|pls|bantuin|bantu|langsung|sekarang)\s+)+/i, '')
        .trim();

    if (/^(?:short(?:en|in)?|perpendek|pendekin|ringkas(?:in)?|bikin(?:in)?\s+short(?:link)?)\s*(?:link|url|tautan)?\b/i.test(body)) {
        const rest = body
            .replace(/^(?:short(?:en|in)?|perpendek|pendekin|ringkas(?:in)?|bikin(?:in)?\s+short(?:link)?)\s*(?:link|url|tautan)?\b/i, '')
            .replace(/^(?:ini|itu|dong|ya|nya)\b/i, '')
            .trim();
        return { type: 'short', urlText: rest };
    }

    if (/^(?:(?:cek(?:in)?|periksa|scan|aman(?:in|\s+ga|\s+nggak|\s+gak)?)\s+(?:link|url|tautan)|ceklink)\b/i.test(body)) {
        const rest = body
            .replace(/^(?:(?:cek(?:in)?|periksa|scan|aman(?:in|\s+ga|\s+nggak|\s+gak)?)\s+(?:link|url|tautan)|ceklink)\b/i, '')
            .replace(/^(?:ini|itu|dong|ya|nya)\b/i, '')
            .trim();
        return { type: 'check', urlText: rest };
    }

    return null;
}

function extractHtmlTitle(html = '') {
    const m = String(html || '').match(/<title[^>]*>([\s\S]{1,160}?)<\/title>/i);
    if (!m) return '';
    return m[1].replace(/\s+/g, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").trim();
}

function extractMetaRefreshUrl(html = '', baseUrl = '') {
    const m = String(html || '').match(/<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*url=([^"'>\s]+)/i);
    if (!m?.[1]) return '';
    try {
        return new URL(m[1].trim(), baseUrl).toString();
    } catch {
        return '';
    }
}

export async function inspectUrlSafety(rawUrl) {
    const startUrl = normalizeInputUrl(rawUrl);
    if (!startUrl) {
        throw new Error('Link tidak valid. Sertakan URL dengan format lengkap (mis. `https://...`).');
    }

    const startObj = new URL(startUrl);
    const warnings = [];
    const dangers = [];

    if (startObj.username || startObj.password) {
        dangers.push('URL memakai karakter `@`/kredensial penyamaran domain');
    }
    if (/xn--/i.test(startObj.hostname)) {
        dangers.push('Domain memakai punycode (`xn--`), rawan pemalsuan huruf');
    }
    if (net.isIP(startObj.hostname)) {
        dangers.push('Link mengarah langsung ke alamat IP tanpa domain resmi');
    }

    const isShortener = matchesDomainSet(startObj.hostname, SHORTENER_DOMAINS);
    const chain = [startUrl];
    let currentUrl = startUrl;
    let statusCode = 0;
    let contentType = '';
    let pageTitle = '';
    let reachError = '';

    for (let hop = 0; hop < 6; hop++) {
        let curObj;
        try {
            curObj = new URL(currentUrl);
            await assertPublicHost(curObj.hostname);
        } catch (err) {
            reachError = err.message || 'Host tidak bisa diakses.';
            break;
        }

        try {
            const res = await axios.get(currentUrl, {
                maxRedirects: 0,
                timeout: 7000,
                validateStatus: () => true,
                maxContentLength: 262144,
                responseType: 'text',
                headers: {
                    'User-Agent': 'Mozilla/5.0 (compatible; SteviaLinkGuard/1.0)',
                    'Accept': 'text/html,application/xhtml+xml,*/*;q=0.8',
                    'Range': 'bytes=0-32767'
                }
            });

            statusCode = res.status;
            contentType = String(res.headers?.['content-type'] || '').toLowerCase();

            if (res.status >= 300 && res.status < 400 && res.headers?.location) {
                const nextUrl = new URL(res.headers.location, currentUrl).toString();
                if (!chain.includes(nextUrl)) {
                    chain.push(nextUrl);
                    currentUrl = nextUrl;
                    continue;
                }
            }

            if (typeof res.data === 'string' && contentType.includes('text/html')) {
                pageTitle = extractHtmlTitle(res.data);
                const metaNext = extractMetaRefreshUrl(res.data, currentUrl);
                if (metaNext && metaNext !== currentUrl && !chain.includes(metaNext)) {
                    chain.push(metaNext);
                    currentUrl = metaNext;
                    continue;
                }
            }
            break;
        } catch (err) {
            reachError = err.code === 'ECONNABORTED'
                ? 'Timeout saat membuka tujuan link'
                : (err.message || 'Gagal menghubungi tujuan link');
            break;
        }
    }

    const finalUrl = currentUrl;
    const finalObj = new URL(finalUrl);
    const finalHost = finalObj.hostname.toLowerCase();
    const startHost = startObj.hostname.toLowerCase();
    const tld = finalHost.split('.').pop() || '';
    const redirectedCrossDomain = finalHost !== startHost && !finalHost.endsWith(`.${startHost}`) && !startHost.endsWith(`.${finalHost}`);

    if (finalObj.username || finalObj.password) {
        dangers.push('Tujuan link menyamarkan domain dengan `@`');
    }
    if (/xn--/i.test(finalHost) && !dangers.some(d => d.includes('punycode'))) {
        dangers.push('Domain tujuan memakai punycode (`xn--`)');
    }
    if (net.isIP(finalHost) && !dangers.some(d => d.includes('alamat IP'))) {
        dangers.push('Tujuan mengarah langsung ke alamat IP mentah');
    }
    if (DANGEROUS_EXT_RE.test(finalObj.pathname) || contentType.includes('android.package-archive') || contentType.includes('x-msdownload')) {
        dangers.push('File unduhan berbahaya (`.apk` / executable) — rawan penipuan/malware');
    }

    // Cek kemiripan merek resmi (phishing lookalike)
    for (const [brand, officialList] of Object.entries(OFFICIAL_BRAND_DOMAINS)) {
        const brandRe = new RegExp(`(?:^|[^a-z])${brand}(?:[^a-z]|$)`, 'i');
        if (brandRe.test(finalHost) || brandRe.test(finalObj.pathname)) {
            const isOfficial = officialList.some(d => matchesDomainOrSub(finalHost, d));
            if (!isOfficial && !matchesDomainSet(finalHost, MAJOR_TRUSTED_DOMAINS)) {
                dangers.push(`Menyebut *${brand.toUpperCase()}* tapi bukan domain resmi (${finalHost})`);
                break;
            }
        }
    }

    if (pageTitle && PHISHING_TITLE_RE.test(pageTitle) && !matchesDomainSet(finalHost, MAJOR_TRUSTED_DOMAINS)) {
        dangers.push(`Judul halaman mencurigakan: _"${pageTitle.slice(0, 70)}"_`);
    }

    if (finalObj.protocol === 'http:') {
        warnings.push('Memakai HTTP biasa (tidak terenkripsi HTTPS)');
    }
    if (RISKY_TLDS.has(tld)) {
        warnings.push(`Ekstensi domain berisiko (\`.${tld}\`)`);
    }
    if (redirectedCrossDomain) {
        warnings.push(`Redirect ke domain lain (\`${finalHost}\`)`);
    }
    if (reachError) {
        warnings.push(reachError);
    }

    const isMajorTrusted = !dangers.length
        && !isShortener
        && !redirectedCrossDomain
        && finalObj.protocol === 'https:'
        && matchesDomainSet(finalHost, MAJOR_TRUSTED_DOMAINS);

    const risk = dangers.length > 0
        ? 'danger'
        : (warnings.length > 0 ? 'warning' : 'safe');

    const shouldAutoReport = risk !== 'safe' || isShortener || redirectedCrossDomain || !isMajorTrusted;

    return {
        startUrl,
        finalUrl,
        startHost,
        finalHost,
        chain,
        redirectedCrossDomain,
        isShortener,
        isMajorTrusted,
        shouldAutoReport,
        statusCode,
        contentType,
        pageTitle,
        risk,
        severity: risk,
        dangers,
        warnings
    };
}

export function shouldNotifyAutoGroupCheck(report) {
    return Boolean(report?.shouldAutoReport);
}

export function shouldSkipRecentGroupCheck(chatId = '', rawUrl = '') {
    const url = normalizeInputUrl(rawUrl) || String(rawUrl || '').trim();
    if (!chatId || !url) return true;
    const cacheKey = `${chatId}:${url}`;
    const now = Date.now();
    const prev = recentAutoCheckCache.get(cacheKey);
    if (prev && (now - prev.ts) < AUTO_CHECK_DEDUPE_MS) {
        return true;
    }
    recentAutoCheckCache.set(cacheKey, { ts: now });
    if (recentAutoCheckCache.size > 300) {
        for (const [k, v] of recentAutoCheckCache.entries()) {
            if (now - v.ts > AUTO_CHECK_DEDUPE_MS) recentAutoCheckCache.delete(k);
        }
    }
    return false;
}

export function formatLinkCheckReply(res, { auto = false, isAuto = false } = {}) {
    const autoMode = Boolean(auto || isAuto);
    const header = res.risk === 'danger'
        ? '🚨 *Peringatan Link Berbahaya*'
        : (res.risk === 'warning'
            ? '⚠️ *Link Perlu Diwaspadai*'
            : (autoMode ? '🔍 *Cek Link Otomatis*' : '✅ *Hasil Cek Link*'));

    const statusLabel = res.risk === 'danger'
        ? '*Berbahaya / Indikasi Phishing*'
        : (res.risk === 'warning'
            ? '*Mencurigakan — cek lagi sebelum klik*'
            : '*Aman / Terbuka normal*');

    const lines = [`> Status: ${statusLabel}`];

    if (res.redirectedCrossDomain || res.isShortener) {
        lines.push(`> Asal: \`${res.startHost}\``);
        lines.push(`> Tujuan asli: ${res.finalUrl}`);
    } else {
        lines.push(`> Domain: \`${res.finalHost}\`${res.statusCode ? ` (${res.statusCode})` : ''}`);
    }

    if (res.pageTitle && res.risk !== 'danger') {
        lines.push(`> Judul: _${res.pageTitle.slice(0, 80)}_`);
    }

    for (const d of res.dangers.slice(0, 3)) {
        lines.push(`> ❗ ${d}`);
    }
    for (const w of res.warnings.slice(0, 2)) {
        lines.push(`> • ${w}`);
    }

    if (res.risk === 'danger') {
        lines.push(`> ⛔ Jangan asal klik, login, atau install file dari link ini!`);
    }

    return `${header}\n${lines.join('\n')}`;
}

export function formatLinkInspectionReply(report, opts = {}) {
    return formatLinkCheckReply(report, opts);
}

export async function shortenUrl(rawUrl) {
    const url = normalizeInputUrl(rawUrl);
    if (!url) {
        throw new Error('Link tidak valid. Kirim atau reply link yang diawali `https://...`');
    }
    const u = new URL(url);
    await assertPublicHost(u.hostname);

    const providers = [
        {
            name: 'is.gd',
            run: async () => {
                const res = await axios.get('https://is.gd/create.php', {
                    params: { format: 'simple', url },
                    timeout: 8000
                });
                const out = String(res.data || '').trim();
                if (!/^https?:\/\/is\.gd\/\S+/i.test(out)) throw new Error('is.gd error');
                return out;
            }
        },
        {
            name: 'tinyurl',
            run: async () => {
                const res = await axios.get('https://tinyurl.com/api-create.php', {
                    params: { url },
                    timeout: 8000
                });
                const out = String(res.data || '').trim();
                if (!/^https?:\/\/tinyurl\.com\/\S+/i.test(out)) throw new Error('tinyurl error');
                return out;
            }
        },
        {
            name: 'v.gd',
            run: async () => {
                const res = await axios.get('https://v.gd/create.php', {
                    params: { format: 'simple', url },
                    timeout: 8000
                });
                const out = String(res.data || '').trim();
                if (!/^https?:\/\/v\.gd\/\S+/i.test(out)) throw new Error('v.gd error');
                return out;
            }
        },
        {
            name: 'cleanuri',
            run: async () => {
                const res = await axios.post('https://cleanuri.com/api/v1/shorten', { url }, { timeout: 8000 });
                const out = String(res.data?.result_url || '').trim();
                if (!/^https?:\/\//i.test(out)) throw new Error('cleanuri error');
                return out;
            }
        }
    ];

    let lastErr = null;
    for (const p of providers) {
        try {
            const shortUrl = await p.run();
            return { originalUrl: url, shortUrl, provider: p.name };
        } catch (err) {
            lastErr = err;
        }
    }

    throw new Error(`Semua layanan shortlink lagi sibuk (${lastErr?.message || 'timeout'}). Coba lagi sebentar ya.`);
}

export async function shortenUrlWithFallback(rawUrl) {
    return shortenUrl(rawUrl);
}

export function formatShortLinkReply({ originalUrl, shortUrl, provider }) {
    const cleanOrig = originalUrl.length > 64 ? `${originalUrl.slice(0, 61)}...` : originalUrl;
    return [
        '🔗 *Shortlink Berhasil*',
        `> Asli: \`${cleanOrig}\``,
        `> Pendek (${provider}): ${shortUrl}`,
        '',
        '> 📋 Perintah bot: `.menu`'
    ].join('\n');
}

export async function autoCheckGroupLinks({ sock, msg, from, text = '', unwrappedMsg = null }) {
    if (!from?.endsWith('@g.us') || msg?.key?.fromMe) return false;
    const urls = extractUrlsFromText(text);
    if (!urls.length) return false;

    const targets = urls.slice(0, 2);
    const reports = [];
    let anyMajorTrusted = false;

    for (const url of targets) {
        if (shouldSkipRecentGroupCheck(from, url)) continue;
        try {
            const result = await inspectUrlSafety(url);
            if (result.shouldAutoReport) {
                reports.push(result);
            } else if (result.isMajorTrusted) {
                anyMajorTrusted = true;
            }
        } catch {}
    }

    if (reports.length > 0) {
        const replyText = reports.length === 1
            ? formatLinkCheckReply(reports[0], { auto: true })
            : reports.map((r, i) => `*#${i + 1}*\n${formatLinkCheckReply(r, { auto: true })}`).join('\n\n');
        await sock.sendMessage(from, { text: replyText }, { quoted: msg });
        return true;
    }

    if (anyMajorTrusted) {
        await sock.sendMessage(from, { react: { text: '🛡️', key: msg.key } }).catch(() => {});
    }

    return false;
}
