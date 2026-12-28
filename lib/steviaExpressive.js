import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import sharp from 'sharp';
import { Sticker } from 'wa-sticker-formatter';

const STICKER_CACHE_DIR = path.resolve('./bot/stickers');
const REACT_COOLDOWN_MS = 35_000;
const STICKER_COOLDOWN_MS = 120_000;

const lastReactAtMap = new Map();
const lastStickerAtMap = new Map();
const stickerGenLocks = new Map();
const recentStickerIdxMap = new Map();

function escapeXml(str = '') {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

const STICKER_PRESETS = {
    ngambek: [
        { emoji: '😤', line1: 'HMPH!', line2: 'KESEL TAU!', bg: '#FEE2E2', border: '#EF4444', text: '#991B1B', badge: '#FCA5A5' },
        { emoji: '💢', line1: 'STOP', line2: 'SPAM DONG!', bg: '#FFF1F2', border: '#E11D48', text: '#881337', badge: '#FDA4AF' },
        { emoji: '😒', line1: 'DIEM AH', line2: 'LAGI BADMOOD', bg: '#FEF2F2', border: '#DC2626', text: '#7F1D1D', badge: '#FECACA' },
        { emoji: '😠', line1: 'AWAS YA', line2: 'JANGAN GITU!', bg: '#FFE4E6', border: '#BE123C', text: '#881337', badge: '#FB7185' }
    ],
    luluh: [
        { emoji: '🥹', line1: 'YAUDAH', line2: 'DIMAAFIN~', bg: '#FEF9C3', border: '#F59E0B', text: '#78350F', badge: '#FDE68A' },
        { emoji: '🌸', line1: 'BAIKAN', line2: 'YUK HEHE', bg: '#FCE7F3', border: '#EC4899', text: '#831843', badge: '#FBCFE8' },
        { emoji: '💛', line1: 'IYA IYA', line2: 'NGGAK MARAH', bg: '#FEF3C7', border: '#D97706', text: '#78350F', badge: '#FCD34D' }
    ],
    ketawa: [
        { emoji: '😂', line1: 'NGAKAK', line2: 'BANGET!!', bg: '#E0F2FE', border: '#0284C7', text: '#0C4A6E', badge: '#BAE6FD' },
        { emoji: '🤣', line1: 'WKWKWK', line2: 'ADA AJA!', bg: '#ECFCCB', border: '#65A30D', text: '#365314', badge: '#D9F99D' },
        { emoji: '😜', line1: 'HEHEHE', line2: 'BISA AJA', bg: '#F3E8FF', border: '#9333EA', text: '#581C87', badge: '#E9D5FF' }
    ],
    becanda: [
        { emoji: '😏', line1: 'DIH', line2: 'GITU AMAT!', bg: '#FFEDD5', border: '#EA580C', text: '#7C2D12', badge: '#FED7AA' },
        { emoji: '🥰', line1: 'MAKASIH', line2: 'YAA HEHE', bg: '#FCE7F3', border: '#DB2777', text: '#831843', badge: '#FBCFE8' },
        { emoji: '👍', line1: 'MANTAP', line2: 'GASKEUN!', bg: '#DCFCE7', border: '#16A34A', text: '#14532D', badge: '#BBF7D0' },
        { emoji: '👀', line1: 'CIYEE', line2: 'KETAUAN', bg: '#E0E7FF', border: '#4F46E5', text: '#312E81', badge: '#C7D2FE' }
    ],
    sapa: [
        { emoji: '☀️', line1: 'PAGI!!', line2: 'SEMANGAT YA', bg: '#FEF9C3', border: '#EAB308', text: '#713F12', badge: '#FEF08A' },
        { emoji: '🌙', line1: 'MALEM~', line2: 'ISTIRAHAT', bg: '#E0E7FF', border: '#4338CA', text: '#1E1B4B', badge: '#C7D2FE' },
        { emoji: '✨', line1: 'HALO!!', line2: 'LAGI APA?', bg: '#ECFDF5', border: '#10B981', text: '#064E3B', badge: '#A7F3D0' }
    ]
};

function pickNonRepeatingIdx(category, len) {
    if (len <= 1) return 0;
    const prev = recentStickerIdxMap.get(category) ?? -1;
    const candidates = Array.from({ length: len }, (_, i) => i).filter(i => i !== prev);
    const chosen = candidates[Math.floor(Math.random() * candidates.length)] ?? 0;
    recentStickerIdxMap.set(category, chosen);
    return chosen;
}

export async function getOrCreateMoodStickerBuffer(category = 'becanda', forcedIndex = null) {
    const safeCat = STICKER_PRESETS[category] ? category : 'becanda';
    const list = STICKER_PRESETS[safeCat];
    const idx = (Number.isInteger(forcedIndex) && forcedIndex >= 0 && forcedIndex < list.length)
        ? forcedIndex
        : pickNonRepeatingIdx(safeCat, list.length);
    const preset = list[idx];

    await fs.mkdir(STICKER_CACHE_DIR, { recursive: true });
    const filePath = path.join(STICKER_CACHE_DIR, `stevia_${safeCat}_${idx}.webp`);

    if (fsSync.existsSync(filePath)) {
        try {
            const st = fsSync.statSync(filePath);
            if (st.size > 1000) {
                return await fs.readFile(filePath);
            }
        } catch {}
    }

    const lockKey = `${safeCat}:${idx}`;
    if (stickerGenLocks.has(lockKey)) {
        return stickerGenLocks.get(lockKey);
    }

    const task = (async () => {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
            <defs>
                <filter id="shadow" x="-10%" y="-10%" width="120%" height="120%">
                    <feDropShadow dx="0" dy="10" stdDeviation="12" flood-color="#0F172A" flood-opacity="0.16"/>
                </filter>
            </defs>
            <rect x="28" y="42" width="456" height="428" rx="68" fill="${preset.bg}" stroke="${preset.border}" stroke-width="12" filter="url(#shadow)"/>
            <circle cx="256" cy="176" r="88" fill="${preset.badge}" opacity="0.72"/>
            <text x="256" y="216" text-anchor="middle" font-family="Noto Color Emoji, Noto Sans, DejaVu Sans, sans-serif" font-size="124">${escapeXml(preset.emoji)}</text>
            <text x="256" y="346" text-anchor="middle" fill="${preset.text}" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="60" font-weight="900" letter-spacing="1">${escapeXml(preset.line1)}</text>
            <text x="256" y="416" text-anchor="middle" fill="${preset.text}" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="40" font-weight="800" opacity="0.92">${escapeXml(preset.line2)}</text>
        </svg>`;

        const pngBuf = await sharp(Buffer.from(svg)).png().toBuffer();
        const sticker = new Sticker(pngBuf, {
            pack: 'Stevia',
            author: 'Ekspresi Stevia',
            type: 'full',
            quality: 85
        });
        const webpBuf = await sticker.toBuffer();
        await fs.writeFile(filePath, webpBuf).catch(() => {});
        return webpBuf;
    })();

    stickerGenLocks.set(lockKey, task);
    try {
        return await task;
    } finally {
        stickerGenLocks.delete(lockKey);
    }
}

export function pickSteviaEmojiReaction({ text = '', replyText = '', category = '' } = {}) {
    if (category === 'ngambek') {
        return ['😤', '💢', '😒', '😠'][Math.floor(Math.random() * 4)];
    }
    if (category === 'luluh') {
        return ['🥹', '💛', '🌸'][Math.floor(Math.random() * 3)];
    }
    if (category === 'sapa') {
        return ['👋', '✨', '😊'][Math.floor(Math.random() * 3)];
    }

    const p = `${String(text || '')} ${String(replyText || '')}`.toLowerCase();
    if (/\b(?:wkwk+|haha+|hehe+|ngakak|lucu|kocak|lawak|hihi+)\b|😂|🤣/.test(p)) {
        return Math.random() < 0.55 ? '😂' : '🤣';
    }
    if (/\b(?:cantik|cakep|manis|imut|gemes|ganteng|keren|cakep)\b|🥰|😍/.test(p)) {
        return Math.random() < 0.5 ? '🥰' : '😊';
    }
    if (/\b(?:makasih|terima\s*kasih|thanks|thank\s*you|makasi|sama-sama)\b/.test(p)) {
        return Math.random() < 0.5 ? '💛' : '🤗';
    }
    if (/\b(?:jelek|burik|nyebelin|galak|jahat|rese|sombong|somse)\b/.test(p)) {
        return Math.random() < 0.5 ? '😒' : '😏';
    }
    if (/\b(?:mantap|bagus|oke|sip|setuju|benar|bener|keren|hebat|semangat)\b/.test(p)) {
        return Math.random() < 0.5 ? '👍' : '✨';
    }
    if (/\b(?:capek|lelah|sedih|galau|pusing|stres|stress|sakit|nangis)\b/.test(p)) {
        return Math.random() < 0.5 ? '🫂' : '🥺';
    }
    if (/\b(?:wah|serius|hah|masa\s+sih|anjir|anjay|kaget|gila)\b|!{2,}/.test(p)) {
        return Math.random() < 0.5 ? '😮' : '👀';
    }
    return '';
}

export function classifyMoodStickerCategory({ text = '', replyText = '', category = '' } = {}) {
    if (category && STICKER_PRESETS[category]) return category;
    const p = `${String(text || '')} ${String(replyText || '')}`.toLowerCase();
    if (/\b(?:wkwk+|haha+|ngakak|kocak|lawak)\b|😂|🤣/.test(p)) return 'ketawa';
    if (/\b(?:cantik|cakep|manis|imut|makasih|jelek|galak|nyebelin|dih|salting|ciye|mantap|keren)\b/.test(p)) return 'becanda';
    return '';
}

export async function maybeSendSteviaReaction({ sock, from, msg, text = '', replyText = '', category = '', force = false } = {}) {
    if (!sock || !from || !msg?.key) return false;
    const now = Date.now();
    const last = lastReactAtMap.get(from) || 0;
    if (!force && now - last < REACT_COOLDOWN_MS) return false;

    const emoji = pickSteviaEmojiReaction({ text, replyText, category });
    if (!emoji) return false;

    if (!force && Math.random() > 0.72) return false;

    lastReactAtMap.set(from, now);
    if (lastReactAtMap.size > 300) {
        const oldest = lastReactAtMap.keys().next().value;
        if (oldest !== undefined) lastReactAtMap.delete(oldest);
    }

    try {
        await sock.sendMessage(from, {
            react: { text: emoji, key: msg.key }
        });
        return emoji;
    } catch {
        return false;
    }
}

export async function maybeSendSteviaMoodSticker({
    sock,
    from,
    msg = null,
    category = '',
    text = '',
    replyText = '',
    probability = 0.45,
    force = false
} = {}) {
    if (!sock || !from) return false;
    const resolvedCategory = classifyMoodStickerCategory({ text, replyText, category });
    if (!resolvedCategory) return false;

    const now = Date.now();
    const last = lastStickerAtMap.get(from) || 0;
    const minGap = resolvedCategory === 'luluh' ? 30_000 : STICKER_COOLDOWN_MS;
    if (!force && now - last < minGap) return false;
    if (!force && Math.random() > probability) return false;

    lastStickerAtMap.set(from, now);
    if (lastStickerAtMap.size > 300) {
        const oldest = lastStickerAtMap.keys().next().value;
        if (oldest !== undefined) lastStickerAtMap.delete(oldest);
    }

    try {
        const buffer = await getOrCreateMoodStickerBuffer(resolvedCategory);
        await sock.sendMessage(from, { sticker: buffer }, msg ? { quoted: msg } : undefined);
        return resolvedCategory;
    } catch (err) {
        console.warn(`⚠️ Gagal kirim stiker ekspresif (${resolvedCategory}):`, err.message);
        return false;
    }
}
