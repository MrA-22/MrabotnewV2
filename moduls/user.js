import fs from 'fs';
import { extractMessageContent } from '@whiskeysockets/baileys';
import { findContactIdsByName, getCachedContactName } from '../lib/contactCache.js';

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
    let m = extractMessageContent(msg?.message) || msg?.message;
    for (let i = 0; i < 4 && m; i++) {
        if (m.ephemeralMessage?.message) m = m.ephemeralMessage.message;
        else if (m.viewOnceMessage?.message) m = m.viewOnceMessage.message;
        else if (m.viewOnceMessageV2?.message) m = m.viewOnceMessageV2.message;
        else if (m.viewOnceMessageV2Extension?.message) m = m.viewOnceMessageV2Extension.message;
        else if (m.deviceSentMessage?.message) m = m.deviceSentMessage.message;
        else break;
    }
    return m || {};
}

export function getMessageContextInfo(msg) {
    const m = unwrapMessageContent(msg);
    if (m && typeof m === 'object') {
        const direct =
            m.extendedTextMessage?.contextInfo ||
            m.imageMessage?.contextInfo ||
            m.videoMessage?.contextInfo ||
            m.audioMessage?.contextInfo ||
            m.documentMessage?.contextInfo ||
            m.stickerMessage?.contextInfo ||
            null;
        if (direct) return direct;
        for (const val of Object.values(m)) {
            if (val && typeof val === 'object' && val.contextInfo) return val.contextInfo;
        }
    }
    return null;
}

