import fs from 'fs';
import path from 'path';
import { areJidsSameUser } from '@whiskeysockets/baileys';
import { getAllUserData } from './userDB.js';

const CONTACTS_FILE = path.resolve('./database/contacts.json');
const LID_PN_FILE = path.resolve('./database/lid_pn_map.json');
const nameMap = new Map();
const lidToPnMap = new Map();
let saveTimer = null;

function cleanId(jid = '') {
    return String(jid || '')
        .replace(/@s\.whatsapp\.net$/i, '')
        .replace(/@hosted\.lid$/i, '')
        .replace(/@hosted$/i, '')
        .replace(/@c\.us$/i, '')
        .replace(/@lid$/i, '')
        .replace(/:\d+$/, '')
        .replace(/[^0-9]/g, '');
}

function isLidJid(jid = '') {
    const s = String(jid || '').toLowerCase();
    return s.endsWith('@lid') || s.endsWith('@hosted.lid');
}

function extractRealPhoneDigits(jidOrPhone = '', { allowBare = false } = {}) {
    const raw = String(jidOrPhone || '').trim();
    if (!raw || isLidJid(raw) || raw.endsWith('@g.us') || raw.endsWith('@newsletter') || raw.endsWith('@broadcast')) {
        return '';
    }
    const isExplicitPn = raw.endsWith('@s.whatsapp.net') || raw.endsWith('@c.us') || raw.endsWith('@hosted');
    if (!isExplicitPn && !allowBare) return '';
    let digits = raw.split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
    if (!digits) return '';
    if (digits.startsWith('0')) digits = '62' + digits.slice(1);
    if (digits.length < 8 || digits.length > 15) return '';
    return digits;
}

function loadFromDisk() {
    try {
        if (fs.existsSync(CONTACTS_FILE)) {
            const raw = JSON.parse(fs.readFileSync(CONTACTS_FILE, 'utf8'));
            if (raw && typeof raw === 'object') {
                for (const [k, v] of Object.entries(raw)) {
                    if (k && typeof v === 'string' && v.trim()) {
                        nameMap.set(k, v.trim());
                    }
                }
            }
        }
    } catch {}
    try {
        if (fs.existsSync(LID_PN_FILE)) {
            const rawMap = JSON.parse(fs.readFileSync(LID_PN_FILE, 'utf8'));
            if (rawMap && typeof rawMap === 'object') {
                for (const [lid, pn] of Object.entries(rawMap)) {
                    const lidDigits = cleanId(lid);
                    const pnDigits = extractRealPhoneDigits(pn, { allowBare: true });
                    if (lidDigits && pnDigits && lidDigits !== pnDigits) {
                        lidToPnMap.set(lidDigits, pnDigits);
                    }
                }
            }
        }
    } catch {}
}

function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        try {
            const dir = path.dirname(CONTACTS_FILE);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            const obj = {};
            for (const [k, v] of nameMap.entries()) {
                obj[k] = v;
            }
            fs.writeFileSync(CONTACTS_FILE, JSON.stringify(obj, null, 2));

            const lidObj = {};
            for (const [k, v] of lidToPnMap.entries()) {
                lidObj[k] = v;
            }
            fs.writeFileSync(LID_PN_FILE, JSON.stringify(lidObj, null, 2), { mode: 0o600 });
        } catch {}
    }, 5000);
    if (typeof saveTimer.unref === 'function') saveTimer.unref();
}

loadFromDisk();

