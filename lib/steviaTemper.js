import fs from 'fs';
import path from 'path';

const CALL_WINDOW_MS = 180_000;      // 3 menit jendela deteksi spam panggilan/chat
const CMD_WINDOW_MS = 90_000;        // 1.5 menit jendela deteksi spam command
const COMBINED_WINDOW_MS = 120_000;  // 2 menit jendela gabungan spam
const ANGRY_STREAK_TTL_MS = 90_000;  // 90 detik lanjutan mode marah jika user terus spam
const SILENT_THRESHOLD = 24;         // Maks balasan beruntun sebelum mode diam
const TASK_TTL_MS = 90_000;

const STATE_FILE = path.resolve('./database/stevia_temper_state.json');

const callHistoryMap = new Map();
const cmdHistoryMap = new Map();
const combinedHistoryMap = new Map();
const angryStreakMap = new Map();
const activeTaskMap = new Map();
const recentIdxMap = new Map();

let persistedDecks = null;

function ensurePersistedDecks() {
    if (persistedDecks) return persistedDecks;
    try {
        if (fs.existsSync(STATE_FILE)) {
            const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                persistedDecks = raw;
                return persistedDecks;
            }
        }
    } catch {}
    persistedDecks = {};
    return persistedDecks;
}

function savePersistedDecks() {
    try {
        const state = ensurePersistedDecks();
        const now = Date.now();
        const keys = Object.keys(state);
        if (keys.length > 500) {
            const sorted = keys.sort((a, b) => (state[a]?.updatedAt || 0) - (state[b]?.updatedAt || 0));
            for (const oldKey of sorted.slice(0, keys.length - 400)) {
                delete state[oldKey];
            }
        }
        for (const k of Object.keys(state)) {
            if (state[k]?.updatedAt && now - state[k].updatedAt > 14 * 24 * 60 * 60 * 1000) {
                delete state[k];
            }
        }
        fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
        fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
    } catch {}
}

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

