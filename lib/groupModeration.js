import fs from 'fs';
import path from 'path';
import { areJidsSameUser, extractMessageContent } from '@whiskeysockets/baileys';
import { getGroupConfig, updateGroupConfig } from '../moduls/config.js';

const MOD_FILE = path.resolve('./database/group_moderation.json');
const MAX_WARNS_BEFORE_KICK = 3;
const SPAM_WINDOW_MS = 7_500;
const SPAM_MSG_THRESHOLD = 5;
const SPAM_DUP_WINDOW_MS = 10_000;
const SPAM_DUP_THRESHOLD = 3;
const SPAM_ACTION_COOLDOWN_MS = 12_000;
const REPORT_COOLDOWN_MS = 60_000;
const RECENT_JOIN_WATCH_MS = 15 * 60 * 1000;

const BOT_OWNER_NUMBERS = ['6281344195326', '98321163149341'];

// Runtime state
const spamTracker = new Map();        // `${groupId}::${userKey}` -> { msgs: [{ ts, sig }], lastWarnedAt }
const pendingVerifications = new Map(); // `${groupId}::${userKey}` -> { groupId, jid, altJid, code, expiresAt, timer }
const recentJoinMap = new Map();      // `${groupId}::${userKey}` -> timestamp joinedAt
const reportCooldownMap = new Map();  // `${groupId}::${userKey}` -> timestamp
let autoScheduleInterval = null;

