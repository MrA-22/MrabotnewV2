import fs from 'fs';
import path from 'path';
import { getSteviaChannelUrl, extractChannelInviteCode } from './steviaChannelPromo.js';
import { askLocalAI } from './localAI.js';

const STATE_FILE = path.resolve('./database/stevia_channel_autopost.json');
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const MIN_DAILY_GAP_MS = 4 * 60 * 60 * 1000;
const META_CACHE_TTL_MS = 30 * 60 * 1000;

let autoPostTimer = null;
let autoPostRunning = false;
let channelMetaCache = { url: '', info: null, fetchedAt: 0 };

// Daftar update fitur yang otomatis diposting ke saluran Stevia sekali saja (tidak spam saat restart)
export const CHANNEL_RELEASE_UPDATES = [
    {
        id: 'update-2026-12-29-reminder-tag-cards',
        text: [
            '🌸 Stevia — Update Fitur Baru',
            '',
            'Haii, aku Stevia ✨ Ada update baru nih biar makin gampang dipakai buat ngatur grup dan ingetin temen kamu.',
            '',
            '> • Tag terjadwal rutin (`stevia tag @nama 1x tiap jam` atau `2x tiap jam suruh absen`).',
            '> • Pengingat tanggal + tag otomatis (`stevia ingetin @nama kalau tanggal 31 malam tahun baru kita nobar`).',
            '> • Tutup & buka grup sementara (`stevia tutup grup dan buka lagi 5 menit`).',
            '> • Cek & pasang Introcard / Outrocard lewat reply (`stevia cek introcard yang aktif`, `stevia setintrocard`, `stevia setoutrocard`).',
            '',
            'Ketik `.menu` di chat buat langsung coba fiturnya yaa!',
            '— Mr.A Dev'
        ].join('\n')
    }
];

const DAILY_CONTENT_POOL = {
    pagi: [
        [
            '🌸 Stevia — Tips Pagi',
            '',
            'Pagii semuaa ✨ Udah pada sarapan belum? Biar nggak ada yang lupa jadwal di grup, cobain fitur pengingat baru aku yuk.',
            '',
            '> • Suruh aku ingetin temen: `stevia ingetin @nama kalau tanggal ...`',
            '> • Tag rutin otomatis: `stevia tag @nama 1x tiap jam`',
            '',
            'Ketik `.menu` di chat buat langsung coba fiturnya yaa!',
            '— Mr.A Dev'
        ].join('\n'),
        [
            '🌸 Stevia — Info Grup Santai',
            '',
            'Pagi guys ✨ Admin grup sekarang nggak perlu ribet ngetik kode lagi kalau mau atur grup.',
            '',
            '> • Tutup grup sementara: `stevia tutup grup dan buka lagi 5 menit`',
            '> • Cek kartu welcome/goodbye: `stevia cek introcard yang aktif`',
            '',
            'Ketik `.menu` di chat buat langsung coba fiturnya yaa!',
            '— Mr.A Dev'
        ].join('\n'),
        [
            '🌸 Stevia — Sapaan Pagi',
            '',
            'Met pagii semuaa ✨ Jangan lupa minum air putih dulu biar semangat beraktivitas hari ini.',
            '',
            '> • AI Chat & Voice Note natural buat nemenin ngobrol.',
            '> • Download lagu & video (TikTok, IG, YouTube, dll).',
            '> • Bikin stiker & fitur seru buat grup.',
            '',
            'Ketik `.menu` di chat buat langsung coba fiturnya yaa!',
            '— Mr.A Dev'
        ].join('\n')
    ],
    malam: [
        [
            '🌸 Stevia — Temen Santai Malam',
            '',
            'Malem semuaa ✨ Gimana hari ini, aman kan? Kalau lagi gabut sebelum tidur, mampir ngobrol bareng aku yuk.',
            '',
            '> • Putar lagu santai pakai `.play <judul lagu>`',
            '> • Pasang pengingat acara biar nggak lupa besok.',
            '',
            'Ketik `.menu` di chat buat langsung coba fiturnya yaa!',
            '— Mr.A Dev'
        ].join('\n'),
        [
            '🌸 Stevia — Tips Introcard & Outrocard',
            '',
            'Malam guys ✨ Mau ganti pesan welcome atau goodbye grup biar makin kece? Sekarang caranya gampang banget.',
            '',
            '> • Ketik `stevia setintrocard` atau `stevia setoutrocard`',
            '> • Reply pesan balasan aku pakai teks baru pilihan kamu.',
            '',
            'Ketik `.menu` di chat buat langsung coba fiturnya yaa!',
            '— Mr.A Dev'
        ].join('\n'),
        [
            '🌸 Stevia — Pengingat Sebelum Tidur',
            '',
            'Met malam semuaa ✨ Jangan lupa istirahat cukup yaa. Kalau ada temen yang suka ngilang di grup, boleh cobain fitur baru aku.',
            '',
            '> • Tag otomatis: `stevia tag @nama 1x tiap jam`',
            '> • Pengingat tanggal: `stevia ingetin @nama kalau besok ...`',
            '',
            'Ketik `.menu` di chat buat langsung coba fiturnya yaa!',
            '— Mr.A Dev'
        ].join('\n')
    ]
};

