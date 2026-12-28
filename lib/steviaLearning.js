import fs from 'fs';
import path from 'path';
import { areJidsSameUser } from '@whiskeysockets/baileys';
import { getCachedContactName } from './contactCache.js';
import { getAllUserData } from './userDB.js';

const KNOWLEDGE_FILE = path.resolve('./database/stevia_learned_knowledge.json');
const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_ALIASES_PER_SCOPE = 150;
const MAX_TERMS = 200;

const pendingTeachMap = new Map();

function ensureDbDir() {
    const dir = path.dirname(KNOWLEDGE_FILE);
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
}

function defaultKnowledge() {
    return {
        aliases: {
            global: {},
            groups: {}
        },
        terms: {}
    };
}

function loadKnowledge() {
    try {
        if (!fs.existsSync(KNOWLEDGE_FILE)) return defaultKnowledge();
        const parsed = JSON.parse(fs.readFileSync(KNOWLEDGE_FILE, 'utf8'));
        if (!parsed || typeof parsed !== 'object') return defaultKnowledge();
        return {
            aliases: {
                global: parsed.aliases?.global && typeof parsed.aliases.global === 'object' ? parsed.aliases.global : {},
                groups: parsed.aliases?.groups && typeof parsed.aliases.groups === 'object' ? parsed.aliases.groups : {}
            },
            terms: parsed.terms && typeof parsed.terms === 'object' ? parsed.terms : {}
        };
    } catch {
        return defaultKnowledge();
    }
}

function saveKnowledge(data) {
    try {
        ensureDbDir();
        fs.writeFileSync(KNOWLEDGE_FILE, JSON.stringify(data, null, 2));
    } catch (err) {
        console.warn('⚠️ Gagal menyimpan stevia_learned_knowledge.json:', err.message);
    }
}

export function normalizeKnowledgeKey(raw = '') {
    return String(raw || '')
        .toLowerCase()
        .replace(/^@+/, '')
        .replace(/[^\p{L}\p{N}\s_-]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60);
}

export function formatWaMentionTag(jid = '') {
    const digits = String(jid || '').split('@')[0].split(':')[0].trim();
    return digits ? `@${digits}` : '@user';
}

function trimMapByRecent(obj = {}, limit = 150) {
    const entries = Object.entries(obj);
    if (entries.length <= limit) return obj;
    entries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
    return Object.fromEntries(entries.slice(0, limit));
}

export function saveLearnedAlias({ chatId = '', alias = '', jid = '', displayName = '', learnedBy = '' } = {}) {
    const key = normalizeKnowledgeKey(alias);
    const cleanJid = String(jid || '').trim();
    if (!key || !cleanJid) return null;

    const db = loadKnowledge();
    const record = {
        alias: String(alias || key).trim().slice(0, 50),
        key,
        jid: cleanJid,
        displayName: String(displayName || '').trim().slice(0, 60),
        learnedBy: String(learnedBy || '').trim().slice(0, 50),
        updatedAt: Date.now()
    };

    if (chatId && chatId.endsWith('@g.us')) {
        if (!db.aliases.groups[chatId]) db.aliases.groups[chatId] = {};
        db.aliases.groups[chatId][key] = record;
        db.aliases.groups[chatId] = trimMapByRecent(db.aliases.groups[chatId], MAX_ALIASES_PER_SCOPE);
    } else {
        db.aliases.global[key] = record;
        db.aliases.global = trimMapByRecent(db.aliases.global, MAX_ALIASES_PER_SCOPE);
    }

    // Also save to global if alias isn't already taken by someone else so cross-chat lookups benefit too
    if (chatId && chatId.endsWith('@g.us') && !db.aliases.global[key]) {
        db.aliases.global[key] = record;
        db.aliases.global = trimMapByRecent(db.aliases.global, MAX_ALIASES_PER_SCOPE);
    }

    saveKnowledge(db);
    return record;
}

export function resolveLearnedAlias(chatId = '', rawName = '') {
    const key = normalizeKnowledgeKey(rawName);
    if (!key) return null;

    const db = loadKnowledge();
    const groupBucket = (chatId && chatId.endsWith('@g.us') && db.aliases.groups[chatId])
        ? db.aliases.groups[chatId]
        : {};
    const globalBucket = db.aliases.global || {};

    const findInBucket = (bucket) => {
        if (bucket[key]) return bucket[key];
        if (key.length < 3) return null;
        const entries = Object.values(bucket);
        const exactWord = entries.filter(e => e.key.split(' ').includes(key));
        if (exactWord.length === 1) return exactWord[0];
        const partial = entries.filter(e => e.key.startsWith(key) || e.key.includes(key));
        if (partial.length === 1) return partial[0];
        return null;
    };

    return findInBucket(groupBucket) || findInBucket(globalBucket) || null;
}

