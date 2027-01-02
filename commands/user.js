import { getAllUserData, setAllUserData } from '../lib/userDB.js';
import { generateProfileCard } from '../lib/profileCard.js';
import { getProfileCardDesign, resolveProfileCardBgBuffer } from '../lib/profileCardConfig.js';
import {
    claimDailyReward,
    getDailyRewardPreview,
    getShopCatalog,
    buyShopItem,
    getUserUnlockedShopItems,
    formatRupiah
} from '../lib/economyShop.js';
import {
    cleanUserDigits,
    getSenderRawId,
    unwrapMessageContent,
    getMessageContextInfo,
    resolveUserKeySmart,
    resolveTargetIdentity
} from '../moduls/user.js';
import fetch from 'node-fetch';

const OWNER = [
    "6281344195326",   // nomor asli
    "98321163149341"   // id dari bot
];

export const OWNER_NAME = "Mr. A";
export const OWNER_AGE = 24;
const UNLIMITED_LIMIT = 999999;

const xpCooldownMap = new Map();
const XP_COOLDOWN_MS = 30_000;

function extractSenderId(msg) {
    try {
        return getSenderRawId(msg) || null;
    } catch {
        return null;
    }
}

function getParticipantAlt(msg) {
    return msg?.key?.participantAlt || msg?.participantAlt || '';
}

function isUnlimited(value) {
    return Number(value) >= UNLIMITED_LIMIT;
}

function appendUniqueIds(userObj, ...rawIds) {
    if (!userObj || typeof userObj !== 'object') return false;
    const current = Array.isArray(userObj.ids) ? [...userObj.ids] : [];
    const seen = new Set(current.map(x => String(x || '').replace(/:.*/g, '').trim()).filter(Boolean));
    let changed = false;

    for (const id of rawIds) {
        const cleaned = String(id || '').replace(/:.*/g, '').trim();
        if (!cleaned || cleaned === 'status@broadcast' || seen.has(cleaned)) continue;
        seen.add(cleaned);
        current.push(cleaned);
        changed = true;
    }

    if (changed) userObj.ids = current;
    return changed;
}

function getMessageText(msg) {
    const m = unwrapMessageContent(msg);
    return (
        m?.conversation ||
        m?.extendedTextMessage?.text ||
        m?.imageMessage?.caption ||
        m?.videoMessage?.caption ||
        ""
    );
}

function normalizePhoneTokenToJid(token = '') {
    const raw = String(token || '').trim().replace(/^@+/, '').replace(/[\s\-()]/g, '');
    if (/^\+?62\d{7,13}$/.test(raw)) {
        return `${raw.replace(/^\+/, '')}@s.whatsapp.net`;
    }
    if (/^08\d{7,12}$/.test(raw)) {
        return `62${raw.slice(1)}@s.whatsapp.net`;
    }
    return '';
}

function isPhoneLikeToken(token = '') {
    const s = String(token || '').trim();
    if (!s || s.startsWith('@')) return false;
    return Boolean(normalizePhoneTokenToJid(s));
}

function extractTargetRef(msg, args = []) {
    const contextInfo = getMessageContextInfo(msg);
    const mentionedJid = contextInfo?.mentionedJid?.[0] || '';
    if (mentionedJid) {
        const text = getMessageText(msg);
        const plainMatch = text.match(/@([^\s@]+)/);
        const cleanedPlain = plainMatch ? plainMatch[1].replace(/^~+/, '').trim() : '';
        const fallbackName = cleanedPlain && !/^\d+$/.test(cleanedPlain) ? cleanedPlain : '';
        return { rawId: mentionedJid, fallbackName, mentionJid: mentionedJid };
    }

    if (contextInfo?.participant) {
        const repliedId = contextInfo.participant;
        return { rawId: repliedId, fallbackName: '', mentionJid: repliedId };
    }

    const joined = Array.isArray(args) ? args.join(' ') : '';
    const digitMatch = joined.match(/@(\d{5,20})/);
    if (digitMatch) {
        const digits = digitMatch[1].startsWith('08') ? `62${digitMatch[1].slice(1)}` : digitMatch[1];
        const jid = `${digits}@s.whatsapp.net`;
        return { rawId: jid, fallbackName: '', mentionJid: jid };
    }

    if (Array.isArray(args)) {
        for (const tok of args) {
            const phoneJid = normalizePhoneTokenToJid(tok);
            if (phoneJid) {
                return { rawId: phoneJid, fallbackName: '', mentionJid: phoneJid };
            }
        }
    }

    const nameMatch = joined.match(/@([^\s@]+)/);
    if (nameMatch) {
        return { rawId: '', fallbackName: nameMatch[1].replace(/^~+/, '').trim(), mentionJid: '' };
    }

    return { rawId: '', fallbackName: '', mentionJid: '' };
}

function parseAmountArg(args = [], { allowZero = false } = {}) {
    if (!Array.isArray(args)) return null;
    for (const token of args) {
        const s = String(token || '').trim();
        if (!s || s.startsWith('@') || isPhoneLikeToken(s)) continue;
        if (/^\d+$/.test(s)) {
            const val = parseInt(s, 10);
            if (!Number.isFinite(val)) continue;
            if (allowZero ? val >= 0 : val > 0) return val;
        }
    }
    return null;
}

