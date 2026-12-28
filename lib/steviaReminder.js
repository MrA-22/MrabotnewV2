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

function resolveClockHourWib(rawHour, rawMinute, partHint = '') {
    let hour = Number(rawHour);
    const minute = Number(rawMinute || 0);
    if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
        return null;
    }
    const hint = String(partHint || '').toLowerCase();
    if (/malam|malem/.test(hint) && hour >= 1 && hour <= 11) hour += 12;
    else if (/sore/.test(hint) && hour >= 1 && hour <= 7) hour += 12;
    else if (/siang/.test(hint) && hour >= 1 && hour <= 4) hour += 12;
    return { hour, minute };
}

function parseRecurringScheduleHint(hintRaw = '') {
    const h = String(hintRaw || '').toLowerCase().trim();
    if (/hari\s*kerja|weekday|senin\s*(?:-|sampai|s\/d)\s*jumat/.test(h)) return 'weekdays';
    if (/akhir\s*pekan|weekend|sabtu\s*(?:&|dan|-|sampai)?\s*minggu/.test(h)) return 'weekends';
    return 'daily';
}

function isAllowedRecurringDay(scheduleType, utcDay) {
    if (scheduleType === 'weekdays') return utcDay >= 1 && utcDay <= 5;
    if (scheduleType === 'weekends') return utcDay === 0 || utcDay === 6;
    return true;
}

export function computeNextRecurringDueAt({ hour, minute, scheduleType = 'daily' }, fromTs = Date.now()) {
    const wibRef = new Date(fromTs + WIB_OFFSET_MS);
    const candidate = new Date(Date.UTC(
        wibRef.getUTCFullYear(),
        wibRef.getUTCMonth(),
        wibRef.getUTCDate(),
        hour,
        minute,
        0,
        0
    ));

    for (let offset = 0; offset < 10; offset++) {
        const probe = new Date(candidate.getTime() + offset * 86_400_000);
        const ts = probe.getTime() - WIB_OFFSET_MS;
        if (ts > fromTs + 5_000 && isAllowedRecurringDay(scheduleType, probe.getUTCDay())) {
            return ts;
        }
    }
    return candidate.getTime() + 86_400_000 - WIB_OFFSET_MS;
}

function formatRecurringLabel(recurring) {
    if (!recurring) return '';
    const hh = String(recurring.hour).padStart(2, '0');
    const mi = String(recurring.minute).padStart(2, '0');
    const typeLabel = recurring.scheduleType === 'weekdays'
        ? 'Hari Kerja'
        : (recurring.scheduleType === 'weekends' ? 'Akhir Pekan' : 'Harian');
    return `Rutin ${typeLabel} · ${hh}:${mi} WIB`;
}

/**
 * Parses natural Indonesian reminders (one-shot & recurring daily/weekday/weekend):
 * - "ingetin 30 menit lagi minum obat"
 * - "tiap jam 8 pagi ingetin kerja"
 * - "ingetin setiap hari jam 21:00 minum vitamin"
 * - "rutin hari kerja jam 07:30 absen kantor"
 * - "ingetin besok jam 06:30 bangun"
 */
