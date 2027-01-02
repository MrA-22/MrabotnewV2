import fs from 'fs';
import path from 'path';
import axios from 'axios';
import sharp from 'sharp';
import { getAllUserData, setAllUserData } from './userDB.js';
import { resolveTargetIdentity, isUserRegistered, appendUniqueUserIds } from '../moduls/user.js';
import { recordQuestProgress } from './dailyQuests.js';

const SCOREBOARD_PATH = './database/quiz_scores.json';
const activeChatQuizzes = new Map();

export const FLAG_POOL = Object.freeze([
    { code: 'id', emoji: '🇮🇩', display: 'Indonesia', answers: ['indonesia', 'ri'] },
    { code: 'jp', emoji: '🇯🇵', display: 'Jepang', answers: ['jepang', 'japan', 'nippon'] },
    { code: 'kr', emoji: '🇰🇷', display: 'Korea Selatan', answers: ['korea selatan', 'korsel', 'korea', 'south korea'] },
    { code: 'cn', emoji: '🇨🇳', display: 'Tiongkok / China', answers: ['china', 'cina', 'tiongkok', 'prc'] },
    { code: 'my', emoji: '🇲🇾', display: 'Malaysia', answers: ['malaysia'] },
    { code: 'sg', emoji: '🇸🇬', display: 'Singapura', answers: ['singapura', 'singapore'] },
    { code: 'th', emoji: '🇹🇭', display: 'Thailand', answers: ['thailand', 'muangthai'] },
    { code: 'vn', emoji: '🇻🇳', display: 'Vietnam', answers: ['vietnam'] },
    { code: 'ph', emoji: '🇵🇭', display: 'Filipina', answers: ['filipina', 'philippines'] },
    { code: 'in', emoji: '🇮🇳', display: 'India', answers: ['india'] },
    { code: 'sa', emoji: '🇸🇦', display: 'Arab Saudi', answers: ['arab saudi', 'saudi arabia', 'arab', 'saudi'] },
    { code: 'ae', emoji: '🇦🇪', display: 'Uni Emirat Arab', answers: ['uni emirat arab', 'uea', 'uae', 'emirates'] },
    { code: 'tr', emoji: '🇹🇷', display: 'Turki', answers: ['turki', 'turkey', 'turkiye'] },
    { code: 'eg', emoji: '🇪🇬', display: 'Mesir', answers: ['mesir', 'egypt'] },
    { code: 'us', emoji: '🇺🇸', display: 'Amerika Serikat', answers: ['amerika serikat', 'amerika', 'as', 'usa', 'united states'] },
    { code: 'ca', emoji: '🇨🇦', display: 'Kanada', answers: ['kanada', 'canada'] },
    { code: 'br', emoji: '🇧🇷', display: 'Brasil', answers: ['brasil', 'brazil'] },
    { code: 'ar', emoji: '🇦🇷', display: 'Argentina', answers: ['argentina'] },
    { code: 'mx', emoji: '🇲🇽', display: 'Meksiko', answers: ['meksiko', 'mexico'] },
    { code: 'gb', emoji: '🇬🇧', display: 'Inggris / Britania Raya', answers: ['inggris', 'uk', 'united kingdom', 'britania raya', 'britania'] },
    { code: 'fr', emoji: '🇫🇷', display: 'Prancis', answers: ['prancis', 'perancis', 'france'] },
    { code: 'de', emoji: '🇩🇪', display: 'Jerman', answers: ['jerman', 'germany'] },
    { code: 'it', emoji: '🇮🇹', display: 'Italia', answers: ['italia', 'italy'] },
    { code: 'es', emoji: '🇪🇸', display: 'Spanyol', answers: ['spanyol', 'spain'] },
    { code: 'pt', emoji: '🇵🇹', display: 'Portugal', answers: ['portugal'] },
    { code: 'nl', emoji: '🇳🇱', display: 'Belanda', answers: ['belanda', 'netherlands', 'holland'] },
    { code: 'ch', emoji: '🇨🇭', display: 'Swiss', answers: ['swiss', 'switzerland'] },
    { code: 'se', emoji: '🇸🇪', display: 'Swedia', answers: ['swedia', 'sweden'] },
    { code: 'no', emoji: '🇳🇴', display: 'Norwegia', answers: ['norwegia', 'norway'] },
    { code: 'ru', emoji: '🇷🇺', display: 'Rusia', answers: ['rusia', 'russia'] },
    { code: 'ua', emoji: '🇺🇦', display: 'Ukraina', answers: ['ukraina', 'ukraine'] },
    { code: 'au', emoji: '🇦🇺', display: 'Australia', answers: ['australia'] },
    { code: 'nz', emoji: '🇳🇿', display: 'Selandia Baru', answers: ['selandia baru', 'new zealand'] },
    { code: 'ps', emoji: '🇵🇸', display: 'Palestina', answers: ['palestina', 'palestine'] },
    { code: 'qa', emoji: '🇶🇦', display: 'Qatar', answers: ['qatar'] },
    { code: 'ma', emoji: '🇲🇦', display: 'Maroko', answers: ['maroko', 'morocco'] },
    { code: 'za', emoji: '🇿🇦', display: 'Afrika Selatan', answers: ['afrika selatan', 'south africa'] },
    { code: 'pl', emoji: '🇵🇱', display: 'Polandia', answers: ['polandia', 'poland'] },
    { code: 'gr', emoji: '🇬🇷', display: 'Yunani', answers: ['yunani', 'greece'] },
    { code: 'be', emoji: '🇧🇪', display: 'Belgia', answers: ['belgia', 'belgium'] }
]);

