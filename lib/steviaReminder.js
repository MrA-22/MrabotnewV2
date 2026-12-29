import fs from 'fs';
import path from 'path';
import { synthesizeVoiceNoteOpus } from './tts.js';

const REMINDERS_FILE = path.join('./database/stevia_reminders.json');
const MAX_ACTIVE_PER_USER = 10;
const MAX_FUTURE_MS = 370 * 24 * 60 * 60 * 1000;
const MIN_INTERVAL_MS = 5 * 60 * 1000;
const MAX_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

const ID_MONTHS = {
    jan: 0, januari: 0,
    feb: 1, februari: 1, pebruari: 1,
    mar: 2, maret: 2,
    apr: 3, april: 3,
    mei: 4,
    jun: 5, juni: 5,
    jul: 6, juli: 6,
    agu: 7, ags: 7, agustus: 7,
    sep: 8, sept: 8, september: 8,
    okt: 9, oktober: 9,
    nov: 10, nop: 10, november: 10,
    des: 11, desember: 11
};
const ID_MONTH_RE_STR = Object.keys(ID_MONTHS).sort((a, b) => b.length - a.length).join('|');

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

function defaultHourForPart(partHint = '') {
    const h = String(partHint || '').toLowerCase();
    if (/pagi/.test(h)) return 8;
    if (/siang/.test(h)) return 12;
    if (/sore/.test(h)) return 16;
    if (/malam|malem/.test(h)) return 19;
    return 9;
}

function daysInUtcMonth(year, monthIdx) {
    return new Date(Date.UTC(year, monthIdx + 1, 0)).getUTCDate();
}

function computeWibDateDueAt({ day, monthIdx = null, year = null, hour = 19, minute = 0 }, fromTs = Date.now()) {
    const dayNum = Number(day);
    if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 31) return null;

    const wibNow = new Date(fromTs + WIB_OFFSET_MS);
    const curYear = wibNow.getUTCFullYear();
    const curMonth = wibNow.getUTCMonth();

    if (monthIdx !== null && monthIdx !== undefined && Number.isInteger(monthIdx)) {
        let targetYear = year && Number.isInteger(Number(year)) ? Number(year) : curYear;
        if (targetYear < 100) targetYear += 2000;
        if (dayNum > daysInUtcMonth(targetYear, monthIdx)) return null;
        let ts = Date.UTC(targetYear, monthIdx, dayNum, hour, minute, 0, 0) - WIB_OFFSET_MS;
        if (!year && ts <= fromTs + 5_000) {
            targetYear += 1;
            if (dayNum > daysInUtcMonth(targetYear, monthIdx)) return null;
            ts = Date.UTC(targetYear, monthIdx, dayNum, hour, minute, 0, 0) - WIB_OFFSET_MS;
        }
        return ts > fromTs + 5_000 ? ts : null;
    }

    // Month omitted (e.g. "tanggal 31 malam"): find nearest upcoming valid month with that day
    for (let addM = 0; addM < 14; addM++) {
        const probe = new Date(Date.UTC(curYear, curMonth + addM, 1));
        const y = probe.getUTCFullYear();
        const m = probe.getUTCMonth();
        if (dayNum > daysInUtcMonth(y, m)) continue;
        const ts = Date.UTC(y, m, dayNum, hour, minute, 0, 0) - WIB_OFFSET_MS;
        if (ts > fromTs + 5_000) return ts;
    }
    return null;
}

