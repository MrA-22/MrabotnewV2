import { getAllUserData, setAllUserData } from '../lib/userDB.js';
import {
    resolveTargetIdentity,
    resolveRegisteredSender,
    resolveRegisteredTarget,
    isUserRegistered,
    appendUniqueUserIds
} from '../moduls/user.js';
import {
    MAX_BAG_SLOTS,
    MAX_AQUARIUM_SLOTS,
    RARITY_META,
    FISHING_RODS,
    FISHING_BAITS,
    ensureFishState,
    getUserRod,
    upgradeFishingRod,
    buyFishingBait,
    getRarityLabel,
    performFishing,
    sellFish,
    moveFishToAquarium,
    takeFishFromAquarium
} from '../lib/fishing.js';
import { recordQuestProgress } from '../lib/dailyQuests.js';
import { recordQuizScore } from '../lib/quickQuizzes.js';
import fs from 'fs';
import path from 'path';
import fetch from 'node-fetch';
import { execFile } from 'child_process';

async function translateToID(text) {
    if (!text) return 'Sinopsis tidak tersedia';
    try {
        const url =
            'https://translate.googleapis.com/translate_a/single' +
            '?client=gtx' +
            '&sl=auto' +
            '&tl=id' +
            '&dt=t' +
            '&q=' + encodeURIComponent(text);

        const res = await fetch(url);
        const data = await res.json();
        return data[0].map(item => item[0]).join('');
    } catch (err) {
        console.error('❌ Google Translate error:', err.message);
        return text;
    }
}

// Fisher-Yates shuffle
const shuffleArray = (array) => {
    const arr = [...array];
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
};

// === HELPER TAMPILAN & JID ===
function formatGameCard(emoji, title, lines = []) {
    const body = lines.map(l => (l ? `> ${l}` : '>')).join('\n');
    return `${emoji} *${title}*\n${body}`;
}

function cleanNum(jid = '') {
    return String(jid || '')
        .replace(/@s\.whatsapp\.net$/i, '')
        .replace(/@lid$/i, '')
        .replace(/@c\.us$/i, '')
        .replace(/:\d+$/, '')
        .replace(/\D/g, '');
}

function toCleanJid(raw = '') {
    const str = String(raw || '').trim();
    if (!str) return '';
    if (str.includes('@lid')) return str.replace(/:\d+@/, '@');
    const num = cleanNum(str);
    return num ? `${num}@s.whatsapp.net` : '';
}

async function resolveGameUserKey(sock, from, userDB, rawId, altIds = [], { requireRegistered = true } = {}) {
    const cleanAlts = (Array.isArray(altIds) ? altIds : [altIds]).filter(Boolean);
    const resolved = await resolveTargetIdentity(sock, from, rawId, userDB, { extraAltIds: cleanAlts });
    const userKey = resolved?.userKey || null;
    if (!userKey || !userDB[userKey]) return null;

    if (appendUniqueUserIds(userDB[userKey], rawId, ...cleanAlts, ...(resolved.ids || []))) {
        setAllUserData(userDB);
    }

    if (requireRegistered && !isUserRegistered(userDB[userKey])) {
        return null;
    }
    return userKey;
}

function getContextInfo(msg) {
    return msg?.message?.extendedTextMessage?.contextInfo
        || msg?.message?.imageMessage?.contextInfo
        || msg?.message?.videoMessage?.contextInfo
        || {};
}

function getMentionedJid(msg) {
    return getContextInfo(msg).mentionedJid || [];
}

function getBodyText(msg) {
    return msg?.message?.conversation
        || msg?.message?.extendedTextMessage?.text
        || msg?.message?.imageMessage?.caption
        || msg?.message?.videoMessage?.caption
        || '';
}

function formatRp(num = 0) {
    return `Rp ${Number(num || 0).toLocaleString('id-ID')}`;
}

function scrambleWord(word) {
    const clean = String(word || '');
    if (clean.length <= 1) return clean;
    for (let attempt = 0; attempt < 10; attempt++) {
        const shuffled = shuffleArray(clean.split('')).join('');
        if (shuffled.toLowerCase() !== clean.toLowerCase()) return shuffled;
    }
    return clean.split('').reverse().join('');
}

function buildClueText(original = '') {
    const chars = String(original || '').split('');
    const clueChars = chars.map(c => (/[a-zA-Z0-9]/.test(c) ? '_' : c));
    const revealableIndexes = [];
    for (let i = 0; i < chars.length; i++) {
        if (clueChars[i] === '_') revealableIndexes.push(i);
    }
    const targetReveal = Math.ceil(revealableIndexes.length / 2);
    const shuffledIdx = shuffleArray(revealableIndexes).slice(0, targetReveal);
    for (const idx of shuffledIdx) clueChars[idx] = chars[idx];
    return clueChars.join('');
}

function notRegisteredCard() {
    return formatGameCard('🚫', 'AKSES DITOLAK', [
        'Kamu belum terdaftar.',
        'Ketik `!daftar Nama | Umur` untuk mendaftar.'
    ]);
}

const SUSUN_KATA_WORDS = [
    'botak', 'komputer', 'internet', 'program', 'javascript', 'keyboard', 'monitor', 'server', 'database', 'terminal',
    'printer', 'router', 'modem', 'browser', 'website', 'hosting', 'domain', 'coding', 'developer', 'frontend',
    'backend', 'framework', 'library', 'software', 'hardware', 'algorithm', 'variable', 'function', 'object', 'array',
    'string', 'boolean', 'integer', 'compile', 'execute', 'debug', 'syntax', 'network', 'protocol', 'firewall',
    'linux', 'windows', 'android', 'github', 'gitlab', 'repository', 'commit', 'branch', 'merge',
    'sekolah', 'kampus', 'belajar', 'buku', 'pensil', 'penghapus', 'kelas', 'guruku', 'murid', 'ujian',
    'pelajaran', 'matematika', 'biologi', 'fisika', 'kimia', 'sejarah', 'geografi', 'bahasa', 'perpustakaan', 'rapor',
    'guru', 'siswa', 'jadwal', 'pelajar', 'praktikum', 'materi', 'catatan', 'diskusi', 'tugas', 'kuliah',
    'skripsi', 'dosen', 'seminar', 'absensi', 'nilai', 'ijazah', 'wisuda', 'akademik', 'pendidikan', 'literasi',
    'kucing', 'anjing', 'burung', 'ikan', 'gajah', 'harimau', 'singa', 'jerapah', 'kambing', 'kuda',
    'ayam', 'bebek', 'monyet', 'panda', 'serigala', 'ular', 'katak', 'elang', 'hiu', 'paus',
    'badak', 'zebra', 'koala', 'kanguru', 'rakun', 'rusa', 'bison', 'iguana', 'tokek', 'belut',
    'udang', 'kepiting', 'cumi', 'gurita', 'pari', 'lumba', 'rajawali', 'merpati', 'kakatua',
    'nasi', 'bakso', 'sate', 'mieayam', 'rendang', 'gudeg', 'soto', 'pecel', 'ketoprak', 'martabak',
    'roti', 'donat', 'pizza', 'burger', 'spageti', 'omelet', 'pancake', 'coklat', 'keju', 'mentega',
    'sosis', 'nugget', 'biskuit', 'wafer', 'sirup', 'kopi', 'teh', 'susu', 'yogurt', 'eskrim',
    'lontong', 'ketupat', 'opor', 'tongseng', 'rawon', 'pempek', 'siomay', 'batagor', 'cilok', 'cireng',
    'jakarta', 'bandung', 'surabaya', 'makassar', 'medan', 'yogyakarta', 'semarang', 'malang', 'palembang', 'balikpapan',
    'papua', 'kalimantan', 'sulawesi', 'sumatera', 'bali', 'lombok', 'ambon', 'manado', 'kupang', 'pontianak',
    'aceh', 'lampung', 'bengkulu', 'jambi', 'padang', 'bogor', 'depok', 'tangerang', 'bekasi', 'cirebon',
    'mobil', 'motor', 'sepeda', 'pesawat', 'kereta', 'kapal', 'truk', 'bus', 'taksi', 'helikopter',
    'skuter', 'perahu', 'roket', 'drone', 'ambulans', 'bajaj', 'delman', 'becak', 'pickup', 'minibus',
    'sedan', 'limosin', 'traktor', 'buldozer', 'forklift', 'skateboard', 'hoverboard', 'sepatu',
    'hujan', 'petir', 'angin', 'badai', 'awan', 'panas', 'dingin', 'salju', 'pelangi', 'kabut',
    'cuaca', 'iklim', 'musim', 'kemarau', 'tornado', 'topan', 'gelombang', 'banjir', 'longsor', 'gerimis',
    'rumah', 'gedung', 'kantor', 'hotel', 'restoran', 'warung', 'toko', 'pasar', 'mall', 'bandara',
    'pelabuhan', 'jembatan', 'jalan', 'taman', 'lapangan', 'stadion', 'museum', 'bioskop', 'teater',
    'puskesmas', 'apartemen', 'asrama', 'balai', 'aula',
    'musik', 'lagu', 'gitar', 'drum', 'piano', 'biola', 'saxophone', 'trompet', 'konser', 'album',
    'melodi', 'irama', 'lirik', 'penyanyi', 'band', 'orchestra', 'genre', 'pop', 'rock', 'dangdut',
    'jazz', 'metal', 'hiphop', 'reggae', 'remix', 'soundtrack', 'studio', 'produser', 'komposer',
    'film', 'aktor', 'aktris', 'sutradara', 'kamera', 'naskah', 'adegan', 'trailer', 'komedi', 'drama',
    'horor', 'aksi', 'fantasi', 'animasi', 'dokumenter', 'serial', 'episode', 'produksi', 'editing',
    'proyektor', 'casting', 'audisi', 'premiere', 'sinopsis', 'subtitle',
    'bola', 'basket', 'voli', 'tenis', 'badminton', 'renang', 'lari', 'turnamen', 'olahraga', 'juara',
    'medali', 'pelatih', 'timnas', 'penyerang', 'kiper', 'kapten', 'wasit', 'liga', 'klub', 'transfer',
    'dribble', 'shooting', 'passing', 'tackle', 'strategi', 'pertahanan', 'serangan',
    'matahari', 'bulan', 'bintang', 'planet', 'galaksi', 'meteor', 'asteroid', 'komet', 'orbit', 'gravitasi',
    'teleskop', 'astronomi', 'kosmos', 'nebula', 'supernova', 'saturnus', 'venus', 'mars', 'merkurius', 'uranus',
    'merah', 'biru', 'kuning', 'hijau', 'ungu', 'jingga', 'hitam', 'putih', 'emas', 'perak',
    'tembaga', 'perunggu', 'magenta', 'cyan', 'navy', 'maroon', 'turkis', 'indigo',
    'pagi', 'siang', 'sore', 'malam', 'subuh', 'senja', 'petang', 'detik', 'menit', 'hari',
    'minggu', 'tahun', 'dekade', 'abad',
    'teman', 'sahabat', 'keluarga', 'ayah', 'ibu', 'kakak', 'adik', 'paman', 'bibi', 'sepupu',
    'kakek', 'nenek', 'tetangga', 'kenalan', 'rekan', 'partner', 'mentor', 'pemimpin'
];

const FAM100_QUESTIONS = [
    { q: 'Sebutkan sesuatu yang bisa dibuka!', hint: 'pintu, botol, hati, jendela, paket' },
    { q: 'Sebutkan barang yang selalu dibawa saat bepergian!', hint: 'HP, dompet, charger, kunci, tas' },
    { q: 'Sebutkan alasan klasik orang telat datang!', hint: 'macet, bangun kesiangan, ban bocor, hujan' },
    { q: 'Sebutkan makanan yang paling sering dibeli saat malam hari!', hint: 'nasi goreng, mie instan, martabak, sate' },
    { q: 'Sebutkan sesuatu yang bikin orang susah tidur!', hint: 'overthinking, kopi, main HP, nyamuk' },
    { q: 'Sebutkan hal yang dilakukan pertama kali saat bangun tidur!', hint: 'cek HP, minum air, matikan alarm, ke toilet' },
    { q: 'Sebutkan sesuatu yang ada di dalam tas sekolah!', hint: 'buku, pulpen, kotak pensil, botol minum' },
    { q: 'Sebutkan jenis suara yang bikin kaget!', hint: 'petir, klakson, pintu dibanting, notif error' },
    { q: 'Sebutkan minuman favorit saat cuaca panas!', hint: 'es teh, es jeruk, air dingin, es kelapa' },
    { q: 'Sebutkan benda yang sering hilang secara misterius!', hint: 'pulpen, kaos kaki, karet rambut, remote TV' },
    { q: 'Sebutkan tempat favorit buat nongkrong!', hint: 'kafe, warkop, mall, taman, rumah teman' },
    { q: 'Sebutkan hal yang paling dibenci saat main game!', hint: 'lag, sinyal jelek, baterai habis, kalah beruntun' },
    { q: 'Sebutkan hewan yang sering jadi peliharaan!', hint: 'kucing, ikan, burung, hamster, kelinci' },
    { q: 'Sebutkan kata yang sering muncul di grup keluarga!', hint: 'selamat pagi, sudah makan, doa, info' },
    { q: 'Sebutkan hal yang dilakukan saat hujan turun!', hint: 'tidur, minum hangat, makan mie, ngelamun' }
];

const WHOAMI_RIDDLES = [
    { q: 'Aku berwarna kuning, sering dipakai di jalan, siapa aku?', a: ['rambu', 'rambu lalu lintas', 'marka'] },
    { q: 'Aku punya sayap tapi tidak terbang, siapa aku?', a: ['ayam', 'bebek', 'penguin', 'pinguin'] },
    { q: 'Aku manis dan disukai semut, siapa aku?', a: ['gula', 'permen', 'madu'] },
    { q: 'Aku sering dipakai saat hujan, siapa aku?', a: ['payung', 'jas hujan'] },
    { q: 'Aku bulat dan dipakai main kaki, siapa aku?', a: ['bola'] },
    { q: 'Semakin banyak aku diambil, semakin besar jadinya. Siapa aku?', a: ['lubang'] },
    { q: 'Aku punya jarum tapi tidak bisa menjahit, siapa aku?', a: ['jam', 'jarum jam', 'kompas', 'kaktus'] },
    { q: 'Aku punya gigi tapi tidak bisa menggigit, siapa aku?', a: ['sisir', 'gergaji', 'resleting'] },
    { q: 'Aku punya leher tapi tidak punya kepala, siapa aku?', a: ['botol', 'baju', 'gitar'] },
    { q: 'Aku selalu naik tapi tidak pernah turun, siapa aku?', a: ['umur', 'usia'] },
    { q: 'Aku pecah saat disebut namaku, siapa aku?', a: ['keheningan', 'diam', 'sunyi'] },
    { q: 'Aku punya layar dan keyboard, sering dipakai kerja dan main game. Siapa aku?', a: ['laptop', 'komputer', 'pc'] },
    { q: 'Aku basah saat mengeringkan, siapa aku?', a: ['handuk'] },
    { q: 'Aku keluar di malam hari dan menghilang di siang hari, siapa aku?', a: ['bintang', 'bulan'] },
    { q: 'Aku punya kota tapi tidak punya rumah, punya sungai tapi tidak punya air. Siapa aku?', a: ['peta'] },
    { q: 'Aku punya mata tapi tidak bisa melihat, siapa aku?', a: ['jarum', 'nanas', 'kentang'] },
    { q: 'Aku keras saat mentah dan empuk saat dimasak, putih warnaku. Siapa aku?', a: ['beras', 'nasi'] },
    { q: 'Aku punya kaki empat tapi tidak bisa berjalan, siapa aku?', a: ['meja', 'kursi'] },
    { q: 'Aku kecil, berwarna merah atau hijau, dan bikin lidah kepanasan. Siapa aku?', a: ['cabai', 'cabe'] },
    { q: 'Aku bisa terbang tanpa sayap dan menangis tanpa mata, siapa aku?', a: ['awan'] },
    { q: 'Aku penuh huruf tapi bukan buku, sering disentuh tiap hari. Siapa aku?', a: ['keyboard', 'papan ketik'] },
    { q: 'Aku berdetak tanpa henti di dalam dada, siapa aku?', a: ['jantung'] },
    { q: 'Aku selalu mengikuti ke mana pun kamu pergi saat ada cahaya, siapa aku?', a: ['bayangan'] },
    { q: 'Aku berwarna hijau di luar, merah di dalam, dan penuh biji hitam. Siapa aku?', a: ['semangka'] },
    { q: 'Aku punya tutup tapi tidak punya panci, menyimpan air minum setiap hari. Siapa aku?', a: ['botol', 'tumbler', 'galon'] }
];

