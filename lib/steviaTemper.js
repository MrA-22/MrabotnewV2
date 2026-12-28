import fs from 'fs';
import path from 'path';

const CALL_WINDOW_MS = 180_000;      // 3 menit jendela deteksi spam panggilan/chat
const CMD_WINDOW_MS = 90_000;        // 1.5 menit jendela deteksi spam command
const COMBINED_WINDOW_MS = 120_000;  // 2 menit jendela gabungan spam
const ANGRY_STREAK_TTL_MS = 90_000;  // 90 detik lanjutan mode marah jika user terus spam
const SCOLDED_FORGIVE_WINDOW_MS = 180_000; // 3 menit jendela user bisa minta maaf setelah dimarahi
const SILENT_THRESHOLD = 24;         // Maks balasan beruntun sebelum mode diam
const TASK_TTL_MS = 90_000;

const STATE_FILE = path.resolve('./database/stevia_temper_state.json');

const callHistoryMap = new Map();
const cmdHistoryMap = new Map();
const combinedHistoryMap = new Map();
const angryStreakMap = new Map();
const scoldedAtMap = new Map();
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

// 8 VN luluh / memaafkan saat user minta maaf setelah dimarahi
export const FORGIVE_VN_POOL = [
    'Hmm... iya deh, aku maafin ya. Lain kali jangan spam gitu lagi soalnya bikin kaget tau!',
    'Huh, untung kamu cepet minta maaf. Ya udah aku udah nggak marah lagi kok, tapi janji jangan diulangin ya.',
    'Iyaa, udah aku maafin kok. Habisnya tadi kesel banget tau dipanggil terus, sekarang udah baikan ya.',
    'Oke deh, luluh juga nih akhirnya. Aku maafin ya, lain kali pelan-pelan aja manggilnya.',
    'Iya sori juga kalau tadi aku agak galak ya, abis kamu spam terus sih. Udah, sekarang kita baikan lagi.',
    'Yaudah deh dimaafin, nggak bisa lama-lama marah juga aku sama kamu. Yuk ngobrol santai lagi.',
    'Iya-iya aku maafin kok. Tadi cuma kaget aja notifnya numpuk banget, sekarang udah adem lagi nih.',
    'Hehe iya dimaafin, asal jangan spam lagi ya. Mau cerita atau minta bantuan apa nih sekarang?'
];

// 8 chat luluh / memaafkan saat user minta maaf setelah dimarahi
export const FORGIVE_CHAT_POOL = [
    'Hmm iya deh aku maafin, tapi janji jangan spam gitu lagi ya 😌',
    'Oke dimaafin, udah nggak marah lagi kok. Yuk ngobrol santai lagi!',
    'Huh untung cepet minta maaf, ya udah aku luluh nih. Lain kali pelan-pelan ya!',
    'Iyaa udah baikan kok, tadi cuma kaget aja notifnya numpuk. Ada apa nih sekarang?',
    'Dimaafin deh! Sori juga tadi aku kebawa emosi dikit, sekarang udah adem lagi kok.',
    'Yaudah aku nggak marah lagi, nggak bisa kesel lama-lama juga. Mau bahas apa nih?',
    'Iya dimaafin kok, makasih udah bilang maaf duluan ya. Jangan diulangin lagi oke?',
    'Oke baikan ya! Timer keselnya udah aku reset, sekarang ngobrol biasa lagi aja 😊'
];

const FORGIVE_VOICE_SPEEDS = [0.96, 0.98, 0.97, 0.99, 0.97, 0.98, 0.96, 1.0];

function decideRandomBinaryMode(stateKey, trueChance = 0.5) {
    const state = ensurePersistedDecks();
    const entry = state[stateKey] && typeof state[stateKey] === 'object'
        ? state[stateKey]
        : { recent: [], updatedAt: 0 };
    const recent = Array.isArray(entry.recent)
        ? entry.recent.map(Boolean).slice(-2)
        : [];

    let pickTrue;
    if (recent.length >= 2 && recent[0] === true && recent[1] === true) {
        pickTrue = false;
    } else if (recent.length >= 2 && recent[0] === false && recent[1] === false) {
        pickTrue = true;
    } else {
        pickTrue = Math.random() < trueChance;
    }

    state[stateKey] = {
        recent: [...recent, pickTrue].slice(-2),
        updatedAt: Date.now()
    };
    savePersistedDecks();
    return pickTrue;
}

