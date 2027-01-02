import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { STICKER_CATALOG, STICKER_CATEGORIES, STICKER_MAP } from './profileCardStickers.js';

export { STICKER_CATALOG, STICKER_CATEGORIES };
export const MAX_STICKERS = 20;
export const CARD_WIDTH = 920;
export const CARD_HEIGHT = 460;

const CONFIG_FILE = path.resolve('./database/profile_card_configs.json');
const ASSETS_DIR = path.resolve('./database/profile_card_assets');

export const PROFILE_CARD_FONT_OPTIONS = [
    { id: 'Noto Sans, Segoe UI, Arial, sans-serif', label: 'Noto Sans' },
    { id: 'Manrope, Noto Sans, sans-serif', label: 'Manrope' },
    { id: 'Bricolage Grotesque, Noto Sans, sans-serif', label: 'Bricolage Grotesque' },
    { id: 'JetBrains Mono, DejaVu Sans Mono, monospace', label: 'JetBrains Mono' },
    { id: 'Georgia, Noto Serif, serif', label: 'Serif Klasik' }
];

const ALLOWED_FONTS = new Set(PROFILE_CARD_FONT_OPTIONS.map(f => f.id));

export const PROFILE_CARD_BG_PRESETS = [
    {
        id: 'royal_castle',
        group: 'classic',
        ownerOnly: true,
        label: 'Kastil Royal',
        description: 'Eksklusif Owner · Nuansa emas gelap dengan kastil & obor',
        bgStart: '#0D1320',
        bgMid: '#121826',
        bgEnd: '#090C14',
        borderStyle: 'double-gold',
        borderColor: '#D4A017',
        borderColor2: '#7A5410',
        glowColor: '#F59E0B',
        showCastleArches: true,
        showBanners: true,
        showTorches: true,
        showEmbers: true,
        showGlow: true,
        showGridLines: false
    },
    {
        id: 'matte_grid',
        group: 'classic',
        label: 'Matte Grid',
        description: 'Selaras dengan gaya dashboard gelap berkisi halus',
        bgStart: '#14171A',
        bgMid: '#1A1E22',
        bgEnd: '#111316',
        borderStyle: 'single',
        borderColor: '#2A2E33',
        borderColor2: '#0F766E',
        glowColor: '#0F766E',
        showCastleArches: false,
        showBanners: false,
        showTorches: false,
        showEmbers: false,
        showGlow: true,
        showGridLines: true
    },
    {
        id: 'cyber_midnight',
        group: 'cool',
        label: 'Midnight Teal',
        description: 'Gradasi biru malam dengan aksen hijau teal modern',
        bgStart: '#07131A',
        bgMid: '#0D222B',
        bgEnd: '#060B10',
        borderStyle: 'single',
        borderColor: '#14B8A6',
        borderColor2: '#0F766E',
        glowColor: '#14B8A6',
        showCastleArches: false,
        showBanners: false,
        showTorches: false,
        showEmbers: true,
        showGlow: true,
        showGridLines: true,
        showTechCorners: true
    },
    {
        id: 'emerald_console',
        group: 'classic',
        label: 'Emerald Dark',
        description: 'Hijau zamrud gelap dengan sentuhan garis minimalis',
        bgStart: '#081512',
        bgMid: '#0E241E',
        bgEnd: '#060D0B',
        borderStyle: 'single',
        borderColor: '#10B981',
        borderColor2: '#065F46',
        glowColor: '#10B981',
        showCastleArches: false,
        showBanners: false,
        showTorches: false,
        showEmbers: false,
        showGlow: true,
        showGridLines: true
    },
    {
        id: 'sunset_velvet',
        group: 'classic',
        label: 'Velvet Sunset',
        description: 'Merah marun hangat dengan kilau emas senja',
        bgStart: '#1C0E14',
        bgMid: '#2D1420',
        bgEnd: '#12090D',
        borderStyle: 'double-gold',
        borderColor: '#F59E0B',
        borderColor2: '#9A3412',
        glowColor: '#F59E0B',
        showCastleArches: false,
        showBanners: false,
        showTorches: false,
        showEmbers: true,
        showGlow: true,
        showGridLines: false
    },
    {
        id: 'ocean_abyss',
        group: 'cool',
        label: 'Ocean Abyss',
        description: 'Biru samudra dalam yang bersih & elegan',
        bgStart: '#071022',
        bgMid: '#0E203E',
        bgEnd: '#060B16',
        borderStyle: 'single',
        borderColor: '#38BDF8',
        borderColor2: '#0369A1',
        glowColor: '#38BDF8',
        showCastleArches: false,
        showBanners: false,
        showTorches: false,
        showEmbers: false,
        showGlow: true,
        showGridLines: false
    },
    // ---- LUCU & FEMININ ----
    {
        id: 'sakura_dream',
        group: 'cute',
        label: 'Sakura Dream',
        description: 'Nuansa merah muda sakura lembut dengan kelopak bunga',
        bgStart: '#26101E',
        bgMid: '#3B1830',
        bgEnd: '#1A0C18',
        borderStyle: 'double-gold',
        borderColor: '#F9A8D4',
        borderColor2: '#BE185D',
        glowColor: '#F472B6',
        showCastleArches: false,
        showBanners: false,
        showTorches: false,
        showEmbers: false,
        showGlow: true,
        showGridLines: false,
        showSakuraPetals: true,
        showSparkleStars: true,
        showLaceBorder: true
    },
    {
        id: 'lavender_cloud',
        group: 'cute',
        label: 'Lavender Cloud',
        description: 'Ungu pastel manis dengan taburan bintang berkilau',
        bgStart: '#1B112E',
        bgMid: '#2D1B4E',
        bgEnd: '#140E24',
        borderStyle: 'single',
        borderColor: '#C4B5FD',
        borderColor2: '#7C3AED',
        glowColor: '#C084FC',
        showCastleArches: false,
        showBanners: false,
        showTorches: false,
        showEmbers: false,
        showGlow: true,
        showGridLines: false,
        showSparkleStars: true,
        showSoftHearts: true,
        showLaceBorder: true
    },
    {
        id: 'peach_blossom',
        group: 'cute',
        label: 'Peach Blossom',
        description: 'Rose-gold hangat dengan kelopak pastel & hati lembut',
        bgStart: '#2B1418',
        bgMid: '#411F24',
        bgEnd: '#1B0E12',
        borderStyle: 'double-gold',
        borderColor: '#FDBA74',
        borderColor2: '#E11D48',
        glowColor: '#FB7185',
        showCastleArches: false,
        showBanners: false,
        showTorches: false,
        showEmbers: false,
        showGlow: true,
        showGridLines: false,
        showSakuraPetals: true,
        showSoftHearts: true
    },
    {
        id: 'coquette_velvet',
        group: 'cute',
        label: 'Coquette Velvet',
        description: 'Cherry velvet feminin dengan sudut renda manis',
        bgStart: '#240B16',
        bgMid: '#3C1224',
        bgEnd: '#16080F',
        borderStyle: 'dashed',
        borderColor: '#FBCFE8',
        borderColor2: '#DB2777',
        glowColor: '#EC4899',
        showCastleArches: false,
        showBanners: false,
        showTorches: false,
        showEmbers: false,
        showGlow: true,
        showGridLines: false,
        showSoftHearts: true,
        showSparkleStars: true,
        showLaceBorder: true
    },
    // ---- KEREN ----
    {
        id: 'neon_cyber',
        group: 'cool',
        label: 'Neon Cyber',
        description: 'Futuristik gelap dengan sudut HUD cyan & grid',
        bgStart: '#070B14',
        bgMid: '#0D1726',
        bgEnd: '#090714',
        borderStyle: 'single',
        borderColor: '#22D3EE',
        borderColor2: '#A855F7',
        glowColor: '#22D3EE',
        showCastleArches: false,
        showBanners: false,
        showTorches: false,
        showEmbers: false,
        showGlow: true,
        showGridLines: true,
        showTechCorners: true,
        showSpeedLines: true
    },
    {
        id: 'crimson_blade',
        group: 'cool',
        label: 'Crimson Blade',
        description: 'Hitam arang tajam dengan aksen merah menyala',
        bgStart: '#14090B',
        bgMid: '#240C11',
        bgEnd: '#0C0708',
        borderStyle: 'single',
        borderColor: '#EF4444',
        borderColor2: '#7F1D1D',
        glowColor: '#DC2626',
        showCastleArches: false,
        showBanners: false,
        showTorches: false,
        showEmbers: true,
        showGlow: true,
        showGridLines: false,
        showTechCorners: true,
        showSpeedLines: true
    },
    {
        id: 'galaxy_void',
        group: 'cool',
        label: 'Galaxy Void',
        description: 'Nebula kosmik gelap dengan langit bintang & meteor',
        bgStart: '#070817',
        bgMid: '#131130',
        bgEnd: '#06060F',
        borderStyle: 'single',
        borderColor: '#818CF8',
        borderColor2: '#312E81',
        glowColor: '#6366F1',
        showCastleArches: false,
        showBanners: false,
        showTorches: false,
        showEmbers: false,
        showGlow: true,
        showGridLines: false,
        showStarfield: true,
        showSparkleStars: true
    },
    {
        id: 'gold_obsidian',
        group: 'cool',
        label: 'Gold Obsidian',
        description: 'Hitam matte mewah dengan aksen emas minimalis',
        bgStart: '#0E0E10',
        bgMid: '#181614',
        bgEnd: '#09090B',
        borderStyle: 'double-gold',
        borderColor: '#EAB308',
        borderColor2: '#713F12',
        glowColor: '#F59E0B',
        showCastleArches: false,
        showBanners: false,
        showTorches: false,
        showEmbers: true,
        showGlow: true,
        showGridLines: true,
        showTechCorners: true
    },
    {
        id: 'solid',
        group: 'classic',
        label: 'Warna Polos',
        description: 'Latar belakang warna solid sesuai pilihan sendiri',
        bgStart: '#16181A',
        bgMid: '#16181A',
        bgEnd: '#16181A',
        borderStyle: 'single',
        borderColor: '#2A2E33',
        borderColor2: '#2A2E33',
        glowColor: '#0F766E',
        showCastleArches: false,
        showBanners: false,
        showTorches: false,
        showEmbers: false,
        showGlow: false,
        showGridLines: false
    },
    // ==================== TEMA EKSKLUSIF TOKO ====================
    {
        id: 'aurora_pastel',
        group: 'cute',
        label: 'Aurora Pastel',
        description: 'Gradasi mint-pink-violet berkilau dengan sparkle & renda',
        shopOnly: true,
        shopId: 'theme:aurora_pastel',
        price: 150000,
        bgStart: '#1D1838',
        bgMid: '#37204D',
        bgEnd: '#103542',
        borderStyle: 'single',
        borderColor: '#F9A8D4',
        borderColor2: '#5EEAD4',
        glowColor: '#C084FC',
        showCastleArches: false,
        showBanners: false,
        showTorches: false,
        showEmbers: false,
        showGlow: true,
        showGridLines: false,
        showSparkleStars: true,
        showLaceBorder: true,
        showSoftHearts: true
    },
    {
        id: 'sakura_night',
        group: 'cute',
        label: 'Sakura Midnight',
        description: 'Langit malam indigo bertabur kelopak sakura & bintang',
        shopOnly: true,
        shopId: 'theme:sakura_night',
        price: 200000,
        bgStart: '#111026',
        bgMid: '#2D1638',
        bgEnd: '#0D0C1D',
        borderStyle: 'double-gold',
        borderColor: '#F472B6',
        borderColor2: '#831843',
        glowColor: '#F472B6',
        showCastleArches: false,
        showBanners: false,
        showTorches: false,
        showEmbers: false,
        showGlow: true,
        showGridLines: false,
        showSakuraPetals: true,
        showStarfield: true,
        showSparkleStars: true
    },
    {
        id: 'eclipse_neon',
        group: 'cool',
        label: 'Eclipse Neon',
        description: 'Nuansa gerhana cyber dengan sudut HUD & garis kecepatan',
        shopOnly: true,
        shopId: 'theme:eclipse_neon',
        price: 250000,
        bgStart: '#060812',
        bgMid: '#121836',
        bgEnd: '#07090F',
        borderStyle: 'single',
        borderColor: '#38BDF8',
        borderColor2: '#818CF8',
        glowColor: '#38BDF8',
        showCastleArches: false,
        showBanners: false,
        showTorches: false,
        showEmbers: false,
        showGlow: true,
        showGridLines: true,
        showTechCorners: true,
        showSpeedLines: true,
        showStarfield: true
    },
    {
        id: 'champagne_luxe',
        group: 'cool',
        label: 'Champagne Luxe',
        description: 'Bingkai rose-gold mewah dengan kilau bara & bintang emas',
        shopOnly: true,
        shopId: 'theme:champagne_luxe',
        price: 400000,
        bgStart: '#1A1314',
        bgMid: '#2D1D20',
        bgEnd: '#120E10',
        borderStyle: 'double-gold',
        borderColor: '#FDE68A',
        borderColor2: '#9F6B4E',
        glowColor: '#F59E0B',
        showCastleArches: false,
        showBanners: false,
        showTorches: false,
        showEmbers: true,
        showGlow: true,
        showGridLines: false,
        showSparkleStars: true,
        showLaceBorder: true
    }
];