function buildMentionJid(targetKey, preferredJid = '', resolvedIds = []) {
    if (preferredJid && (preferredJid.endsWith('@s.whatsapp.net') || preferredJid.endsWith('@lid'))) {
        return preferredJid;
    }
    if (Array.isArray(resolvedIds)) {
        const pn = resolvedIds.find(id => String(id || '').endsWith('@s.whatsapp.net'));
        if (pn) return String(pn).replace(/:.*/g, '').trim();
        const lid = resolvedIds.find(id => String(id || '').endsWith('@lid'));
        if (lid) return String(lid).replace(/:.*/g, '').trim();
    }
    const digits = cleanUserDigits(targetKey);
    return digits ? `${digits}@s.whatsapp.net` : '';
}

function formatTargetTag(targetKey, mentionJid, userObj = null) {
    const tagDigits = cleanUserDigits(mentionJid || targetKey);
    const label = String(userObj?.name || userObj?.pushName || '').trim();
    const hasReadableLabel = label && label !== 'Unknown' && !/^\d{6,}$/.test(label);
    return {
        tagDigits,
        tagText: tagDigits ? `@${tagDigits}` : (hasReadableLabel ? label : 'User'),
        labelText: hasReadableLabel ? label : ''
    };
}

function resolveSyncKeyInDB(userDB, candidateIds = []) {
    const cleanSet = new Set();
    const rawSet = new Set();
    for (const id of candidateIds) {
        if (!id) continue;
        const stripped = String(id).replace(/:.*/g, '').trim();
        const digits = cleanUserDigits(stripped);
        if (stripped) rawSet.add(stripped);
        if (digits) cleanSet.add(digits);
    }
    if (!cleanSet.size && !rawSet.size) return null;

    let stub = null;
    for (const d of cleanSet) {
        if (userDB[d]) {
            if (userDB[d]?.umur) return d;
            if (!stub) stub = d;
        }
    }
    for (const [k, u] of Object.entries(userDB)) {
        if (!u || typeof u !== 'object') continue;
        const ids = Array.isArray(u.ids) ? u.ids : [];
        const matched = ids.some(e => {
            const s = String(e || '').replace(/:.*/g, '').trim();
            const d = cleanUserDigits(s);
            return rawSet.has(s) || (d && cleanSet.has(d));
        });
        if (matched) {
            if (u.umur) return k;
            if (!stub) stub = k;
        }
    }
    return stub;
}

async function resolveOrEnsureSender(sock, from, msg, userDB) {
    const rawId = extractSenderId(msg);
    const altId = getParticipantAlt(msg);
    if (!rawId && !altId) return { userKey: null, rawId: '', altId: '' };

    let userKey = await resolveUserKeySmart(sock, from, rawId, userDB, {
        extraAltIds: [altId].filter(Boolean)
    });

    const pushName = msg.pushName || 'Unknown';
    if (!userKey) {
        userKey = cleanUserDigits(altId && altId.endsWith('@s.whatsapp.net') ? altId : rawId);
        if (!userKey) return { userKey: null, rawId, altId };
        userDB[userKey] = {
            pushName,
            ids: []
        };
        appendUniqueIds(userDB[userKey], rawId, altId);
        setAllUserData(userDB);
    } else if (userDB[userKey]) {
        const changedIds = appendUniqueIds(userDB[userKey], rawId, altId);
        let changedName = false;
        if (pushName && pushName !== 'Unknown' && (!userDB[userKey].pushName || userDB[userKey].pushName === 'Unknown')) {
            userDB[userKey].pushName = pushName;
            changedName = true;
        }
        if (changedIds || changedName) {
            setAllUserData(userDB);
        }
    }

    return { userKey, rawId, altId };
}

async function ensureTargetUser(sock, from, targetRef, userDB) {
    const resolved = await resolveTargetIdentity(sock, from, targetRef.rawId, userDB, {
        fallbackName: targetRef.fallbackName
    });

    let targetKey = resolved.userKey;
    const allIds = [...new Set([targetRef.rawId, targetRef.mentionJid, ...(resolved.ids || [])].filter(Boolean))];

    if (!targetKey || !userDB[targetKey]) {
        // Jika target adalah mention/reply/nomor/kontak grup yang valid, buat akun penampung otomatis
        // sehingga limit langsung masuk dan tetap tersimpan saat user menjalankan !daftar nanti.
        if (!resolved.preferredKey) {
            return { targetKey: null, resolved, created: false };
        }
        targetKey = resolved.preferredKey;
        userDB[targetKey] = {
            pushName: resolved.displayName || targetRef.fallbackName || 'User',
            ids: [],
            Vidlimit: 0,
            xp: 0,
            saldo: 0
        };
        appendUniqueIds(userDB[targetKey], ...allIds);
        return { targetKey, resolved, created: true };
    }

    appendUniqueIds(userDB[targetKey], ...allIds);
    if (resolved.displayName && (!userDB[targetKey].pushName || userDB[targetKey].pushName === 'Unknown')) {
        userDB[targetKey].pushName = resolved.displayName;
    }
    return { targetKey, resolved, created: false };
}