export function parseReminderRequest(rawBody = '') {
    const body = String(rawBody || '').trim();
    if (!body) return null;

    const now = Date.now();
    const recFreqRe = '(?:(?:setiap|tiap)(?:\\s+(?:hari(?:\\s+kerja)?|weekday|akhir\\s+pekan|weekend|pagi|siang|sore|malam|malem))?|rutin(?:\\s+(?:harian|hari\\s+kerja|akhir\\s+pekan))?)';

    // 0A. Recurring leading: "tiap jam 8 pagi ingetin kerja" / "setiap hari jam 07:00 ingatkan minum obat"
    const recLeadMatch = body.match(new RegExp(
        `^(?:tolong\\s+)?(${recFreqRe})\\s+(?:jam|pukul)\\s+(\\d{1,2})(?:[:.](\\d{2}))?(?:\\s*(pagi|siang|sore|malam|malem))?[\\s,:;\\-]+(?:(?:untuk|biar|agar)\\s+)?(?:inget(?:in|kan)?|ingat(?:in|kan)?|reminder|alarm(?:in)?|pengingat)?[\\s,:;\\-]*(.+)$`,
        'i'
    ));
    if (recLeadMatch) {
        const freqHint = recLeadMatch[1] || '';
        const clock = resolveClockHourWib(recLeadMatch[2], recLeadMatch[3], recLeadMatch[4] || freqHint);
        const message = String(recLeadMatch[5] || '')
            .replace(/^(?:untuk|buat|biar|agar|aku)\s+/i, '')
            .trim();
        if (clock && message) {
            const scheduleType = parseRecurringScheduleHint(freqHint);
            const recurring = { scheduleType, hour: clock.hour, minute: clock.minute };
            const dueAt = computeNextRecurringDueAt(recurring, now);
            return { dueAt, message, deltaMs: dueAt - now, recurring };
        }
    }

    const triggerMatch = body.match(/^(?:tolong\s+)?(?:inget(?:in|kan)?|ingat(?:in|kan)?|ingat\s+in|ingat\s+kan|reminder|alarm|pengingat)\b[\s,:;\-]*(.+)$/is);
    if (!triggerMatch) return null;

    const rest = triggerMatch[1].trim();

    // 0B. Recurring after trigger: "ingetin tiap hari jam 8 pagi kerja"
    const recAfterMatch = rest.match(new RegExp(
        `^(?:aku\\s+)?(${recFreqRe})\\s+(?:jam|pukul)\\s+(\\d{1,2})(?:[:.](\\d{2}))?(?:\\s*(pagi|siang|sore|malam|malem))?[\\s,:;\\-]+(.+)$`,
        'i'
    ));
    if (recAfterMatch) {
        const freqHint = recAfterMatch[1] || '';
        const clock = resolveClockHourWib(recAfterMatch[2], recAfterMatch[3], recAfterMatch[4] || freqHint);
        const message = String(recAfterMatch[5] || '').replace(/^(?:untuk|buat|biar|agar)\s+/i, '').trim();
        if (clock && message) {
            const scheduleType = parseRecurringScheduleHint(freqHint);
            const recurring = { scheduleType, hour: clock.hour, minute: clock.minute };
            const dueAt = computeNextRecurringDueAt(recurring, now);
            return { dueAt, message, deltaMs: dueAt - now, recurring };
        }
    }

    // 0C. Recurring trailing: "ingetin kerja tiap jam 8 pagi"
    const recTrailMatch = rest.match(new RegExp(
        `^(.+?)\\s+(${recFreqRe})\\s+(?:jam|pukul)\\s+(\\d{1,2})(?:[:.](\\d{2}))?(?:\\s*(pagi|siang|sore|malam|malem))?$`,
        'i'
    ));
    if (recTrailMatch) {
        const freqHint = recTrailMatch[2] || '';
        const clock = resolveClockHourWib(recTrailMatch[3], recTrailMatch[4], recTrailMatch[5] || freqHint);
        const message = String(recTrailMatch[1] || '').replace(/^(?:aku\s+)?(?:untuk|buat|biar|agar)\s+/i, '').trim();
        if (clock && message) {
            const scheduleType = parseRecurringScheduleHint(freqHint);
            const recurring = { scheduleType, hour: clock.hour, minute: clock.minute };
            const dueAt = computeNextRecurringDueAt(recurring, now);
            return { dueAt, message, deltaMs: dueAt - now, recurring };
        }
    }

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
            return { dueAt: now + deltaMs, message, deltaMs, recurring: null };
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
            return { dueAt: now + deltaMs, message, deltaMs, recurring: null };
        }
    }

    // 2B. Absolute Date + Time: "31 malam tahun baru nonton film" or "31 desember jam 20:00 ..."
    const dateMatch = rest.match(/^(\d{1,2})(?:\s+(jan(?:uari)?|feb(?:ruari)?|mar(?:et)?|apr(?:il)?|mei|jun(?:i)?|jul(?:i)?|agu(?:stus)?|sep(?:tember)?|okt(?:ober)?|nov(?:ember)?|des(?:ember)?))?\s+(?:malam|pagi|siang|sore)?\s*(?:jam|pukul)?\s*(\d{1,2})?(?:[:.](\d{2}))?\s*(malam|malem|pagi|siang|sore)?[\s,:;\-]+(.+)$/i);
    if (dateMatch) {
        const dayVal = Number(dateMatch[1]);
        const monthStr = (dateMatch[2] || '').toLowerCase();
        const hourVal = dateMatch[3] !== undefined ? Number(dateMatch[3]) : 19; // default 19:00 if no clock specified
        const minVal = dateMatch[4] !== undefined ? Number(dateMatch[4]) : 0;
        const timePart = (dateMatch[5] || dateMatch[0] || '').toLowerCase();
        const message = String(dateMatch[6] || '').trim();

        if (dayVal >= 1 && dayVal <= 31 && message) {
            const wibNow = new Date(now + WIB_OFFSET_MS);
            let targetYear = wibNow.getUTCFullYear();
            let targetMonth = wibNow.getUTCMonth(); // 0-11

            const monthMap = { jan: 0, feb: 1, mar: 2, apr: 3, mei: 4, jun: 5, jul: 6, agu: 7, sep: 8, okt: 9, nov: 10, des: 11 };
            const mKey = Object.keys(monthMap).find(k => monthStr.startsWith(k));
            if (mKey !== undefined) {
                targetMonth = monthMap[mKey];
            }

            const clock = resolveClockHourWib(hourVal, minVal, timePart);
            const hour = clock ? clock.hour : 19;
            const minute = clock ? clock.minute : 0;

            let targetWib = new Date(Date.UTC(targetYear, targetMonth, dayVal, hour, minute, 0, 0));
            if (targetWib.getTime() - WIB_OFFSET_MS <= now + 5_000) {
                targetWib.setUTCFullYear(targetWib.getUTCFullYear() + 1);
            }

            const dueAt = targetWib.getTime() - WIB_OFFSET_MS;
            const deltaMs = dueAt - now;
            if (deltaMs >= 5_000 && deltaMs <= MAX_FUTURE_MS) {
                return { dueAt, message, deltaMs, recurring: null };
            }
        }
    }

    // 2. Clock time (WIB): "(besok|lusa|nanti malam|...) jam 07[:30] <pesan>"
    const clockRe = /^(?:aku\s+)?(?:(besok|lusa|nanti\s+pagi|nanti\s+siang|nanti\s+sore|nanti\s+malam|malem\s+ini|malam\s+ini|sore\s+ini|siang\s+ini|pagi\s+ini)\s+)?(?:jam|pukul)\s+(\d{1,2})(?:[:.](\d{2}))?(?:\s*(pagi|siang|sore|malam|malem))?[\s,:;\-]+(.+)$/i;
    const cm = rest.match(clockRe);
    if (cm) {
        const dayHint = String(cm[1] || '').toLowerCase();
        const clock = resolveClockHourWib(cm[2], cm[3], String(cm[4] || '').toLowerCase() || dayHint);
        const message = cm[5].replace(/^(?:untuk|buat|biar|agar)\s+/i, '').trim();

        if (clock && message) {
            const wibNow = new Date(now + WIB_OFFSET_MS);
            const targetWib = new Date(Date.UTC(
                wibNow.getUTCFullYear(),
                wibNow.getUTCMonth(),
                wibNow.getUTCDate(),
                clock.hour,
                clock.minute,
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
                return { dueAt, message, deltaMs, recurring: null };
            }
        }
    }

    return null;
}

