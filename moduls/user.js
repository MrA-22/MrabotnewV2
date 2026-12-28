import fs from 'fs';

const USER_DB_PATH = './database/user.json';

function readUserDBSafe() {
    try {
        return JSON.parse(fs.readFileSync(USER_DB_PATH, 'utf-8') || '{}');
    } catch {
        return {};
    }
}

export function cleanUserDigits(rawId = '') {
    return String(rawId || '')
        .replace(/:.*/g, '')
        .replace(/@s\.whatsapp\.net$/i, '')
        .replace(/@lid$/i, '')
        .replace(/@c\.us$/i, '')
        .replace(/[^0-9]/g, '');
}

// Mendapatkan ID mentah dari msg (tidak dibersihkan)
export function getSenderRawId(msg) {
    const isGroup = msg?.key?.remoteJid?.endsWith('@g.us');
    return (isGroup ? (msg?.key?.participant || msg?.participant) : msg?.key?.remoteJid) || '';
}

export function unwrapMessageContent(msg) {
    let m = msg?.message;
    for (let i = 0; i < 4 && m; i++) {
        if (m.ephemeralMessage?.message) m = m.ephemeralMessage.message;
        else if (m.viewOnceMessage?.message) m = m.viewOnceMessage.message;
        else if (m.viewOnceMessageV2?.message) m = m.viewOnceMessageV2.message;
        else if (m.viewOnceMessageV2Extension?.message) m = m.viewOnceMessageV2Extension.message;
        else break;
    }
    return m || {};
}

export function getMessageContextInfo(msg) {
    const m = unwrapMessageContent(msg);
    return (
        m?.extendedTextMessage?.contextInfo ||
        m?.imageMessage?.contextInfo ||
        m?.videoMessage?.contextInfo ||
        m?.audioMessage?.contextInfo ||
        m?.documentMessage?.contextInfo ||
        m?.stickerMessage?.contextInfo ||
        null
    );
}

function findBestMatchingKeyInDB(userDB, candidateIds = []) {
    const cleanCandidates = new Set();
    const rawCandidates = new Set();

    for (const id of candidateIds) {
        if (!id) continue;
        const stripped = String(id).replace(/:.*/g, '').trim();
        const digits = cleanUserDigits(stripped);
        if (stripped) rawCandidates.add(stripped);
        if (digits) {
            cleanCandidates.add(digits);
            rawCandidates.add(`${digits}@s.whatsapp.net`);
            rawCandidates.add(`${digits}@lid`);
        }
    }

    if (!cleanCandidates.size && !rawCandidates.size) return null;

    let stubMatch = null;

    // 1) Direct key check (prioritize registered entry with umur)
    for (const digits of cleanCandidates) {
        if (userDB[digits]) {
            if (userDB[digits]?.umur) return digits;
            if (!stubMatch) stubMatch = digits;
        }
    }

    // 2) Search user.ids across all entries (prioritize registered entry with umur)
    for (const [key, user] of Object.entries(userDB)) {
        if (!user || typeof user !== 'object') continue;
        const keyDigits = cleanUserDigits(key);
        const ids = Array.isArray(user.ids) ? user.ids : [];
        let matched = cleanCandidates.has(keyDigits) || rawCandidates.has(key);
        if (!matched) {
            for (const entryId of ids) {
                const entryStripped = String(entryId || '').replace(/:.*/g, '').trim();
                const entryDigits = cleanUserDigits(entryStripped);
                if (rawCandidates.has(entryStripped) || (entryDigits && cleanCandidates.has(entryDigits))) {
                    matched = true;
                    break;
                }
            }
        }
        if (matched) {
            if (user.umur) return key;
            if (!stubMatch) stubMatch = key;
        }
    }

    return stubMatch;
}

// Fungsi sinkron lama (tetap kompatibel), ditingkatkan agar cek @lid, :device, dan user.ids + prioritaskan akun terdaftar
export function resolveToMainId(rawId, extraAltId = '') {
    const userDB = readUserDBSafe();
    return findBestMatchingKeyInDB(userDB, [rawId, extraAltId]);
}