async function resolveTargetForCommand(sock, from, msg, args, userDB, { allowZero = false } = {}) {
    const targetRef = extractTargetRef(msg, args);
    const amount = parseAmountArg(args, { allowZero });

    if (!targetRef.rawId && !targetRef.fallbackName) {
        return { error: "mention" };
    }

    if (amount === null) {
        return { error: "amount" };
    }

    const { targetKey, resolved, created } = await ensureTargetUser(sock, from, targetRef, userDB);
    if (!targetKey || !userDB[targetKey]) {
        return { error: "notfound", targetRef };
    }

    const mentionJid = buildMentionJid(targetKey, targetRef.mentionJid, resolved.ids);
    return { targetKey, amount, mentioned: mentionJid, targetRef, resolved, created };
}

export function isOwner(rawId, extraAltId = '') {
    const clean = cleanUserDigits(rawId);
    const cleanAlt = cleanUserDigits(extraAltId);
    return OWNER.includes(clean) || (Boolean(cleanAlt) && OWNER.includes(cleanAlt));
}

export function grantAutoXp(msg, amount = 3) {
    try {
        if (!msg?.key || msg.key.fromMe) return;
        const rawId = getSenderRawId(msg);
        const altId = getParticipantAlt(msg);
        if (!rawId || rawId === 'status@broadcast') return;

        const userDB = getAllUserData();
        const userKey = resolveSyncKeyInDB(userDB, [rawId, altId]);
        if (!userKey) return;

        const now = Date.now();
        const last = xpCooldownMap.get(userKey) || 0;
        if (now - last < XP_COOLDOWN_MS) return;

        const user = userDB[userKey];
        if (!user || !user.umur) return;

        xpCooldownMap.set(userKey, now);
        user.xp = Math.max(0, Number(user.xp) || 0) + Math.max(1, Number(amount) || 3);
        appendUniqueIds(user, rawId, altId);
        userDB[userKey] = user;
        setAllUserData(userDB);
    } catch {}
}

