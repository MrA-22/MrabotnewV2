import fs from 'fs';
import path from 'path';

const MENFESS_DB_PATH = './database/menfess.json';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const COOLDOWN_MS = 25 * 1000;

const senderCooldownMap = new Map();

function readMenfessStore() {
    try {
        if (!fs.existsSync(MENFESS_DB_PATH)) {
            return { sessions: {}, messageIndex: {}, activeByParticipant: {} };
        }
        const parsed = JSON.parse(fs.readFileSync(MENFESS_DB_PATH, 'utf8') || '{}');
        return {
            sessions: parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {},
            messageIndex: parsed.messageIndex && typeof parsed.messageIndex === 'object' ? parsed.messageIndex : {},
            activeByParticipant: parsed.activeByParticipant && typeof parsed.activeByParticipant === 'object' ? parsed.activeByParticipant : {}
        };
    } catch {
        return { sessions: {}, messageIndex: {}, activeByParticipant: {} };
    }
}

function writeMenfessStore(store) {
    try {
        const dir = path.dirname(MENFESS_DB_PATH);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const tmp = `${MENFESS_DB_PATH}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
        fs.renameSync(tmp, MENFESS_DB_PATH);
    } catch (err) {
        console.error('❌ Gagal menyimpan database menfess:', err?.message || err);
    }
}

function pruneExpiredSessions(store, now = Date.now()) {
    let changed = false;
    for (const [id, sess] of Object.entries(store.sessions || {})) {
        const updatedAt = Number(sess?.updatedAt || sess?.createdAt || 0);
        if (!sess || sess.closed || (updatedAt && now - updatedAt > SESSION_TTL_MS)) {
            delete store.sessions[id];
            changed = true;
        }
    }
    for (const [msgId, sessId] of Object.entries(store.messageIndex || {})) {
        if (!store.sessions[sessId]) {
            delete store.messageIndex[msgId];
            changed = true;
        }
    }
    for (const [jid, sessId] of Object.entries(store.activeByParticipant || {})) {
        if (!store.sessions[sessId]) {
            delete store.activeByParticipant[jid];
            changed = true;
        }
    }
    return changed;
}

export function normalizeMenfessPhone(raw = '') {
    let digits = String(raw || '').replace(/@.*/g, '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.startsWith('08')) digits = `62${digits.slice(1)}`;
    else if (digits.startsWith('8') && digits.length >= 9 && digits.length <= 13) digits = `62${digits}`;
    if (digits.length < 9 || digits.length > 16) return '';
    return digits;
}

function normalizeParticipantJid(jid = '') {
    const raw = String(jid || '').trim();
    if (!raw) return '';
    if (raw.includes('@lid')) return raw.replace(/:\d+@/, '@');
    const digits = normalizeMenfessPhone(raw) || raw.replace(/@.*/g, '').replace(/\D/g, '');
    return digits ? `${digits}@s.whatsapp.net` : raw;
}

function findSessionForParticipant(store, candidateJids = [], quotedMessageId = '') {
    const cleanCandidates = Array.from(new Set(candidateJids.map(normalizeParticipantJid).filter(Boolean)));
    if (quotedMessageId && store.messageIndex[quotedMessageId]) {
        const sess = store.sessions[store.messageIndex[quotedMessageId]];
        if (sess && !sess.closed) {
            const participants = [sess.senderJid, sess.senderAltJid, sess.targetJid].map(normalizeParticipantJid).filter(Boolean);
            if (cleanCandidates.some((c) => participants.includes(c))) {
                return sess;
            }
        }
    }
    for (const c of cleanCandidates) {
        const sessId = store.activeByParticipant[c];
        if (sessId && store.sessions[sessId] && !store.sessions[sessId].closed) {
            return store.sessions[sessId];
        }
    }
    return null;
}

function getQuotedInfo(msg) {
    const ctx = msg?.message?.extendedTextMessage?.contextInfo
        || msg?.message?.imageMessage?.contextInfo
        || msg?.message?.videoMessage?.contextInfo
        || {};
    return {
        stanzaId: String(ctx?.stanzaId || '').trim(),
        participant: String(ctx?.participant || '').trim()
    };
}

export async function handleMenfessCommand({ sock, msg, from, senderJid, senderAltJid = '', cmd, args = [], text = '', isGroup = false }) {
    const replyText = (body) => sock.sendMessage(from, { text: body }, { quoted: msg });

    if (['menfess', 'confess', 'balasmenfess', 'balasconfess', 'stopmenfess', 'stopconfess'].includes(cmd) && isGroup) {
        return replyText('🔒 *Menfess Rahasia*\n> Demi menjaga kerahasiaan identitasmu, kirim perintah `.menfess` atau balasannya lewat *chat pribadi* ke bot ya.');
    }

    const senderClean = normalizeParticipantJid(senderJid || from);
    const senderAltClean = normalizeParticipantJid(senderAltJid || '');
    const store = readMenfessStore();
    if (pruneExpiredSessions(store)) writeMenfessStore(store);

    if (['stopmenfess', 'stopconfess'].includes(cmd)) {
        const { stanzaId } = getQuotedInfo(msg);
        const sess = findSessionForParticipant(store, [senderClean, senderAltClean, from], stanzaId);
        if (!sess) {
            return replyText('ℹ️ Tidak ada sesi menfess aktif yang terhubung dengan akunmu saat ini.');
        }
        sess.closed = true;
        sess.updatedAt = Date.now();
        const isSender = [sess.senderJid, sess.senderAltJid].map(normalizeParticipantJid).includes(senderClean)
            || [sess.senderJid, sess.senderAltJid].map(normalizeParticipantJid).includes(senderAltClean);
        const peerJid = isSender ? sess.targetJid : sess.senderJid;

        delete store.sessions[sess.id];
        delete store.activeByParticipant[normalizeParticipantJid(sess.senderJid)];
        if (sess.senderAltJid) delete store.activeByParticipant[normalizeParticipantJid(sess.senderAltJid)];
        delete store.activeByParticipant[normalizeParticipantJid(sess.targetJid)];
        writeMenfessStore(store);

        await sock.sendMessage(peerJid, {
            text: `🔒 *Sesi Menfess Ditutup*\n> Lawan bicara telah mengakhiri sesi menfess \`${sess.id}\`.`
        }).catch(() => {});

        return replyText(`✅ Sesi menfess \`${sess.id}\` berhasil ditutup.`);
    }

    if (['balasmenfess', 'balasconfess'].includes(cmd)) {
        const replyBody = args.join(' ').trim();
        if (!replyBody) {
            return replyText('💌 *Balas Menfess Anonim*\n> Cara 1: Reply pesan menfess yang masuk langsung dengan balasanmu.\n> Cara 2: Ketik `.balasmenfess <isi balasanmu>`');
        }
        const { stanzaId } = getQuotedInfo(msg);
        const sess = findSessionForParticipant(store, [senderClean, senderAltClean, from], stanzaId);
        if (!sess) {
            return replyText('ℹ️ Belum ada sesi menfess aktif. Pastikan kamu membalas pesan menfess yang masih berlaku.');
        }
        const forwarded = await forwardMenfessReply({ sock, msg, from, senderClean, senderAltClean, sess, store, replyBody });
        if (!forwarded.ok) {
            return replyText(`❌ Gagal mengirim balasan anonim: ${forwarded.error}`);
        }
        return replyText(`✅ Balasan anonim terkirim pada sesi \`${sess.id}\`!`);
    }

    if (['menfess', 'confess'].includes(cmd)) {
        const rawInput = args.join(' ').trim();
        const parts = rawInput.split('|').map((s) => s.trim());
        if (!rawInput || parts.length < 2 || !parts[0] || !parts[1]) {
            return replyText([
                '💌 *KIRIM MENFESS ANONIM*',
                '> Format: `.menfess <nomor WA> | <pesan> | [nama samaran]`',
                '> Contoh: `.menfess 081234567890 | Hai, semangat terus ya kuliahnya!`',
                '> Contoh samaran: `.menfess 6281234567890 | Halo! | Pengagum Rahasia`',
                '>',
                '> _Identitas pengirim dirahasiakan & penerima bisa langsung membalas secara anonim._'
            ].join('\n'));
        }

        const now = Date.now();
        const lastSentAt = senderCooldownMap.get(senderClean) || 0;
        if (now - lastSentAt < COOLDOWN_MS) {
            const waitSec = Math.ceil((COOLDOWN_MS - (now - lastSentAt)) / 1000);
            return replyText(`⏳ Tunggu *${waitSec} detik* lagi sebelum mengirim menfess berikutnya ya.`);
        }

        const targetDigits = normalizeMenfessPhone(parts[0]);
        if (!targetDigits) {
            return replyText('❌ Nomor WhatsApp tujuan tidak valid. Gunakan format seperti `081234567890` atau `6281234567890`.');
        }
        const senderDigits = normalizeMenfessPhone(senderClean) || normalizeMenfessPhone(senderAltClean);
        if (senderDigits && targetDigits === senderDigits) {
            return replyText('🙈 Tidak bisa mengirim menfess ke nomor sendiri ya.');
        }

        const messageBody = parts[1].slice(0, 1200);
        const alias = (parts[2] || 'Pengirim Rahasia').slice(0, 48);

        let targetJid = `${targetDigits}@s.whatsapp.net`;
        try {
            if (typeof sock?.onWhatsApp === 'function') {
                const check = await sock.onWhatsApp(targetJid);
                const first = Array.isArray(check) ? check[0] : null;
                if (first && first.exists === false) {
                    return replyText(`❌ Nomor *${targetDigits}* tidak terdaftar di WhatsApp.`);
                }
                if (first?.jid) {
                    targetJid = first.jid;
                }
            }
        } catch {}

        const sessId = `MF-${Math.random().toString(36).slice(2, 6).toUpperCase()}${Date.now().toString(36).slice(-2).toUpperCase()}`;
        const receiverText = [
            `💌 *MENFESS ANONIM* · \`${sessId}\``,
            `> Dari: *${alias}*`,
            `>`,
            ...messageBody.split(/\r?\n/).map((line) => `> ${line}`),
            `>`,
            `> Balas pesan ini (reply) atau ketik \`.balasmenfess <pesan>\` untuk membalas anonim.`,
            `> Ketik \`.stopmenfess\` untuk mengakhiri sesi ini.`
        ].join('\n');

        let sentMsg;
        try {
            sentMsg = await sock.sendMessage(targetJid, { text: receiverText });
        } catch (err) {
            return replyText(`❌ Gagal mengirim menfess ke *${targetDigits}*: ${err?.message || 'nomor tidak dapat dihubungi'}`);
        }

        senderCooldownMap.set(senderClean, now);

        const sess = {
            id: sessId,
            senderJid: senderClean,
            senderAltJid: senderAltClean,
            targetJid: normalizeParticipantJid(targetJid),
            alias,
            createdAt: now,
            updatedAt: now,
            closed: false
        };
        store.sessions[sessId] = sess;
        store.activeByParticipant[senderClean] = sessId;
        if (senderAltClean) store.activeByParticipant[senderAltClean] = sessId;
        store.activeByParticipant[sess.targetJid] = sessId;
        if (sentMsg?.key?.id) {
            store.messageIndex[sentMsg.key.id] = sessId;
        }
        writeMenfessStore(store);

        return replyText([
            `✅ *Menfess Berhasil Terkirim!*`,
            `> Kode Sesi: \`${sessId}\``,
            `> Tujuan: *${targetDigits}*`,
            `> Samaran: *${alias}*`,
            `>`,
            `> Jika penerima membalas pesanmu, balasannya akan otomatis diteruskan ke sini.`
        ].join('\n'));
    }

    return false;
}

