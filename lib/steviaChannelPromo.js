import fs from 'fs';
import path from 'path';
import { areJidsSameUser, extractImageThumb, getUrlInfo } from '@whiskeysockets/baileys';

export const DEFAULT_STEVIA_CHANNEL_URL = 'https://whatsapp.com/channel/0029VbAljhtKgsNwMt7veY3A';
export const DEFAULT_STEVIA_CHANNEL_NAME = 'Stevia here';
export const DEFAULT_STEVIA_CHANNEL_DESC = 'Ikuti Saluran WhatsApp Stevia here. 🌸 Update fitur baru, info status bot, bagi-bagi stiker & VN random dari Stevia tiap hari.';

const STATE_FILE = path.resolve('./database/stevia_channel_promo.json');
const GROUP_LIST_FILE = path.resolve('./group_list.json');
const FALLBACK_THUMB_FILE = path.resolve('./bot/menu.jpg');

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const MIN_GAP_BETWEEN_PROMOS_MS = 4 * 60 * 60 * 1000;
const PREVIEW_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_GROUPS_PER_TICK = 8;
const SEND_DELAY_MS = 2500;

let promoTimer = null;
let promoTickRunning = false;
let previewCache = { url: '', data: null, fetchedAt: 0 };

const PAGI_PROMO_POOL = [
    'Pagi semuaa~ Biar makin akrab sama aku, mampir ke saluran WhatsApp aku yuk! Di sana aku suka drop VN random, stiker gemes, sama info update fitur terbaru 🌸\n\n👉 {url}',
    'Pagii guys, udah pada bangun belum? Btw kalau mau tau update bot atau pengen dengerin sapaan VN random dari aku, follow saluranku yaa ✨\n\n👉 {url}',
    'Selamat pagi! Sambil santai pagi ini, yuk join ke saluran Stevia. Suka ada tips fitur seru, stiker lucu, sama info update tiap hari lho 🌸\n\n👉 {url}',
    'Met pagi semuaa~ Jangan lupa sarapan biar nggak lemes! Oh iya, yang belum follow saluran WA aku boleh banget mampir di sini yaa ✨\n\n👉 {url}'
];

const SORE_PROMO_POOL = [
    'Soree guys, lagi santai atau masih sibuk nih? Yuk mampir ke saluranku bentar, aku sering share stiker baru, VN random, sama info update bot di sana 🌸\n\n👉 {url}',
    'Sore semuaa~ Biar sore kamu nggak sepi-sepi amat, yuk follow saluran WhatsApp Stevia! Ada update fitur, tips keren, sama konten santai tiap hari ✨\n\n👉 {url}',
    'Haii soree! Kalau lagi gabut, cek saluranku gih. Di sana aku bagi-bagi info update fitur terbaru, stiker, sama VN random dari aku 🌸\n\n👉 {url}',
    'Met sore semua~ Jangan lupa rehat bentar ya habis aktivitas. Sambil nyantai, follow saluranku dulu yuk biar nggak ketinggalan update ✨\n\n👉 {url}'
];

const MALAM_PROMO_POOL = [
    'Malem semuaa, udah pada santai belum? Sebelum tidur yuk follow saluranku dulu, di sana aku sering drop VN random, stiker lucu, sama info fitur baru 🌸\n\n👉 {url}',
    'Malam guys~ Lagi rebahan ya? Mampir ke saluran WhatsApp aku yuk, biar nggak ketinggalan update terbaru, tips fitur, sama konten random dari aku ✨\n\n👉 {url}',
    'Met malam semuanya! Biar makin gampang nyobain fitur baru & dapet info dari aku, jangan lupa ikutin saluranku di sini yaa 🌸\n\n👉 {url}',
    'Malem~ Belum pada tidur kan? Yuk join ke saluran Stevia dulu, lumayan lho buat nemenin santai malem sambil liat update fitur & stiker baru ✨\n\n👉 {url}'
];