const ALLOWED_BG_PRESETS = new Set(PROFILE_CARD_BG_PRESETS.map(p => p.id));
const ALLOWED_BORDER_STYLES = new Set(['double-gold', 'single', 'dashed', 'none']);
const ALLOWED_AVATAR_SHAPES = new Set(['circle', 'rounded', 'square']);
const ALLOWED_ALIGNS = new Set(['start', 'middle', 'end']);

export const DEFAULT_OWNER_CARD_DESIGN = Object.freeze({
    bgPreset: 'royal_castle',
    bgStart: '#0D1320',
    bgMid: '#121826',
    bgEnd: '#090C14',
    bgOverlayOpacity: 0.35,
    customBgFile: '',
    borderStyle: 'double-gold',
    borderColor: '#D4A017',
    borderColor2: '#7A5410',
    borderWidth: 2,
    cornerRadius: 24,
    showCrown: true,
    showCape: true,
    showCastleArches: true,
    showBanners: true,
    showTorches: true,
    showEmbers: true,
    showGlow: true,
    showGridLines: false,
    showSakuraPetals: false,
    showSparkleStars: false,
    showSoftHearts: false,
    showLaceBorder: false,
    showTechCorners: false,
    showSpeedLines: false,
    showStarfield: false,
    showFooterBar: true,
    footerBarColor: '#0A0D14',
    glowColor: '#F59E0B',
    stickers: [],
    eyebrow: {
        visible: true,
        x: 56,
        y: 44,
        size: 14,
        color: '#FCD34D',
        font: 'Noto Sans, Segoe UI, Arial, sans-serif',
        align: 'start',
        textOverride: ''
    },
    brand: {
        visible: true,
        x: 864,
        y: 44,
        size: 14,
        color: '#93C5FD',
        font: 'Noto Sans, Segoe UI, Arial, sans-serif',
        align: 'end',
        textOverride: ''
    },
    avatar: {
        visible: true,
        x: 146,
        y: 205,
        size: 152,
        shape: 'circle',
        ringColor: '#F59E0B',
        ringWidth: 4
    },
    name: {
        visible: true,
        x: 292,
        y: 144,
        size: 46,
        color: '#F9FAFB',
        font: 'Noto Sans, Segoe UI, Arial, sans-serif',
        align: 'start',
        textOverride: ''
    },
    badge: {
        visible: true,
        x: 292,
        y: 164,
        w: 162,
        h: 34,
        fontSize: 13,
        bg: '#3B2308',
        stroke: '#F59E0B',
        textColor: '#FDE68A',
        textOverride: ''
    },
    meta: {
        visible: true,
        x: 468,
        y: 186,
        size: 16,
        color: '#CBD5E1',
        font: 'Noto Sans, Segoe UI, Arial, sans-serif',
        align: 'start',
        textOverride: ''
    },
    stat1: {
        visible: true,
        x: 292,
        y: 222,
        w: 274,
        h: 88,
        radius: 16,
        label: 'SALDO',
        valueOverride: '',
        bg: '#101521',
        stroke: '#6B5220',
        labelColor: '#CBD5E1',
        valueColor: '#F8FAFC',
        labelSize: 11,
        valueSize: 28
    },
    stat2: {
        visible: true,
        x: 586,
        y: 222,
        w: 274,
        h: 88,
        radius: 16,
        label: 'LIMIT MEDIA',
        valueOverride: '',
        bg: '#101521',
        stroke: '#6B5220',
        labelColor: '#CBD5E1',
        valueColor: '#FDE047',
        labelSize: 11,
        valueSize: 28
    },
    xpBar: {
        visible: true,
        x: 292,
        y: 356,
        w: 568,
        h: 16,
        label: 'PROGRESS XP',
        trackColor: '#1E2430',
        fillStart: '#D97706',
        fillEnd: '#FDE68A',
        labelColor: '#E2E8F0',
        valueColor: '#FDE047',
        labelSize: 12
    },
    footer: {
        visible: true,
        x: 56,
        y: 432,
        size: 14,
        color: '#94A3B8',
        font: 'Noto Sans, Segoe UI, Arial, sans-serif',
        align: 'start',
        textOverride: ''
    }
});