export function rememberLidPhonePair(lidJid = '', pnJid = '') {
    let lidCand = String(lidJid || '').trim();
    let pnCand = String(pnJid || '').trim();
    if (!lidCand || !pnCand) return '';

    if (isLidJid(pnCand) && !isLidJid(lidCand)) {
        const tmp = lidCand;
        lidCand = pnCand;
        pnCand = tmp;
    }

    const lidLower = lidCand.toLowerCase();
    if (
        !isLidJid(lidCand) &&
        (lidLower.endsWith('@s.whatsapp.net') || lidLower.endsWith('@c.us') || lidLower.endsWith('@hosted') || lidLower.endsWith('@g.us') || lidLower.endsWith('@newsletter') || lidLower.endsWith('@broadcast'))
    ) {
        return '';
    }

    const lidDigits = cleanId(lidCand);
    const pnDigits = extractRealPhoneDigits(pnCand, { allowBare: isLidJid(lidCand) });
    if (!lidDigits || !pnDigits || lidDigits === pnDigits) return '';

    if (lidToPnMap.get(lidDigits) !== pnDigits) {
        lidToPnMap.set(lidDigits, pnDigits);
        scheduleSave();
    }
    return pnDigits;
}

export function getRememberedPhoneForLid(lidJid = '') {
    const lidDigits = cleanId(lidJid);
    if (!lidDigits) return '';
    return lidToPnMap.get(lidDigits) || '';
}

export function rememberContactName(jids = [], name = '') {
    const cleanName = String(name || '').trim();
    if (!cleanName || /^@?\d{7,}$/.test(cleanName)) return;

    let changed = false;
    const list = Array.isArray(jids) ? jids : [jids];
    for (const jid of list) {
        const key = cleanId(jid);
        if (!key) continue;
        if (nameMap.get(key) !== cleanName) {
            nameMap.set(key, cleanName);
            changed = true;
        }
    }
    if (changed) scheduleSave();
}

export function rememberContactsBatch(contacts = []) {
    if (!Array.isArray(contacts)) return;
    for (const c of contacts) {
        if (!c || typeof c !== 'object') continue;

        const lidCands = [c.lid, isLidJid(c.id) ? c.id : '', isLidJid(c.jid) ? c.jid : ''].filter(Boolean);
        const pnCands = [
            c.phoneNumber ? { val: c.phoneNumber, bare: true } : null,
            c.id && !isLidJid(c.id) ? { val: c.id, bare: false } : null,
            c.jid && !isLidJid(c.jid) ? { val: c.jid, bare: false } : null
        ].filter(Boolean);

        for (const lidCand of lidCands) {
            for (const pnCand of pnCands) {
                const digits = extractRealPhoneDigits(pnCand.val, { allowBare: pnCand.bare });
                if (digits) rememberLidPhonePair(lidCand, `${digits}@s.whatsapp.net`);
            }
        }

        const display = c.notify || c.pushName || c.pushname || c.name || c.verifiedName || '';
        if (display) {
            rememberContactName([c.id, c.lid, c.phoneNumber, c.jid], display);
        }
    }
}

export function rememberMessagePushName(msg) {
    if (!msg?.key) return;

    const pairChecks = [
        [msg.key.remoteJid, msg.key.remoteJidAlt],
        [msg.key.participant, msg.key.participantAlt],
        [msg.key.participant, msg.key.senderPn],
        [msg.key.remoteJid, msg.key.senderPn]
    ];
    for (const [a, b] of pairChecks) {
        if (!a || !b) continue;
        if (isLidJid(a) && !isLidJid(b)) {
            const digits = extractRealPhoneDigits(b, { allowBare: b === msg.key.senderPn });
            if (digits) rememberLidPhonePair(a, `${digits}@s.whatsapp.net`);
        } else if (isLidJid(b) && !isLidJid(a)) {
            const digits = extractRealPhoneDigits(a, { allowBare: a === msg.key.senderPn });
            if (digits) rememberLidPhonePair(b, `${digits}@s.whatsapp.net`);
        }
    }

    if (msg.key.fromMe) return;
    const pushName = msg.pushName;
    if (!pushName || !String(pushName).trim()) return;
    const jids = [msg.key.participant, msg.key.participantAlt];
    if (msg.key.remoteJid && !msg.key.remoteJid.endsWith('@g.us') && msg.key.remoteJid !== 'status@broadcast') {
        jids.push(msg.key.remoteJid, msg.key.remoteJidAlt);
    }
    rememberContactName(jids, pushName);
}