export function saveLearnedTerm({ chatId = '', term = '', meaning = '', learnedBy = '' } = {}) {
    const key = normalizeKnowledgeKey(term);
    const cleanMeaning = String(meaning || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220);
    if (!key || key.length < 2 || !cleanMeaning) return null;

    const db = loadKnowledge();
    const record = {
        key,
        term: String(term || key).trim().slice(0, 60),
        meaning: cleanMeaning,
        chatId: chatId || 'global',
        learnedBy: String(learnedBy || '').trim().slice(0, 50),
        updatedAt: Date.now()
    };

    db.terms[key] = record;
    db.terms = trimMapByRecent(db.terms, MAX_TERMS);
    saveKnowledge(db);
    return record;
}

export function findMatchingLearnedTerms(chatId = '', promptText = '') {
    const normPrompt = normalizeKnowledgeKey(promptText);
    if (!normPrompt) return [];
    const db = loadKnowledge();
    const matches = [];
    for (const entry of Object.values(db.terms || {})) {
        if (!entry?.key || !entry?.meaning) continue;
        if (normPrompt.includes(entry.key)) {
            matches.push(entry);
        }
    }
    return matches.slice(0, 6);
}

export function deleteLearnedEntry(chatId = '', rawKey = '') {
    const key = normalizeKnowledgeKey(rawKey);
    if (!key) return false;
    const db = loadKnowledge();
    let removed = false;
    if (chatId && db.aliases.groups[chatId]?.[key]) {
        delete db.aliases.groups[chatId][key];
        removed = true;
    }
    if (db.aliases.global[key]) {
        delete db.aliases.global[key];
        removed = true;
    }
    if (db.terms[key]) {
        delete db.terms[key];
        removed = true;
    }
    if (removed) saveKnowledge(db);
    return removed;
}

export function getLearnedStats(chatId = '') {
    const db = loadKnowledge();
    const groupCount = (chatId && db.aliases.groups[chatId]) ? Object.keys(db.aliases.groups[chatId]).length : 0;
    const globalAliasCount = Object.keys(db.aliases.global || {}).length;
    const termsCount = Object.keys(db.terms || {}).length;
    return {
        aliasesCount: Math.max(groupCount, globalAliasCount),
        groupAliasesCount: groupCount,
        globalAliasesCount: globalAliasCount,
        termsCount
    };
}

export function formatLearnedKnowledgeText(chatId = '') {
    const db = loadKnowledge();
    const aliasesMap = new Map();
    for (const entry of Object.values(db.aliases.global || {})) {
        if (entry?.key) aliasesMap.set(entry.key, entry);
    }
    if (chatId && db.aliases.groups[chatId]) {
        for (const entry of Object.values(db.aliases.groups[chatId])) {
            if (entry?.key) aliasesMap.set(entry.key, entry);
        }
    }
    const aliases = Array.from(aliasesMap.values());
    const terms = Object.values(db.terms || {});

    if (!aliases.length && !terms.length) {
        return '╭──🧠 *ILMU YANG STEVIA PELAJARI* ──⬣\n│ Belum ada panggilan orang atau istilah baru yang diajarkan.\n│\n│ Contoh ajari Stevia:\n│ • *stevia tag yusril* → lalu tag *@orangnya*\n│ • *kalau aku bilang gacor artinya mantap banget*\n╰⬣';
    }

    const lines = ['╭──🧠 *ILMU YANG STEVIA PELAJARI* ──⬣'];
    if (aliases.length) {
        lines.push('│ 👤 *Kontak / Panggilan Dikenal:*');
        aliases.slice(0, 12).forEach((a, i) => {
            lines.push(`│   ${i + 1}. *${a.alias}* → ${formatWaMentionTag(a.jid)}${a.displayName ? ` (${a.displayName})` : ''}`);
        });
    }
    if (terms.length) {
        lines.push('│ 📖 *Istilah & Kalimat Baru:*');
        terms.slice(0, 12).forEach((t, i) => {
            lines.push(`│   ${i + 1}. *${t.term}* = ${t.meaning}`);
        });
    }
    lines.push('│');
    lines.push('│ Hapus: *stevia lupa ilmu <kata/nama>*');
    lines.push('╰⬣');
    return lines.join('\n');
}