function parseUnitMs(unitRaw = '') {
    const u = String(unitRaw || '').toLowerCase();
    if (u.startsWith('det') || u === 'dtk') return 1000;
    if (u.startsWith('men') || u === 'mnt') return 60_000;
    if (u.startsWith('jam')) return 3_600_000;
    if (u.startsWith('har')) return 86_400_000;
    return 0;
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

export function computeNextRecurringDueAt(recurring, fromTs = Date.now()) {
    if (recurring?.scheduleType === 'interval' && Number(recurring.intervalMs) > 0) {
        return fromTs + Number(recurring.intervalMs);
    }
    const { hour, minute, scheduleType = 'daily' } = recurring || {};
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
    if (recurring.scheduleType === 'interval' && Number(recurring.intervalMs) > 0) {
        return `Rutin tiap ${formatDurationShort(Number(recurring.intervalMs))}`;
    }
    const hh = String(recurring.hour).padStart(2, '0');
    const mi = String(recurring.minute).padStart(2, '0');
    const typeLabel = recurring.scheduleType === 'weekdays'
        ? 'Hari Kerja'
        : (recurring.scheduleType === 'weekends' ? 'Akhir Pekan' : 'Harian');
    return `Rutin ${typeLabel} · ${hh}:${mi} WIB`;
}

function cleanReminderMessage(msg = '') {
    return String(msg || '')
        .replace(/^\s*(?:kalau|kalo|bahwa|soal|tentang|untuk|buat|biar|agar|bilang(?:in)?|suruh|ajak|kasih\s+tau|pesen(?:in)?|sampaikan|sampein)\s+/i, '')
        .replace(/^\s*(?:aku|saya|gue|gw)\s+/i, '')
        .replace(/[,;:\-\s]+$/g, '')
        .trim();
}

function extractLeadingTarget(text = '', mentionedJids = []) {
    const clean = String(text || '').trim();
    const firstMention = Array.isArray(mentionedJids) && mentionedJids.length ? mentionedJids[0] : '';

    // Matches "@andika <rest>" or "@62812345 <rest>" or "@98321163149341 <rest>"
    const atMatch = clean.match(/^(?:si\s+)?@([^\s,;:!?]+)\s*([\s\S]*)$/i);
    if (atMatch) {
        const rawTok = String(atMatch[1] || '').trim();
        const isSelf = /^(?:aku|saya|gue|gw)$/i.test(rawTok);
        const isGroupAll = /^(?:semua|all|everyone)$/i.test(rawTok);
        if (!isSelf && !isGroupAll) {
            return {
                targetName: /^\d{6,}$/.test(rawTok) ? '' : rawTok,
                directMentionedJid: firstMention,
                rest: String(atMatch[2] || '').trim()
            };
        }
    }

    // Matches named target without '@' only when directMentionedJid isn't missing or clearly separated with "kalau/tiap/tanggal/tgl/besok/nanti"
    const bareMatch = clean.match(/^(?:si\s+)?([a-zA-Z][a-zA-Z0-9_.]{1,22})\s+(?=(?:kalau|kalo|bahwa|tanggal|tgl|\d{1,2}x\s+(?:tiap|setiap)|(?:tiap|setiap)\s+(?:\d+\s+)?(?:detik|dtk|menit|mnt|jam|hari)|besok|lusa|nanti|\d+(?:[.,]\d+)?\s*(?:detik|dtk|menit|mnt|jam|hari)))([\s\S]+)$/i);
    if (bareMatch) {
        const tok = bareMatch[1].trim();
        if (!/^(?:aku|saya|gue|gw|kita|kami|semua|all|jam|pukul|dalam|nanti|besok|lusa|rutin|tiap|setiap|hari|minggu|pagi|siang|sore|malam|malem|tanggal|tgl)$/i.test(tok)) {
            return {
                targetName: tok,
                directMentionedJid: firstMention,
                rest: String(bareMatch[2] || '').trim()
            };
        }
    }

    return { targetName: '', directMentionedJid: '', rest: clean };
}

/**
 * Parses natural Indonesian reminders & scheduled tags (one-shot, calendar date, daily/weekday/weekend, & interval):
 * - "tag @andika 1x tiap jam"
 * - "tag @andika tiap 30 menit bilang absen"
 * - "ingetin @yusril kalau tanggal 31 malam tahun baru kita nobar"
 * - "ingetin 30 menit lagi minum obat"
 * - "tiap jam 8 pagi ingetin kerja"
 * - "ingetin setiap hari jam 21:00 minum vitamin"
 * - "ingetin besok jam 06:30 bangun"
 */
export function parseReminderRequest(rawBody = '', mentionedJids = []) {
    const body = String(rawBody || '').trim();
    if (!body) return null;

    const now = Date.now();
    const recFreqRe = '(?:(?:setiap|tiap)(?:\\s+(?:hari(?:\\s+kerja)?|weekday|akhir\\s+pekan|weekend|pagi|siang|sore|malam|malem))?|rutin(?:\\s+(?:harian|hari\\s+kerja|akhir\\s+pekan))?)';

    // 0-TAG. Scheduled recurring tag: "tag @andika 1x tiap jam [pesan]" / "tag @andika tiap 2 jam [pesan]" / "mention @andika tiap jam 8 pagi [pesan]"
    const tagSchedMatch = body.match(/^(?:tolong\s+|coba\s+)?(?:tag(?:in|kan)?|mention|panggil(?:in)?|colek(?:in)?)\s+([\s\S]+)$/i);
    if (tagSchedMatch) {
        const tgt = extractLeadingTarget(tagSchedMatch[1], mentionedJids);
        if (tgt.targetName || tgt.directMentionedJid) {
            const after = tgt.rest;
            // Interval pattern: "(1x )?(tiap|setiap) (2 )?(detik|menit|jam|hari) [pesan]"
            const intervalMatch = after.match(/^(?:(\d{1,2})\s*x\s+)?(?:setiap|tiap)\s+(\d+(?:[.,]\d+)?\s*)?(detik|dtk|menit|mnt|jam|hari)(?:\s+sekali)?(?:[\s,:;\-]+([\s\S]+))?$/i);
            if (intervalMatch) {
                const count = Math.max(1, Number(intervalMatch[1] || 1));
                const qty = intervalMatch[2] ? Number(String(intervalMatch[2]).replace(',', '.')) : 1;
                const unitMs = parseUnitMs(intervalMatch[3]);
                const rawInterval = unitMs && Number.isFinite(qty) && qty > 0
                    ? Math.round((qty * unitMs) / count)
                    : 0;
                if (rawInterval >= MIN_INTERVAL_MS && rawInterval <= MAX_INTERVAL_MS) {
                    const tailMsg = cleanReminderMessage(intervalMatch[4] || '');
                    const recurring = { scheduleType: 'interval', intervalMs: rawInterval };
                    return {
                        dueAt: now + rawInterval,
                        message: tailMsg || 'Waktunya absen / cek chat ya!',
                        deltaMs: rawInterval,
                        recurring,
                        targetName: tgt.targetName,
                        directMentionedJid: tgt.directMentionedJid,
                        isTagSchedule: true
                    };
                }
            }
            // Daily clock pattern for tag: "tag @andika tiap [hari] jam 8 pagi [pesan]"
            const dailyTagMatch = after.match(new RegExp(
                `^(${recFreqRe})\\s+(?:jam|pukul)\\s+(\\d{1,2})(?:[:.](\\d{2}))?(?:\\s*(pagi|siang|sore|malam|malem))?(?:[\\s,:;\\-]+([\\s\\S]+))?$`,
                'i'
            ));
            if (dailyTagMatch) {
                const clock = resolveClockHourWib(dailyTagMatch[2], dailyTagMatch[3], dailyTagMatch[4] || dailyTagMatch[1]);
                if (clock) {
                    const scheduleType = parseRecurringScheduleHint(dailyTagMatch[1]);
                    const recurring = { scheduleType, hour: clock.hour, minute: clock.minute };
                    const dueAt = computeNextRecurringDueAt(recurring, now);
                    const tailMsg = cleanReminderMessage(dailyTagMatch[5] || '');
                    return {
                        dueAt,
                        message: tailMsg || 'Waktunya cek chat ya!',
                        deltaMs: dueAt - now,
                        recurring,
                        targetName: tgt.targetName,
                        directMentionedJid: tgt.directMentionedJid,
                        isTagSchedule: true
                    };
                }
            }
        }
    }

    // 0A. Recurring leading: "tiap jam 8 pagi ingetin kerja" / "setiap hari jam 07:00 ingatkan minum obat"
    const recLeadMatch = body.match(new RegExp(
        `^(?:tolong\\s+)?(${recFreqRe})\\s+(?:jam|pukul)\\s+(\\d{1,2})(?:[:.](\\d{2}))?(?:\\s*(pagi|siang|sore|malam|malem))?[\\s,:;\\-]+(?:(?:untuk|biar|agar)\\s+)?(?:inget(?:in|kan)?|ingat(?:in|kan)?|reminder|alarm(?:in)?|pengingat)?[\\s,:;\\-]*(.+)$`,
        'i'
    ));
    if (recLeadMatch) {
        const freqHint = recLeadMatch[1] || '';
        const clock = resolveClockHourWib(recLeadMatch[2], recLeadMatch[3], recLeadMatch[4] || freqHint);
        const message = cleanReminderMessage(recLeadMatch[5] || '');
        if (clock && message) {
            const scheduleType = parseRecurringScheduleHint(freqHint);
            const recurring = { scheduleType, hour: clock.hour, minute: clock.minute };
            const dueAt = computeNextRecurringDueAt(recurring, now);
            return { dueAt, message, deltaMs: dueAt - now, recurring };
        }
    }

    const triggerMatch = body.match(/^(?:tolong\s+)?(?:inget(?:in|kan)?|ingat(?:in|kan)?|reminder|alarm|pengingat)\b[\s,:;\-]*(.+)$/is);
    if (!triggerMatch) return null;

    const rawRest = triggerMatch[1].trim();
    const targetInfo = extractLeadingTarget(rawRest, mentionedJids);
    const hasTarget = Boolean(targetInfo.targetName || targetInfo.directMentionedJid);
    // Strip optional "kalau/kalo/bahwa" right after target so "ingetin @yusril kalau tanggal 31 malam..." parses cleanly
    const rest = (hasTarget ? targetInfo.rest : rawRest).replace(/^(?:kalau|kalo|bahwa|nanti\s+kalau)\s+/i, '').trim();
    const attachTarget = (obj) => hasTarget
        ? { ...obj, targetName: targetInfo.targetName, directMentionedJid: targetInfo.directMentionedJid }
        : obj;

    // 0A-2. Interval recurring after ingetin: "ingetin @andika 1x tiap jam [pesan]" / "ingetin tiap 2 jam minum air"
    const remIntervalMatch = rest.match(/^(?:(\d{1,2})\s*x\s+)?(?:setiap|tiap)\s+(\d+(?:[.,]\d+)?\s*)?(detik|dtk|menit|mnt|jam|hari)(?:\s+sekali)?(?:[\s,:;\-]+([\s\S]+))?$/i);
    if (remIntervalMatch) {
        const count = Math.max(1, Number(remIntervalMatch[1] || 1));
        const qty = remIntervalMatch[2] ? Number(String(remIntervalMatch[2]).replace(',', '.')) : 1;
        const unitMs = parseUnitMs(remIntervalMatch[3]);
        const rawInterval = unitMs && Number.isFinite(qty) && qty > 0
            ? Math.round((qty * unitMs) / count)
            : 0;
        if (rawInterval >= MIN_INTERVAL_MS && rawInterval <= MAX_INTERVAL_MS) {
            const msgBody = cleanReminderMessage(remIntervalMatch[4] || '');
            if (msgBody || hasTarget) {
                const recurring = { scheduleType: 'interval', intervalMs: rawInterval };
                return attachTarget({
                    dueAt: now + rawInterval,
                    message: msgBody || 'Waktunya cek chat ya!',
                    deltaMs: rawInterval,
                    recurring,
                    isTagSchedule: hasTarget
                });
            }
        }
    }

    // 0B. Recurring after trigger: "ingetin tiap hari jam 8 pagi kerja"
    const recAfterMatch = rest.match(new RegExp(
        `^(?:aku\\s+)?(${recFreqRe})\\s+(?:jam|pukul)\\s+(\\d{1,2})(?:[:.](\\d{2}))?(?:\\s*(pagi|siang|sore|malam|malem))?[\\s,:;\\-]+(.+)$`,
        'i'
    ));
    if (recAfterMatch) {
        const freqHint = recAfterMatch[1] || '';
        const clock = resolveClockHourWib(recAfterMatch[2], recAfterMatch[3], recAfterMatch[4] || freqHint);
        const message = cleanReminderMessage(recAfterMatch[5] || '');
        if (clock && message) {
            const scheduleType = parseRecurringScheduleHint(freqHint);
            const recurring = { scheduleType, hour: clock.hour, minute: clock.minute };
            const dueAt = computeNextRecurringDueAt(recurring, now);
            return attachTarget({ dueAt, message, deltaMs: dueAt - now, recurring });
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
        const message = cleanReminderMessage(recTrailMatch[1] || '');
        if (clock && message) {
            const scheduleType = parseRecurringScheduleHint(freqHint);
            const recurring = { scheduleType, hour: clock.hour, minute: clock.minute };
            const dueAt = computeNextRecurringDueAt(recurring, now);
            return attachTarget({ dueAt, message, deltaMs: dueAt - now, recurring });
        }
    }

    // 0D. Calendar date (WIB): "tanggal 31 malam tahun baru kita nobar" / "tgl 31 desember jam 20:00 nobar"
    const dateRe = new RegExp(
        `^(?:pada\\s+|di\\s+)?(?:(?:tanggal|tgl)\\s+(\\d{1,2})(?:\\s+(${ID_MONTH_RE_STR})(?:\\s+(\\d{4}))?)?|(\\d{1,2})\\s+(${ID_MONTH_RE_STR})(?:\\s+(\\d{4}))?)(?:\\s+(pagi|siang|sore|malam|malem))?(?:\\s+(?:jam|pukul)\\s+(\\d{1,2})(?:[:.](\\d{2}))?(?:\\s*(pagi|siang|sore|malam|malem))?)?[\\s,:;\\-]+([\\s\\S]+)$`,
        'i'
    );
    const dm = rest.match(dateRe);
    if (dm) {
        const day = Number(dm[1] || dm[4]);
        const monthWord = String(dm[2] || dm[5] || '').toLowerCase();
        const monthIdx = monthWord && Object.prototype.hasOwnProperty.call(ID_MONTHS, monthWord) ? ID_MONTHS[monthWord] : null;
        const yearRaw = dm[3] || dm[6];
        const partHint = String(dm[10] || dm[7] || '').toLowerCase();
        let clock = null;
        if (dm[8] !== undefined) {
            clock = resolveClockHourWib(dm[8], dm[9], partHint);
        } else {
            clock = { hour: defaultHourForPart(partHint), minute: 0 };
        }
        const message = cleanReminderMessage(dm[11] || '');
        if (clock && message) {
            const dueAt = computeWibDateDueAt({
                day,
                monthIdx,
                year: yearRaw ? Number(yearRaw) : null,
                hour: clock.hour,
                minute: clock.minute
            }, now);
            if (dueAt && (dueAt - now) <= MAX_FUTURE_MS) {
                return attachTarget({ dueAt, message, deltaMs: dueAt - now, recurring: null });
            }
        }
    }

    // 1. Relative: "30 menit lagi minum obat" / "minum obat 30 menit lagi"
    const relLead = rest.match(/^(?:aku\s+)?(?:dalam\s+)?(\d+(?:[.,]\d+)?)\s*(detik|dtk|menit|mnt|jam|hari)(?:\s+lagi)?[\s,:;\-]+(.+)$/i);
    if (relLead) {
        const val = Number(relLead[1].replace(',', '.'));
        const mult = parseUnitMs(relLead[2]);
        const deltaMs = Math.round(val * mult);
        const message = cleanReminderMessage(relLead[3] || '');
        if (deltaMs >= 5_000 && deltaMs <= MAX_FUTURE_MS && message) {
            return attachTarget({ dueAt: now + deltaMs, message, deltaMs, recurring: null });
        }
    }

    const relTrail = rest.match(/^(.+?)\s+(?:dalam\s+)?(\d+(?:[.,]\d+)?)\s*(detik|dtk|menit|mnt|jam|hari)(?:\s+lagi)?$/i);
    if (relTrail) {
        const val = Number(relTrail[2].replace(',', '.'));
        const mult = parseUnitMs(relTrail[3]);
        const deltaMs = Math.round(val * mult);
        const message = cleanReminderMessage(relTrail[1] || '');
        if (deltaMs >= 5_000 && deltaMs <= MAX_FUTURE_MS && message) {
            return attachTarget({ dueAt: now + deltaMs, message, deltaMs, recurring: null });
        }
    }

    // 2. Clock time (WIB): "(besok|lusa|nanti malam|...) jam 07[:30] <pesan>"
    const clockRe = /^(?:aku\s+)?(?:(besok|lusa|nanti\s+pagi|nanti\s+siang|nanti\s+sore|nanti\s+malam|malem\s+ini|malam\s+ini|sore\s+ini|siang\s+ini|pagi\s+ini)\s+)?(?:jam|pukul)\s+(\d{1,2})(?:[:.](\d{2}))?(?:\s*(pagi|siang|sore|malam|malem))?[\s,:;\-]+(.+)$/i;
    const cm = rest.match(clockRe);
    if (cm) {
        const dayHint = String(cm[1] || '').toLowerCase();
        const clock = resolveClockHourWib(cm[2], cm[3], String(cm[4] || '').toLowerCase() || dayHint);
        const message = cleanReminderMessage(cm[5] || '');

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
                return attachTarget({ dueAt, message, deltaMs, recurring: null });
            }
        }
    }

    // 3. Day/part hint without explicit clock hour: "besok malam kita nobar" / "nanti malam kumpul"
    const partDayRe = /^(besok|lusa|nanti)(?:\s+(pagi|siang|sore|malam|malem))?[\s,:;\-]+(.+)$/i;
    const pm = rest.match(partDayRe);
    if (pm) {
        const dayWord = String(pm[1] || '').toLowerCase();
        const partWord = String(pm[2] || '').toLowerCase();
        if (dayWord !== 'nanti' || partWord) {
            const hour = defaultHourForPart(partWord);
            const wibNow = new Date(now + WIB_OFFSET_MS);
            const targetWib = new Date(Date.UTC(
                wibNow.getUTCFullYear(),
                wibNow.getUTCMonth(),
                wibNow.getUTCDate(),
                hour,
                0,
                0,
                0
            ));
            if (dayWord === 'besok') targetWib.setUTCDate(targetWib.getUTCDate() + 1);
            else if (dayWord === 'lusa') targetWib.setUTCDate(targetWib.getUTCDate() + 2);
            else if (targetWib.getTime() - WIB_OFFSET_MS <= now + 5_000) targetWib.setUTCDate(targetWib.getUTCDate() + 1);

            const dueAt = targetWib.getTime() - WIB_OFFSET_MS;
            const message = cleanReminderMessage(pm[3] || '');
            if (message && dueAt > now + 5_000 && (dueAt - now) <= MAX_FUTURE_MS) {
                return attachTarget({ dueAt, message, deltaMs: dueAt - now, recurring: null });
            }
        }
    }

    return null;
}