function readScoreStore() {
    try {
        if (!fs.existsSync(SCOREBOARD_PATH)) return { chats: {}, global: {} };
        const parsed = JSON.parse(fs.readFileSync(SCOREBOARD_PATH, 'utf8') || '{}');
        return {
            chats: parsed.chats && typeof parsed.chats === 'object' ? parsed.chats : {},
            global: parsed.global && typeof parsed.global === 'object' ? parsed.global : {}
        };
    } catch {
        return { chats: {}, global: {} };
    }
}

function writeScoreStore(store) {
    try {
        const dir = path.dirname(SCOREBOARD_PATH);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const tmp = `${SCOREBOARD_PATH}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
        fs.renameSync(tmp, SCOREBOARD_PATH);
    } catch (err) {
        console.error('❌ Gagal simpan quiz scoreboard:', err?.message || err);
    }
}

export function recordQuizScore({ chatId = '', playerKey = '', playerName = 'Pemain', points = 10, wins = 1, mode = 'quiz' }) {
    if (!playerKey) return;
    const store = readScoreStore();
    const safeName = String(playerName || 'Pemain').trim().slice(0, 32) || 'Pemain';

    const updateBucket = (bucket) => {
        if (!bucket[playerKey]) {
            bucket[playerKey] = { key: playerKey, name: safeName, points: 0, correct: 0, games: {} };
        }
        bucket[playerKey].name = safeName;
        bucket[playerKey].points += Math.max(0, Number(points) || 0);
        bucket[playerKey].correct += Math.max(0, Number(wins) || 0);
        bucket[playerKey].games[mode] = (bucket[playerKey].games[mode] || 0) + Math.max(0, Number(wins) || 0);
        bucket[playerKey].updatedAt = Date.now();
    };

    updateBucket(store.global);
    if (chatId) {
        if (!store.chats[chatId]) store.chats[chatId] = {};
        updateBucket(store.chats[chatId]);
    }
    writeScoreStore(store);
}

export function formatSessionScoreboard(session, title = 'PAPAN SKOR OTOMATIS') {
    const rows = Object.values(session?.scores || {})
        .sort((a, b) => (b.points - a.points) || (b.correct - a.correct))
        .slice(0, 10);
    if (rows.length === 0) {
        return `🏆 *${title}*\n> Belum ada pemain yang mencetak skor di sesi ini.`;
    }
    const medals = ['🥇', '🥈', '🥉'];
    const lines = rows.map((r, idx) => {
        const badge = medals[idx] || `\`#${idx + 1}\``;
        return `> ${badge} *${r.name}* — *${r.points} poin* (${r.correct} benar · +Rp ${Number(r.saldoWon || 0).toLocaleString('id-ID')})`;
    });
    return `🏆 *${title}*\n${lines.join('\n')}`;
}