export function buildLearnedKnowledgePromptHint(chatId = '', promptText = '') {
    const db = loadKnowledge();
    const parts = [];

    const matchedTerms = findMatchingLearnedTerms(chatId, promptText);
    if (matchedTerms.length) {
        parts.push(
            'Istilah/kalimat yang sudah diajarkan ke kamu: ' +
            matchedTerms.map(t => `"${t.term}" artinya "${t.meaning}"`).join('; ')
        );
    }

    const normPrompt = normalizeKnowledgeKey(promptText);
    const aliasHints = [];
    const seen = new Set();
    const buckets = [];
    if (chatId && db.aliases.groups[chatId]) buckets.push(db.aliases.groups[chatId]);
    buckets.push(db.aliases.global || {});
    for (const bucket of buckets) {
        for (const a of Object.values(bucket)) {
            if (!a?.key || seen.has(a.key)) continue;
            if (normPrompt.includes(a.key)) {
                seen.add(a.key);
                aliasHints.push(`${a.alias} (${a.displayName || formatWaMentionTag(a.jid)})`);
            }
        }
    }
    if (aliasHints.length) {
        parts.push(`Orang yang kamu kenal di obrolan ini: ${aliasHints.slice(0, 5).join(', ')}`);
    }

    return parts.join('\n');
}

function makePendingKey(chatId = '', senderJid = '') {
    const cleanSender = String(senderJid || '').split('@')[0].split(':')[0];
    return `${chatId}::${cleanSender}`;
}

export function setPendingTeach({ chatId = '', senderJid = '', type = 'tag_alias', key = '', messageTail = '' } = {}) {
    if (!chatId || !key) return;
    const entry = {
        chatId,
        senderJid,
        type,
        key: String(key).trim(),
        messageTail: String(messageTail || '').trim(),
        askedAt: Date.now()
    };
    pendingTeachMap.set(makePendingKey(chatId, senderJid), entry);
    pendingTeachMap.set(`${chatId}::*`, entry);

    if (pendingTeachMap.size > 300) {
        const now = Date.now();
        for (const [k, v] of pendingTeachMap.entries()) {
            if (now - v.askedAt > PENDING_TTL_MS) pendingTeachMap.delete(k);
        }
    }
}

export function getPendingTeach({ chatId = '', senderJid = '' } = {}) {
    const now = Date.now();
    const direct = pendingTeachMap.get(makePendingKey(chatId, senderJid));
    if (direct && (now - direct.askedAt) <= PENDING_TTL_MS) return direct;
    const chatWide = pendingTeachMap.get(`${chatId}::*`);
    if (chatWide && (now - chatWide.askedAt) <= PENDING_TTL_MS) return chatWide;
    return null;
}

export function clearPendingTeach({ chatId = '', senderJid = '' } = {}) {
    pendingTeachMap.delete(makePendingKey(chatId, senderJid));
    pendingTeachMap.delete(`${chatId}::*`);
}