function defaultState() {
    return {
        enabled: true,
        postedUpdateIds: [],
        lastDailySlot: '',
        lastPostAt: 0,
        lastTipIdx: { pagi: -1, malam: -1 },
        lastChannelJid: '',
        lastRole: '',
        lastError: ''
    };
}

function loadAutoPostState() {
    try {
        if (!fs.existsSync(STATE_FILE)) return defaultState();
        const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return {
                enabled: parsed.enabled !== false,
                postedUpdateIds: Array.isArray(parsed.postedUpdateIds) ? parsed.postedUpdateIds : [],
                lastDailySlot: String(parsed.lastDailySlot || ''),
                lastPostAt: Number(parsed.lastPostAt || 0),
                lastTipIdx: {
                    pagi: Number.isInteger(parsed.lastTipIdx?.pagi) ? parsed.lastTipIdx.pagi : -1,
                    malam: Number.isInteger(parsed.lastTipIdx?.malam) ? parsed.lastTipIdx.malam : -1
                },
                lastChannelJid: String(parsed.lastChannelJid || ''),
                lastRole: String(parsed.lastRole || ''),
                lastError: String(parsed.lastError || '')
            };
        }
    } catch {}
    return defaultState();
}

function saveAutoPostState(state) {
    try {
        fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
        fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
    } catch {}
}

