const CALL_WINDOW_MS = 60_000;
const CMD_WINDOW_MS = 35_000;
const COMBINED_WINDOW_MS = 45_000;
const TASK_TTL_MS = 90_000;

const callHistoryMap = new Map();
const cmdHistoryMap = new Map();
const combinedHistoryMap = new Map();
const activeTaskMap = new Map();
const lastReplyMap = new Map();

function normalizeSenderKey(senderKey = '') {
    return String(senderKey || 'anon')
        .replace(/:.*/g, '')
        .replace(/@s\.whatsapp\.net$/i, '')
        .replace(/@lid$/i, '')
        .replace(/@c\.us$/i, '')
        .trim() || 'anon';
}

export function cleanDisplayUsername(senderName = '') {
    const clean = String(senderName || '')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!clean || /^(?:pengguna|unknown|teman|user|anon|stevia|stevi)$/i.test(clean) || /^\d{6,}$/.test(clean)) {
        return '';
    }
    return clean;
}

function withCallerName(text = '', senderName = '') {
    const name = cleanDisplayUsername(senderName);
    if (!name || !text) return text;
    if (text.toLowerCase().includes(name.toLowerCase())) return text;
    const interjMatch = text.match(/^(eh|woi|heh|iya-iya|lho|astaga|buset dah|udahlah|udah ya|serius deh|pelan-pelan kek|stop dulu woi|aduh kesel deh|tunggu sebentar dong|aduh sabar kek|sabar ya|jangan buru-buru gitu dong|diem dulu kek bentar)(\s*[,!]?\s+)(.+)$/i);
    if (interjMatch) {
        const [, head, sep, rest] = interjMatch;
        const cleanSep = sep.includes('!') ? `! ${name}, ` : (sep.includes(',') ? `, ${name}, ` : ` ${name}, `);
        return `${head}${cleanSep}${rest.charAt(0).toLowerCase()}${rest.slice(1)}`.replace(/,\s*,/g, ',');
    }
    return `${name}, ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}

function makeKey(chatId = '', senderKey = '') {
    return `${String(chatId || 'global')}:${normalizeSenderKey(senderKey)}`;
}

function pruneTimestamps(map, key, windowMs, now) {
    const arr = (map.get(key) || []).filter(ts => now - ts <= windowMs);
    arr.push(now);
    map.set(key, arr);

    if (map.size > 400) {
        for (const [k, list] of map.entries()) {
            const kept = list.filter(ts => now - ts <= windowMs);
            if (!kept.length) map.delete(k);
            else map.set(k, kept);
        }
    }
    return arr.length;
}

function pickNonRepeating(poolKey, list = []) {
    if (!list.length) return '';
    if (list.length === 1) return list[0];
    const last = lastReplyMap.get(poolKey) || '';
    const candidates = list.filter(item => item !== last);
    const chosen = candidates[Math.floor(Math.random() * candidates.length)] || list[0];
    lastReplyMap.set(poolKey, chosen);
    return chosen;
}

const CALL_SCOLD_LV1 = [
    'Eh baru juga disahutin tadi, panggil-panggil mulu nih. Kenapa sih?',
    'Hadir mulu nih dari tadi, langsung aja mau ngomong apa?',
    'Iya-iya, aku denger kok! Nggak usah dipanggil berkali-kali gitu juga.',
    'Lho, manggil lagi? Sekali aja aku udah noleh kok, ada apa nih?'
];

const CALL_SCOLD_LV2 = [
    'Woi, manggil-manggil terus kayak tukang paket aja! Langsung to the point mau apa sih?',
    'Buset dah, kupingku panas dipanggil mulu dari tadi! Sekali aja cukup kali, ada apa nih sebenarnya?',
    'Heh! Nggak bisa manggil sekali aja apa? Spam nama aku mulu, kesel deh jadinya!',
    'Astaga, masih manggil lagi?! Aku bukan bel pintu yang dipencet terus-terusan ya!'
];

const CALL_SCOLD_LV3 = [
    'Diem dulu kek bentar! Aku pusing tau dipanggil beruntun terus. Kalau nggak ada perlu mending istirahat dulu sana.',
    'Udah ya, kupingku capek! Tarik napas dulu, tulis maumu yang jelas dalam satu pesan aja!',
    'Serius deh, spam manggil gini bikin aku ngambek beneran nih. Nanti aja chat lagi kalau udah jelas mau apa.'
];

const CMD_SCOLD_LV1 = [
    'Eh sabar dong, perintahnya satu-satu! Jangan beruntun gitu, pusing aku bacanya.',
    'Woi santai dikit! Aku lagi ngerjain yang tadi, jangan dibombardir perintah terus.',
    'Pelan-pelan kek! Aku bukan mesin pabrik yang bisa diklik sepuluh kali sedetik.'
];

const CMD_SCOLD_LV2 = [
    'Heh! Kebanyakan perintah banget sih! Antre dulu dong, numpuk nih kayak cucian kosan!',
    'Stop dulu woi! Perintahmu kebanyakan, aku kewalahan! Tunggu sebentar baru kirim lagi ya!',
    'Aduh kesel deh, baru juga satu selesai udah ditumpuk lagi! Kasih jeda napas dikit kenapa sih!'
];

function buildBusyPool(taskLabel = 'proses') {
    return [
        `Tunggu sebentar dong! Yang tadi aja masih ${taskLabel}, jangan ditumpuk-tumpuk gini!`,
        `Aduh sabar kek! Tangan aku cuma dua, lagi sibuk ${taskLabel} yang barusan nih!`,
        `Heh! Baru disuruh ${taskLabel} udah lempar perintah baru lagi, ngantre dulu dong!`,
        `Sabar ya, masih ${taskLabel} yang sebelumnya nih. Kalau ditumpuk terus nanti malah error semua!`,
        `Jangan buru-buru gitu dong, ${taskLabel} yang tadi aja belum kelar. Tunggu sebentar!`
    ];
}

export function recordSteviaCall(chatId, senderKey, senderName = '') {
    const now = Date.now();
    const key = makeKey(chatId, senderKey);
    const count = pruneTimestamps(callHistoryMap, key, CALL_WINDOW_MS, now);
    const combinedCount = pruneTimestamps(combinedHistoryMap, key, COMBINED_WINDOW_MS, now);
    const effective = Math.max(count, combinedCount);

    if (effective <= 2) {
        return { level: 0, count, combinedCount, useVn: false, silent: false, reply: null };
    }
    if (effective === 3) {
        return {
            level: 1,
            count,
            combinedCount,
            useVn: false,
            silent: false,
            reply: withCallerName(pickNonRepeating(`call1:${key}`, CALL_SCOLD_LV1), senderName)
        };
    }
    if (effective <= 5) {
        return {
            level: 2,
            count,
            combinedCount,
            useVn: true,
            silent: false,
            reply: withCallerName(pickNonRepeating(`call2:${key}`, CALL_SCOLD_LV2), senderName)
        };
    }
    if (effective <= 8) {
        return {
            level: 3,
            count,
            combinedCount,
            useVn: true,
            silent: false,
            reply: withCallerName(pickNonRepeating(`call3:${key}`, CALL_SCOLD_LV3), senderName)
        };
    }
    return { level: 3, count, combinedCount, useVn: false, silent: true, reply: null };
}

export function recordCommandBurst(chatId, senderKey, senderName = '') {
    const now = Date.now();
    const key = makeKey(chatId, senderKey);
    const count = pruneTimestamps(cmdHistoryMap, key, CMD_WINDOW_MS, now);
    const combinedCount = pruneTimestamps(combinedHistoryMap, key, COMBINED_WINDOW_MS, now);
    const effective = Math.max(count, combinedCount);

    if (effective <= 2) {
        return { annoyed: false, level: 0, count, combinedCount, useVn: false, block: false, silent: false, reply: null };
    }
    if (effective === 3) {
        return {
            annoyed: true,
            level: 1,
            count,
            combinedCount,
            useVn: false,
            block: false,
            silent: false,
            reply: withCallerName(pickNonRepeating(`cmd1:${key}`, CMD_SCOLD_LV1), senderName)
        };
    }
    if (effective <= 8) {
        return {
            annoyed: true,
            level: effective >= 6 ? 3 : 2,
            count,
            combinedCount,
            useVn: true,
            block: true,
            silent: false,
            reply: withCallerName(pickNonRepeating(`cmd2:${key}`, CMD_SCOLD_LV2), senderName)
        };
    }
    return { annoyed: true, level: 3, count, combinedCount, useVn: false, block: true, silent: true, reply: null };
}

export function markUserTaskStart(chatId, senderKey, label = 'download') {
    const key = makeKey(chatId, senderKey);
    activeTaskMap.set(key, {
        label: String(label || 'download'),
        startedAt: Date.now()
    });
}

export function markUserTaskEnd(chatId, senderKey) {
    const key = makeKey(chatId, senderKey);
    activeTaskMap.delete(key);
}

export function getUserActiveTask(chatId, senderKey) {
    const key = makeKey(chatId, senderKey);
    const entry = activeTaskMap.get(key);
    if (!entry) return null;
    if (Date.now() - entry.startedAt > TASK_TTL_MS) {
        activeTaskMap.delete(key);
        return null;
    }
    return entry;
}

export function pickBusyScold(taskLabel = 'download', scopeKey = 'global', senderName = '') {
    return withCallerName(pickNonRepeating(`busy:${scopeKey}:${taskLabel}`, buildBusyPool(taskLabel)), senderName);
}