export function parseTagPersonIntent(body = '', mentionedJids = []) {
    const clean = String(body || '').replace(/\s+/g, ' ').trim();
    if (!clean) return null;

    const m = clean.match(/^(?:tolong\s+|coba\s+)?(?:tag(?:in|kan)?|mention|panggil(?:in)?|colek(?:in)?)\s+(?:si\s+)?(.+)$/i);
    if (!m) return null;

    let rest = m[1].trim();
    if (!rest) return null;
    if (/^(?:semua|all|everyone|member|anggota|grup|group|admin)\b/i.test(rest)) return null;

    let messageTail = '';
    const msgSplit = rest.match(/^(.+?)\s+(?:bilang(?:in)?|suruh|ajak|tanya(?:in)?|kasih\s+tau|pesen(?:in)?|sampaikan|sampein)\s+(.+)$/i);
    if (msgSplit) {
        rest = msgSplit[1].trim();
        messageTail = `${msgSplit[2].trim()}`;
    }

    rest = rest
        .replace(/@\d+\b/g, '')
        .replace(/\b(?:dong|ya|yah|nih|plis|please|deh|sih|sekarang|cepet|cepat|coba|bentar)\b/gi, ' ')
        .replace(/[?!.,]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();

    if (!rest || rest.length > 40) return null;

    return {
        targetName: rest,
        messageTail,
        directMentionedJid: Array.isArray(mentionedJids) && mentionedJids.length ? mentionedJids[0] : ''
    };
}

export function parseTeachAliasMessage({
    text = '',
    mentionedJids = [],
    quotedParticipant = '',
    botIds = [],
    pending = null
} = {}) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return null;

    const isBotJid = (jid) => Boolean(jid) && botIds.some(b => b && areJidsSameUser(b, jid));
    const userMentions = (Array.isArray(mentionedJids) ? mentionedJids : []).filter(j => j && !isBotJid(j));
    const validQuotedPerson = quotedParticipant && !isBotJid(quotedParticipant) ? quotedParticipant : '';

    // Case 1: Message tags someone (@mention)
    if (userMentions.length > 0) {
        const targetJid = userMentions[0];

        // Explicit alias sentence with @mention:
        // "ni yang saya tag @...", "nih orangnya @...", "ini yusril @...", "yusril itu @...", "kenalin si yusril @..."
        const stripMentionText = clean.replace(/@\S+/g, '').replace(/\s+/g, ' ').trim();
        const explicitPoint = clean.match(
            /^(?:(?:oh\s+iya|nah|nih|ni|ini|itu)\s*,?\s*)?(?:yang\s+(?:saya|aku|gw|gue)\s+(?:tag|maksud|panggil|sebut)|(?:dia|orangnya|akunnya)\s+(?:itu|nih|ini))\b/i
        );
        const namedBeforeMention = stripMentionText.match(
            /^(?:(?:oh\s+iya|nah|nih|ni|ini|itu|kenalin|inget|catat|namanya|si)\s+){0,3}([a-zA-Z][a-zA-Z0-9\s'-]{1,28}?)(?:\s+(?:itu|tuh|nih|ini|orangnya|yang\s+(?:ini|itu|tadi)))?$/i
        );

        const isGenericPlaceholder = (s = '') => {
            const t = s.trim();
            if (!t) return true;
            if (/^(?:ni|nih|ini|itu|dia|orangnya|akunnya|yang|saya|aku|gw|gue|tag|maksud|panggil|tadi|bro|mas|bang|kak|guys)$/i.test(t)) return true;
            if (/\b(?:yang\s+(?:saya|aku|gw|gue)|orangnya|akunnya|yang\s+ini|yang\s+itu|yang\s+tadi)\b/i.test(t)) return true;
            return false;
        };

        if (pending && pending.type === 'tag_alias') {
            if (explicitPoint) {
                return { alias: pending.key, jid: targetJid, fromPending: true, messageTail: pending.messageTail || '' };
            }
            if (!stripMentionText || namedBeforeMention) {
                const candidate = namedBeforeMention?.[1]?.trim() || '';
                const useAlias = (candidate && !isGenericPlaceholder(candidate) && candidate.split(' ').length <= 3)
                    ? candidate
                    : pending.key;
                return { alias: useAlias, jid: targetJid, fromPending: true, messageTail: pending.messageTail || '' };
            }
        }

        const explicitTeachWithName = clean.match(
            /^(?:(?:ini|nih|ni)\s+(?:dia\s+)?(?:si\s+)?|kenalin\s+(?:ini\s+)?|inget\s+(?:ya\s+)?|catat\s+|kalau\s+(?:mau\s+)?tag\s+)([a-zA-Z][a-zA-Z0-9'-]{1,24})\s+(?:itu\s+|tuh\s+|orangnya\s+|pakai\s+|pake\s+)?@\S+/i
        );
        if (explicitTeachWithName && !isGenericPlaceholder(explicitTeachWithName[1])) {
            return { alias: explicitTeachWithName[1].trim(), jid: targetJid, fromPending: false, messageTail: '' };
        }

        if (explicitPoint && pending?.key) {
            return { alias: pending.key, jid: targetJid, fromPending: true, messageTail: pending.messageTail || '' };
        }

        // Pattern: "yusril itu @628xx" or "yusril = @628xx"
        const eqMatch = clean.match(/^([a-zA-Z][a-zA-Z0-9'-]{1,24})\s*(?:=|itu|adalah|tuh)\s*@\S+$/i);
        if (eqMatch && !isGenericPlaceholder(eqMatch[1])) {
            return { alias: eqMatch[1].trim(), jid: targetJid, fromPending: false, messageTail: '' };
        }
    }

    // Case 2: Replying to someone's message without @mention: "ini yusril", "nih orangnya"
    if (validQuotedPerson) {
        const qMatch = clean.match(/^(?:ni|nih|ini|itu)\s+(?:si\s+)?([a-zA-Z][a-zA-Z0-9'-]{1,24})$/i);
        if (qMatch && !/^(orangnya|dia|siapa|apa|bukan)$/i.test(qMatch[1])) {
            return {
                alias: qMatch[1].trim(),
                jid: validQuotedPerson,
                fromPending: Boolean(pending && pending.type === 'tag_alias'),
                messageTail: pending?.messageTail || ''
            };
        }
        if (pending && pending.type === 'tag_alias' && /^(?:ni|nih|ini|itu)\s+(?:orangnya|dia|yang\s+tadi)$/i.test(clean)) {
            return {
                alias: pending.key,
                jid: validQuotedPerson,
                fromPending: true,
                messageTail: pending.messageTail || ''
            };
        }
    }

    return null;
}

export function parseTeachTermMessage({ text = '', pending = null } = {}) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean || clean.length < 4 || clean.length > 260) return null;

    // Explicit: "kalau aku bilang X itu maksudnya Y" / "kalau ada yang bilang X artinya Y"
    const mIfSay = clean.match(
        /^(?:kalau|kalo)\s+(?:aku|saya|gw|gue|ada\s+yang)\s+(?:bilang|ketik|ngetik|nanya|sebut|tanya)\s+["']?(.{2,50}?)["']?\s+(?:itu\s+)?(?:artinya|maksudnya|berarti|adalah|itu)\s+(.{2,180})$/i
    );
    if (mIfSay) {
        return { term: mIfSay[1].trim(), meaning: mIfSay[2].trim(), fromPending: false };
    }

    // Explicit: "<term> itu artinya <meaning>" / "maksudnya <term> itu <meaning>"
    const mTermMean = clean.match(
        /^(?:arti(?:nya)?|maksud(?:nya)?\s+(?:dari\s+)?)?["']?([a-zA-Z0-9][a-zA-Z0-9\s'-]{1,40}?)["']?\s+(?:itu\s+)?(?:artinya|maksudnya|adalah|berarti)\s+(.{2,180})$/i
    );
    if (mTermMean) {
        const t = mTermMean[1].trim();
        if (!/^(aku|kamu|dia|ini|itu|apa|siapa|kenapa|gimana|tolong|stevia|stevi)$/i.test(t) && !t.includes('?')) {
            return { term: t, meaning: mTermMean[2].trim(), fromPending: false };
        }
    }

    // Explicit update/learn syntax: "pelajarin <term> = <meaning>" / "update kata <term> : <meaning>"
    const mLearnEq = clean.match(/^(?:pelajar(?:i|in)|update\s+(?:kata|istilah)|kamus)\s+["']?(.{2,45}?)["']?\s*[:=]\s*(.{2,180})$/i);
    if (mLearnEq) {
        return { term: mLearnEq[1].trim(), meaning: mLearnEq[2].trim(), fromPending: false };
    }

    // Clarification answer to pending term_meaning question
    if (pending && pending.type === 'term_meaning') {
        const mClarify = clean.match(/^(?:itu\s+)?(?:artinya|maksudnya|tu|tuh|itu)\s+(.{2,180})$/i);
        if (mClarify) {
            return { term: pending.key, meaning: mClarify[1].trim(), fromPending: true };
        }
    }

    return null;
}

export async function resolveGroupMemberByName({ sock, from, targetName = '' } = {}) {
    const query = normalizeKnowledgeKey(targetName);
    if (!query || !sock || !from || !from.endsWith('@g.us')) return null;

    let meta = null;
    try {
        meta = await sock.groupMetadata(from);
    } catch {
        return null;
    }
    const participants = Array.isArray(meta?.participants) ? meta.participants : [];
    if (!participants.length) return null;

    let userDB = {};
    try {
        userDB = getAllUserData() || {};
    } catch {}

    const scored = [];
    for (const p of participants) {
        const jid = p?.id || p?.phoneNumber || p?.lid;
        if (!jid) continue;
        const candidates = [
            p?.notify,
            p?.name,
            p?.verifiedName,
            getCachedContactName([p?.id, p?.phoneNumber, p?.lid])
        ];
        const digits = String(jid).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
        if (digits && userDB[digits]) {
            candidates.push(userDB[digits].name, userDB[digits].pushName);
        }

        let bestScore = 0;
        let bestName = '';
        for (const rawCand of candidates) {
            const norm = normalizeKnowledgeKey(rawCand);
            if (!norm) continue;
            if (norm === query) {
                bestScore = 100;
                bestName = String(rawCand).trim();
                break;
            }
            const words = norm.split(' ');
            if (words.includes(query)) {
                if (bestScore < 80) {
                    bestScore = 80;
                    bestName = String(rawCand).trim();
                }
            } else if (norm.startsWith(query) && query.length >= 3) {
                if (bestScore < 60) {
                    bestScore = 60;
                    bestName = String(rawCand).trim();
                }
            } else if (norm.includes(query) && query.length >= 3) {
                if (bestScore < 40) {
                    bestScore = 40;
                    bestName = String(rawCand).trim();
                }
            }
        }
        if (bestScore > 0) {
            scored.push({ jid, displayName: bestName, score: bestScore });
        }
    }

    if (!scored.length) return null;
    scored.sort((a, b) => b.score - a.score);
    return scored[0];
}
