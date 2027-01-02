import sharp from 'sharp';
import fetch from 'node-fetch';
import {
    buildAmbientSakuraSvg,
    buildAmbientSparklesSvg,
    buildAmbientHeartsSvg,
    buildAmbientLaceCornersSvg
} from './profileCardStickers.js';

const COUPLE_W = 920;
const COUPLE_H = 440;

function escapeXml(str = '') {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function sanitizeDisplayText(str = '', maxLen = 22, fallback = 'Seseorang') {
    const cleaned = String(str ?? '')
        .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned) return fallback;
    return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1).trim()}…` : cleaned;
}

function buildInitial(name = '') {
    const cleaned = String(name || '').trim();
    const match = cleaned.match(/[A-Za-z0-9]/);
    return match ? match[0].toUpperCase() : '?';
}

async function buildCircleAvatar(ppBuffer, size, borderColor = '#F472B6', borderWidth = 4) {
    if (!ppBuffer || !Buffer.isBuffer(ppBuffer) || ppBuffer.length === 0) return null;
    try {
        const innerSize = Math.max(24, Math.round(size - borderWidth * 2));
        const r = innerSize / 2;
        const maskSvg = Buffer.from(
            `<svg width="${innerSize}" height="${innerSize}" xmlns="http://www.w3.org/2000/svg"><circle cx="${r}" cy="${r}" r="${r}" fill="#FFFFFF"/></svg>`
        );
        const cropped = await sharp(ppBuffer)
            .resize(innerSize, innerSize, { fit: 'cover', position: 'centre' })
            .composite([{ input: maskSvg, blend: 'dest-in' }])
            .png()
            .toBuffer();

        const cx = size / 2;
        const cy = size / 2;
        const ringSvg = Buffer.from(
            `<svg width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg">
                <circle cx="${cx}" cy="${cy}" r="${Math.max(1, size / 2 - borderWidth / 2)}" fill="none" stroke="${borderColor}" stroke-width="${borderWidth}"/>
            </svg>`
        );

        return await sharp({
            create: {
                width: size,
                height: size,
                channels: 4,
                background: { r: 0, g: 0, b: 0, alpha: 0 }
            }
        })
            .composite([
                { input: cropped, left: borderWidth, top: borderWidth },
                { input: ringSvg, left: 0, top: 0 }
            ])
            .png()
            .toBuffer();
    } catch {
        return null;
    }
}

export async function fetchProfileBuffer(sock, jid, timeoutMs = 5000) {
    if (!sock || !jid) return null;
    try {
        const url = await Promise.race([
            sock.profilePictureUrl(jid, 'image').catch(() => null),
            new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs))
        ]);
        if (!url) return null;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const res = await fetch(url, { signal: controller.signal });
            if (!res.ok) return null;
            const buf = await res.buffer();
            return buf && buf.length > 100 ? buf : null;
        } finally {
            clearTimeout(timer);
        }
    } catch {
        return null;
    }
}

export async function generateCoupleCard({
    user1Name = 'Kamu',
    user2Name = 'Pasangan',
    pp1Buffer = null,
    pp2Buffer = null,
    dateLabel = '-',
    daysTogether = 0,
    loveLevel = 1,
    lovePoints = 0,
    loveTitle = '',
    isJustStarted = false,
    botName = 'Stevia'
} = {}) {
    const name1 = sanitizeDisplayText(user1Name, 20, 'Kamu');
    const name2 = sanitizeDisplayText(user2Name, 20, 'Pasangan');
    const init1 = buildInitial(name1);
    const init2 = buildInitial(name2);
    const safeDate = escapeXml(sanitizeDisplayText(dateLabel, 28, '-'));
    const safeBot = escapeXml(sanitizeDisplayText(botName, 20, 'Stevia'));

    const daysNum = Number.isFinite(Number(daysTogether)) ? Math.max(0, Math.floor(Number(daysTogether))) : 0;
    const lamaLabel = isJustStarted
        ? 'Hari Pertama · Baru Jadian!'
        : (daysNum === 0 ? 'Hari Pertama Bersama' : `${daysNum} Hari Bersama`);

    const safeLv = Math.max(1, Math.floor(Number(loveLevel) || 1));
    const safePts = Math.max(0, Math.floor(Number(lovePoints) || 0));
    const safeLoveTitle = escapeXml(sanitizeDisplayText(loveTitle || (isJustStarted ? 'Baru Jadian' : 'PDKT Hangat'), 20, 'Pasangan'));
    const loveBadgeLabel = `Lv.${safeLv} · ${safeLoveTitle}${safePts > 0 ? ` (${safePts} pts)` : ''}`;

    const eyebrowText = isJustStarted ? 'RESMI JADIAN' : 'KARTU PASANGAN';
    const fontFamily = 'Noto Sans, Segoe UI, Arial, sans-serif';

    const avSize = 154;
    const av1Cx = 258;
    const av2Cx = 662;
    const avCy = 186;
    const avHalf = avSize / 2;

    const [avatar1Buf, avatar2Buf] = await Promise.all([
        buildCircleAvatar(pp1Buffer, avSize, '#F9A8D4', 4),
        buildCircleAvatar(pp2Buffer, avSize, '#FDE68A', 4)
    ]);

    const fallbackAvatarSvg = (cx, cy, initial, ringColor, gradId) => `
        <g>
            <circle cx="${cx}" cy="${cy}" r="${avHalf - 2}" fill="url(#${gradId})" stroke="${ringColor}" stroke-width="4"/>
            <text x="${cx}" y="${cy + 18}" text-anchor="middle" font-family="${fontFamily}" font-size="54" font-weight="700" fill="#FFF1F2">${escapeXml(initial)}</text>
        </g>
    `;

    const svg = `
    <svg width="${COUPLE_W}" height="${COUPLE_H}" viewBox="0 0 ${COUPLE_W} ${COUPLE_H}" xmlns="http://www.w3.org/2000/svg">
        <defs>
            <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#281124"/>
                <stop offset="48%" stop-color="#3A1634"/>
                <stop offset="100%" stop-color="#1E1330"/>
            </linearGradient>
            <radialGradient id="centerGlow" cx="50%" cy="42%" r="46%">
                <stop offset="0%" stop-color="#F472B6" stop-opacity="0.34"/>
                <stop offset="55%" stop-color="#C084FC" stop-opacity="0.14"/>
                <stop offset="100%" stop-color="#1E1330" stop-opacity="0"/>
            </radialGradient>
            <radialGradient id="leftAura" cx="28%" cy="42%" r="28%">
                <stop offset="0%" stop-color="#FB7185" stop-opacity="0.28"/>
                <stop offset="100%" stop-color="#281124" stop-opacity="0"/>
            </radialGradient>
            <radialGradient id="rightAura" cx="72%" cy="42%" r="28%">
                <stop offset="0%" stop-color="#FDE68A" stop-opacity="0.22"/>
                <stop offset="100%" stop-color="#1E1330" stop-opacity="0"/>
            </radialGradient>
            <linearGradient id="roseGoldBorder" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#F9A8D4"/>
                <stop offset="50%" stop-color="#FDE68A"/>
                <stop offset="100%" stop-color="#C084FC"/>
            </linearGradient>
            <linearGradient id="heartGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stop-color="#FB7185"/>
                <stop offset="100%" stop-color="#DB2777"/>
            </linearGradient>
            <linearGradient id="avGrad1" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#831843"/>
                <stop offset="100%" stop-color="#4C1D95"/>
            </linearGradient>
            <linearGradient id="avGrad2" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#9D174D"/>
                <stop offset="100%" stop-color="#3730A3"/>
            </linearGradient>
            <clipPath id="cardClip">
                <rect x="0" y="0" width="${COUPLE_W}" height="${COUPLE_H}" rx="28" ry="28"/>
            </clipPath>
        </defs>

        <g clip-path="url(#cardClip)">
            <rect width="${COUPLE_W}" height="${COUPLE_H}" fill="url(#bgGrad)"/>
            <rect width="${COUPLE_W}" height="${COUPLE_H}" fill="url(#centerGlow)"/>
            <rect width="${COUPLE_W}" height="${COUPLE_H}" fill="url(#leftAura)"/>
            <rect width="${COUPLE_W}" height="${COUPLE_H}" fill="url(#rightAura)"/>

            ${buildAmbientHeartsSvg(COUPLE_W, COUPLE_H)}
            ${buildAmbientSakuraSvg(COUPLE_W, COUPLE_H)}
            ${buildAmbientSparklesSvg(COUPLE_W, COUPLE_H, '#FDE68A')}
            ${buildAmbientLaceCornersSvg(COUPLE_W, COUPLE_H, '#FBCFE8')}

            <!-- Bingkai double rose-gold -->
            <rect x="10" y="10" width="${COUPLE_W - 20}" height="${COUPLE_H - 20}" rx="22" ry="22" fill="none" stroke="url(#roseGoldBorder)" stroke-width="2.2" stroke-opacity="0.88"/>
            <rect x="18" y="18" width="${COUPLE_W - 36}" height="${COUPLE_H - 36}" rx="17" ry="17" fill="none" stroke="#FBCFE8" stroke-width="0.9" stroke-opacity="0.28"/>

            <!-- Header -->
            <text x="58" y="54" font-family="${fontFamily}" font-size="13" font-weight="700" letter-spacing="3.2" fill="#FDE68A">${eyebrowText}</text>
            <text x="${COUPLE_W - 58}" y="54" text-anchor="end" font-family="${fontFamily}" font-size="13" font-weight="700" letter-spacing="2.4" fill="#F9A8D4">${safeBot.toUpperCase()}</text>

            <!-- Halo lembut di belakang kedua foto -->
            <circle cx="${av1Cx}" cy="${avCy}" r="${avHalf + 14}" fill="#F472B6" fill-opacity="0.16" stroke="#FBCFE8" stroke-opacity="0.28" stroke-width="1.2"/>
            <circle cx="${av2Cx}" cy="${avCy}" r="${avHalf + 14}" fill="#FDE68A" fill-opacity="0.12" stroke="#FDE68A" stroke-opacity="0.28" stroke-width="1.2"/>

            <!-- Pita penghubung -->
            <line x1="${av1Cx + avHalf + 14}" y1="${avCy}" x2="${av2Cx - avHalf - 14}" y2="${avCy}" stroke="#F9A8D4" stroke-opacity="0.6" stroke-width="2.2" stroke-dasharray="6 6"/>

            <!-- Emblem hati di tengah -->
            <g transform="translate(${COUPLE_W / 2} ${avCy})">
                <circle cx="0" cy="0" r="42" fill="#2A0F28" stroke="url(#roseGoldBorder)" stroke-width="2"/>
                <circle cx="0" cy="0" r="34" fill="#F472B6" fill-opacity="0.15"/>
                <path d="M0,20 C-4,16 -24,3 -24,-9 C-24,-19 -15,-25 -7,-25 C-2,-25 0,-21 0,-18 C0,-21 2,-25 7,-25 C15,-25 24,-19 24,-9 C24,3 4,16 0,20 Z" fill="url(#heartGrad)" stroke="#FFF1F2" stroke-width="1.6"/>
                <ellipse cx="-9" cy="-12" rx="4.5" ry="2.6" transform="rotate(-28 -9 -12)" fill="#FFFFFF" fill-opacity="0.55"/>
            </g>

            <!-- Badge Level Kemesraan -->
            <g transform="translate(${COUPLE_W / 2} 258)">
                <rect x="-102" y="-13" width="204" height="26" rx="13" fill="#2A0F28" fill-opacity="0.88" stroke="url(#roseGoldBorder)" stroke-width="1.1"/>
                <text x="0" y="4.5" text-anchor="middle" font-family="${fontFamily}" font-size="11.5" font-weight="700" fill="#FDE68A">${escapeXml(loveBadgeLabel)}</text>
            </g>

            <!-- Fallback avatar jika foto profil privat/gagal diambil -->
            ${!avatar1Buf ? fallbackAvatarSvg(av1Cx, avCy, init1, '#F9A8D4', 'avGrad1') : ''}
            ${!avatar2Buf ? fallbackAvatarSvg(av2Cx, avCy, init2, '#FDE68A', 'avGrad2') : ''}

            <!-- Nama kedua pasangan -->
            <text x="${av1Cx}" y="302" text-anchor="middle" font-family="${fontFamily}" font-size="26" font-weight="700" fill="#FFF1F2">${escapeXml(name1)}</text>
            <text x="${av2Cx}" y="302" text-anchor="middle" font-family="${fontFamily}" font-size="26" font-weight="700" fill="#FFF1F2">${escapeXml(name2)}</text>

            <!-- Info bar tanggal jadian & hari bersama -->
            <rect x="148" y="328" width="624" height="58" rx="29" ry="29" fill="#180A19" fill-opacity="0.72" stroke="url(#roseGoldBorder)" stroke-width="1.5"/>
            <line x1="${COUPLE_W / 2}" y1="340" x2="${COUPLE_W / 2}" y2="374" stroke="#F9A8D4" stroke-opacity="0.3" stroke-width="1.2"/>

            <text x="304" y="350" text-anchor="middle" font-family="${fontFamily}" font-size="10.5" font-weight="700" letter-spacing="1.6" fill="#F9A8D4">TANGGAL JADIAN</text>
            <text x="304" y="373" text-anchor="middle" font-family="${fontFamily}" font-size="18" font-weight="700" fill="#FFFFFF">${safeDate}</text>

            <text x="616" y="350" text-anchor="middle" font-family="${fontFamily}" font-size="10.5" font-weight="700" letter-spacing="1.6" fill="#FDE68A">LAMA BERSAMA</text>
            <text x="616" y="373" text-anchor="middle" font-family="${fontFamily}" font-size="18" font-weight="700" fill="#FEF3C7">${escapeXml(lamaLabel)}</text>

            <!-- Footer -->
            <text x="${COUPLE_W / 2}" y="416" text-anchor="middle" font-family="${fontFamily}" font-size="12" fill="#E9D5FF" fill-opacity="0.82">Semoga langgeng &amp; bahagia selalu · ${safeBot}</text>
        </g>
    </svg>
    `;

    const composites = [];
    if (avatar1Buf) {
        composites.push({
            input: avatar1Buf,
            left: Math.round(av1Cx - avHalf),
            top: Math.round(avCy - avHalf)
        });
    }
    if (avatar2Buf) {
        composites.push({
            input: avatar2Buf,
            left: Math.round(av2Cx - avHalf),
            top: Math.round(avCy - avHalf)
        });
    }

    let img = sharp(Buffer.from(svg));
    if (composites.length) {
        img = img.composite(composites);
    }
    return await img.png({ compressionLevel: 8 }).toBuffer();
}