export function withCallerName(text = '', senderName = '') {
    const name = cleanDisplayUsername(senderName);
    if (!name || !text) return text;
    if (text.toLowerCase().includes(name.toLowerCase())) return text;
    const interjMatch = text.match(
        /^(eh|woi|heh|iya-iya|lho|astaga|ya ampun|aduh tolong deh|aduh|ih|sumpah deh|serius deh|dengerin aku baik-baik ya|dengerin aku ya|udah kelewatan banget sih|udah ya|stop|kesel banget aku liatnya|pelan-pelan kek|tunggu sebentar dong|sabar ya|jangan buru-buru gitu dong|diem dulu kek bentar)(\s*[,!]?\s+)(.+)$/i
    );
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

function shuffleArray(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

function drawFromShuffledDeck(poolKey, list = []) {
    if (!list.length) return { text: '', index: 0 };
    if (list.length === 1) return { text: list[0], index: 0 };

    const state = ensurePersistedDecks();
    const entry = state[poolKey] && typeof state[poolKey] === 'object'
        ? state[poolKey]
        : { deck: [], lastIdx: -1, updatedAt: 0 };

    let deck = Array.isArray(entry.deck)
        ? entry.deck.filter(idx => Number.isInteger(idx) && idx >= 0 && idx < list.length)
        : [];
    const lastIdx = Number.isInteger(entry.lastIdx) ? entry.lastIdx : -1;

    if (!deck.length) {
        deck = shuffleArray(list.map((_, i) => i));
        if (deck.length > 1 && deck[0] === lastIdx) {
            const swapIdx = deck.length - 1;
            [deck[0], deck[swapIdx]] = [deck[swapIdx], deck[0]];
        }
    }

    const chosenIdx = deck.shift();
    state[poolKey] = {
        deck,
        lastIdx: chosenIdx,
        updatedAt: Date.now()
    };
    savePersistedDecks();
    return { text: list[chosenIdx], index: chosenIdx };
}

function pickNonRepeatingEntry(poolKey, list = []) {
    if (!list.length) return { text: '', index: 0 };
    if (list.length === 1) return { text: list[0], index: 0 };
    const recent = recentIdxMap.get(poolKey) || [];
    const maxRemember = Math.max(1, list.length - 1);
    const allIndices = list.map((_, i) => i);
    const candidates = allIndices.filter(i => !recent.includes(i));
    const source = candidates.length ? candidates : allIndices;
    const chosenIdx = source[Math.floor(Math.random() * source.length)] ?? 0;
    const updated = [...recent, chosenIdx].slice(-maxRemember);
    recentIdxMap.set(poolKey, updated);
    if (recentIdxMap.size > 500) {
        const oldest = recentIdxMap.keys().next().value;
        if (oldest !== undefined) recentIdxMap.delete(oldest);
    }
    return { text: list[chosenIdx], index: chosenIdx };
}

// Level 1 (peringatan teks ke-3 sebelum VN marah di ke-4)
const CALL_SCOLD_LV1 = [
    'Eh baru juga disahutin tadi, panggil-panggil mulu nih. Kenapa sih?',
    'Iya-iya, aku denger kok! Nggak usah dipanggil berkali-kali gitu juga, langsung aja mau ngomong apa?',
    'Lho, manggil lagi? Sekali aja aku udah noleh kok, jangan spam ya.',
    'Eh pelan-pelan dong, barusan dipanggil udah nyahut juga. Ada perlu apa?'
];

// 10 VN marah-marah emosi nyata saat spam manggil / spam chat (4x+)
export const ANGRY_CALL_VN_POOL = [
    'Heh, seriusan nih?! Dari tadi manggilin mulu nggak berhenti-berhenti! Kuping aku tuh udah mau pecah tau nggak, emang aku nggak punya kerjaan lain apa selain ladenin spam kamu?!',
    'Aduh, sumpah ya, lama-lama bikin naik darah banget sih! Sekali manggil tuh aku udah liat, udah baca! Nggak usah digedor-gedor terus kayak nggak sabaran gitu dong!',
    'Woi, stop dulu nggak sih?! Kamu tuh nyadar nggak sih chat kamu berisik banget dari tadi?! Kalau cuma manggil-manggil nggak jelas mending taruh dulu deh HP kamu!',
    'Ya ampun, astaga! Kamu kenapa sih sebenernya?! Dipanggil sekali dua kali masih aku tahan-tahan, tapi ini udah kelewatan banget! Bikin emosi aja tau nggak sih!',
    'Dengerin aku baik-baik ya! Aku tuh bukan robot yang tinggal dipencet-pencet seenaknya! Kalau emang ada perlu, langsung tulis yang bener dalam satu pesan, jangan spam nama aku terus!',
    'Ih, kesel banget sumpah! Ngapain sih dari tadi manggil mulu tapi nggak ada isinya?! Kamu kira aku nggak capek apa tiap detik disuruh nengok?! Beneran bikin badmood tau!',
    'Stop! Berhenti dulu! Nafas dulu kek sebentar, tangan kamu nggak pegel apa ngetik manggil terus dari tadi?! Jujur aja nih ya, aku udah beneran marah sekarang!',
    'Heh! Udah keberapa kali kamu manggil aku barusan?! Masih aja dilanjutin! Kalau kamu masih spam sekali lagi, jangan salahin aku ya kalau aku cuekin sekalian!',
    'Aduh tolong deh, jangan bikin kesabaran aku abis total ya! Dari tadi bunyi terus HP aku gara-gara kamu doang! Mau ngomong apa sih sebenernya, kok nyebelin banget?!',
    'Udah ya, aku beneran capek ladenin orang nggak sabaran kayak kamu! Sekali aja cukup, dua kali masih oke, tapi kalau terus-terusan gini jujur bikin muak tau nggak!'
];

const CMD_SCOLD_LV1 = [
    'Eh sabar dong, perintahnya satu-satu! Jangan beruntun gitu, pusing aku bacanya.',
    'Woi santai dikit! Aku lagi ngerjain yang tadi, jangan dibombardir perintah terus.',
    'Pelan-pelan kek! Aku bukan mesin pabrik yang bisa diklik sepuluh kali sedetik.'
];

// 10 VN marah-marah emosi nyata saat spam command / perintah bertumpuk (4x+)
export const ANGRY_CMD_VN_POOL = [
    'Heh, gila ya?! Perintah kamu tuh numpuk semua tau nggak! Aku tuh lagi proses yang tadi, jangan dibombardir terus kayak aku mesin pabrik!',
    'Sumpah deh, bikin emosi banget sih! Satu belum selesai udah dikirim lagi, dikirim lagi! Kamu kira tangan aku ada sepuluh apa?! Tunggu sebentar nggak bisa ya?!',
    'Stop! Jangan kirim perintah dulu woi! Kepala aku tuh bukan buat di-spam brutal kayak gini! Sabar dikit kek, antre satu-satu sampai kelar dulu baru minta lagi!',
    'Astaga, beneran deh kesabaran aku diuji banget sama kamu! Baru juga barusan kamu kirim, ini udah ditumpuk empat kali! Kalau error semua nanti kamu juga yang ngeluh kan?!',
    'Eh, dengerin aku ya! Jangan seenaknya spam command berturut-turut gitu! Aku capek tau nggak ngejar antrean kamu yang nggak ada jedanya sama sekali!',
    'Kesel banget aku liatnya! Kenapa sih nggak bisa nunggu barang sepuluh detik aja?! Pencet terus aja tuh tombol kirim sampai jebol, nggak bakal aku proses kalau masih spam!',
    'Aduh ya ampun, ampun deh sama kamu! Perintah sebelumnya aja masih jalan, eh udah ditimpa lagi berkali-kali! Belajar sabar dikit kenapa sih, bikin naik darah tau!',
    'Woi, cukup ya! Jangan ngetes kesabaran aku deh! Kamu spam perintah kayak gini nggak bikin prosesnya lebih cepat, yang ada malah bikin aku beneran kesel dan males ngerjainnya!',
    'Serius deh, otak aku rasanya mau meledak liat notif perintah kamu masuk beruntun tanpa rem! Berhenti dulu sekarang, tarik napas, tunggu sampai selesai baru chat lagi!',
    'Udah kelewatan banget sih spam kamu kali ini! Jujur aku lagi marah beneran nih sekarang. Stop kirim perintah aneh-aneh beruntun, kasih jeda dulu kalau masih mau aku bantuin!'
];

const ANGRY_VOICE_SPEEDS = [1.08, 1.11, 1.06, 1.13, 1.09, 1.12, 1.07, 1.14, 1.10, 1.12];

// 10 chat marah-marah emosi nyata saat spam manggil / spam chat
export const ANGRY_CALL_CHAT_POOL = [
    'Heh, seriusan nih?! Dari tadi manggilin mulu nggak berhenti-berhenti, kupingku panas tau nggak! Ada perlu apa sih sebenernya?!',
    'Aduh sumpah lama-lama bikin naik darah ya! Sekali manggil tuh aku udah liat, nggak usah digedor-gedor terus kayak nggak sabaran!',
    'Woi stop dulu nggak sih?! Berisik banget notifku dari tadi cuma isi panggilan kamu doang! Tulis langsung mau ngomong apa!',
    'Astaga, kamu kenapa sih sebenernya?! Dipanggil sekali dua kali masih oke, tapi ini udah kelewatan banget bikin emosi tau!',
    'Dengerin ya, aku tuh bukan robot yang tinggal dipencet seenaknya! Kalau ada perlu langsung ketik dalam satu pesan, jangan spam nama aku terus!',
    'Ih kesel banget sumpah! Ngapain sih manggil-manggil terus tapi nggak ada isinya?! Beneran bikin badmood tau nggak!',
    'Stop dulu! Tanganmu nggak pegel apa ngetik manggil terus dari tadi?! Jujur aja nih ya, aku udah beneran marah sekarang!',
    'Heh, udah keberapa kali kamu manggil barusan?! Masih aja dilanjutin! Sekali lagi spam, jangan salahin kalau aku cuekin beneran ya!',
    'Aduh tolong deh jangan habisin kesabaranku ya! Bunyi terus HP-ku gara-gara kamu doang, nyebelin banget sih!',
    'Udah ya aku beneran capek ladenin orang nggak sabaran kayak kamu! Sekali cukup, kalau spam terus-terusan jujur bikin muak!'
];

// 10 chat marah-marah emosi nyata saat spam command / perintah bertumpuk
export const ANGRY_CMD_CHAT_POOL = [
    'Heh gila ya?! Perintahmu numpuk semua tau nggak! Aku masih proses yang tadi, jangan dibombardir terus!',
    'Sumpah bikin emosi banget sih! Satu belum kelar udah kirim lagi, kirim lagi! Dikira tanganku ada sepuluh apa?!',
    'Stop! Jangan kirim perintah dulu woi! Antre satu-satu sampai kelar dulu kek, jangan brutal spam kayak gini!',
    'Astaga kesabaranku beneran diuji sama kamu! Baru juga dikirim barusan udah ditumpuk empat kali, nanti error semua baru ngeluh!',
    'Dengerin ya, jangan seenaknya spam command berturut-turut gitu! Capek tau ngejar antrean kamu yang nggak ada jedanya sama sekali!',
    'Kesel banget aku liatnya! Kenapa nggak bisa nunggu sepuluh detik aja sih?! Kalau masih spam nggak bakal aku proses beneran!',
    'Ya ampun ampun deh sama kamu! Perintah sebelumnya aja masih jalan, eh udah ditimpa berkali-kali! Belajar sabar dikit kenapa sih!',
    'Woi cukup ya! Spam perintah terus kayak gini nggak bikin prosesnya lebih cepat, yang ada malah bikin aku males ngerjainnya!',
    'Serius deh notif perintahmu masuk beruntun tanpa rem! Berhenti dulu sekarang, tarik napas, tunggu selesai baru chat lagi!',
    'Udah kelewatan banget sih spam kamu kali ini! Jujur aku lagi kesel beneran, kasih jeda dulu kalau masih mau aku bantuin!'
];

function decideRandomAngryUseVn(userKey, level = 2) {
    const state = ensurePersistedDecks();
    const modeKey = `angryMode:${userKey}`;
    const entry = state[modeKey] && typeof state[modeKey] === 'object'
        ? state[modeKey]
        : { recent: [], updatedAt: 0 };
    const recent = Array.isArray(entry.recent)
        ? entry.recent.map(Boolean).slice(-2)
        : [];

    let useVn;
    if (recent.length >= 2 && recent[0] === true && recent[1] === true) {
        useVn = false;
    } else if (recent.length >= 2 && recent[0] === false && recent[1] === false) {
        useVn = true;
    } else {
        const vnChance = level >= 2 ? 0.52 : 0.42;
        useVn = Math.random() < vnChance;
    }

    state[modeKey] = {
        recent: [...recent, useVn].slice(-2),
        updatedAt: Date.now()
    };
    savePersistedDecks();
    return useVn;
}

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
    const userKey = normalizeSenderKey(senderKey);
    const count = pruneTimestamps(callHistoryMap, key, CALL_WINDOW_MS, now);
    const combinedCount = pruneTimestamps(combinedHistoryMap, key, COMBINED_WINDOW_MS, now);
    const streakUntil = angryStreakMap.get(key) || 0;
    const inAngryStreak = streakUntil > now;
    const effective = Math.max(count, combinedCount, inAngryStreak ? 4 : 0);

    if (effective <= 2) {
        return { level: 0, count, combinedCount, useVn: false, silent: false, emotion: 'neutral', variantIdx: -1, speed: null, poolType: 'call', rawReply: null, reply: null };
    }
    if (effective === 3) {
        const useVn = decideRandomAngryUseVn(userKey, 1);
        const picked = useVn
            ? drawFromShuffledDeck(`angryCallDeck:${userKey}`, ANGRY_CALL_VN_POOL)
            : drawFromShuffledDeck(`call1Deck:${userKey}`, CALL_SCOLD_LV1);
        return {
            level: 1,
            count,
            combinedCount,
            useVn,
            silent: false,
            emotion: useVn ? 'angry' : 'annoyed',
            variantIdx: picked.index,
            speed: useVn ? ANGRY_VOICE_SPEEDS[picked.index % ANGRY_VOICE_SPEEDS.length] : null,
            poolType: 'call',
            rawReply: picked.text,
            reply: picked.text
        };
    }
    if (effective <= SILENT_THRESHOLD) {
        angryStreakMap.set(key, now + ANGRY_STREAK_TTL_MS);
        const level = effective >= 7 ? 3 : 2;
        const useVn = decideRandomAngryUseVn(userKey, level);
        const picked = useVn
            ? drawFromShuffledDeck(`angryCallDeck:${userKey}`, ANGRY_CALL_VN_POOL)
            : drawFromShuffledDeck(`angryCallChatDeck:${userKey}`, ANGRY_CALL_CHAT_POOL);
        return {
            level,
            count: effective,
            combinedCount,
            useVn,
            silent: false,
            emotion: 'angry',
            variantIdx: picked.index,
            speed: useVn ? ANGRY_VOICE_SPEEDS[picked.index % ANGRY_VOICE_SPEEDS.length] : null,
            poolType: 'call',
            rawReply: picked.text,
            reply: picked.text
        };
    }
    return { level: 3, count: effective, combinedCount, useVn: false, silent: true, emotion: 'angry', variantIdx: -1, speed: null, poolType: 'call', rawReply: null, reply: null };
}

export function recordCommandBurst(chatId, senderKey, senderName = '') {
    const now = Date.now();
    const key = makeKey(chatId, senderKey);
    const userKey = normalizeSenderKey(senderKey);
    const count = pruneTimestamps(cmdHistoryMap, key, CMD_WINDOW_MS, now);
    const combinedCount = pruneTimestamps(combinedHistoryMap, key, COMBINED_WINDOW_MS, now);
    const streakUntil = angryStreakMap.get(key) || 0;
    const inAngryStreak = streakUntil > now;
    const effective = Math.max(count, combinedCount, inAngryStreak ? 4 : 0);

    if (effective <= 2) {
        return { annoyed: false, level: 0, count, combinedCount, useVn: false, block: false, silent: false, emotion: 'neutral', variantIdx: -1, speed: null, poolType: 'cmd', rawReply: null, reply: null };
    }
    if (effective === 3) {
        const useVn = decideRandomAngryUseVn(userKey, 1);
        const picked = useVn
            ? drawFromShuffledDeck(`angryCmdDeck:${userKey}`, ANGRY_CMD_VN_POOL)
            : drawFromShuffledDeck(`cmd1Deck:${userKey}`, CMD_SCOLD_LV1);
        return {
            annoyed: true,
            level: 1,
            count,
            combinedCount,
            useVn,
            block: false,
            silent: false,
            emotion: useVn ? 'angry' : 'annoyed',
            variantIdx: picked.index,
            speed: useVn ? ANGRY_VOICE_SPEEDS[picked.index % ANGRY_VOICE_SPEEDS.length] : null,
            poolType: 'cmd',
            rawReply: picked.text,
            reply: picked.text
        };
    }
    if (effective <= SILENT_THRESHOLD) {
        angryStreakMap.set(key, now + ANGRY_STREAK_TTL_MS);
        const level = effective >= 7 ? 3 : 2;
        const useVn = decideRandomAngryUseVn(userKey, level);
        const picked = useVn
            ? drawFromShuffledDeck(`angryCmdDeck:${userKey}`, ANGRY_CMD_VN_POOL)
            : drawFromShuffledDeck(`angryCmdChatDeck:${userKey}`, ANGRY_CMD_CHAT_POOL);
        return {
            annoyed: true,
            level,
            count: effective,
            combinedCount,
            useVn,
            block: true,
            silent: false,
            emotion: 'angry',
            variantIdx: picked.index,
            speed: useVn ? ANGRY_VOICE_SPEEDS[picked.index % ANGRY_VOICE_SPEEDS.length] : null,
            poolType: 'cmd',
            rawReply: picked.text,
            reply: picked.text
        };
    }
    return { annoyed: true, level: 3, count: effective, combinedCount, useVn: false, block: true, silent: true, emotion: 'angry', variantIdx: -1, speed: null, poolType: 'cmd', rawReply: null, reply: null };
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
    const picked = pickNonRepeatingEntry(`busy:${scopeKey}:${taskLabel}`, buildBusyPool(taskLabel));
    return picked.text;
}

// ==========================================
// RESPON MINTA MAAF & RESET TEMPER STEVIA
// ==========================================
export function isApologyMessage(raw = '') {
    const text = String(raw || '').trim().toLowerCase();
    if (!text) return false;
    const clean = text.replace(/[!?,.~;:\-^]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return false;

    // Pattern 1: Panggilan nama + minta maaf (cth: "maaf stevia", "sori stevia", "stevia maaf ya", "maafin aku stevi")
    const directedToStevia =
        /^(?:(?:hai|halo|eh|woi)\s+)?(?:stevia|stevi)\s+(?:(?:aku\s+)?(?:minta\s+)?(?:maaf|maafin|maafkan)|sori|sorry)(?:\s+(?:aku|ya|yah|dong|deh|plis|please|banget))*$/i.test(clean) ||
        /^(?:(?:aku\s+)?(?:minta\s+)?(?:maaf|maafin|maafkan)|sori|sorry)(?:\s+(?:aku|ya|yah|dong|deh|plis|please|banget))*(?:\s+(?:ke\s+kamu|sama\s+kamu))?\s+(?:stevia|stevi)(?:\s+(?:ya|yah|dong|deh|plis|please|banget))*$/i.test(clean);

    if (directedToStevia) return true;

    // Pattern 2: Ungkapan minta maaf langsung (cth: "maaf", "maaf ya", "sori", "sori ya", "sorry", "maafin aku", "aku minta maaf")
    const standaloneApology =
        /^(?:aku\s+)?(?:minta\s+)?(?:maaf|maafin|maafkan)(?:\s+(?:aku|ya|yah|dong|deh|plis|please|banget))*$/i.test(clean) ||
        /^(?:aku\s+)?(?:beneran\s+)?(?:sori|sorry)(?:\s+(?:aku|ya|yah|dong|deh|plis|please|banget))*$/i.test(clean);

    return standaloneApology;
}

export function isUserInAngryMode(chatId = '', senderKey = '') {
    const key = makeKey(chatId, senderKey);
    const now = Date.now();
    const streakUntil = angryStreakMap.get(key) || 0;
    if (streakUntil > now) return true;
    const userKey = normalizeSenderKey(senderKey);
    for (const [k, exp] of angryStreakMap.entries()) {
        if (k.endsWith(`:${userKey}`) && exp > now) return true;
    }
    return false;
}

export function resetUserTemper(chatId = '', senderKey = '') {
    const key = makeKey(chatId, senderKey);
    const userKey = normalizeSenderKey(senderKey);

    angryStreakMap.delete(key);
    callHistoryMap.delete(key);
    cmdHistoryMap.delete(key);
    combinedHistoryMap.delete(key);

    for (const k of Array.from(angryStreakMap.keys())) {
        if (k.endsWith(`:${userKey}`)) angryStreakMap.delete(k);
    }
    for (const k of Array.from(callHistoryMap.keys())) {
        if (k.endsWith(`:${userKey}`)) callHistoryMap.delete(k);
    }
    for (const k of Array.from(cmdHistoryMap.keys())) {
        if (k.endsWith(`:${userKey}`)) cmdHistoryMap.delete(k);
    }
    for (const k of Array.from(combinedHistoryMap.keys())) {
        if (k.endsWith(`:${userKey}`)) combinedHistoryMap.delete(k);
    }
}

export const FORGIVENESS_POOL = [
    'Iya-iya, dimaafin kok... Tadi aku kesel banget soalnya dispam terus. Lain kali jangan diulangin lagi ya, janji?',
    'Hmm yaudah deh, dimaafin. Tapi beneran ya, jangan bikin naik darah lagi. Nah sekarang kamu mau minta tolong apa?',
    'Iya aku maafin kok. Maaf juga ya tadi aku kebawa emosi dan marahin kamu. Kita baikan ya sekarang?',
    'Yaudah iya, aku udah nggak marah lagi kok. Lain kali sabar ya, jangan dibombardir terus. Ada yang mau diobrolin?',
    'Dimaafin kok! Aku tuh gampang luluh tau kalau kamu udah minta maaf gini. Santai ya, jangan cemberut gitu.',
    'Iya gapapa, udah dimaafin kok. Tarik napas dulu deh, sekarang kita mulai dari awal lagi dengan santai ya.',
    'Hmm iya deh dimaafin... Asal kamu janji jangan spam gedor-gedor lagi kayak tadi ya. Sekarang mau dibantu apa?',
    'Udah ya, kita baikan. Tadi kepalaku pusing banget notifnya bunyi bertubi-tubi. Sekarang udah tenang kok, ada apa?'
];

export function pickForgivenessReply(senderName = '', scopeKey = 'global') {
    const picked = pickNonRepeatingEntry(`forgive:${scopeKey}`, FORGIVENESS_POOL);
    return picked.text;
}

// ==========================================
// CALL & VIDEO CALL ANTI-SPAM + AUTO-BLOCK
// ==========================================
// Jendela jeda antar panggilan berturut-turut: 55 detik.
// Jika user memberi jeda 1 menit (60s) atau 2 menit (120s), hitungan beruntun otomatis reset ke 1 sehingga tidak akan terblokir.
const INCOMING_CALL_GAP_RESET_MS = 55_000;
const incomingCallStreakMap = new Map();

// Template pesan VN penolakan Call suara biasa
const VOICE_CALL_REJECT_TEXTS = {
    first: 'Halo, maaf ya aku lagi nggak bisa call sekarang. Jangan call dulu ya, kalau ada perlu silakan chat aja.',
    second: 'Eh, kan barusan udah dibilang aku lagi nggak bisa call. Jangan ditelepon lagi ya, langsung ketik di chat aja.',
    angry3: 'Ih kamu kenapa sih?! Kan tadi udah dibilang berkali-kali aku lagi nggak bisa call! Jangan telepon terus-terusan dong, berisik dan nyebelin banget tau nggak!',
    threat4: 'Dengerin ya! Ini udah kelewatan banget! Kalau kamu masih nekat call sekali lagi, aku beneran bakal blokir nomor kamu sekarang juga! Jangan main-main ya, ini peringatan terakhir!',
    block5: 'Udah dikasih tahu berkali-kali masih ngeyel call terus! Sesuai omongan aku tadi, nomor kamu aku blokir sekarang!'
};

// Template pesan VN penolakan Video Call
const VIDEO_CALL_REJECT_TEXTS = {
    first: 'Halo, maaf ya aku lagi nggak bisa video call sekarang. Jangan video call dulu ya, kalau ada perlu silakan chat aja.',
    second: 'Eh, kan barusan udah dibilang aku lagi nggak bisa video call. Jangan video call lagi ya, langsung ketik di chat aja.',
    angry3: 'Ih kamu kenapa sih?! Kan tadi udah dibilang berkali-kali aku lagi nggak bisa video call! Jangan video call terus-terusan dong, berisik dan nyebelin banget tau nggak!',
    threat4: 'Dengerin ya! Ini udah kelewatan banget! Kalau kamu masih nekat video call sekali lagi, aku beneran bakal blokir nomor kamu sekarang juga! Jangan main-main ya, ini peringatan terakhir!',
    block5: 'Udah dikasih tahu berkali-kali masih ngeyel video call terus! Sesuai omongan aku tadi, nomor kamu aku blokir sekarang!'
};

export function recordIncomingCallSpam(callerJid, isVideo = false, senderName = '', now = Date.now()) {
    const callerKey = normalizeSenderKey(callerJid);
    const prev = incomingCallStreakMap.get(callerKey);

    let count = 1;
    if (prev && (now - prev.lastCallAt) < INCOMING_CALL_GAP_RESET_MS) {
        count = prev.count + 1;
    }

    incomingCallStreakMap.set(callerKey, { count, lastCallAt: now });

    if (incomingCallStreakMap.size > 400) {
        for (const [k, entry] of incomingCallStreakMap.entries()) {
            if (now - entry.lastCallAt >= INCOMING_CALL_GAP_RESET_MS) {
                incomingCallStreakMap.delete(k);
            }
        }
    }

    const pool = isVideo ? VIDEO_CALL_REJECT_TEXTS : VOICE_CALL_REJECT_TEXTS;
    let rawText = '';
    let emotion = 'neutral';
    let speed = 1.0;
    let shouldBlock = false;

    if (count === 1) {
        rawText = pool.first;
        emotion = 'neutral';
        speed = 1.0;
    } else if (count === 2) {
        rawText = pool.second;
        emotion = 'annoyed';
        speed = 1.05;
    } else if (count === 3) {
        rawText = pool.angry3;
        emotion = 'angry';
        speed = 1.10;
    } else if (count === 4) {
        rawText = pool.threat4;
        emotion = 'angry';
        speed = 1.14;
    } else {
        rawText = pool.block5;
        emotion = 'angry';
        speed = 1.16;
        shouldBlock = true;
        incomingCallStreakMap.delete(callerKey);
    }

    return {
        count,
        isVideo: Boolean(isVideo),
        shouldBlock,
        text: rawText,
        emotion,
        speed
    };
}

const BLOCKED_CALLS_FILE = path.resolve('./database/stevia_blocked_calls.json');

function loadBlockedCallersList() {
    try {
        if (!fs.existsSync(BLOCKED_CALLS_FILE)) return [];
        const parsed = JSON.parse(fs.readFileSync(BLOCKED_CALLS_FILE, 'utf8'));
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function saveBlockedCallersList(list) {
    try {
        fs.mkdirSync(path.dirname(BLOCKED_CALLS_FILE), { recursive: true });
        fs.writeFileSync(BLOCKED_CALLS_FILE, JSON.stringify(list, null, 2));
    } catch {}
}

export function recordBlockedCaller({ jid = '', name = '', isVideo = false, reason = 'Spam panggilan 5x berturut-turut' } = {}) {
    const cleanJid = String(jid || '').trim();
    if (!cleanJid) return null;
    const number = normalizeSenderKey(cleanJid);
    const list = loadBlockedCallersList().filter(item => item?.jid !== cleanJid && item?.number !== number);
    const entry = {
        jid: cleanJid,
        number,
        name: cleanDisplayUsername(name) || number,
        isVideo: Boolean(isVideo),
        reason: String(reason || 'Spam panggilan 5x berturut-turut'),
        blockedAt: new Date().toISOString()
    };
    list.unshift(entry);
    saveBlockedCallersList(list.slice(0, 200));
    return entry;
}

export function listBlockedCallers() {
    return loadBlockedCallersList().sort((a, b) => new Date(b.blockedAt || 0).getTime() - new Date(a.blockedAt || 0).getTime());
}

export function removeBlockedCaller(jidOrNumber = '') {
    const target = String(jidOrNumber || '').trim();
    const targetNum = normalizeSenderKey(target);
    const list = loadBlockedCallersList();
    const removed = list.find(item => item?.jid === target || item?.number === targetNum) || null;
    const next = list.filter(item => item?.jid !== target && item?.number !== targetNum);
    if (next.length !== list.length) {
        saveBlockedCallersList(next);
    }
    incomingCallStreakMap.delete(targetNum);
    return removed;
}