// simpan sesi game
const attackSessions = new Map();
const acakSessions = new Map();
global.tebakLaguMap = global.tebakLaguMap || {};
global.leaderboardLagu = global.leaderboardLagu || {};
global.tebakGambarMap = global.tebakGambarMap || {};

export const funCommands = async (sock, msg, from, sender, cmd, args) => {
    const ctx = getContextInfo(msg);
    const mentions = ctx.mentionedJid || [];
    const text = getBodyText(msg);
    const senderRaw = msg?.key?.participant || msg?.participant || sender || from;
    const senderAlt = msg?.key?.participantAlt || msg?.participantAlt || '';
    const senderNum = cleanNum(senderAlt) || cleanNum(senderRaw) || cleanNum(sender);
    const senderJid = toCleanJid(senderAlt) || toCleanJid(senderRaw) || toCleanJid(sender);
    let target = mentions[0] || ctx.participant || '';

    // 🎯 !comblang
    if (cmd === 'comblang') {
        if (mentions.length === 0) {
            return sock.sendMessage(from, {
                text: formatGameCard('💘', 'CUPID COMBLANG', [
                    'Tag 1 atau 2 orang untuk dicomblangkan.',
                    'Contoh: `!comblang @user1` atau `!comblang @user1 @user2`'
                ])
            }, { quoted: msg });
        }

        const user1 = toCleanJid(mentions[0]);
        const user2 = mentions[1] ? toCleanJid(mentions[1]) : senderJid;
        const username1 = cleanNum(user1);
        const username2 = cleanNum(user2);
        const persen = Math.floor(Math.random() * 51) + 50;

        let komentar = '';
        if (persen >= 95) komentar = '💍 Wahh! Ini sih jodoh dari langit!';
        else if (persen >= 85) komentar = '💖 Cinta sejati detected! Cepet jadian ya~';
        else if (persen >= 75) komentar = '💕 Cocok banget, semoga langgeng!';
        else if (persen >= 65) komentar = '😊 Lumayan, tinggal jujur aja nih.';
        else if (persen >= 55) komentar = '😅 Bisa dicoba... asal tahan mental.';
        else komentar = '💔 Fix friendzone, semangat ya!';

        const meterFilled = Math.round(persen / 10);
        const meterBar = '❤️'.repeat(Math.min(5, Math.ceil(meterFilled / 2))) + '🤍'.repeat(Math.max(0, 5 - Math.ceil(meterFilled / 2)));

        return sock.sendMessage(from, {
            text: formatGameCard('💘', 'CUPID COMBLANG', [
                `@${username1} × @${username2}`,
                `Kecocokan: *${persen}%* ${meterBar}`,
                komentar
            ]),
            mentions: [user1, user2].filter(Boolean)
        }, { quoted: msg });
    }

    // 🐟 !mancing (Sistem Kelangkaan + Tas Ikan + Akuarium)
    if (cmd === "mancing") {
        const userDB = getAllUserData();
        const userKey = await resolveGameUserKey(sock, from, userDB, senderRaw, [senderAlt, sender]);
        if (!userKey) {
            return sock.sendMessage(from, { text: notRegisteredCard() }, { quoted: msg });
        }

        const res = performFishing(userDB, userKey);
        if (!res.ok && res.reason === 'cooldown') {
            return sock.sendMessage(from, {
                text: formatGameCard('⏳', 'JEDA MEMANCING', [
                    `Sabar sebentar ya, tunggu *${res.waitSec} detik* lagi untuk melempar kail.`,
                    `Joran aktif: ${res.rod?.emoji || '🎋'} *${res.rod?.name || 'Joran Bambu'}*`
                ])
            }, { quoted: msg });
        }

        const questUpdate = recordQuestProgress(userDB, userKey, 'mancing', 1);
        const gearLine = `${res.rod.emoji} ${res.rod.name}${res.baitUsed ? ` + ${res.baitUsed.emoji} ${res.baitUsed.name} (sisa ${res.baitRemaining})` : ''}`;
        const questLine = questUpdate?.completedNow ? '📋 *Misi Selesai:* Mancing Santai — klaim di `!misi klaim`' : '';
        const f = res.fish;
        if (res.isTrash) {
            setAllUserData(userDB);
            return sock.sendMessage(from, {
                text: formatGameCard('🗑️', 'HASIL PANCINGAN', [
                    `${f.emoji} *${f.nama}* (Sampah)`,
                    `Alat: ${gearLine}`,
                    'Yah, belum beruntung! Coba lempar kail lagi.',
                    ...(questLine ? [questLine] : [])
                ])
            }, { quoted: msg });
        }

        setAllUserData(userDB);

        const isMythic = f.rarity === 'mitik';
        const isLegend = f.rarity === 'legendaris';
        const isHigh = isMythic || isLegend || f.rarity === 'epik';
        const title = isMythic
            ? 'TANGKAPAN MITIK!'
            : (isLegend ? 'TANGKAPAN LEGENDARIS!' : (f.rarity === 'epik' ? 'TANGKAPAN EPIK!' : (f.rarity === 'langka' ? 'TANGKAPAN LANGKA!' : 'HASIL PANCINGAN')));
        const icon = isMythic ? '🌌' : (isLegend ? '👑' : (isHigh ? '🎉' : '🎣'));
        const limitNote = f.limitBonus > 0 ? ` · Bonus jual: *+${f.limitBonus} Limit*` : '';

        const lines = [
            `${f.emoji} *${f.nama}* (${f.weightKg} kg)`,
            `Tingkat: *${getRarityLabel(f.rarity)}*`,
            `Alat: ${gearLine}`,
            `Nilai jual: *${formatRp(f.sellPrice)}* · *+${f.sellXp} XP*${limitNote}`,
            `XP menangkap: *+${res.catchXp} XP*`,
            res.bagFull
                ? `⚠️ Tas penuh (*${MAX_BAG_SLOTS}/${MAX_BAG_SLOTS}*) — ikan tidak masuk tas! Jual dulu dengan \`!jualikan\`.`
                : `Disimpan ke Tas Ikan (#${res.bagIndex} · *${res.bagCount}/${MAX_BAG_SLOTS}*)`,
            ...(questLine ? [questLine] : []),
            '',
            'Cek tas: `!tas` · Jual: `!jualikan` · Alat: `!tokopancing`'
        ];

        return sock.sendMessage(from, { text: formatGameCard(icon, title, lines) }, { quoted: msg });
    }

    // 🛒 !tokopancing / !joran
    if (cmd === 'tokopancing' || cmd === 'joran') {
        const userDB = getAllUserData();
        const userKey = await resolveGameUserKey(sock, from, userDB, senderRaw, [senderAlt, sender]);
        const user = userKey ? ensureFishState(userDB[userKey]) : null;
        const curRod = getUserRod(user);
        const nextRod = user && user.fishingRodLevel + 1 < FISHING_RODS.length ? FISHING_RODS[user.fishingRodLevel + 1] : null;
        const baitInv = user?.fishingBait || { cacing: 0, udang: 0, emas: 0 };

        const rodLines = FISHING_RODS.map((r) => {
            const mark = user && user.fishingRodLevel === r.level ? ' ✅' : (user && user.fishingRodLevel > r.level ? ' ✓' : '');
            const price = r.price === 0 ? 'Gratis' : formatRp(r.price);
            return `Lv.${r.level} ${r.emoji} *${r.name}* — ${price}${mark} (${r.desc})`;
        });
        const baitLines = FISHING_BAITS.map((b) =>
            `${b.emoji} *${b.name}* (\`${b.id}\`) — ${formatRp(b.price)} · Dimiliki: *${baitInv[b.id] || 0}×*`
        );

        return sock.sendMessage(from, {
            text: formatGameCard('🎣', 'TOKO ALAT PANCING', [
                user ? `Joran aktif: ${curRod.emoji} *${curRod.name}* · Saldo: *${formatRp(user.saldo)}*` : 'Daftar dulu pakai `!daftar Nama | Umur` untuk belanja.',
                '',
                '*Upgrade Joran:*',
                ...rodLines,
                '',
                '*Umpan Sekali Pakai:*',
                ...baitLines,
                '',
                nextRod ? `Upgrade berikutnya: \`!upgradejoran\` (${formatRp(nextRod.price)})` : '🏆 Joranmu sudah level maksimal!',
                'Beli umpan: `!beliumpan <cacing/udang/emas> [jumlah paket]`'
            ])
        }, { quoted: msg });
    }

    // ⬆️ !upgradejoran
    if (cmd === 'upgradejoran') {
        const userDB = getAllUserData();
        const userKey = await resolveGameUserKey(sock, from, userDB, senderRaw, [senderAlt, sender]);
        if (!userKey) return sock.sendMessage(from, { text: notRegisteredCard() }, { quoted: msg });

        const res = upgradeFishingRod(userDB, userKey);
        if (!res.ok) {
            if (res.reason === 'max_level') {
                return sock.sendMessage(from, {
                    text: formatGameCard('🏆', 'JORAN MAKSIMAL', [`Kamu sudah memakai ${res.rod.emoji} *${res.rod.name}* (level tertinggi)!`])
                }, { quoted: msg });
            }
            if (res.reason === 'insufficient_saldo') {
                return sock.sendMessage(from, {
                    text: formatGameCard('💸', 'SALDO KURANG', [
                        `Upgrade ke ${res.nextRod.emoji} *${res.nextRod.name}*: *${formatRp(res.nextRod.price)}*`,
                        `Saldo kamu: *${formatRp(res.saldo)}* (kurang *${formatRp(res.shortage)}*)`
                    ])
                }, { quoted: msg });
            }
            return sock.sendMessage(from, { text: formatGameCard('⚠️', 'GAGAL UPGRADE', ['Coba lagi sebentar ya.']) }, { quoted: msg });
        }

        setAllUserData(userDB);
        return sock.sendMessage(from, {
            text: formatGameCard('⬆️', 'UPGRADE JORAN BERHASIL', [
                `Joran baru: ${res.rod.emoji} *${res.rod.name}* (Lv.${res.rod.level})`,
                `Efek: ${res.rod.desc}`,
                `Sisa saldo: *${formatRp(res.newSaldo)}*`
            ])
        }, { quoted: msg });
    }

    // 🪱 !beliumpan
    if (cmd === 'beliumpan') {
        const userDB = getAllUserData();
        const userKey = await resolveGameUserKey(sock, from, userDB, senderRaw, [senderAlt, sender]);
        if (!userKey) return sock.sendMessage(from, { text: notRegisteredCard() }, { quoted: msg });

        const baitId = String(args?.[0] || '').trim().toLowerCase();
        const packs = parseInt(args?.[1] || '1', 10) || 1;
        if (!baitId) {
            return sock.sendMessage(from, {
                text: formatGameCard('🪱', 'BELI UMPAN', [
                    'Contoh: `!beliumpan cacing` atau `!beliumpan emas 2`',
                    'Pilihan: `cacing` · `udang` · `emas` (cek di `!tokopancing`)'
                ])
            }, { quoted: msg });
        }

        const res = buyFishingBait(userDB, userKey, baitId, packs);
        if (!res.ok) {
            if (res.reason === 'not_found') {
                return sock.sendMessage(from, {
                    text: formatGameCard('❌', 'UMPAN TIDAK ADA', ['Pilih antara: `cacing`, `udang`, atau `emas`.'])
                }, { quoted: msg });
            }
            if (res.reason === 'insufficient_saldo') {
                return sock.sendMessage(from, {
                    text: formatGameCard('💸', 'SALDO KURANG', [
                        `Harga ${res.packs} paket *${res.bait.name}*: *${formatRp(res.totalPrice)}*`,
                        `Saldo kamu: *${formatRp(res.saldo)}* (kurang *${formatRp(res.shortage)}*)`
                    ])
                }, { quoted: msg });
            }
            return sock.sendMessage(from, { text: formatGameCard('⚠️', 'GAGAL BELI UMPAN', ['Coba lagi ya.']) }, { quoted: msg });
        }

        setAllUserData(userDB);
        return sock.sendMessage(from, {
            text: formatGameCard('🪱', 'UMPAN DIBELI', [
                `${res.bait.emoji} *${res.bait.name}* ×${res.totalQty} (${res.packs} paket)`,
                `Stok sekarang: *${res.newQty}×* (otomatis dipakai saat \`!mancing\`)`,
                `Sisa saldo: *${formatRp(res.newSaldo)}*`
            ])
        }, { quoted: msg });
    }

    // 🎒 !tas / !tasikan
    if (cmd === "tas" || cmd === "tasikan") {
        const userDB = getAllUserData();
        const userKey = await resolveGameUserKey(sock, from, userDB, senderRaw, [senderAlt, sender]);
        if (!userKey) {
            return sock.sendMessage(from, { text: notRegisteredCard() }, { quoted: msg });
        }

        const user = ensureFishState(userDB[userKey]);
        if (!user.fishBag.length) {
            return sock.sendMessage(from, {
                text: formatGameCard('🎒', 'TAS IKAN KOSONG', [
                    `Slot: *0/${MAX_BAG_SLOTS}* · Akuarium: *${user.aquarium.length}/${MAX_AQUARIUM_SLOTS}*`,
                    'Belum ada ikan di tasmu.',
                    'Ketik `!mancing` untuk mulai menangkap ikan!',
                    'Lihat item profil card: `!koleksi`'
                ])
            }, { quoted: msg });
        }

        const totalEst = user.fishBag.reduce((acc, f) => acc + (Number(f.sellPrice) || 0), 0);
        const totalLimitEst = user.fishBag.reduce((acc, f) => acc + (Number(f.limitBonus) || 0), 0);
        const showLimit = 20;
        const rows = user.fishBag.slice(0, showLimit).map((f, idx) => {
            const lm = f.limitBonus > 0 ? ` · +${f.limitBonus}L` : '';
            return `\`${idx + 1}.\` ${f.emoji} *${f.nama}* (${f.weightKg}kg) · ${getRarityLabel(f.rarity)} · ${formatRp(f.sellPrice)}${lm}`;
        });
        if (user.fishBag.length > showLimit) {
            rows.push(`_...dan ${user.fishBag.length - showLimit} ikan lainnya._`);
        }

        return sock.sendMessage(from, {
            text: formatGameCard('🎒', `TAS IKAN (${user.fishBag.length}/${MAX_BAG_SLOTS})`, [
                `Estimasi jual semua: *${formatRp(totalEst)}*${totalLimitEst > 0 ? ` · *+${totalLimitEst} Limit*` : ''}`,
                `Akuarium: *${user.aquarium.length}/${MAX_AQUARIUM_SLOTS}*`,
                '',
                ...rows,
                '',
                'Jual: `!jualikan <no/rarity/semua>` · Simpan: `!simpanikan <no/rarity>`',
                'Item tema/stiker profil: `!koleksi`'
            ])
        }, { quoted: msg });
    }

    // 🐠 !akuarium / !koleksiikan
    if (cmd === "akuarium" || cmd === "koleksiikan") {
        const userDB = getAllUserData();
        const userKey = await resolveGameUserKey(sock, from, userDB, senderRaw, [senderAlt, sender]);
        if (!userKey) {
            return sock.sendMessage(from, { text: notRegisteredCard() }, { quoted: msg });
        }

        const user = ensureFishState(userDB[userKey]);
        const st = user.fishStats || {};
        if (!user.aquarium.length) {
            return sock.sendMessage(from, {
                text: formatGameCard('🐠', `AKUARIUM (0/${MAX_AQUARIUM_SLOTS})`, [
                    'Akuariummu masih kosong nih.',
                    'Pindahkan ikan favorit dari tas pakai `!simpanikan <no/mitik/legendaris>`.',
                    `Rekor berat: *${st.bestWeightKg || 0} kg* · Total tangkapan: *${st.totalCaught || 0}*`
                ])
            }, { quoted: msg });
        }

        const rows = user.aquarium.map((f, idx) => {
            const lm = f.limitBonus > 0 ? ` · +${f.limitBonus}L` : '';
            return `\`${idx + 1}.\` ${f.emoji} *${f.nama}* (${f.weightKg}kg) · ${getRarityLabel(f.rarity)}${lm}`;
        });

        return sock.sendMessage(from, {
            text: formatGameCard('🐠', `AKUARIUM (${user.aquarium.length}/${MAX_AQUARIUM_SLOTS})`, [
                `Total tangkapan: *${st.totalCaught || 0}* · Terjual: *${st.totalSold || 0}* · Rekor: *${st.bestWeightKg || 0} kg*`,
                'Ikan di akuarium *aman* dan tidak ikut terjual.',
                '',
                ...rows,
                '',
                'Ambil kembali ke tas: `!ambilikan <no/nama>`'
            ])
        }, { quoted: msg });
    }

    // 📥 !simpanikan / !pajangikan
    if (cmd === "simpanikan" || cmd === "pajangikan") {
        const query = Array.isArray(args) ? args.join(' ').trim() : String(args || '').trim();
        if (!query) {
            return sock.sendMessage(from, {
                text: formatGameCard('🐠', 'SIMPAN KE AKUARIUM', [
                    'Contoh: `!simpanikan 1` atau `!simpanikan legendaris` atau `!simpanikan mitik`'
                ])
            }, { quoted: msg });
        }

        const userDB = getAllUserData();
        const userKey = await resolveGameUserKey(sock, from, userDB, senderRaw, [senderAlt, sender]);
        if (!userKey) return sock.sendMessage(from, { text: notRegisteredCard() }, { quoted: msg });

        const res = moveFishToAquarium(userDB, userKey, query);
        if (!res.ok) {
            const map = {
                empty_bag: 'Tas ikanmu masih kosong. Ketik `!mancing` dulu!',
                aquarium_full: `Akuarium penuh (*${MAX_AQUARIUM_SLOTS}/${MAX_AQUARIUM_SLOTS}*). Ambil dulu dengan \`!ambilikan <no>\`.`,
                not_found: `Ikan "${query}" tidak ditemukan di tas. Cek nomor di \`!tas\`.`
            };
            return sock.sendMessage(from, {
                text: formatGameCard('⚠️', 'GAGAL MENYIMPAN', [map[res.reason] || 'Coba lagi ya.'])
            }, { quoted: msg });
        }

        setAllUserData(userDB);
        const names = res.moved.slice(0, 8).map(f => `${f.emoji} *${f.nama}* (${getRarityLabel(f.rarity)})`).join(', ');
        const extraSkip = res.skippedForSpace > 0 ? `\n> ${res.skippedForSpace} ikan tidak muat karena akuarium penuh.` : '';
        return sock.sendMessage(from, {
            text: formatGameCard('🐠', 'DISIMPAN KE AKUARIUM', [
                `${res.moved.length} ikan dipajang: ${names}`,
                `Akuarium: *${res.aquariumCount}/${MAX_AQUARIUM_SLOTS}* · Sisa tas: *${res.bagCount}/${MAX_BAG_SLOTS}*${extraSkip}`
            ])
        }, { quoted: msg });
    }

    // 📤 !ambilikan / !lepasikan
    if (cmd === "ambilikan" || cmd === "lepasikan") {
        const query = Array.isArray(args) ? args.join(' ').trim() : String(args || '').trim();
        if (!query) {
            return sock.sendMessage(from, {
                text: formatGameCard('📤', 'AMBIL DARI AKUARIUM', [
                    'Contoh: `!ambilikan 1` atau `!ambilikan semua`'
                ])
            }, { quoted: msg });
        }

        const userDB = getAllUserData();
        const userKey = await resolveGameUserKey(sock, from, userDB, senderRaw, [senderAlt, sender]);
        if (!userKey) return sock.sendMessage(from, { text: notRegisteredCard() }, { quoted: msg });

        const res = takeFishFromAquarium(userDB, userKey, query);
        if (!res.ok) {
            const map = {
                empty_aquarium: 'Akuariummu masih kosong.',
                bag_full: `Tas ikan penuh (*${MAX_BAG_SLOTS}/${MAX_BAG_SLOTS}*). Jual beberapa ikan dulu dengan \`!jualikan\`.`,
                not_found: `Ikan "${query}" tidak ditemukan di akuarium. Cek \`!akuarium\`.`
            };
            return sock.sendMessage(from, {
                text: formatGameCard('⚠️', 'GAGAL MENGAMBIL', [map[res.reason] || 'Coba lagi ya.'])
            }, { quoted: msg });
        }

        setAllUserData(userDB);
        return sock.sendMessage(from, {
            text: formatGameCard('📤', 'DIKEMBALIKAN KE TAS', [
                `${res.moved.length} ikan dipindahkan dari akuarium ke tas.`,
                `Akuarium: *${res.aquariumCount}/${MAX_AQUARIUM_SLOTS}* · Tas: *${res.bagCount}/${MAX_BAG_SLOTS}*`
            ])
        }, { quoted: msg });
    }

    // 💰 !jualikan
    if (cmd === "jualikan") {
        const query = Array.isArray(args) ? args.join(' ').trim() : String(args || '').trim();
        if (!query) {
            return sock.sendMessage(from, {
                text: formatGameCard('💰', 'JUAL IKAN', [
                    'Pilih ikan dari tas untuk dijual (ikan di akuarium tetap aman!):',
                    '• `!jualikan 1` — jual nomor tertentu',
                    '• `!jualikan umum` / `langka` / `epik` / `legendaris` / `mitik`',
                    '• `!jualikan semua` — jual seluruh isi tas',
                    '',
                    'Ikan *Legendaris* (+1–2) & *Mitik* (+4–5) memberi bonus *Limit Media*!'
                ])
            }, { quoted: msg });
        }

        const userDB = getAllUserData();
        const userKey = await resolveGameUserKey(sock, from, userDB, senderRaw, [senderAlt, sender]);
        if (!userKey) return sock.sendMessage(from, { text: notRegisteredCard() }, { quoted: msg });

        const res = sellFish(userDB, userKey, query);
        if (!res.ok) {
            const map = {
                empty_bag: 'Tas ikanmu masih kosong. Ketik `!mancing` dulu!',
                not_found: `Ikan "${query}" tidak ditemukan di tas. Cek nomor/rarity di \`!tas\`.`
            };
            return sock.sendMessage(from, {
                text: formatGameCard('⚠️', 'GAGAL MENJUAL', [map[res.reason] || 'Coba lagi ya.'])
            }, { quoted: msg });
        }

        setAllUserData(userDB);
        const lines = [
            `Terjual: *${res.soldCount} ikan*`,
            `Koin / Saldo: *+${formatRp(res.totalSaldo)}* (Total: *${formatRp(res.newSaldo)}*)`,
            `XP didapat: *+${res.totalXp} XP*`
        ];
        if (res.limitApplied > 0) {
            lines.push(`Bonus Limit Media: *+${res.limitApplied} Limit* (Total: *${res.newLimit}*)`);
        } else if (res.limitBonus > 0) {
            lines.push(`Bonus Limit: *∞ Unlimited* (Akun Owner)`);
        }
        lines.push(`Sisa tas: *${res.bagLeft}/${MAX_BAG_SLOTS}*`);

        return sock.sendMessage(from, {
            text: formatGameCard('💰', 'PENJUALAN BERHASIL', lines)
        }, { quoted: msg });
    }

    // 📘 !infoikan / !daftarikan
    if (cmd === "infoikan" || cmd === "daftarikan") {
        const order = ['umum', 'langka', 'epik', 'legendaris', 'mitik', 'sampah'];
        const lines = order.map(k => {
            const m = RARITY_META[k];
            const lm = k === 'legendaris' ? ' · Bonus +1–2 Limit' : (k === 'mitik' ? ' · Bonus +4–5 Limit' : '');
            return `${m.badge} — peluang *${m.chance}%*${lm}`;
        });
        return sock.sendMessage(from, {
            text: formatGameCard('📘', 'INFO KELANGKAAN IKAN', [
                ...lines,
                '',
                'Ikan *Legendaris* & *Mitik* memberi bonus *Limit Media* saat dijual!',
                'Simpan koleksi favorit di akuarium dengan `!simpanikan <no>`.'
            ])
        }, { quoted: msg });
    }

    // 🎰 !slot
    if (cmd === 'slot') {
        const userDB = getAllUserData();
        const userKey = await resolveGameUserKey(sock, from, userDB, senderRaw, [senderAlt, sender]);
        if (!userKey) {
            return sock.sendMessage(from, { text: notRegisteredCard() }, { quoted: msg });
        }

        const userData = userDB[userKey];
        const biayaMain = 50000;
        if ((Number(userData.saldo) || 0) < biayaMain) {
            return sock.sendMessage(from, {
                text: formatGameCard('💸', 'SALDO KURANG', [
                    `Butuh minimal *${formatRp(biayaMain)}* untuk bermain slot.`,
                    `Saldo kamu: *${formatRp(userData.saldo)}*`
                ])
            }, { quoted: msg });
        }

        const items = ['🍒', '🍋', '🍇', '🍊', '7️⃣'];
        const hasil = [0, 0, 0].map(() => items[Math.floor(Math.random() * items.length)]);
        const result = `[ ${hasil.join(' | ')} ]`;

        userData.saldo -= biayaMain;

        const hitung = {};
        hasil.forEach(icon => { hitung[icon] = (hitung[icon] || 0) + 1; });

        let hadiah = 0;
        let statusLine = '';
        if (hitung['7️⃣'] === 3) {
            hadiah = 100000000;
            statusLine = `💎 *SUPER JACKPOT!* +${formatRp(hadiah)}`;
        } else if (Object.values(hitung).includes(3)) {
            hadiah = 500000;
            statusLine = `🎉 *JACKPOT!* 3 simbol sama · +${formatRp(hadiah)}`;
        } else if (Object.values(hitung).includes(2)) {
            hadiah = 100000;
            statusLine = `✨ *Lumayan!* 2 simbol sama · +${formatRp(hadiah)}`;
        } else {
            statusLine = '😢 Belum hoki, coba putar lagi!';
        }

        userData.saldo += hadiah;
        const questUpdate = recordQuestProgress(userDB, userKey, 'game', 1);
        setAllUserData(userDB);

        return sock.sendMessage(from, {
            text: formatGameCard('🎰', 'MESIN SLOT', [
                result,
                statusLine,
                `Biaya main: ${formatRp(biayaMain)}`,
                `Saldo sekarang: *${formatRp(userData.saldo)}*`,
                ...(questUpdate?.completedNow ? ['📋 *Misi Selesai:* Pemain Aktif — klaim di `!misi klaim`'] : [])
            ])
        }, { quoted: msg });
    }

    // 💣 !bom
    if (cmd === 'bom') {
        const userDB = getAllUserData();
        const userKey = await resolveGameUserKey(sock, from, userDB, senderRaw, [senderAlt, sender]);
        if (!userKey) {
            return sock.sendMessage(from, { text: notRegisteredCard() }, { quoted: msg });
        }

        const userData = userDB[userKey];
        const roll = Math.random();
        let lines = [];

        if (roll < 0.4) {
            const rugi = 15000;
            userData.saldo = Math.max(0, (Number(userData.saldo) || 0) - rugi);
            lines = [
                '💥 *BOOM!* Kamu terkena ledakan!',
                `Saldo berkurang: *-${formatRp(rugi)}*`,
                `Sisa saldo: *${formatRp(userData.saldo)}*`
            ];
        } else {
            const bonus = Math.floor(Math.random() * 20000) + 5000;
            userData.saldo = (Number(userData.saldo) || 0) + bonus;
            lines = [
                '🎉 *AMAN!* Bom tidak meledak.',
                `Bonus didapat: *+${formatRp(bonus)}*`,
                `Saldo sekarang: *${formatRp(userData.saldo)}*`
            ];
        }

        const questUpdate = recordQuestProgress(userDB, userKey, 'game', 1);
        if (questUpdate?.completedNow) lines.push('📋 *Misi Selesai:* Pemain Aktif — klaim di `!misi klaim`');
        setAllUserData(userDB);
        return sock.sendMessage(from, {
            text: formatGameCard('💣', 'MAIN BOM', lines)
        }, { quoted: msg });
    }

    // 🎭 !tampar / !cium / !peluk / !pukul
    if (cmd === 'tampar' || cmd === 'cium' || cmd === 'peluk' || cmd === 'pukul') {
        const mentioned = getMentionedJid(msg);
        const targetRaw = mentioned[0] || ctx.participant || '';
        if (!targetRaw) {
            return sock.sendMessage(from, {
                text: formatGameCard('🎭', 'AKSI SERU', [
                    'Tag atau reply orang yang ingin kamu target.',
                    `Contoh: \`!${cmd} @user\``
                ])
            }, { quoted: msg });
        }

        const attackerJid = senderJid;
        const targetJid = toCleanJid(targetRaw);
        const attackerNum = cleanNum(attackerJid);
        const targetNum = cleanNum(targetJid);

        if (attackerNum === targetNum) {
            return sock.sendMessage(from, {
                text: formatGameCard('😅', 'AKSI SERU', ['Masa iya menyerang diri sendiri? Tag orang lain ya!'])
            }, { quoted: msg });
        }

        const actions = {
            tampar: { verb: 'menampar', title: 'MODE SERANGAN', evade: 'menghindari tamparan', okTitle: 'TAMPARAN KENA!', okDesc: '😵 Target telat menghindar!' },
            cium: { verb: 'mencuri ciuman dari', title: 'MODE ROMANTIS', evade: 'menghindari ciuman', okTitle: 'CIUMAN BERHASIL!', okDesc: '😳 Target salah tingkah nggak sempat menghindar!' },
            peluk: { verb: 'memeluk', title: 'MODE KEHANGATAN', evade: 'menghindari pelukan', okTitle: 'PELUKAN BERHASIL!', okDesc: '🤗 Target pasrah dipeluk erat!' },
            pukul: { verb: 'memukul', title: 'MODE SERANGAN', evade: 'menghindari pukulan', okTitle: 'PUKULAN KENA!', okDesc: '😵 Target kena telak!' }
        };
        const act = actions[cmd];

        const sent = await sock.sendMessage(from, {
            text: formatGameCard('🎭', act.title, [
                `@${attackerNum} mencoba ${act.verb} @${targetNum}!`,
                `Waktu menghindar: *15 detik*`,
                `Reply pesan ini dengan *\`eits tidak kena\`* untuk ${act.evade}.`
            ]),
            mentions: [attackerJid, targetJid].filter(Boolean)
        }, { quoted: msg });

        const sessionKey = `${from}:${targetNum}`;
        if (attackSessions.has(sessionKey)) {
            clearTimeout(attackSessions.get(sessionKey).timer);
        }

        const timer = setTimeout(async () => {
            const session = attackSessions.get(sessionKey);
            if (!session || session.msgId !== sent?.key?.id) return;
            attackSessions.delete(sessionKey);

            try {
                await sock.sendMessage(from, {
                    text: formatGameCard('💥', act.okTitle, [
                        `@${session.attackerNum} berhasil ${act.verb} @${session.targetNum}.`,
                        act.okDesc
                    ]),
                    mentions: [session.attackerJid, session.targetJid].filter(Boolean)
                });
            } catch {}
        }, 15000);
        if (typeof timer.unref === 'function') timer.unref();

        attackSessions.set(sessionKey, {
            attackerNum,
            attackerJid,
            targetNum,
            targetJid,
            chat: from,
            msgId: sent?.key?.id,
            timer
        });
        return;
    }

    const replyId = ctx?.stanzaId;
    if (replyId && text.trim().toLowerCase() === 'eits tidak kena') {
        const sessionKey = `${from}:${senderNum}`;
        const session = attackSessions.get(sessionKey);
        if (session && replyId === session.msgId) {
            clearTimeout(session.timer);
            attackSessions.delete(sessionKey);
            return sock.sendMessage(from, {
                text: formatGameCard('😎', 'BERHASIL MENGHINDAR!', [
                    `@${session.targetNum} sukses menghindar dari @${session.attackerNum}!`
                ]),
                mentions: [session.attackerJid, session.targetJid].filter(Boolean)
            }, { quoted: msg });
        }
    }

    // 🧠 !fam100
    if (cmd === 'fam100') {
        const item = FAM100_QUESTIONS[Math.floor(Math.random() * FAM100_QUESTIONS.length)];
        return sock.sendMessage(from, {
            text: formatGameCard('🧠', 'FAM 100', [
                item.q,
                '',
                `Ayo diskusikan bareng grup!`,
                `Contoh jawaban: _${item.hint}_`
            ])
        }, { quoted: msg });
    }

    // 🎲 !kocok
    if (cmd === 'kocok') {
        const userDB = getAllUserData();
        const userKey = await resolveGameUserKey(sock, from, userDB, senderRaw, [senderAlt, sender]);
        if (!userKey) {
            return sock.sendMessage(from, { text: notRegisteredCard() }, { quoted: msg });
        }

        const userData = userDB[userKey];
        const biayaMain = 5000;
        if ((Number(userData.saldo) || 0) < biayaMain) {
            return sock.sendMessage(from, {
                text: formatGameCard('💸', 'SALDO KURANG', [
                    `Butuh minimal *${formatRp(biayaMain)}* untuk main.`,
                    `Saldo kamu: *${formatRp(userData.saldo)}*`
                ])
            }, { quoted: msg });
        }

        userData.saldo -= biayaMain;
        const angka = Math.floor(Math.random() * 100) + 1;
        const lines = [
            `Angka keluar: *${angka}* / 100`,
            `Biaya main: ${formatRp(biayaMain)}`
        ];

        if (angka >= 80) {
            const hadiah = Math.floor(Math.random() * 40000) + 10000;
            userData.saldo += hadiah;
            lines.push(`🎉 *MENANG!* Bonus *+${formatRp(hadiah)}*`);
        } else {
            lines.push('😢 Belum beruntung (butuh angka ≥ 80).');
        }
        lines.push(`Saldo sekarang: *${formatRp(userData.saldo)}*`);
        const questUpdate = recordQuestProgress(userDB, userKey, 'game', 1);
        if (questUpdate?.completedNow) lines.push('📋 *Misi Selesai:* Pemain Aktif — klaim di `!misi klaim`');
        setAllUserData(userDB);

        return sock.sendMessage(from, {
            text: formatGameCard('🎲', 'KOCOK ANGKA', lines)
        }, { quoted: msg });
    }

    // ================= SUSUN KATA (!sk / !sambungkata) =================
    const skKey = `${from}:${senderNum}`;
    if (cmd === 'sk' || cmd === 'sambungkata' || cmd === 'susunkata') {
        const userDB = getAllUserData();
        const userKey = await resolveGameUserKey(sock, from, userDB, senderRaw, [senderAlt, sender]);
        if (!userKey) {
            return sock.sendMessage(from, { text: notRegisteredCard() }, { quoted: msg });
        }

        const userData = userDB[userKey];
        const biayaMain = 2000;
        if ((Number(userData.saldo) || 0) < biayaMain) {
            return sock.sendMessage(from, {
                text: formatGameCard('💸', 'SALDO KURANG', [
                    `Butuh minimal *${formatRp(biayaMain)}* untuk bermain Susun Kata.`,
                    `Saldo kamu: *${formatRp(userData.saldo)}*`
                ])
            }, { quoted: msg });
        }

        userData.saldo -= biayaMain;
        recordQuestProgress(userDB, userKey, 'game', 1);
        setAllUserData(userDB);

        const word = SUSUN_KATA_WORDS[Math.floor(Math.random() * SUSUN_KATA_WORDS.length)];
        const shuffled = scrambleWord(word);

        acakSessions.set(skKey, {
            userKey,
            jawaban: word.toUpperCase(),
            chat: from,
            ronde: 1,
            totalHadiah: 0,
            clueCount: 0,
            revealedIndexes: [],
            nyawa: 3,
            hadiahPerRonde: 5000
        });

        return sock.sendMessage(from, {
            text: formatGameCard('🧩', 'SUSUN KATA · RONDE 1/10', [
                `Huruf acak: *${shuffled.toUpperCase().split('').join(' ')}*`,
                `Hadiah tiap ronde: *${formatRp(5000)}*`,
                'Nyawa: ❤️❤️❤️',
                '',
                'Ketik jawabannya langsung (tanpa prefix).',
                'Bantuan: `!clue` · Menyerah: `!nyerah`'
            ])
        }, { quoted: msg });
    }

    // ======= HANDLER JAWABAN & CLUE SUSUN KATA =======
    const session = acakSessions.get(skKey);
    if (session && session.chat === from) {
        const trimmed = text.trim();
        const lowerTrim = trimmed.toLowerCase();
        const isClueCmd = ['!clue', '.clue', '!cluesk', '.cluesk', 'cluesk', 'clue'].includes(lowerTrim) || cmd === 'cluesk';
        const isQuitCmd = ['!nyerah', '.nyerah', '!stopsk', '.stopsk', 'nyerah'].includes(lowerTrim) || cmd === 'stopsk';

        if (isQuitCmd) {
            const ans = session.jawaban;
            const total = session.totalHadiah;
            acakSessions.delete(skKey);
            if (total > 0) {
                const userDB = getAllUserData();
                if (userDB[session.userKey]) {
                    userDB[session.userKey].saldo = (Number(userDB[session.userKey].saldo) || 0) + total;
                    setAllUserData(userDB);
                }
            }
            return sock.sendMessage(from, {
                text: formatGameCard('🏳️', 'SUSUN KATA DIHENTIKAN', [
                    `Jawaban terakhir: *${ans}*`,
                    total > 0 ? `Total hadiah dicairkan: *${formatRp(total)}*` : 'Belum ada hadiah terkumpul.'
                ])
            }, { quoted: msg });
        }

        if (isClueCmd) {
            if (session.clueCount >= 3) {
                return sock.sendMessage(from, {
                    text: formatGameCard('💡', 'CLUE HABIS', ['Kamu sudah memakai maksimal 3 clue di ronde ini.'])
                }, { quoted: msg });
            }
            const hiddenIndexes = [];
            for (let i = 0; i < session.jawaban.length; i++) {
                if (!session.revealedIndexes.includes(i)) hiddenIndexes.push(i);
            }
            if (hiddenIndexes.length === 0) return;

            session.clueCount++;
            session.revealedIndexes.push(hiddenIndexes[Math.floor(Math.random() * hiddenIndexes.length)]);
            const clueText = session.jawaban
                .split('')
                .map((ch, i) => (session.revealedIndexes.includes(i) ? ch : '_'))
                .join(' ');

            return sock.sendMessage(from, {
                text: formatGameCard('💡', `CLUE ${session.clueCount}/3`, [`Petunjuk: *${clueText}*`])
            }, { quoted: msg });
        }

        // Abaikan command lain agar nyawa tidak berkurang saat pakai fitur lain
        if (!trimmed || /^[!.\/#]/.test(trimmed)) return;

        if (trimmed.toUpperCase().replace(/\s+/g, '') === session.jawaban) {
            session.totalHadiah += session.hadiahPerRonde;
            const userDBScore = getAllUserData();
            const playerName = userDBScore[session.userKey]?.name || msg?.pushName || senderNum || 'Pemain';
            recordQuizScore({ chatId: from, playerKey: session.userKey, playerName, points: 10, wins: 1, mode: 'susunkata' });

            if (session.ronde >= 10) {
                const userDB = getAllUserData();
                let saldoNow = 0;
                if (userDB[session.userKey]) {
                    userDB[session.userKey].saldo = (Number(userDB[session.userKey].saldo) || 0) + session.totalHadiah;
                    saldoNow = userDB[session.userKey].saldo;
                    setAllUserData(userDB);
                }
                acakSessions.delete(skKey);

                return sock.sendMessage(from, {
                    text: formatGameCard('🎉', 'SUSUN KATA SELESAI!', [
                        'Hebat! Kamu menyelesaikan semua 10 ronde.',
                        `Total hadiah: *+${formatRp(session.totalHadiah)}*`,
                        `Saldo sekarang: *${formatRp(saldoNow)}*`,
                        'Cek papan skor: `.skorkuis`'
                    ])
                }, { quoted: msg });
            }

            session.ronde++;
            session.clueCount = 0;
            session.revealedIndexes = [];
            const newWord = SUSUN_KATA_WORDS[Math.floor(Math.random() * SUSUN_KATA_WORDS.length)];
            session.jawaban = newWord.toUpperCase();
            const shuffled = scrambleWord(newWord);

            return sock.sendMessage(from, {
                text: formatGameCard('✅', `BENAR! LANJUT RONDE ${session.ronde}/10`, [
                    `Huruf acak: *${shuffled.toUpperCase().split('').join(' ')}*`,
                    `Tabungan hadiah: *${formatRp(session.totalHadiah)}*`,
                    `Nyawa: ${'❤️'.repeat(session.nyawa)}`
                ])
            }, { quoted: msg });
        } else {
            session.nyawa--;
            if (session.nyawa <= 0) {
                const ans = session.jawaban;
                const total = session.totalHadiah;
                acakSessions.delete(skKey);
                if (total > 0) {
                    const userDB = getAllUserData();
                    if (userDB[session.userKey]) {
                        userDB[session.userKey].saldo = (Number(userDB[session.userKey].saldo) || 0) + total;
                        setAllUserData(userDB);
                    }
                }
                return sock.sendMessage(from, {
                    text: formatGameCard('💔', 'NYAWA HABIS', [
                        `Jawaban yang benar: *${ans}*`,
                        total > 0 ? `Hadiah tersimpan: *+${formatRp(total)}*` : 'Belum ada hadiah terkumpul.',
                        'Ketik `!sk` untuk main lagi!'
                    ])
                }, { quoted: msg });
            }
            return sock.sendMessage(from, {
                text: formatGameCard('❌', 'JAWABAN SALAH', [
                    `Coba lagi! Nyawa tersisa: ${'❤️'.repeat(session.nyawa)} (${session.nyawa}/3)`,
                    'Butuh bantuan? Ketik `!clue` · Menyerah: `!nyerah`'
                ])
            }, { quoted: msg });
        }
    }
   
    // 🔎 !truth
    if (cmd === "truth") {
        const list = [
            "Siapa orang terakhir yang kamu chat?",
            "Pernah suka sama sahabat sendiri?",
            "Rahasia terbesar kamu?",
            "Siapa gebetan pertamamu?",
            "Pernah selingkuh?",
            "Kebohongan terbesar yang pernah kamu ucapkan?",
            "Pernah stalker seseorang? Siapa?",
            "Siapa yang paling sering kamu pikirkan?",
            "Hal paling memalukan yang pernah kamu alami?",
            "Pernah pura-pura baik padahal benci?",
            "Pernah curi-curi pandang siapa?",
            "Pernah iri dengan teman sendiri?",
            "Pernah berbohong ke orang tua?",
            "Pernah suka sama guru?",
            "Pernah bohong bilang udah move on?",
            "Siapa mantan yang paling kamu sesali?",
            "Pernah di-ghosting? Oleh siapa?",
            "Apa kebiasaan burukmu yang orang lain gak tahu?",
            "Hal paling gila yang pernah kamu lakukan karena cinta?",
            "Siapa nama mantan yang masih kamu inget?",
            "Siapa yang pernah bikin kamu nangis diam-diam?",
            "Pernah pura-pura tidur biar gak diganggu?",
            "Siapa teman yang paling kamu percaya?",
            "Siapa yang paling kamu hindari sekarang?",
            "Apa rahasia yang belum kamu ceritakan ke siapa pun?",
            "Pernah pacaran lebih dari 1 dalam waktu bersamaan?",
            "Siapa yang bikin kamu senyum sendiri akhir-akhir ini?",
            "Pernah ngaku-ngaku jomblo padahal pacaran?",
            "Pernah dikatain toxic? Oleh siapa?",
            "Pernah punya pikiran buat balikan sama mantan?",
            "Kapan terakhir kali kamu menangis?",
            "Hal paling childish yang kamu lakukan baru-baru ini?",
            "Pernah jatuh cinta sama orang yang udah punya pacar?",
            "Pernah stalking mantan?",
            "Hal paling aneh yang kamu suka?",
            "Pernah makan makanan yang jatuh ke lantai?",
            "Siapa yang paling kamu benci diam-diam?",
            "Pernah bohong tentang nilai ke orang tua?",
            "Pernah merasa gak dihargai oleh teman?",
            "Pernah jatuh cinta pada pandangan pertama?",
            "Siapa yang kamu harap sedang melihat statusmu?",
            "Pernah naksir saudara teman?",
            "Apa hal paling aneh yang pernah kamu ucapin pas ngelamun?",
            "Siapa yang bikin kamu senyum-senyum gak jelas?",
            "Pernah mimpi buruk tentang seseorang?",
            "Apa ketakutan terbesarmu dalam hidup?",
            "Pernah gak mandi 2 hari?",
            "Apa hal paling cringe yang pernah kamu lakukan di medsos?",
            "Siapa nama gebetan sekarang?",
            "Pernah curhat ke orang yang salah?",
            "Pernah suka sama pacar orang?",
            "Apa nama panggilan lucu yang kamu simpan diam-diam buat gebetan?",
            "Apa username fake yang pernah kamu pakai?",
            "Pernah stalk akun alter siapa?",
            "Apa pesan terakhir yang belum kamu balas?",
            "Siapa yang terakhir kamu kepoin di IG?",
            "Apa kebohongan yang kamu simpan sampai sekarang?",
            "Pernah posting status cuma buat satu orang?",
            "Apa hal paling kekanak-kanakan dari dirimu?",
            "Pernah menangis gara-gara film?",
            "Pernah curi-curi lihat HP orang lain?",
            "Pernah chat orang terus langsung hapus karena malu?",
            "Siapa yang kamu harap nge-chat kamu sekarang?",
            "Siapa yang paling sering muncul di mimpi kamu?",
            "Hal paling konyol yang pernah kamu katakan ke gebetan?",
            "Apa isi search history paling aneh kamu?",
            "Pernah bohong lagi tidur padahal online?",
            "Pernah chat mantan iseng aja?",
            "Siapa yang paling ganteng/cantik menurutmu di grup ini?",
            "Pernah telat bales chat sengaja?",
            "Apa fakta memalukan tentang masa kecilmu?",
            "Pernah pura-pura gak lihat orang?",
            "Pernah nyembunyiin perasaan? Ke siapa?",
            "Pernah ngaku suka hal tertentu padahal enggak?",
            "Siapa yang pengen kamu bilangin ‘aku kangen kamu’?",
            "Apa pesan yang gak pernah kamu kirimkan ke seseorang?",
            "Apa julukan paling aneh yang pernah kamu dapat?",
            "Apa screenshot terakhir yang kamu simpan?",
            "Pernah malu sama keluarga sendiri?",
            "Apa hal yang bikin kamu insecure?",
            "Apa hal yang kamu harap gak pernah kamu lakuin?",
            "Pernah dipermalukan di depan umum?",
            "Siapa yang kamu pikirin pas baca ini?",
            "Apa kebohongan yang sering kamu ulangi?",
            "Pernah malu karena status atau story sendiri?",
            "Pernah bohong demi perhatian seseorang?",
            "Apa zodiak yang paling kamu hindari?",
            "Apa kamu masih simpan foto mantan?",
            "Pernah screenshot story siapa diam-diam?",
            "Apa hal yang bikin kamu nyesel pernah cinta?",
            "Apa alasan kamu pura-pura gak tahu sesuatu?",
            "Pernah nangis pas lagi call/VC?",
            "Siapa yang kamu anggap toxic tapi gak bilang langsung?",
            "Hal apa yang bikin kamu blokir seseorang?",
            "Pernah baca chat orang lain diam-diam?",
            "Pernah suka sama teman kelas sendiri?",
            "Pernah dipanggil lebay oleh orang lain?",
            "Apa isi diary kamu (kalau punya)?",
            "Siapa orang yang bikin kamu deg-degan akhir-akhir ini?",
            "Pernah dikatain bucin? Siapa bilang?",
            "Apa hal yang paling kamu banggakan dari dirimu?",
            "Pernah bilang cinta tapi gak beneran suka?",
            "Pernah suka sama dua orang sekaligus?",
            "Pernah dicuekin dan pura-pura kuat?",
            "Siapa teman yang paling kamu rindukan sekarang?",
            "Apa yang kamu pikirin sebelum tidur biasanya?",
            "Hal paling ngeselin dari sahabat kamu?",
            "Pernah nulis nama orang di buku cuma karena suka?",
            "Siapa yang kamu pengen jadi pasanganmu tapi gak mungkin?",
            "Apa kesan pertama kamu saat lihat crush kamu?",
            "Apa hal yang bikin kamu nyesel pernah ngetik di chat?",
            "Siapa yang kamu pengen ajak balikan tapi gak berani bilang?",
            "Apa julukan rahasia yang kamu kasih ke orang yang kamu suka?",
            "Pernah pura-pura gak kenal orang yang kamu tahu banget?",
            "Hal apa yang paling kamu takutin kehilangan?",
            "Pernah nyesel nolak seseorang?",
            "Pernah naksir guru/dosen? Siapa?",
            "Apa lagu yang bikin kamu inget mantan?",
            "Pernah ngerasa kamu gak cukup baik buat seseorang?",
            "Apa yang paling kamu rindukan dari masa kecil?",
            "Apa yang kamu lakuin pas galau berat?",
            "Siapa yang kamu benci tapi gak bisa jauh darinya?",
            "Apa yang kamu harap gak pernah berubah dari dirimu?"
        ];
        return sock.sendMessage(from, {
            text: formatGameCard('🗣️', 'TRUTH', [
                list[Math.floor(Math.random() * list.length)]
            ])
        }, { quoted: msg });
    }

    // 😈 !dare
    if (cmd === "dare") {
        const list = [
            "Chat mantan sekarang juga!",
            "Upload foto jelek ke story!",
            "Nyanyi lagu anak-anak sekarang juga!",
            "Pakai foto profil jelek 1 hari!",
            "Teriak ‘Aku bucin!’ di depan umum (bukti?)",
            "Telepon orang acak dan bilang 'Aku kangen kamu'",
            "Update status: Aku kangen mantan",
            "Kirim voice note bilang 'I love you' ke random teman",
            "Screenshot isi chat paling atas dan kirim ke sini!",
            "Tiru gaya seleb di story kamu!",
            "Follow balik semua orang yang pernah kamu unfollow!",
            "Like 5 postingan mantan secara berurutan!",
            "Tulis puisi spontan tentang cinta!",
            "Lagu cinta pertama yang kamu tahu, nyanyiin sekarang!",
            "Pakai emoji 😭 selama 1 jam di semua chat",
            "Bikin pantun gombal sekarang juga!",
            "Chat orang random dan bilang 'Aku suka kamu dari dulu'",
            "Kirim stiker random ke 10 orang",
            "Bilang 'Aku masih cinta kamu' ke siapa pun di grup ini",
            "Ganti nama WA jadi 'Bucin Terverifikasi'",
            "Pura-pura jadi robot di VC selama 1 menit",
            "Chat mantan dan kirim emoji ❤️ aja",
            "Gombalin 3 orang di grup ini sekarang juga",
            "Upload foto alay kamu sekarang juga",
            "Ganti status jadi: 'Aku cinta kamu wahai jodohku yang belum ketemu'",
            "Kirim voice note tertawa selama 10 detik",
            "Kirim selfie pakai ekspresi sedih!",
            "Pura-pura jadi selebgram selama 5 menit",
            "Kirim satu pantun receh ke 3 orang",
            "Nulis nama crush kamu di status!",
            "Bilang 'Aku siap disakiti' dengan suara sedih",
            "Buat status: 'Lagi kangen seseorang, tapi dia gak tahu'",
            "Buat puisi tentang admin grup",
            "Nyanyi lagu cinta pakai suara robot",
            "Voice note bilang 'Aku pengen balikan 😭'",
            "Bilang 'aku lapar' ke semua kontak favorit kamu",
            "Kirim foto masa kecil kamu",
            "Ketik ulang status teman kamu sekarang",
            "Tirukan gaya ketawa orang yang paling aneh",
            "Tulis status: 'Butuh pelukan 😢'",
            "Kirim voice note nyanyi dangdut",
            "Pakai caption absurd di foto terbaru kamu",
            "Ganti nama jadi 'Jomblo Ceria'",
            "Chat gebetan dan bilang 'Aku suka kamu dari dulu'",
            "Kirim emoji 🥵 ke seseorang random",
            "Kirim voice note acting galau",
            "Upload video nyanyi lagu sedih (minimal 5 detik)",
            "Kirim meme kocak ke 5 orang random",
            "Tulis cerpen cinta satu paragraf sekarang!",
            "Buat status tentang jomblo bahagia",
            "Tirukan suara hewan favorit kamu",
            "Chat orang random dan bilang 'Aku sayang kamu'",
            "Upload story boomerang muka kaget",
            "Tulis kata 'AKU BUJANG' dengan capslock",
            "Kirim voice note ketawa jahat",
            "Nyanyi lagu TikTok di voice note",
            "Kirim stiker yang paling cringe!",
            "Chat teman lama dan bilang ‘Aku kangen!’",
            "Upload foto makanan yang paling jelek",
            "Chat orang yang kamu hindari dan bilang ‘Halo kamu’",
            "Ganti nama jadi ‘Galau Terus’ selama 1 hari",
            "Upload selfie dengan caption ‘Aku butuh cinta’",
            "Kirim video dance 5 detik (boleh pura-pura)",
            "Bilang ‘Aku kangen’ ke seseorang yang tidak kamu sukai",
            "Update status: ‘Aku gagal move on’",
            "Chat admin dan bilang ‘Aku pengen curhat’",
            "Pakai emoji 🥴 selama 2 jam",
            "Kirim emoji random ke 10 orang",
            "Nyanyi lagu jadul di VN",
            "Kirim voice note gaya ngerap",
            "Voice note bilang ‘Aku cinta kamu, jangan tolak aku’",
            "Ganti profil jadi foto alay",
            "Post foto hitam putih dan tulis caption galau",
            "Voice note bilang ‘Kamu cantik banget, serius deh’",
            "Gombalin bot ini seolah-olah manusia",
            "Buat surat cinta ke tokoh kartun favoritmu",
            "Kirim voice note pura-pura lagi ngambek",
            "Bilang ‘Aku bukan bucin, aku setia’ di grup",
            "Ketik ulang lirik lagu cinta yang kamu tahu",
            "Kirim emoji 😍 ke 3 orang random",
            "Chat seseorang dan bilang 'Aku masih nyimpen rasa'",
            "Gombalin orang terakhir yang chat kamu",
            "Update status: ‘Aku bukan bucin, tapi butuh perhatian’",
            "Pura-pura jadi motivator selama 1 menit",
            "Ketik ‘Aku butuh pelukan’ ke mantan!",
            "Kirim voice note dengan suara bayi",
            "Upload selfie dengan ekspresi takut",
            "Bilang ‘Aku gak kuat lagi’ pakai nada sinetron",
            "Post story gambar jomblo lucu",
            "Tirukan suara hewan pilihan teman",
            "Bilang ‘Aku menyesal pernah ninggalin kamu’",
            "Buat status: ‘Aku jomblo tapi bahagia kok’",
            "Kirim voice note ala youtuber",
            "Kirim foto tersedih kamu (boleh editan)",
            "Bilang ‘Aku siap disakiti lagi’ ke gebetan",
            "Ketik nama mantan + emoji 💔",
            "Kirim voice note bilang ‘Aku masih ingat kamu loh…’",
            "Update bio jadi: ‘Sendirian itu pilihan’",
            "Kirim emoji 🤡 dan sebutkan nama orang random",
            "Nyanyi lagu anak-anak ke mantan (kalau berani)",
            "Ketik ulang puisi cinta dari Google",
            "Chat 5 orang dan bilang ‘Aku butuh teman bicara’"
        ];
        return sock.sendMessage(from, {
            text: formatGameCard('🎯', 'DARE', [
                list[Math.floor(Math.random() * list.length)]
            ])
        }, { quoted: msg });
    }

    // 🐚 !mister
    if (cmd === "mister") {
        const jawab = [
            "Tentu saja", "Tidak mungkin", "Coba tanya lagi", "Mungkin iya", "Mungkin tidak",
            "Lakukan saja", "Tunda dulu", "Aku tidak yakin", "Jangan lakukan itu", "Ya",
            "Tidak", "Lebih baik kamu tidak tahu", "Bisa jadi", "Sangat mungkin", "Sudah pasti",
            "Itu ide buruk", "Diamlah dan dengarkan", "Itu takdir", "Percaya saja", "Itu rahasia",
            "Kamu sudah tahu jawabannya", "Jangan terlalu berharap", "Coba lagi nanti", "Bukan sekarang",
            "Kesempatanmu kecil", "Kesempatan besar", "Tidak saat ini", "Sekarang waktu yang tepat",
            "Hanya kamu yang bisa jawab", "Tanyakan lagi besok", "Hidupmu aneh", "Ngaco banget",
            "Kamu nanya serius?", "Kepo banget sih", "Heh, males jawab", "Ciee nanya ginian",
            "Mending tidur", "Lagi sibuk, nanti aja", "Kalau kamu yakin, lanjutkan", "Dengerin kata hati",
            "Itu keputusan sulit", "Kamu butuh liburan", "Jawabannya di langit", "Jangan bertanya soal itu",
            "Kamu tau jawabannya", "Hahaha, enggak lah", "Yakin banget?", "Apa perlu aku jawab?",
            "Sabar ya, nanti juga jelas", "Tunggu dulu...", "Ayo mikir sendiri", "Jangan tanya aku",
            "Jangan percaya ramalan", "Aku robot, bukan dukun", "Kamu keren, tapi jangan nanya gitu",
            "Apa kamu siap dengan jawabannya?", "Aneh banget pertanyaannya", "Hehehe iya",
            "Mending fokus hidup", "Jangan berharap banyak", "Semoga saja", "Nggak bisa dijawab",
            "Gak usah dipikirin", "Nanti juga lupa", "Percaya aja sama semesta", "Ada kemungkinan",
            "50:50", "Gak penting", "Itu cuma mimpi", "Jalani aja", "Pilih yang buatmu bahagia",
            "Tanyakan lagi dalam hati", "Aku gak paham maksudmu", "Apa maksudmu sih?",
            "Kamu terlalu serius", "Main dulu gih", "Cintamu tergantung sinyal", "Kalau jodoh tak ke mana",
            "Bisa jadi jodohmu", "Pasti sukses!", "Berdoa aja", "Jangan panik", "Coba lagi dengan cara lain",
            "Kamu butuh kopi", "Makan dulu gih", "Itu bukan urusanku", "Takdir yang tentukan",
            "Sudah waktunya kamu tau", "Belum waktunya", "Tenang aja", "Nikmati prosesnya",
            "Kamu akan tahu nanti", "Yang penting jangan menyerah", "Bisa aja sih", "Semoga beruntung",
            "Dunia tak seindah itu", "Tergantung kamu", "Tanya orang tua dulu", "Tanya sahabatmu",
            "Gak masuk akal", "Aneh tapi nyata", "Kamu cocok jadi detektif", "Kepo maksimal",
            "Itu pertanyaan jebakan ya?", "Nanya lagi, aku ledakin", "Kamu butuh istirahat", "Ngapain nanya gitu?",
            "Pakai logika dong", "Sudahlah", "Kamu lucu", "Kenapa gak?", "Kayaknya sih iya",
            "Kayaknya sih enggak", "Itu urusan hati", "Ngimpi aja", "Hahaha, kamu nanya!",
            "Coba tanya Google", "Lebih baik diem", "Yang penting bahagia", "Lihat ke depan",
            "Fokus ke diri sendiri", "Lanjutkan perjuangan", "Sabar adalah kunci", "Jawaban ada di kopi",
        ];

        const pertanyaan = text.replace(/^[!.\/#]?mister\s*/i, '').trim() || 'Pertanyaan rahasia';
        const hasil = jawab[Math.floor(Math.random() * jawab.length)];

        return sock.sendMessage(from, {
            text: formatGameCard('🐚', 'KERANG AJAIB', [
                `Pertanyaan: _${pertanyaan}_`,
                `Jawaban: *${hasil}*`
            ])
        }, { quoted: msg });
    }

    // 🔥 !roast
    if (cmd === "roast") {
        const list = [
            "Kamu itu bukti kalau manusia butuh upgrade.",
            "Kalau kamu jadi makanan, pasti basi sebelum dimakan.",
            "AI aja bingung mau jawab kamu gimana.",
            "Kecerdasanmu tuh kayak sinyal WiFi… sering putus nyambung.",
            "Kamu tuh bukan jelek, cuma belum pernah bagus.",
            "Kalau kamu jadi superhero, kekuatannya pasti nyusahin orang.",
            "Waktu bilang 'jangan menyerah', bukan berarti terus nyebelin.",
            "Mukamu cocok buat horror comedy.",
            "Kamu lucu… kayak error 404, nggak ketemu otaknya.",
            "Kalo otakmu sinyal, kamu udah lost connection lama.",
            "IQ kamu sama kayak suhu kulkas.",
            "Kamu itu bukan toxic, kamu racun murni.",
            "Kamu lebih ngilang daripada sinyal di gunung.",
            "Kamu bukan annoying lagi, kamu versi premium-nya.",
            "Kamu kayak fotokopi buram, gak jelas.",
            "Mikir dong, masa tiap hari cuma ngerepotin.",
            "Kamu ngambek? Wow, dunia gempar nggak tuh.",
            "Kalo kamu di Google, pasti dicari buat diblock.",
            "Kamu lebih repot dari update Windows.",
            "Selera humormu bikin robot nangis.",
            "Kamu kayak Windows XP: usang dan sering crash.",
            "Otakmu kayak parkiran, selalu penuh tapi kosong.",
            "Kamu tuh error 505: otak not found.",
            "Bakat kamu cuma satu: gangguin orang.",
            "Kamu nyari validasi tapi cuma nemu ilusi.",
            "Kalo kamu jadi konten, pasti diskip orang.",
            "Kamu itu bikin internet lemot cuma lewat.",
            "IQ kamu masih loading.",
            "Kalau kamu cahaya, pasti remang-remang.",
            "Kamu itu misteri, misteri kenapa masih eksis.",
            "Kamu cocoknya jadi warning label.",
            "Ngomong sama kamu bikin baterai hati habis.",
            "Logikamu kayak sinyal WiFi di hutan.",
            "Kamu pamer IQ? Mana, gak keliatan.",
            "Bisa diam nggak? Suaramu kayak notif error.",
            "Kamu itu senyap tapi nyusahin.",
            "Munculmu bikin suasana jadi off.",
            "Ngeliat kamu, semangat langsung logout.",
            "Suara kamu kayak lagu rusak di TikTok.",
            "Mukamu kayak bug di aplikasi.",
            "Semangatmu kayak baterai lowbat.",
            "Kamu unik... uniquely annoying.",
            "Kalo kamu makanan, pasti gak laku di diskon pun.",
            "Kamu bikin sarkasme jadi lelah.",
            "Kamu tuh spoiler di kehidupan orang.",
            "Nafasmu aja toxic.",
            "Kamu bukan badut, kamu sirkus lengkap.",
            "Pikiranmu buffering terus.",
            "Chat kamu pending di hati siapa pun.",
            "Mukamu GPS rusak, gak ada arah.",
            "Ketawa kamu kayak sinyal TikTok ilang.",
            "Kamu kayak bug di skrip cinta.",
            "Kehadiranmu kayak spam notifikasi.",
            "Kamu bukan teman toxic, kamu bahan penelitian.",
            "Otakmu mode pesawat terus.",
            "Kamu lucu… kalau semua orang buta humor.",
            "Kamu gagal jadi manusia versi beta.",
            "Kamu satu-satunya virus tanpa antivirus.",
            "Ngeliat kamu kayak baca hoax, gak penting.",
            "Kenapa kamu masih online sih?",
            "Kamu itu contoh kenapa mute group penting.",
            "Kalau hidup itu game, kamu itu bug-nya.",
            "Otakmu expired.",
            "Kamu bikin alien gak mau datang ke Bumi.",
            "Kamu lebih random dari CAPTCHA.",
            "Kamu kayak permen kosong: bungkus doang.",
            "Kamu pamer gaya, tapi gak punya isi.",
            "Kamu loading terus, ga pernah full.",
            "Udah ga lucu, ga guna juga.",
            "Kamu tuh hasil typo dari kehidupan.",
            "Lucu sih… tapi tragis.",
        ];
        if (!target) {
            const match = text.match(/@(\d{8,16})/);
            if (match) target = `${match[1]}@s.whatsapp.net`;
        }
        if (!target) {
            return sock.sendMessage(from, {
                text: formatGameCard('🔥', 'ROASTING', [
                    'Tag atau reply seseorang untuk di-roast.',
                    'Contoh: `!roast @user`'
                ])
            }, { quoted: msg });
        }

        const targetJid = toCleanJid(target);
        const pick = list[Math.floor(Math.random() * list.length)];
        return sock.sendMessage(from, {
            text: formatGameCard('🔥', 'ROASTING', [
                `@${cleanNum(targetJid)}, ${pick}`
            ]),
            mentions: [targetJid]
        }, { quoted: msg });
    }

    if (cmd === "ramal") {
        const ramalan = [
            "Hari ini akan menemukan uang receh yang bikin senyum sendiri.",
            "Hari ini bakal ketemu orang yang mirip artis favoritnya.",
            "Hari ini kemungkinan bakal ngelakuin typo pas lagi chat penting.",
            "Hari ini bakal ketawa gara-gara hal yang sepele banget.",
            "Hari ini akan merasa lapar padahal baru makan.",
            "Hari ini akan dapat notifikasi yang bikin deg-degan.",
            "Hari ini bakal kepencet like status mantan.",
            "Hari ini bisa ketemu orang baru yang nyebelin tapi seru.",
            "Hari ini akan sok sibuk di depan orang rumah.",
            "Hari ini akan menghindari pekerjaan dengan alasan ‘nanti’.",
            "Hari ini akan gak sengaja ngaca dan bilang: ‘aku cakep juga ya’.",
            "Hari ini bakal salah kirim chat ke orang yang salah.",
            "Hari ini akan menyelamatkan serangga tanpa sengaja.",
            "Hari ini akan nyesel bilang ‘5 menit lagi’ tadi pagi.",
            "Hari ini akan dapet ide random yang jenius tapi lupa nyatet.",
            "Hari ini akan merasa pengen ngemil terus.",
            "Hari ini akan dikira jutek padahal cuma diem.",
            "Hari ini akan mimpi tapi gak inget mimpinya.",
            "Hari ini akan tiba-tiba kangen seseorang.",
            "Hari ini bakal merasa ‘kok cepat banget udah malam lagi’.",
            "Hari ini kemungkinan bakal kepo story orang diam-diam.",
            "Hari ini akan kena ‘mental damage’ dari scroll TikTok.",
            "Hari ini akan merasa ngantuk di saat gak bisa tidur.",
            "Hari ini bakal merasa semua orang lebih produktif.",
            "Hari ini akan pura-pura paham padahal nggak ngerti.",
            "Hari ini kemungkinan besar bakal ketemu makanan enak.",
            "Hari ini bakal teringat sesuatu yang memalukan dari masa lalu.",
            "Hari ini bakal buka kulkas berkali-kali tanpa alasan.",
            "Hari ini akan berpikir: ‘Harusnya aku dari kemarin begini.’",
            "Hari ini akan pura-pura sibuk biar gak disuruh.",
            "Hari ini akan menghindari diskusi yang bikin pusing.",
            "Hari ini akan dapat notif dari orang tak terduga.",
            "Hari ini bakal nemuin meme yang mewakili hidupnya.",
            "Hari ini kemungkinan besar akan me-time dan menikmatinya.",
            "Hari ini akan nostalgia tanpa sengaja.",
            "Hari ini akan denger lagu yang pas banget sama mood-nya.",
            "Hari ini akan merasa bingung padahal gak ada masalah.",
            "Hari ini akan ngetik panjang lalu hapus semuanya.",
            "Hari ini akan menemukan solusi dari masalah yang lama.",
            "Hari ini akan kesandung pikiran sendiri.",
            "Hari ini akan kepikiran ‘kenapa dulu aku...’",
            "Hari ini akan jadi pendengar yang baik buat orang lain.",
            "Hari ini akan ngerasa ‘wah, aku kuat juga ya’.",
            "Hari ini akan liat postingan yang bikin semangat lagi.",
            "Hari ini bakal ngerasa semuanya lambat, tapi ternyata banyak yang kelar.",
            "Hari ini akan bilang ‘besok aja ah’ padahal bisa sekarang.",
            "Hari ini bakal merasa awkward tapi lucu.",
            "Hari ini akan dikasih sesuatu yang gratis.",
            "Hari ini akan gagal fokus karena mikir terlalu banyak.",
            "Hari ini akan dikagetin sama sesuatu yang ternyata biasa aja.",
            "Hari ini bakal jadi tempat curhat seseorang.",
            "Hari ini akan merasa spesial meski gak ada yang bilang.",
            "Hari ini akan bingung kenapa semua orang sibuk banget.",
            "Hari ini akan ngerasa waktu cepet banget jalan.",
            "Hari ini akan menghindari drama dan itu keputusan tepat.",
            "Hari ini akan pengen tidur siang lebih lama dari biasanya.",
            "Hari ini akan ketawa pas gak boleh ketawa.",
            "Hari ini akan lupa sesuatu penting tapi inget lagi sebelum terlambat.",
            "Hari ini bakal jadi penyelamat buat orang lain, walau kecil.",
            "Hari ini akan merasa damai tanpa alasan.",
            "Hari ini akan menemukan playlist baru yang disuka.",
            "Hari ini akan merasa hidup mulai tertata.",
            "Hari ini akan kena ‘malu-maluin’ kecil tapi bisa ditertawakan.",
            "Hari ini akan punya alasan untuk tersenyum sendiri.",
            "Hari ini bakal ngantuk pas gak bisa tidur dan melek pas bisa tidur.",
            "Hari ini akan liat angka kembar dan merasa ‘ini pertanda’.",
            "Hari ini akan bilang: ‘kayaknya ini takdir’ atas hal receh.",
            "Hari ini akan merasa pengen ngomong jujur tapi ditahan.",
            "Hari ini bakal dapat mimpi random yang bikin mikir.",
            "Hari ini akan merasa lebih dewasa dari biasanya.",
            "Hari ini akan nyadar bahwa dia makin bijak.",
            "Hari ini bakal ngelamun di tengah obrolan orang lain.",
            "Hari ini akan merasa 'aku butuh liburan' tiap 5 menit.",
            "Hari ini akan ketemu hal kecil yang bikin happy banget.",
            "Hari ini akan mencoba fokus, tapi gagal gara-gara notifikasi.",
            "Hari ini akan disapa seseorang yang udah lama gak kontak.",
            "Hari ini akan merasa lebih kuat dari sebelumnya.",
            "Hari ini bakal ngerasa ‘kenapa aku gak dari dulu kayak gini’.",
            "Hari ini akan berpikir: ‘Aku ternyata bisa juga ya.’",
            "Hari ini akan jadi inspirasi orang lain tanpa sadar.",
            "Hari ini akan nemu benda yang udah lama hilang.",
            "Hari ini akan ditanya hal yang bikin baper.",
            "Hari ini bakal ngeluarin joke receh tapi semua ketawa.",
            "Hari ini akan ngerasa semua hal terjadi pas banget.",
            "Hari ini akan membuat keputusan kecil yang berdampak besar.",
            "Hari ini akan menghindari orang, dan itu keputusan yang tepat.",
            "Hari ini akan ketemu 'kode semesta' yang nyambung banget.",
            "Hari ini akan dapet semangat baru dari hal gak terduga.",
            "Hari ini bakal lupa bawa sesuatu tapi ternyata gak penting.",
            "Hari ini akan dibuat mikir keras gara-gara pertanyaan sederhana.",
            "Hari ini bakal merhatiin langit dan mikir: ‘hidup tuh lucu ya’.",
            "Hari ini akan nemu quotes yang tepat banget buat kondisinya.",
            "Hari ini akan dikasih pilihan, dan dua-duanya oke.",
            "Hari ini akan ngalamin hal kecil yang bikin hati adem.",
            "Hari ini akan merasa pengen bilang 'makasih' ke diri sendiri.",
            "Hari ini bakal dengerin lagu lama dan keinget momen spesial.",
            "Hari ini akan jadi penyebab orang lain bahagia.",
            "Hari ini bakal ngerasa: ‘gue gak harus buru-buru.’",
            "Hari ini akan merasa cukup, meskipun sederhana.",
            "Hari ini akan dapat pelajaran dari hal random.",
            "Hari ini akan sadar... hal-hal kecil ternyata berarti banget.",
            "Hari ini akan bilang: ‘ternyata aku gak sendiri.’",
            "Hari ini akan tersenyum, meski gak tahu alasannya."
        ];

        if (!target) {
            const match = text.match(/@(\d{8,16})/);
            if (match) target = `${match[1]}@s.whatsapp.net`;
        }
        const targetJid = toCleanJid(target || senderJid);
        const targetNum = cleanNum(targetJid);
        const hasil = ramalan[Math.floor(Math.random() * ramalan.length)].replace(/@user/g, `@${targetNum}`);

        return sock.sendMessage(from, {
            text: formatGameCard('🔮', 'RAMALAN HARI INI', [
                `Untuk: @${targetNum}`,
                hasil
            ]),
            mentions: [targetJid]
        }, { quoted: msg });
    }

    // 🥷 !rob @user (Curi saldo dengan risiko denda)
    if (cmd === 'rob' || cmd === 'curi' || cmd === 'rampok') {
        const userDB = getAllUserData();
        const senderRes = await resolveRegisteredSender(sock, from, msg, userDB, { extraSender: sender });
        const targetRes = await resolveRegisteredTarget(sock, from, msg, args, userDB);
        if (senderRes.idsChanged || targetRes.idsChanged) setAllUserData(userDB);

        if (!senderRes.userKey || !senderRes.registered) {
            return sock.sendMessage(from, { text: notRegisteredCard() }, { quoted: msg });
        }
        if (!targetRes.foundRef) {
            return sock.sendMessage(from, {
                text: formatGameCard('🥷', 'CURI SALDO', [
                    'Tag atau reply target yang mau dirampok!',
                    'Contoh: `!rob @user`',
                    'Risiko gagal: denda Rp 15.000–Rp 45.000 masuk ke target.'
                ])
            }, { quoted: msg });
        }
        if (!targetRes.userKey || !targetRes.registered) {
            const label = targetRes.targetNum ? `@${targetRes.targetNum}` : `*${targetRes.displayName}*`;
            return sock.sendMessage(from, {
                text: formatGameCard('⚠️', 'BELUM TERDAFTAR', [`${label} belum terdaftar.`]),
                mentions: targetRes.targetJid ? [targetRes.targetJid] : []
            }, { quoted: msg });
        }
        if (targetRes.userKey === senderRes.userKey) {
            return sock.sendMessage(from, {
                text: formatGameCard('😅', 'TIDAK BISA', ['Masa merampok dompet sendiri?'])
            }, { quoted: msg });
        }

        const now = Date.now();
        const cdMs = 5 * 60 * 1000;
        const lastRob = robCooldownMap.get(senderRes.userKey) || 0;
        if (now - lastRob < cdMs) {
            const waitMin = Math.ceil((cdMs - (now - lastRob)) / 60000);
            return sock.sendMessage(from, {
                text: formatGameCard('⏳', 'MASIH DICARI POLISI', [`Tunggu sekitar *${waitMin} menit* lagi sebelum \`!rob\` berikutnya.`])
            }, { quoted: msg });
        }

        const actor = userDB[senderRes.userKey];
        const victim = userDB[targetRes.userKey];
        const victimSaldo = Math.max(0, Number(victim.saldo) || 0);
        if (victimSaldo < 25000) {
            return sock.sendMessage(from, {
                text: formatGameCard('🥺', 'TARGET KERE', ['Saldo target kurang dari *Rp 25.000*, jangan tega dong!'])
            }, { quoted: msg });
        }

        robCooldownMap.set(senderRes.userKey, now);
        const actorTag = `@${senderRes.senderNum || cleanNum(senderRes.userKey)}`;
        const targetTag = targetRes.targetNum ? `@${targetRes.targetNum}` : `*${targetRes.displayName}*`;
        const mentions = [senderRes.senderJid, targetRes.targetJid].filter(Boolean);

        if (Math.random() < 0.42) {
            const pct = 0.1 + Math.random() * 0.12;
            const stolen = Math.min(200000, Math.max(10000, Math.round((victimSaldo * pct) / 1000) * 1000));
            victim.saldo = Math.max(0, victimSaldo - stolen);
            actor.saldo = (Number(actor.saldo) || 0) + stolen;
            setAllUserData(userDB);
            return sock.sendMessage(from, {
                text: formatGameCard('🥷', 'RAMPOK BERHASIL!', [
                    `${actorTag} berhasil mencuri *${formatRp(stolen)}* dari ${targetTag}!`,
                    `Saldo ${actorTag}: *${formatRp(actor.saldo)}*`,
                    `Sisa saldo ${targetTag}: *${formatRp(victim.saldo)}*`
                ]),
                mentions
            }, { quoted: msg });
        } else {
            const fine = (15 + Math.floor(Math.random() * 31)) * 1000;
            const paid = Math.min(Math.max(0, Number(actor.saldo) || 0), fine);
            actor.saldo = Math.max(0, (Number(actor.saldo) || 0) - paid);
            victim.saldo = victimSaldo + paid;
            setAllUserData(userDB);
            return sock.sendMessage(from, {
                text: formatGameCard('🚨', 'TERTANGKAP BASAH!', [
                    `${actorTag} gagal merampok ${targetTag} dan kena denda *${formatRp(paid)}*!`,
                    `Uang denda otomatis masuk ke ${targetTag}.`,
                    `Sisa saldo ${actorTag}: *${formatRp(actor.saldo)}*`
                ]),
                mentions
            }, { quoted: msg });
        }
    }

    // ⚔️ !duel @user <taruhan>
    if (cmd === 'duel') {
        cleanupExpiredDuels();
        const userDB = getAllUserData();
        const senderRes = await resolveRegisteredSender(sock, from, msg, userDB, { extraSender: sender });
        const targetRes = await resolveRegisteredTarget(sock, from, msg, args, userDB);
        if (senderRes.idsChanged || targetRes.idsChanged) setAllUserData(userDB);

        if (!senderRes.userKey || !senderRes.registered) {
            return sock.sendMessage(from, { text: notRegisteredCard() }, { quoted: msg });
        }
        if (!targetRes.foundRef) {
            return sock.sendMessage(from, {
                text: formatGameCard('⚔️', 'DUEL SALDO', [
                    'Tantang teman berduel memperebutkan saldo!',
                    'Contoh: `!duel @user 50k` atau `!duel @user 25000`'
                ])
            }, { quoted: msg });
        }
        if (!targetRes.userKey || !targetRes.registered) {
            const label = targetRes.targetNum ? `@${targetRes.targetNum}` : `*${targetRes.displayName}*`;
            return sock.sendMessage(from, {
                text: formatGameCard('⚠️', 'BELUM TERDAFTAR', [`${label} belum terdaftar.`]),
                mentions: targetRes.targetJid ? [targetRes.targetJid] : []
            }, { quoted: msg });
        }
        if (targetRes.userKey === senderRes.userKey) {
            return sock.sendMessage(from, {
                text: formatGameCard('😅', 'TIDAK BISA', ['Tidak bisa duel melawan diri sendiri!'])
            }, { quoted: msg });
        }

        const bet = parseBetAmount(args);
        if (!bet || bet < 5000) {
            return sock.sendMessage(from, {
                text: formatGameCard('⚠️', 'TARUHAN TIDAK VALID', ['Minimal taruhan *Rp 5.000*. Contoh: `!duel @user 50k`'])
            }, { quoted: msg });
        }

        const challenger = userDB[senderRes.userKey];
        const opponent = userDB[targetRes.userKey];
        if ((Number(challenger.saldo) || 0) < bet) {
            return sock.sendMessage(from, {
                text: formatGameCard('💸', 'SALDO KURANG', [`Saldomu tidak cukup untuk taruhan *${formatRp(bet)}*.`])
            }, { quoted: msg });
        }
        if ((Number(opponent.saldo) || 0) < bet) {
            return sock.sendMessage(from, {
                text: formatGameCard('💸', 'SALDO LAWAN KURANG', [`Saldo lawan tidak cukup untuk taruhan *${formatRp(bet)}*.`])
            }, { quoted: msg });
        }

        const duelKey = targetRes.targetNum || targetRes.userKey;
        pendingDuels.set(duelKey, {
            from,
            bet,
            challengerKey: senderRes.userKey,
            challengerNum: senderRes.senderNum || cleanNum(senderRes.userKey),
            challengerJid: senderRes.senderJid,
            targetKey: targetRes.userKey,
            targetNum: targetRes.targetNum || cleanNum(targetRes.userKey),
            targetJid: targetRes.targetJid,
            expiresAt: Date.now() + 2 * 60 * 1000
        });

        const mentions = [senderRes.senderJid, targetRes.targetJid].filter(Boolean);
        return sock.sendMessage(from, {
            text: formatGameCard('⚔️', 'TANTANGAN DUEL SALDO', [
                `@${senderRes.senderNum} menantang @${targetRes.targetNum || cleanNum(targetRes.userKey)} duel!`,
                `Taruhan: *${formatRp(bet)}*`,
                '',
                'Balas *`terima`* untuk bertarung ⚔️',
                'Balas *`tolak`* untuk menolak (berlaku 2 menit).'
            ]),
            mentions
        }, { quoted: msg });
    }
};

const robCooldownMap = new Map();
const pendingDuels = new Map();

function cleanupExpiredDuels() {
    const now = Date.now();
    for (const [k, v] of pendingDuels.entries()) {
        if (!v || v.expiresAt <= now) pendingDuels.delete(k);
    }
}

function parseBetAmount(args = []) {
    if (!Array.isArray(args)) return null;
    for (const raw of args) {
        const s = String(raw || '').trim().toLowerCase();
        if (!s || s.startsWith('@')) continue;
        if (/^\+?62\d{7,13}$/.test(s) || /^08\d{7,12}$/.test(s)) continue;
        const m = s.match(/^(\d+(?:[.,]\d+)?)(k|rb|ribu|jt|juta|m)?$/);
        if (!m) continue;
        const num = parseFloat(m[1].replace(',', '.'));
        if (!Number.isFinite(num) || num <= 0) continue;
        const unit = m[2] || '';
        const mult = (unit === 'jt' || unit === 'juta' || unit === 'm')
            ? 1_000_000
            : ((unit === 'k' || unit === 'rb' || unit === 'ribu') ? 1_000 : 1);
        return Math.floor(num * mult);
    }
    return null;
}

export async function handleDuelResponse(sock, msg, from, sender, text) {
    cleanupExpiredDuels();
    const lower = String(text || '').trim().toLowerCase();
    if (!['terima', 'gas duel', 'tolak', 'tolak duel'].includes(lower)) return false;

    const userDB = getAllUserData();
    const senderRes = await resolveRegisteredSender(sock, from, msg, userDB, { extraSender: sender });
    const keys = [senderRes.senderNum, senderRes.userKey, cleanNum(sender)].filter(Boolean);
    let hitKey = null;
    for (const k of keys) {
        if (pendingDuels.has(k)) { hitKey = k; break; }
    }
    if (!hitKey) return false;

    const duel = pendingDuels.get(hitKey);
    if (!duel || duel.from !== from) return false;
    pendingDuels.delete(hitKey);

    const mentions = [duel.challengerJid, duel.targetJid].filter(Boolean);
    if (lower.startsWith('tolak')) {
        await sock.sendMessage(from, {
            text: formatGameCard('🏳️', 'DUEL DITOLAK', [
                `@${duel.targetNum} menolak tantangan duel dari @${duel.challengerNum}.`
            ]),
            mentions
        }, { quoted: msg });
        return true;
    }

    const p1 = userDB[duel.challengerKey];
    const p2 = userDB[duel.targetKey];
    if (!p1 || !p2) return true;
    if ((Number(p1.saldo) || 0) < duel.bet || (Number(p2.saldo) || 0) < duel.bet) {
        await sock.sendMessage(from, {
            text: formatGameCard('💸', 'DUEL DIBATALKAN', ['Salah satu pemain tidak lagi memiliki saldo cukup.'])
        }, { quoted: msg });
        return true;
    }

    const roll1 = Math.floor(Math.random() * 100) + 1;
    const roll2 = Math.floor(Math.random() * 100) + 1;
    recordQuestProgress(userDB, duel.challengerKey, 'game', 1);
    recordQuestProgress(userDB, duel.targetKey, 'game', 1);

    if (roll1 === roll2) {
        setAllUserData(userDB);
        await sock.sendMessage(from, {
            text: formatGameCard('🤝', 'DUEL IMBANG!', [
                `@${duel.challengerNum} (*${roll1}*) vs @${duel.targetNum} (*${roll2}*)`,
                'Skor seri! Taruhan dikembalikan ke masing-masing pemain.'
            ]),
            mentions
        }, { quoted: msg });
        return true;
    }

    const p1Win = roll1 > roll2;
    const winner = p1Win ? p1 : p2;
    const loser = p1Win ? p2 : p1;
    const winNum = p1Win ? duel.challengerNum : duel.targetNum;
    const loseNum = p1Win ? duel.targetNum : duel.challengerNum;

    winner.saldo = (Number(winner.saldo) || 0) + duel.bet;
    loser.saldo = Math.max(0, (Number(loser.saldo) || 0) - duel.bet);
    winner.xp = (Number(winner.xp) || 0) + 15;
    setAllUserData(userDB);

    await sock.sendMessage(from, {
        text: formatGameCard('🏆', 'HASIL DUEL SALDO', [
            `@${duel.challengerNum}: *${roll1}* pts`,
            `@${duel.targetNum}: *${roll2}* pts`,
            '',
            `Pemenang: @${winNum} (*+${formatRp(duel.bet)}* & +15 XP)`,
            `Kalah: @${loseNum} (*-${formatRp(duel.bet)}*)`,
            `Saldo @${winNum}: *${formatRp(winner.saldo)}*`
        ]),
        mentions
    }, { quoted: msg });
    return true;
}

export const whoamiCommand = async (sock, msg, from) => {
    const pick = WHOAMI_RIDDLES[Math.floor(Math.random() * WHOAMI_RIDDLES.length)];
    return sock.sendMessage(from, {
        text: formatGameCard('🤔', 'TEBAK SIAPA AKU', [
            pick.q,
            '',
            'Balas (reply) pesan ini dengan jawabanmu!',
            'Hadiah: *Rp 50.000* + *1 Skor*'
        ])
    }, { quoted: msg });
};

export const jawabWhoamiCommand = async (sock, msg, from, sender) => {
    const ctx = getContextInfo(msg);
    const quoted = ctx.quotedMessage;
    const text = getBodyText(msg).trim();
    if (!quoted || !text) return;

    const original = quoted?.extendedTextMessage?.text || quoted?.conversation || '';
    if (!original.includes('TEBAK SIAPA AKU') && !original.includes('🤔 *Siapa aku?*')) return;

    const matchRiddle = WHOAMI_RIDDLES.find(r => original.includes(r.q));
    if (!matchRiddle) return;

    const lower = text.toLowerCase();
    const benar = matchRiddle.a.some(ans => lower.includes(ans.toLowerCase()));

    const senderRaw = msg?.key?.participant || msg?.participant || sender || from;
    const userDB = getAllUserData();
    const senderAlt = msg?.key?.participantAlt || msg?.participantAlt || '';
    const userKey = (await resolveGameUserKey(sock, from, userDB, senderRaw, [senderAlt, sender], { requireRegistered: false })) || cleanNum(senderAlt) || cleanNum(senderRaw);
    if (!userDB[userKey]) userDB[userKey] = { saldo: 0, score: 0 };

    if (benar) {
        userDB[userKey].score = (Number(userDB[userKey].score) || 0) + 1;
        userDB[userKey].saldo = (Number(userDB[userKey].saldo) || 0) + 50000;
        setAllUserData(userDB);

        return sock.sendMessage(from, {
            text: formatGameCard('✅', 'JAWABAN BENAR!', [
                `Soal: ${matchRiddle.q}`,
                `Jawabanmu: *${text}*`,
                `Hadiah: *+Rp 50.000* · Skor: *${userDB[userKey].score}*`,
                `Saldo sekarang: *${formatRp(userDB[userKey].saldo)}*`
            ])
        }, { quoted: msg });
    }

    return sock.sendMessage(from, {
        text: formatGameCard('❌', 'KURANG TEPAT', [
            `Jawaban "${text}" belum pas.`,
            'Coba reply pesan soal dengan tebakan lain ya!'
        ])
    }, { quoted: msg });
};

export const tebakLagu = async (sock, msg, from, sender, cmd) => {
    const senderRaw = msg?.key?.participant || msg?.participant || sender || from;
    const jid = toCleanJid(senderRaw);
    const userNumber = cleanNum(senderRaw);
    if (!userNumber) return;

    const userDB = getAllUserData();
    const senderAlt = msg?.key?.participantAlt || msg?.participantAlt || '';
    const userKey = await resolveGameUserKey(sock, from, userDB, senderRaw, [senderAlt, sender]);

    if (cmd === 'tebaklagu') {
        if (!userKey) {
            return sock.sendMessage(from, { text: notRegisteredCard() }, { quoted: msg });
        }

        const folder = './media/audiogm';
        if (!fs.existsSync(folder)) {
            return sock.sendMessage(from, {
                text: formatGameCard('📂', 'FOLDER AUDIO KOSONG', [
                    `Folder \`${folder}\` belum tersedia di server.`
                ])
            }, { quoted: msg });
        }

        const files = fs.readdirSync(folder).filter(file => file.toLowerCase().endsWith('.mp3'));
        if (files.length < 5) {
            return sock.sendMessage(from, {
                text: formatGameCard('📂', 'LAGU KURANG', [
                    `Minimal butuh 5 file .mp3 di \`${folder}\` (saat ini: ${files.length}).`
                ])
            }, { quoted: msg });
        }

        global.tebakLaguMap[from] = {
            stage: 1,
            score: 0,
            correctCount: 0,
            shuffledSongs: shuffleArray(files),
            gameParticipants: {},
            messageId: '',
            answer: ''
        };

        await sock.sendMessage(from, {
            text: formatGameCard('🎵', 'TEBAK LAGU DIMULAI', [
                'Total lagu: *5 ronde*',
                `Hadiah pemenang: *${formatRp(200000)}*`,
                'Cara main: Balas (reply) VN dengan judul lagu.',
                'Perintah: `!cluelg` · `!skiplg` · `!stoplg`'
            ])
        }, { quoted: msg });

        return await sendNextLagu(sock, from, msg);
    }

    const ctx = getContextInfo(msg);
    const quoted = ctx.quotedMessage;
    const text = getBodyText(msg).trim();
    const game = global.tebakLaguMap[from];

    if (quoted && game && game.messageId && ctx.stanzaId === game.messageId && quoted.audioMessage) {
        if (!userKey) {
            return sock.sendMessage(from, { text: notRegisteredCard() }, { quoted: msg });
        }

        if (!game.gameParticipants[userNumber]) {
            game.gameParticipants[userNumber] = { score: 0, correctCount: 0, jid, userKey };
        }

        const normInput = normalizeAnswer(text);
        const normAns = normalizeAnswer(game.answer);
        const isCorrect = normInput.length >= 2 && (normInput === normAns || (normInput.length >= 3 && normAns.includes(normInput)));

        if (isCorrect) {
            game.gameParticipants[userNumber].score += 20;
            game.gameParticipants[userNumber].correctCount += 1;

            await sock.sendMessage(from, {
                text: formatGameCard('✅', 'JAWABAN BENAR!', [
                    `Lagu: *${game.answer}*`,
                    `Penjawab: @${userNumber}`,
                    `Poin: *+20* (Total: *${game.gameParticipants[userNumber].score}*)`
                ]),
                mentions: [jid]
            }, { quoted: msg });

            if (game.stage >= 5) return await finishGame(sock, from, msg);
            game.stage += 1;
            return await sendNextLagu(sock, from, msg);
        }

        game.gameParticipants[userNumber].score -= 10;
        return sock.sendMessage(from, {
            text: formatGameCard('❌', 'JAWABAN SALAH', [
                'Poin: *-10*',
                `Skor kamu sekarang: *${game.gameParticipants[userNumber].score}*`
            ])
        }, { quoted: msg });
    }
};

const sendNextLagu = async (sock, from, msg) => {
    const game = global.tebakLaguMap[from];
    if (!game || game.stage > 5) return;

    const folder = './media/audiogm';
    const currentFile = game.shuffledSongs[game.stage - 1];
    const filePath = path.join(folder, currentFile);
    const opusPath = path.join(folder, `${path.parse(currentFile).name}.opus`);

    let answer = path.parse(currentFile).name;
    answer = (answer.includes(' - ') ? answer.split(' - ')[1] : answer).trim().toLowerCase();

    const instruksiMsg = await sock.sendMessage(from, {
        text: formatGameCard('🎧', `TEBAK LAGU · SESI ${game.stage}/5`, [
            'Reply Voice Note di bawah ini dengan judul lagu!'
        ])
    }, { quoted: msg });

    const sendAudio = async () => {
        if (!global.tebakLaguMap[from] || global.tebakLaguMap[from] !== game) return;
        try {
            const sentMsg = await sock.sendMessage(from, {
                audio: fs.readFileSync(opusPath),
                mimetype: 'audio/ogg; codecs=opus',
                ptt: true
            }, { quoted: instruksiMsg });
            game.answer = answer;
            game.messageId = sentMsg?.key?.id || '';
        } catch (err) {
            console.error('❌ Gagal kirim audio tebaklagu:', err?.message || err);
        }
    };

    if (fs.existsSync(opusPath)) {
        await sendAudio();
        return;
    }

    execFile('ffmpeg', ['-y', '-i', filePath, '-vn', '-c:a', 'libopus', '-b:a', '64k', opusPath], async (err) => {
        if (err) {
            console.error('❌ FFMPEG ERROR:', err?.message || err);
            await sock.sendMessage(from, {
                text: formatGameCard('❌', 'GAGAL MEMPROSES LAGU', ['Coba ketik `!skiplg` untuk lanjut ke lagu berikutnya.'])
            });
            return;
        }
        await sendAudio();
    });
};

async function finishGame(sock, from, msg) {
    const game = global.tebakLaguMap[from];
    if (!game) return;
    delete global.tebakLaguMap[from];

    let winner = null;
    let highest = -Infinity;
    for (const user in (game.gameParticipants || {})) {
        const p = game.gameParticipants[user];
        if (p.correctCount > 0 && p.score > highest) {
            highest = p.score;
            winner = user;
        }
    }

    if (!winner) {
        return sock.sendMessage(from, {
            text: formatGameCard('⛔', 'TEBAK LAGU SELESAI', [
                'Tidak ada yang berhasil menjawab 😭'
            ])
        }, { quoted: msg });
    }

    const winnerInfo = game.gameParticipants[winner];
    const winnerJid = winnerInfo.jid || `${winner}@s.whatsapp.net`;
    const userDB = getAllUserData();
    const userKey = winnerInfo.userKey || (await resolveGameUserKey(sock, from, userDB, winnerJid, [winner], { requireRegistered: false })) || winner;
    if (!userDB[userKey]) userDB[userKey] = { saldo: 0 };
    userDB[userKey].saldo = (Number(userDB[userKey].saldo) || 0) + 200000;
    setAllUserData(userDB);

    return sock.sendMessage(from, {
        text: formatGameCard('🏆', 'TEBAK LAGU SELESAI', [
            `Pemenang: @${cleanNum(winnerJid)}`,
            `Skor akhir: *${winnerInfo.score}* (${winnerInfo.correctCount} benar)`,
            `Hadiah: *+${formatRp(200000)}*`,
            `Total saldo: *${formatRp(userDB[userKey].saldo)}*`
        ]),
        mentions: [winnerJid]
    }, { quoted: msg });
}

export const skipLagu = async (sock, msg, from) => {
    const game = global.tebakLaguMap[from];
    if (!game) {
        return sock.sendMessage(from, {
            text: formatGameCard('🚫', 'TIDAK ADA GAME', [
                'Tidak ada game *Tebak Lagu* yang sedang berlangsung.',
                'Mulai dengan `!tebaklagu`.'
            ])
        }, { quoted: msg });
    }

    const prevAnswer = game.answer || '-';
    game.stage += 1;

    await sock.sendMessage(from, {
        text: formatGameCard('⏭️', 'LAGU DILEWATI', [
            `Jawaban tadi: *${prevAnswer}*`,
            game.stage > 5 ? 'Menghitung pemenang...' : 'Mengirim lagu berikutnya...'
        ])
    }, { quoted: msg });

    if (game.stage > 5) return await finishGame(sock, from, msg);
    return await sendNextLagu(sock, from, msg);
};

export const clueLagu = async (sock, msg, from) => {
    const game = global.tebakLaguMap[from];
    if (!game || !game.answer) {
        return sock.sendMessage(from, {
            text: formatGameCard('🚫', 'TIDAK ADA GAME', [
                'Tidak ada lagu aktif untuk diberi clue.'
            ])
        }, { quoted: msg });
    }

    return sock.sendMessage(from, {
        text: formatGameCard('💡', 'CLUE LAGU', [
            `Petunjuk judul: *${buildClueText(game.answer)}*`
        ])
    }, { quoted: msg });
};

export const tebakGambar = async (sock, msg, from, sender, cmd) => {
    const senderRaw = msg?.key?.participant || msg?.participant || sender || from;
    const jid = toCleanJid(senderRaw);
    const userNumber = cleanNum(senderRaw);
    if (!userNumber) return;

    const userDB = getAllUserData();
    const senderAlt = msg?.key?.participantAlt || msg?.participantAlt || '';
    const userKey = await resolveGameUserKey(sock, from, userDB, senderRaw, [senderAlt, sender]);

    if (cmd === 'tebakgambar') {
        if (!userKey) {
            return sock.sendMessage(from, { text: notRegisteredCard() }, { quoted: msg });
        }

        const folder = './media/gambargm';
        if (!fs.existsSync(folder)) {
            return sock.sendMessage(from, {
                text: formatGameCard('📂', 'FOLDER GAMBAR KOSONG', [
                    `Folder \`${folder}\` belum tersedia di server.`
                ])
            }, { quoted: msg });
        }

        const files = fs.readdirSync(folder).filter(file => /\.(png|jpg|jpeg)$/i.test(file));
        if (files.length < 5) {
            return sock.sendMessage(from, {
                text: formatGameCard('📂', 'GAMBAR KURANG', [
                    `Minimal butuh 5 gambar di \`${folder}\` (saat ini: ${files.length}).`
                ])
            }, { quoted: msg });
        }

        if (global.tebakGambarMap[from]?.timer) {
            clearTimeout(global.tebakGambarMap[from].timer);
        }

        global.tebakGambarMap[from] = {
            stage: 1,
            shuffledImages: shuffleArray(files),
            gameParticipants: {},
            messageId: '',
            answer: ''
        };

        await sock.sendMessage(from, {
            text: formatGameCard('🖼️', 'TEBAK GAMBAR DIMULAI', [
                'Total gambar: *5 ronde*',
                'Waktu per gambar: *1 menit*',
                `Hadiah pemenang: *${formatRp(200000000)}*`,
                'Perintah: `!cluegm` · `!skipgm` · `!stopgm`'
            ])
        }, { quoted: msg });

        return await sendNextGambar(sock, from, msg);
    }

    const ctx = getContextInfo(msg);
    const quoted = ctx.quotedMessage;
    const text = getBodyText(msg).trim();
    const game = global.tebakGambarMap[from];

    if (quoted && game && game.messageId && ctx.stanzaId === game.messageId) {
        if (!userKey) return;

        if (!game.gameParticipants[userNumber]) {
            game.gameParticipants[userNumber] = { score: 0, correctCount: 0, jid, userKey };
        }

        if (normalizeAnswer(text) === normalizeAnswer(game.answer)) {
            clearTimeout(game.timer);
            game.gameParticipants[userNumber].score += 20;
            game.gameParticipants[userNumber].correctCount += 1;

            await sock.sendMessage(from, {
                text: formatGameCard('✅', 'JAWABAN BENAR!', [
                    `Jawaban: *${game.answer}*`,
                    `Penjawab: @${userNumber}`,
                    `Poin: *+20* (Total: *${game.gameParticipants[userNumber].score}*)`
                ]),
                mentions: [jid]
            }, { quoted: msg });

            if (game.stage >= 5) return await finishGameGambar(sock, from, msg);
            game.stage += 1;
            return await sendNextGambar(sock, from, msg);
        }

        game.gameParticipants[userNumber].score -= 10;
        return sock.sendMessage(from, {
            text: formatGameCard('❌', 'JAWABAN SALAH', [
                'Poin: *-10*',
                `Skor kamu sekarang: *${game.gameParticipants[userNumber].score}*`
            ])
        }, { quoted: msg });
    }
};

const sendNextGambar = async (sock, from, msg) => {
    const game = global.tebakGambarMap[from];
    if (!game || game.stage > 5) return;

    if (game.timer) clearTimeout(game.timer);

    const folder = './media/gambargm';
    const currentFile = game.shuffledImages[game.stage - 1];
    const filePath = path.join(folder, currentFile);
    const answer = path.parse(currentFile).name.trim().toLowerCase();

    const instruksiMsg = await sock.sendMessage(from, {
        text: formatGameCard('🖼️', `TEBAK GAMBAR · SESI ${game.stage}/5`, [
            'Waktu menjawab: *1 menit*',
            'Reply gambar di bawah dengan jawabannya!'
        ])
    }, { quoted: msg });

    const sentMsg = await sock.sendMessage(from, {
        image: fs.readFileSync(filePath),
        caption: `Tebak gambar apa ini? (Sesi ${game.stage}/5)`
    }, { quoted: instruksiMsg });

    game.answer = answer;
    game.messageId = sentMsg?.key?.id || '';

    // Timer 1 menit
    game.timer = setTimeout(async () => {
        if (!global.tebakGambarMap[from] || global.tebakGambarMap[from] !== game) return;
        await sock.sendMessage(from, {
            text: formatGameCard('⏰', 'WAKTU HABIS', [
                `Jawaban yang benar: *${game.answer}*`
            ])
        });
        game.stage += 1;
        if (game.stage > 5) return finishGameGambar(sock, from, msg);
        return sendNextGambar(sock, from, msg);
    }, 60000);
    if (typeof game.timer.unref === 'function') game.timer.unref();
};

function normalizeAnswer(text) {
    return String(text || '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .trim();
}

async function finishGameGambar(sock, from, msg) {
    const game = global.tebakGambarMap[from];
    if (!game) return;
    if (game.timer) clearTimeout(game.timer);
    delete global.tebakGambarMap[from];

    let winner = null;
    let highest = -Infinity;
    for (const user in (game.gameParticipants || {})) {
        const p = game.gameParticipants[user];
        if (p.correctCount > 0 && p.score > highest) {
            highest = p.score;
            winner = user;
        }
    }

    if (!winner) {
        return sock.sendMessage(from, {
            text: formatGameCard('⛔', 'TEBAK GAMBAR SELESAI', [
                'Tidak ada yang berhasil menjawab 😢'
            ])
        }, { quoted: msg });
    }

    const winnerInfo = game.gameParticipants[winner];
    const winnerJid = winnerInfo.jid || `${winner}@s.whatsapp.net`;
    const userDB = getAllUserData();
    const userKey = winnerInfo.userKey || (await resolveGameUserKey(sock, from, userDB, winnerJid, [winner], { requireRegistered: false })) || winner;
    if (!userDB[userKey]) userDB[userKey] = { saldo: 0 };
    userDB[userKey].saldo = (Number(userDB[userKey].saldo) || 0) + 200_000_000;
    setAllUserData(userDB);

    return sock.sendMessage(from, {
        text: formatGameCard('🏆', 'TEBAK GAMBAR SELESAI', [
            `Pemenang: @${cleanNum(winnerJid)}`,
            `Skor akhir: *${winnerInfo.score}* (${winnerInfo.correctCount} benar)`,
            `Hadiah: *+${formatRp(200_000_000)}*`,
            `Total saldo: *${formatRp(userDB[userKey].saldo)}*`
        ]),
        mentions: [winnerJid]
    }, { quoted: msg });
}

export const skipGambar = async (sock, msg, from) => {
    const game = global.tebakGambarMap[from];
    if (!game) {
        return sock.sendMessage(from, {
            text: formatGameCard('🚫', 'TIDAK ADA GAME', [
                'Tidak ada game *Tebak Gambar* yang sedang berlangsung.',
                'Mulai dengan `!tebakgambar`.'
            ])
        }, { quoted: msg });
    }

    if (game.timer) clearTimeout(game.timer);
    const prevAnswer = game.answer || '-';
    game.stage += 1;

    await sock.sendMessage(from, {
        text: formatGameCard('⏭️', 'GAMBAR DILEWATI', [
            `Jawaban tadi: *${prevAnswer}*`,
            game.stage > 5 ? 'Menghitung pemenang...' : 'Mengirim gambar berikutnya...'
        ])
    }, { quoted: msg });

    if (game.stage > 5) return await finishGameGambar(sock, from, msg);
    return await sendNextGambar(sock, from, msg);
};

export const clueGambar = async (sock, msg, from) => {
    const game = global.tebakGambarMap[from];
    if (!game || !game.answer) {
        return sock.sendMessage(from, {
            text: formatGameCard('🚫', 'TIDAK ADA GAME', [
                'Tidak ada gambar aktif untuk diberi clue.'
            ])
        }, { quoted: msg });
    }

    return sock.sendMessage(from, {
        text: formatGameCard('💡', 'CLUE GAMBAR', [
            `Petunjuk: *${buildClueText(game.answer)}*`
        ])
    }, { quoted: msg });
};

export const stoplg = async (sock, msg, from, sender) => {
    const senderRaw = msg?.key?.participant || msg?.participant || sender || from;
    const senderJid = toCleanJid(senderRaw);
    const senderNum = cleanNum(senderJid);

    if (global.tebakLaguMap[from]) {
        delete global.tebakLaguMap[from];
        return sock.sendMessage(from, {
            text: formatGameCard('⛔', 'TEBAK LAGU DIHENTIKAN', [
                `Dihentikan oleh @${senderNum}.`
            ]),
            mentions: [senderJid].filter(Boolean)
        }, { quoted: msg });
    }
    return sock.sendMessage(from, {
        text: formatGameCard('🚫', 'TIDAK ADA GAME', [
            'Tidak ada game *Tebak Lagu* yang sedang berjalan.'
        ])
    }, { quoted: msg });
};

export const stopgm = async (sock, msg, from, sender) => {
    const senderRaw = msg?.key?.participant || msg?.participant || sender || from;
    const senderJid = toCleanJid(senderRaw);
    const senderNum = cleanNum(senderJid);

    if (global.tebakGambarMap[from]) {
        if (global.tebakGambarMap[from].timer) clearTimeout(global.tebakGambarMap[from].timer);
        delete global.tebakGambarMap[from];
        return sock.sendMessage(from, {
            text: formatGameCard('⛔', 'TEBAK GAMBAR DIHENTIKAN', [
                `Dihentikan oleh @${senderNum}.`
            ]),
            mentions: [senderJid].filter(Boolean)
        }, { quoted: msg });
    }
    return sock.sendMessage(from, {
        text: formatGameCard('🚫', 'TIDAK ADA GAME', [
            'Tidak ada game *Tebak Gambar* yang sedang berjalan.'
        ])
    }, { quoted: msg });
};


export async function getRandomWaifu() {
    const res = await fetch("https://api.waifu.pics/sfw/waifu");
    const data = await res.json();
    return data.url;
}

export async function getRandomAnime() {
    const res = await fetch("https://api.jikan.moe/v4/random/anime");
    const json = await res.json();
    const anime = json.data;

    const translatedSynopsis = await translateToID(anime.synopsis);

    return {
        title: anime.title,
        image: anime.images.jpg.image_url,
        synopsis: translatedSynopsis,
        url: anime.url,
    };
}