export const DEFAULT_USER_CARD_DESIGN = Object.freeze({
    ...DEFAULT_OWNER_CARD_DESIGN,
    bgPreset: 'matte_grid',
    bgStart: '#14171A',
    bgMid: '#1C1F22',
    bgEnd: '#111316',
    bgOverlayOpacity: 0.3,
    borderStyle: 'single',
    borderColor: '#2A2E33',
    borderColor2: '#0F766E',
    borderWidth: 2,
    showCrown: false,
    showCape: false,
    showCastleArches: false,
    showBanners: false,
    showTorches: false,
    showEmbers: false,
    showGlow: true,
    showGridLines: true,
    showSakuraPetals: false,
    showSparkleStars: false,
    showSoftHearts: false,
    showLaceBorder: false,
    showTechCorners: false,
    showSpeedLines: false,
    showStarfield: false,
    showFooterBar: true,
    footerBarColor: '#0F1113',
    glowColor: '#0F766E',
    stickers: [],
    eyebrow: {
        ...DEFAULT_OWNER_CARD_DESIGN.eyebrow,
        color: '#5EEAD4'
    },
    brand: {
        ...DEFAULT_OWNER_CARD_DESIGN.brand,
        color: '#94A3B8'
    },
    avatar: {
        ...DEFAULT_OWNER_CARD_DESIGN.avatar,
        y: 215,
        ringColor: '#14B8A6'
    },
    badge: {
        ...DEFAULT_OWNER_CARD_DESIGN.badge,
        bg: '#0E2B29',
        stroke: '#14B8A6',
        textColor: '#5EEAD4'
    },
    stat1: {
        ...DEFAULT_OWNER_CARD_DESIGN.stat1,
        bg: '#161A1E',
        stroke: '#2A2E33',
        labelColor: '#94A3B8',
        valueColor: '#F3F4F6'
    },
    stat2: {
        ...DEFAULT_OWNER_CARD_DESIGN.stat2,
        bg: '#161A1E',
        stroke: '#2A2E33',
        labelColor: '#94A3B8',
        valueColor: '#5EEAD4'
    },
    xpBar: {
        ...DEFAULT_OWNER_CARD_DESIGN.xpBar,
        trackColor: '#25292E',
        fillStart: '#0F766E',
        fillEnd: '#5EEAD4',
        labelColor: '#D1D5DB',
        valueColor: '#5EEAD4'
    }
});