export function addReminder({
    chatId,
    senderJid,
    targetJid = '',
    targetName = '',
    message,
    dueAt,
    recurring = null,
    preferVn = true,
    speakerId = null,
    speechSpeed = null
}) {
    const userKey = normUser(senderJid);
    const cleanTargetJid = String(targetJid || '').trim();
    const targetUserKey = cleanTargetJid ? normUser(cleanTargetJid) : '';
    const list = loadReminders().filter(r => !r.done);
    const userCount = list.filter(r => r.userKey === userKey).length;
    if (userCount >= MAX_ACTIVE_PER_USER) {
        const err = new Error(`Maksimal ${MAX_ACTIVE_PER_USER} pengingat aktif per orang.`);
        err.code = 'LIMIT_REACHED';
        throw err;
    }

    let storedRecurring = null;
    if (recurring?.scheduleType === 'interval' && Number(recurring.intervalMs) > 0) {
        storedRecurring = {
            scheduleType: 'interval',
            intervalMs: Number(recurring.intervalMs)
        };
    } else if (recurring && Number.isInteger(recurring.hour)) {
        storedRecurring = {
            scheduleType: recurring.scheduleType || 'daily',
            hour: recurring.hour,
            minute: Number(recurring.minute || 0)
        };
    }

    const item = {
        id: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        chatId,
        senderJid: senderJid || '',
        userKey,
        targetJid: cleanTargetJid,
        targetUserKey,
        targetName: String(targetName || '').trim().slice(0, 40),
        message: String(message || '').trim().slice(0, 220),
        dueAt: Number(dueAt),
        recurring: storedRecurring,
        preferVn: storedRecurring?.scheduleType === 'interval' ? false : Boolean(preferVn),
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
        inLabel: formatDurationShort(item.dueAt - Date.now()),
        recurringLabel: item.recurring ? formatRecurringLabel(item.recurring) : ''
    };
}