export function addReminder({ chatId, senderJid, message, dueAt, recurring = null, preferVn = true, speakerId = null, speechSpeed = null, mentionedJids = [] }) {
    const userKey = normUser(senderJid);
    const list = loadReminders().filter(r => !r.done);
    const userCount = list.filter(r => r.userKey === userKey).length;
    if (userCount >= MAX_ACTIVE_PER_USER) {
        const err = new Error(`Maksimal ${MAX_ACTIVE_PER_USER} pengingat aktif per orang.`);
        err.code = 'LIMIT_REACHED';
        throw err;
    }

    const cleanMsg = String(message || '')
        .replace(/@\d{7,16}\b/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 220);

    const item = {
        id: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        chatId,
        senderJid: senderJid || '',
        userKey,
        message: cleanMsg,
        dueAt: Number(dueAt),
        recurring: recurring && Number.isInteger(recurring.hour)
            ? {
                scheduleType: recurring.scheduleType || 'daily',
                hour: recurring.hour,
                minute: Number(recurring.minute || 0)
            }
            : null,
        preferVn: Boolean(preferVn),
        speakerId,
        speechSpeed,
        mentionedJids: Array.isArray(mentionedJids) ? mentionedJids : (senderJid ? [senderJid] : []),
        createdAt: Date.now(),
        done: false
    };
    list.push(item);
    saveReminders(list);
    return {
        ...item,
        whenLabel: formatWibDateTime(item.dueAt),
        inLabel: formatDurationShort(item.dueAt - Date.now()),
        recurringLabel: item.recurring ? formatRecurringLabel(item.recurring) : ''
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
        return `╭──⏰ *PENGINGAT STEVIA* ──⬣\n│ Belum ada pengingat aktif.\n│ Sekali: *stevia ingetin 30 menit lagi minum air*\n│ Rutin: *stevia tiap jam 8 pagi ingetin kerja*\n╰⬣`;
    }
    const lines = active.map((r, i) => {
        const recNote = r.recurring ? `\n│    🔁 ${formatRecurringLabel(r.recurring)}` : '';
        return `│ ${i + 1}. *${r.message}*\n│    🕒 ${formatWibDateTime(r.dueAt)} (${formatDurationShort(r.dueAt - Date.now())} lagi)${recNote}`;
    });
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

        const dueIds = new Set(due.map(d => d.id));
        const nextList = [];
        for (const r of all) {
            if (!dueIds.has(r.id)) {
                nextList.push(r);
                continue;
            }
            if (r.recurring && Number.isInteger(r.recurring.hour)) {
                const nextDueAt = computeNextRecurringDueAt(r.recurring, Math.max(now, r.dueAt) + 61_000);
                nextList.push({ ...r, dueAt: nextDueAt });
            }
        }
        saveReminders(nextList);

        for (const item of due) {
            const isGroup = String(item.chatId || '').endsWith('@g.us');
            const mentionTag = isGroup && item.userKey ? `@${item.userKey} ` : '';
            const mentions = isGroup && item.senderJid ? [item.senderJid] : [];
            const spokenText = item.recurring
                ? `Halo, ini pengingat rutin dari Stevia. Waktunya ${item.message}.`
                : `Halo, ini pengingat dari Stevia. Waktunya ${item.message}.`;
            const recInfo = item.recurring ? `\n🔁 _(${formatRecurringLabel(item.recurring)})_` : '';
            const textMsg = `${mentionTag}⏰ *Pengingat Stevia*\nWaktunya: *${item.message}*${recInfo}`;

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
