import fs from 'fs';
import path from 'path';

const STORE_FILE = path.join('./database/stevia_group_context.json');
const MAX_GROUPS = 200;
const MAX_MESSAGES_PER_GROUP = 20;
const MAX_KEYWORDS_PER_GROUP = 100;
const MAX_BIGRAMS_PER_GROUP = 60;
const SAVE_DEBOUNCE_MS = 1500;

const SHORT_DOMAIN_TERMS = new Set([
    'ai', 'ml', 'ff', 'pc', 'hp', 'os', 'ip', 'db', 'ui', 'ux',
    'js', 'ts', 'py', 'go', 'gg', 'op', 'xp', 'pr', 'wa', 'ig',
    'yt', 'tt', 'fb', 'dm', 'vc', 'qa', 'hr', 'cv', 'pt', 'db'
]);

const STOPWORDS = new Set([
    'yang', 'yg', 'dan', 'ini', 'itu', 'aku', 'saya', 'gw', 'gue', 'gua',
    'kamu', 'km', 'kmu', 'lu', 'lo', 'loe', 'nya', 'aja', 'aj', 'nih', 'tuh',
    'sih', 'deh', 'dong', 'dng', 'kok', 'lah', 'kah', 'kan', 'gak', 'ga', 'gk',
    'nggak', 'ngga', 'enggak', 'tidak', 'tdk', 'tak', 'bukan', 'bkn', 'bisa',
    'bsa', 'ada', 'lagi', 'lg', 'sudah', 'udah', 'udh', 'belum', 'blm', 'belom',
    'mau', 'mw', 'pengen', 'pingin', 'ingin', 'apa', 'ap', 'siapa', 'sapa',
    'kapan', 'kpn', 'dimana', 'dmn', 'mana', 'kenapa', 'knp', 'knpa', 'gimana',
    'gmna', 'gmn', 'bagaimana', 'dari', 'dr', 'buat', 'bt', 'untuk', 'utk',
    'sama', 'sm', 'bareng', 'brg', 'dengan', 'dgn', 'juga', 'jg', 'kalau',
    'kalo', 'kl', 'klo', 'tapi', 'tp', 'tetapi', 'cuma', 'cm', 'hanya',
    'banget', 'bgt', 'bngt', 'parah', 'amat', 'wkwk', 'wkwkwk', 'wkwkwkwk',
    'haha', 'hahaha', 'hehe', 'hehehe', 'huhu', 'xixi', 'oke', 'ok', 'okey',
    'sip', 'siap', 'iya', 'iyaa', 'yaa', 'yah', 'yes', 'nope', 'engga',
    'hai', 'haii', 'halo', 'hallo', 'hello', 'hey', 'hei', 'hy', 'oi', 'oii',
    'woy', 'woi', 'stevia', 'stevi', 'bot', 'bro', 'bang', 'bng', 'kak', 'mas',
    'mba', 'mbak', 'guys', 'gaes', 'ges', 'gan', 'sis', 'om', 'min', 'admin',
    'grup', 'group', 'gc', 'chat', 'pesan', 'kirim', 'bilang', 'blg', 'tanya',
    'nanya', 'jawab', 'jwb', 'orang', 'org', 'kayak', 'kyk', 'kya', 'seperti',
    'jadi', 'jd', 'emang', 'emg', 'memang', 'bener', 'bnr', 'benar', 'salah',
    'banyak', 'byk', 'dikit', 'dkt', 'sedikit', 'semua', 'smua', 'kita', 'kt',
    'kami', 'mereka', 'mrk', 'dia', 'doi', 'tadi', 'td', 'baru', 'nanti', 'ntar',
    'ntr', 'besok', 'bsk', 'kemarin', 'kmrn', 'sekarang', 'skrg', 'hari', 'hr',
    'jam', 'menit', 'detik', 'lebih', 'lbh', 'paling', 'yaudah', 'ywdh', 'yoi',
    'mantap', 'mantul', 'keren', 'biasa', 'santai', 'santuy', 'terus', 'trs',
    'trus', 'lalu', 'habis', 'abis', 'bikin', 'pake', 'pakai', 'liat', 'lihat',
    'tahu', 'tau', 'punya', 'pny', 'karena', 'krn', 'soalnya', 'biar', 'supaya',
    'misal', 'gitu', 'gt', 'gini', 'begitu', 'begini', 'coba', 'tolong', 'tlg',
    'saja', 'pun', 'akan', 'telah', 'masih', 'msh', 'sedang', 'sambil', 'dalam',
    'dlm', 'luar', 'atas', 'bawah', 'depan', 'belakang', 'kali', 'wah', 'ehh',
    'hmm', 'hm', 'ohh', 'oh', 'nah', 'loh', 'lho', 'pasti', 'mungkin', 'mgkn',
    'beneran', 'serius', 'seriusan', 'masa', 'emangnya', 'padahal', 'pdhl',
    'walau', 'meski', 'atau', 'ato', 'ataupun', 'maupun', 'serta', 'oleh',
    'kepada', 'kpd', 'tentang', 'ttg', 'soal', 'pas', 'saat', 'waktu', 'wkt',
    'bantu', 'masuk', 'keluar', 'datang', 'dtg', 'pergi', 'pulang', 'plg',
    'makan', 'minum', 'tidur', 'tdr', 'bangun', 'bgn', 'main', 'maen', 'kerja',
    'pagi', 'siang', 'sore', 'malam', 'malem', 'subuh', 'met', 'selamat',
    'apaan', 'apasi', 'gajelas', 'gapapa', 'gpp', 'sabar', 'bentar', 'bntr',
    'dulu', 'dl', 'lagi', 'nih', 'coy', 'cuk', 'anjir', 'anjay', 'waduh',
    'astaga', 'yaallah', 'buset', 'parah', 'gila', 'heheh', 'huh', 'hah',
    'kagak', 'ogah', 'males', 'mager', 'gabut', 'capek', 'cape', 'seneng',
    'sedih', 'bingung', 'takut', 'marah', 'kesel', 'lucu', 'bagus', 'bgs',
    'jelek', 'buruk', 'enak', 'susah', 'gampang', 'mudah', 'berat', 'ringan',
    'besar', 'kecil', 'panjang', 'pendek', 'lama', 'cepat', 'cepet', 'pelan',
    'mahal', 'murah', 'cukup', 'kurang', 'nambah', 'tambah', 'ganti', 'ubah',
    'buka', 'tutup', 'mulai', 'selesai', 'beres', 'kelar', 'lanjut', 'berhenti',
    'kasih', 'minta', 'ambil', 'taruh', 'simpan', 'hapus', 'cari', 'nemu',
    'dapat', 'dpt', 'dapatin', 'ikut', 'ajak', 'ketemu', 'ngomong', 'omong',
    'ngobrol', 'obrol', 'bahas', 'cerita', 'denger', 'dengar', 'baca', 'tulis',
    'ketik', 'share', 'tag', 'reply', 'balas', 'panggil', 'call', 'info',
    'cek', 'check', 'tes', 'test', 'hehe', 'wkwk', 'xixixi', 'kwkw'
]);

