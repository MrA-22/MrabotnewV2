import axios from 'axios';
import dotenv from 'dotenv';
dotenv.config();
import mime from 'mime-types';
import fs from 'fs';
import path from 'path';
import yts from 'yt-search';
import { execFile } from 'child_process';
import { getSenderRawId, resolveToMainId } from '../moduls/user.js';
import { areJidsSameUser, downloadMediaMessage } from '@whiskeysockets/baileys';
import { isOwner } from './user.js';
import {
    askLocalAI,
    resetLocalAIChat,
    searchImagesKeyless,
    fetchWeatherKeyless,
    isLocalAIBusy,
    isLocalAIOnline,
    getOllamaConfig
} from '../lib/localAI.js';
import { synthesizeVoiceNoteOpus, getTtsStatusLabel } from '../lib/tts.js';
import { transcribeVoiceNote, getSttStatus } from '../lib/stt.js';

const AI_CONFIG_FILE = path.join('./database/aichat_config.json');
const NIMBRUNG_COOLDOWN_MS = 120_000; // 2 menit antar nimbrung otomatis di grup
const NIMBRUNG_MIN_MESSAGES = 6;      // minimal 6 pesan non-command sebelum nimbrung lagi
const DIRECT_GROUP_COOLDOWN_MS = 4_000;
const DM_SEND_COOLDOWN_MS = 30_000;

const groupContextMap = new Map();
const groupNimbrungState = new Map();
const dmSendCooldownMap = new Map();