export function getCachedContactName(jids = []) {
    const list = Array.isArray(jids) ? jids : [jids];
    for (const jid of list) {
        const key = cleanId(jid);
        if (key && nameMap.has(key)) {
            return nameMap.get(key);
        }
    }
    return null;
}

export async function resolveSenderRealPhone({ sock = null, msg = null, from = '', senderJid = '' } = {}) {
    const lidCandidates = [];
    const seenLid = new Set();
    const addLid = (jid) => {
        const raw = String(jid || '').trim();
        if (!raw || !isLidJid(raw)) return;
        if (!seenLid.has(raw)) {
            seenLid.add(raw);
            lidCandidates.push(raw);
        }
        const digits = cleanId(raw);
        const std = digits ? `${digits}@lid` : '';
        if (std && !seenLid.has(std)) {
            seenLid.add(std);
            lidCandidates.push(std);
        }
    };

    for (const j of [senderJid, msg?.key?.participant, from, msg?.key?.remoteJid]) {
        addLid(j);
    }

    const rememberForAllLids = (digits) => {
        if (!digits) return;
        for (const lid of lidCandidates) {
            if (cleanId(lid) !== digits) {
                rememberLidPhonePair(lid, `${digits}@s.whatsapp.net`);
            }
        }
    };

    // 1) Direct JID / message key fields (remoteJidAlt, participantAlt, senderPn, etc.)
    const directCandidates = [
        { val: msg?.key?.remoteJidAlt, bare: false },
        { val: msg?.key?.participantAlt, bare: false },
        { val: msg?.key?.senderPn, bare: true },
        { val: senderJid, bare: false },
        { val: msg?.key?.participant, bare: false },
        { val: from, bare: false },
        { val: msg?.key?.remoteJid, bare: false }
    ];
    for (const cand of directCandidates) {
        if (!cand.val) continue;
        const digits = extractRealPhoneDigits(cand.val, { allowBare: cand.bare });
        if (digits) {
            rememberForAllLids(digits);
            return { phone: digits, phoneJid: `${digits}@s.whatsapp.net` };
        }
    }

    // 2) Baileys signalRepository lidMapping lookup
    if (lidCandidates.length > 0 && sock?.signalRepository?.lidMapping?.getPNForLID) {
        for (const lid of lidCandidates) {
            try {
                const pn = await sock.signalRepository.lidMapping.getPNForLID(lid);
                const digits = extractRealPhoneDigits(pn, { allowBare: true });
                if (digits && digits !== cleanId(lid)) {
                    rememberLidPhonePair(lid, `${digits}@s.whatsapp.net`);
                    rememberForAllLids(digits);
                    return { phone: digits, phoneJid: `${digits}@s.whatsapp.net` };
                }
            } catch {}
        }
    }

    // 3) Persistent lid -> pn cache populated from contacts, groups, and lid-mapping.update
    for (const lid of lidCandidates) {
        const cached = getRememberedPhoneForLid(lid);
        const digits = extractRealPhoneDigits(cached, { allowBare: true });
        if (digits && digits !== cleanId(lid)) {
            return { phone: digits, phoneJid: `${digits}@s.whatsapp.net` };
        }
    }

    // 4) Cross-linked ids in userDB (never treat raw 15-digit LID keys as phone numbers)
    if (lidCandidates.length > 0) {
        try {
            const userDB = getAllUserData();
            const lidDigitSet = new Set(lidCandidates.map(l => cleanId(l)).filter(Boolean));
            for (const [uKey, u] of Object.entries(userDB || {})) {
                if (!u || typeof u !== 'object') continue;
                const uIds = Array.isArray(u.ids) ? u.ids : [];
                const matched = lidDigitSet.has(cleanId(uKey)) || uIds.some(id => lidDigitSet.has(cleanId(id)));
                if (!matched) continue;

                for (const id of uIds) {
                    const digits = extractRealPhoneDigits(id, { allowBare: false });
                    if (digits && !lidDigitSet.has(digits)) {
                        rememberForAllLids(digits);
                        return { phone: digits, phoneJid: `${digits}@s.whatsapp.net` };
                    }
                }
                if (/^(?:628\d{7,11}|[1-9]\d{8,12})$/.test(uKey) && !lidDigitSet.has(uKey)) {
                    rememberForAllLids(uKey);
                    return { phone: uKey, phoneJid: `${uKey}@s.whatsapp.net` };
                }
            }
        } catch {}
    }

    return null;
}