export function listActiveRemindersForUser(chatId, senderJid) {
    const userKey = normUser(senderJid);
    return loadReminders()
        .filter(r => !r.done && r.chatId === chatId && (!userKey || r.userKey === userKey || r.targetUserKey === userKey))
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
        return [
            '⏰ *Pengingat Stevia*',
            '> Belum ada pengingat aktif.',
            '> `stevia ingetin 30 menit lagi minum air`',
            '> `stevia tiap jam 8 pagi ingetin kerja`',
            '> `stevia tag @user 1x tiap jam`',
            '> `stevia ingetin @user kalau tanggal 31 malam tahun baru kita nobar`'
        ].join('\n');
    }
    const lines = active.map((r, i) => {
        const recNote = r.recurring ? `\n> _${formatRecurringLabel(r.recurring)}_` : '';
        const targetLabel = r.targetUserKey
            ? ` (tag @${r.targetUserKey})`
            : (r.targetName ? ` (untuk ${r.targetName})` : '');
        return `> *${i + 1}.* ${r.message}${targetLabel}\n> ${formatWibDateTime(r.dueAt)} (${formatDurationShort(r.dueAt - Date.now())} lagi)${recNote}`;
    });
    return `⏰ *Pengingat Aktif*\n\n${lines.join('\n\n')}\n\n> Hapus: \`stevia hapus pengingat 1\``;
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
            if (r.recurring?.scheduleType === 'interval' && Number(r.recurring.intervalMs) > 0) {
                nextList.push({ ...r, dueAt: now + Number(r.recurring.intervalMs) });
            } else if (r.recurring && Number.isInteger(r.recurring.hour)) {
                const nextDueAt = computeNextRecurringDueAt(r.recurring, Math.max(now, r.dueAt) + 61_000);
                nextList.push({ ...r, dueAt: nextDueAt });
            }
        }
        saveReminders(nextList);

        for (const item of due) {
            const isGroup = String(item.chatId || '').endsWith('@g.us');
            const mentionJid = item.targetJid || item.senderJid || '';
            const mentionKey = item.targetUserKey || item.userKey || normUser(mentionJid);
            const mentionTag = isGroup && mentionKey ? `@${mentionKey} ` : '';
            const mentions = isGroup && mentionJid ? [mentionJid] : [];
            const isInterval = item.recurring?.scheduleType === 'interval';
            const spokenText = item.recurring
                ? `Halo, ini pengingat rutin dari Stevia. Waktunya ${item.message}.`
                : `Halo, ini pengingat dari Stevia. Waktunya ${item.message}.`;
            const recInfo = item.recurring ? `\n🔁 _(${formatRecurringLabel(item.recurring)})_` : '';
            const textMsg = isInterval
                ? `${mentionTag}⏰ *Tag Otomatis Stevia*\n${item.message}${recInfo}`
                : (item.targetJid
                    ? `${mentionTag}⏰ *Pengingat dari Stevia*\nDiingetin nih: *${item.message}*${recInfo}`
                    : `${mentionTag}⏰ *Pengingat Stevia*\nWaktunya: *${item.message}*${recInfo}`);

            try {
                // Always send concise text reminder so group mention & details are clear
                await sock.sendMessage(item.chatId, {
                    text: textMsg,
                    ...(mentions.length ? { mentions } : {})
                });

                if (item.preferVn && !isInterval) {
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
