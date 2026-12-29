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
            'Haii semuanya! Stevia baru aja dapet update baru nih 🌸 Biar makin enak dipakai di grup, sekarang ada beberapa fitur baru:',
            '',
            '⏰ *Tag Terjadwal Otomatis*',
            'Bisa suruh Stevia tag temen secara rutin, contoh:',
            '`stevia tag @nama 1x tiap jam`',
            '`stevia tag @nama 2x tiap jam suruh absen`',
            '',
            '📅 *Pengingat Tanggal + Tag Temen*',
            'Takut lupa acara? Tinggal bilang aja:',
            '`stevia ingetin @nama kalau tanggal 31 malam tahun baru kita nobar`',
            'Pas waktunya tiba, Stevia langsung tag orangnya otomatis!',
            '',
            '🔒 *Tutup/Buka Grup Sementara*',
            'Bisa langsung chat santai tanpa kode ribet:',
            '`stevia tutup grup dan buka lagi 5 menit`',
            '`stevia buka grup 2 menit`',
            '',
            '🪪 *Cek & Pasang Introcard / Outrocard*',
            'Ketik `stevia cek introcard yang aktif` atau `stevia cek outrocard yang aktif`.',
            'Mau ganti? Ketik `stevia setintrocard` atau `stevia setoutrocard`, nanti tinggal reply pesan Stevia pakai teks barunya ✨',
            '',
            'Jangan lupa nyalain notifikasi saluran ini biar nggak ketinggalan update berikutnya yaa!'
        ].join('\n')
    }
];

const DAILY_CONTENT_POOL = {
    pagi: [
        'Pagii semuaa~ Udah pada sarapan belum? Btw kalau di grup ada yang suka lupa jadwal, coba suruh aku aja pake `stevia ingetin @nama kalau tanggal ...` biar nanti aku yang tag pas waktunya 🌸',
        'Pagi guys! Tips singkat hari ini: admin grup nggak usah ribet lagi ngetik kode kalau mau kunci grup bentar, tinggal bilang `stevia tutup grup dan buka lagi 5 menit` aja ✨',
        'Met pagii~ Semangat beraktivitas yaa! Kalau pengen ngobrol santai atau butuh bantuan nyari info, lagu, sampai bikin stiker, langsung panggil aku aja 🌸',
        'Pagii semuanya! Jangan lupa minum air putih dulu biar seger. Oh iya, kalau mau cek tampilan welcome atau goodbye di grup, ketik `stevia cek introcard yang aktif` yaa ✨'
    ],
    malam: [
        'Malem semuaa~ Gimana hari ini, aman kan? Kalau lagi gabut sebelum tidur, boleh banget ajak aku ngobrol atau dengerin lagu pake `.play <judul lagu>` ✨',
        'Malam guys! Biar nggak ada yang lupa acara bareng temen, sekarang aku bisa di-set pengingat sambil tag orangnya lho. Cobain deh di grup kalian 🌸',
        'Met malam~ Udah waktunya rebahan santai nih. Btw yang butuh ganti pesan welcome/goodbye grup, tinggal ketik `stevia setintrocard` atau `stevia setoutrocard` terus reply pesanku yaa ✨',
        'Malem semua! Kalau ada temen yang suka ngilang di grup, isengin aja pakai `stevia tag @nama 1x tiap jam` biar nongol 😆 jangan lupa istirahat cukup yaa!'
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
            prompt: `Buatkan 1 postingan singkat (2-3 kalimat) untuk Saluran WhatsApp kamu di ${slotDesc}. Sebutkan salah satu fitur nyata ini secara natural (pilih 1 saja): tag terjadwal rutin ("stevia tag @nama 1x tiap jam"), pengingat tanggal ("stevia ingetin @nama kalau tanggal 31 malam ..."), tutup/buka grup sementara ("stevia tutup grup dan buka lagi 5 menit"), atau cek/pasang introcard & outrocard ("stevia setintrocard" / "stevia setoutrocard"). Jangan pakai hashtag, jangan kaku, jangan ngaku AI, langsung isi postingannya saja.`,
            system: 'Kamu adalah Stevia, cewek 21 tahun yang ramah, santai, pakai bahasa Indonesia sehari-hari yang natural dan hangat (aku/kamu). Tulis langsung teks postingan saluran WhatsApp tanpa pembuka seperti "Tentu" atau tanda kutip.',
            maxTokens: 160,
            temperature: 0.85,
            keepHistory: false,
            timeoutMs: 25_000
        });
        const clean = String(reply || '').replace(/^["'“”]+|["'“”]+$/g, '').trim();
        if (clean.length >= 25 && clean.length <= 500 && !/\b(AI|chatbot|model bahasa|asisten virtual|LLM)\b/i.test(clean)) {
            return { text: clean, index: fallback.index, usedAi: true };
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
