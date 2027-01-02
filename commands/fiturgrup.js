import { areJidsSameUser, extractMessageContent } from '@whiskeysockets/baileys';
import {
    getGroupConfig,
    updateGroupConfig,
} from '../moduls/config.js';
import {
    processGroupModeration,
    handleGroupModerationCommands,
    detectOtherBot,
    getGroupModConfig,
    triggerSuspectVerification
} from '../lib/groupModeration.js';
import fs from 'fs';

const BOT_OWNER_IDS = ['6281344195326', '98321163149341'];

function isBotOwnerJid(jid = '', altJid = '') {
    const clean = (v) => String(v || '').replace(/@s\.whatsapp\.net$/, '').replace(/@lid$/, '').replace(/:\d+$/, '').replace(/[^0-9]/g, '');
    return BOT_OWNER_IDS.includes(clean(jid)) || BOT_OWNER_IDS.includes(clean(altJid));
}

const tempGroupSettingTimers = new Map();

function formatTempDuration(secs = 0) {
    const s = Math.max(1, Math.round(Number(secs) || 0));
    if (s < 60) return `${s} detik`;
    const m = Math.floor(s / 60);
    const remS = s % 60;
    if (m < 60) return remS ? `${m} menit ${remS} detik` : `${m} menit`;
    const h = Math.floor(m / 60);
    const remM = m % 60;
    if (h < 24) return remM ? `${h} jam ${remM} menit` : `${h} jam`;
    const d = Math.floor(h / 24);
    const remH = h % 24;
    return remH ? `${d} hari ${remH} jam` : `${d} hari`;
}

function parseCompactDurationArg(args = []) {
    if (!Array.isArray(args) || !args.length) return 0;
    if (args[0] === 'temp' && args[1]) {
        const secs = Number(args[1]);
        return Number.isFinite(secs) && secs >= 5 && secs <= 7 * 86400 ? Math.round(secs) : 0;
    }
    const joined = args.join(' ').trim();
    const m = joined.match(/^(\d+(?:[.,]\d+)?)\s*(s|d|dtk|detik|m|mnt|menit|j|h|jam|hari)$/i);
    if (!m) return 0;
    const val = Number(m[1].replace(',', '.'));
    const u = m[2].toLowerCase();
    const mult = (u === 's' || u === 'dtk' || u.startsWith('det')) ? 1
        : (u === 'm' || u === 'mnt' || u.startsWith('men')) ? 60
        : (u === 'j' || u === 'h' || u.startsWith('jam')) ? 3600
        : 86400;
    const secs = Math.round(val * mult);
    return secs >= 5 && secs <= 7 * 86400 ? secs : 0;
}

const DEFAULT_INTROCARD_PREVIEW = [
    '🌸 *Selamat Datang*',
    '> Halo @user, selamat bergabung di *@group* ✨',
    '> 📅 @tanggal',
    '',
    '> 📋 Perintah bot: `.menu`'
].join('\n');

const DEFAULT_OUTCARD_PREVIEW = [
    '🌙 *Sampai Jumpa*',
    '> Terima kasih pernah gabung, @user',
    '> Dari grup *@group* · @tanggal',
    '',
    '> 📋 Perintah bot: `.menu`'
].join('\n');

const CARD_SESSION_TTL_MS = 10 * 60 * 1000;
const pendingCardSessions = new Map();

function cleanupPendingCardSessions() {
    const now = Date.now();
    for (const [key, session] of pendingCardSessions.entries()) {
        if (!session || session.expiresAt <= now) {
            pendingCardSessions.delete(key);
        }
    }
}

function getCardContextInfo(msg) {
    const raw = msg?.message || {};
    const unwrapped = extractMessageContent(raw) || raw;
    return unwrapped?.extendedTextMessage?.contextInfo
        || unwrapped?.imageMessage?.contextInfo
        || unwrapped?.videoMessage?.contextInfo
        || unwrapped?.documentMessage?.contextInfo
        || raw?.extendedTextMessage?.contextInfo
        || null;
}

function getCardReplyText(msg) {
    const raw = msg?.message || {};
    const unwrapped = extractMessageContent(raw) || raw;
    return String(
        unwrapped?.conversation
        || unwrapped?.extendedTextMessage?.text
        || unwrapped?.imageMessage?.caption
        || unwrapped?.videoMessage?.caption
        || raw?.conversation
        || raw?.extendedTextMessage?.text
        || ''
    ).trim();
}

export async function handlePendingCardReply({ sock, msg, from, isGroup, metadata, isAdmin }) {
    if (!isGroup || !pendingCardSessions.size) return false;
    cleanupPendingCardSessions();

    const ctx = getCardContextInfo(msg);
    const stanzaId = ctx?.stanzaId || '';
    if (!stanzaId) return false;

    const sessionKey = `${from}:${stanzaId}`;
    const session = pendingCardSessions.get(sessionKey);
    if (!session) return false;

    const senderJid = msg?.key?.participant || msg?.participant || msg?.key?.remoteJid || '';
    const senderAlt = msg?.key?.participantAlt || '';
    const isOwner = isBotOwnerJid(senderJid, senderAlt);
    let isSenderAdmin = Boolean(isAdmin);
    if (!isSenderAdmin && !isOwner) {
        try {
            const groupMeta = metadata || await sock.groupMetadata(from);
            isSenderAdmin = Boolean(groupMeta?.participants?.some(p => p.admin && [p.id, p.lid, p.phoneNumber].filter(Boolean).some(pid => areJidsSameUser(pid, senderJid) || (senderAlt && areJidsSameUser(pid, senderAlt)))));
        } catch {}
    }

    if (!isOwner && !isSenderAdmin) {
        await sock.sendMessage(from, {
            text: formatBox('⛔ AKSES DITOLAK', [
                'Hanya *Admin Grup* atau *Owner Bot* yang bisa reply untuk pasang kartu ini ya.'
            ])
        }, { quoted: msg });
        return true;
    }

    const replyText = getCardReplyText(msg);
    if (!replyText) {
        await sock.sendMessage(from, {
            text: 'Kirim teksnya langsung di balasan ini ya (atau reply *batal* buat membatalkan).'
        }, { quoted: msg });
        return true;
    }

    if (/^(?:batal|cancel|gak jadi|ga jadi|ndak jadi)$/i.test(replyText)) {
        pendingCardSessions.delete(sessionKey);
        await sock.sendMessage(from, {
            text: `Oke, pemasangan *${session.type === 'intro' ? 'Introcard' : 'Outrocard'}* dibatalin ya.`
        }, { quoted: msg });
        return true;
    }

    const formattedText = multilineToEscapedNewline(replyText);
    const updatedCfg = updateGroupConfig(from, (entry) => {
        if (session.type === 'intro') {
            entry.introcard = formattedText;
        } else {
            entry.outcard = formattedText;
        }
    });
    pendingCardSessions.delete(sessionKey);

    const label = session.type === 'intro' ? 'Introcard' : 'Outrocard';
    const notifNote = updatedCfg?.notif
        ? ''
        : '\n\n> 💡 Notif grup masih mati, ketik `stevia nyalakan notif` biar kartu ini otomatis muncul.';

    await sock.sendMessage(from, {
        text: formatBox(`✅ ${label} Tersimpan`, [
            `${label} grup ini udah dipasang yaa!`,
            'Placeholder: `@user` · `@group` · `@tanggal`',
            '',
            escapedNewlineToMultiline(formattedText)
        ]) + notifNote
    }, { quoted: msg });
    return true;
}

// Struktur awal
const linkWarnCount = {};
const afkData = {};
const badwords = [
    'anjing', 'kontol', 'babi', 'bangsat', 'tolol', 'goblok',
    'vcs', 'crot', 'full body', 'ngentot', 'memek', 'perek',
    'lonte', 'pepek', 'titit', 'pler', 'coli', 'bokep',
    'jembut', 'bencong', 'ngocok', 'masturbasi',
    'sange', 'sex', 'porno', 'porn', 'nudity', 'nude',
    'bdsm', 'breast', 'boobs', 'pussy', 'desahan',
    'mesum', 'open bo', 'openbo',
    'jilboobs', 'toket', 'bugil', 'payudara', 'pijat plus',
    'genitals', 'cabul', 'esek', 'chat sex', 'bispak', 'bisyar',
    'cibai', 'kimak', 'pecun', 'vagina', 'penis', 'asu',
    'mmk', 'kntl', 'ajg', 'anjg', 'bbi', 'pantek', 'pntk'
];

const MAX_CUSTOM_BADWORDS = 100;