export function getWibAutoPostWindow(nowTs = Date.now()) {
    const wib = new Date(nowTs + WIB_OFFSET_MS);
    const hour = wib.getUTCHours();
    const minute = wib.getUTCMinutes();
    const totalMinutes = hour * 60 + minute;
    const yyyy = wib.getUTCFullYear();
    const mm = String(wib.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(wib.getUTCDate()).padStart(2, '0');
    const dateKey = `${yyyy}-${mm}-${dd}`;

    // Pagi: 10:00 - 11:30 WIB
    if (totalMinutes >= 10 * 60 && totalMinutes <= 11 * 60 + 30) {
        return { period: 'pagi', slotKey: `${dateKey}:pagi` };
    }
    // Malam: 19:30 - 21:00 WIB
    if (totalMinutes >= 19 * 60 + 30 && totalMinutes <= 21 * 60) {
        return { period: 'malam', slotKey: `${dateKey}:malam` };
    }
    return null;
}

export async function resolveSteviaNewsletterInfo(sock, { forceRefresh = false } = {}) {
    const envJid = String(process.env.STEVIA_CHANNEL_JID || '').trim();
    const channelUrl = getSteviaChannelUrl();
    const now = Date.now();

    if (!forceRefresh && channelMetaCache.info && channelMetaCache.url === channelUrl && (now - channelMetaCache.fetchedAt) < META_CACHE_TTL_MS) {
        return channelMetaCache.info;
    }

    let jid = envJid && envJid.endsWith('@newsletter') ? envJid : '';
    let name = 'Stevia here';
    let role = '';

    const inviteCode = extractChannelInviteCode(channelUrl);
    if (typeof sock?.newsletterMetadata === 'function') {
        try {
            const meta = jid
                ? await sock.newsletterMetadata('jid', jid)
                : (inviteCode ? await sock.newsletterMetadata('invite', inviteCode) : null);
            if (meta) {
                if (meta.id && String(meta.id).endsWith('@newsletter')) {
                    jid = String(meta.id);
                }
                const threadName = meta?.thread_metadata?.name?.text || meta?.name;
                if (threadName) name = String(threadName).trim();
                const viewerRole = meta?.viewer_metadata?.role;
                if (viewerRole) role = String(viewerRole).toUpperCase();
            }
        } catch {}
    }

    if (!jid) {
        const saved = loadAutoPostState();
        if (saved.lastChannelJid && saved.lastChannelJid.endsWith('@newsletter')) {
            jid = saved.lastChannelJid;
        }
    }

    const info = { jid, name, role, url: channelUrl };
    if (jid) {
        channelMetaCache = { url: channelUrl, info, fetchedAt: now };
        const state = loadAutoPostState();
        state.lastChannelJid = jid;
        if (role) state.lastRole = role;
        saveAutoPostState(state);
    }
    return info;
}

function canBotPostToRole(role = '') {
    const r = String(role || '').toUpperCase();
    if (!r) return true; // role tidak tersedia dari metadata, coba kirim langsung
    return r === 'OWNER' || r === 'ADMIN';
}

function pickDailyPoolText(period = 'pagi', state) {
    const pool = DAILY_CONTENT_POOL[period] || DAILY_CONTENT_POOL.pagi;
    const prevIdx = state?.lastTipIdx?.[period] ?? -1;
    const candidates = pool.map((_, i) => i).filter(i => i !== prevIdx);
    const chosenIdx = candidates[Math.floor(Math.random() * candidates.length)] ?? 0;
    return { text: pool[chosenIdx], index: chosenIdx };
}

async function generateDailyChannelPost(period = 'pagi', state) {
    const fallback = pickDailyPoolText(period, state);
    try {
        const slotDesc = period === 'pagi' ? 'pagi hari (sapaan + tips singkat)' : 'malam hari (sapaan santai sebelum tidur + pengingat fitur)';
        const { reply } = await askLocalAI({
            prompt: `Buatkan 1 postingan Saluran WhatsApp di ${slotDesc} dengan format PERSIS seperti ini:\n\n🌸 Stevia — <Judul Singkat 2-4 kata>\n\n<1-2 kalimat pembuka santai>\n\n> • <poin fitur/tips 1>\n> • <poin fitur/tips 2>\n\nKetik \`.menu\` di chat buat langsung coba fiturnya yaa!\n— Mr.A Dev\n\nPilih 1-2 fitur nyata ini: tag terjadwal ("stevia tag @nama 1x tiap jam"), pengingat tanggal ("stevia ingetin @nama kalau tanggal ..."), tutup/buka grup sementara ("stevia tutup grup dan buka lagi 5 menit"), cek/pasang introcard & outrocard ("stevia setintrocard" / "stevia setoutrocard"). Jangan pakai hashtag, jangan kaku, jangan ngaku AI.`,
            system: 'Kamu adalah Stevia, cewek 21 tahun yang ramah, santai, pakai bahasa Indonesia sehari-hari yang natural dan hangat (aku/kamu). Balas langsung format postingannya saja tanpa pembuka atau tanda kutip.',
            maxTokens: 200,
            temperature: 0.85,
            keepHistory: false,
            timeoutMs: 25_000
        });
        const clean = String(reply || '').replace(/^["'“”]+|["'“”]+$/g, '').trim();
        if (
            clean.length >= 40
            && clean.length <= 650
            && clean.includes('> •')
            && !/\b(AI|chatbot|model bahasa|asisten virtual|LLM)\b/i.test(clean)
        ) {
            const normalized = clean.includes('Mr.A Dev') ? clean : `${clean}\n— Mr.A Dev`;
            return { text: normalized, index: fallback.index, usedAi: true };
        }
    } catch {}
    return { ...fallback, usedAi: false };
}

export async function postToSteviaChannel(sock, content, { updateState = null } = {}) {
    if (!sock || !sock.user) {
        return { ok: false, error: 'Bot belum terhubung ke WhatsApp.' };
    }
    const info = await resolveSteviaNewsletterInfo(sock);
    if (!info.jid) {
        const errMsg = 'ID saluran Stevia belum ketemu. Pastikan STEVIA_CHANNEL_URL valid atau set STEVIA_CHANNEL_JID.';
        const state = loadAutoPostState();
        state.lastError = errMsg;
        saveAutoPostState(state);
        return { ok: false, error: errMsg, info };
    }
    if (!canBotPostToRole(info.role)) {
        const errMsg = `Bot belum jadi Admin/Owner di saluran *${info.name}* (role sekarang: ${info.role}). Tambahkan nomor bot sebagai admin saluran dulu yaa.`;
        const state = loadAutoPostState();
        state.lastError = errMsg;
        saveAutoPostState(state);
        return { ok: false, error: errMsg, info };
    }

    const payload = typeof content === 'string' ? { text: content } : content;
    try {
        await sock.sendMessage(info.jid, payload);
        const state = loadAutoPostState();
        state.lastPostAt = Date.now();
        state.lastChannelJid = info.jid;
        if (info.role) state.lastRole = info.role;
        state.lastError = '';
        if (typeof updateState === 'function') updateState(state);
        saveAutoPostState(state);
        console.log(`📢 Konten berhasil diposting ke saluran Stevia (${info.jid})`);
        return { ok: true, info };
    } catch (err) {
        const errMsg = err?.message || String(err);
        const state = loadAutoPostState();
        state.lastError = errMsg;
        saveAutoPostState(state);
        console.warn('⚠️ Gagal posting ke saluran Stevia:', errMsg);
        return { ok: false, error: errMsg, info };
    }
}

export async function publishLatestChannelUpdate(sock, { force = false } = {}) {
    const state = loadAutoPostState();
    const target = CHANNEL_RELEASE_UPDATES[CHANNEL_RELEASE_UPDATES.length - 1];
    if (!target) return { ok: false, error: 'Belum ada konten update.' };
    if (!force && state.postedUpdateIds.includes(target.id)) {
        return { ok: false, skipped: true, reason: 'Update terbaru sudah pernah diposting.' };
    }
    return postToSteviaChannel(sock, target.text, {
        updateState: (st) => {
            if (!st.postedUpdateIds.includes(target.id)) {
                st.postedUpdateIds.push(target.id);
            }
        }
    });
}

export async function publishDailyChannelContent(sock, { period = null, force = false } = {}) {
    const nowTs = Date.now();
    const state = loadAutoPostState();
    const wib = new Date(nowTs + WIB_OFFSET_MS);
    const activePeriod = period || (wib.getUTCHours() < 15 ? 'pagi' : 'malam');
    const yyyy = wib.getUTCFullYear();
    const mm = String(wib.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(wib.getUTCDate()).padStart(2, '0');
    const slotKey = `${yyyy}-${mm}-${dd}:${activePeriod}`;

    if (!force && state.lastDailySlot === slotKey) {
        return { ok: false, skipped: true, reason: 'Konten harian slot ini sudah diposting.' };
    }

    const picked = await generateDailyChannelPost(activePeriod, state);
    return postToSteviaChannel(sock, picked.text, {
        updateState: (st) => {
            if (!force) st.lastDailySlot = slotKey;
            st.lastTipIdx[activePeriod] = picked.index;
        }
    });
}

export async function runSteviaChannelAutoPostTick(sock, { nowTs = Date.now() } = {}) {
    if (autoPostRunning || !sock || !global.BOT_ACTIVE || !sock.user) return;
    const state = loadAutoPostState();
    if (!state.enabled) return;

    autoPostRunning = true;
    try {
        // 1. Cek apakah ada rilis update baru yang belum pernah diposting ke saluran
        const pendingUpdate = CHANNEL_RELEASE_UPDATES.find(u => !state.postedUpdateIds.includes(u.id));
        if (pendingUpdate) {
            const res = await postToSteviaChannel(sock, pendingUpdate.text, {
                updateState: (st) => {
                    if (!st.postedUpdateIds.includes(pendingUpdate.id)) {
                        st.postedUpdateIds.push(pendingUpdate.id);
                    }
                }
            });
            if (res.ok) return; // satu posting per tick biar nggak numpuk
            if (res.error && /Admin\/Owner/i.test(res.error)) return;
        }

        // 2. Cek jadwal posting harian santai (pagi 10:00-11:30 WIB, malam 19:30-21:00 WIB)
        const win = getWibAutoPostWindow(nowTs);
        if (!win) return;
        if (state.lastDailySlot === win.slotKey) return;
        if (state.lastPostAt && (nowTs - state.lastPostAt) < MIN_DAILY_GAP_MS) return;

        await publishDailyChannelContent(sock, { period: win.period, force: false });
    } finally {
        autoPostRunning = false;
    }
}

export function setSteviaChannelAutoPostEnabled(enabled) {
    const state = loadAutoPostState();
    state.enabled = Boolean(enabled);
    saveAutoPostState(state);
    return state;
}

export async function getSteviaChannelAutoPostStatusText(sock) {
    const state = loadAutoPostState();
    const info = await resolveSteviaNewsletterInfo(sock, { forceRefresh: true });
    const latest = CHANNEL_RELEASE_UPDATES[CHANNEL_RELEASE_UPDATES.length - 1];
    const latestPosted = latest ? state.postedUpdateIds.includes(latest.id) : false;
    const lastTime = state.lastPostAt
        ? new Date(state.lastPostAt + WIB_OFFSET_MS).toISOString().replace('T', ' ').slice(0, 16) + ' WIB'
        : 'Belum pernah';
    return [
        '📢 *Status Auto-Post Saluran Stevia*',
        `> Auto-Post: *${state.enabled ? 'AKTIF ✅' : 'NONAKTIF ❌'}*`,
        `> Saluran: *${info.name || 'Stevia here'}*`,
        `> Role Bot: *${info.role || 'Belum terdeteksi'}*`,
        `> Update Terbaru: *${latestPosted ? 'Sudah diposting ✅' : 'Belum diposting'}*`,
        `> Post Terakhir: *${lastTime}*`,
        ...(state.lastError ? [`> Info Terakhir: ${state.lastError}`] : []),
        '',
        '> Jadwal harian: *10:00–11:30 WIB* & *19:30–21:00 WIB*',
        '> Perintah owner:',
        '> `.postsaluran <teks>` (atau reply pesan)',
        '> `.postsaluran update` · `.postsaluran auto`',
        '> `.postsaluran on/off/status`'
    ].join('\n');
}

export function startSteviaChannelAutoPostScheduler(sock) {
    if (autoPostTimer) {
        clearInterval(autoPostTimer);
        autoPostTimer = null;
    }
    autoPostTimer = setInterval(() => {
        runSteviaChannelAutoPostTick(sock).catch(() => {});
    }, 60_000);
    if (typeof autoPostTimer.unref === 'function') autoPostTimer.unref();

    const initialTimer = setTimeout(() => {
        runSteviaChannelAutoPostTick(sock).catch(() => {});
    }, 45_000);
    if (typeof initialTimer.unref === 'function') initialTimer.unref();
}