function decideRandomAngryUseVn(userKey, level = 2) {
    const vnChance = level >= 2 ? 0.52 : 0.42;
    return decideRandomBinaryMode(`angryMode:${userKey}`, vnChance);
}

function decideRandomForgiveUseVn(userKey) {
    return decideRandomBinaryMode(`forgiveMode:${userKey}`, 0.5);
}

function markUserScolded(key, now, level, silent = false) {
    scoldedAtMap.set(key, { at: now, level, silent: Boolean(silent) });
    if (scoldedAtMap.size > 500) {
        for (const [k, v] of scoldedAtMap.entries()) {
            if (!v || now - v.at > SCOLDED_FORGIVE_WINDOW_MS) {
                scoldedAtMap.delete(k);
            }
        }
    }
}

export function hasRecentScold(chatId, senderKey) {
    const now = Date.now();
    const key = makeKey(chatId, senderKey);
    const scolded = scoldedAtMap.get(key);
    if (scolded && now - scolded.at <= SCOLDED_FORGIVE_WINDOW_MS) {
        return true;
    }
    if (scolded) {
        scoldedAtMap.delete(key);
    }
    const streakUntil = angryStreakMap.get(key) || 0;
    return streakUntil > now;
}

export function resetUserTemper(chatId, senderKey) {
    const key = makeKey(chatId, senderKey);
    callHistoryMap.delete(key);
    cmdHistoryMap.delete(key);
    combinedHistoryMap.delete(key);
    angryStreakMap.delete(key);
    scoldedAtMap.delete(key);
}

export function detectApologyPhrase(rawText = '') {
    const clean = String(rawText || '')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/https?:\/\/\S+/gi, '')
        .trim();
    if (!clean || clean.length > 100) return false;
    const words = clean.split(/\s+/).filter(Boolean);
    if (words.length === 0 || words.length > 9) return false;

    if (/\b(?:downloadin|download|puterin|cariin|ingetin|ingat|todo|status|reset|speaker|speed|mode|gaya|cuaca|lirik|film|buku|artikel)\b/i.test(clean)) {
        return false;
    }
    if (/\b(?:guys|gais|bro|bang|mas|mbak|mba|pak|bu|om|min|gan|cuy|rek|semuanya|kalian)\b/i.test(clean)) {
        return false;
    }
    if (/\?/.test(clean) && /\b(?:apa|siapa|kapan|dimana|di mana|kenapa|mengapa|gimana|bagaimana|berapa)\b/i.test(clean)) {
        return false;
    }

    return (
        /\b(?:minta\s+)?(?:maaf+|maap+|maafin+|maapin+|sori+|sorry+|sory+|ampun+)\b/i.test(clean) ||
        /\b(?:jangan|jan|jgn)\s+(?:marah+|ngambek+|kesel+|bete+|badmood+)\b/i.test(clean) ||
        /^(?:janji\s+)?(?:ga|gak|nggak|ngga|gk)\s+(?:bakal\s+)?(?:spam|ngulang|ulangi|gitu)\s+lagi\b/i.test(clean)
    );
}