export function formatPersistentScoreboard(chatId = '') {
    const store = readScoreStore();
    const chatRows = chatId && store.chats[chatId]
        ? Object.values(store.chats[chatId]).sort((a, b) => b.points - a.points).slice(0, 5)
        : [];
    const globalRows = Object.values(store.global || {})
        .sort((a, b) => b.points - a.points)
        .slice(0, 5);

    const fmt = (rows) => rows.map((r, idx) => {
        const medal = ['🥇', '🥈', '🥉'][idx] || `\`#${idx + 1}\``;
        return `> ${medal} *${r.name}* — *${r.points} pts* (${r.correct} benar)`;
    });

    const parts = [`🏆 *PAPAN SKOR KUIS OTOMATIS*`];
    if (chatRows.length) {
        parts.push(`*Skor Chat Ini*`, ...fmt(chatRows), `>`);
    }
    if (globalRows.length) {
        parts.push(`*Top Global Stevia*`, ...fmt(globalRows));
    } else if (!chatRows.length) {
        parts.push(`> Belum ada skor kuis tercatat. Mulai dengan \`.tebakbendera\` atau \`.math\`!`);
    }
    parts.push(`>`, `> Main: \`.tebakbendera\` · \`.math\` · \`.susunkata\``);
    return parts.join('\n');
}

function generateMathProblem(levelArg = 'sedang') {
    const lv = ['mudah', 'easy'].includes(levelArg) ? 'mudah' : (['sulit', 'hard'].includes(levelArg) ? 'sulit' : 'sedang');
    const r = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

    if (lv === 'mudah') {
        const op = ['+', '-'][r(0, 1)];
        const a = r(12, 95);
        const b = op === '+' ? r(10, 85) : r(5, a - 1);
        const ans = op === '+' ? a + b : a - b;
        return { question: `${a} ${op} ${b} = ?`, answer: ans, reward: 12_000, xp: 8, levelLabel: 'Mudah' };
    }

    if (lv === 'sulit') {
        const kind = r(0, 2);
        if (kind === 0) {
            const a = r(12, 28);
            const b = r(6, 15);
            const c = r(15, 70);
            return { question: `(${a} × ${b}) + ${c} = ?`, answer: a * b + c, reward: 25_000, xp: 15, levelLabel: 'Sulit' };
        }
        if (kind === 1) {
            const x = r(8, 22);
            const offset = r(12, 65);
            return { question: `${x}² - ${offset} = ?`, answer: x * x - offset, reward: 25_000, xp: 15, levelLabel: 'Sulit' };
        }
        const div = r(4, 14);
        const quot = r(11, 29);
        const add = r(10, 45);
        return { question: `(${div * quot} ÷ ${div}) + ${add} = ?`, answer: quot + add, reward: 22_000, xp: 14, levelLabel: 'Sulit' };
    }

    const kind = r(0, 2);
    if (kind === 0) {
        const a = r(7, 24);
        const b = r(4, 16);
        return { question: `${a} × ${b} = ?`, answer: a * b, reward: 16_000, xp: 10, levelLabel: 'Sedang' };
    }
    if (kind === 1) {
        const a = r(6, 15);
        const b = r(4, 12);
        const c = r(5, 35);
        return { question: `${a} × ${b} + ${c} = ?`, answer: a * b + c, reward: 18_000, xp: 12, levelLabel: 'Sedang' };
    }
    const div = r(3, 12);
    const quot = r(6, 25);
    return { question: `${div * quot} ÷ ${div} = ?`, answer: quot, reward: 15_000, xp: 10, levelLabel: 'Sedang' };
}