export function getSteviaChannelUrl() {
    const envUrl = String(process.env.STEVIA_CHANNEL_URL || '').trim();
    return envUrl || DEFAULT_STEVIA_CHANNEL_URL;
}

export function extractChannelInviteCode(url = '') {
    const match = String(url || '').match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i);
    return match ? match[1] : '';
}

function loadPromoState() {
    try {
        if (!fs.existsSync(STATE_FILE)) return { groups: {} };
        const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return {
                groups: (parsed.groups && typeof parsed.groups === 'object' && !Array.isArray(parsed.groups))
                    ? parsed.groups
                    : {}
            };
        }
    } catch {}
    return { groups: {} };
}

function savePromoState(state) {
    try {
        fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
        fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
    } catch {}
}

export function getWibDateParts(nowTs = Date.now()) {
    const wib = new Date(nowTs + WIB_OFFSET_MS);
    const hour = wib.getUTCHours();
    const minute = wib.getUTCMinutes();
    const yyyy = wib.getUTCFullYear();
    const mm = String(wib.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(wib.getUTCDate()).padStart(2, '0');
    return {
        hour,
        minute,
        totalMinutes: hour * 60 + minute,
        dateKey: `${yyyy}-${mm}-${dd}`
    };
}

export function getWibChannelPromoWindow(nowTs = Date.now()) {
    const { totalMinutes, dateKey } = getWibDateParts(nowTs);

    // Pagi: 08:15 - 09:45 WIB (495..585)
    if (totalMinutes >= 8 * 60 + 15 && totalMinutes <= 9 * 60 + 45) {
        return { period: 'pagi', slotKey: `${dateKey}:pagi`, minuteInWindow: totalMinutes - (8 * 60 + 15) };
    }
    // Sore: 16:00 - 17:30 WIB (960..1050)
    if (totalMinutes >= 16 * 60 && totalMinutes <= 17 * 60 + 30) {
        return { period: 'sore', slotKey: `${dateKey}:sore`, minuteInWindow: totalMinutes - 16 * 60 };
    }
    // Malam: 20:30 - 22:00 WIB (1230..1320)
    if (totalMinutes >= 20 * 60 + 30 && totalMinutes <= 22 * 60) {
        return { period: 'malam', slotKey: `${dateKey}:malam`, minuteInWindow: totalMinutes - (20 * 60 + 30) };
    }
    return null;
}

export function getCurrentWibPromoPeriod(nowTs = Date.now()) {
    const { hour } = getWibDateParts(nowTs);
    if (hour >= 4 && hour < 12) return 'pagi';
    if (hour >= 12 && hour < 18) return 'sore';
    return 'malam';
}

function stableMinuteOffset(groupId = '') {
    let hash = 0;
    for (let i = 0; i < groupId.length; i++) {
        hash = ((hash * 31) + groupId.charCodeAt(i)) >>> 0;
    }
    return hash % 15;
}

export function pickChannelPromoText(period = 'pagi', lastIdx = -1, channelUrl = getSteviaChannelUrl()) {
    const pool = period === 'sore'
        ? SORE_PROMO_POOL
        : (period === 'malam' ? MALAM_PROMO_POOL : PAGI_PROMO_POOL);
    const candidates = pool.map((_, i) => i).filter(i => i !== lastIdx);
    const chosenIdx = candidates[Math.floor(Math.random() * candidates.length)] ?? 0;
    return {
        text: pool[chosenIdx].replaceAll('{url}', channelUrl),
        index: chosenIdx
    };
}

function isBotAllowedToPostInGroup(sock, groupMeta) {
    if (!groupMeta || groupMeta.announce !== true) return true;
    const participants = Array.isArray(groupMeta.participants) ? groupMeta.participants : [];
    const botIds = [sock?.user?.id, sock?.user?.lid].filter(Boolean);
    if (!participants.length || !botIds.length) return true;
    const botMember = participants.find((p) => {
        const pIds = [p?.id, p?.lid, p?.phoneNumber].filter(Boolean);
        return botIds.some((bid) => pIds.some((pid) => {
            try {
                return areJidsSameUser(pid, bid);
            } catch {
                return String(pid).split('@')[0].split(':')[0] === String(bid).split('@')[0].split(':')[0];
            }
        }));
    });
    return Boolean(botMember?.admin);
}

async function getFallbackThumbBuffer() {
    try {
        if (fs.existsSync(FALLBACK_THUMB_FILE)) {
            const thumb = await extractImageThumb(fs.readFileSync(FALLBACK_THUMB_FILE), 192);
            if (thumb?.buffer) return thumb.buffer;
        }
    } catch {}
    return undefined;
}

export async function resolveChannelLinkPreview(sock, channelUrl = getSteviaChannelUrl()) {
    const now = Date.now();
    if (previewCache.data && previewCache.url === channelUrl && (now - previewCache.fetchedAt) < PREVIEW_CACHE_TTL_MS) {
        return previewCache.data;
    }

    let urlInfo = null;
    try {
        const info = await getUrlInfo(channelUrl, {
            thumbnailWidth: 192,
            fetchOpts: { timeout: 8000 }
        });
        if (info && info.title) {
            urlInfo = { ...info };
        }
    } catch {}

    if (!urlInfo) {
        const inviteCode = extractChannelInviteCode(channelUrl);
        let metaName = DEFAULT_STEVIA_CHANNEL_NAME;
        let metaDesc = DEFAULT_STEVIA_CHANNEL_DESC;
        if (inviteCode && typeof sock?.newsletterMetadata === 'function') {
            try {
                const meta = await sock.newsletterMetadata('invite', inviteCode);
                const thread = meta?.thread_metadata || meta;
                const nameCandidate = thread?.name?.text || meta?.name;
                const descCandidate = thread?.description?.text || meta?.description;
                if (nameCandidate) metaName = String(nameCandidate).trim();
                if (descCandidate) metaDesc = String(descCandidate).trim();
            } catch {}
        }
        urlInfo = {
            'canonical-url': channelUrl,
            'matched-text': channelUrl,
            title: metaName,
            description: metaDesc
        };
    }

    if (!urlInfo.jpegThumbnail) {
        const fallbackThumb = await getFallbackThumbBuffer();
        if (fallbackThumb) {
            urlInfo.jpegThumbnail = fallbackThumb;
        }
    }

    previewCache = { url: channelUrl, data: urlInfo, fetchedAt: now };
    return urlInfo;
}

async function resolveParticipatingGroupIds(sock, getTargetGroups) {
    let ids = typeof getTargetGroups === 'function' ? getTargetGroups() : [];
    if (!Array.isArray(ids) || !ids.length) {
        try {
            if (typeof sock?.groupFetchAllParticipating === 'function') {
                const groupsData = await sock.groupFetchAllParticipating();
                if (groupsData && typeof groupsData === 'object') {
                    ids = Object.keys(groupsData);
                }
            }
        } catch {}
    }
    if (!Array.isArray(ids) || !ids.length) {
        try {
            if (fs.existsSync(GROUP_LIST_FILE)) {
                const list = JSON.parse(fs.readFileSync(GROUP_LIST_FILE, 'utf8'));
                if (Array.isArray(list)) {
                    ids = list.map(g => g?.id).filter(Boolean);
                }
            }
        } catch {}
    }
    return Array.from(new Set((ids || []).filter(gid => typeof gid === 'string' && gid.endsWith('@g.us'))));
}

export async function dispatchChannelPromos(sock, {
    getTargetGroups = null,
    getGroupMeta = null,
    getGroupConfig = null,
    nowTs = Date.now(),
    ignoreMinuteOffset = false,
    ignoreSlotGuard = false,
    forcePeriod = null,
    targetGroupIds = null
} = {}) {
    if (promoTickRunning || !sock || !global.BOT_ACTIVE || !sock.user) {
        return { sentCount: 0, totalEligible: 0, period: null };
    }

    const { dateKey } = getWibDateParts(nowTs);
    const win = forcePeriod
        ? { period: forcePeriod, slotKey: `${dateKey}:${forcePeriod}:manual`, minuteInWindow: 99 }
        : getWibChannelPromoWindow(nowTs);
    if (!win) return { sentCount: 0, totalEligible: 0, period: null };

    promoTickRunning = true;
    let sentCount = 0;
    try {
        const allGroupIds = Array.isArray(targetGroupIds) && targetGroupIds.length
            ? Array.from(new Set(targetGroupIds.filter(gid => typeof gid === 'string' && gid.endsWith('@g.us'))))
            : await resolveParticipatingGroupIds(sock, getTargetGroups);

        if (!allGroupIds.length) {
            return { sentCount: 0, totalEligible: 0, period: win.period };
        }

        const state = loadPromoState();
        const cfg = typeof getGroupConfig === 'function' ? (getGroupConfig() || {}) : {};

        const eligible = [];
        for (const gid of allGroupIds) {
            if (cfg[gid]?.channelPromo === false) continue;
            const prev = state.groups[gid] || {};
            if (!ignoreSlotGuard) {
                if (prev.lastPromoSlot === win.slotKey) continue;
                if (prev.lastPromoAt && (nowTs - prev.lastPromoAt) < MIN_GAP_BETWEEN_PROMOS_MS) continue;
            }
            if (!ignoreMinuteOffset && win.minuteInWindow < stableMinuteOffset(gid)) continue;

            const meta = typeof getGroupMeta === 'function' ? getGroupMeta(gid) : null;
            if (meta && !isBotAllowedToPostInGroup(sock, meta)) continue;

            eligible.push({ gid, prev });
        }

        if (!eligible.length) {
            return { sentCount: 0, totalEligible: 0, period: win.period };
        }

        const channelUrl = getSteviaChannelUrl();
        const linkPreview = await resolveChannelLinkPreview(sock, channelUrl).catch(() => undefined);
        const batch = (forcePeriod ? eligible : eligible.slice(0, MAX_GROUPS_PER_TICK));

        for (let i = 0; i < batch.length; i++) {
            const { gid, prev } = batch[i];
            if (!sock.user || !global.BOT_ACTIVE) break;

            const picked = pickChannelPromoText(win.period, prev.lastMsgIdx ?? -1, channelUrl);
            try {
                await sock.sendMessage(gid, {
                    text: picked.text,
                    ...(linkPreview ? { linkPreview } : {})
                });

                state.groups[gid] = {
                    lastPromoAt: Date.now(),
                    lastPromoSlot: win.slotKey,
                    lastMsgIdx: picked.index
                };
                savePromoState(state);
                sentCount += 1;
                console.log(`📣 Promo saluran Stevia (${win.period}) terkirim ke ${gid}`);
            } catch (err) {
                console.warn(`⚠️ Gagal kirim promo saluran ke ${gid}:`, err?.message || err);
            }

            if (i < batch.length - 1) {
                await new Promise(resolve => setTimeout(resolve, SEND_DELAY_MS));
            }
        }

        return { sentCount, totalEligible: eligible.length, period: win.period };
    } finally {
        promoTickRunning = false;
    }
}

export function startSteviaChannelPromoScheduler(sock, opts = {}) {
    if (promoTimer) {
        clearInterval(promoTimer);
        promoTimer = null;
    }
    promoTimer = setInterval(() => {
        dispatchChannelPromos(sock, opts).catch(() => {});
    }, 60_000);
    if (typeof promoTimer.unref === 'function') promoTimer.unref();

    const initialTimer = setTimeout(() => {
        dispatchChannelPromos(sock, opts).catch(() => {});
    }, 30_000);
    if (typeof initialTimer.unref === 'function') initialTimer.unref();
}