export const userCommands = async (sock, msg, from, _, cmd, args) => {
    const userDB = getAllUserData();
    const { userKey, rawId: senderRawId, altId: senderAltId } = await resolveOrEnsureSender(sock, from, msg, userDB);

    if (!userKey) {
        return sock.sendMessage(from, {
            text: `⚠️ Gagal membaca ID pengguna. Coba lagi atau kirim dari akun WhatsApp biasa.`,
        }, { quoted: msg });
    }

    if (cmd === "daftar") {
        if (userDB[userKey]?.umur) {
            return sock.sendMessage(from, {
                text: `🌸 *Sudah Terdaftar*\n\n> Akunmu sudah aktif.\n> Cek data pakai \`.profil\``
            }, { quoted: msg });
        }

        const [name, umur] = args.join(" ").split("|").map(v => v.trim());
        if (!name || !umur || isNaN(umur)) {
            return sock.sendMessage(from, {
                text: `✨ *Daftar Akun*\n\n> \`!daftar Arif | 20\``
            }, { quoted: msg });
        }

        userDB[userKey] = {
            ...userDB[userKey],
            name,
            umur: Number(umur),
            saldo: userDB[userKey]?.saldo || 500000,
            pasangan: userDB[userKey]?.pasangan || "",
            tanggalJadian: userDB[userKey]?.tanggalJadian || "",
            xp: userDB[userKey]?.xp || 0,
            Vidlimit: userDB[userKey]?.Vidlimit || 0,
            lastClaim: userDB[userKey]?.lastClaim || null
        };
        appendUniqueIds(userDB[userKey], senderRawId, senderAltId);
        setAllUserData(userDB);

        return sock.sendMessage(from, {
            text: `🌸 *Pendaftaran Berhasil*\n\n> Selamat datang, *${name}* ✨\n> Bonus saldo: *Rp 500.000*\n\n> Cek profil pakai \`.profil\``
        }, { quoted: msg });
    }

    if (cmd === "profil") {
        const targetRef = extractTargetRef(msg, args);
        let targetKey = userKey;
        let fetchJid = senderRawId || `${userKey}@s.whatsapp.net`;
        let isSelf = true;

        if (targetRef.rawId || targetRef.fallbackName) {
            isSelf = false;
            const resolvedTarget = await resolveUserKeySmart(sock, from, targetRef.rawId, userDB, {
                fallbackName: targetRef.fallbackName
            });
            targetKey = resolvedTarget || '';
            fetchJid = targetRef.mentionJid || (targetKey ? `${targetKey}@s.whatsapp.net` : '');
        }

        const data = targetKey ? userDB[targetKey] : null;
        if (!data) {
            return sock.sendMessage(from, {
                text: isSelf
                    ? `🌸 *Belum Terdaftar*\n\n> \`!daftar Nama | Umur\``
                    : `⚠️ Pengguna target belum terdaftar atau belum terdeteksi.`
            }, { quoted: msg });
        }

        if (!data.umur) {
            const savedLimit = Number(data.Vidlimit || 0);
            return sock.sendMessage(from, {
                text: isSelf
                    ? `🌸 *Belum Terdaftar*\n\n> \`!daftar Nama | Umur\`${savedLimit > 0 ? `\n> Limit tersimpan: *${isUnlimited(savedLimit) ? '∞ Unlimited' : savedLimit}*` : ''}`
                    : `⚠️ Pengguna target belum terdaftar.${savedLimit > 0 ? `\n> Limit tersimpan: *${isUnlimited(savedLimit) ? '∞ Unlimited' : savedLimit}*` : ''}`
            }, { quoted: msg });
        }

        let ppBuffer = null;
        if (fetchJid && fetchJid.endsWith("@lid") && sock.signalRepository?.lidMapping?.getPNForLID) {
            try {
                const pnJid = await sock.signalRepository.lidMapping.getPNForLID(fetchJid);
                if (pnJid) fetchJid = pnJid;
            } catch {}
        }

        const isOwnerTarget = isOwner(targetKey, fetchJid) || (
            isSelf && isOwner(senderRawId, senderAltId)
        );

        try {
            if (fetchJid) {
                const ppUrl = await sock.profilePictureUrl(fetchJid, "image");
                const res = await fetch(ppUrl);
                ppBuffer = Buffer.from(await res.arrayBuffer());
                if (!ppBuffer || ppBuffer.length === 0) throw new Error("Profile buffer kosong");
            }
        } catch (err) {
            console.log("Gagal ambil foto profil:", err.message);
            ppBuffer = null;
        }

        const profileData = isOwnerTarget
            ? { ...data, name: OWNER_NAME, umur: OWNER_AGE }
            : data;

        if (isOwnerTarget && (data.name !== OWNER_NAME || Number(data.umur) !== OWNER_AGE)) {
            userDB[targetKey] = {
                ...data,
                name: OWNER_NAME,
                umur: OWNER_AGE
            };
            setAllUserData(userDB);
        }

        let cardImage = ppBuffer;
        try {
            const activeBotId = sock?._botContext?.botId ? String(sock._botContext.botId) : '';
            const activeBotName = sock?._botContext?.botName ? String(sock._botContext.botName) : 'Stevia';
            const cardScope = isOwnerTarget
                ? 'owner'
                : (activeBotId ? `bot:${activeBotId}` : 'default_user');
            const cardDesign = getProfileCardDesign(cardScope, { fallbackToDefaultUser: !isOwnerTarget });
            const cardBgBuffer = resolveProfileCardBgBuffer(cardScope, cardDesign);
            cardImage = await generateProfileCard({
                data: profileData,
                ppBuffer,
                isOwner: isOwnerTarget,
                design: cardDesign,
                bgBuffer: cardBgBuffer,
                botName: activeBotName
            });
        } catch (cardErr) {
            console.error("Gagal render profile card:", cardErr.message);
        }

        const xpVal = Number(profileData.xp || 0);
        const levelVal = Math.floor(xpVal / 50) + 1;

        const profileText = `🪪 *${isOwnerTarget ? 'Profil Owner' : 'Profil Kamu'}*

> Nama · *${profileData.name || profileData.pushName}*${isOwnerTarget ? '\n> Title · *Owner*' : ''}
> Umur · *${profileData.umur || "-"}*
> Saldo · *Rp ${(profileData.saldo || 0).toLocaleString('id-ID')}*
> XP · *${isOwnerTarget ? 'MAX' : `${xpVal} (Lv. ${levelVal})`}*
> Limit Media · *${isOwnerTarget || isUnlimited(profileData.Vidlimit) ? '∞ Unlimited' : (profileData.Vidlimit || 0)}*
> Pasangan · *${profileData.pasangan || "Belum ada"}*
> Jadian · *${profileData.tanggalJadian || "Belum ada"}*${isOwnerTarget ? '' : '\n\n> _Naik XP: chat (+3), command (+5), `.lmclaim` & `!mancing` (+15)._'}`;

        return sock.sendMessage(from, {
            image: cardImage,
            caption: profileText
        }, { quoted: msg });
    }
};

