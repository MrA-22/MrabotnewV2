import fs from 'fs';
import path from 'path';
import { areJidsSameUser } from '@whiskeysockets/baileys';
import { getAllUserData } from './userDB.js';

const CONTACTS_FILE = path.resolve('./database/contacts.json');
const nameMap = new Map();
let saveTimer = null;

function cleanId(jid = '') {
    return String(jid || '')
        .replace(/@s\.whatsapp\.net$/i, '')
        .replace(/@lid$/i, '')
        .replace(/:\d+$/, '')
        .replace(/[^0-9]/g, '');
}

function loadFromDisk() {
    try {
        if (!fs.existsSync(CONTACTS_FILE)) return;
        const raw = JSON.parse(fs.readFileSync(CONTACTS_FILE, 'utf8'));
        if (raw && typeof raw === 'object') {
            for (const [k, v] of Object.entries(raw)) {
                if (k && typeof v === 'string' && v.trim()) {
                    nameMap.set(k, v.trim());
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
        } catch {}
    }, 5000);
    if (typeof saveTimer.unref === 'function') saveTimer.unref();
}

loadFromDisk();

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
        const display = c.notify || c.name || c.verifiedName || '';
        if (display) {
            rememberContactName([c.id, c.lid, c.phoneNumber], display);
        }
    }
}

export function rememberMessagePushName(msg) {
    if (!msg?.key || msg.key.fromMe) return;
    const pushName = msg.pushName;
    if (!pushName || !String(pushName).trim()) return;
    const jids = [msg.key.participant, msg.key.participantAlt];
    if (msg.key.remoteJid && !msg.key.remoteJid.endsWith('@g.us') && msg.key.remoteJid !== 'status@broadcast') {
        jids.push(msg.key.remoteJid);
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
    let resolvedPn = phoneNumber && !phoneNumber.endsWith('@lid') ? phoneNumber : '';
    if (!resolvedPn && participant && !participant.endsWith('@lid')) {
        resolvedPn = participant;
    }
    if (!resolvedPn && participant.endsWith('@lid') && sock?.signalRepository?.lidMapping?.getPNForLID) {
        try {
            const pn = await sock.signalRepository.lidMapping.getPNForLID(participant);
            if (pn && !pn.endsWith('@lid')) resolvedPn = pn;
        } catch {}
    }

    const candidates = [participant, phoneNumber, resolvedPn].filter(Boolean);

    const formatMention = (raw) => `@${String(raw || '').trim().replace(/^@+/, '')}`;

    // 2) Directly on the group-participants.update payload
    const directName = participantObj && (participantObj.notify || participantObj.name || participantObj.verifiedName);
    if (directName && String(directName).trim()) {
        rememberContactName(candidates, directName);
        return { displayName: formatMention(directName), fetchJid: resolvedPn || participant };
    }

    // 3) Group metadata participants list
    const metaMatch = groupMeta?.participants?.find(mp => {
        const ids = [mp.id, mp.lid, mp.phoneNumber].filter(Boolean);
        return candidates.some(c => ids.some(id => areJidsSameUser(id, c)));
    });
    if (metaMatch) {
        if (!resolvedPn && metaMatch.phoneNumber && !metaMatch.phoneNumber.endsWith('@lid')) {
            resolvedPn = metaMatch.phoneNumber;
        }
        const metaName = metaMatch.notify || metaMatch.name || metaMatch.verifiedName;
        if (metaName && String(metaName).trim()) {
            rememberContactName([...candidates, metaMatch.id, metaMatch.lid, metaMatch.phoneNumber], metaName);
            return { displayName: formatMention(metaName), fetchJid: resolvedPn || participant };
        }
    }

    // 4) Our in-memory + disk contact name cache (from contacts.upsert / messages.upsert pushName)
    const cached = getCachedContactName(candidates);
    if (cached) {
        return { displayName: formatMention(cached), fetchJid: resolvedPn || participant };
    }

    // 5) Registered bot user DB
    try {
        const userDB = getAllUserData();
        for (const c of candidates) {
            const key = cleanId(c);
            const u = key ? userDB[key] : null;
            const uName = u?.name || u?.pushName;
            if (uName && String(uName).trim() && !/^@?\d{7,}$/.test(String(uName).trim())) {
                return { displayName: formatMention(uName), fetchJid: resolvedPn || participant };
            }
        }
    } catch {}

    // 6) Clean formatted real phone number (never a raw @lid number!)
    const prettyPhone = formatPhoneDisplay(resolvedPn);
    if (prettyPhone) {
        return { displayName: prettyPhone, fetchJid: resolvedPn };
    }

    // 7) Friendly fallback if WhatsApp gave neither name nor phone number
    return {
        displayName: action === 'remove' ? 'Anggota Grup' : 'Member Baru',
        fetchJid: resolvedPn || participant
    };
}
