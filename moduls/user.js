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

    // 1) Direct key check (prioritize registered entry)
    for (const digits of cleanCandidates) {
        if (userDB[digits]) {
            if (isUserRegistered(userDB[digits])) return digits;
            if (!stubMatch) stubMatch = digits;
        }
    }

    // 2) Search user.ids across all entries (prioritize registered entry)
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
            if (isUserRegistered(user)) return key;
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
    if (localKey && isUserRegistered(db[localKey])) {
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
    if (mappedKey && isUserRegistered(db[mappedKey])) {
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
    if (groupMappedKey && isUserRegistered(db[groupMappedKey])) {
        return {
            userKey: groupMappedKey,
            ids: [...expanded],
            preferredKey: groupMappedKey,
            displayName: db[groupMappedKey]?.name || db[groupMappedKey]?.pushName || resolvedDisplayName || cleanFallbackName || ''
        };
    }

    // Step 5: fallback by exact or unique compact/prefix name / pushName in userDB
    if (targetNameLower && targetNameLower.length >= 2) {
        let stubNameKey = null;
        const exactCompactHits = [];
        const prefixHits = [];
        for (const [key, user] of Object.entries(db)) {
            if (!user || typeof user !== 'object') continue;
            const names = [user.name, user.pushName]
                .filter(Boolean)
                .map(n => String(n).trim())
                .filter(n => n && n.toLowerCase() !== 'unknown');
            const exact = names.some(n => normalizeLookupName(n) === targetNameLower);
            if (exact) {
                if (isUserRegistered(user)) {
                    return {
                        userKey: key,
                        ids: [...expanded],
                        preferredKey: key,
                        displayName: user.name || user.pushName || cleanFallbackName
                    };
                }
                if (!stubNameKey) stubNameKey = key;
            } else if (targetCompact.length >= 3) {
                if (names.some(n => compactLookupKey(n) === targetCompact)) {
                    exactCompactHits.push({ key, user });
                } else if (names.some(n => {
                    const ck = compactLookupKey(n);
                    return ck && (ck.startsWith(targetCompact) || ck.includes(targetCompact));
                })) {
                    prefixHits.push({ key, user });
                }
            }
        }
        const registeredCompact = exactCompactHits.filter(h => isUserRegistered(h.user));
        const chosenCompact = registeredCompact.length === 1 ? registeredCompact[0] : (exactCompactHits.length === 1 ? exactCompactHits[0] : null);
        if (chosenCompact && !groupMappedKey) {
            return {
                userKey: chosenCompact.key,
                ids: [...expanded],
                preferredKey: chosenCompact.key,
                displayName: chosenCompact.user.name || chosenCompact.user.pushName || cleanFallbackName
            };
        }
        const registeredPrefix = prefixHits.filter(h => isUserRegistered(h.user));
        const chosenPrefix = registeredPrefix.length === 1 ? registeredPrefix[0] : (prefixHits.length === 1 ? prefixHits[0] : null);
        if (chosenPrefix && !groupMappedKey) {
            return {
                userKey: chosenPrefix.key,
                ids: [...expanded],
                preferredKey: chosenPrefix.key,
                displayName: chosenPrefix.user.name || chosenPrefix.user.pushName || cleanFallbackName
            };
        }
        if (stubNameKey && !groupMappedKey) {
            return {
                userKey: stubNameKey,
                ids: [...expanded],
                preferredKey: stubNameKey,
                displayName: db[stubNameKey]?.name || db[stubNameKey]?.pushName || cleanFallbackName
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

// ==================== HELPER TERPADU PENDAFTARAN & MENTION ====================

export function isUserRegistered(userObj) {
    if (!userObj || typeof userObj !== 'object') return false;
    if (userObj.umur !== undefined && userObj.umur !== null && userObj.umur !== '' && Number(userObj.umur) > 0) {
        return true;
    }
    const name = String(userObj.name || '').trim();
    if (name && name.toLowerCase() !== 'unknown') return true;
    return false;
}

export function appendUniqueUserIds(userObj, ...rawIds) {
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

function getMsgBodyText(msg) {
    const m = unwrapMessageContent(msg);
    return String(
        m?.conversation ||
        m?.extendedTextMessage?.text ||
        m?.imageMessage?.caption ||
        m?.videoMessage?.caption ||
        ''
    );
}

function normalizePhoneToken(token = '') {
    const raw = String(token || '').trim().replace(/^@+/, '').replace(/[\s\-()]/g, '');
    if (/^\+?62\d{7,13}$/.test(raw)) return `${raw.replace(/^\+/, '')}@s.whatsapp.net`;
    if (/^08\d{7,12}$/.test(raw)) return `62${raw.slice(1)}@s.whatsapp.net`;
    return '';
}

export function extractMentionTarget(msg, args = []) {
    const contextInfo = getMessageContextInfo(msg);
    const fullText = getMsgBodyText(msg);
    const joined = Array.isArray(args) ? args.join(' ') : String(args || '');
    const searchText = joined || fullText;

    const extractPlainFallback = (str = '') => {
        // Mendukung "@~yot", "@yota", atau "@Nama Panjang" (diambil kata pertama setelah @)
        const match = String(str || '').match(/@~?\s*([^\s@|,]+)/);
        if (!match) return '';
        const cleaned = match[1].replace(/^~+/, '').replace(/[.,!?;:]+$/g, '').trim();
        return cleaned && !/^\d+$/.test(cleaned) ? cleaned : '';
    };

    const mentionedJid = contextInfo?.mentionedJid?.[0] || '';
    if (mentionedJid) {
        const fallbackName = extractPlainFallback(fullText) || extractPlainFallback(searchText);
        return { rawId: mentionedJid, fallbackName, mentionJid: mentionedJid };
    }

    if (contextInfo?.participant) {
        return { rawId: contextInfo.participant, fallbackName: '', mentionJid: contextInfo.participant };
    }

    const digitMatch = searchText.match(/@(\d{5,20})/);
    if (digitMatch) {
        const digits = digitMatch[1].startsWith('08') ? `62${digitMatch[1].slice(1)}` : digitMatch[1];
        const jid = `${digits}@s.whatsapp.net`;
        return { rawId: jid, fallbackName: '', mentionJid: jid };
    }

    const tokens = Array.isArray(args) ? args : String(args || '').split(/\s+/);
    for (const tok of tokens) {
        const phoneJid = normalizePhoneToken(tok);
        if (phoneJid) return { rawId: phoneJid, fallbackName: '', mentionJid: phoneJid };
    }

    const fallbackName = extractPlainFallback(searchText) || extractPlainFallback(fullText);
    if (fallbackName) {
        return { rawId: '', fallbackName, mentionJid: '' };
    }

    return { rawId: '', fallbackName: '', mentionJid: '' };
}

export async function resolveRegisteredSender(sock, from, msg, userDB, { extraSender = '' } = {}) {
    const rawId = getSenderRawId(msg) || extraSender || '';
    const altId = msg?.key?.participantAlt || msg?.participantAlt || '';
    const extraAltIds = [altId, extraSender].filter(id => id && id !== rawId);
    const resolved = await resolveTargetIdentity(sock, from, rawId, userDB, { extraAltIds });
    const userKey = resolved.userKey || null;
    const userData = userKey ? userDB[userKey] : null;
    const registered = isUserRegistered(userData);
    const ids = [...new Set([rawId, ...extraAltIds, ...(resolved.ids || [])].filter(Boolean))];
    const preferredPn = ids.find(id => String(id).endsWith('@s.whatsapp.net'));
    const senderNum = cleanUserDigits(preferredPn || (userKey && /^\d{7,15}$/.test(userKey) ? userKey : '') || altId || rawId);
    const senderJid = preferredPn || (senderNum ? `${senderNum}@s.whatsapp.net` : (rawId || extraSender || ''));

    let idsChanged = false;
    if (userData) {
        idsChanged = appendUniqueUserIds(userData, ...ids);
    }

    return {
        userKey,
        userData,
        registered,
        rawId,
        altId,
        senderNum,
        senderJid,
        ids,
        idsChanged
    };
}

export async function resolveRegisteredTarget(sock, from, msg, args, userDB) {
    const targetRef = extractMentionTarget(msg, args);
    if (!targetRef.rawId && !targetRef.fallbackName) {
        return { foundRef: false, userKey: null, userData: null, registered: false, targetRef };
    }
    const resolved = await resolveTargetIdentity(sock, from, targetRef.rawId, userDB, {
        fallbackName: targetRef.fallbackName
    });
    const userKey = resolved.userKey || null;
    const userData = userKey ? userDB[userKey] : null;
    const registered = isUserRegistered(userData);
    const ids = [...new Set([targetRef.rawId, targetRef.mentionJid, ...(resolved.ids || [])].filter(Boolean))];
    const preferredPn = ids.find(id => String(id).endsWith('@s.whatsapp.net'));
    const targetNum = cleanUserDigits(preferredPn || (userKey && /^\d{7,15}$/.test(userKey) ? userKey : '') || targetRef.rawId || resolved.preferredKey);
    const targetJid = preferredPn || (targetNum ? `${targetNum}@s.whatsapp.net` : (targetRef.mentionJid || targetRef.rawId || ''));
    const displayName = userData?.name || userData?.pushName || resolved.displayName || targetRef.fallbackName || (targetNum ? `@${targetNum}` : 'User');

    let idsChanged = false;
    if (userData) {
        idsChanged = appendUniqueUserIds(userData, ...ids);
    }

    return {
        foundRef: true,
        userKey,
        userData,
        registered,
        targetRef,
        targetNum,
        targetJid,
        displayName,
        ids,
        idsChanged
    };
}