export function normalizeLookupName(raw = '') {
    return String(raw || '').replace(/^[@~\s]+/, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function compactLookupKey(raw = '') {
    return normalizeLookupName(raw).replace(/[^a-z0-9]/g, '');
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
export async function resolveTargetIdentity(sock, from, rawId, userDB = null, { extraAltIds = [], fallbackName = '' } = {}) {
    const db = userDB || readUserDBSafe();
    const candidates = [rawId, ...extraAltIds].filter(Boolean);
    const expanded = new Set(candidates.map(x => String(x).replace(/:.*/g, '').trim()).filter(Boolean));
    let resolvedDisplayName = '';

    const cleanFallbackName = String(fallbackName || '').replace(/^[@~\s]+/, '').replace(/\s+/g, ' ').trim();
    const targetNameLower = normalizeLookupName(cleanFallbackName);
    const targetCompact = compactLookupKey(cleanFallbackName);

    const isIdMatched = (ids, targetDigits) => ids.some(pid => {
        const d = cleanUserDigits(pid);
        return Boolean(d) && targetDigits.has(d);
    });

    const pickPreferredKey = (idSet) => {
        let phoneDigits = '';
        let anyDigits = '';
        for (const item of idSet) {
            const s = String(item || '').trim();
            const d = cleanUserDigits(s);
            if (!d || d.length < 7) continue;
            if (!anyDigits) anyDigits = d;
            if (!s.endsWith('@lid') && s.endsWith('@s.whatsapp.net')) {
                phoneDigits = d;
                break;
            }
            if (!s.includes('@') && d.startsWith('62') && d.length <= 15 && !phoneDigits) {
                phoneDigits = d;
            }
        }
        return phoneDigits || anyDigits || '';
    };

    // Step 1: fast local check — return immediately if already matches a REGISTERED account
    const localKey = findBestMatchingKeyInDB(db, [...expanded]);
    if (localKey && db[localKey]?.umur) {
        return {
            userKey: localKey,
            ids: [...expanded],
            preferredKey: localKey,
            displayName: db[localKey]?.name || db[localKey]?.pushName || cleanFallbackName || ''
        };
    }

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
    if (mappedKey && db[mappedKey]?.umur) {
        return {
            userKey: mappedKey,
            ids: [...expanded],
            preferredKey: mappedKey,
            displayName: db[mappedKey]?.name || db[mappedKey]?.pushName || cleanFallbackName || ''
        };
    }

    // Step 3: expand via cached contact names (from pushName / contacts.upsert)
    if (targetNameLower && expanded.size === 0) {
        for (const cachedId of findContactIdsByName(cleanFallbackName)) {
            if (cachedId) expanded.add(String(cachedId).replace(/:.*/g, '').trim());
        }
    }

    // Step 4: expand via groupMetadata participants (Baileys v6/v7 attaches id/lid/phoneNumber/jid)
    if (from && String(from).endsWith('@g.us') && typeof sock?.groupMetadata === 'function') {
        const targetDigits = new Set([...expanded].map(cleanUserDigits).filter(Boolean));
        try {
            const meta = await sock.groupMetadata(from);
            const participants = Array.isArray(meta?.participants) ? meta.participants : [];
            const exactMatches = [];
            const compactMatches = [];
            for (const p of participants) {
                const pIds = [p?.id, p?.jid, p?.lid, p?.phoneNumber].filter(Boolean).map(x => String(x).replace(/:.*/g, '').trim());
                const idHit = targetDigits.size > 0 && isIdMatched(pIds, targetDigits);
                if (idHit) {
                    exactMatches.push({ p, pIds });
                    continue;
                }
                if (targetNameLower) {
                    const names = [p?.notify, p?.name, p?.verifiedName, getCachedContactName(pIds)].filter(Boolean);
                    if (names.some(n => normalizeLookupName(n) === targetNameLower)) {
                        exactMatches.push({ p, pIds });
                    } else if (targetCompact.length >= 3 && names.some(n => compactLookupKey(n) === targetCompact || compactLookupKey(n).includes(targetCompact))) {
                        compactMatches.push({ p, pIds });
                    }
                }
            }
            const chosen = exactMatches.length > 0 ? exactMatches : (compactMatches.length === 1 ? compactMatches : []);
            for (const { p, pIds } of chosen) {
                for (const pid of pIds) expanded.add(pid);
                if (!resolvedDisplayName) {
                    resolvedDisplayName = String(p?.notify || p?.name || p?.verifiedName || getCachedContactName(pIds) || '').trim();
                }
            }
        } catch {}
    }

    // Step 4b: run lidMapping again if groupMetadata/cache newly discovered IDs
    if (mapping && expanded.size > 0) {
        for (const cand of [...expanded]) {
            const digits = cleanUserDigits(cand);
            if (!digits) continue;
            if (cand.endsWith('@lid') && typeof mapping.getPNForLID === 'function') {
                try {
                    const pn = await mapping.getPNForLID(cand);
                    if (pn) expanded.add(String(pn).replace(/:.*/g, '').trim());
                } catch {}
            } else if (cand.endsWith('@s.whatsapp.net') && typeof mapping.getLIDForPN === 'function') {
                try {
                    const lid = await mapping.getLIDForPN(cand);
                    if (lid) expanded.add(String(lid).replace(/:.*/g, '').trim());
                } catch {}
            }
        }
    }

    const groupMappedKey = findBestMatchingKeyInDB(db, [...expanded]);
    if (groupMappedKey && db[groupMappedKey]?.umur) {
        return {
            userKey: groupMappedKey,
            ids: [...expanded],
            preferredKey: groupMappedKey,
            displayName: db[groupMappedKey]?.name || db[groupMappedKey]?.pushName || resolvedDisplayName || cleanFallbackName || ''
        };
    }

    // Step 5: fallback by exact or unique compact name / pushName in userDB
    if (targetNameLower && targetNameLower.length >= 2) {
        let stubNameKey = null;
        let compactHitKey = null;
        let compactHitCount = 0;
        for (const [key, user] of Object.entries(db)) {
            if (!user || typeof user !== 'object') continue;
            const names = [user.name, user.pushName].filter(Boolean);
            const exact = names.some(n => normalizeLookupName(n) === targetNameLower);
            if (exact) {
                if (user.umur) {
                    return {
                        userKey: key,
                        ids: [...expanded],
                        preferredKey: key,
                        displayName: user.name || user.pushName || cleanFallbackName
                    };
                }
                if (!stubNameKey) stubNameKey = key;
            } else if (targetCompact.length >= 3 && names.some(n => compactLookupKey(n) === targetCompact)) {
                compactHitCount += 1;
                compactHitKey = key;
            }
        }
        if (stubNameKey && !groupMappedKey) {
            return {
                userKey: stubNameKey,
                ids: [...expanded],
                preferredKey: stubNameKey,
                displayName: db[stubNameKey]?.name || db[stubNameKey]?.pushName || cleanFallbackName
            };
        }
        if (compactHitCount === 1 && compactHitKey && !groupMappedKey) {
            return {
                userKey: compactHitKey,
                ids: [...expanded],
                preferredKey: compactHitKey,
                displayName: db[compactHitKey]?.name || db[compactHitKey]?.pushName || cleanFallbackName
            };
        }
    }

    const finalKey = groupMappedKey || mappedKey || localKey || null;
    if (!resolvedDisplayName && expanded.size > 0) {
        resolvedDisplayName = String(getCachedContactName([...expanded]) || '').trim();
    }
    const preferredKey = finalKey || pickPreferredKey(expanded);

    return {
        userKey: finalKey,
        ids: [...expanded],
        preferredKey,
        displayName: (finalKey && (db[finalKey]?.name || db[finalKey]?.pushName)) || resolvedDisplayName || cleanFallbackName || ''
    };
}

export async function resolveUserKeySmart(sock, from, rawId, userDB = null, opts = {}) {
    const res = await resolveTargetIdentity(sock, from, rawId, userDB, opts);
    return res.userKey || null;
}