function escapeRegexSafe(str = '') {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseBadwordTokens(args = []) {
    const joined = Array.isArray(args) ? args.join(' ') : String(args || '');
    return [...new Set(
        joined
            .split(/[,;\n|]+|\s+/)
            .map(w => w.trim().toLowerCase().replace(/^["'`]+|["'`]+$/g, ''))
            .filter(w => w.length >= 2 && w.length <= 32)
    )];
}

function getEffectiveBadwords(entry = {}) {
    const custom = Array.isArray(entry?.customBadwords)
        ? [...new Set(entry.customBadwords.map(w => String(w || '').trim().toLowerCase()).filter(Boolean))]
        : [];
    const ignored = new Set(
        Array.isArray(entry?.ignoredBadwords)
            ? entry.ignoredBadwords.map(w => String(w || '').trim().toLowerCase()).filter(Boolean)
            : []
    );
    const activeDefaults = badwords.filter(w => !ignored.has(w.toLowerCase()));
    const all = [...new Set([...activeDefaults, ...custom])];
    return { custom, ignored: [...ignored], activeDefaults, all };
}

const CHAT_COUNT_PATH = './database/chatcount.json';

function loadChatCount() {
    if (!fs.existsSync(CHAT_COUNT_PATH)) return {};
    try {
        const parsed = JSON.parse(fs.readFileSync(CHAT_COUNT_PATH, 'utf8'));
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

let chatCountFlushTimer = null;
let chatCountDirty = false;
let chatCountFlushing = false;

async function flushChatCountToDisk() {
    if (!chatCountDirty || chatCountFlushing) return;
    chatCountFlushing = true;
    chatCountDirty = false;
    try {
        await fs.promises.writeFile(CHAT_COUNT_PATH, JSON.stringify(chatCount));
    } catch (err) {
        chatCountDirty = true;
        console.error('❌ Gagal simpan chatcount:', err?.message || err);
    } finally {
        chatCountFlushing = false;
        if (chatCountDirty && !chatCountFlushTimer) {
            chatCountFlushTimer = setTimeout(() => {
                chatCountFlushTimer = null;
                flushChatCountToDisk().catch(() => {});
            }, 5000);
            if (typeof chatCountFlushTimer.unref === 'function') chatCountFlushTimer.unref();
        }
    }
}

function saveChatCount(data) {
    if (data && data !== chatCount) chatCount = data;
    chatCountDirty = true;
    if (chatCountFlushTimer) return;
    chatCountFlushTimer = setTimeout(() => {
        chatCountFlushTimer = null;
        flushChatCountToDisk().catch(() => {});
    }, 5000);
    if (typeof chatCountFlushTimer.unref === 'function') chatCountFlushTimer.unref();
}

let chatCount = loadChatCount();

const TAG_LIMIT_PATH = './database/taglimit.json';
const TAG_LIMIT_MAX = 5;

function loadTagLimit() {
    if (!fs.existsSync(TAG_LIMIT_PATH)) return {};
    try {
        const parsed = JSON.parse(fs.readFileSync(TAG_LIMIT_PATH, 'utf8'));
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

function saveTagLimit(data) {
    try {
        fs.writeFileSync(TAG_LIMIT_PATH, JSON.stringify(data, null, 2));
    } catch (err) {
        console.error('❌ Gagal simpan taglimit:', err?.message || err);
    }
}

function getTodayKey() {
    const today = new Date();
    return today.toISOString().slice(0, 10); // YYYY-MM-DD
}

function isParticipantAdmin(metadata, jid = '', altJid = '') {
    if (!metadata?.participants?.length) return false;
    return metadata.participants.some(p =>
        Boolean(p.admin) && [p.id, p.lid, p.phoneNumber].filter(Boolean).some(pid =>
            (jid && areJidsSameUser(pid, jid)) || (altJid && areJidsSameUser(pid, altJid))
        )
    );
}

function cleanDisplayId(jid = '') {
    return String(jid || '').split('@')[0].split(':')[0];
}

const groupMetaCache = {};
const groupMetaInFlight = new Map();

const getGroupMetadataSafe = async (sock, jid) => {
    const cached = groupMetaCache[jid];
    if (cached && cached.expiresAt > Date.now()) {
        return cached.data;
    }
    if (groupMetaInFlight.has(jid)) {
        return groupMetaInFlight.get(jid);
    }
    const p = (async () => {
        try {
            const metadata = await Promise.race([
                sock.groupMetadata(jid),
                new Promise((_, reject) => setTimeout(() => reject(new Error('groupMetadata timeout')), 4500))
            ]);
            if (metadata) {
                groupMetaCache[jid] = { data: metadata, expiresAt: Date.now() + 5 * 60 * 1000 };
            }
            return metadata || cached?.data || null;
        } catch (err) {
            console.error(`❌ Gagal ambil metadata untuk ${jid}:`, err.message || err);
            return cached?.data || null;
        } finally {
            groupMetaInFlight.delete(jid);
        }
    })();
    groupMetaInFlight.set(jid, p);
    return p;
};


function multilineToEscapedNewline(text) {
    return text.replace(/\n/g, '\\n');
}

function escapedNewlineToMultiline(text) {
    return text.replace(/\\n/g, '\n');
}

function formatBox(title, lines = []) {
    const body = lines.map(l => l ? `> ${l}` : '>').join('\n');
    return `✨ *${title}*\n${body}`;
}

function onlyAdmin({ sock, from, msg }) {
    return sock.sendMessage(from, {
        text: formatBox('❌ BUKAN ADMIN', [
            'Perintah ini hanya bisa digunakan oleh admin grup.',
            'Jika kamu admin tapi tidak bisa menggunakan perintah, pastikan bot punya izin.'
        ])
    }, { quoted: msg });
}

function onlyGroup({ sock, from, msg }) {
    return sock.sendMessage(from, {
        text: formatBox('❌ KHUSUS GRUP', [
            'Perintah ini hanya bisa digunakan di dalam grup.',
            'Tambahkan bot ke grup terlebih dahulu ya.'
        ])
    }, { quoted: msg });
}
let qcSchedule = {};
try {
    const file = fs.readFileSync('./database/qc.json');
    qcSchedule = JSON.parse(file);
} catch (e) {
    qcSchedule = {};
}

export async function handleGroupFeatures({
    sock,
    msg,
    cmd,
    args,
    metadata,
    isAdmin: isAdminParam,
    isBotAdmin,
    reply
}) {
    const from = msg.key.remoteJid || msg.key.participant
    const sender = msg.key.participant || msg.key.remoteJid;
    const isAdmin = typeof isAdminParam === 'boolean'
        ? isAdminParam
        : Boolean(metadata?.participants?.find(p => p.id === sender || p.lid === sender || p.phoneNumber === sender)?.admin);
    const isGroup = from.endsWith('@g.us');
    const groupMetadata = metadata;
    // ===== HITUNG PESAN MEMBER =====
    if (isGroup && sender && msg.message) {
        const senderId = sender;
        chatCount[from] = chatCount[from] || {};
        chatCount[from][senderId] = (chatCount[from][senderId] || 0) + 1;
        saveChatCount(chatCount);
    }

    let currentGroupCfg = getGroupConfig();
    if (isGroup && !currentGroupCfg[from]) {
        updateGroupConfig(from, (entry) => {
            if (entry.antibot === undefined) entry.antibot = false;
            if (entry.antilink === undefined) entry.antilink = false;
            if (entry.antistatus === undefined) entry.antistatus = false;
            if (entry.badword === undefined) entry.badword = false;
            if (entry.notif === undefined) entry.notif = false;
            if (entry.adzan === undefined) entry.adzan = false;
            if (entry.introcard === undefined) entry.introcard = '';
            if (entry.outcard === undefined) entry.outcard = '';
        });
        currentGroupCfg = getGroupConfig();
    }

    // ╭──💤 MODE AFK ──⬣
    if (['afk'].includes(cmd)) {
        const reason = args.join(' ').trim() || 'Tidak ada alasan';
        afkData[sender] = { time: Date.now(), reason };
        return sock.sendMessage(from, {
            text: formatBox('💤 MODE AFK AKTIF', [
                `User: @${cleanDisplayId(sender)}`,
                `Alasan: ${reason}`,
                'Kirim pesan apa saja untuk menonaktifkan AFK.'
            ]),
            mentions: [sender]
        }, { quoted: msg });
    }

    // Nonaktifkan AFK jika user kembali chat
    if (!msg.key.fromMe && afkData[sender]) {
        const { time, reason } = afkData[sender];
        const elapsed = formatTempDuration((Date.now() - time) / 1000);
        delete afkData[sender];
        await sock.sendMessage(from, {
            text: formatBox('👋 SELAMAT DATANG KEMBALI', [
                `@${cleanDisplayId(sender)} sudah tidak AFK.`,
                `Durasi AFK: *${elapsed}*`,
                `Alasan tadi: ${reason}`
            ]),
            mentions: [sender]
        }, { quoted: msg });
    }

    // Cek jika me-reply atau me-mention user yang sedang AFK
    if (!msg.key.fromMe) {
        const ctxInfo = getCardContextInfo(msg);
        const checkedUsers = new Set();
        if (ctxInfo?.participant) checkedUsers.add(ctxInfo.participant);
        for (const m of (ctxInfo?.mentionedJid || [])) checkedUsers.add(m);
        for (const u of checkedUsers) {
            if (u === sender) continue;
            if (afkData[u]) {
                const { time, reason } = afkData[u];
                const elapsed = formatTempDuration((Date.now() - time) / 1000);
                await sock.sendMessage(from, {
                    text: formatBox('💤 PENGGUNA SEDANG AFK', [
                        `User: @${cleanDisplayId(u)}`,
                        `Alasan: ${reason}`,
                        `Sudah AFK: *${elapsed}*`
                    ]),
                    mentions: [u]
                }, { quoted: msg });
                break;
            }
        }
    }

    // ╭──🤖 ANTIBOT
    if (['antibot'].includes(cmd)) {
        if (!isGroup) {
            return sock.sendMessage(from, {
                text: formatBox('❌ KHUSUS GRUP', ['Perintah antibot hanya bisa digunakan di dalam grup.'])
            }, { quoted: msg });
        }
        if (!isAdmin) return onlyAdmin({ sock, from, msg });

        const option = (args[0] || '').toLowerCase();
        if (option === 'off') {
            updateGroupConfig(from, (entry) => {
                entry.antibot = false;
            });
            return sock.sendMessage(from, {
                text: formatBox('🤖 ANTIBOT', ['Status: NONAKTIF ❌'])
            }, { quoted: msg });
        }

        if (option === 'status' || option === 'cek') {
            const cur = getGroupConfig()[from]?.antibot ? 'AKTIF ✅' : 'NONAKTIF ❌';
            return sock.sendMessage(from, {
                text: formatBox('🤖 Status Antibot', [`Status: *${cur}*`])
            }, { quoted: msg });
        }

        if (!isBotAdmin) {
            return sock.sendMessage(from, {
                text: formatBox('❌ BOT BUKAN ADMIN', [
                    'Jadikan bot sebagai *Admin Grup* terlebih dahulu untuk mengaktifkan fitur *Anti-Bot*!'
                ])
            }, { quoted: msg });
        }

        const updatedEntry = updateGroupConfig(from, (entry) => {
            entry.antibot = option === 'on' ? true : !entry.antibot;
        });
        const status = updatedEntry.antibot ? 'AKTIF ✅' : 'NONAKTIF ❌';
        return sock.sendMessage(from, {
            text: formatBox('🤖 ANTIBOT', [
                `Status: ${status}`,
                'Bot lain yang mengirim pesan di grup ini akan otomatis di-kick.',
                '💡 Tips: Aktifkan *!verifikasi on* atau *!shield on* untuk combo verifikasi member baru + anti-bot.'
            ])
        }, { quoted: msg });
    }

    // ╭──🛡️ DETEKSI & KICK BOT LAIN OTOMATIS
    if (isGroup && getGroupConfig()[from]?.antibot && isBotAdmin && !msg.key.fromMe) {
        const senderAlt = msg.key.participantAlt || '';
        const isSelfBot = (sock.user?.id && areJidsSameUser(sender, sock.user.id))
            || (sock.user?.lid && areJidsSameUser(sender, sock.user.lid));
        const isOwner = isBotOwnerJid(sender, senderAlt);

        if (!isSelfBot && !isAdmin && !isOwner) {
            const botReason = detectOtherBot(msg);
            if (botReason) {
                try {
                    await sock.sendMessage(from, {
                        delete: {
                            remoteJid: from,
                            fromMe: false,
                            id: msg.key.id,
                            participant: sender
                        }
                    }).catch(() => {});

                    const modCfg = getGroupModConfig(from);
                    if (modCfg.verification.enabled) {
                        await triggerSuspectVerification({
                            sock,
                            groupId: from,
                            participant: sender,
                            participantAlt: senderAlt,
                            reason: `Terdeteksi ciri Bot (${botReason})`,
                            groupMeta: groupMetadata
                        });
                        return 'MOD_WARNED';
                    }

                    await sock.groupParticipantsUpdate(from, [sender], 'remove');

                    await sock.sendMessage(from, {
                        text: formatBox('🤖 ANTI-BOT AKTIF', [
                            `Bot lain terdeteksi & langsung dikeluarkan!`,
                            `Target: @${sender.split('@')[0].split(':')[0]}`,
                            `Deteksi: ${botReason}`
                        ]),
                        mentions: [sender]
                    });
                    return 'ANTIBOT_KICKED';
                } catch (err) {
                    console.error('❌ Gagal kick bot lain:', err.message);
                }
            }
        }
    }

    // Fungsi bantu untuk ambil teks dari semua jenis pesan (termasuk wrapper & senderKeyDistributionMessage)
    const getBody = (m) => {
        const raw = m?.message || {};
        const c = extractMessageContent(raw) || raw;
        return String(
            c?.conversation ||
            c?.extendedTextMessage?.text ||
            c?.imageMessage?.caption ||
            c?.videoMessage?.caption ||
            c?.documentMessage?.caption ||
            raw?.conversation ||
            raw?.extendedTextMessage?.text ||
            ''
        );
    };

    // ╭──🛡️ ANTI-SPAM, ANTI-FORWARD/PROMOSI & SISTEM WARN
    if (isGroup && !msg.key.fromMe) {
        const rawUnwrapped = extractMessageContent(msg.message) || msg.message;
        const modAction = await processGroupModeration({
            sock,
            msg,
            from,
            sender,
            senderAlt: msg.key.participantAlt || '',
            isAdmin,
            isBotAdmin,
            unwrappedMsg: rawUnwrapped,
            text: getBody(msg),
            metadata: groupMetadata
        });
        if (modAction) return modAction;
    }

    // ╭──⚙️ COMMAND GRUP LANJUTAN (Jadwal Otomatis, Warn, Verifikasi, Rules/Catatan, Lapor)
    if (cmd) {
        const rawUnwrapped = extractMessageContent(msg.message) || msg.message;
        const handledModCmd = await handleGroupModerationCommands({
            sock,
            msg,
            from,
            cmd,
            args,
            metadata,
            isGroup,
            isAdmin,
            isBotAdmin,
            unwrappedMsg: rawUnwrapped,
            sender
        });
        if (handledModCmd) return 'MOD_HANDLED';
    }

    if (cmd === 'antilink') {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        if (!isAdmin) return onlyAdmin({ sock, from, msg });

        const option = (args[0] || '').toLowerCase();

        if (option === 'on') {
            let inviteCode = '';
            try {
                inviteCode = await sock.groupInviteCode(from);
            } catch (err) {
                console.error("❌ Gagal ambil invite code:", err.message);
            }
            updateGroupConfig(from, (entry) => {
                entry.antilink = true;
                entry.inviteCode = inviteCode;
            });
            return sock.sendMessage(from, {
                react: {
                    text: '✅',
                    key: msg.key
                }
            });
        } else if (option === 'off') {
            updateGroupConfig(from, (entry) => {
                entry.antilink = false;
                delete entry.inviteCode;
            });
            return sock.sendMessage(from, {
                react: {
                    text: '❌',
                    key: msg.key
                }
            });
        } else if (!option || option === 'status' || option === 'cek') {
            const status = getGroupConfig()[from]?.antilink ? 'AKTIF ✅' : 'NONAKTIF ❌';
            return sock.sendMessage(from, {
                text: formatBox('🔗 Status Antilink', [
                    `Status: *${status}*`,
                    'Fitur akan otomatis hapus link yang tidak diizinkan.'
                ])
            }, { quoted: msg });
        } else {
            return sock.sendMessage(from, {
                text: formatBox('ℹ️ FORMAT SALAH', [
                    'Gunakan:',
                    '!antilink on',
                    '!antilink off',
                    '!antilink      → Cek status'
                ])
            }, { quoted: msg });
        }
    }

    if (isGroup && isBotAdmin && !msg.key.fromMe && getGroupConfig()[from]?.antilink) {
        const body = getBody(msg).trim().toLowerCase();
        const allowedPrefixes = ['.media', '!media', '!ceklink', '.ceklink'];
        const isAllowedCmd = allowedPrefixes.some(prefix => body.startsWith(prefix + ' '));

        if (!isAllowedCmd && body) {
            const regex = new RegExp(
                [
                    /\b(?:https?:\/\/)?(?:www\.)?(?:[a-z0-9-]+\.)?[a-z0-9-]+\.(?:com|id|net|org|info|xyz|me|co|app|shop|site|link|gg|biz|tv|live|store|pro|page|click|blog|agency|studio|social|media|cloud|online|services|today|news|host|wiki|vip|asia)(\/[^\s]*)?/i.source,
                    /wa\.me\/\d+/i.source,
                    /chat\.whatsapp\.com\/[a-zA-Z0-9]+/i.source,
                    /t\.me\/[a-zA-Z0-9]+/i.source,
                    /bit\.ly\/[a-zA-Z0-9]+/i.source,
                    /linktr\.ee\/[a-zA-Z0-9]+/i.source,
                    /instagram\.com\/[a-zA-Z0-9._]+/i.source,
                    /facebook\.com\/[a-zA-Z0-9._]+/i.source,
                    /youtube\.com\/[a-zA-Z0-9._/?=&-]+/i.source,
                    /youtu\.be\/[a-zA-Z0-9._]+/i.source,
                    /x\.com\/[a-zA-Z0-9._]+/i.source,
                    /twitter\.com\/[a-zA-Z0-9._]+/i.source,
                    /telegram\.me\/[a-zA-Z0-9]+/i.source,
                    /discord\.gg\/[a-zA-Z0-9]+/i.source,
                    /discord\.com\/invite\/[a-zA-Z0-9]+/i.source,
                    /tiktok\.com\/[a-zA-Z0-9./?=_-]+/i.source,
                    /shopee\.[a-z]+\/[a-zA-Z0-9]+/i.source,
                    /tokopedia\.com\/[a-zA-Z0-9._]+/i.source,
                    /gojek\.com|grab\.com|ovo\.id|dana\.id|linkaja\.id/i.source
                ].join('|'),
                'gi'
            );

            const found = body.match(regex);
            if (found && found.length > 0 && !body.includes('izin min')) {
                const ownCode = getGroupConfig()[from]?.inviteCode || '';
                const isGroupLink = found.some(link => ownCode && link.includes(ownCode));
                const senderId = msg.key.participant || msg.key.remoteJid;
                const senderAlt = msg.key.participantAlt || '';
                const isFromAdmin = isAdmin || isParticipantAdmin(groupMetadata, senderId, senderAlt);
                const isOwner = isBotOwnerJid(senderId, senderAlt);

                if (!isGroupLink && !isFromAdmin && !isOwner) {
                    try {
                        await sock.sendMessage(from, {
                            delete: {
                                remoteJid: from,
                                fromMe: false,
                                id: msg.key.id,
                                participant: senderId
                            }
                        });
                    } catch {}

                    const key = `${from}_${senderId}`;
                    linkWarnCount[key] = (linkWarnCount[key] || 0) + 1;
                    const warn = linkWarnCount[key];

                    if (warn < 3) {
                        await sock.sendMessage(from, {
                            text: formatBox('⚠️ PELANGGARAN LINK', [
                                `@${cleanDisplayId(senderId)} mengirim link tanpa izin.`,
                                `Ketik \`izin min <link>\` jika perlu share link.`,
                                `Peringatan: *${warn}/3* (3x akan dikeluarkan)`
                            ]),
                            mentions: [senderId]
                        });
                    } else {
                        await sock.sendMessage(from, {
                            text: formatBox('⛔ DIKELUARKAN DARI GRUP', [
                                `@${cleanDisplayId(senderId)} dikeluarkan karena 3x mengirim link tanpa izin.`
                            ]),
                            mentions: [senderId]
                        });
                        try {
                            await sock.groupParticipantsUpdate(from, [senderId], 'remove');
                        } catch {}
                        linkWarnCount[key] = 0;
                    }
                    return 'MOD_DELETED_SILENT';
                }
            }
        }
    }

    if (cmd === 'listpesan') {
        if (!isGroup) return onlyGroup({ sock, from, msg });

        const data = chatCount[from] || {};
        const meta = groupMetadata || await getGroupMetadataSafe(sock, from);
        if (!meta) return;

        const participants = meta.participants || [];
        const result = participants.map(p => {
            const keys = [p.id, p.lid, p.phoneNumber].filter(Boolean);
            const count = keys.reduce((sum, k) => sum + (Number(data[k]) || 0), 0);
            return { id: p.id, count };
        });

        result.sort((a, b) => b.count - a.count);
        const top = result.slice(0, 15);
        const totalAll = Object.values(data).reduce((a, b) => a + (Number(b) || 0), 0);
        const medals = ['🥇', '🥈', '🥉'];

        const lines = top.map((u, i) => {
            const badge = medals[i] || `${i + 1}.`;
            return `${badge} @${cleanDisplayId(u.id)} · *${u.count.toLocaleString('id-ID')} pesan*`;
        });
        lines.push('');
        lines.push(`Total semua pesan: *${totalAll.toLocaleString('id-ID')}*`);

        return sock.sendMessage(from, {
            text: formatBox('📊 MEMBER PALING AKTIF', lines),
            mentions: top.map(u => u.id)
        }, { quoted: msg });
    }

    if (cmd === 'totalpesan') {
        if (!isGroup) return onlyGroup({ sock, from, msg });

        const data = chatCount[from] || {};
        const total = Object.values(data).reduce((a, b) => a + (Number(b) || 0), 0);
        const activeMembers = Object.values(data).filter(v => Number(v) > 0).length;

        return sock.sendMessage(from, {
            text: formatBox('📊 STATISTIK PESAN GRUP', [
                `Total pesan tercatat: *${total.toLocaleString('id-ID')} pesan*`,
                `Member aktif: *${activeMembers} orang*`,
                'Lihat peringkat: `!listpesan`'
            ])
        }, { quoted: msg });
    }

    // ╭──🗑 DELETE
    if (['delete', 'del'].includes(cmd)) {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        if (!isAdmin) return onlyAdmin({ sock, from, msg });
        if (!isBotAdmin) {
            return sock.sendMessage(from, {
                text: formatBox('🤖 BOT BUKAN ADMIN', [
                    'Jadikan bot sebagai admin grup dulu untuk menghapus pesan member.'
                ])
            }, { quoted: msg });
        }
        const ctxInfo = getCardContextInfo(msg);
        const key = ctxInfo?.stanzaId;
        const participant = ctxInfo?.participant;
        if (!key) {
            return sock.sendMessage(from, {
                text: formatBox('🗑️ HAPUS PESAN', [
                    'Reply pesan yang ingin dihapus lalu ketik `!del`.'
                ])
            }, { quoted: msg });
        }
        try {
            await sock.sendMessage(from, {
                delete: { remoteJid: from, fromMe: false, id: key, participant: participant || undefined }
            });
        } catch {
            return sock.sendMessage(from, {
                text: formatBox('❌ GAGAL HAPUS', ['Pesan tidak dapat dihapus.'])
            }, { quoted: msg });
        }
        return 'MOD_HANDLED';
    }

    // ╭──🔒 clg / opg (mendukung durasi sementara: "!clg 5m" / "stevia tutup grup dan buka lagi 5 menit")
    if (['clg', 'opg'].includes(cmd)) {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        if (!isAdmin) return onlyAdmin({ sock, from, msg });

        if (!isBotAdmin) {
            return sock.sendMessage(from, {
                text: formatBox('🤖 BOT BUKAN ADMIN', [
                    'Bot tidak bisa menjalankan perintah ini.',
                    'Pastikan bot sudah dijadikan admin grup.'
                ])
            }, { quoted: msg });
        }

        const prevTimer = tempGroupSettingTimers.get(from);
        if (prevTimer) {
            clearTimeout(prevTimer);
            tempGroupSettingTimers.delete(from);
        }

        const tempSecs = parseCompactDurationArg(args);
        const setting = cmd === 'clg' ? 'announcement' : 'not_announcement';
        const revertSetting = cmd === 'clg' ? 'not_announcement' : 'announcement';
        await sock.groupSettingUpdate(from, setting);

        if (tempSecs > 0) {
            const durLabel = formatTempDuration(tempSecs);
            const revertLabel = cmd === 'clg'
                ? 'Grup otomatis dibuka kembali untuk semua anggota.'
                : 'Grup otomatis ditutup kembali (hanya admin).';
            const timer = setTimeout(async () => {
                tempGroupSettingTimers.delete(from);
                try {
                    await sock.groupSettingUpdate(from, revertSetting);
                    await sock.sendMessage(from, {
                        text: formatBox('🔧 STATUS GRUP', [revertLabel])
                    });
                } catch (err) {
                    console.warn('⚠️ Gagal auto revert status grup:', err?.message || err);
                }
            }, tempSecs * 1000);
            if (typeof timer.unref === 'function') timer.unref();
            tempGroupSettingTimers.set(from, timer);

            const actionText = cmd === 'clg'
                ? `Grup ditutup sementara dan akan otomatis dibuka lagi dalam *${durLabel}*.`
                : `Grup dibuka sementara dan akan otomatis ditutup lagi dalam *${durLabel}*.`;
            return sock.sendMessage(from, {
                text: formatBox('🔧 STATUS GRUP', [actionText])
            }, { quoted: msg });
        }

        const text = cmd === 'clg'
            ? 'Grup kini hanya admin yang dapat kirim pesan.'
            : 'Grup dibuka untuk semua anggota.';
        return sock.sendMessage(from, {
            text: formatBox('🔧 STATUS GRUP', [text])
        }, { quoted: msg });
    }

    // ╭──📌 ANTISTATUS ──⬣
    if (['antistatus'].includes(cmd)) {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        if (!isAdmin) return onlyAdmin({ sock, from, msg });

        const opt = String(args?.[0] || '').toLowerCase();
        if (opt === 'status' || opt === 'cek') {
            const cur = getGroupConfig()[from]?.antistatus ? 'AKTIF ✅' : 'NONAKTIF ❌';
            return sock.sendMessage(from, {
                text: formatBox('📌 Status Antistatus', [`Status: *${cur}*`])
            }, { quoted: msg });
        }

        if (opt === 'off') {
            updateGroupConfig(from, (entry) => {
                entry.antistatus = false;
            });
            return sock.sendMessage(from, {
                text: formatBox('📌 Status Antistatus', ['Status: *NONAKTIF ❌*'])
            }, { quoted: msg });
        }

        const currentVal = Boolean(getGroupConfig()[from]?.antistatus);
        const nextVal = opt === 'on' ? true : !currentVal;
        if (nextVal && !isBotAdmin) {
            return sock.sendMessage(from, {
                text: formatBox('❌ GAGAL', ['Bot bukan admin grup. Jadikan bot admin terlebih dahulu untuk mengaktifkan Antistatus.'])
            }, { quoted: msg });
        }

        const updatedEntry = updateGroupConfig(from, (entry) => {
            entry.antistatus = nextVal;
        });
        const status = updatedEntry.antistatus ? 'AKTIF ✅' : 'NONAKTIF ❌';
        return sock.sendMessage(from, {
            text: formatBox('📌 Status Antistatus', [`Status: *${status}*`])
        }, { quoted: msg });
    }

    // ╭──🔍 AUTO CEK LINK GRUP (on/off/status; manual .ceklink <url> diteruskan ke cekLinkCommand)
    if (cmd === 'ceklink') {
        const opt = String(args?.[0] || '').toLowerCase();
        if (['on', 'off', 'status', 'cek'].includes(opt)) {
            if (!isGroup) return onlyGroup({ sock, from, msg });
            if (!isAdmin) return onlyAdmin({ sock, from, msg });

            if (opt === 'on' || opt === 'off') {
                updateGroupConfig(from, (entry) => {
                    entry.ceklink = opt === 'on';
                });
            }

            const isActive = getGroupConfig()[from]?.ceklink !== false;
            await sock.sendMessage(from, {
                text: formatBox('🔍 Auto Cek Link Grup', [
                    `Status: *${isActive ? 'AKTIF ✅' : 'NONAKTIF ❌'}*`,
                    'Stevia otomatis memeriksa link & redirect mencurigakan di grup.'
                ])
            }, { quoted: msg });
            return 'MOD_HANDLED';
        }
    }
    // ╭──👢 KICK
    if (['kick'].includes(cmd)) {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        if (!isAdmin) return onlyAdmin({ sock, from, msg });

        if (!isBotAdmin) {
            return sock.sendMessage(from, {
                text: formatBox('🤖 BOT BUKAN ADMIN', [
                    'Bot tidak bisa menjalankan perintah ini.',
                    'Pastikan bot sudah dijadikan admin grup.'
                ])
            }, { quoted: msg });
        }

        const ctxInfo = getCardContextInfo(msg);
        let mentioned = ctxInfo?.mentionedJid || [];
        if (mentioned.length === 0 && ctxInfo?.participant) {
            mentioned = [ctxInfo.participant];
        }

        if (mentioned.length === 0) {
            return sock.sendMessage(from, {
                text: formatBox('⚠️ GAGAL KICK', [
                    'Tag atau reply seseorang untuk dikeluarkan.',
                    'Contoh: `!kick @user` atau reply pesan lalu ketik `!kick`'
                ])
            }, { quoted: msg });
        }

        const targets = mentioned.filter(jid =>
            !(sock.user?.id && areJidsSameUser(jid, sock.user.id)) &&
            !(sock.user?.lid && areJidsSameUser(jid, sock.user.lid)) &&
            !isBotOwnerJid(jid)
        );

        if (targets.length === 0) {
            return sock.sendMessage(from, {
                text: formatBox('⚠️ TARGET DILINDUNGI', [
                    'Tidak dapat mengeluarkan bot atau Owner bot.'
                ])
            }, { quoted: msg });
        }

        try {
            await sock.groupParticipantsUpdate(from, targets, 'remove');
            return sock.sendMessage(from, {
                text: formatBox('👢 MEMBER DIKELUARKAN', [
                    `Target: ${targets.map(j => `@${cleanDisplayId(j)}`).join(', ')}`
                ]),
                mentions: targets
            }, { quoted: msg });
        } catch (err) {
            return sock.sendMessage(from, {
                text: formatBox('❌ GAGAL KICK', [
                    'Pastikan target bukan owner grup dan bot punya izin admin.'
                ])
            }, { quoted: msg });
        }
    }

    // ╭──🔗 LINKGRUP
    if (['linkgroup', 'linkgrup'].includes(cmd)) {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        if (!isBotAdmin) {
            return sock.sendMessage(from, {
                text: formatBox('🤖 BOT BUKAN ADMIN', [
                    'Jadikan bot sebagai admin grup dulu untuk mengambil link undangan.'
                ])
            }, { quoted: msg });
        }
        try {
            const code = await sock.groupInviteCode(from);
            const link = `https://chat.whatsapp.com/${code}`;
            return sock.sendMessage(from, {
                text: formatBox('🔗 LINK GRUP', [
                    `Nama Grup: *${metadata?.subject || 'Grup'}*`,
                    `Link: ${link}`
                ])
            }, { quoted: msg });
        } catch {
            return sock.sendMessage(from, {
                text: formatBox('❌ GAGAL AMBIL LINK', ['Tidak bisa mengambil link undangan grup saat ini.'])
            }, { quoted: msg });
        }
    }

    // ╭──ℹ️ INFOGRUP
    if (['infogroup', 'groupinfo', 'infogrup', 'grupinfo'].includes(cmd)) {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        const meta = metadata || await getGroupMetadataSafe(sock, from);
        if (!meta) {
            return sock.sendMessage(from, {
                text: formatBox('❌ GAGAL', ['Tidak dapat mengambil informasi grup.'])
            }, { quoted: msg });
        }
        const adminCount = (meta.participants || []).filter(p => p.admin).length;
        const ownerJid = meta.owner || '';
        const ownerText = ownerJid ? `@${cleanDisplayId(ownerJid)}` : 'Tidak diketahui';
        return sock.sendMessage(from, {
            text: formatBox('ℹ️ INFO GRUP', [
                `Nama: *${meta.subject || 'Grup'}*`,
                `Owner: ${ownerText}`,
                `Total Member: *${(meta.participants || []).length} orang*`,
                `Total Admin: *${adminCount} orang*`,
                `ID Grup: \`${from}\``
            ]),
            mentions: ownerJid ? [ownerJid] : []
        }, { quoted: msg });
    }

    //🔔 NOTIF GRUP
    if (cmd === 'notif') {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        if (!isAdmin) return onlyAdmin({ sock, from, msg });

        const option = (args[0] || '').toLowerCase();

        if (option === 'on') {
            updateGroupConfig(from, (entry) => {
                entry.notif = true;
            });
            return sock.sendMessage(from, {
                react: {
                    text: '📢',
                    key: msg.key
                }
            });
        } else if (option === 'off') {
            updateGroupConfig(from, (entry) => {
                entry.notif = false;
            });
            return sock.sendMessage(from, {
                react: {
                    text: '🔕',
                    key: msg.key
                }
            });
        } else if (!option || option === 'status' || option === 'cek') {
            const status = getGroupConfig()[from]?.notif ? 'AKTIF ✅' : 'NONAKTIF ❌';
            return sock.sendMessage(from, {
                text: formatBox('🔔 Status Notifikasi', [
                    `Status: *${status}*`,
                    'Notifikasi kartu welcome & goodbye otomatis.',
                    'Atur: `!notif on` · `!notif off`'
                ])
            }, { quoted: msg });
        } else {
            return sock.sendMessage(from, {
                text: formatBox('🔔 Format Notifikasi', [
                    '`!notif on` aktifkan welcome/goodbye',
                    '`!notif off` matikan welcome/goodbye',
                    '`!notif` cek status'
                ])
            }, { quoted: msg });
        }
    }

    // ╭──🛡️ ADMIN / UNADMIN
    if (['admin', 'unadmin'].includes(cmd)) {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        if (!isAdmin) return onlyAdmin({ sock, from, msg });

        if (!isBotAdmin) {
            return sock.sendMessage(from, {
                text: formatBox('🤖 BOT BUKAN ADMIN', [
                    'Bot tidak bisa menjalankan perintah ini.',
                    'Pastikan bot sudah dijadikan admin grup.'
                ])
            }, { quoted: msg });
        }
        const ctxInfo = getCardContextInfo(msg);
        let mentioned = ctxInfo?.mentionedJid || [];
        if (mentioned.length === 0 && ctxInfo?.participant) {
            mentioned = [ctxInfo.participant];
        }
        if (mentioned.length === 0) {
            return sock.sendMessage(from, {
                text: formatBox('❗ PERINTAH ADMIN', [
                    `Tag atau reply user yang ingin ${cmd === 'admin' ? 'dijadikan admin' : 'dicabut adminnya'}.`,
                    `Contoh: \`!${cmd} @user\``
                ])
            }, { quoted: msg });
        }

        const action = cmd === 'admin' ? 'promote' : 'demote';
        try {
            await sock.groupParticipantsUpdate(from, mentioned, action);
            return sock.sendMessage(from, {
                text: formatBox(cmd === 'admin' ? '🛡️ PROMOSI ADMIN' : '⛔ CABUT ADMIN', [
                    `Berhasil ${cmd === 'admin' ? 'menjadikan' : 'mencabut'} admin:`,
                    ...mentioned.map(jid => `@${cleanDisplayId(jid)}`)
                ]),
                mentions: mentioned
            }, { quoted: msg });
        } catch {
            return sock.sendMessage(from, {
                text: formatBox('❌ GAGAL', ['Tidak dapat mengubah status admin target.'])
            }, { quoted: msg });
        }
    }

    // ╭──💬 QUICK CHAT ──⬣
    if (cmd === 'setqc') {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        if (!isAdmin) return onlyAdmin({ sock, from, msg });

        const rawArg = args.join(' ');
        if (!rawArg.includes('|')) {
            return sock.sendMessage(from, {
                text: formatBox('❌ FORMAT SALAH', [
                    'Gunakan format:',
                    '`!setqc <jam(HH:MM)>|<judul>|<isi>`'
                ])
            }, { quoted: msg });
        }

        const [waktu, judul, ...isiArr] = rawArg.split('|');
        const tWaktu = (waktu || '').trim();
        const tJudul = (judul || '').trim();
        const tIsi = isiArr.join('|').trim();
        if (!/^\d{2}:\d{2}$/.test(tWaktu) || !tJudul || !tIsi) {
            return sock.sendMessage(from, {
                text: formatBox('❌ FORMAT SALAH', [
                    'Pastikan jam berformat `HH:MM`, serta judul dan isi tidak kosong.',
                    'Contoh: `!setqc 08:00|Pagi|Jangan lupa absen!`'
                ])
            }, { quoted: msg });
        }

        qcSchedule[from] = qcSchedule[from] || [];
        qcSchedule[from].push({
            time: tWaktu,
            title: tJudul,
            content: tIsi
        });

        fs.writeFileSync('./database/qc.json', JSON.stringify(qcSchedule, null, 2));
        return sock.sendMessage(from, {
            text: formatBox('✅ QC TERJADWAL', [
                `Jam: *${tWaktu}*`,
                `Judul: *${tJudul}*`,
                `Isi: ${tIsi}`
            ])
        }, { quoted: msg });
    }

    if (cmd === 'delqc') {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        if (!isAdmin) return onlyAdmin({ sock, from, msg });

        qcSchedule[from] = [];
        fs.writeFileSync('./database/qc.json', JSON.stringify(qcSchedule, null, 2));
        return sock.sendMessage(from, {
            text: formatBox('✅ QC DIHAPUS', ['Semua jadwal QC di grup ini sudah dihapus.'])
        }, { quoted: msg });
    }

    // ╭─❏ INVITE
    if (cmd === 'invt') {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        if (!isAdmin) return onlyAdmin({ sock, from, msg });

        if (!isBotAdmin) {
            return sock.sendMessage(from, {
                text: formatBox('🤖 BOT BUKAN ADMIN', [
                    'Bot tidak bisa menjalankan perintah ini.',
                    'Pastikan bot sudah dijadikan admin grup.'
                ])
            }, { quoted: msg });
        }

        const inputNumber = args[0];
        const number = String(inputNumber || '').replace(/\D/g, '').replace(/^0/, '62');
        if (!inputNumber || number.length < 9 || number.length > 16) {
            return sock.sendMessage(from, {
                text: formatBox('📛 FORMAT SALAH', [
                    'Kirim perintah dengan format: `!invt 08xxxxxx`',
                    'Contoh: `!invt 081234567890`'
                ])
            }, { quoted: msg });
        }

        const jid = `${number}@s.whatsapp.net`;
        try {
            const res = await sock.groupInviteCode(from);
            const link = `https://chat.whatsapp.com/${res}`;

            await sock.sendMessage(jid, {
                text: formatBox('🎟️ UNDANGAN GRUP', [
                    `Grup: *${metadata?.subject || 'Grup'}*`,
                    `Link: ${link}`
                ])
            });

            return sock.sendMessage(from, {
                text: formatBox('✅ INVITE BERHASIL', [
                    `Undangan terkirim ke: *${number}*`
                ])
            }, { quoted: msg });
        } catch (e) {
            console.error('Gagal invite:', e?.message || e);
            return sock.sendMessage(from, {
                text: formatBox('❌ GAGAL INVITE', [
                    'Terjadi kesalahan saat mengirim undangan. Pastikan nomor aktif di WhatsApp.'
                ])
            }, { quoted: msg });
        }
    }

    // ╭──🚫 TOGGLE BADWORD ON/OFF
    if (cmd === 'badword') {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        if (!isAdmin) return onlyAdmin({ sock, from, msg });

        const sub = args[0]?.toLowerCase();

        if (!sub || sub === 'status' || sub === 'cek') {
            const entry = getGroupConfig()[from] || {};
            const status = entry.badword ? 'AKTIF ✅' : 'NONAKTIF ❌';
            const bw = getEffectiveBadwords(entry);
            return sock.sendMessage(from, {
                text: formatBox('🚫 Status Badword', [
                    `Status: *${status}*`,
                    `Kata aktif: *${bw.all.length}* (${bw.custom.length} custom${bw.ignored.length ? `, ${bw.ignored.length} bawaan dimatikan` : ''})`,
                    'Atur daftar: `.addbadword <kata>` · `.delbadword <kata>` · `.listbadword`'
                ])
            }, { quoted: msg });
        }

        if (sub === 'off') {
            updateGroupConfig(from, (entry) => {
                entry.badword = false;
            });
            await sock.sendMessage(from, {
                react: {
                    text: '🚫',
                    key: msg.key
                }
            });
            return;
        }

        if (sub === 'on') {
            if (!isBotAdmin) {
                return sock.sendMessage(from, {
                    text: formatBox('❌ GAGAL', ['Bot bukan admin grup.'])
                }, { quoted: msg });
            }
            updateGroupConfig(from, (entry) => {
                entry.badword = true;
            });
            await sock.sendMessage(from, {
                react: {
                    text: '🛡️',
                    key: msg.key
                }
            });
            return;
        }

        return sock.sendMessage(from, {
            text: formatBox('📛 BADWORD', [
                'Gunakan:',
                '!badword on   → Aktifkan',
                '!badword off  → Nonaktifkan',
                '!badword      → Cek status',
                '!addbadword <kata> → Tambah kata custom',
                '!delbadword <kata> → Hapus kata dari filter'
            ])
        }, { quoted: msg });
    }

    // ╭──🚫 BADWORD CUSTOM PER GRUP (.addbadword / .delbadword / .listbadword / .resetbadword)
    if (['addbadword', 'tambahbadword', 'setbadword'].includes(cmd)) {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        if (!isAdmin) return onlyAdmin({ sock, from, msg });

        const words = parseBadwordTokens(args);
        if (!words.length) {
            return sock.sendMessage(from, {
                text: formatBox('➕ Tambah Badword Custom', [
                    'Contoh: `.addbadword kata1, kata2`',
                    'Atau: `stevia tambahin badword kata1, kata2`'
                ])
            }, { quoted: msg });
        }

        let added = [];
        let already = [];
        let limitHit = false;
        const nextEntry = updateGroupConfig(from, (entry) => {
            entry.customBadwords = Array.isArray(entry.customBadwords) ? entry.customBadwords : [];
            entry.ignoredBadwords = Array.isArray(entry.ignoredBadwords) ? entry.ignoredBadwords : [];
            for (const w of words) {
                // Jika sebelumnya bawaan yang di-mute, aktifkan lagi
                const ignIdx = entry.ignoredBadwords.indexOf(w);
                if (ignIdx !== -1) {
                    entry.ignoredBadwords.splice(ignIdx, 1);
                    added.push(w);
                    continue;
                }
                if (badwords.includes(w) || entry.customBadwords.includes(w)) {
                    already.push(w);
                    continue;
                }
                if (entry.customBadwords.length >= MAX_CUSTOM_BADWORDS) {
                    limitHit = true;
                    continue;
                }
                entry.customBadwords.push(w);
                added.push(w);
            }
        });

        const bw = getEffectiveBadwords(nextEntry);
        const lines = [];
        if (added.length) lines.push(`✅ Ditambahkan: ${added.map(w => `\`${w}\``).join(', ')}`);
        if (already.length) lines.push(`ℹ️ Sudah ada: ${already.map(w => `\`${w}\``).join(', ')}`);
        if (limitHit) lines.push(`⚠️ Batas maks ${MAX_CUSTOM_BADWORDS} kata custom tercapai.`);
        lines.push(`Total kata custom grup: *${bw.custom.length}* · Filter: *${nextEntry.badword ? 'AKTIF ✅' : 'NONAKTIF ❌'}*`);
        return sock.sendMessage(from, { text: formatBox('🚫 Badword Custom Grup', lines) }, { quoted: msg });
    }

    if (['delbadword', 'hapusbadword', 'rmbadword'].includes(cmd)) {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        if (!isAdmin) return onlyAdmin({ sock, from, msg });

        const words = parseBadwordTokens(args);
        if (!words.length) {
            return sock.sendMessage(from, {
                text: formatBox('🗑️ Hapus Badword Grup', [
                    'Contoh: `.delbadword kata1, kata2`',
                    'Atau: `stevia hapus badword kata1`'
                ])
            }, { quoted: msg });
        }

        let removed = [];
        let missing = [];
        const nextEntry = updateGroupConfig(from, (entry) => {
            entry.customBadwords = Array.isArray(entry.customBadwords) ? entry.customBadwords : [];
            entry.ignoredBadwords = Array.isArray(entry.ignoredBadwords) ? entry.ignoredBadwords : [];
            for (const w of words) {
                const cIdx = entry.customBadwords.indexOf(w);
                if (cIdx !== -1) {
                    entry.customBadwords.splice(cIdx, 1);
                    removed.push(w);
                    continue;
                }
                if (badwords.includes(w) && !entry.ignoredBadwords.includes(w)) {
                    entry.ignoredBadwords.push(w);
                    removed.push(w);
                    continue;
                }
                missing.push(w);
            }
        });

        const bw = getEffectiveBadwords(nextEntry);
        const lines = [];
        if (removed.length) lines.push(`✅ Dihapus/dimatikan: ${removed.map(w => `\`${w}\``).join(', ')}`);
        if (missing.length) lines.push(`ℹ️ Tidak ditemukan: ${missing.map(w => `\`${w}\``).join(', ')}`);
        lines.push(`Sisa kata aktif: *${bw.all.length}* (${bw.custom.length} custom)`);
        return sock.sendMessage(from, { text: formatBox('🚫 Badword Custom Grup', lines) }, { quoted: msg });
    }

    if (['listbadword', 'cekbadword', 'badwordlist'].includes(cmd)) {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        const entry = getGroupConfig()[from] || {};
        const bw = getEffectiveBadwords(entry);
        return sock.sendMessage(from, {
            text: formatBox('📋 Daftar Badword Grup', [
                `Status Filter: *${entry.badword ? 'AKTIF ✅' : 'NONAKTIF ❌'}*`,
                `Custom (${bw.custom.length}): ${bw.custom.length ? bw.custom.map(w => `\`${w}\``).join(', ') : '_Belum ada_'}`,
                ...(bw.ignored.length ? [`Bawaan Dimatikan (${bw.ignored.length}): ${bw.ignored.map(w => `\`${w}\``).join(', ')}`] : []),
                `Total Kata Aktif: *${bw.all.length}* (${bw.activeDefaults.length} bawaan + ${bw.custom.length} custom)`,
                '> Tambah: `.addbadword <kata>` · Hapus: `.delbadword <kata>`'
            ])
        }, { quoted: msg });
    }

    if (cmd === 'resetbadword') {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        if (!isAdmin) return onlyAdmin({ sock, from, msg });
        updateGroupConfig(from, (entry) => {
            entry.customBadwords = [];
            entry.ignoredBadwords = [];
        });
        return sock.sendMessage(from, {
            text: formatBox('♻️ Badword Grup Direset', [
                'Semua kata custom & pengecualian telah dikembalikan ke daftar bawaan.'
            ])
        }, { quoted: msg });
    }

    // ╭──♻️ TOGGLE ANTI-DELETE ON/OFF
    if (cmd === 'antidelete') {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        if (!isAdmin) return onlyAdmin({ sock, from, msg });

        const sub = args[0]?.toLowerCase();
        if (!sub || sub === 'status' || sub === 'cek') {
            const on = getGroupConfig()[from]?.antidelete === true;
            return sock.sendMessage(from, {
                text: formatBox('♻️ Status Anti-Delete', [
                    `Status: *${on ? 'AKTIF ✅' : 'NONAKTIF ❌'}*`,
                    'Saat aktif, pesan & media yang ditarik di grup akan dikirim ulang otomatis.',
                    'Atur: `.antidelete on` · `.antidelete off`'
                ])
            }, { quoted: msg });
        }
        if (sub === 'on') {
            updateGroupConfig(from, (entry) => { entry.antidelete = true; });
            return sock.sendMessage(from, {
                text: formatBox('♻️ Anti-Delete AKTIF', ['Pesan & media yang dihapus di grup akan otomatis dikirim ulang.'])
            }, { quoted: msg });
        }
        if (sub === 'off') {
            updateGroupConfig(from, (entry) => { entry.antidelete = false; });
            return sock.sendMessage(from, {
                text: formatBox('♻️ Anti-Delete NONAKTIF', ['Bot berhenti menyimpan sementara & mengirim ulang pesan yang dihapus.'])
            }, { quoted: msg });
        }
        return sock.sendMessage(from, {
            text: formatBox('♻️ Anti-Delete', ['Gunakan: `.antidelete on` · `.antidelete off` · `.antidelete status`'])
        }, { quoted: msg });
    }

    // ╭──🚫 CEK BADWORD OTOMATIS
    if (isGroup && isBotAdmin && !msg.key.fromMe && getGroupConfig()[from]?.badword) {
        const senderId = msg.key.participant || msg.participant || msg.key.remoteJid;
        const senderAlt = msg.key.participantAlt || '';
        const isSelfBot = (sock.user?.id && areJidsSameUser(senderId, sock.user.id))
            || (sock.user?.lid && areJidsSameUser(senderId, sock.user.lid));
        const isFromAdmin = isAdmin || isParticipantAdmin(groupMetadata, senderId, senderAlt);
        const isOwner = isBotOwnerJid(senderId, senderAlt);

        if (!isSelfBot && !isFromAdmin && !isOwner) {
            const lower = getBody(msg).trim().toLowerCase();
            const bw = getEffectiveBadwords(getGroupConfig()[from]);
            const detectedWords = lower
                ? [...new Set(bw.all.filter(word => {
                    const pat = escapeRegexSafe(word);
                    return /[a-z0-9]/i.test(word[0]) && /[a-z0-9]/i.test(word[word.length - 1])
                        ? new RegExp(`\\b${pat}\\b`, 'i').test(lower)
                        : lower.includes(word);
                }))]
                : [];

            if (detectedWords.length > 0) {
                const updatedBadwordEntry = updateGroupConfig(from, (entry) => {
                    entry.warnings = entry.warnings || {};
                    entry.warnings[senderId] = (entry.warnings[senderId] || 0) + 1;
                });

                const warnCount = updatedBadwordEntry.warnings[senderId];
                try {
                    await sock.sendMessage(from, {
                        delete: {
                            remoteJid: from,
                            fromMe: false,
                            id: msg.key.id,
                            participant: senderId
                        }
                    });
                } catch {}

                if (warnCount >= 10) {
                    try {
                        await sock.groupParticipantsUpdate(from, [senderId], 'remove');
                    } catch {}
                    updateGroupConfig(from, (entry) => {
                        if (entry.warnings) delete entry.warnings[senderId];
                    });
                    await sock.sendMessage(from, {
                        text: formatBox('🚫 MEMBER DIKELUARKAN', [
                            `@${cleanDisplayId(senderId)} telah dikeluarkan.`,
                            'Alasan: Mengirim kata kasar 10x.'
                        ]),
                        mentions: [senderId]
                    });
                } else {
                    await sock.sendMessage(from, {
                        text: formatBox('⚠️ JAGA KETIKAN ANDA', [
                            `@${cleanDisplayId(senderId)} mengirim kata kasar.`,
                            `Kata terdeteksi: ${detectedWords.map(w => `\`${w}\``).join(', ')}`,
                            `Peringatan: *${warnCount}/10* (10x akan dikeluarkan)`
                        ]),
                        mentions: [senderId]
                    });
                }
                return 'MOD_DELETED_SILENT';
            }
        }
    }

    if (cmd === 'gruppic') {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        if (!isAdmin) return onlyAdmin({ sock, from, msg });

        const sub = args[0]?.toLowerCase();
        if (sub === 'on') {
            updateGroupConfig(from, (entry) => {
                entry.allowImage = true;
            });
            return sock.sendMessage(from, {
                text: formatBox('🖼️ GAMBAR BOT GRUP', [
                    'Status: *AKTIF ✅*',
                    'Semua gambar dari bot di grup ini akan ditampilkan.'
                ])
            }, { quoted: msg });
        }
        if (sub === 'off') {
            updateGroupConfig(from, (entry) => {
                entry.allowImage = false;
            });
            return sock.sendMessage(from, {
                text: formatBox('🖼️ GAMBAR BOT GRUP', [
                    'Status: *NONAKTIF ❌*',
                    'Gambar menu bot di grup ini dimatikan (kartu welcome/goodbye tetap mengikuti `!notif`).'
                ])
            }, { quoted: msg });
        }

        const status = getGroupConfig()[from]?.allowImage !== false ? 'AKTIF ✅' : 'NONAKTIF ❌';
        return sock.sendMessage(from, {
            text: formatBox('🖼️ GAMBAR BOT GRUP', [
                `Status: *${status}*`,
                'Atur: `!gruppic on` · `!gruppic off`'
            ])
        }, { quoted: msg });
    }

    // ╭──🕌 ADZAN JAKARTA
    if (cmd === 'adzan') {
        if (!isGroup) return onlyGroup({ sock, from, msg });
        if (!isAdmin) return onlyAdmin({ sock, from, msg });

        const opt = String(args?.[0] || '').toLowerCase();
        if (opt === 'on') {
            updateGroupConfig(from, (entry) => {
                entry.adzan = true;
            });
            return sock.sendMessage(from, {
                text: formatBox('🕌 Adzan Jakarta (WIB)', [
                    'Status: *AKTIF ✅*',
                    'Pengingat Subuh, Dzuhur, Ashar, Maghrib, dan Isya otomatis dikirim ke grup ini.'
                ])
            }, { quoted: msg });
        }
        if (opt === 'off') {
            updateGroupConfig(from, (entry) => {
                entry.adzan = false;
            });
            return sock.sendMessage(from, {
                text: formatBox('🕌 Adzan Jakarta (WIB)', ['Status: *NONAKTIF ❌*'])
            }, { quoted: msg });
        }
        const isAdzanOn = getGroupConfig()[from]?.adzan === true;
        return sock.sendMessage(from, {
            text: formatBox('🕌 Adzan Jakarta (WIB)', [
                `Status: *${isAdzanOn ? 'AKTIF ✅' : 'NONAKTIF ❌'}*`,
                'Atur: `!adzan on` · `!adzan off` (atau toggle dari Website)'
            ])
        }, { quoted: msg });
    }

    // ╭──🛡️ STATUS GRUP & PROTEKSI LENGKAP
    if (['statusgrup', 'proteksi', 'grupstatus', 'cekproteksi'].includes(cmd)) {
        if (!isGroup) return onlyGroup({ sock, from, msg });

        const cfg = getGroupConfig()[from] || {};
        const modCfg = getGroupModConfig(from);
        const onOff = (v) => (v ? 'AKTIF ✅' : 'NONAKTIF ❌');
        const schedText = modCfg.autoSchedule?.enabled
            ? `AKTIF ✅ (${modCfg.autoSchedule.closeTime || '--:--'} tutup / ${modCfg.autoSchedule.openTime || '--:--'} buka)`
            : 'NONAKTIF ❌';

        return sock.sendMessage(from, {
            text: formatBox('🛡️ Status Grup & Proteksi', [
                `🤖 Antibot · *${onOff(cfg.antibot === true)}*`,
                `📌 Antistatus · *${onOff(cfg.antistatus === true)}*`,
                `🔗 Antilink · *${onOff(cfg.antilink === true)}*`,
                `🔍 Auto Cek Link · *${onOff(cfg.ceklink !== false)}*`,
                `🚫 Filter Badword · *${onOff(cfg.badword === true)}*${Array.isArray(cfg.customBadwords) && cfg.customBadwords.length ? ` (+${cfg.customBadwords.length} custom)` : ''}`,
                `♻️ Anti-Delete · *${onOff(cfg.antidelete === true)}*`,
                `🔔 Notif Welcome/Out · *${onOff(cfg.notif === true)}*`,
                `🖼️ Gambar Bot · *${onOff(cfg.allowImage !== false)}*`,
                `🕌 Adzan Jakarta · *${onOff(cfg.adzan === true)}*`,
                `🌊 Anti-Spam · *${onOff(modCfg.antispam?.enabled)}*`,
                `📢 Anti-Forward/Promo · *${onOff(modCfg.antiforward?.enabled)}*`,
                `🔐 Verifikasi Member · *${onOff(modCfg.verification?.enabled)}*${modCfg.verification?.strict ? ' (Strict)' : ''}`,
                `⏰ Jadwal Tutup/Buka · *${schedText}*`
            ])
        }, { quoted: msg });
    }

    if (cmd === 'cekintrocard') {
        if (!isGroup) {
            return sock.sendMessage(from, {
                text: formatBox('⛔ GAGAL', [
                    'Command ini hanya bisa digunakan di dalam grup.'
                ])
            }, { quoted: msg });
        }
        const cfg = getGroupConfig()[from] || {};
        const isCustom = Boolean(cfg.introcard && String(cfg.introcard).trim());
        const activeTemplate = isCustom
            ? escapedNewlineToMultiline(cfg.introcard)
            : DEFAULT_INTROCARD_PREVIEW;
        const notifStatus = cfg.notif ? 'AKTIF ✅' : 'NONAKTIF ❌';
        return sock.sendMessage(from, {
            text: formatBox('🌸 Introcard Aktif', [
                `Notif Welcome: *${notifStatus}*`,
                `Sumber: *${isCustom ? 'Custom Grup' : 'Default Bot'}*`,
                '',
                activeTemplate,
                '',
                '> Ganti: `stevia setintrocard` atau `.setintrocard <teks>`'
            ])
        }, { quoted: msg });
    }

    if (cmd === 'cekoutcard' || cmd === 'cekoutrocard') {
        if (!isGroup) {
            return sock.sendMessage(from, {
                text: formatBox('⛔ GAGAL', [
                    'Command ini hanya bisa digunakan di dalam grup.'
                ])
            }, { quoted: msg });
        }
        const cfg = getGroupConfig()[from] || {};
        const isCustom = Boolean(cfg.outcard && String(cfg.outcard).trim());
        const activeTemplate = isCustom
            ? escapedNewlineToMultiline(cfg.outcard)
            : DEFAULT_OUTCARD_PREVIEW;
        const notifStatus = cfg.notif ? 'AKTIF ✅' : 'NONAKTIF ❌';
        return sock.sendMessage(from, {
            text: formatBox('🌙 Outrocard Aktif', [
                `Notif Goodbye: *${notifStatus}*`,
                `Sumber: *${isCustom ? 'Custom Grup' : 'Default Bot'}*`,
                '',
                activeTemplate,
                '',
                '> Ganti: `stevia setoutrocard` atau `.setoutrocard <teks>`'
            ])
        }, { quoted: msg });
    }

    if (cmd === 'setintrocard') {
        const senderJid = msg.participant || msg.key.participant || msg.key.remoteJid;
        const senderAlt = msg.key.participantAlt || '';

        if (!msg.key.remoteJid.endsWith('@g.us')) {
            return sock.sendMessage(from, {
                text: formatBox('⛔ GAGAL', [
                    'Command ini hanya bisa digunakan di dalam grup.'
                ])
            }, { quoted: msg });
        }

        const isOwner = isBotOwnerJid(senderJid, senderAlt);
        let isSenderAdmin = Boolean(isAdmin);
        if (!isSenderAdmin && !isOwner) {
            try {
                const groupMeta = metadata || await sock.groupMetadata(from);
                isSenderAdmin = Boolean(groupMeta?.participants?.some(p => p.admin && [p.id, p.lid, p.phoneNumber].filter(Boolean).some(pid => areJidsSameUser(pid, senderJid) || (senderAlt && areJidsSameUser(pid, senderAlt)))));
            } catch {}
        }

        if (!isOwner && !isSenderAdmin) {
            return sock.sendMessage(from, {
                text: formatBox('⛔ AKSES DITOLAK', [
                    'Command ini hanya bisa digunakan oleh *Owner Bot* atau *Admin Grup*!'
                ])
            }, { quoted: msg });
        }

        // Input teks
        const textInput = args.join(' ').trim();
        if (!textInput) {
            cleanupPendingCardSessions();
            const sent = await sock.sendMessage(from, {
                text: formatBox('🌸 Pasang Introcard', [
                    'Sip! *Reply pesan ini* pakai teks introcard yang mau dipasang yaa.',
                    'Placeholder: `@user` · `@group` · `@tanggal`',
                    'Contoh: `Selamat datang @user di *@group*`',
                    '',
                    '> Atau langsung: `.setintrocard <teks>`',
                    '> Reply `batal` kalau nggak jadi.'
                ])
            }, { quoted: msg });
            if (sent?.key?.id) {
                pendingCardSessions.set(`${from}:${sent.key.id}`, {
                    type: 'intro',
                    chatId: from,
                    senderJid,
                    senderAlt,
                    expiresAt: Date.now() + CARD_SESSION_TTL_MS
                });
            }
            return sent;
        }

        let fullMsg = msg.message.conversation
            || msg.message.extendedTextMessage?.text
            || textInput;

        // Hapus prefix command (. / ! / # / /) termasuk jika ada spasi setelah prefix
        fullMsg = fullMsg.replace(/^[!.\/#]\s*(?:setintrocard|set\s+introcard)\b/i, '').trim();

        const formattedText = multilineToEscapedNewline(fullMsg);

        console.log("⏺️ Menyimpan introcard untuk:", from);
        console.log("📦 Value yang disimpan:", formattedText);

        // Simpan ke groupConfig JSON
        updateGroupConfig(from, (entry) => {
            entry.introcard = formattedText;
        });

        await sock.sendMessage(from, {
            text: formatBox('✅ Introcard Tersimpan', [
                'Placeholder: `@user` · `@group` · `@tanggal`',
                escapedNewlineToMultiline(formattedText)
            ])
        }, { quoted: msg });
    }

    if (cmd === 'setoutcard' || cmd === 'setoutrocard') {
        const senderJid = msg.participant || msg.key.participant || msg.key.remoteJid;
        const senderAlt = msg.key.participantAlt || '';

        if (!msg.key.remoteJid.endsWith('@g.us')) {
            return sock.sendMessage(from, {
                text: formatBox('⛔ GAGAL', [
                    'Command ini hanya bisa digunakan di dalam grup.'
                ])
            }, { quoted: msg });
        }

        const isOwner = isBotOwnerJid(senderJid, senderAlt);
        let isSenderAdmin = Boolean(isAdmin);
        if (!isSenderAdmin && !isOwner) {
            try {
                const groupMeta = metadata || await sock.groupMetadata(from);
                isSenderAdmin = Boolean(groupMeta?.participants?.some(p => p.admin && [p.id, p.lid, p.phoneNumber].filter(Boolean).some(pid => areJidsSameUser(pid, senderJid) || (senderAlt && areJidsSameUser(pid, senderAlt)))));
            } catch {}
        }

        if (!isOwner && !isSenderAdmin) {
            return sock.sendMessage(from, {
                text: formatBox('⛔ AKSES DITOLAK', [
                    'Command ini hanya bisa digunakan oleh *Owner Bot* atau *Admin Grup*!'
                ])
            }, { quoted: msg });
        }

        const textInput = args.join(' ').trim();
        if (!textInput) {
            cleanupPendingCardSessions();
            const sent = await sock.sendMessage(from, {
                text: formatBox('🌙 Pasang Outrocard', [
                    'Sip! *Reply pesan ini* pakai teks outrocard yang mau dipasang yaa.',
                    'Placeholder: `@user` · `@group` · `@tanggal`',
                    'Contoh: `Sampai jumpa @user dari *@group*`',
                    '',
                    '> Atau langsung: `.setoutrocard <teks>`',
                    '> Reply `batal` kalau nggak jadi.'
                ])
            }, { quoted: msg });
            if (sent?.key?.id) {
                pendingCardSessions.set(`${from}:${sent.key.id}`, {
                    type: 'outro',
                    chatId: from,
                    senderJid,
                    senderAlt,
                    expiresAt: Date.now() + CARD_SESSION_TTL_MS
                });
            }
            return sent;
        }

        let fullMsg = msg.message.conversation || msg.message.extendedTextMessage?.text || textInput;
        fullMsg = fullMsg.replace(/^[!.\/#]\s*(?:setoutrocard|setoutcard|set\s+out(?:ro)?card)\b/i, '').trim();

        const formattedText = multilineToEscapedNewline(fullMsg);

        console.log("⏺️ Menyimpan outcard untuk:", from);
        console.log("📦 Value yang disimpan:", formattedText);

        updateGroupConfig(from, (entry) => {
            entry.outcard = formattedText;
        });

        await sock.sendMessage(from, {
            text: formatBox('✅ Outrocard Tersimpan', [
                'Placeholder: `@user` · `@group` · `@tanggal`',
                escapedNewlineToMultiline(formattedText)
            ])
        }, { quoted: msg });
    }
}

export async function groupTagHandler({ sock, msg, from, cmd, args, groupId }) {
    if (!msg.key.remoteJid.endsWith('@g.us')) {
        return onlyGroup({ sock, from, msg });
    }

    const metadata = await getGroupMetadataSafe(sock, groupId);
    if (!metadata) {
        return sock.sendMessage(from, {
            text: formatBox('❌ GAGAL', ['Gagal mengambil data grup.'])
        }, { quoted: msg });
    }

    const participants = metadata.participants || [];
    const senderName = msg.pushName || 'Admin';
    const senderId = msg.key.participant || msg.participant || msg.key.remoteJid;
    const senderAlt = msg.key.participantAlt || '';
    const customMsg = args.join(' ').trim();

    if (!isBotOwnerJid(senderId, senderAlt) && !isParticipantAdmin(metadata, senderId, senderAlt)) {
        return onlyAdmin({ sock, from, msg });
    }

    const todayKey = getTodayKey();
    const tagLimitData = loadTagLimit();
    const userKey = `${groupId}|${cleanDisplayId(senderId)}|${todayKey}`;

    const currentUsage = tagLimitData[userKey] || 0;
    if (currentUsage >= TAG_LIMIT_MAX) {
        return sock.sendMessage(from, {
            text: formatBox('⏳ BATAS TERCAPAI', [
                `Batas penggunaan tag tercapai (*${TAG_LIMIT_MAX}x* hari ini).`,
                'Coba lagi besok ya.'
            ])
        }, { quoted: msg });
    }

    const mentions = participants.map(p => p.id);
    const mentionList = participants
        .map((p, i) => `> ${i + 1}. @${cleanDisplayId(p.id)}`)
        .join('\n');

    if (cmd === 'tagall') {
        const header = formatBox('📣 TAG SEMUA MEMBER', [
            `Dari: *${senderName}* · ${currentUsage + 1}/${TAG_LIMIT_MAX} hari ini`,
            ...(customMsg ? [`Pesan: ${customMsg}`] : [])
        ]);
        await sock.sendMessage(from, {
            text: `${header}\n\n${mentionList}`,
            mentions
        }, { quoted: msg });
    }

    if (cmd === 'hidetag') {
        const text = formatBox('🤫 PENGUMUMAN GRUP', [
            customMsg || 'Mohon perhatian seluruh member grup.',
            `Oleh: *${senderName}* · ${currentUsage + 1}/${TAG_LIMIT_MAX} hari ini`
        ]);
        await sock.sendMessage(from, {
            text,
            mentions
        });
    }

    tagLimitData[userKey] = currentUsage + 1;
    saveTagLimit(tagLimitData);
}