export async function claimVidCommand({ sock, msg, from }) {
    const rawId = extractSenderId(msg);
    const altId = getParticipantAlt(msg);
    const userDB = getAllUserData();
    const userKey = await resolveUserKeySmart(sock, from, rawId, userDB, {
        extraAltIds: [altId].filter(Boolean)
    });
    const user = userKey ? userDB[userKey] : null;

    if (!user || !user.umur) {
        return sock.sendMessage(from, {
            text: `🌸 *Belum Terdaftar*\n\n> \`!daftar Nama | Umur\``,
        }, { quoted: msg });
    }

    appendUniqueIds(user, rawId, altId);

    const today = new Date().toISOString().split('T')[0];
    if (user.lastVidClaim === today) {
        return sock.sendMessage(from, {
            text: `✨ *Sudah Klaim Hari Ini*\n\n> Limit harianmu sudah diambil. Klaim lagi besok ya.`
        }, { quoted: msg });
    }

    user.Vidlimit = (Number(user.Vidlimit) || 0) + 10;
    user.xp = (Number(user.xp) || 0) + 15;
    user.lastVidClaim = today;
    userDB[userKey] = user;
    setAllUserData(userDB);

    return sock.sendMessage(from, {
        text: `🎁 *Klaim Harian Berhasil*\n\n> Bonus · *+10 Limit* & *+15 XP*\n> Sisa limit · *${isUnlimited(user.Vidlimit) ? '∞ Unlimited' : user.Vidlimit}*\n> Total XP · *${user.xp}*`
    }, { quoted: msg });
}

export async function tflimitCommand({ sock, msg, from, args }) {
    const rawId = extractSenderId(msg);
    const altId = getParticipantAlt(msg);
    const senderIsOwner = isOwner(rawId, altId);
    const userDB = getAllUserData();

    const userKey = await resolveUserKeySmart(sock, from, rawId, userDB, {
        extraAltIds: [altId].filter(Boolean)
    });
    let sender = userKey ? userDB[userKey] : null;

    if (!sender && !senderIsOwner) {
        return sock.sendMessage(from, {
            text: `🌸 *Belum Terdaftar*\n\n> \`!daftar Nama | Umur\``,
        }, { quoted: msg });
    }

    if (sender && !sender.umur && !senderIsOwner) {
        return sock.sendMessage(from, {
            text: `🌸 *Belum Terdaftar*\n\n> \`!daftar Nama | Umur\``,
        }, { quoted: msg });
    }

    const targetRef = extractTargetRef(msg, args);
    if (!targetRef.rawId && !targetRef.fallbackName) {
        return sock.sendMessage(from, {
            text: `💸 *Transfer Limit*\n\n> \`!tflimit @user 5\`\n> \`!tflimit 5 @user\`\n> \`!tflimit 5 0812xxxx\`\n> Atau reply pesan user dengan \`!tflimit 5\``
        }, { quoted: msg });
    }

    const amount = parseAmountArg(args, { allowZero: false });
    if (!amount || amount <= 0) {
        return sock.sendMessage(from, {
            text: `⚠️ Masukkan jumlah limit yang valid.\nContoh: !tflimit @user 5`
        }, { quoted: msg });
    }

    const { targetKey, resolved, created } = await ensureTargetUser(sock, from, targetRef, userDB);
    if (!targetKey || !userDB[targetKey]) {
        const hint = targetRef.fallbackName ? ` (*${targetRef.fallbackName}*)` : '';
        return sock.sendMessage(from, {
            text: `⚠️ User target${hint} belum ditemukan.\n📩 Tag langsung dari daftar kontak grup, reply pesannya, atau pakai nomor WA (contoh: *!tflimit ${amount} 0812xxxx*).`
        }, { quoted: msg });
    }

    if (userKey && targetKey === userKey) {
        return sock.sendMessage(from, {
            text: `⚠️ Tidak bisa transfer ke diri sendiri.`
        }, { quoted: msg });
    }

    const senderLimit = Number(sender?.Vidlimit || 0);
    const bypassBalance = senderIsOwner || isUnlimited(senderLimit);

    if (!bypassBalance && senderLimit < amount) {
        return sock.sendMessage(from, {
            text: `⚠️ *Limit Tidak Cukup*\n\n> Sisa limitmu saat ini: *${senderLimit}*.`
        }, { quoted: msg });
    }

    if (sender && !bypassBalance) {
        sender.Vidlimit = senderLimit - amount;
        appendUniqueIds(sender, rawId, altId);
        userDB[userKey] = sender;
    } else if (sender && userKey) {
        appendUniqueIds(sender, rawId, altId);
        userDB[userKey] = sender;
    }

    const target = userDB[targetKey];
    target.Vidlimit = (Number(target.Vidlimit) || 0) + amount;
    userDB[targetKey] = target;
    setAllUserData(userDB);

    const mentionJid = buildMentionJid(targetKey, targetRef.mentionJid, resolved.ids);
    const { tagText, labelText } = formatTargetTag(targetKey, mentionJid, target);
    const remainingLabel = bypassBalance ? '∞ Unlimited' : String(sender?.Vidlimit ?? 0);
    const senderLabel = senderIsOwner ? OWNER_NAME : (sender?.name || sender?.pushName || 'User');
    const pendingNote = !target.umur
        ? `\n\n> _Target belum \`!daftar\` — limit langsung tersimpan dan otomatis aktif saat dia daftar._`
        : '';

    return sock.sendMessage(from, {
        text: `💸 *Transfer Limit Berhasil*\n\n> Dari · *${senderLabel}*\n> Ke · ${tagText}${labelText ? ` (${labelText})` : ''}\n> Jumlah · *${amount} limit*\n> Total target · *${isUnlimited(target.Vidlimit) ? '∞ Unlimited' : target.Vidlimit}*\n> Sisa limitmu · *${remainingLabel}*${pendingNote}`,
        mentions: mentionJid ? [mentionJid] : []
    }, { quoted: msg });
}

