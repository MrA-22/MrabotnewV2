import fs from 'fs';
import path from 'path';

const MEMORY_FILE = path.join('./database/stevia_memory.json');
const MAX_LIKES = 8;
const MAX_FACTS = 10;

function ensureDbDir() {
    if (!fs.existsSync('./database')) {
        fs.mkdirSync('./database', { recursive: true });
    }
}

function loadAllMemories() {
    try {
        if (!fs.existsSync(MEMORY_FILE)) return {};
        const parsed = JSON.parse(fs.readFileSync(MEMORY_FILE, 'utf8'));
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

function saveAllMemories(data) {
    try {
        ensureDbDir();
        fs.writeFileSync(MEMORY_FILE, JSON.stringify(data, null, 2));
    } catch (err) {
        console.warn('⚠️ Gagal menyimpan stevia_memory.json:', err.message);
    }
}

export function normalizeUserKey(senderJid = '') {
    const raw = String(senderJid || '').trim();
    if (!raw) return '';
    return raw.split('@')[0].split(':')[0].replace(/[^0-9a-zA-Z_-]/g, '');
}

function sanitizeValue(raw = '', maxLen = 60) {
    return String(raw || '')
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/^["'“”`]+|["'“”`.,!?]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

export function getUserMemory(senderJid) {
    const key = normalizeUserKey(senderJid);
    if (!key) return { nickname: '', city: '', likes: [], facts: [] };
    const all = loadAllMemories();
    const entry = all[key] || {};
    return {
        nickname: String(entry.nickname || ''),
        city: String(entry.city || ''),
        likes: Array.isArray(entry.likes) ? entry.likes.filter(Boolean).slice(0, MAX_LIKES) : [],
        facts: Array.isArray(entry.facts) ? entry.facts.filter(Boolean).slice(0, MAX_FACTS) : []
    };
}

export function updateUserMemory(senderJid, patch = {}) {
    const key = normalizeUserKey(senderJid);
    if (!key) return null;
    const all = loadAllMemories();
    const cur = getUserMemory(key);

    if (typeof patch.nickname === 'string' && patch.nickname.trim()) {
        cur.nickname = sanitizeValue(patch.nickname, 30);
    }
    if (typeof patch.city === 'string' && patch.city.trim()) {
        cur.city = sanitizeValue(patch.city, 40);
    }
    if (typeof patch.addLike === 'string' && patch.addLike.trim()) {
        const val = sanitizeValue(patch.addLike, 45);
        if (val && !cur.likes.some(x => x.toLowerCase() === val.toLowerCase())) {
            cur.likes = [...cur.likes, val].slice(-MAX_LIKES);
        }
    }
    if (typeof patch.addFact === 'string' && patch.addFact.trim()) {
        const val = sanitizeValue(patch.addFact, 120);
        if (val && !cur.facts.some(x => x.toLowerCase() === val.toLowerCase())) {
            cur.facts = [...cur.facts, val].slice(-MAX_FACTS);
        }
    }

    all[key] = {
        ...cur,
        updatedAt: Date.now()
    };
    saveAllMemories(all);
    return cur;
}

export function clearUserMemory(senderJid) {
    const key = normalizeUserKey(senderJid);
    if (!key) return false;
    const all = loadAllMemories();
    if (!all[key]) return false;
    delete all[key];
    saveAllMemories(all);
    return true;
}

/**
 * Conservative automatic extraction of explicit user facts during casual chat.
 */
export function learnFromUserMessage(senderJid, rawText = '') {
    const text = String(rawText || '').trim();
    if (!text || text.length < 6 || text.length > 180) return null;
    if (text.includes('?')) return null;

    const patch = {};

    const nickMatch = text.match(/^(?:(?:oh\s+iya|btw|eh|hei|hai|halo)\s*,?\s*)?(?:panggil\s+(?:aku|saya|gw|gue)|nama\s+panggilanku|namaku)\s+([a-zA-Z][a-zA-Z0-9\s'-]{1,20})(?:$|[,.!])/i);
    if (nickMatch) {
        const candidate = sanitizeValue(nickMatch[1], 24);
        if (candidate && !/^(apa|siapa|gak|nggak|bukan|itu|ini|yang|aja)$/i.test(candidate)) {
            patch.nickname = candidate;
        }
    }

    const cityMatch = text.match(/\b(?:aku|saya|gw|gue)\s+(?:tinggal|domisili|asal|hidup)\s+(?:di|dari)\s+([a-zA-Z][a-zA-Z\s]{2,28})(?:$|[,.!])/i);
    if (cityMatch) {
        const candidate = sanitizeValue(cityMatch[1], 30);
        if (candidate && !/^(sini|situ|sana|rumah|kos|kampung|kota)$/i.test(candidate)) {
            patch.city = candidate;
        }
    }

    const likeMatch = text.match(/\b(?:aku|saya|gw|gue)\s+(?:(?:paling|sangat|lagi)\s+)?(?:suka|hobi)\s+(?:banget\s+)?([a-zA-Z0-9][a-zA-Z0-9\s]{2,32})(?:$|[,.!])/i);
    if (likeMatch) {
        const candidate = sanitizeValue(likeMatch[1], 35);
        if (candidate && !/^(sama|kamu|dia|kalian|ngobrol|gitu|gini|aja|banget)$/i.test(candidate)) {
            patch.addLike = candidate;
        }
    }

    if (!Object.keys(patch).length) return null;
    return updateUserMemory(senderJid, patch);
}

/**
 * Parses explicit "ingat / inget ..." commands.
 */
export function parseRememberFact(body = '') {
    const clean = String(body || '').trim();
    const m = clean.match(/^(?:tolong\s+)?(?:inget(?:in)?|ingat(?:kan)?)\s+(?:ya\s+|kalau\s+|kalo\s+|bahwa\s+)?(.{3,120})$/i);
    if (!m) return null;
    // Skip reminder phrases with time expressions (handled by steviaReminder.js)
    const rest = m[1].trim();
    if (/\b(?:\d+\s*(?:detik|dtk|menit|mnt|jam|hari)|jam\s+\d{1,2}|besok|lusa|nanti\s+(?:pagi|siang|sore|malam))\b/i.test(rest)) {
        return null;
    }
    return sanitizeValue(rest, 120);
}

export function buildMemoryPromptHint(senderJid) {
    const mem = getUserMemory(senderJid);
    const parts = [];
    if (mem.nickname) parts.push(`nama panggilan user: ${mem.nickname}`);
    if (mem.city) parts.push(`kota user: ${mem.city}`);
    if (mem.likes.length) parts.push(`hal yang disukai user: ${mem.likes.join(', ')}`);
    if (mem.facts.length) parts.push(`catatan tentang user: ${mem.facts.slice(-5).join('; ')}`);
    if (!parts.length) return '';
    return `Info user yang sudah kamu ingat (gunakan secara wajar bila relevan, jangan dipaksakan): ${parts.join(' | ')}.`;
}

export function formatUserMemoryText(senderJid, fallbackName = 'Kamu') {
    const mem = getUserMemory(senderJid);
    const hasAny = mem.nickname || mem.city || mem.likes.length || mem.facts.length;
    if (!hasAny) {
        return `╭──🧠 *MEMORI STEVIA* ──⬣\n│ Belum ada catatan tersimpan untuk *${fallbackName}*.\n│ Contoh: *stevia inget aku suka kopi susu*\n│ Atau: *stevia panggil aku Arif*\n╰⬣`;
    }
    const lines = [];
    if (mem.nickname) lines.push(`│ 🏷️ Panggilan : ${mem.nickname}`);
    if (mem.city) lines.push(`│ 📍 Kota      : ${mem.city}`);
    if (mem.likes.length) lines.push(`│ ❤️ Suka/Hobi : ${mem.likes.join(', ')}`);
    if (mem.facts.length) {
        lines.push('│ 📝 Catatan   :');
        mem.facts.forEach((f, i) => lines.push(`│   ${i + 1}. ${f}`));
    }
    return `╭──🧠 *MEMORI STEVIA* ──⬣\n${lines.join('\n')}\n│\n│ Hapus semua: *stevia lupa memori*\n╰⬣`;
}