function ensureDbDir() {
    const dir = path.dirname(MOD_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function defaultGroupMod() {
    return {
        schedule: {
            enabled: false,
            closeTime: '',
            openTime: '',
            lastCloseDate: '',
            lastOpenDate: ''
        },
        antispam: false,
        antiforward: false,
        verification: {
            enabled: false,
            timeoutMinutes: 5,
            strictLockdown: true
        },
        rules: '',
        notes: {},
        warns: {}
    };
}

function normalizeGroupEntry(raw = {}) {
    return {
        schedule: {
            enabled: Boolean(raw?.schedule?.enabled),
            closeTime: String(raw?.schedule?.closeTime || ''),
            openTime: String(raw?.schedule?.openTime || ''),
            lastCloseDate: String(raw?.schedule?.lastCloseDate || ''),
            lastOpenDate: String(raw?.schedule?.lastOpenDate || '')
        },
        antispam: Boolean(raw?.antispam),
        antiforward: Boolean(raw?.antiforward),
        verification: {
            enabled: Boolean(raw?.verification?.enabled),
            timeoutMinutes: Math.max(1, Math.min(15, Number(raw?.verification?.timeoutMinutes || 5))),
            strictLockdown: raw?.verification?.strictLockdown !== false
        },
        rules: String(raw?.rules || ''),
        notes: raw?.notes && typeof raw.notes === 'object' ? raw.notes : {},
        warns: raw?.warns && typeof raw.warns === 'object' ? raw.warns : {}
    };
}

export function detectOtherBot(msg) {
    const id = String(msg?.key?.id || '');
    const rawMsg = msg?.message || {};
    const content = extractMessageContent(rawMsg) || rawMsg;

    // 1) Explicit WhatsApp bot/API message ID fingerprints
    if (/^BAE5[0-9A-F]{12}$/i.test(id)) return 'Baileys Bot ID (BAE5)';
    if (/^B1EY[0-9A-F]{10,}$/i.test(id)) return 'Bot ID (B1EY)';
    if (/^HSK[0-9A-F]{10,}$/i.test(id)) return 'Bot ID (HSK)';
    if (/^F[0-9A-F]{31}$/i.test(id)) return 'API Bot ID';

    // 2) Bot-only interactive / automated message types
    if (
        rawMsg.botInvokeMessage ||
        content.buttonsMessage ||
        content.templateMessage ||
        content.listMessage ||
        content.interactiveMessage
    ) {
        return 'Pesan Interaktif Bot';
    }

    // 3) 3EB0 ID combined with typical bot menu/box output
    const body = String(
        content.conversation ||
        content.extendedTextMessage?.text ||
        content.imageMessage?.caption ||
        content.videoMessage?.caption ||
        ''
    );
    if (/^3EB0[0-9A-F]{12,}$/i.test(id) && /(╭──|╰──|┃\s|┣\s|\*MENU\*|\*ALLMENU\*)/i.test(body)) {
        return 'Menu Bot Otomatis (3EB0)';
    }

    return null;
}

let cachedModData = null;
let cachedModMtimeMs = -2;

function getModMtimeMs() {
    try {
        return fs.statSync(MOD_FILE).mtimeMs;
    } catch {
        return -1;
    }
}

export function loadGroupModeration() {
    try {
        const mtime = getModMtimeMs();
        if (cachedModData && mtime === cachedModMtimeMs) {
            return cachedModData;
        }
        if (mtime === -1) {
            cachedModData = {};
            cachedModMtimeMs = -1;
            return cachedModData;
        }
        const parsed = JSON.parse(fs.readFileSync(MOD_FILE, 'utf8'));
        cachedModData = parsed && typeof parsed === 'object' ? parsed : {};
        cachedModMtimeMs = mtime;
        return cachedModData;
    } catch {
        return cachedModData || {};
    }
}

export function saveGroupModeration(data) {
    try {
        ensureDbDir();
        fs.writeFileSync(MOD_FILE, JSON.stringify(data, null, 2));
        cachedModData = data && typeof data === 'object' ? data : {};
        cachedModMtimeMs = getModMtimeMs();
    } catch (err) {
        console.warn('⚠️ Gagal menyimpan group_moderation.json:', err.message);
    }
}

export function getGroupModConfig(groupId = '') {
    const db = loadGroupModeration();
    return normalizeGroupEntry(db[groupId]);
}

function updateGroupModConfig(groupId, mutator) {
    const db = loadGroupModeration();
    const current = normalizeGroupEntry(db[groupId]);
    const updated = mutator(current) || current;
    db[groupId] = updated;
    saveGroupModeration(db);
    return updated;
}

export function normalizeUserKey(jid = '') {
    return String(jid || '').split('@')[0].split(':')[0].replace(/[^0-9a-zA-Z_-]/g, '');
}

function formatMentionTag(jid = '') {
    const key = normalizeUserKey(jid);
    return key ? `@${key}` : '@member';
}

function isBotOwner(jid = '', altJid = '') {
    const clean = (v) => String(v || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
    return BOT_OWNER_NUMBERS.includes(clean(jid)) || BOT_OWNER_NUMBERS.includes(clean(altJid));
}

function formatBox(title, lines = []) {
    const body = lines.map(l => l ? `> ${l}` : '>').join('\n');
    return `✨ *${title}*\n${body}`;
}

function getJakartaClock() {
    const now = new Date();
    const dateFmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Jakarta',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(now);
    const timeFmt = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Jakarta',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    }).format(now);
    return { date: dateFmt, hhmm: timeFmt };
}

export function parseClockHHMM(raw = '') {
    const m = String(raw || '').trim().match(/^([01]?\d|2[0-3])[:.]([0-5]\d)$/);
    if (!m) return null;
    const hh = m[1].padStart(2, '0');
    const mm = m[2].padStart(2, '0');
    return `${hh}:${mm}`;
}

function extractContextInfo(unwrappedMsg, msg) {
    for (const src of [unwrappedMsg, msg?.message]) {
        if (!src || typeof src !== 'object') continue;
        for (const val of Object.values(src)) {
            if (val && typeof val === 'object' && val.contextInfo) {
                return val.contextInfo;
            }
        }
    }
    return null;
}

function extractTextFromRawMessage(raw = {}) {
    if (!raw || typeof raw !== 'object') return '';
    const c = extractMessageContent(raw) || raw;
    return String(
        c.conversation ||
        c.extendedTextMessage?.text ||
        c.imageMessage?.caption ||
        c.videoMessage?.caption ||
        c.documentMessage?.caption ||
        ''
    ).replace(/\s+/g, ' ').trim();
}

function resolveTargetUser({ msg, args = [], unwrappedMsg = null }) {
    const ctx = extractContextInfo(unwrappedMsg, msg);
    const mentioned = Array.isArray(ctx?.mentionedJid) ? ctx.mentionedJid : [];
    if (mentioned.length > 0) return mentioned[0];
    if (ctx?.participant) return ctx.participant;
    const rawNum = String(args[0] || '').replace(/[^0-9]/g, '');
    if (rawNum.length >= 8 && rawNum.length <= 16) {
        return `${rawNum.startsWith('0') ? '62' + rawNum.slice(1) : rawNum}@s.whatsapp.net`;
    }
    return '';
}

function getParticipantIds(p = {}) {
    return [p.id, p.lid, p.phoneNumber].filter(Boolean);
}

function isParticipantMatch(p, targets = []) {
    const pids = getParticipantIds(p);
    return targets.filter(Boolean).some(t => pids.some(pid => {
        try {
            return areJidsSameUser(pid, t);
        } catch {
            return normalizeUserKey(pid) && normalizeUserKey(pid) === normalizeUserKey(t);
        }
    }));
}

// ─── 1. JADWAL BUKA-TUTUP GRUP OTOMATIS ───────────────────────────────────────
export function startGroupAutoScheduleScheduler(sock) {
    if (autoScheduleInterval) clearInterval(autoScheduleInterval);

    const tick = async () => {
        if (!sock || !sock.user || global.BOT_ACTIVE === false) return;
        const db = loadGroupModeration();
        const { date, hhmm } = getJakartaClock();

        for (const [groupId, rawCfg] of Object.entries(db)) {
            if (!groupId.endsWith('@g.us')) continue;
            const cfg = normalizeGroupEntry(rawCfg);
            if (!cfg.schedule.enabled) continue;

            if (cfg.schedule.closeTime && cfg.schedule.closeTime === hhmm && cfg.schedule.lastCloseDate !== date) {
                updateGroupModConfig(groupId, (c) => {
                    c.schedule.lastCloseDate = date;
                    return c;
                });
                try {
                    await sock.groupSettingUpdate(groupId, 'announcement');
                    await sock.sendMessage(groupId, {
                        text: formatBox('🔒 GRUP DITUTUP OTOMATIS', [
                            `Waktu tutup harian (${cfg.schedule.closeTime} WIB) sudah tiba.`,
                            'Hanya admin yang bisa mengirim pesan sementara.',
                            cfg.schedule.openTime ? `Grup akan dibuka kembali pukul ${cfg.schedule.openTime} WIB.` : 'Gunakan !opg untuk membuka manual.'
                        ])
                    });
                } catch (err) {
                    console.warn(`⚠️ Gagal auto-close grup ${groupId}:`, err.message);
                }
            }

            if (cfg.schedule.openTime && cfg.schedule.openTime === hhmm && cfg.schedule.lastOpenDate !== date) {
                updateGroupModConfig(groupId, (c) => {
                    c.schedule.lastOpenDate = date;
                    return c;
                });
                try {
                    await sock.groupSettingUpdate(groupId, 'not_announcement');
                    await sock.sendMessage(groupId, {
                        text: formatBox('🔓 GRUP DIBUKA OTOMATIS', [
                            `Selamat beraktivitas! Waktu buka harian (${cfg.schedule.openTime} WIB) aktif.`,
                            'Semua anggota grup sekarang dapat mengirim pesan kembali.'
                        ])
                    });
                } catch (err) {
                    console.warn(`⚠️ Gagal auto-open grup ${groupId}:`, err.message);
                }
            }
        }
    };

    autoScheduleInterval = setInterval(() => {
        tick().catch(err => console.warn('⚠️ Auto-schedule grup tick error:', err.message));
    }, 30_000);
    if (typeof autoScheduleInterval.unref === 'function') autoScheduleInterval.unref();
}

// ─── 2. SISTEM WARN + ANTI-SPAM + ANTI-FORWARD/PROMOSI ────────────────────────
export function addGroupWarn(groupId, targetJid, reason = 'Melanggar aturan grup') {
    const key = normalizeUserKey(targetJid);
    if (!groupId || !key) return { count: 0, kicked: false, reasons: [] };

    let result = { count: 0, kicked: false, reasons: [] };
    updateGroupModConfig(groupId, (cfg) => {
        const entry = cfg.warns[key] || { count: 0, reasons: [], jid: targetJid, updatedAt: 0 };
        entry.count = Number(entry.count || 0) + 1;
        entry.jid = targetJid;
        entry.reasons = [...(Array.isArray(entry.reasons) ? entry.reasons : []), reason].slice(-5);
        entry.updatedAt = Date.now();

        if (entry.count >= MAX_WARNS_BEFORE_KICK) {
            result = { count: entry.count, kicked: true, reasons: entry.reasons };
            delete cfg.warns[key];
        } else {
            cfg.warns[key] = entry;
            result = { count: entry.count, kicked: false, reasons: entry.reasons };
        }
        return cfg;
    });
    return result;
}

export function removeGroupWarn(groupId, targetJid, clearAll = false) {
    const key = normalizeUserKey(targetJid);
    if (!groupId || !key) return { found: false, count: 0 };

    let res = { found: false, count: 0 };
    updateGroupModConfig(groupId, (cfg) => {
        const entry = cfg.warns[key];
        if (!entry || !entry.count) return cfg;
        res.found = true;
        if (clearAll || entry.count <= 1) {
            delete cfg.warns[key];
            res.count = 0;
        } else {
            entry.count -= 1;
            entry.reasons = (entry.reasons || []).slice(0, -1);
            entry.updatedAt = Date.now();
            cfg.warns[key] = entry;
            res.count = entry.count;
        }
        return cfg;
    });
    return res;
}

export function getGroupWarnStatus(groupId, targetJid = '') {
    const cfg = getGroupModConfig(groupId);
    if (targetJid) {
        const key = normalizeUserKey(targetJid);
        return cfg.warns[key] || { count: 0, reasons: [] };
    }
    return cfg.warns;
}

function detectSpamOrForwardViolation({ groupId, sender, unwrappedMsg, msg, text, cfg }) {
    const ctx = extractContextInfo(unwrappedMsg, msg);
    const body = String(text || '').trim();
    const isForwarded = Boolean(ctx?.isForwarded);
    const fwdScore = Number(ctx?.forwardingScore || 0);

    const checkSpam = cfg.antispam || cfg.verification.enabled;
    const checkFwd = cfg.antiforward || cfg.verification.enabled;
    const hasLink = /(?:https?:\/\/\S+|wa\.me\/\S+|t\.me\/\S+|chat\.whatsapp\.com\/\S+|bit\.ly\/\S+)/i.test(body);

    // 0. Member baru (< 15 menit) langsung tebar link saat verifikasi aktif -> suspek rusuh/spammer
    if (cfg.verification.enabled && hasLink && isRecentGroupJoin(groupId, sender, msg?.key?.participantAlt || '')) {
        return {
            type: 'rusuh_newjoin_link',
            reason: 'Anggota baru langsung mengirim tautan/promosi'
        };
    }

    // A. Anti-Forward / Promosi
    if (checkFwd) {
        const hasPromoWords = /\b(?:promo\s+spesial|diskon\s+\d+%|open\s+order|jual\s+akun|top\s*up\s+murah|slot\s+gacor|judi\s+online|bandar\s+togel|daftar\s+sekarang|join\s+grup|open\s*bo|ready\s+stock|jasa\s+followers)\b/i.test(body);
        if (fwdScore >= 5) {
            return { type: 'antiforward', reason: 'Pesan forward massal (diteruskan berkali-kali)' };
        }
        if (isForwarded && (hasLink || hasPromoWords || fwdScore >= 2)) {
            return { type: 'antiforward', reason: 'Pesan forward berbau promosi/link terlarang' };
        }
        if (hasPromoWords && hasLink) {
            return { type: 'antiforward', reason: 'Pesan iklan/promosi disertai tautan' };
        }
    }

    // B. Anti-Spam (Flood / pesan berulang dalam jendela singkat)
    if (checkSpam) {
        const userKey = normalizeUserKey(sender);
        const trackKey = `${groupId}::${userKey}`;
        const now = Date.now();
        const typeKey = unwrappedMsg ? Object.keys(unwrappedMsg)[0] : 'unknown';
        const sig = body ? body.toLowerCase().slice(0, 60) : `[media:${typeKey}]`;

        const state = spamTracker.get(trackKey) || { msgs: [], lastWarnedAt: 0 };
        state.msgs = state.msgs.filter(m => (now - m.ts) <= SPAM_DUP_WINDOW_MS);
        state.msgs.push({ ts: now, sig });
        spamTracker.set(trackKey, state);

        if (spamTracker.size > 600) {
            const oldestKey = spamTracker.keys().next().value;
            if (oldestKey) spamTracker.delete(oldestKey);
        }

        const recentBurstCount = state.msgs.filter(m => (now - m.ts) <= SPAM_WINDOW_MS).length;
        const recentDupCount = state.msgs.filter(m => m.sig === sig).length;

        if (recentBurstCount >= SPAM_MSG_THRESHOLD || recentDupCount >= SPAM_DUP_THRESHOLD) {
            const throttled = (now - state.lastWarnedAt) < SPAM_ACTION_COOLDOWN_MS;
            if (!throttled) {
                state.lastWarnedAt = now;
                state.msgs = [];
                spamTracker.set(trackKey, state);
            }
            return {
                type: 'antispam',
                throttled,
                reason: recentDupCount >= SPAM_DUP_THRESHOLD
                    ? 'Spam pesan/stiker yang sama berulang kali'
                    : 'Spam mengirim banyak pesan beruntun terlalu cepat'
            };
        }
    }

    return null;
}

export async function processGroupModeration({ sock, msg, from, sender, senderAlt = '', isAdmin = false, isBotAdmin = false, unwrappedMsg = null, text = '', metadata = null }) {
    if (!from || !from.endsWith('@g.us') || !sender || msg?.key?.fromMe) return null;
    if (isAdmin || isBotOwner(sender, senderAlt)) return null;

    const botJid = sock?.user?.id;
    const botLid = sock?.user?.lid;
    if ((botJid && areJidsSameUser(sender, botJid)) || (botLid && areJidsSameUser(sender, botLid))) {
        return null;
    }

    const cfg = getGroupModConfig(from);
    if (!cfg.antispam && !cfg.antiforward && !cfg.verification.enabled) return null;

    const violation = detectSpamOrForwardViolation({ groupId: from, sender, unwrappedMsg, msg, text, cfg });
    if (!violation) return null;

    if (isBotAdmin && msg?.key?.id) {
        await sock.sendMessage(from, {
            delete: {
                remoteJid: from,
                fromMe: false,
                id: msg.key.id,
                participant: sender
            }
        }).catch(() => {});
    }

    if (violation.throttled) return 'MOD_DELETED_SILENT';

    const warnRes = addGroupWarn(from, sender, violation.reason);
    const mentionTag = formatMentionTag(sender);

    if (warnRes.kicked && isBotAdmin) {
        try {
            await sock.groupParticipantsUpdate(from, [sender], 'remove');
            await sock.sendMessage(from, {
                text: formatBox('⛔ MEMBER DIKELUARKAN (3/3 WARN)', [
                    `Target: ${mentionTag}`,
                    `Pelanggaran terakhir: ${violation.reason}`,
                    'Batas peringatan 3/3 telah tercapai.'
                ]),
                mentions: [sender]
            });
            return 'MOD_KICKED';
        } catch (err) {
            console.warn('⚠️ Gagal kick pelanggar warn 3/3:', err.message);
        }
    }

    await sock.sendMessage(from, {
        text: formatBox(`⚠️ PERINGATAN (${warnRes.count}/${MAX_WARNS_BEFORE_KICK})`, [
            `Member: ${mentionTag}`,
            `Alasan: ${violation.reason}`,
            `Total Peringatan: ${warnRes.count}/${MAX_WARNS_BEFORE_KICK} (3x otomatis dikeluarkan)`
        ]),
        mentions: [sender]
    }, { quoted: msg });

    // Jika mode Verifikasi (Anti-Bot & Anti-Rusuh) aktif -> minta tukang rusuh verifikasi kode 4 digit!
    if (cfg.verification.enabled && !getPendingVerification(from, sender, senderAlt)) {
        await triggerSuspectVerification({
            sock,
            groupId: from,
            participant: sender,
            participantAlt: senderAlt,
            reason: violation.reason,
            groupMeta: metadata
        });
    }

    return 'MOD_WARNED';
}

// ─── 3. VERIFIKASI KHUSUS SUSPEK BOT / TUKANG RUSUH ───────────────────────────
export function recordRecentGroupJoin(groupId = '', jid = '', altJid = '') {
    if (!groupId || !groupId.endsWith('@g.us')) return;
    const now = Date.now();
    for (const id of [jid, altJid].filter(Boolean)) {
        recentJoinMap.set(`${groupId}::${normalizeUserKey(id)}`, now);
    }
    if (recentJoinMap.size > 1000) {
        for (const [k, ts] of recentJoinMap.entries()) {
            if (now - ts > RECENT_JOIN_WATCH_MS) recentJoinMap.delete(k);
        }
    }
}

export function isRecentGroupJoin(groupId = '', jid = '', altJid = '') {
    const now = Date.now();
    for (const id of [jid, altJid].filter(Boolean)) {
        const ts = recentJoinMap.get(`${groupId}::${normalizeUserKey(id)}`);
        if (ts && (now - ts) <= RECENT_JOIN_WATCH_MS) return true;
    }
    return false;
}
function makePendingVerifKey(groupId = '', userJid = '') {
    return `${groupId}::${normalizeUserKey(userJid)}`;
}

export function getPendingVerification(groupId = '', jid = '', altJid = '') {
    const keys = [jid, altJid].filter(Boolean).map(j => makePendingVerifKey(groupId, j));
    for (const k of keys) {
        const entry = pendingVerifications.get(k);
        if (entry) return { key: k, entry };
    }
    return null;
}

export function clearPendingVerification(groupId = '', jid = '', altJid = '') {
    let cleared = false;
    for (const id of [jid, altJid].filter(Boolean)) {
        const k = makePendingVerifKey(groupId, id);
        const entry = pendingVerifications.get(k);
        if (entry) {
            if (entry.timer) clearTimeout(entry.timer);
            pendingVerifications.delete(k);
            if (entry.altKey) pendingVerifications.delete(entry.altKey);
            cleared = true;
        }
    }
    return cleared;
}

function generateSimpleMathChallenge() {
    const useMultiply = Math.random() < 0.5;
    if (useMultiply) {
        const a = Math.floor(Math.random() * 8) + 2; // 2..9
        const b = Math.floor(Math.random() * 8) + 2; // 2..9
        return { question: `${a} × ${b}`, answer: String(a * b) };
    }
    const a = Math.floor(Math.random() * 14) + 2; // 2..15
    const b = Math.floor(Math.random() * 14) + 2; // 2..15
    return { question: `${a} + ${b}`, answer: String(a + b) };
}

export async function triggerSuspectVerification({ sock, groupId, participant, participantAlt = '', reason = 'Terdeteksi aktivitas mencurigakan / bot', groupMeta = null, force = false }) {
    if (!groupId || !groupId.endsWith('@g.us') || !participant) return false;
    if (isBotOwner(participant, participantAlt)) return false;

    const cfg = getGroupModConfig(groupId);
    if (!force && !cfg.verification.enabled) return false;

    const timeoutMinutes = cfg.verification.timeoutMinutes || 5;
    const challenge = generateSimpleMathChallenge();
    const key = makePendingVerifKey(groupId, participant);
    const altKey = participantAlt ? makePendingVerifKey(groupId, participantAlt) : '';

    clearPendingVerification(groupId, participant, participantAlt);

    const timer = setTimeout(async () => {
        const current = pendingVerifications.get(key);
        if (!current) return;
        pendingVerifications.delete(key);
        if (altKey) pendingVerifications.delete(altKey);

        try {
            const meta = await sock.groupMetadata(groupId).catch(() => groupMeta);
            const parts = meta?.participants || [];
            const botData = parts.find(p => isParticipantMatch(p, [sock?.user?.id, sock?.user?.lid]));
            if (!botData?.admin) return;
            const targetData = parts.find(p => isParticipantMatch(p, [participant, participantAlt]));
            if (!targetData || targetData.admin) return;

            await sock.groupParticipantsUpdate(groupId, [targetData.id || participant], 'remove');
            await sock.sendMessage(groupId, {
                text: formatBox('⛔ VERIFIKASI GAGAL (TIMEOUT)', [
                    `Target: ${formatMentionTag(participant)}`,
                    `Alasan awal: ${reason}`,
                    `Tidak menjawab soal verifikasi dalam ${timeoutMinutes} menit.`,
                    'Anggota otomatis dikeluarkan oleh Verifikasi + Anti-Bot Shield.'
                ]),
                mentions: [participant]
            });
        } catch (err) {
            console.warn(`⚠️ Gagal kick timeout verifikasi di ${groupId}:`, err.message);
        }
    }, timeoutMinutes * 60 * 1000);
    if (typeof timer.unref === 'function') timer.unref();

    const entry = {
        groupId,
        jid: participant,
        altJid: participantAlt,
        altKey,
        question: challenge.question,
        answer: challenge.answer,
        code: challenge.answer,
        reason,
        attempts: 0,
        lastWarnAt: 0,
        expiresAt: Date.now() + timeoutMinutes * 60 * 1000,
        timer
    };
    pendingVerifications.set(key, entry);
    if (altKey) pendingVerifications.set(altKey, entry);

    await sock.sendMessage(groupId, {
        text: formatBox('🛡️ VERIFIKASI ANTI-BOT & RUSUH', [
            `${formatMentionTag(participant)} terdeteksi aktivitas mencurigakan:`,
            `• Indikasi: ${reason}`,
            `• Jawab pertanyaan ini dalam *${timeoutMinutes} menit*: berapa hasil *${challenge.question}* ?`,
            '• Cukup ketik angka jawabannya saja di chat grup.',
            '🔒 Selama belum verifikasi, pesan/media lain otomatis dihapus dan akan di-kick jika gagal.'
        ]),
        mentions: [participant]
    });
    return true;
}

export async function triggerNewMemberVerification(opts) {
    return triggerSuspectVerification(opts);
}

export async function handleVerificationMessage({ sock, msg, from, sender, senderAlt = '', text = '', isBotAdmin = false }) {
    if (!from || !from.endsWith('@g.us') || !sender || msg?.key?.fromMe) return false;
    const found = getPendingVerification(from, sender, senderAlt);
    if (!found) return false;

    const clean = String(text || '').trim();
    const expectedAnswer = String(found.entry.answer ?? found.entry.code ?? '').trim();
    const answerRe = new RegExp(`^(?:jawabannya|jawaban|hasilnya|hasil|itu|angka|nih|=|\\s)*${expectedAnswer}[\\s.!?,]*$`, 'i');
    const matchAnswer = Boolean(expectedAnswer) && (clean === expectedAnswer || answerRe.test(clean));
    if (matchAnswer) {
        clearPendingVerification(from, found.entry.jid, found.entry.altJid || senderAlt);
        await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});
        await sock.sendMessage(from, {
            text: `✅ Verifikasi berhasil! Jawaban kamu (*${expectedAnswer}*) benar. Selamat beraktivitas kembali di grup, ${formatMentionTag(sender)}.`,
            mentions: [sender]
        }, { quoted: msg });
        return 'VERIFIED';
    }

    const cfg = getGroupModConfig(from);
    const botReason = detectOtherBot(msg);
    const hasSuspiciousLink = /(?:https?:\/\/\S+|wa\.me\/\S+|t\.me\/\S+|chat\.whatsapp\.com\/\S+|bit\.ly\/\S+)/i.test(clean);
    const deleteOffendingMsg = async () => {
        if (isBotAdmin && msg?.key?.id) {
            await sock.sendMessage(from, {
                delete: {
                    remoteJid: from,
                    fromMe: false,
                    id: msg.key.id,
                    participant: sender
                }
            }).catch(() => {});
        }
    };

    // Combo Anti-Bot: member belum verifikasi langsung kirim sinyal bot atau link -> hapus & kick instan!
    if (botReason || hasSuspiciousLink) {
        await deleteOffendingMsg();
        clearPendingVerification(from, found.entry.jid, found.entry.altJid || senderAlt);
        if (isBotAdmin) {
            try {
                await sock.groupParticipantsUpdate(from, [sender], 'remove');
                await sock.sendMessage(from, {
                    text: formatBox('🤖 ANTI-BOT SHIELD · PENYUSUP DIKELUARKAN', [
                        `Target: ${formatMentionTag(sender)}`,
                        `Deteksi: ${botReason || 'Mengirim link sebelum verifikasi member baru'}`,
                        'Akun langsung dikeluarkan sebelum sempat menyepam grup.'
                    ]),
                    mentions: [sender]
                });
                return botReason ? 'UNVERIFIED_BOT_KICKED' : 'UNVERIFIED_LINK_KICKED';
            } catch (err) {
                console.warn('⚠️ Gagal kick penyusup belum verifikasi:', err.message);
            }
        }
        return 'UNVERIFIED_BLOCKED';
    }

    // Strict Lockdown: tahan & hapus chat/media apa pun selain kode verifikasi
    if (cfg.verification.strictLockdown !== false) {
        await deleteOffendingMsg();
        found.entry.attempts = Number(found.entry.attempts || 0) + 1;
        const maxAttempts = 3;

        if (found.entry.attempts >= maxAttempts && isBotAdmin) {
            clearPendingVerification(from, found.entry.jid, found.entry.altJid || senderAlt);
            try {
                await sock.groupParticipantsUpdate(from, [sender], 'remove');
                await sock.sendMessage(from, {
                    text: formatBox('⛔ VERIFIKASI GAGAL (SALAH / SPAM)', [
                        `Target: ${formatMentionTag(sender)}`,
                        `Mengirim ${maxAttempts}x jawaban salah atau pesan selain jawaban soal.`,
                        'Dikeluarkan otomatis oleh Verifikasi + Anti-Bot Shield.'
                    ]),
                    mentions: [sender]
                });
                return 'UNVERIFIED_ATTEMPTS_KICKED';
            } catch {}
        }

        const now = Date.now();
        if (found.entry.attempts === 1 || (now - (found.entry.lastWarnAt || 0)) > 10_000) {
            found.entry.lastWarnAt = now;
            await sock.sendMessage(from, {
                text: `⚠️ ${formatMentionTag(sender)} jawab dulu berapa hasil *${found.entry.question}* (ketik angkanya saja) sebelum kirim chat/media lain (${Math.max(0, maxAttempts - found.entry.attempts)} kesempatan tersisa).`,
                mentions: [sender]
            });
        }
        return 'UNVERIFIED_BLOCKED';
    }

    return false;
}

// ─── 4. CATATAN RESMI & AUTO-FAQ GRUP ─────────────────────────────────────────
export function formatGroupRulesText(groupId = '', groupName = 'Grup Ini') {
    const cfg = getGroupModConfig(groupId);
    if (!cfg.rules) {
        return formatBox('📜 ATURAN GRUP', [
            `Belum ada aturan khusus yang diatur untuk *${groupName}*.`,
            'Admin bisa mengaturnya lewat: *!setrules <isi aturan>*'
        ]);
    }
    return `📜 *Aturan Grup ${String(groupName)}*\n${cfg.rules.split(/\r?\n/).map(l => `> ${l}`).join('\n')}`;
}

export function formatGroupNotesText(groupId = '', queryKey = '') {
    const cfg = getGroupModConfig(groupId);
    const notesMap = cfg.notes || {};
    const keys = Object.keys(notesMap);

    if (queryKey) {
        const norm = queryKey.toLowerCase().trim();
        const found = notesMap[norm] || Object.values(notesMap).find(n => n.key.includes(norm) || n.title.toLowerCase().includes(norm));
        if (!found) {
            return formatBox('Catatan Tidak Ditemukan', [
                `Catatan *${queryKey}* belum ada.`,
                'Ketik `!catatan` untuk melihat daftar catatan grup.'
            ]);
        }
        return `📌 *${found.title}*\n${found.content.split(/\r?\n/).map(l => `> ${l}`).join('\n')}`;
    }

    if (!keys.length) {
        return formatBox('Catatan & FAQ Grup', [
            'Belum ada catatan resmi tersimpan di grup ini.',
            'Admin bisa menambah lewat: `!setcatatan <judul>|<isi>`'
        ]);
    }

    const lines = Object.values(notesMap).map((n, i) => `> ${i + 1}. *${n.title}* — \`!catatan ${n.key}\``);
    return `📋 *Catatan & FAQ Grup*\n${lines.join('\n')}\n\n> Baca: \`!catatan <judul>\` · Hapus: \`!delcatatan <judul>\``;
}

export function buildGroupKnowledgePromptHint(groupId = '', promptText = '') {
    if (!groupId || !groupId.endsWith('@g.us')) return '';
    const cfg = getGroupModConfig(groupId);
    const parts = [];
    const lower = String(promptText || '').toLowerCase();

    if (cfg.rules && /(?:aturan|rule|peraturan|tata\s*tertib|dilarang|boleh\s+nggak|boleh\s+ga|syarat)/i.test(lower)) {
        parts.push(`Aturan resmi grup ini:\n${cfg.rules.slice(0, 500)}`);
    }

    const notes = Object.values(cfg.notes || {});
    if (notes.length) {
        const matched = notes.filter(n =>
            lower.includes(n.key) ||
            lower.includes(n.title.toLowerCase()) ||
            n.key.split(/\s+/).some(w => w.length >= 3 && lower.includes(w))
        );
        const toInclude = matched.length ? matched.slice(0, 3) : (/(?:catatan|info|link|jadwal|kas|grup|faq)/i.test(lower) ? notes.slice(0, 4) : []);
        if (toInclude.length) {
            parts.push(
                'Catatan resmi/FAQ grup ini:\n' +
                toInclude.map(n => `- ${n.title}: ${n.content.slice(0, 260)}`).join('\n')
            );
        }
    }

    return parts.join('\n');
}

// ─── 5 (POINT 6). LAPOR MASALAH KE ADMIN ───────────────────────────────────────
export async function handleGroupReport({ sock, msg, from, cmd, args, metadata, unwrappedMsg, sender }) {
    if (!from || !from.endsWith('@g.us')) {
        return sock.sendMessage(from, {
            text: formatBox('❌ KHUSUS GRUP', ['Perintah ini hanya bisa digunakan di dalam grup.'])
        }, { quoted: msg });
    }

    const userKey = normalizeUserKey(sender);
    const cdKey = `${from}::${userKey}`;
    const lastReport = reportCooldownMap.get(cdKey) || 0;
    const now = Date.now();
    if (now - lastReport < REPORT_COOLDOWN_MS) {
        const sisa = Math.ceil((REPORT_COOLDOWN_MS - (now - lastReport)) / 1000);
        return sock.sendMessage(from, {
            text: `⏳ Tunggu *${sisa} detik* lagi sebelum mengirim laporan/tag admin berikutnya.`
        }, { quoted: msg });
    }

    const meta = metadata || await sock.groupMetadata(from).catch(() => null);
    const participants = meta?.participants || [];
    const botJid = sock?.user?.id;
    const botLid = sock?.user?.lid;

    const admins = participants.filter(p =>
        Boolean(p.admin) &&
        !isParticipantMatch(p, [botJid, botLid])
    );
    const adminJids = admins.map(a => a.id).filter(Boolean);
    const ctx = extractContextInfo(unwrappedMsg, msg);
    const quotedSender = ctx?.participant || '';
    const quotedText = ctx?.quotedMessage ? extractTextFromRawMessage(ctx.quotedMessage) : '';
    const reasonText = args.join(' ').trim();

    const mentions = new Set(adminJids);
    if (sender) mentions.add(sender);
    if (quotedSender) mentions.add(quotedSender);

    reportCooldownMap.set(cdKey, now);

    if (cmd === 'tagadmin') {
        const adminTags = adminJids.length ? adminJids.map(j => formatMentionTag(j)).join(' ') : '(Tidak ada admin manusia terdeteksi)';
        const textOut = formatBox('📢 PANGGIL ADMIN GRUP', [
            `Dari: ${formatMentionTag(sender)}`,
            `Pesan: ${reasonText || 'Meminta perhatian admin grup'}`,
            `Admin: ${adminTags}`
        ]);
        return sock.sendMessage(from, { text: textOut, mentions: Array.from(mentions) }, { quoted: msg });
    }

    const adminTags = adminJids.length ? adminJids.map(j => formatMentionTag(j)).join(' ') : '(Tidak ada admin terdeteksi)';
    const lines = [
        `📣 Pelapor  : ${formatMentionTag(sender)}`,
        quotedSender ? `🎯 Terlapor : ${formatMentionTag(quotedSender)}` : null,
        `📝 Laporan  : ${reasonText || (quotedText ? 'Pesan bermasalah (lihat reply)' : 'Meminta tinjauan admin')}`,
        quotedText ? `💬 Pesan    : "${quotedText.slice(0, 140)}"` : null,
        `👮 Admin    : ${adminTags}`
    ].filter(Boolean);

    return sock.sendMessage(from, {
        text: formatBox('🚨 LAPORAN MEMBER GRUP', lines),
        mentions: Array.from(mentions)
    }, { quoted: msg });
}

// ─── ROUTER COMMAND ADMIN & GRUP BARU ─────────────────────────────────────────
export async function handleGroupModerationCommands({
    sock,
    msg,
    from,
    cmd,
    args,
    metadata,
    isGroup,
    isAdmin,
    isBotAdmin,
    unwrappedMsg,
    sender
}) {
    const modCmds = [
        'autoclose', 'autoopen', 'autoschedule',
        'antispam', 'antiforward', 'warn', 'unwarn', 'cekwarn',
        'verifikasi', 'shield', 'setverif', 'lolos',
        'rules', 'aturan', 'setrules', 'catatan', 'notes', 'setcatatan', 'delcatatan', 'hapuscatatan',
        'lapor', 'report', 'tagadmin'
    ];
    if (!modCmds.includes(cmd)) return false;

    if (!isGroup) {
        await sock.sendMessage(from, {
            text: formatBox('❌ KHUSUS GRUP', ['Perintah ini hanya bisa digunakan di dalam grup WhatsApp.'])
        }, { quoted: msg });
        return true;
    }

    // Member-accessible commands: !rules, !catatan, !cekwarn, !lapor, !tagadmin
    if (cmd === 'rules' || cmd === 'aturan') {
        const groupName = metadata?.subject || 'Grup Ini';
        await sock.sendMessage(from, { text: formatGroupRulesText(from, groupName) }, { quoted: msg });
        return true;
    }

    if (cmd === 'catatan' || cmd === 'notes') {
        await sock.sendMessage(from, { text: formatGroupNotesText(from, args.join(' ')) }, { quoted: msg });
        return true;
    }

    if (cmd === 'cekwarn') {
        const target = resolveTargetUser({ msg, args, unwrappedMsg });
        if (target) {
            const st = getGroupWarnStatus(from, target);
            await sock.sendMessage(from, {
                text: formatBox('⚠️ STATUS WARN MEMBER', [
                    `Member: ${formatMentionTag(target)}`,
                    `Jumlah Warn: ${st.count || 0}/${MAX_WARNS_BEFORE_KICK}`,
                    st.reasons?.length ? `Riwayat: ${st.reasons.join(' · ')}` : 'Belum ada riwayat pelanggaran.'
                ]),
                mentions: [target]
            }, { quoted: msg });
            return true;
        }
        const allWarns = getGroupWarnStatus(from);
        const entries = Object.values(allWarns || {});
        if (!entries.length) {
            await sock.sendMessage(from, {
                text: formatBox('⚠️ DAFTAR WARN GRUP', ['Semua member bersih — belum ada warn aktif.'])
            }, { quoted: msg });
            return true;
        }
        const mentions = [];
        const lines = entries.slice(0, 15).map((e, i) => {
            if (e.jid) mentions.push(e.jid);
            return `${i + 1}. ${formatMentionTag(e.jid || '')} — *${e.count}/${MAX_WARNS_BEFORE_KICK}* (${(e.reasons || []).slice(-1)[0] || '-'})`;
        });
        await sock.sendMessage(from, {
            text: formatBox('⚠️ DAFTAR WARN GRUP', lines),
            mentions
        }, { quoted: msg });
        return true;
    }

    if (cmd === 'lapor' || cmd === 'report' || cmd === 'tagadmin') {
        await handleGroupReport({ sock, msg, from, cmd: cmd === 'report' ? 'lapor' : cmd, args, metadata, unwrappedMsg, sender });
        return true;
    }

    // Admin-only commands below
    if (!isAdmin) {
        await sock.sendMessage(from, {
            text: formatBox('❌ KHUSUS ADMIN', ['Perintah ini hanya bisa digunakan oleh *Admin Grup*.'])
        }, { quoted: msg });
        return true;
    }

    // 1. Auto close / open schedule
    if (cmd === 'autoclose' || cmd === 'autoopen') {
        const sub = String(args[0] || '').toLowerCase();
        if (sub === 'off') {
            const updated = updateGroupModConfig(from, (cfg) => {
                if (cmd === 'autoclose') cfg.schedule.closeTime = '';
                else cfg.schedule.openTime = '';
                if (!cfg.schedule.closeTime && !cfg.schedule.openTime) cfg.schedule.enabled = false;
                return cfg;
            });
            await sock.sendMessage(from, {
                text: formatBox('⏰ JADWAL GRUP DIPERBARUI', [
                    `${cmd === 'autoclose' ? 'Jadwal tutup otomatis' : 'Jadwal buka otomatis'} dinonaktifkan.`,
                    `Status Jadwal: ${updated.schedule.enabled ? 'AKTIF ✅' : 'NONAKTIF ❌'}`
                ])
            }, { quoted: msg });
            return true;
        }

        const hhmm = parseClockHHMM(sub);
        if (!hhmm) {
            await sock.sendMessage(from, {
                text: formatBox(`⏰ ${cmd.toUpperCase()}`, [
                    'Format jam tidak valid (gunakan 24 jam WIB).',
                    `Contoh: *!${cmd} ${cmd === 'autoclose' ? '22:00' : '06:00'}*`,
                    `Nonaktifkan: *!${cmd} off*`
                ])
            }, { quoted: msg });
            return true;
        }

        if (!isBotAdmin) {
            await sock.sendMessage(from, {
                text: formatBox('❌ BOT BUKAN ADMIN', ['Jadikan bot *Admin Grup* dulu agar bisa mengunci/membuka grup otomatis.'])
            }, { quoted: msg });
            return true;
        }

        const updated = updateGroupModConfig(from, (cfg) => {
            cfg.schedule.enabled = true;
            if (cmd === 'autoclose') {
                cfg.schedule.closeTime = hhmm;
                cfg.schedule.lastCloseDate = '';
            } else {
                cfg.schedule.openTime = hhmm;
                cfg.schedule.lastOpenDate = '';
            }
            return cfg;
        });
        await sock.sendMessage(from, {
            text: formatBox('✅ JADWAL GRUP DISIMPAN', [
                `Status: AKTIF ✅ (WIB)`,
                `🔒 Tutup Otomatis: ${updated.schedule.closeTime || 'Belum diatur'}`,
                `🔓 Buka Otomatis : ${updated.schedule.openTime || 'Belum diatur'}`
            ])
        }, { quoted: msg });
        return true;
    }

    if (cmd === 'autoschedule') {
        const sub = String(args[0] || '').toLowerCase();
        if (sub === 'off') {
            updateGroupModConfig(from, (cfg) => {
                cfg.schedule.enabled = false;
                return cfg;
            });
            await sock.sendMessage(from, {
                text: formatBox('⏰ JADWAL OTOMATIS GRUP', ['Status: NONAKTIF ❌'])
            }, { quoted: msg });
            return true;
        }
        if (sub === 'on') {
            if (!isBotAdmin) {
                await sock.sendMessage(from, {
                    text: formatBox('❌ BOT BUKAN ADMIN', ['Jadikan bot *Admin Grup* dulu agar jadwal otomatis bisa berjalan.'])
                }, { quoted: msg });
                return true;
            }
            const updated = updateGroupModConfig(from, (cfg) => {
                cfg.schedule.enabled = true;
                return cfg;
            });
            await sock.sendMessage(from, {
                text: formatBox('⏰ JADWAL OTOMATIS GRUP', [
                    'Status: AKTIF ✅',
                    `🔒 Tutup: ${updated.schedule.closeTime || 'Belum diatur (!autoclose HH:MM)'}`,
                    `🔓 Buka : ${updated.schedule.openTime || 'Belum diatur (!autoopen HH:MM)'}`
                ])
            }, { quoted: msg });
            return true;
        }
        const cfg = getGroupModConfig(from);
        await sock.sendMessage(from, {
            text: formatBox('⏰ STATUS JADWAL GRUP', [
                `Status: ${cfg.schedule.enabled ? 'AKTIF ✅' : 'NONAKTIF ❌'}`,
                `🔒 Tutup Otomatis: ${cfg.schedule.closeTime || '-'}`,
                `🔓 Buka Otomatis : ${cfg.schedule.openTime || '-'}`,
                '',
                'Atur: *!autoclose 22:00* · *!autoopen 06:00* · *!autoschedule off*'
            ])
        }, { quoted: msg });
        return true;
    }

    // 2. Anti-spam, Anti-forward, Warn, Unwarn
    if (cmd === 'antispam' || cmd === 'antiforward') {
        const sub = String(args[0] || '').toLowerCase();
        const isSpam = cmd === 'antispam';
        if (sub === 'on' && !isBotAdmin) {
            await sock.sendMessage(from, {
                text: formatBox('❌ BOT BUKAN ADMIN', [`Jadikan bot *Admin Grup* dulu agar *${cmd}* bisa menghapus pesan & memberi sanksi.`])
            }, { quoted: msg });
            return true;
        }
        if (sub === 'status' || sub === 'cek') {
            const cur = Boolean(getGroupModConfig(from)?.[cmd]);
            await sock.sendMessage(from, {
                text: formatBox(isSpam ? '🛡️ Status Anti-Spam' : '🛡️ Status Anti-Forward', [
                    `Status: *${cur ? 'AKTIF ✅' : 'NONAKTIF ❌'}*`
                ])
            }, { quoted: msg });
            return true;
        }
        const updated = updateGroupModConfig(from, (cfg) => {
            if (sub === 'on') cfg[cmd] = true;
            else if (sub === 'off') cfg[cmd] = false;
            else cfg[cmd] = !cfg[cmd];
            return cfg;
        });
        const enabled = updated[cmd];
        await sock.sendMessage(from, {
            text: formatBox(isSpam ? '🛡️ ANTI-SPAM GRUP' : '🛡️ ANTI-FORWARD & PROMOSI', [
                `Status: ${enabled ? 'AKTIF ✅' : 'NONAKTIF ❌'}`,
                isSpam
                    ? 'Spam pesan beruntun/duplikat otomatis dihapus + diberi Warn (3x kick).'
                    : 'Pesan forward massal/iklan promosi otomatis dihapus + diberi Warn (3x kick).'
            ])
        }, { quoted: msg });
        return true;
    }

    if (cmd === 'warn') {
        const target = resolveTargetUser({ msg, args, unwrappedMsg });
        if (!target) {
            await sock.sendMessage(from, {
                text: formatBox('⚠️ FORMAT WARN', ['Tag atau reply pesan member yang ingin diperingatkan.', 'Contoh: *!warn @user spam terus*'])
            }, { quoted: msg });
            return true;
        }
        if (isBotOwner(target)) {
            await sock.sendMessage(from, { text: '❌ Tidak bisa memberi warn ke Owner Bot.' }, { quoted: msg });
            return true;
        }
        const targetParticipant = metadata?.participants?.find(p => isParticipantMatch(p, [target]));
        if (targetParticipant?.admin) {
            await sock.sendMessage(from, { text: '❌ Tidak bisa memberi warn ke sesama Admin Grup.' }, { quoted: msg });
            return true;
        }
        const reasonArgs = args[0]?.startsWith('@') || /^[0-9+]+$/.test(args[0] || '') ? args.slice(1) : args;
        const reason = reasonArgs.join(' ').trim() || 'Peringatan langsung dari Admin';
        const res = addGroupWarn(from, target, reason);
        const tag = formatMentionTag(target);

        if (res.kicked && isBotAdmin) {
            try {
                await sock.groupParticipantsUpdate(from, [target], 'remove');
                await sock.sendMessage(from, {
                    text: formatBox('⛔ MEMBER DIKELUARKAN (3/3 WARN)', [
                        `Target: ${tag}`,
                        `Alasan terakhir: ${reason}`
                    ]),
                    mentions: [target]
                }, { quoted: msg });
                return true;
            } catch {}
        }

        await sock.sendMessage(from, {
            text: formatBox(`⚠️ WARN DIBERIKAN (${res.count}/${MAX_WARNS_BEFORE_KICK})`, [
                `Target: ${tag}`,
                `Alasan: ${reason}`,
                res.kicked ? '⚠️ Batas 3/3 tercapai (jadikan bot admin untuk auto-kick).' : '3x warn otomatis dikeluarkan dari grup.'
            ]),
            mentions: [target]
        }, { quoted: msg });
        return true;
    }

    if (cmd === 'unwarn') {
        const target = resolveTargetUser({ msg, args, unwrappedMsg });
        if (!target) {
            await sock.sendMessage(from, {
                text: formatBox('⚠️ FORMAT UNWARN', ['Tag atau reply member: *!unwarn @user* atau *!unwarn @user all*'])
            }, { quoted: msg });
            return true;
        }
        const clearAll = args.some(a => /^(?:all|semua|reset)$/i.test(a));
        const res = removeGroupWarn(from, target, clearAll);
        await sock.sendMessage(from, {
            text: res.found
                ? `✅ Warn untuk ${formatMentionTag(target)} dikurangi. Sisa warn sekarang: *${res.count}/${MAX_WARNS_BEFORE_KICK}*.`
                : `ℹ️ ${formatMentionTag(target)} tidak punya warn aktif.`,
            mentions: [target]
        }, { quoted: msg });
        return true;
    }

    // 3. Verifikasi Member Baru + Combo Anti-Bot Shield
    if (cmd === 'verifikasi' || cmd === 'shield') {
        const sub = String(args[0] || '').toLowerCase();
        const sub2 = String(args[1] || '').toLowerCase();

        if (sub === 'status' || sub === 'cek') {
            const cur = getGroupModConfig(from);
            const liveCfg = getGroupConfig();
            const antibotActive = Boolean(liveCfg[from]?.antibot);
            await sock.sendMessage(from, {
                text: formatBox('🛡️ Status Shield & Verifikasi', [
                    `Verifikasi: *${cur.verification.enabled ? 'AKTIF ✅' : 'NONAKTIF ❌'}*`,
                    `Strict Lockdown: *${cur.verification.strictLockdown ? 'AKTIF ✅' : 'NONAKTIF ❌'}*`,
                    `Anti-Bot: *${antibotActive ? 'AKTIF ✅' : 'NONAKTIF ❌'}*`,
                    `Batas Waktu: *${cur.verification.timeoutMinutes} menit*`
                ])
            }, { quoted: msg });
            return true;
        }

        if (cmd === 'verifikasi' && sub === 'strict') {
            const enableStrict = sub2 === 'on' ? true : (sub2 === 'off' ? false : null);
            const updated = updateGroupModConfig(from, (cfg) => {
                cfg.verification.strictLockdown = enableStrict !== null ? enableStrict : !cfg.verification.strictLockdown;
                return cfg;
            });
            await sock.sendMessage(from, {
                text: formatBox('🔒 LOCKDOWN BELUM VERIFIKASI', [
                    `Status: ${updated.verification.strictLockdown ? 'AKTIF ✅' : 'NONAKTIF ❌'}`,
                    updated.verification.strictLockdown
                        ? 'Pesan selain jawaban soal verifikasi langsung dihapus (3x salah = kick).'
                        : 'Target tetap bisa chat sambil menunggu batas waktu verifikasi.'
                ])
            }, { quoted: msg });
            return true;
        }

        const isComboCmd = cmd === 'shield' || sub === 'combo';
        const targetEnable = isComboCmd
            ? (sub === 'off' || sub2 === 'off' ? false : (sub === 'on' || sub2 === 'on' ? true : null))
            : (sub === 'on' ? true : (sub === 'off' ? false : null));

        const currentlyOn = getGroupModConfig(from).verification.enabled;
        const nextEnable = targetEnable !== null ? targetEnable : !currentlyOn;

        if (nextEnable && !isBotAdmin) {
            await sock.sendMessage(from, {
                text: formatBox('❌ BOT BUKAN ADMIN', ['Jadikan bot *Admin Grup* dulu agar *Verifikasi + Anti-Bot Shield* bisa menghapus pesan & mengeluarkan penyusup.'])
            }, { quoted: msg });
            return true;
        }

        const updated = updateGroupModConfig(from, (cfg) => {
            cfg.verification.enabled = nextEnable;
            if (nextEnable) cfg.verification.strictLockdown = true;
            return cfg;
        });

        if (nextEnable) {
            updateGroupConfig(from, (entry) => { entry.antibot = true; });
        } else if (cmd === 'shield') {
            updateGroupConfig(from, (entry) => { entry.antibot = false; });
        }

        const antibotActive = Boolean(getGroupConfig()[from]?.antibot);
        await sock.sendMessage(from, {
            text: formatBox('🛡️ VERIFIKASI SUSPEK + ANTI-BOT SHIELD', [
                `Verifikasi Otomatis : ${updated.verification.enabled ? 'AKTIF ✅' : 'NONAKTIF ❌'}`,
                `Strict Lockdown     : ${updated.verification.strictLockdown ? 'AKTIF ✅' : 'NONAKTIF ❌'}`,
                `Anti-Bot Shield     : ${antibotActive ? 'AKTIF ✅' : 'NONAKTIF ❌'}`,
                `Batas Waktu         : ${updated.verification.timeoutMinutes} menit`,
                '',
                'Cara kerja (member normal tidak diganggu):',
                '• Hanya anggota yang terdeteksi ciri bot, spam/rusuh, atau langsung sebar link yang wajib jawab soal pertambahan/perkalian simpel.',
                '• Pesan lain selama belum verifikasi dihapus otomatis; salah 3x / timeout / tetap kirim bot/link langsung di-kick.',
                '• Perintah: *!shield on/off* · *!setverif <menit>* · *!lolos @user*'
            ])
        }, { quoted: msg });
        return true;
    }

    if (cmd === 'setverif') {
        const mins = Number(args[0]);
        if (!Number.isFinite(mins) || mins < 1 || mins > 15) {
            await sock.sendMessage(from, {
                text: formatBox('⏳ ATUR BATAS WAKTU VERIFIKASI', [
                    'Masukkan angka menit antara *1 sampai 15*.',
                    'Contoh: *!setverif 5*'
                ])
            }, { quoted: msg });
            return true;
        }
        updateGroupModConfig(from, (cfg) => {
            cfg.verification.timeoutMinutes = Math.round(mins);
            return cfg;
        });
        await sock.sendMessage(from, {
            text: `✅ Batas waktu verifikasi member baru diatur ke *${Math.round(mins)} menit*.`
        }, { quoted: msg });
        return true;
    }

    if (cmd === 'lolos') {
        const target = resolveTargetUser({ msg, args, unwrappedMsg });
        if (!target) {
            await sock.sendMessage(from, {
                text: 'Tag atau reply member yang ingin diloloskan verifikasinya. Contoh: *!lolos @user*'
            }, { quoted: msg });
            return true;
        }
        const cleared = clearPendingVerification(from, target);
        await sock.sendMessage(from, {
            text: cleared
                ? `✅ ${formatMentionTag(target)} diloloskan manual dari verifikasi oleh Admin.`
                : `ℹ️ ${formatMentionTag(target)} sedang tidak dalam status menunggu verifikasi.`,
            mentions: [target]
        }, { quoted: msg });
        return true;
    }

    // 4. Catatan Resmi & Rules
    if (cmd === 'setrules') {
        const rawText = extractTextFromRawMessage(msg.message || unwrappedMsg || {});
        const stripped = rawText.replace(/^[!.\/#]setrules\b/i, '').trim() || args.join(' ').trim();
        if (!stripped) {
            await sock.sendMessage(from, {
                text: formatBox('📜 FORMAT !SETRULES', [
                    'Contoh:',
                    '*!setrules 1. Dilarang spam\\n2. Jaga sopan santun\\n3. Dilarang promosi*'
                ])
            }, { quoted: msg });
            return true;
        }
        const cleanRules = stripped.replace(/\\n/g, '\n');
        updateGroupModConfig(from, (cfg) => {
            cfg.rules = cleanRules;
            return cfg;
        });
        await sock.sendMessage(from, {
            text: `✅ Aturan resmi grup berhasil disimpan! Member bisa cek via *!rules* atau tanya ke Stevia.\n\n${formatGroupRulesText(from, metadata?.subject || 'Grup Ini')}`
        }, { quoted: msg });
        return true;
    }

    if (cmd === 'setcatatan') {
        const rawText = extractTextFromRawMessage(msg.message || unwrappedMsg || {});
        const stripped = rawText.replace(/^[!.\/#]setcatatan\b/i, '').trim() || args.join(' ').trim();
        const pipeIdx = stripped.indexOf('|');
        if (pipeIdx <= 0) {
            await sock.sendMessage(from, {
                text: formatBox('📌 FORMAT !SETCATATAN', [
                    'Gunakan pemisah tanda | antara judul dan isi:',
                    '*!setcatatan kas|Transfer ke BCA 123456 a.n Bendahara*',
                    '*!setcatatan link|https://drive.google.com/...*'
                ])
            }, { quoted: msg });
            return true;
        }
        const title = stripped.slice(0, pipeIdx).trim().slice(0, 40);
        const content = stripped.slice(pipeIdx + 1).trim().replace(/\\n/g, '\n').slice(0, 800);
        const key = title.toLowerCase();
        if (!key || !content) {
            await sock.sendMessage(from, { text: '❌ Judul dan isi catatan tidak boleh kosong.' }, { quoted: msg });
            return true;
        }
        updateGroupModConfig(from, (cfg) => {
            cfg.notes[key] = {
                key,
                title,
                content,
                updatedAt: Date.now()
            };
            return cfg;
        });
        await sock.sendMessage(from, {
            text: `✅ Catatan *${title}* tersimpan! Member bisa baca dengan *!catatan ${key}* atau tanya Stevia.`
        }, { quoted: msg });
        return true;
    }

    if (cmd === 'delcatatan' || cmd === 'hapuscatatan') {
        const key = args.join(' ').trim().toLowerCase();
        if (!key) {
            await sock.sendMessage(from, { text: 'Contoh: *!delcatatan kas*' }, { quoted: msg });
            return true;
        }
        let deleted = false;
        updateGroupModConfig(from, (cfg) => {
            if (cfg.notes[key]) {
                delete cfg.notes[key];
                deleted = true;
            }
            return cfg;
        });
        await sock.sendMessage(from, {
            text: deleted ? `✅ Catatan *${key}* sudah dihapus.` : `❌ Catatan *${key}* tidak ditemukan.`
        }, { quoted: msg });
        return true;
    }

    return false;
}