function escapeXml(str = '') {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

async function buildFlagQuizCard(flag, round, totalRounds) {
    let flagImg = null;
    try {
        const res = await axios.get(`https://flagcdn.com/w640/${flag.code}.png`, {
            responseType: 'arraybuffer',
            timeout: 3500
        });
        if (res.data && res.data.byteLength > 200) {
            flagImg = await sharp(Buffer.from(res.data))
                .resize(440, 270, { fit: 'contain', background: { r: 22, g: 24, b: 26, alpha: 0 } })
                .png()
                .toBuffer();
        }
    } catch {}

    if (!flagImg) return null;

    const svg = `
<svg width="640" height="420" xmlns="http://www.w3.org/2000/svg">
  <rect width="640" height="420" rx="28" fill="#16181A"/>
  <rect x="16" y="16" width="608" height="388" rx="22" fill="#202428" stroke="#2E3339" stroke-width="2"/>
  <text x="40" y="60" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="700" fill="#5EEAD4">TEBAK BENDERA · RONDE ${round}/${totalRounds}</text>
  <text x="600" y="60" text-anchor="end" font-family="DejaVu Sans Mono, monospace" font-size="16" fill="#A1A1AA">STEVIA QUIZ</text>
  <text x="320" y="382" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" fill="#D4D4D8">Balas langsung nama negaranya tanpa awalan titik/tanda seru!</text>
</svg>`;
    return await sharp(Buffer.from(svg))
        .composite([{ input: flagImg, top: 82, left: 100 }])
        .png({ compressionLevel: 8 })
        .toBuffer();
}

function getCleanNum(jid = '') {
    return String(jid || '').replace(/@.*/g, '').replace(/:\d+$/, '').replace(/\D/g, '');
}

function normalizeFlagAnswer(text = '') {
    return String(text || '')
        .toLowerCase()
        .replace(/[^a-z\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

async function sendCurrentQuizRound(sock, from, session) {
    if (session.timer) {
        clearTimeout(session.timer);
        session.timer = null;
    }

    const total = session.totalRounds;
    const round = session.round;

    if (session.type === 'bendera') {
        const flag = session.items[round - 1];
        session.currentAnswer = flag;
        const cardBuf = await buildFlagQuizCard(flag, round, total);
        const caption = [
            `🏳️ *TEBAK BENDERA · RONDE ${round}/${total}*`,
            ...(cardBuf ? [] : [`> Bendera: *${flag.emoji}*`]),
            `> Hadiah ronde ini: *+Rp ${Number(session.rewardPerRound).toLocaleString('id-ID')}* (+10 XP)`,
            `> Waktu: *45 detik* · Ketik nama negara langsung!`,
            `> Bantuan: \`.skipkuis\` · Hentikan: \`.stopkuis\``
        ].join('\n');

        if (cardBuf) {
            await sock.sendMessage(from, { image: cardBuf, caption });
        } else {
            await sock.sendMessage(from, { text: caption });
        }
    } else if (session.type === 'math') {
        const prob = generateMathProblem(session.level);
        session.currentAnswer = prob;
        await sock.sendMessage(from, {
            text: [
                `🧮 *KUIS MATEMATIKA · RONDE ${round}/${total}*`,
                `> Level: *${prob.levelLabel}*`,
                `> Soal: *\`${prob.question}\`*`,
                `> Hadiah: *+Rp ${Number(prob.reward).toLocaleString('id-ID')}* (+${prob.xp} XP)`,
                `> Waktu: *35 detik* · Balas angkanya langsung!`
            ].join('\n')
        });
    }

    const timeoutMs = session.type === 'math' ? 35_000 : 45_000;
    session.timer = setTimeout(async () => {
        const live = activeChatQuizzes.get(from);
        if (!live || live !== session || live.round !== round) return;
        const ansLabel = session.type === 'bendera'
            ? `${session.currentAnswer.emoji} *${session.currentAnswer.display}*`
            : `*${session.currentAnswer.answer}*`;

        await sock.sendMessage(from, {
            text: `⏰ *WAKTU HABIS (Ronde ${round}/${total})*\n> Jawaban yang benar: ${ansLabel}`
        }).catch(() => {});

        if (session.round >= session.totalRounds) {
            await finishQuizMatch(sock, from, session);
        } else {
            session.round += 1;
            await sendCurrentQuizRound(sock, from, session);
        }
    }, timeoutMs);
    if (typeof session.timer.unref === 'function') session.timer.unref();
}

async function finishQuizMatch(sock, from, session) {
    if (session.timer) {
        clearTimeout(session.timer);
        session.timer = null;
    }
    activeChatQuizzes.delete(from);

    const ranked = Object.values(session.scores || {}).sort((a, b) => (b.points - a.points) || (b.correct - a.correct));
    let championBonusLine = '';
    if (ranked.length > 0 && ranked[0].userKey) {
        const champ = ranked[0];
        const bonusSaldo = 25_000;
        const userDB = getAllUserData();
        if (userDB[champ.userKey]) {
            userDB[champ.userKey].saldo = (Number(userDB[champ.userKey].saldo) || 0) + bonusSaldo;
            setAllUserData(userDB);
        }
        champ.saldoWon = (Number(champ.saldoWon) || 0) + bonusSaldo;
        championBonusLine = `\n> 👑 Juara 1 *${champ.name}* dapat bonus ekstra *+Rp ${bonusSaldo.toLocaleString('id-ID')}*!`;
    }

    const boardText = formatSessionScoreboard(session, 'HASIL AKHIR & PAPAN SKOR');
    await sock.sendMessage(from, {
        text: `${boardText}${championBonusLine}\n>\n> Lihat klasemen sepanjang masa: \`.skorkuis\``
    }).catch(() => {});
}

export async function handleQuickQuizCommand({ sock, msg, from, cmd, args = [], senderName = '' }) {
    const reply = (body) => sock.sendMessage(from, { text: body }, { quoted: msg });

    if (['kuis', 'quiz'].includes(cmd)) {
        return reply([
            `🎯 *KUIS CEPAT BERHADIAH SALDO*`,
            `> \`.tebakbendera\` — Tebak bendera negara (5 ronde + papan skor)`,
            `> \`.math [mudah|sedang|sulit]\` — Hitung cepat berhadiah saldo`,
            `> \`.susunkata\` — Susun kata acak 10 ronde`,
            `> \`.tebaklagu\` · \`.tebakgambar\` · \`.fam100\``,
            `> \`.skorkuis\` — Lihat papan skor otomatis`,
            `>`,
            `> Saat kuis berlangsung: \`.skipkuis\` atau \`.stopkuis\``
        ].join('\n'));
    }

    if (['skorkuis', 'quizrank', 'skorquiz'].includes(cmd)) {
        return reply(formatPersistentScoreboard(from));
    }

    if (['stopkuis', 'stopquiz'].includes(cmd)) {
        const sess = activeChatQuizzes.get(from);
        if (!sess) {
            return reply('ℹ️ Tidak ada kuis `.tebakbendera` atau `.math` yang sedang berjalan di chat ini.');
        }
        await finishQuizMatch(sock, from, sess);
        return true;
    }

    if (['skipkuis', 'skipquiz'].includes(cmd)) {
        const sess = activeChatQuizzes.get(from);
        if (!sess) {
            return reply('ℹ️ Tidak ada kuis aktif untuk dilewati.');
        }
        const ansLabel = sess.type === 'bendera'
            ? `${sess.currentAnswer.emoji} *${sess.currentAnswer.display}*`
            : `*${sess.currentAnswer.answer}*`;
        await reply(`⏭️ Ronde dilewati. Jawaban: ${ansLabel}`);
        if (sess.round >= sess.totalRounds) {
            await finishQuizMatch(sock, from, sess);
        } else {
            sess.round += 1;
            await sendCurrentQuizRound(sock, from, sess);
        }
        return true;
    }

    if (['tebakbendera', 'bendera', 'flag'].includes(cmd)) {
        if (activeChatQuizzes.has(from)) {
            return reply('⏳ Masih ada kuis yang berjalan di chat ini. Jawab dulu atau ketik `.stopkuis` untuk menghentikan.');
        }
        const shuffled = [...FLAG_POOL].sort(() => Math.random() - 0.5).slice(0, 5);
        const sess = {
            type: 'bendera',
            round: 1,
            totalRounds: 5,
            items: shuffled,
            rewardPerRound: 15_000,
            scores: {},
            timer: null
        };
        activeChatQuizzes.set(from, sess);
        await sendCurrentQuizRound(sock, from, sess);
        return true;
    }

    if (['math', 'matematika', 'hitung'].includes(cmd)) {
        if (activeChatQuizzes.has(from)) {
            return reply('⏳ Masih ada kuis yang berjalan di chat ini. Jawab dulu atau ketik `.stopkuis` untuk menghentikan.');
        }
        const rawLv = String(args[0] || 'sedang').toLowerCase();
        const level = ['mudah', 'easy'].includes(rawLv) ? 'mudah' : (['sulit', 'hard'].includes(rawLv) ? 'sulit' : 'sedang');
        const sess = {
            type: 'math',
            level,
            round: 1,
            totalRounds: 5,
            scores: {},
            timer: null
        };
        activeChatQuizzes.set(from, sess);
        await sendCurrentQuizRound(sock, from, sess);
        return true;
    }

    return false;
}

export async function handleQuickQuizAnswer({ sock, msg, from, text = '', senderName = '' }) {
    const sess = activeChatQuizzes.get(from);
    if (!sess || !sess.currentAnswer) return false;
    const raw = String(text || '').trim();
    if (!raw || /^[!.\/#]/.test(raw)) return false;

    let isCorrect = false;
    let rewardSaldo = 15_000;
    let rewardXp = 10;
    let pts = 10;
    let answerDisplay = '';

    if (sess.type === 'bendera') {
        const cleanAns = normalizeFlagAnswer(raw);
        if (!cleanAns) return false;
        isCorrect = sess.currentAnswer.answers.some((a) => cleanAns === a);
        rewardSaldo = sess.rewardPerRound || 15_000;
        rewardXp = 10;
        pts = 15;
        answerDisplay = `${sess.currentAnswer.emoji} *${sess.currentAnswer.display}*`;
    } else if (sess.type === 'math') {
        if (!/^-?\d+$/.test(raw.replace(/\s+/g, ''))) return false;
        const num = Number(raw.replace(/\s+/g, ''));
        isCorrect = Number.isFinite(num) && num === sess.currentAnswer.answer;
        rewardSaldo = sess.currentAnswer.reward || 16_000;
        rewardXp = sess.currentAnswer.xp || 10;
        pts = sess.level === 'sulit' ? 20 : (sess.level === 'mudah' ? 10 : 15);
        answerDisplay = `*${sess.currentAnswer.answer}*`;
    }

    if (!isCorrect) return false;

    if (sess.timer) {
        clearTimeout(sess.timer);
        sess.timer = null;
    }

    const senderRaw = msg?.key?.participant || msg?.participant || msg?.key?.remoteJid || from;
    const senderAlt = msg?.key?.participantAlt || msg?.participantAlt || '';
    const userDB = getAllUserData();
    const resolved = await resolveTargetIdentity(sock, from, senderRaw, userDB, { extraAltIds: [senderAlt].filter(Boolean) });
    const playerKey = resolved?.userKey || getCleanNum(senderAlt) || getCleanNum(senderRaw);
    const displayPlayer = (playerKey && userDB[playerKey]?.name)
        || senderName
        || msg?.pushName
        || `+${getCleanNum(senderRaw).slice(-4)}`;

    if (playerKey && userDB[playerKey] && isUserRegistered(userDB[playerKey])) {
        appendUniqueUserIds(userDB[playerKey], senderRaw, senderAlt, ...(resolved?.ids || []));
        userDB[playerKey].saldo = (Number(userDB[playerKey].saldo) || 0) + rewardSaldo;
        userDB[playerKey].xp = (Number(userDB[playerKey].xp) || 0) + rewardXp;
        recordQuestProgress(userDB, playerKey, 'game', 1);
        setAllUserData(userDB);
    }

    if (!sess.scores[playerKey || displayPlayer]) {
        sess.scores[playerKey || displayPlayer] = {
            userKey: playerKey && userDB[playerKey] ? playerKey : '',
            name: displayPlayer,
            points: 0,
            correct: 0,
            saldoWon: 0
        };
    }
    const entry = sess.scores[playerKey || displayPlayer];
    entry.name = displayPlayer;
    entry.points += pts;
    entry.correct += 1;
    entry.saldoWon += rewardSaldo;

    recordQuizScore({
        chatId: from,
        playerKey: playerKey || displayPlayer,
        playerName: displayPlayer,
        points: pts,
        wins: 1,
        mode: sess.type
    });

    const miniBoard = formatSessionScoreboard(sess, `SKOR SEMENTARA (${sess.round}/${sess.totalRounds})`);
    await sock.sendMessage(from, {
        text: [
            `✅ *BENAR!* ${displayPlayer} menjawab ${answerDisplay}`,
            `> Hadiah: *+Rp ${rewardSaldo.toLocaleString('id-ID')}* · *+${rewardXp} XP* · *+${pts} poin*`,
            `>`,
            miniBoard
        ].join('\n')
    }, { quoted: msg });

    if (sess.round >= sess.totalRounds) {
        await finishQuizMatch(sock, from, sess);
    } else {
        sess.round += 1;
        await sendCurrentQuizRound(sock, from, sess);
    }
    return true;
}
