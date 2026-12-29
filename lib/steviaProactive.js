import fs from 'fs';
import path from 'path';
import { synthesizeVoiceNoteOpus } from './tts.js';
import { maybeSendSteviaMoodSticker } from './steviaExpressive.js';

const CONTACTS_FILE = path.resolve('./database/stevia_private_contacts.json');
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const ACTIVE_WINDOW_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const MIN_GAP_BETWEEN_PROACTIVE_MS = 10 * 60 * 60 * 1000;
const MAX_CONTACTS_STORED = 200;

let proactiveTimer = null;
let proactiveTickRunning = false;

const MORNING_GREETINGS = [
    'Pagi! Udah bangun belum? Jangan lupa sarapan dulu biar nggak lemes ya.',
    'Selamat pagi, semangat ya buat aktivitas hari ini! Jangan lupa minum air putih dulu.',
    'Pagi~ Semalam tidurnya nyenyak nggak? Semoga hari ini lancar semua ya.',
    'Pagi! Aku baru kelar bikin kopi nih. Kamu udah mulai beraktivitas belum?'
];

const EVENING_GREETINGS = [
    'Malem~ Gimana hari ini, capek banget nggak? Jangan lupa istirahat ya.',
    'Malam! Lagi santai atau masih sibuk nih? Jangan begadang kemaleman ya nanti.',
    'Malem~ Tiba-tiba keinget aja, kamu hari ini aman-aman aja kan?',
    'Selamat malam, jangan lupa rehat bentar ya habis seharian beraktivitas.'
];

