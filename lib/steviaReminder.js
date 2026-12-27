import fs from 'fs';
import path from 'path';
import { synthesizeVoiceNoteOpus } from './tts.js';

const REMINDERS_FILE = path.join('./database/stevia_reminders.json');
const MAX_ACTIVE_PER_USER = 10;
const MAX_FUTURE_MS = 30 * 24 * 60 * 60 * 1000;
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

let schedulerTimer = null;
let schedulerRunning = false;

function ensureDbDir() {
    if (!fs.existsSync('./database')) {
        fs.mkdirSync('./database', { recursive: true });
    }
}

function loadReminders() {
    try {
        if (!fs.existsSync(REMINDERS_FILE)) return [];
        const parsed = JSON.parse(fs.readFileSync(REMINDERS_FILE, 'utf8'));
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function saveReminders(list) {
    try {
        ensureDbDir();
        fs.writeFileSync(REMINDERS_FILE, JSON.stringify(list, null, 2));
    } catch (err) {
        console.warn('⚠️ Gagal menyimpan stevia_reminders.json:', err.message);
    }
}

function normUser(jid = '') {
    return String(jid || '').split('@')[0].split(':')[0].replace(/[^0-9a-zA-Z_-]/g, '');
}

export function formatWibDateTime(ts) {
    const wib = new Date(ts + WIB_OFFSET_MS);
    const dd = String(wib.getUTCDate()).padStart(2, '0');
    const mm = String(wib.getUTCMonth() + 1).padStart(2, '0');
    const hh = String(wib.getUTCHours()).padStart(2, '0');
    const mi = String(wib.getUTCMinutes()).padStart(2, '0');
    return `${dd}/${mm} ${hh}:${mi} WIB`;
}

function formatDurationShort(ms) {
    const totalSec = Math.max(1, Math.round(ms / 1000));
    if (totalSec < 60) return `${totalSec} detik`;
    const mins = Math.round(totalSec / 60);
    if (mins < 60) return `${mins} menit`;
    const hours = Math.floor(mins / 60);
    const remMins = mins % 60;
    if (hours < 24) return remMins ? `${hours} jam ${remMins} menit` : `${hours} jam`;
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return remHours ? `${days} hari ${remHours} jam` : `${days} hari`;
}

/**
 * Parses natural Indonesian reminders:
 * - "ingetin 30 menit lagi minum obat"
 * - "ingatkan 2 jam lagi rapat"
 * - "alarm 1 menit lagi matiin kompor"
 * - "ingetin jam 7 makan"
 * - "ingetin besok jam 06:30 bangun"
 * - "ingetin nanti malam jam 9 tidur"
 */
export function parseReminderRequest(rawBody = '') {
    const body = String(rawBody || '').trim();
    if (!body) return null;

    const triggerMatch = body.match(/^(?:tolong\s+)?(?:inget(?:in|kan)?|ingat(?:in|kan)?|reminder|alarm|pengingat)\b[\s,:;\-]*(.+)$/is);
    if (!triggerMatch) return null;

    const rest = triggerMatch[1].trim();
    const now = Date.now();

    // 1. Relative: "30 menit lagi minum obat" / "minum obat 30 menit lagi"
    const relLead = rest.match(/^(?:aku\s+)?(?:dalam\s+)?(\d+(?:[.,]\d+)?)\s*(detik|dtk|menit|mnt|jam|hari)(?:\s+lagi)?[\s,:;\-]+(.+)$/i);
    if (relLead) {
        const val = Number(relLead[1].replace(',', '.'));
        const unit = relLead[2].toLowerCase();
        const mult = unit.startsWith('det') || unit === 'dtk' ? 1000
            : unit.startsWith('men') || unit === 'mnt' ? 60_000
            : unit === 'jam' ? 3_600_000
            : 86_400_000;
        const deltaMs = Math.round(val * mult);
        const message = relLead[3].replace(/^(?:untuk|buat|biar|agar)\s+/i, '').trim();
        if (deltaMs >= 5_000 && deltaMs <= MAX_FUTURE_MS && message) {
            return { dueAt: now + deltaMs, message, deltaMs };
        }
    }

    const relTrail = rest.match(/^(.+?)\s+(?:dalam\s+)?(\d+(?:[.,]\d+)?)\s*(detik|dtk|menit|mnt|jam|hari)(?:\s+lagi)?$/i);
    if (relTrail) {
        const val = Number(relTrail[2].replace(',', '.'));
        const unit = relTrail[3].toLowerCase();
        const mult = unit.startsWith('det') || unit === 'dtk' ? 1000
            : unit.startsWith('men') || unit === 'mnt' ? 60_000
            : unit === 'jam' ? 3_600_000
            : 86_400_000;
        const deltaMs = Math.round(val * mult);
        const message = relTrail[1].replace(/^(?:aku\s+)?(?:untuk|buat|biar|agar)\s+/i, '').trim();
        if (deltaMs >= 5_000 && deltaMs <= MAX_FUTURE_MS && message) {
            return { dueAt: now + deltaMs, message, deltaMs };
        }
    }

    // 2. Clock time (WIB): "(besok|lusa|nanti malam|...) jam 07[:30] <pesan>"
    const clockRe = /^(?:aku\s+)?(?:(besok|lusa|nanti\s+pagi|nanti\s+siang|nanti\s+sore|nanti\s+malam|malem\s+ini|malam\s+ini|sore\s+ini|siang\s+ini|pagi\s+ini)\s+)?(?:jam|pukul)\s+(\d{1,2})(?:[:.](\d{2}))?(?:\s*(pagi|siang|sore|malam|malem))?[\s,:;\-]+(.+)$/i;
    const cm = rest.match(clockRe);
    if (cm) {
        const dayHint = String(cm[1] || '').toLowerCase();
        let hour = Number(cm[2]);
        const minute = Number(cm[3] || 0);
        const partHint = String(cm[4] || '').toLowerCase() || dayHint;
        const message = cm[5].replace(/^(?:untuk|buat|biar|agar)\s+/i, '').trim();

        if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && message) {
            if ((/malam|malem/.test(partHint)) && hour >= 1 && hour <= 11) hour += 12;
            else if (/sore/.test(partHint) && hour >= 1 && hour <= 7) hour += 12;
            else if (/siang/.test(partHint) && hour >= 1 && hour <= 4) hour += 12;

            const wibNow = new Date(now + WIB_OFFSET_MS);
            const targetWib = new Date(Date.UTC(
                wibNow.getUTCFullYear(),
                wibNow.getUTCMonth(),
                wibNow.getUTCDate(),
                hour,
                minute,
                0,
                0
            ));

            if (dayHint.includes('besok')) {
                targetWib.setUTCDate(targetWib.getUTCDate() + 1);
            } else if (dayHint.includes('lusa')) {
                targetWib.setUTCDate(targetWib.getUTCDate() + 2);
            } else if (targetWib.getTime() - WIB_OFFSET_MS <= now + 5_000) {
                targetWib.setUTCDate(targetWib.getUTCDate() + 1);
            }

            const dueAt = targetWib.getTime() - WIB_OFFSET_MS;
            const deltaMs = dueAt - now;
            if (deltaMs >= 5_000 && deltaMs <= MAX_FUTURE_MS) {
                return { dueAt, message, deltaMs };
            }
        }
    }

    return null;
}

export function addReminder({ chatId, senderJid, message, dueAt, preferVn = true, speakerId = null, speechSpeed = null }) {
    const userKey = normUser(senderJid);
    const list = loadReminders().filter(r => !r.done);
    const userCount = list.filter(r => r.userKey === userKey).length;
    if (userCount >= MAX_ACTIVE_PER_USER) {
        const err = new Error(`Maksimal ${MAX_ACTIVE_PER_USER} pengingat aktif per orang.`);
        err.code = 'LIMIT_REACHED';
        throw err;
    }

    const item = {
        id: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        chatId,
        senderJid: senderJid || '',
        userKey,
        message: String(message || '').trim().slice(0, 220),
        dueAt: Number(dueAt),
        preferVn: Boolean(preferVn),
        speakerId,
        speechSpeed,
        createdAt: Date.now(),
        done: false
    };
    list.push(item);
    saveReminders(list);
    return {
        ...item,
        whenLabel: formatWibDateTime(item.dueAt),
        inLabel: formatDurationShort(item.dueAt - Date.now())
    };
}

export function listActiveRemindersForUser(chatId, senderJid) {
    const userKey = normUser(senderJid);
    return loadReminders()
        .filter(r => !r.done && r.chatId === chatId && (!userKey || r.userKey === userKey))
        .sort((a, b) => a.dueAt - b.dueAt);
}

export function cancelReminderByIndex(chatId, senderJid, indexOneBased) {
    const active = listActiveRemindersForUser(chatId, senderJid);
    const idx = Number(indexOneBased) - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= active.length) return null;
    const target = active[idx];
    const remaining = loadReminders().filter(r => r.id !== target.id);
    saveReminders(remaining);
    return target;
}