async function forwardMenfessReply({ sock, senderClean, senderAltClean, sess, store, replyBody }) {
    const senderCandidates = [senderClean, senderAltClean].filter(Boolean);
    const isOriginSender = [sess.senderJid, sess.senderAltJid]
        .map(normalizeParticipantJid)
        .filter(Boolean)
        .some((jid) => senderCandidates.includes(jid));

    const recipientJid = isOriginSender ? sess.targetJid : sess.senderJid;
    const roleLabel = isOriginSender ? `${sess.alias || 'Pengirim Rahasia'}` : 'Penerima Menfess';
    const cleanBody = String(replyBody || '').trim().slice(0, 1200);
    if (!cleanBody) return { ok: false, error: 'Pesan balasan kosong.' };

    try {
        const sent = await sock.sendMessage(recipientJid, {
            text: [
                `💬 *BALASAN MENFESS ANONIM* · \`${sess.id}\``,
                `> Dari: *${roleLabel}*`,
                `>`,
                ...cleanBody.split(/\r?\n/).map((line) => `> ${line}`),
                `>`,
                `> Reply pesan ini atau ketik \`.balasmenfess <pesan>\` untuk membalas lagi · \`.stopmenfess\` untuk berhenti.`
            ].join('\n')
        });
        sess.updatedAt = Date.now();
        if (sent?.key?.id) store.messageIndex[sent.key.id] = sess.id;
        store.activeByParticipant[normalizeParticipantJid(sess.senderJid)] = sess.id;
        if (sess.senderAltJid) store.activeByParticipant[normalizeParticipantJid(sess.senderAltJid)] = sess.id;
        store.activeByParticipant[normalizeParticipantJid(sess.targetJid)] = sess.id;
        writeMenfessStore(store);
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err?.message || 'gagal mengirim pesan' };
    }
}

export async function handleIncomingMenfessReply({ sock, msg, from, senderJid, senderAltJid = '', text = '', isGroup = false }) {
    if (isGroup || !text || /^[!.\/#]/.test(text.trim())) return false;
    const { stanzaId } = getQuotedInfo(msg);
    if (!stanzaId) return false;

    const store = readMenfessStore();
    if (!store.messageIndex[stanzaId]) return false;

    const senderClean = normalizeParticipantJid(senderJid || from);
    const senderAltClean = normalizeParticipantJid(senderAltJid || '');
    const sess = findSessionForParticipant(store, [senderClean, senderAltClean, from], stanzaId);
    if (!sess) return false;

    const res = await forwardMenfessReply({ sock, senderClean, senderAltClean, sess, store, replyBody: text.trim() });
    if (res.ok) {
        await sock.sendMessage(from, { react: { text: '💌', key: msg.key } }).catch(() => {});
        await sock.sendMessage(from, {
            text: `💌 Balasan anonimmu diteruskan (sesi \`${sess.id}\`).`
        }, { quoted: msg }).catch(() => {});
        return true;
    }
    return false;
}