function loadAiChatConfig() {
    try {
        if (!fs.existsSync(AI_CONFIG_FILE)) return {};
        const parsed = JSON.parse(fs.readFileSync(AI_CONFIG_FILE, 'utf8'));
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

function saveAiChatConfig(cfg) {
    try {
        if (!fs.existsSync('./database')) fs.mkdirSync('./database', { recursive: true });
        fs.writeFileSync(AI_CONFIG_FILE, JSON.stringify(cfg, null, 2));
    } catch {}
}

function getChatAiPrefs(from) {
    const cfg = loadAiChatConfig();
    const entry = cfg[from] || {};
    const mode = ['chat', 'vn', 'auto'].includes(entry.replyMode) ? entry.replyMode : 'auto';
    const rawSid = Number(entry.speakerId);
    const speakerId = Number.isFinite(rawSid) ? Math.max(0, Math.min(9, Math.round(rawSid))) : null;
    const rawSpeed = Number(entry.speechSpeed);
    const speechSpeed = Number.isFinite(rawSpeed) ? Math.max(0.5, Math.min(2.0, rawSpeed)) : null;
    return {
        autoReply: entry.autoReply !== false,   // default ON (PC & reply/mention di grup)
        nimbrung: entry.nimbrung !== false,     // default ON (nimbrung di grup)
        replyMode: mode,                        // 'auto' (bebas chat/vn) | 'chat' | 'vn'
        speakerId,                              // null = pakai default SUPERTONIC_SID (4)
        speechSpeed                             // null = pakai default SUPERTONIC_SPEED (1.0)
    };
}

function updateChatAiPrefs(from, patch) {
    const cfg = loadAiChatConfig();
    cfg[from] = { ...(cfg[from] || {}), ...patch };
    saveAiChatConfig(cfg);
    return getChatAiPrefs(from);
}

function normalizePhoneDigits(raw = '') {
    let digits = String(raw || '').replace(/[^0-9]/g, '');
    if (!digits) return '';
    if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
    else if (digits.startsWith('8')) digits = `62${digits}`;
    if (digits.length < 8 || digits.length > 15) return '';
    return digits;
}

function formatPrettyPhone(digits = '') {
    if (digits.startsWith('62') && digits.length >= 10) {
        const rest = digits.slice(2);
        return `+62 ${rest.slice(0, 3)}-${rest.slice(3, 7)}${rest.slice(7) ? '-' + rest.slice(7) : ''}`;
    }
    return `+${digits}`;
}

export function parseSendDmCommand(prompt = '', mentionedJids = []) {
    const clean = String(prompt || '').trim();
    if (!clean) return null;

    const cleanBodyPrefix = (raw = '') => String(raw || '')
        .replace(/^[,;:\-\s]+/, '')
        .replace(/^(?:dengan\s+)?(?:isi(?:\s+(?:pesan|chat|teks|text))?|pesan(?:nya)?|chat(?:nya)?|teks(?:nya)?|text|bilang(?:in)?|yaitu)\s*[:=\-]?\s*/i, '')
        .replace(/^["']|["']$/g, '')
        .trim();

    // 1. Mentioned @user: "kirim pesan pribadi ke @user isi pesan halo" / "chat pribadi @user isi chat halo"
    if (Array.isArray(mentionedJids) && mentionedJids.length > 0) {
        const mentionIntentRegex = /(?:tolong\s+)?(?:kirim(?:kan)?(?:\s+(?:pesan|chat)(?:\s+pribadi)?)?|chat(?:\s+pribadi)?|pc|dm|wa)\s+(?:(?:ke|untuk)\s+)?@\S+\s*([\s\S]+)$/i;
        const mTag = clean.match(mentionIntentRegex);
        if (mTag) {
            const message = cleanBodyPrefix(mTag[1]);
            if (message) {
                return { targetDigits: '', targetJid: mentionedJids[0], message };
            }
        }
    }

    // 2. Flexible intent before phone number (ignoring @mentions):
    // e.g. "kirim pesan pribadi ke nomor 0813... isi pesan ...",
    //      "chat pribadi 0813... isi chat ...",
    //      "chat pribadi nomor ini 0813... isi pesan ...",
    //      "pc ke 0813...: halo"
    const hasSendAction = /\b(?:kirim(?:kan)?|chat|wa|pc|dm|bilang(?:in)?|sampaikan|sampein)\b/i.test(clean);
    if (hasSendAction) {
        const numMatch = clean.match(/(?:^|[\s:,(])(\+?(?:62|08|8)[0-9\s\-]{6,17}[0-9])(?=$|[\s:,.)])/);
        if (numMatch && typeof numMatch.index === 'number') {
            const numStart = numMatch.index + (numMatch[0].length - numMatch[1].length);
            const beforeNum = clean.slice(0, numStart).trim();
            const afterNum = clean.slice(numStart + numMatch[1].length).trim();
            const digits = normalizePhoneDigits(numMatch[1]);

            if (digits && /\b(?:kirim(?:kan)?|chat|wa|pc|dm|bilang(?:in)?|sampaikan|sampein)\b/i.test(beforeNum)) {
                const body = cleanBodyPrefix(afterNum);
                if (body) {
                    return { targetDigits: digits, targetJid: `${digits}@s.whatsapp.net`, message: body };
                }
            }
        }
    }

    // 3. Alternative order: "kirim pesan hai ganteng ke nomor 081344195326"
    const altOrderRegex = /(?:tolong\s+)?(?:kirim(?:kan)?(?:\s+(?:pesan|chat)(?:\s+pribadi)?)?|chat|pc|dm)\s+(?:isi(?:\s+(?:pesan|chat))?\s+)?["']?([\s\S]+?)["']?\s+(?:ke|untuk)\s+(?:nomor|no\.?|wa)(?:\s+ini)?\s*(\+?[0-9][0-9\s\-]{7,18}[0-9])\s*$/i;
    const mAlt = clean.match(altOrderRegex);
    if (mAlt) {
        const digits = normalizePhoneDigits(mAlt[2]);
        const message = cleanBodyPrefix(mAlt[1]);
        if (digits && message) {
            return { targetDigits: digits, targetJid: `${digits}@s.whatsapp.net`, message };
        }
    }

    return null;
}

async function resolveTargetWhatsAppJid(sock, rawTargetJid, digits) {
    // Resolve @lid mention to real @s.whatsapp.net when possible
    if (rawTargetJid && rawTargetJid.endsWith('@lid')) {
        if (sock?.signalRepository?.lidMapping?.getPNForLID) {
            try {
                const pn = await sock.signalRepository.lidMapping.getPNForLID(rawTargetJid);
                if (pn && !pn.endsWith('@lid')) return pn;
            } catch {}
        }
        return rawTargetJid;
    }

    const fallbackJid = digits ? `${digits}@s.whatsapp.net` : rawTargetJid;
    if (digits && typeof sock?.onWhatsApp === 'function') {
        try {
            const check = await sock.onWhatsApp(digits);
            const first = Array.isArray(check) ? check[0] : null;
            if (first) {
                if (first.exists === false) {
                    const err = new Error(`Nomor *${formatPrettyPhone(digits)}* tidak terdaftar di WhatsApp.`);
                    err.code = 'NOT_ON_WHATSAPP';
                    throw err;
                }
                if (first.jid) return first.jid;
            }
        } catch (err) {
            if (err.code === 'NOT_ON_WHATSAPP') throw err;
        }
    }
    return fallbackJid;
}

async function executeSendDm({ sock, msg, from, intent }) {
    const senderJid = msg?.key?.participant || msg?.key?.remoteJid || '';
    const senderAlt = msg?.key?.participantAlt || '';
    const ownerSender = isOwner(senderJid, senderAlt);

    if (!ownerSender) {
        const senderKey = String(senderJid).split('@')[0].split(':')[0];
        const last = dmSendCooldownMap.get(senderKey) || 0;
        const remain = Math.ceil((DM_SEND_COOLDOWN_MS - (Date.now() - last)) / 1000);
        if (remain > 0) {
            await sock.sendMessage(from, {
                text: `⏳ Tunggu *${remain} detik* sebelum mengirim pesan pribadi lagi lewat *Stevia*.`
            }, { quoted: msg });
            return true;
        }
        dmSendCooldownMap.set(senderKey, Date.now());
    }

    const textToSend = String(intent.message || '').trim().slice(0, 1000);
    if (!textToSend) return false;

    const targetJid = await resolveTargetWhatsAppJid(sock, intent.targetJid, intent.targetDigits);
    const botJid = sock?.user?.id;
    const botLid = sock?.user?.lid;
    if ((botJid && areJidsSameUser(targetJid, botJid)) || (botLid && areJidsSameUser(targetJid, botLid))) {
        await sock.sendMessage(from, {
            text: '❌ Tidak bisa mengirim pesan ke nomor bot sendiri.'
        }, { quoted: msg });
        return true;
    }

    await sock.sendMessage(targetJid, { text: textToSend });

    const label = intent.targetDigits
        ? formatPrettyPhone(intent.targetDigits)
        : `@${String(targetJid).split('@')[0].split(':')[0]}`;

    await sock.sendMessage(from, {
        text: `╭──📩 *PESAN TERKIRIM* ──⬣
│ 🎯 Tujuan : ${label}
│ 💬 Isi    : ${textToSend}
╰⬣`,
        ...(intent.targetDigits ? {} : { mentions: [targetJid] })
    }, { quoted: msg });

    return true;
}

const dataPath = path.join('./database/gambar.json');
const blacklistPath = path.join('./database/Blacklist.json');

function runPython(scriptPath, args = []) {
    return new Promise((resolve, reject) => {
        const bin = process.platform === 'win32' ? 'python' : 'python3';
        execFile(bin, [scriptPath, ...args], { cwd: process.cwd(), timeout: 120_000 }, (error, stdout, stderr) => {
            if (error) {
                return reject(new Error(stderr || error.message));
            }
            resolve({ stdout, stderr });
        });
    });
}

function isInstagramUrl(url = '') {
    return /instagram\.com|cdninstagram\.com/i.test(url);
}

if (!fs.existsSync('./database')) {
    fs.mkdirSync('./database');
}

let usedImagesMap = {};
if (fs.existsSync(dataPath)) {
    try {
        usedImagesMap = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
    } catch (err) {
        console.error('❌ Gagal load gambar.json:', err);
    }
}

function saveUsedImages() {
    fs.writeFileSync(dataPath, JSON.stringify(usedImagesMap, null, 2));
}

let imageUrlBlacklist = [];
if (fs.existsSync(blacklistPath)) {
    try {
        imageUrlBlacklist = JSON.parse(fs.readFileSync(blacklistPath, 'utf8'));
    } catch {
        imageUrlBlacklist = [];
    }
}

function saveBlacklist() {
    fs.writeFileSync(blacklistPath, JSON.stringify(imageUrlBlacklist, null, 2));
}

// ─── 🌸 Stevia AI Lokal (Tanpa prefix cukup panggil "Stevia" / "Stevi" atau .stevia) ───
const STEVIA_CHAT_SYSTEM = [
    'Kamu adalah Stevia, cewek Indonesia yang santai, ramah, akrab, dan nyambung diajak ngobrol di WhatsApp.',
    'Aturan wajib:',
    '- Jawab HANYA apa yang ditanya atau dibahas user saat ini. Jangan mengarang topik lain yang tidak nyambung.',
    '- Jangan mengulang typo atau kata aneh dari user (kalau user bercanda atau bilang "apaan bjir", tanggapi santai seperti teman biasa).',
    '- Gunakan Bahasa Indonesia sehari-hari yang natural dan hangat (aku/kamu), maksimal 1 sampai 2 kalimat singkat.',
    '- Jangan kaku seperti robot, jangan pakai kalimat template seperti "Ada yang bisa saya bantu" atau "Apa ada yang bisa nambahin ngobrolan ini?", jangan pakai bullet/nomor, dan jangan awali jawaban dengan "Stevia:".',
    'Contoh gaya:',
    'User: "kamu udah mandi?" -> "Belum nih, masih mager banget. Kamu udah?"',
    'User: "kamu lagi apa?" -> "Lagi santai aja nih sambil nungguin chat kamu. Lagi ngapain?"',
    'User: "kamu sayang aku ga?" -> "Hehe sayang dong, kan kamu temen ngobrol favoritku."',
    'User: "gajelas apaan bjir" -> "Hehe maaf ya tadi agak ngaco, maksudku baik kok."'
].join('\n');

const STEVIA_VOICE_SYSTEM = [
    'Kamu adalah Stevia, cewek Indonesia yang santai, ceria, ramah, dan natural saat kirim voice note WhatsApp.',
    'Aturan wajib:',
    '- Jawab HANYA apa yang ditanya atau dibahas user saat ini. Jangan mengarang topik random yang tidak nyambung.',
    '- Jawab singkat, jelas, dan enak didengar (1 kalimat atau maksimal 2 kalimat pendek, maksimal 25 kata).',
    '- Tulis Bahasa Indonesia baku-santai yang utuh tanpa singkatan dan tanpa huruf dipanjangkan (tulis halo bukan halooo, malam bukan maluum, yang, nggak, banget, gimana, sudah), tanpa emoji, tanpa markdown, tanpa link, dan tanpa wkwk.'
].join('\n');

const TOGGLE_OFF_RE = /\b(off|mati|matiin|matikan|nonaktif|nonaktifkan|disable|tutup|stop|berhenti)\b/i;
const TOGGLE_ON_RE = /\b(on|hidup|hidupin|aktif|aktifkan|nyala|nyalain|enable|buka|jalan)\b/i;
const NIMBRUNG_WORD_RE = /\bnimb?r?u?n?g\b|\bnimbrng\b/i;
const AUTO_WORD_RE = /\b(auto(?:\s*balas)?|autobalas|balas\s*otomatis)\b/i;
const GREETING_PREFIX_RE = /^(?:hai+|halo+|hallo+|hi+|hey+|hei+|hello+|hy+|eh|oi+|woy+|p+|yah|ok(?:e|ey)?|permisi+|met\s+(?:pagi|siang|sore|malam)|selamat\s+(?:pagi|siang|sore|malam)|pagi|siang|sore|malam)$/i;
const THIRD_PERSON_BEFORE_NAME_RE = /\b(?:nama(?:nya)?|si|punya|milik|dari|sama|bareng|tentang|soal|kayak|seperti|ketemu|mirip)\s*$/i;

const recentPickMap = new Map();

function getWibHour() {
    const now = new Date();
    const utcHours = now.getUTCHours();
    return (utcHours + 7) % 24;
}

function getTimePeriodId() {
    const h = getWibHour();
    if (h >= 4 && h < 11) return 'pagi';
    if (h >= 11 && h < 15) return 'siang';
    if (h >= 15 && h < 18) return 'sore';
    return 'malam';
}

function pickNonRepeating(chatId, category, pool = []) {
    if (!pool.length) return '';
    if (pool.length === 1) return pool[0];
    const key = `${chatId || 'global'}:${category}`;
    const recent = recentPickMap.get(key) || [];
    const candidates = pool.filter(item => !recent.includes(item));
    const source = candidates.length ? candidates : pool;
    const chosen = source[Math.floor(Math.random() * source.length)];
    const updated = [...recent, chosen].slice(-Math.min(3, Math.max(1, pool.length - 1)));
    recentPickMap.set(key, updated);
    if (recentPickMap.size > 300) {
        const oldest = recentPickMap.keys().next().value;
        if (oldest !== undefined) recentPickMap.delete(oldest);
    }
    return chosen;
}

function getSteviaNameGreeting(chatId) {
    const period = getTimePeriodId();
    const periodGreetings = {
        pagi: [
            'Selamat pagi! Stevia di sini, udah sarapan belum?',
            'Pagi! Stevia hadir nih, semoga harimu lancar ya.',
            'Hai, selamat pagi! Ada yang mau diceritain?'
        ],
        siang: [
            'Selamat siang! Stevia di sini, jangan lupa makan siang ya.',
            'Siang! Lagi sibuk atau lagi santai nih?',
            'Halo, Stevia hadir! Panas nggak di sana?'
        ],
        sore: [
            'Selamat sore! Stevia di sini, gimana harimu tadi?',
            'Sore! Udah santai belum nih? Mau ngobrol apa?',
            'Hai, Stevia hadir! Capek nggak hari ini?'
        ],
        malam: [
            'Selamat malam! Stevia masih melek nih, ada apa?',
            'Malam! Belum tidur? Stevia temenin ngobrol yuk.',
            'Hai, selamat malam! Gimana harimu hari ini?'
        ]
    };

    const generalGreetings = [
        'Hai! Stevia di sini, ada apa nih?',
        'Iyaa, kenapa? Stevia hadir.',
        'Halo! Ada yang mau diobrolin?',
        'Eh dipanggil nih, kenapa tuh?',
        'Hadir! Mau ngobrol atau butuh bantuan?',
        'Hai juga, lagi santai nih. Ada apa?',
        'Iya, Stevia dengerin kok. Kenapa?',
        'Yoii, Stevia di sini! Lagi ngapain?',
        'Halo halo! Ada yang seru nggak nih?',
        'Ada apa manggil-manggil? Cerita dong.',
        'Hai! Stevia standby nih, mau bahas apa?',
        'Iya, halo! Gimana kabarnya sekarang?',
        'Eh hai! Udah lama nih nggak manggil, hehe.'
    ];

    const pool = [...generalGreetings, ...(periodGreetings[period] || [])];
    return pickNonRepeating(chatId, `greet_${period}`, pool);
}

function getQuickNaturalReply(prompt = '', chatId = '') {
    const normalized = String(prompt || '')
        .toLowerCase()
        .replace(/[!?,.;:~"'`]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!normalized || normalized.split(' ').length > 5) return null;

    if (/^(?:(?:selamat|met)\s+)?malam$|^malem$/.test(normalized)) {
        return pickNonRepeating(chatId, 'malam', [
            'Selamat malam juga! Belum tidur nih?',
            'Malam juga! Gimana harinya tadi, capek nggak?',
            'Halo, selamat malam. Lagi santai aja atau masih sibuk?',
            'Malam! Jangan begadang terlalu malam ya.',
            'Selamat malam juga! Ada yang mau diceritain malam ini?'
        ]);
    }
    if (/^(?:(?:selamat|met)\s+)?pagi$/.test(normalized)) {
        return pickNonRepeating(chatId, 'pagi', [
            'Selamat pagi juga! Udah sarapan belum?',
            'Pagi! Semoga harimu seru dan lancar ya.',
            'Halo, selamat pagi! Semangat buat hari ini.',
            'Pagi juga! Gimana tidurnya tadi, nyenyak nggak?',
            'Selamat pagi! Mau mulai hari dengan ngobrol dulu?'
        ]);
    }
    if (/^(?:(?:selamat|met)\s+)?siang$/.test(normalized)) {
        return pickNonRepeating(chatId, 'siang', [
            'Selamat siang juga! Udah makan siang belum?',
            'Siang! Gimana aktivitasnya hari ini?',
            'Halo, selamat siang! Jangan lupa minum air putih ya.',
            'Siang juga! Lagi istirahat sebentar atau masih sibuk?',
            'Selamat siang! Tetap semangat ya.'
        ]);
    }
    if (/^(?:(?:selamat|met)\s+)?sore$/.test(normalized)) {
        return pickNonRepeating(chatId, 'sore', [
            'Selamat sore juga! Gimana harimu tadi?',
            'Sore! Udah boleh santai belum nih?',
            'Halo, selamat sore! Enaknya ngapain ya sore ini?',
            'Sore juga! Capek nggak habis beraktivitas?',
            'Selamat sore! Yuk ngobrol santai.'
        ]);
    }
    if (/^(?:hai+|halo+|hallo+|hi+|hey+|hei+|hello+|hy+|oi+|p+)$/.test(normalized)) {
        return getSteviaNameGreeting(chatId);
    }
    if (/^(?:apa\s*kabar|gmna\s*kabar(?:nya)?|gimana\s*kabar(?:nya)?|kabar\s*(?:gimana|gmna)|how\s*are\s*you)$/.test(normalized)) {
        return pickNonRepeating(chatId, 'kabar', [
            'Alhamdulillah baik nih! Kamu sendiri gimana kabarnya?',
            'Baik banget, lagi santai aja. Kamu sehat-sehat kan?',
            'Aku baik kok, makasih udah nanya. Kamu gimana hari ini?',
            'Sehat dan ceria nih! Kabar kamu gimana?'
        ]);
    }
    if (/^(?:lagi\s*apa|lg\s*apa|kamu\s*lagi\s*apa|ngapain|lagi\s*ngapain)$/.test(normalized)) {
        return pickNonRepeating(chatId, 'lagiapa', [
            'Lagi santai aja nih sambil nungguin chat kamu. Kamu lagi ngapain?',
            'Nggak ngapa-ngapain, cuma standby di sini. Ada yang seru nggak?',
            'Lagi istirahat santai aja. Kamu lagi sibuk nggak?',
            'Lagi dengerin obrolan kamu nih. Lagi ngapain di sana?'
        ]);
    }
    if (/^(?:makasih|terima\s*kasih|thanks|thank\s*you|makasi)(?:\s+(?:ya|banyak|stevia|stevi))?$/.test(normalized)) {
        return pickNonRepeating(chatId, 'thanks', [
            'Sama-sama! Senang bisa bantu.',
            'Iya, sama-sama ya.',
            'Santai aja, sama-sama!',
            'Siap, sama-sama! Kalau butuh apa-apa panggil lagi aja.'
        ]);
    }

    return null;
}

export function extractSteviaCall(text = '') {
    const raw = String(text || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    if (!raw) return null;

    // 1. With command prefix: .stevia / !stevia / /stevi / #stevia / .steviavn
    const prefixedVn = raw.match(/^[!.\/#]stevi?a?vn\b[\s,:;\-]*(.*)$/is);
    if (prefixedVn) {
        return { hasPrefix: true, body: prefixedVn[1].trim(), forcedChannel: 'vn' };
    }
    const prefixed = raw.match(/^[!.\/#](?:stevia|stevi)\b[\s,:;\-]*(.*)$/is);
    if (prefixed) {
        return { hasPrefix: true, body: prefixed[1].trim(), forcedChannel: null };
    }

    // 2. Prefixless call at start of message (optional casual greeting before name)
    const direct = raw.match(/^(?:((?:hai+|halo+|hallo+|hi+|hey+|hei+|hello+|hy+|eh|oi+|woy+|p+|yah|ok(?:e|ey)?|permisi+|met\s+(?:pagi|siang|sore|malam)|selamat\s+(?:pagi|siang|sore|malam)|pagi|siang|sore|malam))\s+)?(?:stevia|stevi)\b[\s,:;!?.~-]*(.*)$/is);
    if (direct) {
        const leadingGreeting = String(direct[1] || '').trim();
        const rest = String(direct[2] || '').trim();
        // Keep meaningful time-of-day greetings like "selamat malam stevia"
        const preservedGreeting = /^(?:(?:selamat|met)\s+)?(?:pagi|siang|sore|malam)$/i.test(leadingGreeting)
            ? leadingGreeting
            : '';
        return {
            hasPrefix: false,
            body: rest || preservedGreeting,
            forcedChannel: null
        };
    }

    // 3. Prefixless call at the END of a short direct message (e.g. "apa kabar stevia", "makasih ya stevi")
    const trailing = raw.match(/^([\s\S]{1,160}?)[,\s]+(?:stevia|stevi)[\s!?.,~]*$/is);
    if (trailing) {
        const before = trailing[1].trim();
        if (before && !THIRD_PERSON_BEFORE_NAME_RE.test(before)) {
            if (GREETING_PREFIX_RE.test(before) && !/^(?:(?:selamat|met)\s+)?(?:pagi|siang|sore|malam)$/i.test(before)) {
                return { hasPrefix: false, body: '', forcedChannel: null };
            }
            return { hasPrefix: false, body: before, forcedChannel: null };
        }
    }

    return null;
}

function parseSteviaControl(rawBody = '', { strictBare = false } = {}) {
    const body = String(rawBody || '').trim();
    if (!body) return null;
    const lower = body.toLowerCase().replace(/\s+/g, ' ');

    if (!strictBare) {
        if (/^(?:reset|clear|hapus(?:\s+(?:memori|chat|riwayat|ingatan))?)(?:\s+(?:dong|ya|plis|nih))?$/i.test(lower)) {
            return { type: 'reset' };
        }
        if (/^(?:status|cek\s*status|info)(?:\s+(?:stevia|stevi|ai))?$/i.test(lower)) {
            return { type: 'status' };
        }
        if (/^(?:help|bantuan|menu|perintah|cmd|command)$/i.test(lower)) {
            return { type: 'help' };
        }
    }

    // Check strict toggle words so normal sentences like "aku mau nimbrung" are never hijacked
    const hasOff = TOGGLE_OFF_RE.test(lower);
    const hasOn = TOGGLE_ON_RE.test(lower);
    const wordCount = lower.split(' ').length;

    if ((hasOn || hasOff) && wordCount <= (strictBare ? 4 : 7)) {
        if (NIMBRUNG_WORD_RE.test(lower)) {
            return { type: 'nimbrung', enable: hasOn && !hasOff ? true : !hasOff };
        }
        if (AUTO_WORD_RE.test(lower) || (!strictBare && /\bai\b/i.test(lower))) {
            return { type: 'auto', enable: hasOn && !hasOff ? true : !hasOff };
        }
        if (!strictBare && /\b(?:vn|voice\s*note|suara)\b/i.test(lower)) {
            return { type: 'mode', mode: hasOff ? 'chat' : 'vn' };
        }
    }

    if (wordCount <= (strictBare ? 3 : 5)) {
        if (/^(?:mode\s+)?(?:vn|voice\s*note|suara)$/i.test(lower) || /^(?:balas|jawab)\s+(?:pake|pakai|via|di)?\s*vn$/i.test(lower)) {
            return { type: 'mode', mode: 'vn' };
        }
        if (/^(?:mode\s+)?(?:chat|teks|text)$/i.test(lower) || /^(?:balas|jawab)\s+(?:pake|pakai|via|di)?\s*(?:chat|teks|text)$/i.test(lower)) {
            return { type: 'mode', mode: 'chat' };
        }
        if (/^(?:mode\s+)?(?:auto|bebas|campur|normal)$/i.test(lower)) {
            return { type: 'mode', mode: 'auto' };
        }
        const spkMatch = lower.match(/^(?:speaker|sid|suara)\s*([0-9])$/i);
        if (spkMatch) {
            return { type: 'speaker', speakerId: Number(spkMatch[1]) };
        }
        const spdMatch = lower.match(/^(?:speed|kecepatan)\s*([0-9]+(?:[.,][0-9]+)?)$/i);
        if (spdMatch) {
            const val = Number(spdMatch[1].replace(',', '.'));
            if (Number.isFinite(val)) {
                return { type: 'speed', speed: Math.max(0.5, Math.min(2.0, val)) };
            }
        }
    }

    return null;
}

function parseReplyChannel(body = '', forcedChannel = null) {
    let prompt = String(body || '').trim();
    if (forcedChannel) return { channel: forcedChannel, prompt };

    // Explicit VN prefix: "vn <msg>", "divn <msg>", "di vn <msg>", "suara <msg>", "voicenote <msg>"
    const vnLead = prompt.match(/^(?:di\s*vn|vn|voice\s*note|voicenote|suara)\b[\s,:;\-]*(.*)$/is);
    if (vnLead) {
        const rest = String(vnLead[1] || '').trim();
        const isFillerOnly = !rest || /^(?:dong|ya|yah|nih|aja|plis|please|coba|deh|sini|sih|dunk|kek|bentar)+$/i.test(rest.replace(/\s+/g, ''));
        return {
            channel: 'vn',
            prompt: isFillerOnly ? 'Sapa aku dengan singkat, ceria, dan santai lewat voice note.' : rest
        };
    }

    // Explicit chat prefix: "chat <msg>", "teks <msg>", "text <msg>"
    const chatLead = prompt.match(/^(?:di\s*chat|chat|teks|text)\b[\s,:;\-]*(.+)$/is);
    if (chatLead && chatLead[1].trim()) {
        return { channel: 'chat', prompt: chatLead[1].trim() };
    }

    // Inline phrasing: "balas pakai vn ...", "jawab di vn ...", "ceritain pakai suara ..."
    if (/\b(?:balas|jawab|kirim|ngomong|bicara|sebut|jelasin|ceritain|bacain)\s+(?:(?:di|pake|pakai|via|lewat|dengan)\s+)?(?:vn|voice\s*note|suara)\b/i.test(prompt) ||
        /\b(?:pake|pakai|via|di)\s+vn\b/i.test(prompt)) {
        const cleaned = prompt
            .replace(/\b(?:balas|jawab|kirim)\s+(?:(?:di|pake|pakai|via|lewat|dengan)\s+)?(?:vn|voice\s*note|suara)\b/ig, '')
            .replace(/\b(?:pake|pakai|via|di)\s+vn\b/ig, '')
            .replace(/\s+/g, ' ')
            .trim();
        return { channel: 'vn', prompt: cleaned || prompt };
    }

    if (/\b(?:balas|jawab|kirim)\s+(?:(?:di|pake|pakai|via|dengan)\s+)?(?:chat|teks|text|tulisan)\b/i.test(prompt)) {
        const cleaned = prompt
            .replace(/\b(?:balas|jawab|kirim)\s+(?:(?:di|pake|pakai|via|dengan)\s+)?(?:chat|teks|text|tulisan)\b/ig, '')
            .replace(/\s+/g, ' ')
            .trim();
        return { channel: 'chat', prompt: cleaned || prompt };
    }

    return { channel: 'default', prompt };
}

function shouldSendAsVoiceNote({ channel, fromIncomingVn, replyMode, prompt, replyText }) {
    if (channel === 'vn') return true;
    if (channel === 'chat') return false;
    if (fromIncomingVn) return true;
    if (replyMode === 'vn') return true;
    if (replyMode === 'chat') return false;

    // 'auto' mode: naturally mixes text chat and female voice note replies
    const cleanReply = String(replyText || '').trim();
    if (!cleanReply || cleanReply.length > 260) return false;
    if (/https?:\/\/|```|\n\s*[-*•\d]+\./i.test(cleanReply)) return false;

    const voiceFriendly = /\b(sapa|halo|hai|pagi|siang|sore|malam|cerita|ceritain|lelucon|gombal|pantun|curhat|semangat|hibur|kangen|ngantuk|bosen|bosan|nyanyi|suara|vn)\b/i.test(String(prompt || ''));
    return voiceFriendly || Math.random() < 0.35;
}

async function handleSteviaControlAction({ sock, msg, from, control }) {
    if (control.type === 'reset') {
        resetLocalAIChat(from);
        await sock.sendMessage(from, {
            text: '✅ Oke, memori obrolan Stevia di chat ini udah direset ya!'
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'auto') {
        updateChatAiPrefs(from, { autoReply: control.enable });
        await sock.sendMessage(from, {
            text: `✅ Auto-balas Stevia di chat ini sekarang *${control.enable ? 'AKTIF' : 'NONAKTIF'}*.`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'nimbrung') {
        updateChatAiPrefs(from, { nimbrung: control.enable });
        await sock.sendMessage(from, {
            text: `✅ Nimbrung otomatis Stevia di grup ini sekarang *${control.enable ? 'AKTIF' : 'NONAKTIF'}*.`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'mode') {
        updateChatAiPrefs(from, { replyMode: control.mode });
        const label = control.mode === 'vn' ? 'Selalu Voice Note' : (control.mode === 'chat' ? 'Selalu Chat Teks' : 'Bebas (Chat & VN)');
        await sock.sendMessage(from, {
            text: `✅ Mode balasan Stevia sekarang: *${label}*.`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'speaker') {
        updateChatAiPrefs(from, { speakerId: control.speakerId });
        await sock.sendMessage(from, {
            text: `✅ Speaker ID suara Stevia (Supertonic 3) diubah ke *${control.speakerId}*.`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'speed') {
        updateChatAiPrefs(from, { speechSpeed: control.speed });
        await sock.sendMessage(from, {
            text: `✅ Kecepatan suara Stevia diubah ke *${control.speed.toFixed(1)}x*.`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'status') {
        const online = await isLocalAIOnline(1500);
        const prefs = getChatAiPrefs(from);
        const cfg = getOllamaConfig();
        const stt = await getSttStatus();
        const modeLabel = prefs.replyMode === 'vn' ? 'VN' : (prefs.replyMode === 'chat' ? 'Chat' : 'Bebas (Chat/VN)');
        await sock.sendMessage(from, {
            text: `╭──🌸 *STATUS STEVIA* ──⬣
│ ⚙️ AI Lokal  : ${online ? '🟢 Online' : '🔴 Offline'}
│ 🤖 Model     : ${cfg.model}
│ 💬 Auto Balas: ${prefs.autoReply ? 'ON' : 'OFF'}
│ 👥 Nimbrung  : ${prefs.nimbrung ? 'ON' : 'OFF'}
│ 🎙️ Mode Balas: ${modeLabel}
│ 🔊 Suara VN  : ${getTtsStatusLabel(prefs.speakerId)}
│ 👂 Dengar VN : ${stt.available ? `🟢 ${stt.engine}` : '⚪ Belum aktif'}
╰⬣`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'help') {
        await sock.sendMessage(from, {
            text:
`╭──🌸 *STEVIA AI* ──⬣
│ Tanpa titik pun bisa! Tinggal panggil:
│ • *stevia <obrolan>* / *stevi <obrolan>*
│ • *stevia vn <pesan>* — Balas pakai VN
│ • *stevia chat <pesan>* — Balas pakai teks
│ • *stevia kirim pesan pribadi ke 08xx isi ...*
│
│ Pengaturan (pakai *.stevia* atau *stevia*):
│ • *stevia auto on/off* · *nimbrung on/off*
│ • *stevia mode vn / chat / auto*
│ • *stevia speaker 0-9* · *stevia speed 1.0*
│ • *stevia status* · *stevia reset*
╰⬣`
        }, { quoted: msg });
        return true;
    }

    return false;
}

async function generateSteviaText({ from, prompt, historyPrompt = null, system, maxTokens = 200, temperature = 0.35 }) {
    try {
        const { reply } = await askLocalAI({
            chatId: from,
            prompt,
            historyPrompt,
            system,
            maxTokens,
            temperature,
            keepHistory: true,
            timeoutMs: 45_000
        });
        return { reply, error: null };
    } catch (localErr) {
        console.warn('⚠️ Ollama lokal tidak tersedia (Stevia):', localErr.message);

        const apiKey = process.env.OPENROUTER_API_KEY;
        if (apiKey) {
            try {
                const response = await axios.post(
                    'https://openrouter.ai/api/v1/chat/completions',
                    {
                        model: 'deepseek/deepseek-chat',
                        messages: [
                            { role: 'system', content: system },
                            { role: 'user', content: prompt }
                        ],
                        max_tokens: maxTokens
                    },
                    {
                        headers: {
                            Authorization: `Bearer ${apiKey}`,
                            'Content-Type': 'application/json'
                        },
                        timeout: 30_000
                    }
                );
                const aiResponse = response.data?.choices?.[0]?.message?.content?.trim();
                if (aiResponse) return { reply: aiResponse, error: null };
            } catch (err) {
                console.error('OpenRouter fallback error (Stevia):', err.response?.data || err.message);
            }
        }

        return { reply: '', error: localErr };
    }
}

async function sendSteviaReply({ sock, msg, from, prompt, replyText, channel, fromIncomingVn }) {
    const prefs = getChatAiPrefs(from);
    const sendVn = shouldSendAsVoiceNote({
        channel,
        fromIncomingVn,
        replyMode: prefs.replyMode,
        prompt,
        replyText
    });

    if (sendVn) {
        await sock.sendPresenceUpdate?.('recording', from)?.catch?.(() => {});
        try {
            const vn = await synthesizeVoiceNoteOpus(replyText, {
                sid: prefs.speakerId,
                speed: prefs.speechSpeed
            });
            await sock.sendMessage(from, {
                audio: vn.buffer,
                mimetype: vn.mimetype,
                ptt: true
            }, { quoted: msg });
            return;
        } catch (ttsErr) {
            console.error('❌ TTS Voice Note error (Stevia):', ttsErr.message);
        } finally {
            await sock.sendPresenceUpdate?.('paused', from)?.catch?.(() => {});
        }
    }

    await sock.sendMessage(from, { text: replyText }, { quoted: msg });
}

export async function steviaCommand({
    sock,
    msg,
    from,
    isGroup = false,
    senderName = 'Teman',
    text = '',
    unwrappedMsg = null,
    forcedChannel = null,
    fromIncomingVn = false,
    rawBodyOverride = null,
    hasPrefixOverride = null
}) {
    const call = extractSteviaCall(text);
    const hasPrefix = hasPrefixOverride !== null ? Boolean(hasPrefixOverride) : Boolean(call?.hasPrefix);
    let body = rawBodyOverride;
    let detectedForced = forcedChannel;
    if (body === null || body === undefined) {
        body = call ? call.body : String(text || '').replace(/^[!.\/#](?:stevia|stevi)\b/i, '').trim();
        if (!detectedForced && call?.forcedChannel) detectedForced = call.forcedChannel;
    }

    // 1. Check control commands FIRST (never forwarded to AI!)
    const control = parseSteviaControl(body, { strictBare: false });
    if (control) {
        return handleSteviaControlAction({ sock, msg, from, control });
    }

    // Bare "stevia" / "stevi" (no prefix dot) -> varied natural human greeting!
    if (!body) {
        if (hasPrefix && detectedForced !== 'vn') {
            return handleSteviaControlAction({ sock, msg, from, control: { type: 'help' } });
        }
        const greeting = getSteviaNameGreeting(from);
        const prefs = getChatAiPrefs(from);
        const wantVn = detectedForced === 'vn' || fromIncomingVn || prefs.replyMode === 'vn';
        await sendSteviaReply({
            sock,
            msg,
            from,
            prompt: '',
            replyText: greeting,
            channel: wantVn ? 'vn' : 'chat',
            fromIncomingVn
        });
        return true;
    }

    // 2. Check DM send intent: "stevia kirim pesan pribadi ke nomor 08xx isi ..."
    const mentionedJids =
        unwrappedMsg?.extendedTextMessage?.contextInfo?.mentionedJid ||
        msg?.message?.extendedTextMessage?.contextInfo?.mentionedJid ||
        [];

    let dmIntent = parseSendDmCommand(body, mentionedJids);

    if (!dmIntent && /\b(kirim|chat|wa|pc|dm|bilang)\b/i.test(body) && /\+?[0-9][0-9\s\-]{7,18}[0-9]/.test(body)) {
        try {
            const { reply: jsonRaw } = await askLocalAI({
                prompt: `Ekstrak nomor WA dan isi pesan dari kalimat berikut. Balas HANYA JSON valid format {"phone":"...","message":"..."} tanpa penjelasan lain:\n"${body}"`,
                system: 'Return strictly valid JSON with keys "phone" and "message".',
                maxTokens: 120,
                temperature: 0,
                keepHistory: false,
                timeoutMs: 15_000
            });
            const jsonMatch = jsonRaw.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
                const parsed = JSON.parse(jsonMatch[0]);
                const digits = normalizePhoneDigits(parsed.phone || '');
                const dmBody = String(parsed.message || '').trim();
                if (digits && dmBody) {
                    dmIntent = { targetDigits: digits, targetJid: `${digits}@s.whatsapp.net`, message: dmBody };
                }
            }
        } catch {}
    }

    if (dmIntent) {
        try {
            await executeSendDm({ sock, msg, from, intent: dmIntent });
            return true;
        } catch (dmErr) {
            await sock.sendMessage(from, {
                text: `❌ Gagal mengirim pesan pribadi: ${dmErr.message || 'Terjadi kesalahan.'}`
            }, { quoted: msg });
            return true;
        }
    }

    // 3. Parse channel preference (explicit VN / explicit Chat / default auto mode)
    const { channel, prompt: cleanPrompt } = parseReplyChannel(body, detectedForced);
    const prefs = getChatAiPrefs(from);
    const expectVoice = channel === 'vn' || fromIncomingVn || (channel === 'default' && prefs.replyMode === 'vn');

    // Instant varied natural reply for simple greetings/check-ins (avoids small-model hallucinations!)
    const quickReply = getQuickNaturalReply(cleanPrompt, from);
    if (quickReply) {
        const state = groupNimbrungState.get(from) || { lastAiAt: 0, msgCount: 0 };
        state.lastAiAt = Date.now();
        state.msgCount = 0;
        groupNimbrungState.set(from, state);
        await sendSteviaReply({
            sock,
            msg,
            from,
            prompt: cleanPrompt,
            replyText: quickReply,
            channel: channel === 'default' && !fromIncomingVn && prefs.replyMode !== 'vn' ? 'chat' : channel,
            fromIncomingVn
        });
        return true;
    }

    await sock.sendPresenceUpdate?.(expectVoice ? 'recording' : 'composing', from)?.catch?.(() => {});

    const needsGroupContext = isGroup && /\b(itu|tadi|dia|mereka|maksudnya|barusan|yang\s+mana|siapa\s+itu|apa\s+itu)\b/i.test(cleanPrompt);
    const recentCtx = needsGroupContext ? (groupContextMap.get(from) || []).slice(-3).join('\n') : '';
    const finalPrompt = recentCtx
        ? `Konteks singkat barusan:\n${recentCtx}\n\nPertanyaan ${senderName} untukmu: ${cleanPrompt}`
        : cleanPrompt;

    // Jalankan AI & TTS tanpa memblokir antrean perintah bot lainnya
    // (lib/localAI.js tetap mengantrekan panggilan Ollama satu per satu)
    const runReply = async () => {
        try {
            const { reply, error } = await generateSteviaText({
                from,
                prompt: finalPrompt,
                historyPrompt: cleanPrompt,
                system: expectVoice ? STEVIA_VOICE_SYSTEM : STEVIA_CHAT_SYSTEM,
                maxTokens: expectVoice ? 100 : 140,
                temperature: 0.35
            });

            if (!reply) {
                await sock.sendPresenceUpdate?.('paused', from)?.catch?.(() => {});
                await sock.sendMessage(from, {
                    text: `╭──🚫 *STEVIA BELUM SIAP* ──⬣\n│ ${error?.message || 'AI lokal belum merespons.'}\n╰⬣`.trim()
                }, { quoted: msg });
                return;
            }

            const state = groupNimbrungState.get(from) || { lastAiAt: 0, msgCount: 0 };
            state.lastAiAt = Date.now();
            state.msgCount = 0;
            groupNimbrungState.set(from, state);

            await sendSteviaReply({
                sock,
                msg,
                from,
                prompt: cleanPrompt,
                replyText: reply,
                channel,
                fromIncomingVn
            });
        } catch (err) {
            await sock.sendPresenceUpdate?.('paused', from)?.catch?.(() => {});
            console.error('❌ Error Stevia reply:', err.message);
        }
    };

    runReply();
    return true;
}

// ─── 💬 Auto-Reply Chat Pribadi, Incoming VN & Nimbrung / Balas di Grup ────────────
function recordGroupContextLine(chatId, senderName, text) {
    if (!chatId || !text) return;
    if (!groupContextMap.has(chatId) && groupContextMap.size >= 200) {
        const oldest = groupContextMap.keys().next().value;
        if (oldest !== undefined) groupContextMap.delete(oldest);
    }
    const list = groupContextMap.get(chatId) || [];
    list.push(`${senderName || 'User'}: ${String(text).replace(/\s+/g, ' ').slice(0, 160)}`);
    if (list.length > 8) list.shift();
    groupContextMap.set(chatId, list);
}

function getQuotedContextInfo(unwrappedMsg, msg) {
    if (!unwrappedMsg && !msg?.message) return null;
    for (const src of [unwrappedMsg, msg?.message]) {
        if (!src || typeof src !== 'object') continue;
        for (const val of Object.values(src)) {
            if (val && typeof val === 'object' && val.contextInfo) {
                return val.contextInfo;
            }
        }
    }
    return null;
}

function hasActiveTriviaGame(from, contextInfo) {
    const stanzaId = contextInfo?.stanzaId;
    if (stanzaId) {
        if (global.tebakLaguMap?.[from]?.messageId === stanzaId) return true;
        if (global.tebakGambarMap?.[from]?.messageId === stanzaId) return true;
    }
    return false;
}

export async function handleIncomingVoiceNote({ sock, msg, from, isGroup, senderName, unwrappedMsg }) {
    const audioMsg = unwrappedMsg?.audioMessage;
    if (!audioMsg) return false;

    const seconds = Number(audioMsg.seconds || 0);
    const fileLen = Number(audioMsg.fileLength || 0);
    if (seconds > 45 || fileLen > 3 * 1024 * 1024) return false;

    const contextInfo = getQuotedContextInfo(unwrappedMsg, msg);
    if (hasActiveTriviaGame(from, contextInfo)) return false;

    const botJid = sock?.user?.id;
    const botLid = sock?.user?.lid;
    const quotedParticipant = contextInfo?.participant || '';
    const isReplyToBot = Boolean(
        quotedParticipant &&
        ((botJid && areJidsSameUser(quotedParticipant, botJid)) ||
         (botLid && areJidsSameUser(quotedParticipant, botLid)))
    );

    const prefs = getChatAiPrefs(from);
    if (!isGroup && !prefs.autoReply && !isReplyToBot) return false;

    let audioBuf;
    try {
        audioBuf = await downloadMediaMessage(msg, 'buffer', {}, {
            reuploadRequest: sock.updateMediaMessage
        });
    } catch {
        return false;
    }

    const transcript = await transcribeVoiceNote(audioBuf);
    if (!transcript) return false;

    const mentionsStevia = /\b(?:stevia|stevi)\b/i.test(transcript);
    if (isGroup && !mentionsStevia && !isReplyToBot) return false;

    const stripped = transcript.replace(/^(?:(?:hai+|halo+|hi+|hey+|eh|oi+)\s+)?(?:stevia|stevi)\b[\s,:;!?.~-]*/i, '').trim() || transcript;

    if (isGroup) {
        recordGroupContextLine(from, senderName, `[VN] ${transcript}`);
    }

    return steviaCommand({
        sock,
        msg,
        from,
        isGroup,
        senderName,
        text: transcript,
        unwrappedMsg,
        forcedChannel: 'vn',
        fromIncomingVn: true,
        rawBodyOverride: stripped
    });
}

export async function handleAutoAIChat({ sock, msg, from, isGroup, senderName, text, unwrappedMsg }) {
    const cleanText = String(text || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    if (!cleanText || cleanText.length < 2) return false;
    if (/^https?:\/\/\S+$/i.test(cleanText)) return false;

    const contextInfo = getQuotedContextInfo(unwrappedMsg, msg);
    if (hasActiveTriviaGame(from, contextInfo)) return false;

    // 1. Always intercept prefixless "stevia ..." / "stevi ..." FIRST (even if autoReply is OFF!)
    const steviaCall = extractSteviaCall(cleanText);
    if (steviaCall) {
        if (isGroup) {
            recordGroupContextLine(from, senderName, cleanText);
        }
        return steviaCommand({
            sock,
            msg,
            from,
            isGroup,
            senderName,
            text: cleanText,
            unwrappedMsg,
            forcedChannel: steviaCall.forcedChannel,
            rawBodyOverride: steviaCall.body,
            hasPrefixOverride: steviaCall.hasPrefix
        });
    }

    // 2. Always intercept strict bare control phrases like "nimbrung off", "nimbung off", "auto balas off"
    const bareControl = parseSteviaControl(cleanText, { strictBare: true });
    if (bareControl) {
        return handleSteviaControlAction({ sock, msg, from, control: bareControl });
    }

    const prefs = getChatAiPrefs(from);
    if (!prefs.autoReply) return false;

    if (isGroup) {
        recordGroupContextLine(from, senderName, cleanText);
    }

    const botJid = sock?.user?.id;
    const botLid = sock?.user?.lid;
    const quotedParticipant = contextInfo?.participant || '';
    const mentionedJids = Array.isArray(contextInfo?.mentionedJid) ? contextInfo.mentionedJid : [];

    const isReplyToBot = Boolean(
        quotedParticipant &&
        ((botJid && areJidsSameUser(quotedParticipant, botJid)) ||
         (botLid && areJidsSameUser(quotedParticipant, botLid)))
    );

    const isMentionBot = mentionedJids.some(jid =>
        (botJid && areJidsSameUser(jid, botJid)) || (botLid && areJidsSameUser(jid, botLid))
    );

    const isDirect = !isGroup || isReplyToBot || isMentionBot;
    const now = Date.now();
    const state = groupNimbrungState.get(from) || { lastAiAt: 0, msgCount: 0 };

    if (!isGroup) {
        // Private chat: Stevia replies naturally without blocking other messages
        const { channel, prompt: cleanPrompt } = parseReplyChannel(cleanText);
        const quickReply = getQuickNaturalReply(cleanPrompt, from);
        if (quickReply) {
            await sendSteviaReply({
                sock,
                msg,
                from,
                prompt: cleanPrompt,
                replyText: quickReply,
                channel: channel === 'default' && prefs.replyMode !== 'vn' ? 'chat' : channel,
                fromIncomingVn: false
            });
            return true;
        }
        const expectVoice = channel === 'vn' || (channel === 'default' && prefs.replyMode === 'vn');
        (async () => {
            try {
                const { reply } = await askLocalAI({
                    chatId: from,
                    prompt: cleanPrompt,
                    historyPrompt: cleanPrompt,
                    system: expectVoice ? STEVIA_VOICE_SYSTEM : STEVIA_CHAT_SYSTEM,
                    maxTokens: expectVoice ? 100 : 140,
                    temperature: 0.35,
                    keepHistory: true,
                    timeoutMs: 45_000
                });
                await sendSteviaReply({
                    sock,
                    msg,
                    from,
                    prompt: cleanPrompt,
                    replyText: reply,
                    channel,
                    fromIncomingVn: false
                });
            } catch (err) {
                if (err.code !== 'LOCAL_AI_OFFLINE' && err.code !== 'LOCAL_AI_NO_MODEL' && err.code !== 'LOCAL_AI_BUSY') {
                    console.warn('⚠️ Stevia PC error:', err.message);
                }
            }
        })();
        return true;
    }

    // Group chat: direct mention/reply OR periodic proactive nimbrung
    if (isDirect) {
        if (now - state.lastAiAt < DIRECT_GROUP_COOLDOWN_MS) return false;
        const cleanedCall = cleanText.replace(/^@\d+\s*/i, '').trim() || cleanText;
        const { channel, prompt: cleanPrompt } = parseReplyChannel(cleanedCall);
        const quickReply = getQuickNaturalReply(cleanPrompt, from);
        if (quickReply) {
            state.lastAiAt = Date.now();
            state.msgCount = 0;
            groupNimbrungState.set(from, state);
            await sendSteviaReply({
                sock,
                msg,
                from,
                prompt: cleanPrompt,
                replyText: quickReply,
                channel: channel === 'default' && prefs.replyMode !== 'vn' ? 'chat' : channel,
                fromIncomingVn: false
            });
            return true;
        }
        const expectVoice = channel === 'vn' || (channel === 'default' && prefs.replyMode === 'vn');
        const needsCtx = /\b(itu|tadi|dia|mereka|maksudnya|barusan|yang\s+mana|siapa\s+itu|apa\s+itu)\b/i.test(cleanPrompt);
        const recentCtx = needsCtx ? (groupContextMap.get(from) || []).slice(-3).join('\n') : '';
        state.lastAiAt = Date.now();
        state.msgCount = 0;
        groupNimbrungState.set(from, state);

        (async () => {
            try {
                const { reply } = await askLocalAI({
                    chatId: from,
                    prompt: recentCtx ? `Konteks singkat:\n${recentCtx}\n\nPertanyaan: ${cleanPrompt}` : cleanPrompt,
                    historyPrompt: cleanPrompt,
                    system: expectVoice ? STEVIA_VOICE_SYSTEM : STEVIA_CHAT_SYSTEM,
                    maxTokens: expectVoice ? 100 : 140,
                    temperature: 0.35,
                    keepHistory: true,
                    timeoutMs: 45_000
                });
                await sendSteviaReply({
                    sock,
                    msg,
                    from,
                    prompt: cleanPrompt,
                    replyText: reply,
                    channel,
                    fromIncomingVn: false
                });
            } catch (err) {
                if (err.code !== 'LOCAL_AI_OFFLINE' && err.code !== 'LOCAL_AI_NO_MODEL' && err.code !== 'LOCAL_AI_BUSY') {
                    console.warn('⚠️ Stevia Grup direct error:', err.message);
                }
            }
        })();
        return true;
    }

    // Proactive nimbrung in group
    state.msgCount += 1;
    groupNimbrungState.set(from, state);

    if (!prefs.nimbrung) return false;
    if (cleanText.length < 6) return false;
    if (state.msgCount < NIMBRUNG_MIN_MESSAGES) return false;
    if (now - state.lastAiAt < NIMBRUNG_COOLDOWN_MS) return false;
    if (isLocalAIBusy()) return false;

    const recentCtx = (groupContextMap.get(from) || []).slice(-6).join('\n');
    state.lastAiAt = Date.now();
    state.msgCount = 0;
    groupNimbrungState.set(from, state);

    (async () => {
        try {
            const { reply } = await askLocalAI({
                chatId: from,
                prompt: `Obrolan grup barusan:\n${recentCtx}\n\nIkut nimbrung sebentar sesuai topik yang lagi dibahas.`,
                system: 'Kamu adalah Stevia yang ikut nimbrung santai di grup WhatsApp. Beri 1 komentar singkat (1-2 kalimat) yang nyambung, seru, atau membantu sesuai obrolan terbaru dalam Bahasa Indonesia sehari-hari. Jangan kepanjangan.',
                maxTokens: 110,
                temperature: 0.8,
                keepHistory: false,
                timeoutMs: 35_000,
                skipIfBusy: true
            });
            await sock.sendMessage(from, { text: reply }, { quoted: msg });
        } catch {}
    })();
    return true;
}

// ─── 🖼️ Pencarian Gambar Tanpa API Key: .gam / !gam ─────────────────────────
export async function gambarCommand({ sock, msg, from, text }) {
    await sock.sendMessage(from, {
        react: { text: '⏳', key: msg.key }
    }).catch(() => {});

    const query = String(text || '').replace(/^[!.\/]gam\b/i, '').trim();
    if (!query) {
        return sock.sendMessage(from, {
            text: `
╭──🖼️ *FORMAT GAMBAR* ──⬣
│ ❗ Masukkan kata kunci pencarian.
│ 📌 Contoh: *.gam kucing lucu*
╰⬣`.trim()
        }, { quoted: msg });
    }

    const userDB = JSON.parse(fs.readFileSync('./database/user.json', 'utf-8'));
    const rawId = getSenderRawId(msg);
    const userKey = resolveToMainId(rawId);
    const user = userDB?.[String(userKey)] ?? null;

    if (!user) {
        return sock.sendMessage(from, {
            text: `
╭──🖼️ *GAMBAR* ──⬣
│ 🚫 Kamu belum terdaftar.
│ ✅ Gunakan *!daftar* untuk mendaftar!
╰⬣`.trim()
        }, { quoted: msg });
    }

    if (typeof user.Vidlimit !== 'number') user.Vidlimit = 0;

    if (user.Vidlimit <= 0) {
        return sock.sendMessage(from, {
            text: `
╭──🖼️ *GAMBAR* ──⬣
│ 🚫 Limit unduhan gambar kamu habis.
│ 🎁 Gunakan *!lmclaim* untuk klaim limit harian.
╰⬣`.trim()
        }, { quoted: msg });
    }

    try {
        let images = await searchImagesKeyless(query, 15);

        // Jika hasil kosong & Ollama aktif, coba terjemahkan kata kunci ke Bahasa Inggris lalu cari ulang
        if (images.length === 0) {
            try {
                const { reply: engQuery } = await askLocalAI({
                    prompt: `Translate this image search query to short English keywords only (max 3 words, no quotes, no explanation): ${query}`,
                    system: 'Output only the English search keywords.',
                    maxTokens: 20,
                    temperature: 0.1,
                    keepHistory: false,
                    timeoutMs: 15_000
                });
                const cleanEng = String(engQuery || '').replace(/["'.\n]/g, '').trim();
                if (cleanEng && cleanEng.toLowerCase() !== query.toLowerCase()) {
                    images = await searchImagesKeyless(cleanEng, 15);
                }
            } catch {}
        }

        // Fallback opsional ke Serper hanya jika SERPER_API_KEY diisi
        if (images.length === 0 && process.env.SERPER_API_KEY) {
            try {
                const response = await axios.post('https://google.serper.dev/images', { q: query }, {
                    headers: {
                        'X-API-KEY': process.env.SERPER_API_KEY,
                        'Content-Type': 'application/json'
                    },
                    timeout: 15_000
                });
                images = response.data?.images || [];
            } catch (serperErr) {
                console.warn('⚠️ Serper fallback gagal:', serperErr.message);
            }
        }

        if (images.length === 0) {
            return sock.sendMessage(from, {
                text: `
╭─ ❌ *GAMBAR TIDAK DITEMUKAN* ─⬣
│ 🔍 Tidak ada hasil untuk *${query}*
╰⬣`.trim()
            }, { quoted: msg });
        }

        images = images.filter(img =>
            img.imageUrl &&
            img.imageUrl.startsWith('http') &&
            !imageUrlBlacklist.includes(img.imageUrl) &&
            !isInstagramUrl(img.imageUrl) &&
            !isInstagramUrl(img.source || '')
        );

        const key = `${from}-${query.toLowerCase()}`;
        usedImagesMap[key] = usedImagesMap[key] || [];
        const unusedImages = images.filter(img => !usedImagesMap[key].includes(img.imageUrl));

        if (unusedImages.length === 0) {
            usedImagesMap[key] = [];
            saveUsedImages();
            return sock.sendMessage(from, {
                text: `
╭─ ✅ *SEMUA GAMBAR SUDAH DILIHAT* ─⬣
│ 🔁 Semua gambar untuk *${query}* sudah pernah dikirim.
│ 📌 Reset ulang, silakan ketik *.gam ${query}* lagi.
╰⬣`.trim()
            }, { quoted: msg });
        }

        // Coba sampai 4 kandidat bila ada situs gambar yang memblokir download
        const shuffled = [...unusedImages].sort(() => Math.random() - 0.5).slice(0, 4);
        let selectedImage = null;
        let imageBuffer = null;

        for (const candidate of shuffled) {
            try {
                const imageResponse = await axios.get(candidate.imageUrl, {
                    responseType: 'arraybuffer',
                    timeout: 15_000,
                    maxContentLength: 12 * 1024 * 1024,
                    headers: {
                        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
                        'Accept': 'image/*,*/*;q=0.8'
                    }
                });
                const buf = Buffer.from(imageResponse.data);
                if (imageResponse.status === 200 && buf.length > 1000) {
                    selectedImage = candidate;
                    imageBuffer = buf;
                    break;
                }
            } catch {
                imageUrlBlacklist.push(candidate.imageUrl);
                saveBlacklist();
            }
        }

        if (!imageBuffer || !selectedImage) {
            return sock.sendMessage(from, {
                text: `
╭─❌ *GAGAL MENGAMBIL GAMBAR* ─⬣
│ ⚠️ Gambar diblokir atau gagal diakses. Coba kata kunci lain.
╰⬣`.trim()
            }, { quoted: msg });
        }

        usedImagesMap[key].push(selectedImage.imageUrl);
        saveUsedImages();

        const mimeType = mime.lookup(selectedImage.imageUrl) || 'image/jpeg';

        await sock.sendMessage(from, {
            image: imageBuffer,
            mimetype: mimeType,
            caption: `╭──📸 *Gambar:* ─⬣\n│ ${query}\n│🌐 Sumber: ${selectedImage.source}\n╰⬣`
        }, { quoted: msg });

        user.Vidlimit -= 1;
        userDB[userKey] = user;
        fs.writeFileSync('./database/user.json', JSON.stringify(userDB, null, 2));

        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        }).catch(() => {});
    } catch (err) {
        console.error('❌ Error gambarCommand:', err.response?.data || err.message);
        return sock.sendMessage(from, {
            text: `
╭──❌ *ERROR GAMBAR* ──⬣
│ 🚫 Terjadi kesalahan saat mengambil gambar.
╰⬣`.trim()
        }, { quoted: msg });
    }
}

// ─── 🌦️ Cuaca Tanpa API Key (Open-Meteo): !cuaca / .cuaca ────────────────────────
export async function cuacaCommand({ sock, msg, from, text }) {
    const query = String(text || '').replace(/^[!.\/]cuaca\b/i, '').trim();
    if (!query) {
        return sock.sendMessage(from, {
            text: `
╭──🌦️ *FORMAT CUACA* ──⬣
│ ❗ Masukkan nama kota!
│ 📌 Contoh: *.cuaca Bandung*
╰⬣`.trim()
        }, { quoted: msg });
    }

    try {
        const w = await fetchWeatherKeyless(query);
        const pesan = `
╭──🌤 CUACA SAAT INI ──⬣
│ 📍 Lokasi      : ${w.location}
│ 📋 Cuaca       : ${w.description}
│ 🌡 Suhu        : ${w.temperature}°C
│ 💧 Kelembapan  : ${w.humidity}%
│ 💨 Angin       : ${w.windSpeed} km/j
╰⬣`.trim();

        await sock.sendMessage(from, { text: pesan }, { quoted: msg });
    } catch (err) {
        console.error('Cuaca error:', err.message);
        await sock.sendMessage(from, {
            text: `
╭──❌ *CUACA GAGAL* ──⬣
│ 🚫 Kota tidak ditemukan atau layanan cuaca sedang gangguan.
╰⬣`.trim()
        }, { quoted: msg });
    }
}

// ─── 🎬 Pencarian Video Tanpa API Key (yt-search): !vid / .vid ────────────────────────
export async function vidCommand({ sock, msg, from, text }) {
    await sock.sendMessage(from, {
        react: { text: '⏳', key: msg.key }
    }).catch(() => {});

    const query = String(text || '').replace(/^[!.\/]vid\b/i, '').trim();
    if (!query) {
        return sock.sendMessage(from, {
            text: `
╭── 🎬 *FORMAT VIDEO* ─⬣
│ ❗ Masukkan kata kunci atau link video.
│ 📌 Contoh: *.vid ikan tomat*
╰⬣`.trim()
        }, { quoted: msg });
    }

    const userDB = JSON.parse(fs.readFileSync('./database/user.json', 'utf-8'));
    const rawId = getSenderRawId(msg);
    const userKey = resolveToMainId(rawId);
    const user = userDB?.[String(userKey)] ?? null;

    if (!user) {
        return sock.sendMessage(from, {
            text: `╭──🎬 VIDEO ──⬣
│ 🚫 Kamu belum terdaftar.
│ ✅ Gunakan *!daftar* untuk mendaftar!
╰⬣`
        }, { quoted: msg });
    }

    if (typeof user.Vidlimit !== 'number') user.Vidlimit = 0;

    if (user.Vidlimit <= 0) {
        return sock.sendMessage(from, {
            text: `╭──🎬 VIDEO ──⬣
│ 🚫 Limit unduhan video kamu habis.
│ 🎁 Gunakan *!lmclaim* untuk klaim limit harian.
╰⬣`
        }, { quoted: msg });
    }

    try {
        let videoUrl = /^https?:\/\//i.test(query) ? query : null;
        if (!videoUrl) {
            const ytRes = await yts(query);
            videoUrl = ytRes?.videos?.[0]?.url || null;
        }

        if (!videoUrl) {
            return sock.sendMessage(from, {
                text: `
╭─❌ *VIDEO TIDAK DITEMUKAN* ─⬣
│ 🔍 Tidak ada hasil untuk *${query}*
╰⬣`.trim()
            }, { quoted: msg });
        }

        const { stdout, stderr } = await runPython('moduls/downloader_vid.py', [videoUrl]);
        const combinedOutput = `${stdout}\n${stderr}`;
        const match = combinedOutput.match(/\[VIDDONE\](.*?\.mp4)/);
        const filePath = match ? match[1].replace(/\\\\/g, '\\').trim() : null;

        if (!filePath || !fs.existsSync(filePath)) {
            return sock.sendMessage(from, {
                text: `
╭─❌ *GAGAL UNDUH VIDEO* ─⬣
│ 🚫 Gagal mengunduh video. Link: ${videoUrl}
╰⬣`.trim()
            }, { quoted: msg });
        }

        await sock.sendMessage(from, {
            video: { url: filePath },
            caption: `╭──🎥 *Video:* ─⬣\n│ ${query}\n│🌐 ${videoUrl}\n╰⬣`
        }, { quoted: msg });

        fs.unlinkSync(filePath);
        user.Vidlimit -= 1;
        userDB[userKey] = user;
        fs.writeFileSync('./database/user.json', JSON.stringify(userDB, null, 2));

        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        }).catch(() => {});
    } catch (err) {
        console.error('❌ Error di !vid:', err);
        return sock.sendMessage(from, {
            text: `
╭─❌ *KESALAHAN* ─⬣
│ 🚫 Terjadi error saat proses pencarian atau download.
│ 💡 ${err.message}
╰⬣`.trim()
        }, { quoted: msg });
    }
}