export function formatReminderListText(chatId, senderJid) {
    const active = listActiveRemindersForUser(chatId, senderJid);
    if (!active.length) {
        return `╭──⏰ *PENGINGAT STEVIA* ──⬣\n│ Belum ada pengingat aktif.\n│ Contoh: *stevia ingetin 30 menit lagi minum air*\n│ Atau: *stevia ingetin besok jam 7 berangkat*\n╰⬣`;
    }
    const lines = active.map((r, i) => `│ ${i + 1}. *${r.message}*\n│    🕒 ${formatWibDateTime(r.dueAt)} (${formatDurationShort(r.dueAt - Date.now())} lagi)`);
    return `╭──⏰ *PENGINGAT AKTIF* ──⬣\n${lines.join('\n')}\n│\n│ Hapus: *stevia hapus pengingat 1*\n╰⬣`;
}

async function dispatchDueReminders(sock) {
    if (schedulerRunning || !sock || !global.BOT_ACTIVE) return;
    schedulerRunning = true;
    try {
        const now = Date.now();
        const all = loadReminders();
        const due = all.filter(r => !r.done && r.dueAt <= now);
        if (!due.length) return;

        const remaining = all.filter(r => !due.some(d => d.id === r.id));
        saveReminders(remaining);

        for (const item of due) {
            const isGroup = String(item.chatId || '').endsWith('@g.us');
            const mentionTag = isGroup && item.userKey ? `@${item.userKey} ` : '';
            const mentions = isGroup && item.senderJid ? [item.senderJid] : [];
            const spokenText = `Halo, ini pengingat dari Stevia. Waktunya ${item.message}.`;
            const textMsg = `${mentionTag}⏰ *Pengingat Stevia*\nWaktunya: *${item.message}*`;

            try {
                // Always send concise text reminder so group mention & details are clear
                await sock.sendMessage(item.chatId, {
                    text: textMsg,
                    ...(mentions.length ? { mentions } : {})
                });

                if (item.preferVn) {
                    try {
                        const vn = await synthesizeVoiceNoteOpus(spokenText, {
                            sid: item.speakerId,
                            speed: item.speechSpeed
                        });
                        await sock.sendMessage(item.chatId, {
                            audio: vn.buffer,
                            mimetype: vn.mimetype,
                            ptt: true
                        });
                    } catch (ttsErr) {
                        console.warn('⚠️ Pengingat VN gagal (teks sudah terkirim):', ttsErr.message);
                    }
                }
            } catch (sendErr) {
                console.warn('⚠️ Gagal mengirim pengingat Stevia:', sendErr.message);
            }
        }
    } finally {
        schedulerRunning = false;
    }
}

export function startSteviaReminderScheduler(sock) {
    if (schedulerTimer) {
        clearInterval(schedulerTimer);
        schedulerTimer = null;
    }
    schedulerTimer = setInterval(() => {
        dispatchDueReminders(sock).catch(() => {});
    }, 15_000);
    if (typeof schedulerTimer.unref === 'function') schedulerTimer.unref();
    // Run one immediate check on reconnect for any reminders that came due while restarting
    setTimeout(() => {
        dispatchDueReminders(sock).catch(() => {});
    }, 3_000);
}