export function findContactIdsByName(rawName = '') {
    const target = String(rawName || '').replace(/^[@~\s]+/, '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!target || target.length < 2) return [];
    const exact = [];
    const partial = [];
    for (const [id, name] of nameMap.entries()) {
        const norm = String(name || '').replace(/^[@~\s]+/, '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (!norm) continue;
        if (norm === target) exact.push(id);
        else if (target.length >= 3 && (norm.startsWith(target) || norm.includes(target))) partial.push(id);
    }
    return exact.length ? exact : partial;
}

export function formatPhoneDisplay(jid = '') {
    const str = String(jid || '');
    if (!str || str.endsWith('@lid')) return null;
    const digits = cleanId(str);
    if (!digits || digits.length < 8) return null;
    if (digits.startsWith('62') && digits.length >= 10) {
        const rest = digits.slice(2);
        const p1 = rest.slice(0, 3);
        const p2 = rest.slice(3, 7);
        const p3 = rest.slice(7);
        return `+62 ${p1}-${p2}${p3 ? '-' + p3 : ''}`;
    }
    return `+${digits}`;
}

/**
 * Resolve the member's real WhatsApp display name (matching the blue chat mention tag)
 * so welcome/leave cards never show ugly internal @lid digits like @132556280344768.
 */
export async function resolveMemberDisplayName({
    sock,
    participant = '',
    phoneNumber = '',
    participantObj = null,
    groupMeta = null,
    action = 'add'
}) {
    // 1) Resolve LID -> real phone JID when possible
    let resolvedPn = phoneNumber && !isLidJid(phoneNumber) ? phoneNumber : '';
    if (!resolvedPn && participant && !isLidJid(participant)) {
        resolvedPn = participant;
    }
    if (!resolvedPn && isLidJid(participant)) {
        const cachedPnDigits = getRememberedPhoneForLid(participant);
        if (cachedPnDigits) {
            resolvedPn = `${cachedPnDigits}@s.whatsapp.net`;
        }
    }
    if (!resolvedPn && isLidJid(participant) && sock?.signalRepository?.lidMapping?.getPNForLID) {
        try {
            const pn = await sock.signalRepository.lidMapping.getPNForLID(participant);
            const digits = extractRealPhoneDigits(pn, { allowBare: true });
            if (digits && digits !== cleanId(participant)) {
                resolvedPn = `${digits}@s.whatsapp.net`;
                rememberLidPhonePair(participant, resolvedPn);
            }
        } catch {}
    }

    const candidateSet = new Set([participant, phoneNumber, resolvedPn].filter(Boolean));
    const metaMatch = groupMeta?.participants?.find(mp => {
        const ids = [mp.id, mp.lid, mp.phoneNumber].filter(Boolean);
        return Array.from(candidateSet).some(c => ids.some(id => areJidsSameUser(id, c)));
    });
    if (metaMatch) {
        if (!resolvedPn && metaMatch.phoneNumber && !isLidJid(metaMatch.phoneNumber)) {
            resolvedPn = metaMatch.phoneNumber;
        }
        for (const id of [metaMatch.id, metaMatch.lid, metaMatch.phoneNumber]) {
            if (id) candidateSet.add(id);
        }
        if (isLidJid(participant) && resolvedPn) {
            rememberLidPhonePair(participant, resolvedPn);
        }
    }

    const candidates = Array.from(candidateSet);
    const isValidUsername = (raw = '') => {
        const s = String(raw || '').trim();
        return Boolean(s && !/^@?\+?\d[\d\s-]{6,}$/.test(s));
    };
    const stripAt = (raw = '') => String(raw || '').trim().replace(/^@+/, '');
    const formatMention = (raw) => `@${stripAt(raw)}`;

    const lookupUsernameNow = () => {
        // A) Directly on the group-participants.update payload
        const directName = participantObj && (participantObj.notify || participantObj.pushName || participantObj.pushname || participantObj.name || participantObj.verifiedName);
        if (isValidUsername(directName)) {
            rememberContactName(candidates, directName);
            return stripAt(directName);
        }

        // B) Group metadata participants list
        const metaName = metaMatch && (metaMatch.notify || metaMatch.pushName || metaMatch.pushname || metaMatch.name || metaMatch.verifiedName);
        if (isValidUsername(metaName)) {
            rememberContactName(candidates, metaName);
            return stripAt(metaName);
        }

        // C) In-memory + disk contact name cache (populated by contacts.upsert, contacts.update, messages.upsert)
        const cached = getCachedContactName(candidates);
        if (isValidUsername(cached)) {
            return stripAt(cached);
        }

        // D) Socket store contacts if available
        const storeContacts = sock?.store?.contacts;
        if (storeContacts && typeof storeContacts === 'object') {
            for (const c of candidates) {
                const entry = storeContacts[c];
                const sName = entry && (entry.notify || entry.pushName || entry.pushname || entry.name || entry.verifiedName);
                if (isValidUsername(sName)) {
                    rememberContactName(candidates, sName);
                    return stripAt(sName);
                }
            }
        }

        // E) Registered bot user DB (by primary key OR linked u.ids)
        try {
            const userDB = getAllUserData();
            const candDigits = new Set(candidates.map(c => cleanId(c)).filter(Boolean));
            for (const key of candDigits) {
                const u = userDB[key];
                const uName = u?.pushName || u?.name;
                if (isValidUsername(uName)) {
                    return stripAt(uName);
                }
            }
            for (const u of Object.values(userDB || {})) {
                if (!u || typeof u !== 'object') continue;
                const uIds = Array.isArray(u.ids) ? u.ids : [];
                const hit = uIds.some(id => candDigits.has(cleanId(id)));
                if (hit) {
                    const uName = u.pushName || u.name;
                    if (isValidUsername(uName)) {
                        return stripAt(uName);
                    }
                }
            }
        } catch {}

        return '';
    };

    let username = lookupUsernameNow();
    // WhatsApp kadang mengirim event contacts.update / stub pushName ~250-450ms setelah group-participants.update
    if (!username && action === 'add') {
        await new Promise(r => setTimeout(r, 450));
        username = lookupUsernameNow();
    }

    // Fallback cari nomor telepon dari userDB jika masih @lid
    let prettyPhone = formatPhoneDisplay(resolvedPn);
    if (!prettyPhone && candidates.length) {
        try {
            const userDB = getAllUserData();
            const candDigits = new Set(candidates.map(c => cleanId(c)).filter(Boolean));
            for (const [uKey, u] of Object.entries(userDB || {})) {
                if (!u || typeof u !== 'object') continue;
                const uIds = Array.isArray(u.ids) ? u.ids : [];
                const matched = candDigits.has(cleanId(uKey)) || uIds.some(id => candDigits.has(cleanId(id)));
                if (!matched) continue;
                for (const id of uIds) {
                    const d = extractRealPhoneDigits(id, { allowBare: false });
                    if (d) {
                        resolvedPn = resolvedPn || `${d}@s.whatsapp.net`;
                        prettyPhone = formatPhoneDisplay(resolvedPn);
                        break;
                    }
                }
                if (prettyPhone) break;
            }
        } catch {}
    }

    const fetchJid = resolvedPn || participant;
    if (username) {
        return {
            displayName: formatMention(username),
            username,
            phoneDisplay: prettyPhone || '',
            fetchJid
        };
    }

    if (prettyPhone) {
        return {
            displayName: prettyPhone,
            username: '',
            phoneDisplay: prettyPhone,
            fetchJid
        };
    }

    return {
        displayName: action === 'remove' ? 'Anggota Grup' : 'Member Baru',
        username: '',
        phoneDisplay: '',
        fetchJid
    };
}