export function tryForgiveUser(chatId, senderKey, rawText = '', senderName = '', { forcedChannel = null } = {}) {
    if (!detectApologyPhrase(rawText)) return null;
    if (!hasRecentScold(chatId, senderKey)) return null;

    const userKey = normalizeSenderKey(senderKey);
    resetUserTemper(chatId, senderKey);

    let useVn;
    if (forcedChannel === 'vn') {
        useVn = true;
    } else if (forcedChannel === 'chat') {
        useVn = false;
    } else {
        useVn = decideRandomForgiveUseVn(userKey);
    }

    const picked = useVn
        ? drawFromShuffledDeck(`forgiveVnDeck:${userKey}`, FORGIVE_VN_POOL)
        : drawFromShuffledDeck(`forgiveChatDeck:${userKey}`, FORGIVE_CHAT_POOL);

    return {
        isForgive: true,
        level: 0,
        count: 0,
        useVn,
        silent: false,
        emotion: 'playful',
        variantIdx: picked.index,
        speed: useVn ? FORGIVE_VOICE_SPEEDS[picked.index % FORGIVE_VOICE_SPEEDS.length] : null,
        reply: withCallerName(picked.text, senderName)
    };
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
        return { level: 0, count, combinedCount, useVn: false, silent: false, emotion: 'neutral', variantIdx: -1, speed: null, reply: null };
    }
    if (effective === 3) {
        markUserScolded(key, now, 1, false);
        const useVn = decideRandomAngryUseVn(userKey, 1);
        const picked = useVn
            ? drawFromShuffledDeck(`angryCallDeck:${userKey}`, ANGRY_CALL_VN_POOL)
            : drawFromShuffledDeck(`call1Deck:${userKey}`, CALL_SCOLD_LV1);
        return {
            kind: 'call',
            level: 1,
            count,
            combinedCount,
            useVn,
            silent: false,
            emotion: useVn ? 'angry' : 'annoyed',
            variantIdx: picked.index,
            speed: useVn ? ANGRY_VOICE_SPEEDS[picked.index % ANGRY_VOICE_SPEEDS.length] : null,
            reply: withCallerName(picked.text, senderName)
        };
    }
    if (effective <= SILENT_THRESHOLD) {
        angryStreakMap.set(key, now + ANGRY_STREAK_TTL_MS);
        const level = effective >= 7 ? 3 : 2;
        markUserScolded(key, now, level, false);
        const useVn = decideRandomAngryUseVn(userKey, level);
        const picked = useVn
            ? drawFromShuffledDeck(`angryCallDeck:${userKey}`, ANGRY_CALL_VN_POOL)
            : drawFromShuffledDeck(`angryCallChatDeck:${userKey}`, ANGRY_CALL_CHAT_POOL);
        return {
            kind: 'call',
            level,
            count: effective,
            combinedCount,
            useVn,
            silent: false,
            emotion: 'angry',
            variantIdx: picked.index,
            speed: useVn ? ANGRY_VOICE_SPEEDS[picked.index % ANGRY_VOICE_SPEEDS.length] : null,
            reply: withCallerName(picked.text, senderName)
        };
    }
    markUserScolded(key, now, 3, true);
    return { kind: 'call', level: 3, count: effective, combinedCount, useVn: false, silent: true, emotion: 'angry', variantIdx: -1, speed: null, reply: null };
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
        return { annoyed: false, level: 0, count, combinedCount, useVn: false, block: false, silent: false, emotion: 'neutral', variantIdx: -1, speed: null, reply: null };
    }
    if (effective === 3) {
        markUserScolded(key, now, 1, false);
        const useVn = decideRandomAngryUseVn(userKey, 1);
        const picked = useVn
            ? drawFromShuffledDeck(`angryCmdDeck:${userKey}`, ANGRY_CMD_VN_POOL)
            : drawFromShuffledDeck(`cmd1Deck:${userKey}`, CMD_SCOLD_LV1);
        return {
            kind: 'cmd',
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
            reply: withCallerName(picked.text, senderName)
        };
    }
    if (effective <= SILENT_THRESHOLD) {
        angryStreakMap.set(key, now + ANGRY_STREAK_TTL_MS);
        const level = effective >= 7 ? 3 : 2;
        markUserScolded(key, now, level, false);
        const useVn = decideRandomAngryUseVn(userKey, level);
        const picked = useVn
            ? drawFromShuffledDeck(`angryCmdDeck:${userKey}`, ANGRY_CMD_VN_POOL)
            : drawFromShuffledDeck(`angryCmdChatDeck:${userKey}`, ANGRY_CMD_CHAT_POOL);
        return {
            kind: 'cmd',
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
            reply: withCallerName(picked.text, senderName)
        };
    }
    markUserScolded(key, now, 3, true);
    return { kind: 'cmd', annoyed: true, level: 3, count: effective, combinedCount, useVn: false, block: true, silent: true, emotion: 'angry', variantIdx: -1, speed: null, reply: null };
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
    return withCallerName(picked.text, senderName);
}