export async function addLimitCommand({ sock, msg, from, args }) {
    const rawId = extractSenderId(msg);
    const altId = getParticipantAlt(msg);

    if (!isOwner(rawId, altId)) {
        return sock.sendMessage(from, { text: "❌ Khusus owner." }, { quoted: msg });
    }

    const userDB = getAllUserData();
    const { targetKey, amount, mentioned, error, targetRef } = await resolveTargetForCommand(sock, from, msg, args, userDB, { allowZero: false });

    if (error === "mention") return sock.sendMessage(from, { text: "❌ Tag/reply user atau tulis nomor WA.\nContoh: !addlimit @user 10" }, { quoted: msg });
    if (error === "notfound") return sock.sendMessage(from, { text: `❌ User target${targetRef?.fallbackName ? ` (*${targetRef.fallbackName}*)` : ''} tidak ditemukan. Tag dari daftar grup, reply pesan, atau pakai nomor WA.` }, { quoted: msg });
    if (error === "amount") return sock.sendMessage(from, { text: "❌ Jumlah tidak valid.\nContoh: !addlimit @user 10" }, { quoted: msg });

    const target = userDB[targetKey];
    target.Vidlimit = (Number(target.Vidlimit) || 0) + amount;
    userDB[targetKey] = target;
    setAllUserData(userDB);

    const { tagText, labelText } = formatTargetTag(targetKey, mentioned, target);
    return sock.sendMessage(from, {
        text: `✅ +${amount} limit ke ${tagText}${labelText ? ` (${labelText})` : ''}\n📦 Total: ${isUnlimited(target.Vidlimit) ? '∞ Unlimited' : target.Vidlimit}`,
        mentions: mentioned ? [mentioned] : []
    }, { quoted: msg });
}

export async function setLimitCommand({ sock, msg, from, args }) {
    const rawId = extractSenderId(msg);
    const altId = getParticipantAlt(msg);

    if (!isOwner(rawId, altId)) {
        return sock.sendMessage(from, {
            text: "❌ Khusus owner."
        }, { quoted: msg });
    }

    const userDB = getAllUserData();
    const targetRef = extractTargetRef(msg, args);
    const amount = parseAmountArg(args, { allowZero: true });

    if (amount === null || amount < 0) {
        return sock.sendMessage(from, {
            text: "❌ Masukkan jumlah yang valid.\nContoh:\n• !setlimit 100\n• !setlimit 0\n• !setlimit @user 50"
        }, { quoted: msg });
    }

    if (targetRef.rawId || targetRef.fallbackName) {
        const { targetKey, resolved } = await ensureTargetUser(sock, from, targetRef, userDB);

        if (!targetKey || !userDB[targetKey]) {
            return sock.sendMessage(from, {
                text: `❌ User target${targetRef.fallbackName ? ` (*${targetRef.fallbackName}*)` : ''} tidak ditemukan. Tag dari daftar grup, reply pesan, atau pakai nomor WA.`
            }, { quoted: msg });
        }

        const target = userDB[targetKey];
        target.Vidlimit = amount;
        userDB[targetKey] = target;
        setAllUserData(userDB);

        const mentionJid = buildMentionJid(targetKey, targetRef.mentionJid, resolved.ids);
        const { tagText, labelText } = formatTargetTag(targetKey, mentionJid, target);
        return sock.sendMessage(from, {
            text: `✨ *Set Limit Berhasil*\n\n> User · ${tagText}${labelText ? ` (${labelText})` : ''}\n> Limit · *${isUnlimited(amount) ? '∞ Unlimited' : amount}*`,
            mentions: mentionJid ? [mentionJid] : []
        }, { quoted: msg });
    }

    const { userKey } = await resolveOrEnsureSender(sock, from, msg, userDB);
    if (!userKey) {
        return sock.sendMessage(from, {
            text: "⚠️ Gagal membaca ID owner."
        }, { quoted: msg });
    }

    if (!userDB[userKey]) {
        userDB[userKey] = {
            pushName: msg.pushName || OWNER_NAME,
            ids: []
        };
    }

    appendUniqueIds(userDB[userKey], rawId, altId);
    userDB[userKey].Vidlimit = amount;
    setAllUserData(userDB);

    return sock.sendMessage(from, {
        text: `✨ *Set Limit Owner*\n\n> Limitmu · *${isUnlimited(amount) ? '∞ Unlimited' : amount}*`
    }, { quoted: msg });
}

