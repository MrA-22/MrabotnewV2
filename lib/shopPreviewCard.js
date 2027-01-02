import sharp from 'sharp';
import { PROFILE_CARD_BG_PRESETS, DEFAULT_USER_CARD_DESIGN, sanitizeCardDesign } from './profileCardConfig.js';
import { generateProfileCard } from './profileCard.js';
import {
    STICKER_MAP,
    renderStickerInnerSvg,
    buildAmbientSakuraSvg,
    buildAmbientSparklesSvg,
    buildAmbientHeartsSvg,
    buildAmbientLaceCornersSvg,
    buildAmbientTechCornersSvg,
    buildAmbientSpeedLinesSvg,
    buildAmbientStarfieldSvg
} from './profileCardStickers.js';
import { formatRupiah } from './economyShop.js';

function escapeXml(str = '') {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function buildMiniThemeDecorSvg(preset, w, h, glowId = '') {
    const parts = [];
    if (preset.showGlow && glowId) {
        parts.push(`<rect x="0" y="0" width="${w}" height="${h}" fill="url(#${glowId})"/>`);
    }
    if (preset.showGridLines) {
        for (let x = 24; x < w; x += 28) {
            parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${h}" stroke="#FFFFFF" stroke-opacity="0.045" stroke-width="1"/>`);
        }
        for (let y = 24; y < h; y += 28) {
            parts.push(`<line x1="0" y1="${y}" x2="${w}" y2="${y}" stroke="#FFFFFF" stroke-opacity="0.045" stroke-width="1"/>`);
        }
    }
    if (preset.showStarfield) {
        parts.push(`<g transform="scale(${(w / 920).toFixed(3)} ${(h / 460).toFixed(3)})">${buildAmbientStarfieldSvg(920, 460)}</g>`);
    }
    if (preset.showSakuraPetals) {
        parts.push(`<g transform="scale(${(w / 920).toFixed(3)} ${(h / 460).toFixed(3)})">${buildAmbientSakuraSvg(920, 460)}</g>`);
    }
    if (preset.showSoftHearts) {
        parts.push(`<g transform="scale(${(w / 920).toFixed(3)} ${(h / 460).toFixed(3)})">${buildAmbientHeartsSvg(920, 460)}</g>`);
    }
    if (preset.showSparkleStars) {
        parts.push(`<g transform="scale(${(w / 920).toFixed(3)} ${(h / 460).toFixed(3)})">${buildAmbientSparklesSvg(920, 460, preset.borderColor || '#FDE68A')}</g>`);
    }
    if (preset.showSpeedLines) {
        parts.push(`<g transform="scale(${(w / 920).toFixed(3)} ${(h / 460).toFixed(3)})">${buildAmbientSpeedLinesSvg(920, 460, preset.borderColor || '#38BDF8')}</g>`);
    }
    if (preset.showLaceBorder) {
        parts.push(`<g transform="scale(${(w / 920).toFixed(3)} ${(h / 460).toFixed(3)})">${buildAmbientLaceCornersSvg(920, 460, preset.borderColor || '#FBCFE8')}</g>`);
    }
    if (preset.showTechCorners) {
        parts.push(`<g transform="scale(${(w / 920).toFixed(3)} ${(h / 460).toFixed(3)})">${buildAmbientTechCornersSvg(920, 460, preset.borderColor || '#38BDF8')}</g>`);
    }
    if (preset.showEmbers) {
        const dots = [[70, 92, 2.2], [180, 40, 1.8], [320, 106, 2.0], [410, 56, 2.4], [250, 74, 1.6]];
        parts.push(dots.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#FDE68A" fill-opacity="0.72"/>`).join(''));
    }
    return parts.join('');
}

export async function generateShopCatalogCard({
    catalog = [],
    userSaldoText = 'Rp 0',
    botName = 'Stevia'
} = {}) {
    const W = 1080;
    const H = 1004;
    const font = 'Noto Sans, Segoe UI, Arial, sans-serif';
    const themes = catalog.filter((i) => i.kind === 'theme').slice(0, 4);
    const stickers = catalog.filter((i) => i.kind === 'sticker').slice(0, 6);

    const gridLines = [];
    for (let x = 0; x <= W; x += 48) {
        gridLines.push(`<line x1="${x}" y1="0" x2="${x}" y2="${H}" stroke="#FFFFFF" stroke-opacity="0.032" stroke-width="1"/>`);
    }
    for (let y = 0; y <= H; y += 48) {
        gridLines.push(`<line x1="0" y1="${y}" x2="${W}" y2="${y}" stroke="#FFFFFF" stroke-opacity="0.032" stroke-width="1"/>`);
    }

    const themeDefs = [];
    const themeCardsSvg = themes.map((item, idx) => {
        const preset = PROFILE_CARD_BG_PRESETS.find((p) => p.id === item.targetId) || {};
        const col = idx % 2;
        const row = Math.floor(idx / 2);
        const cardW = 486;
        const cardH = 166;
        const x = 44 + col * (cardW + 20);
        const y = 162 + row * (cardH + 18);
        const gradId = `thGrad_${idx}`;
        const glowId = `thGlow_${idx}`;
        const clipId = `thClip_${idx}`;

        themeDefs.push(`
            <linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="${preset.bgStart || '#16181A'}"/>
                <stop offset="50%" stop-color="${preset.bgMid || '#1C1F22'}"/>
                <stop offset="100%" stop-color="${preset.bgEnd || '#0F1215'}"/>
            </linearGradient>
            <radialGradient id="${glowId}" cx="62%" cy="42%" r="54%">
                <stop offset="0%" stop-color="${preset.glowColor || '#5EEAD4'}" stop-opacity="0.34"/>
                <stop offset="60%" stop-color="${preset.glowColor || '#5EEAD4'}" stop-opacity="0.1"/>
                <stop offset="100%" stop-color="${preset.glowColor || '#5EEAD4'}" stop-opacity="0"/>
            </radialGradient>
            <clipPath id="${clipId}">
                <rect x="${x}" y="${y}" width="${cardW}" height="${cardH}" rx="16" ry="16"/>
            </clipPath>
        `);

        const pillBg = item.unlocked ? '#0F766E' : '#45280B';
        const pillStroke = item.unlocked ? '#5EEAD4' : '#F59E0B';
        const pillText = item.unlocked ? 'DIMILIKI' : formatRupiah(item.price);
        const pillTextColor = item.unlocked ? '#CCFBF1' : '#FDE68A';
        const cleanName = escapeXml(item.name.replace(/^Tema\s+/i, ''));
        const borderDouble = preset.borderStyle === 'double-gold'
            ? `<rect x="${x + 6}" y="${y + 6}" width="${cardW - 12}" height="${cardH - 12}" rx="12" ry="12" fill="none" stroke="${preset.borderColor2 || '#FDE68A'}" stroke-opacity="0.45" stroke-width="1"/>`
            : '';

        return `
            <g>
                <g clip-path="url(#${clipId})">
                    <rect x="${x}" y="${y}" width="${cardW}" height="${cardH}" fill="url(#${gradId})"/>
                    <g transform="translate(${x} ${y})">
                        ${buildMiniThemeDecorSvg(preset, cardW, cardH, glowId)}
                        <!-- Mini profil card mockup -->
                        <circle cx="64" cy="78" r="28" fill="#0F172A" fill-opacity="0.55" stroke="${preset.borderColor || '#5EEAD4'}" stroke-width="2.6"/>
                        <circle cx="64" cy="71" r="9" fill="#E2E8F0" fill-opacity="0.72"/>
                        <path d="M48,96 Q64,81 80,96" fill="#E2E8F0" fill-opacity="0.62"/>
                        <rect x="110" y="54" width="142" height="14" rx="7" fill="#FFFFFF" fill-opacity="0.72"/>
                        <rect x="110" y="76" width="88" height="10" rx="5" fill="${preset.borderColor || '#5EEAD4'}" fill-opacity="0.6"/>
                        <rect x="110" y="96" width="112" height="22" rx="6" fill="#000000" fill-opacity="0.32" stroke="${preset.borderColor || '#FFFFFF'}" stroke-opacity="0.35" stroke-width="1"/>
                        <rect x="232" y="96" width="112" height="22" rx="6" fill="#000000" fill-opacity="0.32" stroke="${preset.borderColor || '#FFFFFF'}" stroke-opacity="0.35" stroke-width="1"/>
                        <rect x="0" y="${cardH - 42}" width="${cardW}" height="42" fill="#0B0D10" fill-opacity="0.76"/>
                    </g>
                </g>
                <rect x="${x + 1}" y="${y + 1}" width="${cardW - 2}" height="${cardH - 2}" rx="16" ry="16" fill="none" stroke="${preset.borderColor || '#2A2E33'}" stroke-width="2"/>
                ${borderDouble}
                <!-- Number badge -->
                <rect x="${x + 14}" y="${y + 14}" width="38" height="24" rx="7" fill="#0B0D10" fill-opacity="0.82" stroke="${preset.borderColor || '#5EEAD4'}" stroke-opacity="0.7" stroke-width="1.2"/>
                <text x="${x + 33}" y="${y + 30}" text-anchor="middle" font-family="${font}" font-size="12" font-weight="700" fill="#FFFFFF">#${item.code}</text>
                <!-- Footer label & price pill -->
                <text x="${x + 18}" y="${y + cardH - 16}" font-family="${font}" font-size="17" font-weight="700" fill="#F8FAFC">${cleanName}</text>
                <rect x="${x + cardW - 134}" y="${y + cardH - 34}" width="118" height="24" rx="12" fill="${pillBg}" stroke="${pillStroke}" stroke-width="1.2"/>
                <text x="${x + cardW - 75}" y="${y + cardH - 18}" text-anchor="middle" font-family="${font}" font-size="11.5" font-weight="700" fill="${pillTextColor}">${escapeXml(pillText)}</text>
            </g>
        `;
    }).join('');

    const stickerCardsSvg = stickers.map((item, idx) => {
        const def = STICKER_MAP.get(item.targetId) || { defaultColor: '#5EEAD4' };
        const col = idx % 3;
        const row = Math.floor(idx / 3);
        const cardW = 316;
        const cardH = 166;
        const x = 44 + col * (cardW + 22);
        const y = 574 + row * (cardH + 18);
        const accent = def.defaultColor || '#5EEAD4';
        const pillBg = item.unlocked ? '#0F766E' : '#45280B';
        const pillStroke = item.unlocked ? '#5EEAD4' : '#F59E0B';
        const pillText = item.unlocked ? 'DIMILIKI' : formatRupiah(item.price);
        const pillTextColor = item.unlocked ? '#CCFBF1' : '#FDE68A';
        const cleanName = escapeXml(item.name.replace(/^Stiker\s+/i, ''));
        const catColor = item.category === 'cute' ? '#F9A8D4' : '#67E8F9';
        const catLabel = item.category === 'cute' ? 'LUCU' : 'KEREN';

        return `
            <g>
                <rect x="${x}" y="${y}" width="${cardW}" height="${cardH}" rx="16" ry="16" fill="#181B1F" stroke="#2D333B" stroke-width="1.5"/>
                <circle cx="${x + cardW / 2}" cy="${y + 68}" r="48" fill="${accent}" fill-opacity="0.12"/>
                <g transform="translate(${x + cardW / 2} ${y + 68}) scale(0.92)">
                    ${renderStickerInnerSvg(item.targetId, accent)}
                </g>
                <rect x="${x + 12}" y="${y + 12}" width="36" height="22" rx="6" fill="#0B0D10" stroke="#363D47" stroke-width="1"/>
                <text x="${x + 30}" y="${y + 27}" text-anchor="middle" font-family="${font}" font-size="11.5" font-weight="700" fill="#FFFFFF">#${item.code}</text>
                <text x="${x + cardW - 14}" y="${y + 26}" text-anchor="end" font-family="${font}" font-size="10" font-weight="700" letter-spacing="1" fill="${catColor}">${catLabel}</text>
                <text x="${x + 14}" y="${y + cardH - 17}" font-family="${font}" font-size="14.5" font-weight="700" fill="#F1F5F9">${cleanName}</text>
                <rect x="${x + cardW - 108}" y="${y + cardH - 34}" width="96" height="23" rx="11.5" fill="${pillBg}" stroke="${pillStroke}" stroke-width="1.1"/>
                <text x="${x + cardW - 60}" y="${y + cardH - 18.5}" text-anchor="middle" font-family="${font}" font-size="10.5" font-weight="700" fill="${pillTextColor}">${escapeXml(pillText)}</text>
            </g>
        `;
    }).join('');

    const svg = `
    <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
        <defs>
            <linearGradient id="pageBg" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#111316"/>
                <stop offset="55%" stop-color="#15191D"/>
                <stop offset="100%" stop-color="#0E1114"/>
            </linearGradient>
            ${themeDefs.join('')}
        </defs>
        <rect width="${W}" height="${H}" fill="url(#pageBg)"/>
        ${gridLines.join('')}

        <!-- Border luar tipis -->
        <rect x="16" y="16" width="${W - 32}" height="${H - 32}" rx="22" ry="22" fill="none" stroke="#2A3038" stroke-width="1.5"/>

        <!-- Header -->
        <text x="44" y="64" font-family="${font}" font-size="13" font-weight="700" letter-spacing="2.8" fill="#5EEAD4">${escapeXml(String(botName || 'STEVIA').toUpperCase())} · STUDIO PROFIL CARD</text>
        <text x="44" y="102" font-family="${font}" font-size="34" font-weight="700" fill="#FFFFFF">Toko Item Eksklusif</text>

        <!-- Saldo pill -->
        <rect x="${W - 332}" y="52" width="288" height="48" rx="14" fill="#181C21" stroke="#0F766E" stroke-width="1.5"/>
        <text x="${W - 310}" y="71" font-family="${font}" font-size="10.5" font-weight="700" letter-spacing="1.2" fill="#94A3B8">SALDO KAMU</text>
        <text x="${W - 310}" y="91" font-family="${font}" font-size="16.5" font-weight="700" fill="#5EEAD4">${escapeXml(userSaldoText)}</text>

        <!-- Section 1 -->
        <text x="44" y="144" font-family="${font}" font-size="14" font-weight="700" letter-spacing="1.4" fill="#CBD5E1">TEMA LATAR EKSKLUSIF (1–4)</text>
        ${themeCardsSvg}

        <!-- Section 2 -->
        <text x="44" y="556" font-family="${font}" font-size="14" font-weight="700" letter-spacing="1.4" fill="#CBD5E1">STIKER VEKTOR EKSKLUSIF (5–10)</text>
        ${stickerCardsSvg}

        <!-- Footer -->
        <rect x="44" y="${H - 66}" width="${W - 88}" height="38" rx="11" fill="#181B1F" stroke="#2A3038" stroke-width="1"/>
        <text x="${W / 2}" y="${H - 42}" text-anchor="middle" font-family="${font}" font-size="13.5" fill="#CBD5E1">Beli: !beli &lt;nomor&gt;   ·   Pratinjau besar: !toko &lt;nomor&gt;   ·   Koleksi: !koleksi</text>
    </svg>
    `;

    return await sharp(Buffer.from(svg)).png({ compressionLevel: 8 }).toBuffer();
}

export async function generateShopItemPreviewCard({
    item,
    isOwner = false,
    botName = 'Stevia'
} = {}) {
    if (!item) throw new Error('Item tidak ditemukan.');

    if (item.kind === 'theme') {
        const preset = PROFILE_CARD_BG_PRESETS.find((p) => p.id === item.targetId);
        if (!preset) throw new Error('Preset tema tidak ditemukan.');
        const design = sanitizeCardDesign({
            ...DEFAULT_USER_CARD_DESIGN,
            bgPreset: preset.id,
            bgStart: preset.bgStart,
            bgMid: preset.bgMid,
            bgEnd: preset.bgEnd,
            borderStyle: preset.borderStyle,
            borderColor: preset.borderColor,
            borderColor2: preset.borderColor2,
            glowColor: preset.glowColor || '#5EEAD4',
            showEmbers: Boolean(preset.showEmbers),
            showGlow: Boolean(preset.showGlow),
            showGridLines: Boolean(preset.showGridLines),
            showSakuraPetals: Boolean(preset.showSakuraPetals),
            showSparkleStars: Boolean(preset.showSparkleStars),
            showSoftHearts: Boolean(preset.showSoftHearts),
            showLaceBorder: Boolean(preset.showLaceBorder),
            showTechCorners: Boolean(preset.showTechCorners),
            showSpeedLines: Boolean(preset.showSpeedLines),
            showStarfield: Boolean(preset.showStarfield)
        }, DEFAULT_USER_CARD_DESIGN, { allowOwnerOnly: false });

        return await generateProfileCard({
            data: {
                name: `Contoh ${preset.label}`,
                umur: 21,
                saldo: 1250000,
                xp: 185,
                Vidlimit: 42
            },
            ppBuffer: null,
            isOwner: false,
            design,
            botName
        });
    }

    const W = 760;
    const H = 420;
    const font = 'Noto Sans, Segoe UI, Arial, sans-serif';
    const def = STICKER_MAP.get(item.targetId) || { defaultColor: '#5EEAD4' };
    const accent = def.defaultColor || '#5EEAD4';
    const statusText = (item.unlocked || isOwner) ? 'DIMILIKI' : formatRupiah(item.price);
    const pillBg = (item.unlocked || isOwner) ? '#0F766E' : '#45280B';
    const pillStroke = (item.unlocked || isOwner) ? '#5EEAD4' : '#F59E0B';
    const pillTxt = (item.unlocked || isOwner) ? '#CCFBF1' : '#FDE68A';

    const svg = `
    <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
        <defs>
            <linearGradient id="stBg" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#111418"/>
                <stop offset="55%" stop-color="#171C22"/>
                <stop offset="100%" stop-color="#0D1014"/>
            </linearGradient>
            <radialGradient id="stGlow" cx="50%" cy="46%" r="38%">
                <stop offset="0%" stop-color="${accent}" stop-opacity="0.34"/>
                <stop offset="100%" stop-color="#111418" stop-opacity="0"/>
            </radialGradient>
        </defs>
        <rect width="${W}" height="${H}" fill="url(#stBg)"/>
        <rect width="${W}" height="${H}" fill="url(#stGlow)"/>
        <rect x="14" y="14" width="${W - 28}" height="${H - 28}" rx="22" fill="none" stroke="${accent}" stroke-opacity="0.45" stroke-width="2"/>

        <text x="40" y="50" font-family="${font}" font-size="12" font-weight="700" letter-spacing="2.4" fill="${accent}">PRATINJAU STIKER #${item.code}</text>
        <rect x="${W - 180}" y="28" width="140" height="32" rx="16" fill="${pillBg}" stroke="${pillStroke}" stroke-width="1.4"/>
        <text x="${W - 110}" y="49" text-anchor="middle" font-family="${font}" font-size="13" font-weight="700" fill="${pillTxt}">${escapeXml(statusText)}</text>

        <circle cx="${W / 2}" cy="196" r="108" fill="#0B0E12" fill-opacity="0.55" stroke="${accent}" stroke-opacity="0.3" stroke-width="1.5"/>
        <g transform="translate(${W / 2} 196) scale(2.05)">
            ${renderStickerInnerSvg(item.targetId, accent)}
        </g>

        <text x="${W / 2}" y="346" text-anchor="middle" font-family="${font}" font-size="28" font-weight="700" fill="#FFFFFF">${escapeXml(item.name)}</text>
        <text x="${W / 2}" y="376" text-anchor="middle" font-family="${font}" font-size="14" fill="#CBD5E1">${escapeXml(item.description)}</text>
    </svg>
    `;

    return await sharp(Buffer.from(svg)).png({ compressionLevel: 8 }).toBuffer();
}