function cloneJson(obj) {
    return JSON.parse(JSON.stringify(obj));
}

function clampNum(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n * 100) / 100));
}

function sanitizeHex(val, fallback) {
    const s = String(val || '').trim();
    if (/^#[0-9a-fA-F]{6}$/.test(s) || /^#[0-9a-fA-F]{3}$/.test(s)) {
        return s.toUpperCase();
    }
    return fallback;
}

function sanitizeText(val, maxLen = 80, fallback = '') {
    if (val === undefined || val === null) return fallback;
    return String(val).replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

function sanitizeFont(val, fallback) {
    const s = String(val || '').trim();
    return ALLOWED_FONTS.has(s) ? s : fallback;
}

function sanitizeAlign(val, fallback) {
    const s = String(val || '').trim();
    return ALLOWED_ALIGNS.has(s) ? s : fallback;
}

function sanitizeBgFile(val) {
    const s = String(val || '').trim();
    if (!s) return '';
    // Strictly allow simple basename matching our generated format
    const base = path.basename(s);
    if (base !== s) return '';
    if (!/^[a-zA-Z0-9._-]+\.(?:png|jpg|jpeg|webp)$/i.test(base)) return '';
    return base;
}

export function normalizeScopeKey(raw = 'owner') {
    const s = String(raw || 'owner').trim();
    if (s === 'owner' || s === 'default_user') return s;
    if (s.startsWith('bot:')) {
        const botId = s.slice(4).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
        if (botId) return `bot:${botId}`;
    }
    return 'owner';
}

function getDefaultForScope(scopeKey) {
    return scopeKey === 'owner' ? DEFAULT_OWNER_CARD_DESIGN : DEFAULT_USER_CARD_DESIGN;
}

export function sanitizeCardDesign(raw = {}, fallback = DEFAULT_OWNER_CARD_DESIGN, { allowOwnerOnly = true, unlockedShopItems = null } = {}) {
    const base = cloneJson(fallback);
    const src = raw && typeof raw === 'object' ? raw : {};
    const unlockedSet = (!allowOwnerOnly && unlockedShopItems)
        ? (unlockedShopItems instanceof Set ? unlockedShopItems : new Set(unlockedShopItems))
        : null;

    const rawPreset = ALLOWED_BG_PRESETS.has(src.bgPreset) ? src.bgPreset : base.bgPreset;
    const presetMeta = PROFILE_CARD_BG_PRESETS.find((p) => p.id === rawPreset);
    let safePreset = (!allowOwnerOnly && rawPreset === 'royal_castle') ? 'matte_grid' : rawPreset;
    if (unlockedSet && presetMeta?.shopOnly && !unlockedSet.has(presetMeta.shopId)) {
        safePreset = 'matte_grid';
    }

    const sanitizeTextEl = (elSrc, elBase, maxText = 60) => {
        const s = elSrc && typeof elSrc === 'object' ? elSrc : {};
        return {
            visible: typeof s.visible === 'boolean' ? s.visible : elBase.visible,
            x: clampNum(s.x, 0, CARD_WIDTH, elBase.x),
            y: clampNum(s.y, 0, CARD_HEIGHT, elBase.y),
            size: clampNum(s.size, 9, 80, elBase.size),
            color: sanitizeHex(s.color, elBase.color),
            font: sanitizeFont(s.font, elBase.font),
            align: sanitizeAlign(s.align, elBase.align),
            textOverride: sanitizeText(s.textOverride, maxText, elBase.textOverride || '')
        };
    };

    const sanitizeStatEl = (elSrc, elBase) => {
        const s = elSrc && typeof elSrc === 'object' ? elSrc : {};
        return {
            visible: typeof s.visible === 'boolean' ? s.visible : elBase.visible,
            x: clampNum(s.x, 0, CARD_WIDTH - 40, elBase.x),
            y: clampNum(s.y, 0, CARD_HEIGHT - 30, elBase.y),
            w: clampNum(s.w, 80, 600, elBase.w),
            h: clampNum(s.h, 48, 220, elBase.h),
            radius: clampNum(s.radius, 0, 40, elBase.radius),
            label: sanitizeText(s.label, 32, elBase.label),
            valueOverride: sanitizeText(s.valueOverride, 40, elBase.valueOverride || ''),
            bg: sanitizeHex(s.bg, elBase.bg),
            stroke: sanitizeHex(s.stroke, elBase.stroke),
            labelColor: sanitizeHex(s.labelColor, elBase.labelColor),
            valueColor: sanitizeHex(s.valueColor, elBase.valueColor),
            labelSize: clampNum(s.labelSize, 8, 24, elBase.labelSize),
            valueSize: clampNum(s.valueSize, 12, 48, elBase.valueSize)
        };
    };

    const avSrc = src.avatar && typeof src.avatar === 'object' ? src.avatar : {};
    const bdSrc = src.badge && typeof src.badge === 'object' ? src.badge : {};
    const xpSrc = src.xpBar && typeof src.xpBar === 'object' ? src.xpBar : {};

    return {
        bgPreset: safePreset,
        bgStart: sanitizeHex(src.bgStart, base.bgStart),
        bgMid: sanitizeHex(src.bgMid, base.bgMid),
        bgEnd: sanitizeHex(src.bgEnd, base.bgEnd),
        bgOverlayOpacity: clampNum(src.bgOverlayOpacity, 0, 0.95, base.bgOverlayOpacity),
        customBgFile: src.customBgFile === '' ? '' : sanitizeBgFile(src.customBgFile !== undefined ? src.customBgFile : base.customBgFile),
        borderStyle: ALLOWED_BORDER_STYLES.has(src.borderStyle) ? src.borderStyle : base.borderStyle,
        borderColor: sanitizeHex(src.borderColor, base.borderColor),
        borderColor2: sanitizeHex(src.borderColor2, base.borderColor2),
        borderWidth: clampNum(src.borderWidth, 0, 10, base.borderWidth),
        cornerRadius: clampNum(src.cornerRadius, 0, 48, base.cornerRadius),
        showCrown: allowOwnerOnly ? (typeof src.showCrown === 'boolean' ? src.showCrown : base.showCrown) : false,
        showCape: allowOwnerOnly ? (typeof src.showCape === 'boolean' ? src.showCape : base.showCape) : false,
        showCastleArches: allowOwnerOnly ? (typeof src.showCastleArches === 'boolean' ? src.showCastleArches : base.showCastleArches) : false,
        showBanners: allowOwnerOnly ? (typeof src.showBanners === 'boolean' ? src.showBanners : base.showBanners) : false,
        showTorches: allowOwnerOnly ? (typeof src.showTorches === 'boolean' ? src.showTorches : base.showTorches) : false,
        showEmbers: typeof src.showEmbers === 'boolean' ? src.showEmbers : base.showEmbers,
        showGlow: typeof src.showGlow === 'boolean' ? src.showGlow : base.showGlow,
        showGridLines: typeof src.showGridLines === 'boolean' ? src.showGridLines : base.showGridLines,
        showSakuraPetals: typeof src.showSakuraPetals === 'boolean' ? src.showSakuraPetals : Boolean(base.showSakuraPetals),
        showSparkleStars: typeof src.showSparkleStars === 'boolean' ? src.showSparkleStars : Boolean(base.showSparkleStars),
        showSoftHearts: typeof src.showSoftHearts === 'boolean' ? src.showSoftHearts : Boolean(base.showSoftHearts),
        showLaceBorder: typeof src.showLaceBorder === 'boolean' ? src.showLaceBorder : Boolean(base.showLaceBorder),
        showTechCorners: typeof src.showTechCorners === 'boolean' ? src.showTechCorners : Boolean(base.showTechCorners),
        showSpeedLines: typeof src.showSpeedLines === 'boolean' ? src.showSpeedLines : Boolean(base.showSpeedLines),
        showStarfield: typeof src.showStarfield === 'boolean' ? src.showStarfield : Boolean(base.showStarfield),
        showFooterBar: typeof src.showFooterBar === 'boolean' ? src.showFooterBar : base.showFooterBar,
        footerBarColor: sanitizeHex(src.footerBarColor, base.footerBarColor),
        glowColor: sanitizeHex(src.glowColor, base.glowColor),
        stickers: Array.isArray(src.stickers)
            ? src.stickers
                .slice(0, MAX_STICKERS)
                .map((st, idx) => {
                    if (!st || typeof st !== 'object') return null;
                    const def = STICKER_MAP.get(String(st.type || ''));
                    if (!def) return null;
                    if (unlockedSet && def.shopOnly && !unlockedSet.has(def.shopId)) return null;
                    const rawUid = String(st.uid || `st_${idx}_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
                    return {
                        uid: rawUid || `st_${idx}`,
                        type: def.id,
                        x: clampNum(st.x, 0, CARD_WIDTH, 460),
                        y: clampNum(st.y, 0, CARD_HEIGHT, 230),
                        size: clampNum(st.size, 20, 220, def.defaultSize || 68),
                        rotate: clampNum(st.rotate, -180, 180, 0),
                        opacity: clampNum(st.opacity, 0.1, 1, 1),
                        color: sanitizeHex(st.color, def.defaultColor),
                        flipX: Boolean(st.flipX)
                    };
                })
                .filter(Boolean)
            : (Array.isArray(base.stickers) ? base.stickers : []),
        eyebrow: sanitizeTextEl(src.eyebrow, base.eyebrow, 40),
        brand: sanitizeTextEl(src.brand, base.brand, 32),
        avatar: {
            visible: typeof avSrc.visible === 'boolean' ? avSrc.visible : base.avatar.visible,
            x: clampNum(avSrc.x, 30, CARD_WIDTH - 30, base.avatar.x),
            y: clampNum(avSrc.y, 30, CARD_HEIGHT - 30, base.avatar.y),
            size: clampNum(avSrc.size, 64, 240, base.avatar.size),
            shape: ALLOWED_AVATAR_SHAPES.has(avSrc.shape) ? avSrc.shape : base.avatar.shape,
            ringColor: sanitizeHex(avSrc.ringColor, base.avatar.ringColor),
            ringWidth: clampNum(avSrc.ringWidth, 0, 12, base.avatar.ringWidth)
        },
        name: sanitizeTextEl(src.name, base.name, 48),
        badge: {
            visible: typeof bdSrc.visible === 'boolean' ? bdSrc.visible : base.badge.visible,
            x: clampNum(bdSrc.x, 0, CARD_WIDTH - 40, base.badge.x),
            y: clampNum(bdSrc.y, 0, CARD_HEIGHT - 20, base.badge.y),
            w: clampNum(bdSrc.w, 80, 420, base.badge.w),
            h: clampNum(bdSrc.h, 24, 60, base.badge.h),
            fontSize: clampNum(bdSrc.fontSize, 10, 24, base.badge.fontSize),
            bg: sanitizeHex(bdSrc.bg, base.badge.bg),
            stroke: sanitizeHex(bdSrc.stroke, base.badge.stroke),
            textColor: sanitizeHex(bdSrc.textColor, base.badge.textColor),
            textOverride: sanitizeText(bdSrc.textOverride, 36, base.badge.textOverride || '')
        },
        meta: sanitizeTextEl(src.meta, base.meta, 64),
        stat1: sanitizeStatEl(src.stat1, base.stat1),
        stat2: sanitizeStatEl(src.stat2, base.stat2),
        xpBar: {
            visible: typeof xpSrc.visible === 'boolean' ? xpSrc.visible : base.xpBar.visible,
            x: clampNum(xpSrc.x, 0, CARD_WIDTH - 80, base.xpBar.x),
            y: clampNum(xpSrc.y, 0, CARD_HEIGHT - 20, base.xpBar.y),
            w: clampNum(xpSrc.w, 120, 820, base.xpBar.w),
            h: clampNum(xpSrc.h, 8, 36, base.xpBar.h),
            label: sanitizeText(xpSrc.label, 32, base.xpBar.label),
            trackColor: sanitizeHex(xpSrc.trackColor, base.xpBar.trackColor),
            fillStart: sanitizeHex(xpSrc.fillStart, base.xpBar.fillStart),
            fillEnd: sanitizeHex(xpSrc.fillEnd, base.xpBar.fillEnd),
            labelColor: sanitizeHex(xpSrc.labelColor, base.xpBar.labelColor),
            valueColor: sanitizeHex(xpSrc.valueColor, base.xpBar.valueColor),
            labelSize: clampNum(xpSrc.labelSize, 9, 20, base.xpBar.labelSize)
        },
        footer: sanitizeTextEl(src.footer, base.footer, 90)
    };
}

function ensureDirs() {
    fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
    fs.mkdirSync(ASSETS_DIR, { recursive: true });
}

function loadStore() {
    try {
        if (!fs.existsSync(CONFIG_FILE)) return {};
        const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function saveStore(store) {
    ensureDirs();
    const tmp = `${CONFIG_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
    fs.renameSync(tmp, CONFIG_FILE);
}

export function getProfileCardDesign(rawScope = 'owner', { fallbackToDefaultUser = false } = {}) {
    const scopeKey = normalizeScopeKey(rawScope);
    const allowOwnerOnly = scopeKey === 'owner';
    const store = loadStore();
    if (store[scopeKey] && typeof store[scopeKey] === 'object') {
        const base = getDefaultForScope(scopeKey);
        return sanitizeCardDesign(store[scopeKey], base, { allowOwnerOnly });
    }
    if (fallbackToDefaultUser && scopeKey.startsWith('bot:') && store.default_user) {
        return sanitizeCardDesign(store.default_user, DEFAULT_USER_CARD_DESIGN, { allowOwnerOnly: false });
    }
    return cloneJson(getDefaultForScope(scopeKey));
}

export function hasCustomProfileCardDesign(rawScope = 'owner') {
    const scopeKey = normalizeScopeKey(rawScope);
    const store = loadStore();
    return Boolean(store[scopeKey]);
}

export function saveProfileCardDesign(rawScope = 'owner', patch = {}, { unlockedShopItems = null } = {}) {
    const scopeKey = normalizeScopeKey(rawScope);
    const allowOwnerOnly = scopeKey === 'owner';
    const store = loadStore();
    const current = getProfileCardDesign(scopeKey);
    // Preserve customBgFile unless explicitly cleared or overridden
    const merged = {
        ...current,
        ...(patch && typeof patch === 'object' ? patch : {}),
        eyebrow: { ...current.eyebrow, ...(patch?.eyebrow || {}) },
        brand: { ...current.brand, ...(patch?.brand || {}) },
        avatar: { ...current.avatar, ...(patch?.avatar || {}) },
        name: { ...current.name, ...(patch?.name || {}) },
        badge: { ...current.badge, ...(patch?.badge || {}) },
        meta: { ...current.meta, ...(patch?.meta || {}) },
        stat1: { ...current.stat1, ...(patch?.stat1 || {}) },
        stat2: { ...current.stat2, ...(patch?.stat2 || {}) },
        xpBar: { ...current.xpBar, ...(patch?.xpBar || {}) },
        footer: { ...current.footer, ...(patch?.footer || {}) },
        stickers: Array.isArray(patch?.stickers) ? patch.stickers : (current.stickers || [])
    };
    const sanitized = sanitizeCardDesign(merged, getDefaultForScope(scopeKey), { allowOwnerOnly, unlockedShopItems });
    store[scopeKey] = sanitized;
    saveStore(store);
    return sanitized;
}

export function resetProfileCardDesign(rawScope = 'owner') {
    const scopeKey = normalizeScopeKey(rawScope);
    const store = loadStore();
    const prevFile = store[scopeKey]?.customBgFile;
    if (prevFile) {
        removeBgFileIfExists(prevFile);
    }
    delete store[scopeKey];
    saveStore(store);
    return cloneJson(getDefaultForScope(scopeKey));
}

function safeAssetFilePath(fileName = '') {
    const clean = sanitizeBgFile(fileName);
    if (!clean) return null;
    const resolved = path.resolve(ASSETS_DIR, clean);
    if (!resolved.startsWith(ASSETS_DIR + path.sep)) return null;
    return resolved;
}

function removeBgFileIfExists(fileName = '') {
    const target = safeAssetFilePath(fileName);
    if (target && fs.existsSync(target)) {
        try { fs.unlinkSync(target); } catch {}
    }
}

function scopeToFilePrefix(scopeKey) {
    return scopeKey.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export async function saveProfileCardBgImage(rawScope = 'owner', dataUrl = '') {
    const scopeKey = normalizeScopeKey(rawScope);
    const raw = String(dataUrl || '').trim();
    const match = raw.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
    if (!match) {
        throw new Error('Format gambar tidak didukung. Gunakan PNG, JPG, atau WebP.');
    }
    const base64Clean = match[2].replace(/\s+/g, '');
    const buf = Buffer.from(base64Clean, 'base64');
    if (!buf.length) {
        throw new Error('Data gambar kosong.');
    }
    if (buf.length > 4 * 1024 * 1024) {
        throw new Error('Ukuran gambar terlalu besar (maksimal 4 MB).');
    }

    ensureDirs();
    const normalizedBuf = await sharp(buf)
        .rotate()
        .resize(CARD_WIDTH, CARD_HEIGHT, { fit: 'cover', position: 'center' })
        .png({ quality: 92 })
        .toBuffer();

    const prev = getProfileCardDesign(scopeKey);
    if (prev.customBgFile) {
        removeBgFileIfExists(prev.customBgFile);
    }

    const fileName = `bg_${scopeToFilePrefix(scopeKey)}_${Date.now()}.png`;
    const filePath = safeAssetFilePath(fileName);
    if (!filePath) throw new Error('Nama berkas tidak valid.');
    fs.writeFileSync(filePath, normalizedBuf);

    const updated = saveProfileCardDesign(scopeKey, { customBgFile: fileName });
    return { fileName, design: updated, dataUrl: `data:image/png;base64,${normalizedBuf.toString('base64')}` };
}

export function deleteProfileCardBgImage(rawScope = 'owner') {
    const scopeKey = normalizeScopeKey(rawScope);
    const current = getProfileCardDesign(scopeKey);
    if (current.customBgFile) {
        removeBgFileIfExists(current.customBgFile);
    }
    return saveProfileCardDesign(scopeKey, { customBgFile: '' });
}

export function resolveProfileCardBgBuffer(rawScope = 'owner', designOverride = null) {
    const scopeKey = normalizeScopeKey(rawScope);
    const design = designOverride || getProfileCardDesign(scopeKey, { fallbackToDefaultUser: true });
    let filePath = safeAssetFilePath(design?.customBgFile);
    if ((!filePath || !fs.existsSync(filePath)) && scopeKey.startsWith('bot:')) {
        const defaultUser = getProfileCardDesign('default_user');
        filePath = safeAssetFilePath(defaultUser?.customBgFile);
    }
    if (!filePath || !fs.existsSync(filePath)) return null;
    try {
        return fs.readFileSync(filePath);
    } catch {
        return null;
    }
}

export function getProfileCardBgDataUrl(rawScope = 'owner', { fallbackToDefaultUser = false } = {}) {
    const design = getProfileCardDesign(rawScope, { fallbackToDefaultUser });
    const filePath = safeAssetFilePath(design.customBgFile);
    if (!filePath || !fs.existsSync(filePath)) return '';
    try {
        const buf = fs.readFileSync(filePath);
        return `data:image/png;base64,${buf.toString('base64')}`;
    } catch {
        return '';
    }
}

export function listProfileCardScopes() {
    const store = loadStore();
    return Object.keys(store);
}