export async function remLimitCommand({ sock, msg, from, args }) {
    const rawId = extractSenderId(msg);
    const altId = getParticipantAlt(msg);

    if (!isOwner(rawId, altId)) {
        return sock.sendMessage(from, { text: "❌ Khusus owner." }, { quoted: msg });
    }

    const userDB = getAllUserData();
    const { targetKey, amount, mentioned, error, targetRef } = await resolveTargetForCommand(sock, from, msg, args, userDB, { allowZero: false });

    if (error === "mention") return sock.sendMessage(from, { text: "❌ Tag/reply user atau tulis nomor WA.\nContoh: !remlimit @user 5" }, { quoted: msg });
    if (error === "notfound") return sock.sendMessage(from, { text: `❌ User target${targetRef?.fallbackName ? ` (*${targetRef.fallbackName}*)` : ''} tidak ditemukan. Tag dari daftar grup, reply pesan, atau pakai nomor WA.` }, { quoted: msg });
    if (error === "amount") return sock.sendMessage(from, { text: "❌ Jumlah tidak valid.\nContoh: !remlimit @user 5" }, { quoted: msg });

    const target = userDB[targetKey];
    target.Vidlimit = Math.max(0, (Number(target.Vidlimit) || 0) - amount);
    userDB[targetKey] = target;
    setAllUserData(userDB);

    const { tagText, labelText } = formatTargetTag(targetKey, mentioned, target);
    return sock.sendMessage(from, {
        text: `✅ -${amount} limit dari ${tagText}${labelText ? ` (${labelText})` : ''}\n📦 Sisa: ${isUnlimited(target.Vidlimit) ? '∞ Unlimited' : target.Vidlimit}`,
        mentions: mentioned ? [mentioned] : []
    }, { quoted: msg });
}

// ==================== DAILY STREAK, TOKO & KOLEKSI ====================

function resolveActiveUserRecord(userDB, msg) {
    const rawId = extractSenderId(msg);
    const altId = getParticipantAlt(msg);
    const key = resolveUserKeySmart(userDB, rawId, altId);
    const isOwnerUser = isOwner(rawId, altId);
    return { rawId, altId, key, isOwnerUser };
}

export async function dailyCommand({ sock, msg, from }) {
    const userDB = getAllUserData();
    const { rawId, altId, key } = resolveActiveUserRecord(userDB, msg);

    if (!key) {
        return sock.sendMessage(from, {
            text: `⚠️ *BELUM TERDAFTAR*\n> Kamu belum terdaftar di sistem.\n> Ketik \`!daftar Nama | Umur\` dulu ya.`
        }, { quoted: msg });
    }

    appendUniqueIds(userDB[key], rawId, altId);
    const result = claimDailyReward(userDB, key);

    if (!result.ok && result.reason === 'already_claimed') {
        const nextPreview = getDailyRewardPreview(result.streak + 1);
        return sock.sendMessage(from, {
            text: `🕒 *DAILY SUDAH DIKLAIM*\n> Streak kamu saat ini: *${result.streak} hari beruntun* 🔥\n> Hadiah berikutnya: *${formatRupiah(nextPreview.saldo)}* & *+${nextPreview.xp} XP*\n> Klaim lagi besok setelah jam 00.00 WIB ya!`
        }, { quoted: msg });
    }

    setAllUserData(userDB);
    const bonusLine = result.isSevenDayBonus
        ? `\n> 🎊 *BONUS 7 HARI:* +${formatRupiah(50000)} ekstra!`
        : '';

    return sock.sendMessage(from, {
        text: `🎁 *KLAIM DAILY BERHASIL*\n> Streak: *${result.streak} hari beruntun* 🔥 (Hari ke-${result.cycleDay}/7)\n> Hadiah Saldo: *+${formatRupiah(result.saldoAdded)}*\n> Hadiah XP: *+${result.xpAdded} XP*${bonusLine}\n> Total Saldo: *${formatRupiah(result.newSaldo)}*\n>\n> Belanjakan saldomu di *\`!toko\`* untuk tema & stiker profil card!`
    }, { quoted: msg });
}

export async function tokoCommand({ sock, msg, from }) {
    const userDB = getAllUserData();
    const { key, isOwnerUser } = resolveActiveUserRecord(userDB, msg);
    const userObj = key ? userDB[key] : null;
    const catalog = getShopCatalog(userObj, { isOwner: isOwnerUser });

    const themes = catalog.filter((i) => i.kind === 'theme');
    const stickers = catalog.filter((i) => i.kind === 'sticker');
    const saldoText = isOwnerUser ? '∞ Unlimited (Owner)' : (userObj ? formatRupiah(userObj.saldo) : 'Belum terdaftar');

    const formatRow = (item) => {
        const status = item.unlocked ? '✅ Dimiliki' : formatRupiah(item.price);
        return `> \`${item.code}.\` *${item.name}* — ${status}\n>    _${item.description}_`;
    };

    const text = [
        `🛒 *TOKO PROFIL CARD*`,
        `> Saldo kamu: *${saldoText}*`,
        `>`,
        `*🎨 Tema Latar Eksklusif*`,
        ...themes.map(formatRow),
        `>`,
        `*✨ Stiker Vektor Eksklusif*`,
        ...stickers.map(formatRow),
        `>`,
        `> Beli: \`!beli <nomor/nama>\` (contoh: \`!beli 1\`)`,
        `> Lihat koleksimu: \`!koleksi\``,
        `> Item yang dibeli otomatis terbuka di *Studio Profil Card*!`
    ].join('\n');

    return sock.sendMessage(from, { text }, { quoted: msg });
}