let cache = null;
let saveTimer = null;

function isGroupJid(jid = '') {
    return typeof jid === 'string' && jid.endsWith('@g.us');
}

function loadStore() {
    if (cache) return cache;
    try {
        if (fs.existsSync(STORE_FILE)) {
            const raw = fs.readFileSync(STORE_FILE, 'utf-8');
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                cache = parsed;
                return cache;
            }
        }
    } catch (err) {
        console.warn('⚠️ Gagal membaca stevia_group_context.json:', err.message);
    }
    cache = {};
    return cache;
}

function writeStoreNow() {
    if (!cache) return;
    try {
        const dir = path.dirname(STORE_FILE);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const tmpFile = `${STORE_FILE}.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify(cache, null, 2));
        fs.renameSync(tmpFile, STORE_FILE);
    } catch (err) {
        console.warn('⚠️ Gagal menyimpan stevia_group_context.json:', err.message);
    }
}

function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        writeStoreNow();
    }, SAVE_DEBOUNCE_MS);
    saveTimer.unref?.();
}

export function flushGroupContextStore() {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    writeStoreNow();
}

function ensureGroupEntry(store, groupId) {
    if (!store[groupId]) {
        const keys = Object.keys(store);
        if (keys.length >= MAX_GROUPS) {
            keys.sort((a, b) => (store[a]?.updatedAt || 0) - (store[b]?.updatedAt || 0));
            const removeCount = keys.length - MAX_GROUPS + 1;
            for (let i = 0; i < removeCount; i++) {
                delete store[keys[i]];
            }
        }
        store[groupId] = {
            messages: [],
            keywords: {},
            bigrams: {},
            totalMessages: 0,
            updatedAt: Date.now()
        };
    }
    const entry = store[groupId];
    if (!Array.isArray(entry.messages)) entry.messages = [];
    if (!entry.keywords || typeof entry.keywords !== 'object') entry.keywords = {};
    if (!entry.bigrams || typeof entry.bigrams !== 'object') entry.bigrams = {};
    if (typeof entry.totalMessages !== 'number') entry.totalMessages = entry.messages.length;
    return entry;
}

function cleanMessageForContext(raw = '') {
    return String(raw || '')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/https?:\/\/\S+/gi, ' ')
        .replace(/@\d{5,}(?:@[a-z.]+)?/gi, ' ')
        .replace(/\b\d{9,16}\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 200);
}

function hasMeaningfulChatContent(text = '') {
    const lettersOnly = String(text || '')
        .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, ' ')
        .replace(/[^a-zA-Z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (lettersOnly.length < 3) return false;
    // Skip pure laughter/filler strings like "wkwk", "haha", "p", "tes"
    if (/^(?:wkwk+|ha+h+a*|he+h+e*|hi+h+i*|hu+h+u*|xixi+|p+|ok+e*|sip|siap|ya+a*|iya+a*|hm+|oh+|eh+|lah+|nih)$/i.test(lettersOnly)) {
        return false;
    }
    return true;
}

function isCommandLikeText(text = '') {
    const trimmed = String(text || '').trim();
    if (!trimmed) return true;
    if (/^[!.\/#][a-z0-9]/i.test(trimmed)) return true;
    if (/^@\d+\s*$/.test(trimmed)) return true;
    return false;
}

function extractTopicTokens(text = '') {
    const cleaned = String(text || '')
        .toLowerCase()
        .replace(/https?:\/\/\S+/gi, ' ')
        .replace(/@\d{5,}/g, ' ')
        .replace(/\b(?:stevia|stevi)\b/gi, ' ')
        .replace(/[^a-z0-9\s_-]+/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    if (!cleaned) return [];

    const rawParts = cleaned.split(' ');
    const tokens = [];
    for (let raw of rawParts) {
        let token = raw.replace(/^[_-]+|[_-]+$/g, '');
        if (!token) continue;
        // Collapse stretched repeated characters like "kodinggg" -> "koding" or "bagussss" -> "bagus"
        token = token.replace(/(.)\1{2,}/g, '$1$1');
        if (/^\d+$/.test(token)) continue;
        if (STOPWORDS.has(token)) continue;
        if (token.length < 3 && !SHORT_DOMAIN_TERMS.has(token)) continue;
        if (token.length > 26) continue;
        if (/^(?:wk|ha|he|hi|hu|xi){2,}$/i.test(token)) continue;
        tokens.push(token);
    }
    return tokens;
}

function pruneFreqMap(mapObj, maxSize, now) {
    const entries = Object.entries(mapObj);
    if (entries.length <= maxSize) return;
    entries.sort((a, b) => computeWeightedScore(b[1], now) - computeWeightedScore(a[1], now));
    const keep = new Set(entries.slice(0, maxSize).map(([k]) => k));
    for (const k of Object.keys(mapObj)) {
        if (!keep.has(k)) delete mapObj[k];
    }
}

function computeWeightedScore(item, now) {
    if (!item || typeof item.count !== 'number') return 0;
    const ageMs = Math.max(0, now - (item.lastSeen || 0));
    const hourMs = 3_600_000;
    let boost = 0.6;
    if (ageMs <= 6 * hourMs) boost = 2.2;
    else if (ageMs <= 24 * hourMs) boost = 1.5;
    else if (ageMs <= 72 * hourMs) boost = 1.05;
    return Number((item.count * boost).toFixed(3));
}

export function recordGroupMessage(groupId, speakerName, rawText) {
    if (!isGroupJid(groupId)) return false;
    const text = cleanMessageForContext(rawText);
    if (!text || text.length < 3 || isCommandLikeText(text) || !hasMeaningfulChatContent(text)) return false;

    const store = loadStore();
    const entry = ensureGroupEntry(store, groupId);
    const now = Date.now();
    const speaker = String(speakerName || 'Member').replace(/\s+/g, ' ').trim().slice(0, 32) || 'Member';

    // Always append to rolling per-group conversation log
    entry.messages.push({ speaker, text, ts: now });
    if (entry.messages.length > MAX_MESSAGES_PER_GROUP) {
        entry.messages.splice(0, entry.messages.length - MAX_MESSAGES_PER_GROUP);
    }

    // Extract meaningful topic unigrams & bigrams strictly for this group
    const tokens = extractTopicTokens(text);
    const seenUnigram = new Set();
    for (const tok of tokens) {
        // Count once per message for keyword diversity so one spammy message doesn't distort group topics
        if (seenUnigram.has(tok)) continue;
        seenUnigram.add(tok);
        const cur = entry.keywords[tok] || { count: 0, lastSeen: now };
        cur.count += 1;
        cur.lastSeen = now;
        entry.keywords[tok] = cur;
    }

    const seenBigram = new Set();
    for (let i = 0; i < tokens.length - 1; i++) {
        const a = tokens[i];
        const b = tokens[i + 1];
        if (a === b) continue;
        const phrase = `${a} ${b}`;
        if (seenBigram.has(phrase)) continue;
        seenBigram.add(phrase);
        const cur = entry.bigrams[phrase] || { count: 0, lastSeen: now };
        cur.count += 1;
        cur.lastSeen = now;
        entry.bigrams[phrase] = cur;
    }

    entry.totalMessages += 1;
    entry.updatedAt = now;

    pruneFreqMap(entry.keywords, MAX_KEYWORDS_PER_GROUP, now);
    pruneFreqMap(entry.bigrams, MAX_BIGRAMS_PER_GROUP, now);

    scheduleSave();
    return true;
}

export function getRecentGroupContextLines(groupId, limit = 8) {
    if (!isGroupJid(groupId)) return [];
    const store = loadStore();
    const entry = store[groupId];
    if (!entry || !Array.isArray(entry.messages) || entry.messages.length === 0) return [];
    const maxLines = Math.max(1, Math.min(MAX_MESSAGES_PER_GROUP, Number(limit) || 8));
    return entry.messages
        .slice(-maxLines)
        .map(m => {
            const cleanSpeaker = String(m.speaker || 'Member').replace(/[:\[\]]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 28) || 'Member';
            const cleanText = cleanMessageForContext(m.text || '').slice(0, 160);
            if (!cleanText || !hasMeaningfulChatContent(cleanText)) return '';
            return `- ${cleanSpeaker} bilang "${cleanText}"`;
        })
        .filter(Boolean);
}

export function getGroupRecentTopics(groupId, limit = 6) {
    if (!isGroupJid(groupId)) return [];
    const store = loadStore();
    const entry = store[groupId];
    if (!entry || !Array.isArray(entry.messages) || entry.messages.length === 0) return [];

    const recentMsgs = entry.messages.slice(-10);
    const freq = new Map();
    recentMsgs.forEach((m, idx) => {
        const tokens = new Set(extractTopicTokens(m.text));
        const recencyWeight = 1 + idx * 0.15;
        for (const tok of tokens) {
            freq.set(tok, (freq.get(tok) || 0) + recencyWeight);
        }
    });

    return [...freq.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, Math.max(1, Number(limit) || 6))
        .map(([term]) => term);
}

export function getGroupTopTopics(groupId, limit = 8) {
    if (!isGroupJid(groupId)) return [];
    const store = loadStore();
    const entry = store[groupId];
    if (!entry) return [];

    const now = Date.now();
    const combined = [];

    for (const [phrase, info] of Object.entries(entry.bigrams || {})) {
        if (!info || info.count < 2) continue;
        combined.push({
            term: phrase,
            count: info.count,
            score: computeWeightedScore(info, now) * 1.25,
            isPhrase: true
        });
    }

    for (const [tok, info] of Object.entries(entry.keywords || {})) {
        if (!info || info.count < 2) continue;
        // Skip single tokens already prominently captured inside a top multi-word phrase
        combined.push({
            term: tok,
            count: info.count,
            score: computeWeightedScore(info, now),
            isPhrase: false
        });
    }

    combined.sort((a, b) => b.score - a.score || b.count - a.count);

    const selected = [];
    const coveredWords = new Set();
    for (const item of combined) {
        if (selected.length >= Math.max(1, Number(limit) || 8)) break;
        if (item.isPhrase) {
            const parts = item.term.split(' ');
            if (parts.some(w => coveredWords.has(w))) continue;
            selected.push({ term: item.term, count: item.count, score: item.score });
            parts.forEach(w => coveredWords.add(w));
        } else {
            if (coveredWords.has(item.term)) continue;
            selected.push({ term: item.term, count: item.count, score: item.score });
            coveredWords.add(item.term);
        }
    }

    // If the group is still new (< 2 repeats), fall back to most recent unique keywords
    if (selected.length === 0) {
        const recent = Object.entries(entry.keywords || {})
            .sort((a, b) => (b[1]?.lastSeen || 0) - (a[1]?.lastSeen || 0))
            .slice(0, Math.max(1, Math.min(5, Number(limit) || 5)));
        for (const [term, info] of recent) {
            selected.push({ term, count: info.count, score: computeWeightedScore(info, now) });
        }
    }

    return selected;
}

export function buildGroupDiscussionPromptHint(groupId, promptText = '') {
    if (!isGroupJid(groupId)) return '';
    const store = loadStore();
    const entry = store[groupId];
    if (!entry || entry.totalMessages === 0) return '';

    const recurring = getGroupTopTopics(groupId, 8).map(t => t.term);
    const activeNow = getGroupRecentTopics(groupId, 6);
    const parts = [];

    if (recurring.length > 0) {
        parts.push(`Topik & istilah yang sering dibahas khusus di grup ini: ${recurring.join(', ')}.`);
    }
    if (activeNow.length > 0) {
        parts.push(`Fokus pembahasan grup saat ini: ${activeNow.join(', ')}.`);
    }
    if (promptText && String(promptText).trim()) {
        const promptTokens = extractTopicTokens(promptText);
        if (promptTokens.length > 0) {
            const matched = promptTokens.filter(t => entry.keywords?.[t]?.count >= 1).slice(0, 4);
            if (matched.length > 0) {
                parts.push(`Kata kunci terkait yang pernah dibahas di grup ini: ${matched.join(', ')}.`);
            }
        }
    }

    if (parts.length === 0) return '';
    parts.push('PENTING: Tetap nyambung dengan topik grup ini saja, jangan melenceng ke pembahasan grup lain atau mengarang konteks.');
    return parts.join('\n');
}

export function clearGroupContext(groupId, { clearTopics = false } = {}) {
    if (!isGroupJid(groupId)) return false;
    const store = loadStore();
    if (!store[groupId]) return false;
    if (clearTopics) {
        delete store[groupId];
    } else {
        store[groupId].messages = [];
        store[groupId].updatedAt = Date.now();
    }
    scheduleSave();
    return true;
}

export function getGroupContextStats(groupId) {
    if (!isGroupJid(groupId)) return { totalMessages: 0, recentCount: 0, topicCount: 0 };
    const store = loadStore();
    const entry = store[groupId];
    if (!entry) return { totalMessages: 0, recentCount: 0, topicCount: 0 };
    return {
        totalMessages: entry.totalMessages || 0,
        recentCount: Array.isArray(entry.messages) ? entry.messages.length : 0,
        topicCount: Object.keys(entry.keywords || {}).length
    };
}

export function formatGroupTopicsText(groupId, groupName = '') {
    if (!isGroupJid(groupId)) {
        return 'Perintah ini khusus untuk grup ya, biar aku bisa nunjukkin topik yang aku pelajari dari obrolan grup itu.';
    }
    const stats = getGroupContextStats(groupId);
    const recurring = getGroupTopTopics(groupId, 10);
    const activeNow = getGroupRecentTopics(groupId, 6);
    const header = groupName ? `TOPIK GRUP: ${groupName}` : 'TOPIK GRUP INI';

    if (stats.totalMessages === 0 || (recurring.length === 0 && activeNow.length === 0)) {
        return `╭──🧠 *${header}* ──⬣\n│ Belum cukup obrolan buat dipelajari di grup ini.\n│ Ngobrol santai aja nanti aku otomatis paham topiknya.\n╰⬣`;
    }

    const lines = [
        `╭──🧠 *${header}* ──⬣`,
        `│ 📊 Pesan dipelajari: *${stats.totalMessages}* (tersimpan ${stats.recentCount} chat terakhir)`
    ];
    if (activeNow.length > 0) {
        lines.push(`│ 🔥 Sedang dibahas: ${activeNow.join(', ')}`);
    }
    if (recurring.length > 0) {
        lines.push('│ 📚 Topik langganan grup:');
        recurring.forEach((t, i) => {
            lines.push(`│ ${i + 1}. *${t.term}* (${t.count}x)`);
        });
    }
    lines.push('│ 💡 Terpisah khusus grup ini, nggak nyampur ke grup lain.');
    lines.push('╰⬣');
    return lines.join('\n');
}