function loadContactsMap() {
    try {
        if (!fs.existsSync(CONTACTS_FILE)) return {};
        const parsed = JSON.parse(fs.readFileSync(CONTACTS_FILE, 'utf8'));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function saveContactsMap(map) {
    try {
        fs.mkdirSync(path.dirname(CONTACTS_FILE), { recursive: true });
        const entries = Object.entries(map || {});
        if (entries.length > MAX_CONTACTS_STORED) {
            entries.sort((a, b) => (b[1]?.lastUserChatAt || 0) - (a[1]?.lastUserChatAt || 0));
            map = Object.fromEntries(entries.slice(0, MAX_CONTACTS_STORED));
        }
        fs.writeFileSync(CONTACTS_FILE, JSON.stringify(map, null, 2));
    } catch {}
}

export function recordPrivateChatInteraction(chatId = '', name = '') {
    const cleanId = String(chatId || '').trim();
    if (
        !cleanId ||
        cleanId.endsWith('@g.us') ||
        cleanId.endsWith('@newsletter') ||
        cleanId.endsWith('@broadcast') ||
        cleanId === 'status@broadcast' ||
        cleanId === '__ALL_PRIVATE__'
    ) {
        return;
    }
    const map = loadContactsMap();
    const prev = map[cleanId] || {};
    map[cleanId] = {
        ...prev,
        chatId: cleanId,
        name: String(name || prev.name || '').trim().slice(0, 60),
        lastUserChatAt: Date.now()
    };
    saveContactsMap(map);
}

export function getProactiveContactsCount() {
    const map = loadContactsMap();
    const now = Date.now();
    return Object.values(map).filter(c => c?.lastUserChatAt && (now - c.lastUserChatAt) <= ACTIVE_WINDOW_DAYS_MS).length;
}

export function getWibGreetingWindow(nowTs = Date.now()) {
    const wib = new Date(nowTs + WIB_OFFSET_MS);
    const hour = wib.getUTCHours();
    const minute = wib.getUTCMinutes();
    const totalMinutes = hour * 60 + minute;
    const yyyy = wib.getUTCFullYear();
    const mm = String(wib.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(wib.getUTCDate()).padStart(2, '0');
    const dateKey = `${yyyy}-${mm}-${dd}`;

    // Pagi: 07:00 - 09:30 WIB (420..570)
    if (totalMinutes >= 7 * 60 && totalMinutes <= 9 * 60 + 30) {
        return { period: 'pagi', slotKey: `${dateKey}:pagi`, minuteInWindow: totalMinutes - 7 * 60 };
    }
    // Malam: 20:00 - 22:30 WIB (1200..1350)
    if (totalMinutes >= 20 * 60 && totalMinutes <= 22 * 60 + 30) {
        return { period: 'malam', slotKey: `${dateKey}:malam`, minuteInWindow: totalMinutes - 20 * 60 };
    }
    return null;
}

function stableMinuteOffset(chatId = '') {
    let hash = 0;
    for (let i = 0; i < chatId.length; i++) {
        hash = ((hash * 31) + chatId.charCodeAt(i)) >>> 0;
    }
    return hash % 75; // tersebar alami 0..74 menit di awal jendela sapaan
}

function pickGreetingText(period, lastIdx = -1) {
    const pool = period === 'pagi' ? MORNING_GREETINGS : EVENING_GREETINGS;
    const candidates = pool.map((_, i) => i).filter(i => i !== lastIdx);
    const chosenIdx = candidates[Math.floor(Math.random() * candidates.length)] ?? 0;
    return { text: pool[chosenIdx], index: chosenIdx };
}

export async function dispatchProactiveGreetings(sock, {
    getPrivatePrefs,
    isAngryUser = () => false,
    nowTs = Date.now(),
    ignoreMinuteOffset = false
} = {}) {
    if (proactiveTickRunning || !sock || !global.BOT_ACTIVE || !sock.user) return 0;
    const prefs = typeof getPrivatePrefs === 'function' ? getPrivatePrefs() : null;
    if (!prefs || prefs.autoReply === false || prefs.proactiveGreeting === false) return 0;

    const win = getWibGreetingWindow(nowTs);
    if (!win) return 0;

    proactiveTickRunning = true;
    let sentCount = 0;
    try {
        const map = loadContactsMap();
        const eligible = Object.values(map).filter(c => {
            if (!c?.chatId || c.chatId.endsWith('@g.us') || c.chatId.endsWith('@newsletter') || c.chatId.endsWith('@broadcast')) return false;
            if (!c.lastUserChatAt || (nowTs - c.lastUserChatAt) > ACTIVE_WINDOW_DAYS_MS) return false;
            if (c.lastProactiveSlot === win.slotKey) return false;
            if (c.lastProactiveAt && (nowTs - c.lastProactiveAt) < MIN_GAP_BETWEEN_PROACTIVE_MS) return false;
            if (!ignoreMinuteOffset && win.minuteInWindow < stableMinuteOffset(c.chatId)) return false;
            if (isAngryUser(c.chatId)) return false;
            return true;
        });

        if (!eligible.length) return 0;

        for (const contact of eligible.slice(0, 3)) {
            const picked = pickGreetingText(win.period, contact.lastMsgIdx ?? -1);
            try {
                let sentViaVn = false;
                if (prefs.replyMode === 'vn') {
                    try {
                        const vn = await synthesizeVoiceNoteOpus(picked.text, {
                            sid: prefs.speakerId,
                            speed: prefs.speechSpeed,
                            emotion: 'happy',
                            maxChars: 300
                        });
                        await sock.sendMessage(contact.chatId, {
                            audio: vn.buffer,
                            mimetype: vn.mimetype,
                            ptt: true
                        });
                        sentViaVn = true;
                    } catch {}
                }
                if (!sentViaVn) {
                    await sock.sendMessage(contact.chatId, { text: picked.text });
                }

                if (prefs.expressiveMode !== false && Math.random() < 0.4) {
                    await maybeSendSteviaMoodSticker({
                        sock,
                        from: contact.chatId,
                        category: 'sapa',
                        probability: 1,
                        force: true
                    }).catch(() => {});
                }

                map[contact.chatId] = {
                    ...contact,
                    lastProactiveAt: nowTs,
                    lastProactiveSlot: win.slotKey,
                    lastMsgIdx: picked.index
                };
                saveContactsMap(map);
                sentCount += 1;
                console.log(`☀️ Sapaan proaktif (${win.period}) terkirim ke ${contact.chatId}`);
            } catch (err) {
                console.warn(`⚠️ Gagal kirim sapaan proaktif ke ${contact.chatId}:`, err.message);
            }
        }
        return sentCount;
    } finally {
        proactiveTickRunning = false;
    }
}

export function startSteviaProactiveScheduler(sock, opts = {}) {
    if (proactiveTimer) {
        clearInterval(proactiveTimer);
        proactiveTimer = null;
    }
    proactiveTimer = setInterval(() => {
        dispatchProactiveGreetings(sock, opts).catch(() => {});
    }, 120_000);
    if (typeof proactiveTimer.unref === 'function') proactiveTimer.unref();

    const initialTimer = setTimeout(() => {
        dispatchProactiveGreetings(sock, opts).catch(() => {});
    }, 20_000);
    if (typeof initialTimer.unref === 'function') initialTimer.unref();
}