/**
 * Resolusi ID user lintas @lid <-> @s.whatsapp.net menggunakan:
 * 1) Database key & user.ids (utamakan akun terdaftar yang punya `umur`)
 * 2) sock.signalRepository.lidMapping (getPNForLID / getLIDForPN)
 * 3) groupMetadata(from).participants (id/jid/lid/phoneNumber)
 * 4) Fallback nama persis (untuk mention teks polos seperti @Andikaanochi tanpa mentionedJid)
 */
export async function resolveUserKeySmart(sock, from, rawId, userDB = null, { extraAltIds = [], fallbackName = '' } = {}) {
    const db = userDB || readUserDBSafe();
    const candidates = [rawId, ...extraAltIds].filter(Boolean);
    const expanded = new Set(candidates.map(x => String(x).replace(/:.*/g, '').trim()).filter(Boolean));

    // Step 1: fast local check — return immediately if already matches a REGISTERED account
    const localKey = findBestMatchingKeyInDB(db, [...expanded]);
    if (localKey && db[localKey]?.umur) return localKey;

    // Step 2: expand via Baileys lidMapping
    const mapping = sock?.signalRepository?.lidMapping;
    if (mapping) {
        for (const cand of [...expanded]) {
            const digits = cleanUserDigits(cand);
            if (!digits) continue;
            const asLid = cand.endsWith('@lid') ? cand : `${digits}@lid`;
            const asPn = cand.endsWith('@s.whatsapp.net') ? cand : `${digits}@s.whatsapp.net`;
            try {
                if (typeof mapping.getPNForLID === 'function') {
                    const pn = await mapping.getPNForLID(asLid);
                    if (pn) expanded.add(String(pn).replace(/:.*/g, '').trim());
                }
            } catch {}
            try {
                if (typeof mapping.getLIDForPN === 'function') {
                    const lid = await mapping.getLIDForPN(asPn);
                    if (lid) expanded.add(String(lid).replace(/:.*/g, '').trim());
                }
            } catch {}
        }
    }

    const mappedKey = findBestMatchingKeyInDB(db, [...expanded]);
    if (mappedKey && db[mappedKey]?.umur) return mappedKey;

    // Step 3: expand via groupMetadata participants (Baileys v6/v7 attaches id/lid/phoneNumber/jid)
    if (from && String(from).endsWith('@g.us') && typeof sock?.groupMetadata === 'function') {
        const targetDigits = new Set([...expanded].map(cleanUserDigits).filter(Boolean));
        const targetNameLower = String(fallbackName || '').trim().toLowerCase();
        try {
            const meta = await sock.groupMetadata(from);
            const participants = Array.isArray(meta?.participants) ? meta.participants : [];
            for (const p of participants) {
                const pIds = [p?.id, p?.jid, p?.lid, p?.phoneNumber].filter(Boolean).map(x => String(x).replace(/:.*/g, '').trim());
                const pDigits = pIds.map(cleanUserDigits).filter(Boolean);
                const idMatch = pDigits.some(d => targetDigits.has(d));
                const nameMatch = targetNameLower && [p?.notify, p?.name, p?.verifiedName]
                    .some(n => String(n || '').trim().toLowerCase() === targetNameLower);
                if (idMatch || nameMatch) {
                    for (const pid of pIds) expanded.add(pid);
                }
            }
        } catch {}
    }

    const groupMappedKey = findBestMatchingKeyInDB(db, [...expanded]);
    if (groupMappedKey && db[groupMappedKey]?.umur) return groupMappedKey;

    // Step 4: fallback by exact name / pushName in userDB (when tagged as plain text @Name)
    const nameLower = String(fallbackName || '').trim().toLowerCase();
    if (nameLower && nameLower.length >= 2) {
        let stubNameKey = null;
        for (const [key, user] of Object.entries(db)) {
            if (!user || typeof user !== 'object') continue;
            const match = [user.name, user.pushName].some(
                n => String(n || '').trim().toLowerCase() === nameLower
            );
            if (match) {
                if (user.umur) return key;
                if (!stubNameKey) stubNameKey = key;
            }
        }
        if (stubNameKey && !groupMappedKey) return stubNameKey;
    }

    return groupMappedKey || mappedKey || localKey || null;
}