export async function beliCommand({ sock, msg, from, args }) {
    const query = Array.isArray(args) ? args.join(' ').trim() : String(args || '').trim();
    if (!query) {
        return sock.sendMessage(from, {
            text: `🛒 *BELI ITEM*\n> Tulis nomor atau nama item yang mau dibeli.\n> Contoh: \`!beli 1\` atau \`!beli aurora_pastel\`\n> Lihat daftar item: \`!toko\``
        }, { quoted: msg });
    }

    const userDB = getAllUserData();
    const { rawId, altId, key, isOwnerUser } = resolveActiveUserRecord(userDB, msg);

    if (!key) {
        return sock.sendMessage(from, {
            text: `⚠️ *BELUM TERDAFTAR*\n> Kamu belum terdaftar di sistem.\n> Ketik \`!daftar Nama | Umur\` dulu ya.`
        }, { quoted: msg });
    }

    if (isOwnerUser) {
        return sock.sendMessage(from, {
            text: `👑 *AKSES OWNER*\n> Semua tema & stiker eksklusif sudah terbuka otomatis untuk Owner!`
        }, { quoted: msg });
    }

    appendUniqueIds(userDB[key], rawId, altId);
    const result = buyShopItem(userDB, key, query);

    if (!result.ok) {
        if (result.reason === 'not_found') {
            return sock.sendMessage(from, {
                text: `❌ *ITEM TIDAK DITEMUKAN*\n> "${query}" tidak ada di katalog.\n> Cek nomor item di \`!toko\`.`
            }, { quoted: msg });
        }
        if (result.reason === 'already_owned') {
            return sock.sendMessage(from, {
                text: `✅ *SUDAH DIMILIKI*\n> *${result.item.name}* sudah ada di koleksimu!\n> Langsung pakai di Studio Desain Profil Card.`
            }, { quoted: msg });
        }
        if (result.reason === 'insufficient_saldo') {
            return sock.sendMessage(from, {
                text: `💸 *SALDO KURANG*\n> Harga *${result.item.name}*: *${formatRupiah(result.item.price)}*\n> Saldo kamu: *${formatRupiah(result.saldo)}*\n> Kurang: *${formatRupiah(result.shortage)}*\n>\n> Klaim \`!daily\` atau main \`!mancing\` / \`!slot\` untuk tambah saldo!`
            }, { quoted: msg });
        }
        return sock.sendMessage(from, {
            text: `❌ *GAGAL MEMBELI*\n> Terjadi kendala, silakan coba lagi.`
        }, { quoted: msg });
    }

    setAllUserData(userDB);
    return sock.sendMessage(from, {
        text: `🎉 *PEMBELIAN BERHASIL*\n> Item: *${result.item.name}*\n> Harga: *${formatRupiah(result.item.price)}*\n> Sisa Saldo: *${formatRupiah(result.newSaldo)}*\n>\n> Item otomatis terbuka di *Studio Desain Profil Card* dashboard kamu! ✨`
    }, { quoted: msg });
}

export async function koleksiCommand({ sock, msg, from }) {
    const userDB = getAllUserData();
    const { key, isOwnerUser } = resolveActiveUserRecord(userDB, msg);

    if (!key && !isOwnerUser) {
        return sock.sendMessage(from, {
            text: `⚠️ *BELUM TERDAFTAR*\n> Ketik \`!daftar Nama | Umur\` dulu ya.`
        }, { quoted: msg });
    }

    const userObj = key ? userDB[key] : null;
    const ownedIds = getUserUnlockedShopItems(userObj, { isOwner: isOwnerUser });
    const catalog = getShopCatalog(userObj, { isOwner: isOwnerUser });
    const ownedItems = catalog.filter((i) => i.unlocked);
    const streak = Math.max(0, Number(userObj?.dailyStreak) || 0);

    if (!ownedItems.length) {
        return sock.sendMessage(from, {
            text: `🎒 *KOLEKSI ITEM*\n> Streak Daily: *${streak} hari* 🔥\n> Kamu belum memiliki item eksklusif.\n>\n> Klaim \`!daily\` & kumpulkan saldo untuk beli tema/stiker di \`!toko\`!`
        }, { quoted: msg });
    }

    const lines = ownedItems.map((item) => `> ${item.kind === 'theme' ? '🎨' : '✨'} *${item.name}*`);
    return sock.sendMessage(from, {
        text: [
            `🎒 *KOLEKSI ITEM (${ownedIds.length}/${catalog.length})*`,
            `> Saldo: *${isOwnerUser ? '∞ Unlimited' : formatRupiah(userObj?.saldo || 0)}*`,
            `> Streak Daily: *${streak} hari* 🔥`,
            `>`,
            ...lines,
            `>`,
            `> Pasang di *Studio Desain Profil Card* lewat dashboard web.`
        ].join('\n')
    }, { quoted: msg });
}