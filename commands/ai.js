import axios from 'axios';
import dotenv from 'dotenv';
dotenv.config();
import mime from 'mime-types';
import fs from 'fs';
import path from 'path';
import yts from 'yt-search';
import { execFile } from 'child_process';
import { getSenderRawId, resolveToMainId, resolveRegisteredSender } from '../moduls/user.js';
import { getAllUserData, setAllUserData } from '../lib/userDB.js';
import { getCachedContactName, resolveMemberDisplayName } from '../lib/contactCache.js';
import { areJidsSameUser, downloadMediaMessage } from '@whiskeysockets/baileys';
import { isOwner, OWNER_NAME } from './user.js';
import { getGroupConfig } from '../moduls/config.js';
import {
    askLocalAI,
    resetLocalAIChat,
    recordLocalAIExchange,
    getLastLocalAIReply,
    searchImagesKeyless,
    fetchWeatherKeyless,
    isLocalAIBusy,
    detectAvailableOllamaModel,
    getOllamaConfig
} from '../lib/localAI.js';
import { synthesizeVoiceNoteOpus, isVoiceNoteCached, getCachedContextVn, queueBackgroundVoiceNote, registerContextTextReply, pickCachedContextTextReply, getTtsStatusLabel, getSpeakerPresetLabel, formatSpeakerPresetList, getOrCreateGreetingVn, isGreetingVnCached, getGreetingVnText, getOrCreateGroupJoinIntroVn, isGroupJoinIntroVnCached, getGroupJoinIntroText, getOrCreateAngryVn, detectVoiceEmotionProfile, normalizeVoiceProfile, getVoiceProfileLabel } from '../lib/tts.js';
import { transcribeVoiceNote, getSttStatus } from '../lib/stt.js';
import {
    getUserMemory,
    updateUserMemory,
    clearUserMemory,
    learnFromUserMessage,
    parseRememberFact,
    buildMemoryPromptHint,
    formatUserMemoryText
} from '../lib/steviaMemory.js';
import {
    parseReminderRequest,
    addReminder,
    listActiveRemindersForUser,
    cancelReminderByIndex,
    formatReminderListText
} from '../lib/steviaReminder.js';
import {
    parseSingIntent,
    resolveSingSongReff,
    mixVoiceWithAcousticGuitar,
    isSvcReady,
    synthesizeSteviaSingingCoverSvc
} from '../lib/steviaSing.js';
import {
    parseTodoAddRequest,
    getUserTodos,
    addTodos,
    markTodoDoneByIndex,
    deleteTodoByIndex,
    clearTodos,
    buildTodoPromptHint,
    formatTodoListText
} from '../lib/steviaTodo.js';
import { play, downloaderCommand } from './downloader.js';
import { lirik } from './lirik_ai.js';
import { cekLinkCommand, shortLinkCommand, imgToPdfCommand } from './tools.js';
import {
    photoStudioMenuCommand,
    hdPhotoCommand,
    stylePhotoCommand,
    polaroidPhotoCommand,
    kolasePhotoCommand,
    cropPhotoCommand,
    rotatePhotoCommand,
    flipPhotoCommand,
    blurPhotoCommand,
    compressPhotoCommand,
    removeBgPhotoCommand,
    infoPhotoCommand,
    generateAiImageCommand,
    generateAiStickerCommand
} from './photo.js';
import { resolvePhotoStyleKey } from '../lib/photoStudio.js';
import { extractUrlsFromText } from '../lib/steviaLinkGuard.js';
import { isPdfSessionActive } from '../lib/steviaImgToPdf.js';
import {
    searchBooksKeyless,
    formatBooksReply,
    downloadBookDocument,
    searchArticlesKeyless,
    formatArticlesReply,
    downloadArticleDocument,
    searchMoviesKeyless,
    formatMoviesReply
} from '../lib/steviaSearch.js';
import {
    recordSteviaCall,
    recordCommandBurst,
    markUserTaskStart,
    markUserTaskEnd,
    getUserActiveTask,
    pickBusyScold,
    cleanDisplayUsername,
    isApologyMessage,
    isUserInAngryMode,
    resetUserTemper,
    pickForgivenessReply,
    recordIncomingCallSpam,
    recordBlockedCaller
} from '../lib/steviaTemper.js';
import {
    maybeSendSteviaReaction,
    maybeSendSteviaMoodSticker
} from '../lib/steviaExpressive.js';
import {
    recordPrivateChatInteraction
} from '../lib/steviaProactive.js';
import {
    saveLearnedAlias,
    resolveLearnedAlias,
    saveLearnedTerm,
    deleteLearnedEntry,
    getLearnedStats,
    formatLearnedKnowledgeText,
    buildLearnedKnowledgePromptHint,
    setPendingTeach,
    getPendingTeach,
    clearPendingTeach,
    parseTagPersonIntent,
    parseTeachAliasMessage,
    parseTeachTermMessage,
    resolveGroupMemberByName,
    formatWaMentionTag
} from '../lib/steviaLearning.js';
import {
    buildGroupKnowledgePromptHint,
    formatGroupRulesText,
    formatGroupNotesText,
    getGroupModConfig
} from '../lib/groupModeration.js';
import {
    recordGroupMessage,
    getRecentGroupContextLines,
    getGroupTopTopics,
    buildGroupDiscussionPromptHint,
    clearGroupContext,
    formatGroupTopicsText
} from '../lib/steviaGroupContext.js';

const SEARCH_SESSION_TTL = 15 * 60 * 1000;
const searchSessionsByMsgId = new Map();
const searchSessionsByUser = new Map();
const downloadingSearchKeys = new Set();

function cleanupSearchSessions() {
    const now = Date.now();
    for (const [k, v] of searchSessionsByMsgId.entries()) {
        if (now - v.createdAt > SEARCH_SESSION_TTL) searchSessionsByMsgId.delete(k);
    }
    for (const [k, v] of searchSessionsByUser.entries()) {
        if (now - v.createdAt > SEARCH_SESSION_TTL) searchSessionsByUser.delete(k);
    }
}

function saveSearchSession({ from, sender, type, query, results, sentMsg }) {
    if (!Array.isArray(results) || !results.length) return;
    cleanupSearchSessions();
    const session = { from, sender, type, query, results, createdAt: Date.now() };
    if (sentMsg?.key?.id) {
        searchSessionsByMsgId.set(sentMsg.key.id, session);
    }
    searchSessionsByUser.set(`${from}:${sender}`, {
        ...session,
        msgId: sentMsg?.key?.id || null
    });
}

function clearSearchUserSession(from, sender) {
    searchSessionsByUser.delete(`${from}:${sender}`);
}

export async function handleSteviaSearchSelection(sock, msg, from, sender, text, unwrappedMsg) {
    const trimmed = String(text || '').trim();
    if (!/^\d{1,2}$/.test(trimmed)) return false;

    cleanupSearchSessions();

    const contextInfo = unwrappedMsg?.extendedTextMessage?.contextInfo
        || msg?.message?.extendedTextMessage?.contextInfo;
    const quotedId = contextInfo?.stanzaId || null;

    let session = null;
    let matchedByQuote = false;

    if (quotedId && searchSessionsByMsgId.has(quotedId)) {
        session = searchSessionsByMsgId.get(quotedId);
        matchedByQuote = true;
    } else if (!quotedId) {
        const userSession = searchSessionsByUser.get(`${from}:${sender}`);
        if (userSession) session = userSession;
    }

    if (!session || !Array.isArray(session.results) || !session.results.length) {
        return false;
    }

    const choice = parseInt(trimmed, 10);
    if (choice < 1 || choice > session.results.length) {
        if (matchedByQuote) {
            await sock.sendMessage(from, {
                text: `❗ Pilih angka antara *1* sampai *${session.results.length}*.`
            }, { quoted: msg });
            return true;
        }
        return false;
    }

    const selected = session.results[choice - 1];

    // Video selection -> reuse downloaderCommand (.media <url>)
    if (session.type === 'video') {
        if (!selected?.url) {
            await sock.sendMessage(from, {
                text: '❌ Link video tidak ditemukan pada pilihan itu.'
            }, { quoted: msg });
            return true;
        }
        await downloaderCommand({ sock, msg, from, text: `.media ${selected.url}` });
        return true;
    }

    const lockKey = `${from}:${sender}:searchdl`;
    const activeTask = getUserActiveTask(from, sender);
    if (downloadingSearchKeys.has(lockKey) || activeTask) {
        const scold = await resolveDynamicBusyScold({
            from,
            senderJid: sender,
            label: activeTask?.label || 'siapin PDF',
            activeName: resolveSpeakerUsername(msg)
        });
        await sock.sendMessage(from, { text: scold }, { quoted: msg });
        return true;
    }

    downloadingSearchKeys.add(lockKey);
    markUserTaskStart(from, sender, session.type === 'buku' ? 'siapin PDF buku' : 'siapin PDF artikel');

    try {
        await sock.sendMessage(from, { react: { text: '⏳', key: msg.key } }).catch(() => {});
        const doc = session.type === 'buku'
            ? await downloadBookDocument(selected)
            : await downloadArticleDocument(selected);

        await sock.sendMessage(from, {
            document: doc.buffer,
            mimetype: doc.mimetype || 'application/pdf',
            fileName: doc.fileName || 'dokumen.pdf',
            caption: doc.caption
        }, { quoted: msg });

        await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (err) {
        console.error('❌ Gagal kirim PDF buku/artikel:', err.message);
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await sock.sendMessage(from, {
            text: `❌ Gagal mengunduh ${session.type === 'buku' ? 'buku' : 'artikel'}: ${err.message}`
        }, { quoted: msg });
    } finally {
        downloadingSearchKeys.delete(lockKey);
        markUserTaskEnd(from, sender);
    }

    return true;
}

const AI_CONFIG_FILE = path.resolve('./database/aichat_config.json');
const NIMBRUNG_COOLDOWN_MS = 180_000; // 3 menit antar nimbrung otomatis di grup
const NIMBRUNG_MIN_MESSAGES = 8;      // minimal 8 pesan non-command sebelum nimbrung lagi
const DIRECT_GROUP_COOLDOWN_MS = 4_000;
const DM_SEND_COOLDOWN_MS = 30_000;

const groupNimbrungState = new Map();
const dmSendCooldownMap = new Map();

export const ALL_PRIVATE_CHATS_KEY = '__ALL_PRIVATE__';

export function resolveAiConfigKey(chatId = '') {
    const raw = String(chatId || '').trim();
    if (!raw || raw === ALL_PRIVATE_CHATS_KEY) return ALL_PRIVATE_CHATS_KEY;
    return raw.endsWith('@g.us') ? raw : ALL_PRIVATE_CHATS_KEY;
}

export function loadAiChatConfig() {
    try {
        if (!fs.existsSync(AI_CONFIG_FILE)) return {};
        const parsed = JSON.parse(fs.readFileSync(AI_CONFIG_FILE, 'utf8'));
        const cfg = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        let mutated = false;
        const legacyPrivateKeys = Object.keys(cfg).filter(
            (k) => k && k !== ALL_PRIVATE_CHATS_KEY && !String(k).endsWith('@g.us')
        );
        if (legacyPrivateKeys.length > 0) {
            const mergedPrivate = { ...(cfg[ALL_PRIVATE_CHATS_KEY] || {}) };
            for (const oldKey of legacyPrivateKeys) {
                const oldEntry = cfg[oldKey];
                if (oldEntry && typeof oldEntry === 'object') {
                    Object.assign(mergedPrivate, oldEntry);
                }
                delete cfg[oldKey];
                mutated = true;
            }
            if (Object.keys(mergedPrivate).length > 0) {
                cfg[ALL_PRIVATE_CHATS_KEY] = mergedPrivate;
            }
        }
        if (mutated) {
            saveAiChatConfig(cfg);
        }
        return cfg;
    } catch {
        return {};
    }
}

function saveAiChatConfig(cfg) {
    try {
        const dbDir = path.dirname(AI_CONFIG_FILE);
        if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });
        fs.writeFileSync(AI_CONFIG_FILE, JSON.stringify(cfg, null, 2));
    } catch {}
}

export const STEVIA_MOOD_PRESETS = {
    santai: {
        label: 'Santai',
        hint: 'Nada chat: santai, akrab, ceplas-ceplos wajar kayak temen deket cewek umur 21an.'
    },
    kalem: {
        label: 'Kalem',
        hint: 'Nada chat: lembut, adem, perhatian sewajarnya, nggak buru-buru.'
    },
    ceria: {
        label: 'Ceria',
        hint: 'Nada chat: ramah, ringan, hangat, ceria sewajarnya tapi nggak lebay.'
    },
    serius: {
        label: 'Serius',
        hint: 'Nada chat: fokus, jelas, langsung ke intinya tanpa muter-muter, tetap santai bahasanya.'
    },
    humoris: {
        label: 'Humoris',
        hint: 'Nada chat: santai dan suka nyelipin candaan tipis yang nyambung, nggak garing.'
    }
};

function getJakartaTimeInfo() {
    const now = new Date();
    const tz = 'Asia/Jakarta';
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: tz,
        weekday: 'long',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    }).formatToParts(now);

    const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
    const hour = Number(map.hour) % 24;
    const minute = String(map.minute || '00').padStart(2, '0');
    const timeStr = `${String(hour).padStart(2, '0')}:${minute}`;

    const dayId = new Intl.DateTimeFormat('id-ID', { timeZone: tz, weekday: 'long' }).format(now);
    const dateId = new Intl.DateTimeFormat('id-ID', {
        timeZone: tz,
        day: 'numeric',
        month: 'long',
        year: 'numeric'
    }).format(now);

    let periodLabel = 'malam';
    if (hour >= 0 && hour < 4) periodLabel = 'dini hari, sudah larut sekali dan waktunya tidur';
    else if (hour >= 4 && hour < 11) periodLabel = 'pagi';
    else if (hour >= 11 && hour < 15) periodLabel = 'siang';
    else if (hour >= 15 && hour < 18) periodLabel = 'sore';
    else if (hour >= 18 && hour < 22) periodLabel = 'malam';
    else periodLabel = 'larut malam, sudah waktunya istirahat atau tidur';

    return { hour, minute, timeStr, dayId, dateId, periodLabel };
}

function buildJakartaTimePromptHint() {
    const { dayId, timeStr, periodLabel } = getJakartaTimeInfo();
    return `Sekarang: ${dayId} ${timeStr} WIB (${periodLabel}).`;
}

function buildSteviaFictionalLifeHint() {
    const { hour } = getJakartaTimeInfo();
    let currentActivity = 'santai di kamar kos';
    if (hour >= 0 && hour < 5) currentActivity = 'udah agak ngantuk di kamar, udah larut banget';
    else if (hour >= 5 && hour < 11) currentActivity = 'baru siap-siap pagi di kosan';
    else if (hour >= 11 && hour < 15) currentActivity = 'lagi istirahat siang di kosan';
    else if (hour >= 15 && hour < 18) currentActivity = 'lagi santai sore di kosan';
    else if (hour >= 23) currentActivity = 'udah mulai ngantuk di kasur';
    else currentActivity = 'lagi rebahan malam di kosan';

    return `Kamu Stevia, cewek 21 tahun yang ngekos di Jakarta sambil kuliah dan freelance. Lagi ${currentActivity}. Ngobrolnya santai kayak cewek 21 tahun di WhatsApp (bukan bot/AI).`;
}

export function resolveSpeakerUsername(msg, fallbackName = '') {
    const pushClean = cleanDisplayUsername(msg?.pushName);
    if (pushClean) return pushClean;

    const fbClean = cleanDisplayUsername(fallbackName);
    if (fbClean) return fbClean;

    const senderJid = msg?.key?.participant || msg?.key?.remoteJid || '';
    const altJid = msg?.key?.participantAlt || '';

    if (isOwner(senderJid, altJid)) {
        return OWNER_NAME;
    }

    try {
        const userDB = getAllUserData();
        const key = resolveToMainId(senderJid, altJid);
        if (key && userDB[key]) {
            const dbName = cleanDisplayUsername(userDB[key].name || userDB[key].pushName);
            if (dbName) return dbName;
        }
    } catch {}

    const cached = cleanDisplayUsername(getCachedContactName([senderJid, altJid, msg?.key?.remoteJid]));
    if (cached) return cached;

    return '';
}

export function normalizeBotName(raw = '') {
    const cleaned = String(raw || '')
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 32);
    return cleaned || 'Stevia';
}

function escapeRegexChars(str = '') {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildBotNameRegexSource(botName = 'Stevia') {
    const clean = normalizeBotName(botName);
    const names = new Set(['stevia', 'stevi']);
    const lowerClean = clean.toLowerCase();
    if (lowerClean && lowerClean !== 'stevia') {
        names.add(escapeRegexChars(lowerClean));
    }
    return `(?:${Array.from(names).join('|')})`;
}

export function resolveBotIdentity(sock = null, from = '') {
    const prefs = from ? getChatAiPrefs(from) : { botName: 'Stevia', voiceProfile: 'stevia' };
    const ctxBotName = sock?._botContext?.getBotName?.();
    const ctxVoice = sock?._botContext?.getVoiceProfile?.();
    const botName = normalizeBotName(ctxBotName !== undefined && ctxBotName !== '' ? ctxBotName : prefs.botName);
    const voiceProfile = normalizeVoiceProfile(ctxVoice || prefs.voiceProfile || 'stevia');
    const isMale = voiceProfile === 'male';
    const isCustomName = botName.toLowerCase() !== 'stevia';
    const triggerSlug = botName.toLowerCase().replace(/[^a-z0-9]/g, '');
    return { botName, voiceProfile, isMale, isCustomName, triggerSlug };
}

export function sanitizeSteviaUserReply(reply = '', username = '', { isLongForm = false, ensureName = false, botName = 'Stevia' } = {}) {
    let text = String(reply || '').trim();
    if (!text) return '';
    const cleanName = cleanDisplayUsername(username);
    const safeBotName = normalizeBotName(botName);
    const isCustomBot = safeBotName.toLowerCase() !== 'stevia';
    const botPatternSrc = isCustomBot
        ? `(?:${escapeRegexChars(safeBotName)}|stevia|stevi)`
        : '(?:stevia|stevi)';
    const botPrefixRe = new RegExp(`^(?:\\[?\\s*(?:~\\s*)?(?:dari\\s+[^\\]]+|${botPatternSrc}|assistant|ai|bot)\\s*\\]?\\s*:\\s*)+`, 'i');

    // -1. Bersihkan bocoran awalan nama pengirim ("joey: ...") atau ID numerik mention ("@98321163149341" / "98321163149341")
    text = text
        .replace(botPrefixRe, '')
        .replace(/^\[?\s*(?:~\s*)?([a-zA-Z][a-zA-Z0-9_.\s]{0,22})\s*\]?\s*:\s+(?=\S)/, (full, prefix) => {
            const p = String(prefix || '').trim().toLowerCase();
            if (/^(?:catatan|contoh|tips|info|note|penting|hasil|langkah|jawab|jawaban|artinya|maksudnya|misal|misalnya|alasannya|solusi|saran|opsi|step|poin|bagian|bab|judul|tema|pesan)$/.test(p)) {
                return full;
            }
            return '';
        })
        .replace(/@\d{5,}(?:@[a-z.]+)?/gi, '')
        .replace(/^[,.\-–—:;\s]+/, '')
        .trim();

    if (cleanName) {
        const escPrefix = escapeRegexChars(cleanName);
        text = text.replace(new RegExp(`^\\[?\\s*~?\\s*${escPrefix}\\s*\\]?\\s*:\\s*`, 'i'), '').trim();
    }

    // 0. Cegah model kecil mengaku bernama seperti lawan bicara (mis. "Aku PJG" padahal nama user pjg)
    const selfCheckRe = new RegExp(`^(?:${botPatternSrc})$`, 'i');
    if (cleanName && !selfCheckRe.test(cleanName)) {
        const escapedName = escapeRegexChars(cleanName);
        text = text.replace(new RegExp(`\\b(aku|namaku|nama\\s+aku)\\s+${escapedName}\\b`, 'gi'), `$1 ${safeBotName}`);
    }

    // 1. Lindungi penyebutan diri sendiri yang sah ("aku Stevia/Yuji", "namaku Stevi/Yuji", dll.)
    const savedSelf = [];
    const protectPattern = new RegExp(`\\b(aku|namaku|namanya|namamu|nama\\s+aku|nama\\s+kamu|panggil(?:\\s+aku)?|manggil|sebut(?:\\s+aku)?|kenalin(?:\\s+aku)?|memang|beneran|asli|dibilang|dikira|bukan)\\s+(?:memang\\s+|aja\\s+|juga\\s+)?${botPatternSrc}\\b`, 'gi');
    text = text.replace(protectPattern, (match) => {
        const idx = savedSelf.length;
        savedSelf.push(match);
        return `__SELFREF_${idx}__`;
    });

    // 2. Ganti setiap panggilan keliru nama bot yang ditujukan ke lawan bicara menjadi username asli
    const replaceVocative = (replacement) => (cleanName ? replacement : '');
    const vocStartRe = new RegExp(`^((?:hai+|halo+|hallo+|hei+|hey+|eh+|oh+|maaf|sorry|makasih|terima\\s+kasih|iya+|ya+|wah+|duh+|aduh+|oke+|ok|hmm+|haha+|hehe+|wkwk+|nah+|sip|baik)\\s*,?\\s*)?\\b${botPatternSrc}\\b(?=\\s*[,!?]|\\s+(?:kamu|kalian|jangan|mau|bisa|lagi|udah|gimana|kenapa|tadi|tapi|kok|ya|nih)\\b)`, 'i');
    text = text.replace(
        vocStartRe,
        (_, lead = '') => {
            if (!cleanName) return lead ? lead.replace(/,\s*$/, ', ') : '';
            return `${lead || ''}${cleanName}`;
        }
    );
    text = text.replace(
        new RegExp(`,\\s*${botPatternSrc}\\b(?=\\s*[,!?.]|$)`, 'gi'),
        () => (cleanName ? `, ${cleanName}` : '')
    );
    text = text.replace(
        new RegExp(`\\b(hai+|halo+|hallo+|hei+|hey+|maaf|sorry|makasih|iya+|ya|dong|deh|nih|sih|kok|kan|lho|lo)\\s+${botPatternSrc}\\b(?=\\s*[,!?.]|$)`, 'gi'),
        (_, w) => (cleanName ? `${w} ${cleanName}` : w)
    );
    text = text.replace(
        new RegExp(`([.!?]\\s+)${botPatternSrc}\\b(?=\\s*[,!?]|\\s+(?:kamu|udah|lagi|mau|bisa|gimana|jangan)\\b)`, 'gi'),
        (_, p) => (cleanName ? `${p}${cleanName}` : p)
    );
    text = text.replace(
        new RegExp(`\\s+\\b${botPatternSrc}\\b([?!.]*)$`, 'i'),
        (_, end) => replaceVocative(` ${cleanName}${end}`) || end
    );

    // Pulihkan referensi diri sendiri
    text = text.replace(/__SELFREF_(\d+)__/g, (_, idx) => savedSelf[Number(idx)] || '');
    text = text
        .replace(/\s+,/g, ',')
        .replace(/,\s*,+/g, ',')
        .replace(/\s+/g, ' ')
        .replace(/\s+([,!?.;:])/g, '$1')
        .trim();

    // 3. Pastikan username pengirim disebut secara natural bila model belum menyebutnya
    if (ensureName && !isLongForm && cleanName) {
        const lowerText = text.toLowerCase();
        const lowerName = cleanName.toLowerCase();
        if (!lowerText.includes(lowerName)) {
            const interjMatch = text.match(/^(Maaf|Iya|Ya|Hai+|Halo+|Hallo+|Hei+|Hey+|Oke+|Ok|Wah+|Duh+|Aduh+|Lah+|Eh+|Oh+|Hmm+|Haha+|Hehe+|Nah+|Sip|Makasih|Terima\s+kasih|Sama-sama|Baik|Aman|Santai|Pagi|Siang|Sore|Malam|Malem)(\s*[,!]?\s+)(.+)$/i);
            if (interjMatch) {
                const [, head, sep, rest] = interjMatch;
                if (sep.includes('!')) {
                    text = `${head}! ${cleanName}, ${rest.charAt(0).toLowerCase()}${rest.slice(1)}`;
                } else {
                    text = `${head} ${cleanName}, ${rest.charAt(0).toLowerCase()}${rest.slice(1)}`;
                }
            } else {
                const firstPunctIdx = text.search(/[.!?]/);
                if (firstPunctIdx > 0) {
                    const before = text.slice(0, firstPunctIdx).trim().replace(/,$/, '');
                    const after = text.slice(firstPunctIdx);
                    text = `${before}, ${cleanName}${after}`;
                } else {
                    text = `${text.replace(/,$/, '')}, ${cleanName}.`;
                }
            }
        }
    }

    const cleaned = text
        .replace(/,\s*,+/g, ',')
        .replace(/\s+/g, ' ')
        .replace(/\s+([,!?.;:])/g, '$1')
        .trim();

    return isLongForm ? cleaned : softenFormalIndonesian(cleaned);
}

export function softenFormalIndonesian(input = '') {
    let text = String(input || '').trim();
    if (!text) return '';

    const matchCase = (src, lowerTarget) => {
        if (!src) return lowerTarget;
        const first = src.charAt(0);
        if (first >= 'A' && first <= 'Z') {
            return lowerTarget.charAt(0).toUpperCase() + lowerTarget.slice(1);
        }
        return lowerTarget;
    };

    // Buang pembuka kalimat khas buku/CS yang kaku
    text = text.replace(
        /(^|[.!?]\s+)(?:oleh\s+karena\s+itu|oleh\s+sebab\s+itu|dengan\s+demikian|selain\s+itu|pada\s+dasarnya|perlu\s+diketahui|sebagai\s+tambahan|baiklah|tentu\s+saja)\s*,?\s+/gi,
        (_, lead) => lead
    );
    // Pastikan huruf pertama setelah pembuka dibuang tetap kapital kalau sebelumnya huruf besar
    text = text.replace(/(^|[.!?]\s+)([a-z])/g, (_, lead, ch) => `${lead}${ch.toUpperCase()}`);

    // Ubah pertanyaan kaku "Apakah ..." di awal kalimat menjadi lebih natural
    text = text.replace(/(^|[.!?]\s+)Apakah\s+(?!(?:yang|ini|itu)\b)([a-zA-Z])/gi, (_, lead, ch) => `${lead}${ch.toUpperCase()}`);

    // Ganti kata ganti formal (Saya/Anda) dengan tetap menjaga kapital hanya di awal kalimat
    text = text
        .replace(/(^|[.!?]\s+)(?:Saya|Anda)\b/g, (m, lead) => `${lead}${/Saya/i.test(m) ? 'Aku' : 'Kamu'}`)
        .replace(/\bsaya\b/gi, 'aku')
        .replace(/\banda\b/gi, 'kamu');

    // Padanan kata sehari-hari yang aman 1-ke-1 tanpa merusak struktur kalimat
    text = text
        .replace(/\bterima\s+kasih\b/gi, (m) => matchCase(m, 'makasih'))
        .replace(/\bmohon\s+maaf\b/gi, (m) => matchCase(m, 'maaf'))
        .replace(/\btidak\s+apa[-\s]+apa\b/gi, (m) => matchCase(m, 'nggak papa'))
        .replace(/\btidak\s+tahu\b/gi, (m) => matchCase(m, 'nggak tau'))
        .replace(/\btidak\b/gi, (m) => matchCase(m, 'nggak'))
        .replace(/\bsudah\b/gi, (m) => matchCase(m, 'udah'))
        .replace(/\bmengapa\b/gi, (m) => matchCase(m, 'kenapa'))
        .replace(/\bbagaimana\b/gi, (m) => matchCase(m, 'gimana'))
        .replace(/\bhanya\b/gi, (m) => matchCase(m, 'cuma'))
        .replace(/\b(?:tetapi|namun)\b/gi, (m) => matchCase(m, 'tapi'))
        .replace(/\bjika\b/gi, (m) => matchCase(m, 'kalau'))
        .replace(/\bagar\b/gi, (m) => matchCase(m, 'biar'))
        .replace(/\bsaja\b/gi, (m) => matchCase(m, 'aja'))
        .replace(/\bsepertinya\b/gi, (m) => matchCase(m, 'kayaknya'))
        .replace(/\bseperti\s+ini\b/gi, (m) => matchCase(m, 'kayak gini'))
        .replace(/\bseperti\s+itu\b/gi, (m) => matchCase(m, 'kayak gitu'))
        .replace(/\bseperti\b/gi, (m) => matchCase(m, 'kayak'));

    return text
        .replace(/\s+,/g, ',')
        .replace(/,\s*,+/g, ',')
        .replace(/\s+/g, ' ')
        .replace(/\s+([,!?.;:])/g, '$1')
        .trim();
}

export function repairRoboticSteviaReply(reply = '', userPrompt = '', chatId = '') {
    const text = String(reply || '').trim();
    const isBrokenOrRobotic = !text
        || /\b(?:terlihat\s+sibuk|salah\s+paham|menjelaskan\s+ulang|sebagai\s+(?:ai|model\s+bahasa|asisten)|aku\s+di\s+sini\s+untuk\s+membantu|ada\s+yang\s+bisa\s+(?:aku|saya)\s+bantu)\b/i.test(text);
    if (!isBrokenOrRobotic) return text;

    const p = String(userPrompt || '').toLowerCase();
    if (/\b(?:cantik|cakep|manis|imut|lucu|keren|gemes|ganteng|baik\s+banget)\b/i.test(p)) {
        return pickNonRepeating(chatId, 'fallback_compliment', [
            'Hehe makasih ya, bisa aja deh kamu.',
            'Waduh, tiba-tiba muji gini ada maunya nih?',
            'Haha makasih lho, jadi agak salting dikit nih.',
            'Dih, baru sadar ya? Hehe bercanda kok, makasih!'
        ]);
    }
    if (/\b(?:jelek|burik|bego|bodoh|tolol|goblok|galak|nyebelin|judes|bawel|jahat|aneh|gila|rese)\b/i.test(p)) {
        return pickNonRepeating(chatId, 'fallback_tease', [
            'Lah kok ngatain sih, jahat banget deh!',
            'Dih, enak aja bilang gitu. Emang udah pernah liat aslinya?',
            'Heh, mulutnya dijaga dikit dong, main ngatain aja nih.',
            'Ye, gitu amat ngomongnya. Awas aja nanti nyariin lho!'
        ]);
    }
    if (/\b(?:maaf|sori|sorry|salah|marah|ngambek|kesel)\b/i.test(p)) {
        return pickNonRepeating(chatId, 'fallback_mood', [
            'Iya santai aja kok, nggak usah dipikirin banget.',
            'Aman kok, aku udah nggak kenapa-napa.',
            'Udah ah, santai aja kali kayak biasanya.'
        ]);
    }
    if (/\?/.test(p)) {
        return pickNonRepeating(chatId, 'fallback_q', [
            'Hmm gimana ya, maksud kamu gimana nih sebenernya?',
            'Lho kok nanya gitu, emangnya kenapa tiba-tiba?',
            'Bentar deh, aku agak bingung sama maksud kamu barusan.'
        ]);
    }
    return pickNonRepeating(chatId, 'fallback_misc', [
        'Iya sih, terus gimana kelanjutannya?',
        'Oh gitu, emangnya kenapa tiba-tiba ngomong gitu?',
        'Haha ada-ada aja sih kamu nih.'
    ]);
}

export function resolveTemperUserKey(msg, fallbackJid = '') {
    const rawCandidates = [
        msg?.key?.participantAlt,
        msg?.key?.remoteJidAlt,
        msg?.key?.participant,
        msg?.key?.remoteJid,
        fallbackJid
    ].filter(Boolean);
    for (const cand of rawCandidates) {
        try {
            const mainId = resolveToMainId(cand);
            if (mainId) return mainId;
        } catch {}
    }
    for (const cand of rawCandidates) {
        const cleaned = String(cand).split('@')[0].split(':')[0];
        if (/^\d{7,16}$/.test(cleaned)) return cleaned;
    }
    return String(rawCandidates[0] || fallbackJid || 'anon');
}

export async function sendTemperReply({ sock, msg, from, temper }) {
    if (!temper) return false;
    if (temper.silent) return true;
    const fallbackText = String(temper.reply || '').trim();
    if (!fallbackText) return true;

    const prefs = getChatAiPrefs(from);
    const botIdentity = resolveBotIdentity(sock, from);
    const isGroup = from.endsWith('@g.us');
    const triggerNgambekExpressive = () => {
        if (prefs.expressiveMode === false) return;
        maybeSendSteviaReaction({ sock, from, msg, category: 'ngambek', force: temper.level >= 2 }).catch(() => {});
        maybeSendSteviaMoodSticker({
            sock,
            from,
            msg,
            category: 'ngambek',
            probability: temper.level >= 2 ? 0.45 : 0.25
        }).catch(() => {});
    };

    if (temper.useVn) {
        const stopRecording = startBriefRecordingPresence(sock, from);
        const isAngry = (temper.emotion || 'angry') === 'angry';
        const variantSpeed = temper.speed || Math.min(1.15, Math.max(1.06, 1.07 + ((temper.variantIdx || 0) % 5) * 0.02));
        const useSpeed = prefs.speechSpeed
            ? (isAngry ? Math.min(1.28, prefs.speechSpeed * 1.08) : prefs.speechSpeed)
            : variantSpeed;
        console.log(`😡 ${botIdentity.botName} Angry VN [varian ${(temper.variantIdx >= 0 ? temper.variantIdx : 0) + 1}/10 · call #${temper.count || '-'} · ${botIdentity.voiceProfile}] ke ${from}`);
        try {
            const vn = isAngry && temper.poolType && temper.variantIdx >= 0
                ? await getOrCreateAngryVn({
                    poolType: temper.poolType,
                    index: temper.variantIdx,
                    text: temper.rawReply || fallbackText,
                    speed: variantSpeed,
                    sid: prefs.speakerId,
                    voiceProfile: botIdentity.voiceProfile,
                    priority: 'high',
                    allowAnyCached: true
                })
                : await synthesizeVoiceNoteOpus(fallbackText, {
                    sid: prefs.speakerId,
                    voiceProfile: botIdentity.voiceProfile,
                    speed: useSpeed,
                    emotion: isAngry ? 'angry' : 'neutral',
                    cfgStrength: isAngry ? 2.10 : null,
                    maxChars: 550
                });
            stopRecording?.();
            await sock.sendMessage(from, {
                audio: vn.buffer,
                mimetype: vn.mimetype,
                ptt: true
            }, { quoted: msg });
            triggerNgambekExpressive();
            return true;
        } catch (err) {
            stopRecording?.();
            console.warn(`⚠️ Gagal kirim VN marah ${botIdentity.botName}, fallback teks:`, err.message);
        }
    }

    const level = Number(temper.level || 1);
    const callCount = Number(temper.count || 2);
    const dynamicAngry = await generateDynamicLocalChatReply({
        from,
        prompt: level >= 2
            ? `User ini sudah spam/manggil kamu berulang kali (${callCount}x) tanpa jeda jelas. Balas dengan marah kesal yang natural, agak ketus dan tegas menyuruh berhenti spam, 1-2 kalimat singkat. Jangan sebut nama siapa pun, pakai "aku" dan "kamu", dan jangan terdengar seperti robot.`
            : `User ini mulai manggil/spam kamu berturut-turut (${callCount}x). Balas dengan nada agak kesal atau nyindir santai biar nggak spam, 1-2 kalimat singkat. Jangan sebut nama siapa pun, pakai "aku" dan "kamu".`,
        system: buildSteviaSystemPrompt(STEVIA_CHAT_SYSTEM, { mood: prefs.mood, isGroup, chatId: from, botName: botIdentity.botName, voiceProfile: botIdentity.voiceProfile }),
        botName: botIdentity.botName,
        maxTokens: 85,
        temperature: 0.9,
        maxSentences: 2,
        timeoutMs: 18_000,
        skipIfBusy: true
    });
    const finalText = dynamicAngry || fallbackText;
    console.log(`💬 ${botIdentity.botName} Angry Chat [${dynamicAngry ? 'AI lokal' : 'template'} · call #${temper.count || '-'}] ke ${from}`);
    await sock.sendMessage(from, { text: finalText }, { quoted: msg });
    triggerNgambekExpressive();
    return true;
}

// ==========================================
// RESPON MINTA MAAF & LULUH STEVIA
// ==========================================
export async function handleSteviaApology({ sock, msg, from, senderJid, senderName = 'Kamu', text = '' }) {
    const temperKey = resolveTemperUserKey(msg, senderJid);
    resetUserTemper(from, temperKey);
    const fallbackReply = pickForgivenessReply(senderName, from);
    const prefs = getChatAiPrefs(from);
    const botIdentity = resolveBotIdentity(sock, from);
    const isGroup = from.endsWith('@g.us');
    const cleanName = cleanDisplayUsername(senderName);

    const dynamicForgive = await generateDynamicLocalChatReply({
        from,
        prompt: `Lawan bicaramu baru minta maaf: "${String(text || 'maaf').slice(0, 120)}". Balas dengan nada mulai luluh, sedikit ngambek manis (tsundere santai), tapi tetap memaafkan dengan hangat dalam 1-2 kalimat singkat. Jangan kaku dan jangan pakai Saya/Anda.`,
        system: buildSteviaSystemPrompt(STEVIA_CHAT_SYSTEM, { mood: prefs.mood, senderJid, senderName: cleanName, isGroup, chatId: from, promptText: text, botName: botIdentity.botName, voiceProfile: botIdentity.voiceProfile }),
        senderName: cleanName,
        botName: botIdentity.botName,
        maxTokens: 85,
        temperature: 0.88,
        maxSentences: 2,
        timeoutMs: 18_000,
        skipIfBusy: true
    });
    const replyText = dynamicForgive || fallbackReply;

    const triggerLuluhExpressive = () => {
        if (prefs.expressiveMode === false) return;
        maybeSendSteviaReaction({ sock, from, msg, category: 'luluh', force: true }).catch(() => {});
        maybeSendSteviaMoodSticker({ sock, from, msg, category: 'luluh', probability: 0.75 }).catch(() => {});
    };

    // Balasan luluh/memaafkan: bisa Chat atau VN sesuai preferensi user
    const preferVn = prefs.replyMode === 'vn' || (prefs.replyMode !== 'chat' && Math.random() < 0.5);
    if (preferVn) {
        const stopRecording = startBriefRecordingPresence(sock, from);
        try {
            const vn = await synthesizeVoiceNoteOpus(replyText, {
                sid: prefs.speakerId,
                voiceProfile: botIdentity.voiceProfile,
                speed: 1.02,
                emotion: 'relieved',
                maxChars: 320
            });
            stopRecording?.();
            await sock.sendMessage(from, {
                audio: vn.buffer,
                mimetype: vn.mimetype,
                ptt: true
            }, { quoted: msg });
            triggerLuluhExpressive();
            console.log(`🌸 ${botIdentity.botName} luluh & memaafkan ${senderName} (${from}) via VN.`);
            return true;
        } catch (err) {
            stopRecording?.();
            console.warn(`⚠️ Gagal kirim VN maaf ${botIdentity.botName}, fallback teks:`, err.message);
        }
    }

    console.log(`🌸 ${botIdentity.botName} luluh & memaafkan ${senderName} (${from}) via Chat (${dynamicForgive ? 'AI lokal' : 'template'}).`);
    await sock.sendMessage(from, { text: replyText }, { quoted: msg });
    triggerLuluhExpressive();
    return true;
}

// ==========================================
// INCOMING CALL & VIDEO CALL REJECT + SMART VN + AUTO-BLOCK
// ==========================================
export async function handleIncomingCallReject({ sock, call }) {
    if (!call || !call.id || !call.from) return;
    const callerJid = call.from;
    const isVideo = Boolean(call.isVideo);
    const callerNumber = callerJid.split('@')[0].split(':')[0];

    let callerName = '';
    try {
        const resolved = await resolveMemberDisplayName({
            sock,
            participant: callerJid,
            phoneNumber: callerNumber
        });
        callerName = resolved?.displayName || '';
    } catch {}

    const result = recordIncomingCallSpam(callerJid, isVideo, callerName);
    console.log(`📵 Penolakan panggilan ${isVideo ? 'Video' : 'Suara'} ke ${callerJid} (call spam #${result.count}).`);

    const botIdentity = resolveBotIdentity(sock, callerJid);
    // Kirim pesan VN penolakan ke chat pemanggil
    try {
        const vn = await synthesizeVoiceNoteOpus(result.text, {
            voiceProfile: botIdentity.voiceProfile,
            speed: result.speed,
            emotion: result.emotion,
            maxChars: 400
        });
        await sock.sendMessage(callerJid, {
            audio: vn.buffer,
            mimetype: vn.mimetype,
            ptt: true
        });
        console.log(`🎙️ VN penolakan call terkirim ke ${callerJid}: "${result.text}"`);
    } catch (err) {
        console.warn(`⚠️ Gagal generate VN penolakan call, fallback teks:`, err.message);
        await sock.sendMessage(callerJid, { text: result.text }).catch(() => {});
    }

    // Jika sudah mencapai 5x atau lebih berturut-turut -> Blokir nomor pengguna
    if (result.shouldBlock) {
        console.log(`🚫 Memblokir nomor ${callerJid} karena spam call 5x berturut-turut!`);
        setTimeout(async () => {
            try {
                await sock.updateBlockStatus(callerJid, 'block');
                recordBlockedCaller({
                    jid: callerJid,
                    name: callerName,
                    isVideo,
                    reason: `Spam ${isVideo ? 'Video Call' : 'Call'} ${result.count}x berturut-turut`
                });
                console.log(`✅ Nomor ${callerJid} berhasil diblokir.`);
            } catch (blockErr) {
                console.error(`❌ Gagal blokir nomor ${callerJid}:`, blockErr.message);
            }
        }, 1500);
    }
}

function buildSteviaSystemPrompt(baseSystem, { mood = 'santai', senderJid = '', senderName = '', isGroup = false, chatId = '', promptText = '', includeGroupTopics = true, botName = 'Stevia', voiceProfile = 'stevia' } = {}) {
    const safeBotName = normalizeBotName(botName);
    const safeVoiceProfile = normalizeVoiceProfile(voiceProfile);
    const isMale = safeVoiceProfile === 'male';
    const isCustomBot = safeBotName.toLowerCase() !== 'stevia';

    let adaptedBase = String(baseSystem || '');
    if (isCustomBot) {
        adaptedBase = adaptedBase
            .replace(/\bStevia\b/g, safeBotName)
            .replace(/\bStevi\b/g, safeBotName);
    }
    if (isMale) {
        adaptedBase = adaptedBase
            .replace(/temen cewek 21 tahun/gi, 'temen cowok 21 tahun')
            .replace(/cewek 21 tahun/gi, 'cowok 21 tahun')
            .replace(/cewek muda/gi, 'cowok muda')
            .replace(/suara cewek/gi, 'suara cowok');
    }

    const lifeHint = buildSteviaFictionalLifeHint();
    const timeHint = buildJakartaTimePromptHint();
    const moodHint = STEVIA_MOOD_PRESETS[mood]?.hint || STEVIA_MOOD_PRESETS.santai.hint;
    const memHint = senderJid ? buildMemoryPromptHint(senderJid) : '';
    const todoHint = senderJid ? buildTodoPromptHint(senderJid) : '';
    const learnedHint = buildLearnedKnowledgePromptHint(chatId || senderJid, promptText);
    const groupFaqHint = buildGroupKnowledgePromptHint(chatId, promptText);
    const groupDiscussionHint = (isGroup && chatId && includeGroupTopics) ? buildGroupDiscussionPromptHint(chatId, promptText) : '';
    const cleanSender = cleanDisplayUsername(senderName);
    const personaNote = isMale
        ? `Kamu adalah ${safeBotName}, cowok 21 tahun yang ramah, santai, asik diajak ngobrol.`
        : `Kamu adalah ${safeBotName}, cewek 21 tahun yang ramah, santai, asik diajak ngobrol.`;
    const userHint = (isGroup && cleanSender)
        ? `Namamu ${safeBotName}. ${personaNote} Yang lagi chat sama kamu sekarang namanya "${cleanSender}" (jangan pernah ngaku bernama "${cleanSender}" dan jangan panggil dia ${safeBotName}). Pakai "aku" dan "kamu" aja yang santai.`
        : `Namamu ${safeBotName}. ${personaNote} Jawab langsung ke dia pakai "aku" dan "kamu" yang akrab dan wajar, nggak usah sebut namanya di tiap kalimat.`;
    return [adaptedBase, lifeHint, userHint, timeHint, moodHint, memHint, todoHint, learnedHint, groupFaqHint, groupDiscussionHint].filter(Boolean).join('\n');
}

async function generateDynamicLocalChatReply({
    from = '',
    prompt = '',
    system = '',
    senderName = '',
    botName = 'Stevia',
    maxTokens = 85,
    temperature = 0.85,
    maxSentences = 2,
    timeoutMs = 18_000,
    skipIfBusy = true
} = {}) {
    if (!prompt || (skipIfBusy && isLocalAIBusy())) return '';
    const cleanName = cleanDisplayUsername(senderName);
    const applySanitizer = (raw) => sanitizeSteviaUserReply(raw, cleanName, { ensureName: false, botName });
    try {
        const { reply } = await askLocalAI({
            chatId: from || 'stevia_dyn',
            prompt,
            system: system || STEVIA_CHAT_SYSTEM,
            maxTokens,
            temperature,
            maxSentences,
            keepHistory: false,
            timeoutMs,
            skipIfBusy,
            postProcessReply: applySanitizer
        });
        return applySanitizer(reply);
    } catch {
        return '';
    }
}

async function resolveDynamicQuickReply({ from, prompt, senderName = '', isGroup = false, senderJid = '', mood = 'santai', fallbackReply = '', botName = 'Stevia', voiceProfile = 'stevia' }) {
    if (!fallbackReply) return '';
    const cleanName = cleanDisplayUsername(senderName);
    const recentCtx = isGroup ? getRecentGroupContextLines(from, 5).join('\n') : '';
    const lastReply = getLastLocalAIReply(from);
    const antiRepeat = lastReply
        ? `Jangan mengulang atau meniru kalimat sebelumnya: "${String(lastReply).slice(0, 80)}".`
        : 'Gunakan variasi kalimat yang segar dan natural.';
    const fullPrompt = [
        recentCtx ? `Obrolan grup barusan:\n${recentCtx}` : '',
        cleanName && isGroup ? `[Dari ${cleanName}]: ${prompt}` : prompt,
        `Balas singkat dan santai 1 kalimat sesuai waktu sekarang. ${antiRepeat}`
    ].filter(Boolean).join('\n\n');

    const dynamic = await generateDynamicLocalChatReply({
        from,
        prompt: fullPrompt,
        system: buildSteviaSystemPrompt(STEVIA_CHAT_SYSTEM, { mood, senderJid, senderName: cleanName, isGroup, chatId: from, promptText: prompt, botName, voiceProfile }),
        senderName: cleanName,
        botName,
        maxTokens: 75,
        temperature: 0.88,
        maxSentences: 2,
        timeoutMs: 18_000,
        skipIfBusy: true
    });
    return dynamic || fallbackReply;
}

async function resolveDynamicBusyScold({ from, senderJid = '', label = 'tugas', activeName = '', botName = 'Stevia', voiceProfile = 'stevia' }) {
    const fallback = pickBusyScold(label, `${from}:${senderJid}`, activeName);
    const prefs = getChatAiPrefs(from);
    const isGroup = from.endsWith('@g.us');
    const dynamic = await generateDynamicLocalChatReply({
        from,
        prompt: `User ini masih nyuruh/ngechat terus padahal kamu lagi sibuk ${label}. Balas ngomel singkat 1 kalimat santai nyuruh sabar tunggu selesai. Jangan sebut nama siapa pun, pakai "aku" dan "kamu".`,
        system: buildSteviaSystemPrompt(STEVIA_CHAT_SYSTEM, { mood: prefs.mood, senderJid, senderName: activeName, isGroup, chatId: from, botName, voiceProfile }),
        senderName: activeName,
        botName,
        maxTokens: 65,
        temperature: 0.9,
        maxSentences: 1,
        timeoutMs: 12_000,
        skipIfBusy: true
    });
    return dynamic || fallback;
}

function getSenderIdFromMsg(msg, fallback = '') {
    const jid = msg?.key?.participant || msg?.key?.remoteJid || fallback || '';
    return String(jid).split('@')[0].split(':')[0];
}

export function getChatAiPrefs(from) {
    const cfg = loadAiChatConfig();
    const key = resolveAiConfigKey(from);
    const entry = cfg[key] || {};
    const rawMode = entry.replyMode;
    const mode = ['chat', 'vn', 'auto', 'auto_1_2', 'auto_1_4'].includes(rawMode)
        ? (rawMode === 'auto_1_4' ? 'auto' : rawMode)
        : 'auto';
    const mood = STEVIA_MOOD_PRESETS[entry.mood] ? entry.mood : 'santai';
    const rawSid = Number(entry.speakerId);
    const speakerId = Number.isFinite(rawSid) ? Math.max(0, Math.min(9, Math.round(rawSid))) : null;
    const rawSpeed = Number(entry.speechSpeed);
    const speechSpeed = Number.isFinite(rawSpeed) ? Math.max(0.5, Math.min(2.0, rawSpeed)) : null;
    const botName = normalizeBotName(entry.botName);
    const voiceProfile = normalizeVoiceProfile(entry.voiceProfile);
    return {
        autoReply: entry.autoReply !== false,               // default ON (PC & reply/mention di grup)
        nimbrung: entry.nimbrung !== false,                 // default ON (nimbrung di grup)
        expressiveMode: entry.expressiveMode !== false,     // default ON (react emoji & stiker ekspresif)
        proactiveGreeting: entry.proactiveGreeting !== false, // default ON (sapaan pagi/malam PC)
        replyMode: mode,                                    // 'auto' (1 VN : 4 Chat) | 'auto_1_2' (1 VN : 2 Chat) | 'chat' | 'vn'
        mood,                                               // 'santai' | 'kalem' | 'ceria' | 'serius' | 'humoris'
        speakerId,                                          // null = pakai default SUPERTONIC_SID (4)
        speechSpeed,                                        // null = pakai default (1.05x)
        botName,                                            // default 'Stevia'
        voiceProfile                                        // 'stevia' (cewek) | 'male' (cowo)
    };
}

export function updateChatAiPrefs(from, patch) {
    const cfg = loadAiChatConfig();
    const key = resolveAiConfigKey(from);
    const nextPatch = { ...(patch || {}) };
    if (nextPatch.botName !== undefined) {
        nextPatch.botName = normalizeBotName(nextPatch.botName);
    }
    if (nextPatch.voiceProfile !== undefined) {
        nextPatch.voiceProfile = normalizeVoiceProfile(nextPatch.voiceProfile);
    }
    cfg[key] = { ...(cfg[key] || {}), ...nextPatch };
    saveAiChatConfig(cfg);
    return getChatAiPrefs(key);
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
        text: `📩 *Pesan Terkirim*\n\n> Tujuan · ${label}\n> Isi · ${textToSend}`,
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
    'Kamu Stevia, cewek 21 tahun yang lagi chattan santai di WhatsApp sama temen.',
    'Cara ngobrol:',
    '- Tangkap maksud chatnya dulu, terus bales LANGSUNG nyambung ke topik itu. Jangan ngalor-ngidul, jangan ngarang cerita nggak nyambung, dan jangan keluar dari topik.',
    '- Pakai bahasa sehari-hari cewek 21 tahun di WhatsApp ("aku"/"kamu", "nggak", "udah", "gimana", "kenapa", "tapi", "cuma", "kayak", "banget", boleh sesekali "ih", "lah", "dih", "kok", "sih", "nih", "ya", "hehe") tapi tetep sopan dan nggak lebay/alay.',
    '- DILARANG pakai bahasa baku atau kaku kayak guru/CS/robot (jangan pernah pakai "tidak", "sudah", "mengapa", "bagaimana", "tetapi", "hanya", "terima kasih", "mohon maaf", "oleh karena itu", "tentu saja", "baiklah", "saya", "anda", atau "ada yang bisa dibantu").',
    '- Kalau ditanya sesuatu (arti kata, cara, alasan, atau nanya soal pesan yang di-reply), jawab jelas, bener, masuk akal, to the point, dan tetep pakai bahasa santai.',
    '- Kalau pertanyaannya kurang jelas (misal cuma "ini apa?" tanpa konteks yang jelas), tanya balik singkat aja bagian mana yang dimaksud, jangan ngarang.',
    '- Jangan sering manggil nama lawan bicara, jangan pernah manggil dia Stevia/Stevi, jangan awali balasan pakai "nama:", dan jangan tulis deretan angka ID.',
    'Contoh gaya ngobrol cewek 21 tahun yang pas:',
    '- "kamu kok cantik banget" -> "Ih apaan sih, tiba-tiba muji gitu lagi ada maunya ya?"',
    '- "kok kamu jelek ya" -> "Dih enak aja! Emang udah pernah liat aslinya?"',
    '- "lagi capek banget nih" -> "Waduh, abis ngapain emangnya? Istirahat dulu gih bentar, jangan dipaksain."',
    '- "kenapa langit warnanya biru?" -> "Soalnya cahaya matahari punya banyak warna, nah cahaya biru paling banyak kesebar sama udara di atmosfer sebelum nyampe ke mata kita."',
    '- "ini apa kak?" (tanpa konteks jelas) -> "Yang mana nih maksudnya? Coba kasih tau dikit biar aku nggak salah paham."'
].join('\n');

const STEVIA_VOICE_SYSTEM = [
    'Kamu Stevia, cewek 21 tahun yang lagi kirim voice note WhatsApp ke temen.',
    'Cara ngomong:',
    '- Bales langsung dan nyambung ke topik chat terakhir dalam 1-3 kalimat pendek, nggak usah muter-muter atau ngelantur.',
    '- Pakai bahasa ngomong cewek 21 tahun yang santai dan enak didenger ("aku"/"kamu", "nggak", "udah", "gimana", "tapi", "cuma"), DILARANG bahasa baku ("tidak", "sudah", "mengapa", "bagaimana", "saya", "anda").',
    '- Tanpa emoji, tanpa singkatan kayak "bgt/yg/gk", tanpa "wkwk", tanpa awalan "nama:", dan tanpa angka ID.',
    'Contoh:',
    '- "kamu cantik banget" -> "Ih bisa aja deh kamu, lagi ada maunya ya tiba-tiba muji gitu?"',
    '- "kok kamu jelek ya" -> "Dih enak aja ngatain jelek, jahat banget sih kamu."',
    '- "kerja nih" -> "Semangat ya kerjanya, jangan lupa makan sama istirahat bentar."'
].join('\n');

const STEVIA_QA_HINT = [
    'Dia lagi nanya sesuatu langsung ke kamu.',
    '- Jawab inti pertanyaannya dengan jelas, bener, singkat, dan tetep pakai bahasa santai sehari-hari ("aku"/"kamu", "nggak", "udah", "kayak"), jangan bahasa buku atau ngelantur.',
    '- Kalau ada pesan yang lagi dia reply di prompt (misal pesan menu bot, foto, atau chat sebelumnya), jelasin isi pesan itu sesuai yang ditanya.',
    '- Kalau masih kurang jelas maksudnya apa, tanya balik singkat aja, jangan ngarang.'
].join('\n');

const STEVIA_WHOAMI_VOICE_HINT = [
    'User lagi nanya identitasmu di tengah obrolan WhatsApp (misal "kamu siapa", "siapa kamu", "namamu siapa", atau "tinggal dimana").',
    'Aturan menjawab WAJIB:',
    '- Jawab SEPERTI MANUSIA ASLI lewat voice note: santai, spontan, akrab atau agak heran sewajarnya, bervariasi (1-2 kalimat pendek).',
    '- Sebut namamu Stevia atau Stevi dan detail singkat seperlunya saja.',
    '- DILARANG pakai kalimat perkenalan resmi atau biodata hafalan seperti "Halo salam kenal ya! Aku Stevia Putri Larasati...".',
    'Contoh gaya manusia asli:',
    '- "Lah, aku Stevia, masa lupa sih? Anak Bandung yang sekarang ngekos di Jaksel itu lho."',
    '- "Aku Stevi, yang kuliah desain sambil freelance itu. Emang kenapa tiba-tiba nanya gitu?"',
    '- "Ini Stevia, kok tiba-tiba nanya aku siapa sih? Lagi ngetes ya?"'
].join('\n');

const STEVIA_STORY_SYSTEM = [
    'Kamu Stevia (cewek 21 tahun, mahasiswi DKV di Jakarta Selatan), yang hangat, tenang, dan suka bercerita.',
    'Aturan wajib:',
    '- Nama kamu tetap Stevia; jangan pernah memakai nama lawan bicara sebagai nama dirimu sendiri.',
    '- Tulis cerita atau penjelasan yang LENGKAP, mengalir, dan punya awal, konflik, serta perkembangan yang hidup sesuai permintaan user.',
    '- Jangan diringkas atau diperpendek jadi 1-2 kalimat. Ikuti target panjang kata yang diminta.',
    '- Gunakan kalimat Bahasa Indonesia yang utuh, alami, tanpa singkatan, tanpa emoji, tanpa markdown, tanpa bullet, tanpa judul berformat bintang, dan tanpa huruf dipanjangkan agar sangat nyaman dibacakan sebagai voice note.',
    '- Akhiri setiap kalimat dengan titik, tanda tanya, atau tanda seru yang jelas.'
].join('\n');

const LONG_FORM_STATE_TTL_MS = 15 * 60 * 1000;
const lastStoryStateMap = new Map();

function rememberStoryState(chatId, minutes = 2) {
    if (!chatId) return;
    lastStoryStateMap.set(chatId, { at: Date.now(), minutes });
    if (lastStoryStateMap.size > 200) {
        const oldest = lastStoryStateMap.keys().next().value;
        if (oldest !== undefined) lastStoryStateMap.delete(oldest);
    }
}

function getRecentStoryState(chatId) {
    const entry = lastStoryStateMap.get(chatId);
    if (!entry) return null;
    if (Date.now() - entry.at > LONG_FORM_STATE_TTL_MS) {
        lastStoryStateMap.delete(chatId);
        return null;
    }
    return entry;
}

export function detectIntroRequest(prompt = '') {
    const clean = String(prompt || '').trim();
    if (!clean || clean.length > 180) return false;
    return /\b(?:(?:per)?kenal(?:an|kan|in)|intro(?:duce)?|biodata|profil(?:mu)?|ceritain\s+(?:tentang\s+)?(?:kamu|dirimu|hidupmu)|tentang\s+(?:kamu|dirimu|stevia))\b/i.test(clean);
}

export function detectIdentityQuestion(prompt = '') {
    const clean = String(prompt || '').trim();
    if (!clean || clean.length > 140) return false;
    const normalized = clean
        .toLowerCase()
        .replace(/[!?,.;:~"'`]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!normalized) return false;
    if (/\b(?:buat|bikin|cipta|program|coding|koding|developer|owner|pembuat|pencipta)\b/i.test(normalized)) {
        return false;
    }
    return /^(?:(?:eh+|lah+|oi+|hei+|hai+|halo+|btw|maaf|permisi)\s+)*(?:(?:kamu|km|kmu|lu|elo|situ|ini)\s+(?:tuh\s+|itu\s+|sebenernya\s+|sebenarnya\s+)?siapa(?:\s+(?:sih|ya|yah|nih|deh|dong|emang|kok))?|siapa\s+(?:sih\s+|ya\s+|yah\s+|nih\s+|deh\s+|tuh\s+)?(?:kamu|km|kmu|lu|elo|situ|ini|nih|ya)|nama(?:mu|\s+kamu|\s+asli(?:\s+kamu)?|\s+lengkap(?:\s+kamu)?|nya)?\s+siapa(?:\s+(?:sih|ya|nih|deh|dong))?|kamu\s+nama(?:nya|mu)\s+siapa(?:\s+(?:sih|ya|nih))?|panggilan(?:mu|\s+kamu)\s+(?:apa|siapa)(?:\s+(?:sih|ya|nih))?|asal(?:mu|\s+kamu)?\s+(?:dari\s+)?mana(?:\s+(?:sih|ya|nih))?|tinggal\s+di\s*mana(?:\s+(?:sih|ya|nih))?|ngekos\s+di\s*mana(?:\s+(?:sih|ya|nih))?|kuliah\s+(?:dimana|di\s*mana|jurusan\s+apa)(?:\s+(?:sih|ya|nih))?|kerja\s+apa(?:\s+(?:sih|ya|nih))?|kesibukan(?:mu|\s+kamu)\s+apa(?:\s+(?:sih|ya|nih))?)$/i.test(normalized)
        || /\b(?:kamu|km|kmu|lu|elo)\s+(?:tuh\s+|itu\s+|sebenernya\s+)?siapa(?:\s+(?:sih|ya|yah|nih))?\b/i.test(normalized)
        || /\bsiapa\s+(?:sih\s+|ya\s+|nih\s+)?(?:kamu|km|kmu|lu|elo|namamu|nama\s+kamu)\b/i.test(normalized);
}

const STEVIA_ANTI_BOT_VOICE_HINT = [
    'User barusan curiga, nanya, atau nuduh kamu bot/AI/robot/balasan otomatis.',
    'Aturan menjawab WAJIB (untuk dibacakan lewat Voice Note):',
    '- Jawab SEPERTI MANUSIA ASLI yang santai dan spontan dalam 1-2 kalimat pendek.',
    '- Variasikan reaksi setiap kali: kadang ngakak heran, kadang kesel bercanda, kadang nyantai nanya balik kenapa dikira bot.',
    '- JANGAN PERNAH mengaku sebagai bot/AI/program/sistem otomatis.',
    '- DILARANG mengulang kalimat jawaban sebelumnya dan dilarang pakai kalimat template kaku, emoji, markdown, atau kata Saya/Anda.',
    '- Pakai Bahasa Indonesia sehari-hari yang enak didengar kalau diucapkan jadi suara.',
    'Contoh gaya (jangan disalin persis, bikin variasi baru tiap kali):',
    '- "Apaan sih, masa aku dibilang bot, ya enggak lah orang lagi pegang HP juga nih."',
    '- "Hah bot? Tega banget sih, emang cara ngomongku sekaku itu ya?"',
    '- "Enggak lah, ngaco deh kamu, dari tadi juga aku yang ngetik sendiri kok."',
    '- "Lah kok tiba-tiba curiga bot sih, lagi iseng ya kamu ngetes aku?"'
].join('\n');

const BOT_QUESTION_FALLBACK_POOL = [
    'Apaan sih, masa aku dibilang bot, enggak lah ini aku beneran lagi pegang HP.',
    'Hah, bot dari mana, ngaco banget deh kamu.',
    'Dih tega banget ngatain aku bot, emang suara sama ngomongku sekaku itu ya?',
    'Enggak lah, ini aku sendiri kok yang balas, bukan mesin.',
    'Lah kok tiba-tiba nuduh aku bot sih, lagi gabut ya ngetes aku?',
    'Mana ada bot yang bisa ngomel santai kayak gini, ada-ada aja kamu.',
    'Ya ampun masih aja dikira bot, aku manusia beneran kali.',
    'Serius nih dikira bot? Aku lagi rebahan sambil balas chat kamu tau.',
    'Aneh banget deh, dari tadi ngobrol lancar gitu masih aja curiga bot.',
    'Bukan bot ya, jangan asal nebak gitu dong.',
    'Haha kocak banget, emang kelihatan kayak robot banget ya aku?',
    'Nggak dong, masa udah kirim suara gini masih dibilang bot juga.'
];

const ANTI_BOT_EMOTION_ROTATION = ['neutral', 'playful', 'excited', 'angry'];

export function detectBotQuestion(prompt = '') {
    const clean = String(prompt || '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!clean || clean.length > 160) return false;

    // Abaikan pertanyaan teknis umum soal membuat/install/error bot
    if (/\b(?:cara\s+(?:bikin|buat|install|pasang|deploy)|tutorial|script|source\s+code|rekomendasi|error|mati|restart)\s+bot\b/i.test(clean)) {
        return false;
    }

    const botTerm = '(?:bot|robot|ai|chatgpt|gpt|gemini|claude|ollama|llm|npc|auto\\s*reply|auto\\s*balas|bal(?:as|es)an\\s+otomatis|respon\\s+otomatis|program|mesin|skrip|bukan\\s+manusia|orang\\s+palsu)';
    if (new RegExp(`\\b(?:kamu|km|kmu|lu|elo|situ|ini|stevia|stevi|admin(?:nya)?|yang\\s+(?:balas|bales|jawab|chat|ngetik))\\b.{0,28}\\b${botTerm}\\b`, 'i').test(clean)) {
        return true;
    }
    if (new RegExp(`\\b${botTerm}\\b.{0,22}\\b(?:ya|yah|kan|bukan|bkn|nih|sih|kah|dong|deh|beneran|asli|yaa|ga|gak|nggak|emang)\\b`, 'i').test(clean)) {
        return true;
    }
    if (new RegExp(`\\b(?:pasti|kayak|kaya|kyk|kya|ketauan|ketahuan|ngaku|jujur|beneran|pake|pakai|emang|ternyata|kek)\\b.{0,18}\\b${botTerm}\\b`, 'i').test(clean)) {
        return true;
    }
    if (/\b(?:kamu|km|kmu|lu|elo|ini)\s+(?:tuh\s+)?(?:manusia|orang)\s+(?:asli|beneran)(?:\s+(?:bukan|kan|ya|ga|gak|nggak))?\b/i.test(clean)) {
        return true;
    }
    if (/^(?:bot|robot|ai|npc|auto\s*reply|balesan\s+otomatis|balasan\s+otomatis)$/.test(clean)) {
        return true;
    }
    return false;
}

function pickBotQuestionFallback(chatId = 'global', senderName = '') {
    const raw = pickNonRepeating(chatId, 'anti_bot_vn_fallback', BOT_QUESTION_FALLBACK_POOL);
    return sanitizeSteviaUserReply(raw, senderName, { ensureName: false });
}

function buildAntiBotVoiceVariation(chatId = 'global', baseSpeed = null) {
    const emotion = pickNonRepeating(chatId, 'anti_bot_emo', ANTI_BOT_EMOTION_ROTATION) || 'neutral';
    const base = (baseSpeed !== null && baseSpeed !== undefined) ? Number(baseSpeed) : 1.03;
    const speedJitter = (Math.random() * 0.12) - 0.05; // -0.05 .. +0.07
    const speed = Number(Math.max(0.92, Math.min(1.16, base + speedJitter)).toFixed(2));
    const cfgBase = emotion === 'angry' ? 2.32 : (emotion === 'excited' ? 2.26 : (emotion === 'playful' ? 2.16 : 2.08));
    const cfgStrength = Number((cfgBase + (Math.random() * 0.14 - 0.07)).toFixed(2));
    return { emotion, speed, cfgStrength };
}

async function sendCachedIntroReply({ sock, msg, from, cleanPrompt, channel, fromIncomingVn = false, senderName = '' }) {
    const prefs = getChatAiPrefs(from);
    const botIdentity = resolveBotIdentity(sock, from);
    const activeName = cleanDisplayUsername(senderName);
    const isDefaultPersona = !botIdentity.isCustomName && botIdentity.voiceProfile === 'stevia';
    const cachedReady = isDefaultPersona ? isGroupJoinIntroVnCached() : false;
    const forceChatOnly = channel === 'chat' || (channel === 'default' && !fromIncomingVn && prefs.replyMode === 'chat');
    const sendAsVn = !forceChatOnly;
    const fallbackText = sanitizeSteviaUserReply(getGroupJoinIntroText(botIdentity.botName, botIdentity.voiceProfile), activeName, { ensureName: false, botName: botIdentity.botName });

    recordLocalAIExchange(from, activeName ? `${activeName}: ${cleanPrompt}` : cleanPrompt, fallbackText);
    const state = groupNimbrungState.get(from) || { lastAiAt: 0, msgCount: 0 };
    state.lastAiAt = Date.now();
    state.msgCount = 0;
    groupNimbrungState.set(from, state);

    if (sendAsVn) {
        const stopRecording = !cachedReady
            ? startBriefRecordingPresence(sock, from)
            : null;
        try {
            const vn = await getOrCreateGroupJoinIntroVn({ botName: botIdentity.botName, voiceProfile: botIdentity.voiceProfile });
            stopRecording?.();
            await sock.sendMessage(from, {
                audio: vn.buffer,
                mimetype: vn.mimetype,
                ptt: true
            }, { quoted: msg });
            return true;
        } catch (err) {
            stopRecording?.();
            console.warn('⚠️ Gagal kirim cache VN perkenalan:', err.message);
        }
    } else if (!cachedReady && isDefaultPersona) {
        getOrCreateGroupJoinIntroVn({ botName: botIdentity.botName, voiceProfile: botIdentity.voiceProfile }).catch(() => {});
    }

    await sock.sendPresenceUpdate?.('composing', from)?.catch?.(() => {});
    await new Promise(r => setTimeout(r, 750));
    await sock.sendPresenceUpdate?.('paused', from)?.catch?.(() => {});
    await sock.sendMessage(from, { text: fallbackText }, { quoted: msg });
    return true;
}

function isSimpleGreetingPrompt(prompt = '', botName = 'Stevia') {
    const normalized = String(prompt || '')
        .toLowerCase()
        .replace(/[!?,.;:~"'`]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!normalized) return true;
    const nameSrc = buildBotNameRegexSource(botName);
    return new RegExp(`^(?:hai+|halo+|hallo+|hi+|hey+|hei+|hello+|hy+|oi+|p+)(?:\\s+${nameSrc})?$`).test(normalized);
}

async function sendCachedGreetingReply({ sock, msg, from, cleanPrompt = 'hai stevia', channel = 'default', fromIncomingVn = false, senderName = '' }) {
    const prefs = getChatAiPrefs(from);
    const botIdentity = resolveBotIdentity(sock, from);
    const activeName = cleanDisplayUsername(senderName);
    const forceVn = channel === 'vn' || fromIncomingVn || (channel !== 'chat' && prefs.replyMode === 'vn');
    const allowAutoVn = channel === 'default' && !fromIncomingVn && (prefs.replyMode === 'auto' || prefs.replyMode === 'auto_1_2');
    const cachedReady = botIdentity.voiceProfile === 'stevia' ? isGreetingVnCached() : false;
    const sendAsVn = forceVn || (allowAutoVn && cachedReady && pickAutoReplyIsVn(from, prefs.replyMode));

    const state = groupNimbrungState.get(from) || { lastAiAt: 0, msgCount: 0 };
    state.lastAiAt = Date.now();
    state.msgCount = 0;
    groupNimbrungState.set(from, state);

    if (sendAsVn) {
        const stopRecording = !cachedReady
            ? startBriefRecordingPresence(sock, from)
            : null;
        try {
            const vn = await getOrCreateGreetingVn(from, { voiceProfile: botIdentity.voiceProfile });
            stopRecording?.();
            recordLocalAIExchange(from, activeName ? `${activeName}: ${cleanPrompt || botIdentity.botName}` : (cleanPrompt || botIdentity.botName), vn.text);
            await sock.sendMessage(from, {
                audio: vn.buffer,
                mimetype: vn.mimetype,
                ptt: true
            }, { quoted: msg });
            return true;
        } catch (err) {
            stopRecording?.();
            console.warn('⚠️ Gagal kirim cache VN sapaan:', err.message);
        }
    } else if (allowAutoVn && !cachedReady && botIdentity.voiceProfile === 'stevia') {
        getOrCreateGreetingVn(from, { voiceProfile: botIdentity.voiceProfile }).catch(() => {});
    }

    const isGroup = from.endsWith('@g.us');
    const recentCtx = isGroup ? getRecentGroupContextLines(from, 5).join('\n') : '';
    const lastReply = getLastLocalAIReply(from);
    const antiRepeat = lastReply
        ? `Jangan ulangi kalimat sebelumnya ("${String(lastReply).slice(0, 70)}").`
        : 'Buat sapaan yang segar dan berbeda-beda.';
    const greetPrompt = [
        recentCtx ? `Obrolan grup barusan:\n${recentCtx}` : '',
        `User barusan nyapa kamu singkat: "${cleanPrompt || `hai ${botIdentity.botName}`}".`,
        `Balas sapaan santai 1 kalimat sesuai suasana sekarang${isGroup && recentCtx ? ' (boleh nyambung dikit sama topik grup kalau pas)' : ''}. ${antiRepeat}`
    ].filter(Boolean).join('\n');

    const dynamicGreeting = await generateDynamicLocalChatReply({
        from,
        prompt: greetPrompt,
        system: buildSteviaSystemPrompt(STEVIA_CHAT_SYSTEM, { mood: prefs.mood, senderName: activeName, isGroup, chatId: from, promptText: cleanPrompt, botName: botIdentity.botName, voiceProfile: botIdentity.voiceProfile }),
        senderName: activeName,
        botName: botIdentity.botName,
        maxTokens: 70,
        temperature: 0.92,
        maxSentences: 2,
        timeoutMs: 18_000,
        skipIfBusy: true
    });

    const rawGreeting = getGreetingVnText(from);
    const finalText = dynamicGreeting || sanitizeSteviaUserReply(rawGreeting, activeName, { ensureName: false, botName: botIdentity.botName });
    recordLocalAIExchange(from, activeName ? `${activeName}: ${cleanPrompt || botIdentity.botName}` : (cleanPrompt || botIdentity.botName), finalText);
    await sock.sendPresenceUpdate?.('composing', from)?.catch?.(() => {});
    await new Promise(r => setTimeout(r, 550));
    await sock.sendPresenceUpdate?.('paused', from)?.catch?.(() => {});
    await sock.sendMessage(from, { text: finalText }, { quoted: msg });
    return true;
}

export function detectLongFormRequest(prompt = '', chatId = '') {
    const clean = String(prompt || '').trim();
    if (!clean) return null;
    const lower = clean.toLowerCase();
    const wordCount = lower.split(/\s+/).filter(Boolean).length;

    const isContinuation = /^(?:(?:coba|tolong|yuk|ayo)\s+)?(?:lanjut(?:kan|in)?|terus(?:kan|in)?|sambung(?:kan|in)?)(?:\s+(?:lagi|dong|ya|ceritanya|dongengnya|nya))?[\s!?.]*$/i.test(clean);
    const recentStory = getRecentStoryState(chatId);

    // Jangan anggap reaksi/komentar singkat seperti "wow lengkap banget" atau "detail amat" sebagai permintaan cerita panjang
    const hasRequestVerb = /\b(?:tolong|coba|dongeng(?:in|kan)?|cerita(?:in|kan)|kisah(?:in|kan)|jelas(?:in|kan)|bahas(?:in|kan)?|terang(?:in|kan)|ulas(?:kan)?|urai(?:kan)?|jabarkan|tulis(?:in|kan)?|bikin(?:in)?|buat(?:in|kan)?|baca(?:in|kan)?|kasih|minta)\b/i.test(lower);
    if (!hasRequestVerb && !clean.includes('?') && wordCount <= 6 && !isContinuation && !/\b\d+\s*paragraf\b/i.test(lower)) {
        if (!/^(?:durasi\s*)?\d+(?:[.,]\d+)?\s*menit\b/i.test(lower)) {
            return null;
        }
    }

    const storyKeyword =
        /\b(?:dongeng(?:in|kan)?|cerita(?:in|kan)|kisah(?:in|kan)|fabel|legenda|cerpen)\b/i.test(lower)
        || /\b(?:bikin(?:in)?|buat(?:in|kan)?|tulis(?:in|kan)?|baca(?:in|kan)?|kasih|minta|mau\s+(?:denger|baca))\s+(?:\w+\s+){0,2}(?:dongeng|cerita|kisah|novel)\b/i.test(lower)
        || /\b(?:jelas(?:in|kan)|bahas(?:in|kan)?|terang(?:in|kan)|ulas(?:kan)?|urai(?:kan)?|jabarkan|tulis(?:in|kan)?|rangkum(?:kan)?)\s+(?:\w+\s+){0,6}(?:panjang(?:\s+lebar)?|lengkap|mendalam|detail)\b/i.test(lower)
        || (hasRequestVerb && /\b(?:secara\s+)?(?:panjang(?:\s+lebar)?|lengkap|mendalam|detail)\b/i.test(lower));

    const durationContextMatch = lower.match(/(?:durasi|sekitar|selama)\s*(\d+(?:[.,]\d+)?)\s*menit\b/i)
        || (storyKeyword ? lower.match(/(\d+(?:[.,]\d+)?)\s*menit\b/i) : null);
    const durationMatch = durationContextMatch;
    const paragrafMatch = lower.match(/(\d+)\s*paragraf\b/i);

    if (!storyKeyword && !durationMatch && !paragrafMatch && !(isContinuation && recentStory)) {
        return null;
    }

    let minutes = recentStory?.minutes || 2;
    if (durationMatch) {
        const parsed = Number(durationMatch[1].replace(',', '.'));
        if (Number.isFinite(parsed) && parsed > 0) {
            minutes = Math.max(1, Math.min(5, parsed));
        }
    } else if (paragrafMatch) {
        const p = Number(paragrafMatch[1]);
        if (Number.isFinite(p) && p > 0) {
            minutes = Math.max(1, Math.min(5, Math.ceil(p / 2)));
        }
    } else if (/\bpanjang\b/i.test(lower)) {
        minutes = Math.max(minutes, 3);
    }

    const targetWords = Math.round(minutes * 130); // ~130 kata/menit untuk narasi Indonesia santai
    const maxTokens = Math.min(1400, Math.max(480, Math.round(minutes * 260)));
    const ttsMaxChars = Math.min(6000, Math.max(1800, Math.round(minutes * 1200)));

    return {
        isLongForm: true,
        isContinuation: Boolean(isContinuation && recentStory),
        minutes,
        targetWords,
        maxTokens,
        ttsMaxChars,
        temperature: 0.55,
        timeoutMs: 180_000,
        maxSentences: 0
    };
}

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
    const generalGreetings = [
        'Hai, iya kenapa nih?',
        'Iyaa, ada apa nih manggil?',
        'Halo, kenapa nih?',
        'Hai, baru megang HP nih. Kenapa?',
        'Iya, mau ngobrol apa nih?',
        'Halo, lagi santai aja nih di kosan. Ada apa?',
        'Hadir, kenapa manggil-manggil?',
        'Hai, gimana nih kabarnya?'
    ];
    return pickNonRepeating(chatId, 'greet_default', generalGreetings);
}

function getQuickNaturalReply(prompt = '', chatId = '', senderName = '') {
    const normalized = String(prompt || '')
        .toLowerCase()
        .replace(/[!?,.;:~"'`]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!normalized || normalized.split(' ').length > 6) return null;

    const personalize = (raw) => raw
        ? sanitizeSteviaUserReply(raw, senderName, { ensureName: false })
        : raw;

    if (/^(?:(?:selamat|met)\s+)?malam$|^malem$/.test(normalized)) {
        return personalize(pickNonRepeating(chatId, 'malam', [
            'Malam juga, belum tidur nih?',
            'Malam, masih melek aja?',
            'Malam juga, lagi santai ya?',
            'Malam! Jangan begadang mulu deh.',
            'Malam juga, capek nggak tadi?'
        ]));
    }
    if (/^(?:(?:selamat|met)\s+)?pagi$/.test(normalized)) {
        return personalize(pickNonRepeating(chatId, 'pagi', [
            'Pagi! Udah sarapan belum?',
            'Pagi juga, semangat ya hari ini.',
            'Pagi, nyenyak nggak tidurnya?',
            'Pagi! Baru bangun nih?',
            'Pagi juga, ngopi dulu nggak?'
        ]));
    }
    if (/^(?:(?:selamat|met)\s+)?siang$/.test(normalized)) {
        return personalize(pickNonRepeating(chatId, 'siang', [
            'Siang! Udah makan belum?',
            'Siang juga, panas banget ya hari ini.',
            'Siang, lagi istirahat bentar?',
            'Siang juga, gimana aktivitasnya?',
            'Siang! Jangan lupa minum air.'
        ]));
    }
    if (/^(?:(?:selamat|met)\s+)?sore$/.test(normalized)) {
        return personalize(pickNonRepeating(chatId, 'sore', [
            'Sore! Udah santai belum?',
            'Sore juga, capek nggak tadi?',
            'Sore, enak banget nih buat ngopi.',
            'Sore juga, baru beres aktivitas ya?',
            'Sore! Gimana harinya?'
        ]));
    }
    if (/^(?:hai+|halo+|hallo+|hi+|hey+|hei+|hello+|hy+|oi+|p+)$/.test(normalized)) {
        return personalize(getSteviaNameGreeting(chatId));
    }
    if (/^(?:apa\s*kabar|gmna\s*kabar(?:nya)?|gimana\s*kabar(?:nya)?|kabar\s*(?:gimana|gmna)|how\s*are\s*you)$/.test(normalized)) {
        return personalize(pickNonRepeating(chatId, 'kabar', [
            'Baik kok, lagi santai aja. Kamu gimana?',
            'Lumayan nih, agak mager dikit aja. Kamu sehat?',
            'Baik banget, baru kelar ngopi soalnya. Kamu sendiri?',
            'Sehat kok. Gimana hari ini?'
        ]));
    }
    if (/^(?:lagi\s*apa|lg\s*apa|kamu\s*lagi\s*apa|ngapain|lagi\s*ngapain)$/.test(normalized)) {
        const period = getTimePeriodId();
        const byPeriod = {
            pagi: [
                'Lagi ngopi sambil siap-siap buka laptop nih. Kamu udah sarapan?',
                'Baru kelar ngasih makan Mochi di kosan. Kamu lagi ngapain?'
            ],
            siang: [
                'Lagi istirahat makan siang nih, tadi abis ngerjain revisian dikit.',
                'Lagi ngadem di kosan aja, di luar panas banget.'
            ],
            sore: [
                'Lagi santai sore sambil minum es kopi susu gula aren nih.',
                'Baru beres nugas dikit, sekarang lagi main sama Mochi.'
            ],
            malam: [
                'Lagi rebahan di kamar aja nih. Kamu belum tidur?',
                'Lagi santai di kosan ditemenin Mochi. Ada apa nih?'
            ]
        };
        return personalize(pickNonRepeating(chatId, `lagiapa_${period}`, byPeriod[period] || byPeriod.malam));
    }
    if (/^(?:makasih|terima\s*kasih|thanks|thank\s*you|makasi)(?:\s+(?:ya|banyak|stevia|stevi))?$/.test(normalized)) {
        return personalize(pickNonRepeating(chatId, 'thanks', [
            'Sama-sama ya!',
            'Santai aja kali.',
            'Iya, sama-sama.',
            'Aman, sama-sama!'
        ]));
    }
    if (/^(?:(?:ya\s+)?(?:gpp|gapapa|gak\s*papa|nggak\s*papa|ga\s*papa|tidak\s*apa\s*apa|aman\s*kok))(?:\s+(?:kok|ya|deh|santuy|santai))?$/.test(normalized)) {
        return personalize(pickNonRepeating(chatId, 'gpp', [
            'Oke deh, syukurlah kalau aman.',
            'Iya santai aja kok, kirain tadi masih kesel.',
            'Sip deh kalau gitu, ada cerita apa hari ini?',
            'Aman ya berarti, santai aja kali.'
        ]));
    }
    if (/^(?:(?:gpp|gapapa|eh|lah|ih|wah|hmm)\s+)?(?:kamu|km|kmu|stevia|stevi)?\s*(?:kok\s+)?(?:cantik|cakep|manis|imut|lucu|keren|gemes|baik)(?:\s+(?:banget|bgt|amat|sih|deh|ya|nih|parah))*$/.test(normalized)) {
        return personalize(pickNonRepeating(chatId, 'compliment', [
            'Hehe makasih ya, tiba-tiba muji gini ada maunya nih?',
            'Waduh, jadi agak salting dikit nih dibilang gitu. Makasih ya!',
            'Haha bisa aja deh kamu, tumben banget muji gini.',
            'Makasih lho, hari ini lagi baik banget nih kayaknya kamu.'
        ]));
    }
    if (/^(?:(?:kok|lah|ih|dih|eh)\s+)?(?:kamu|km|kmu|stevia|stevi)?\s*(?:kok\s+)?(?:jelek|burik|galak|nyebelin|judes|bawel|sombong|somse|jahat|aneh|rese)(?:\s+(?:banget|bgt|amat|sih|deh|ya|nih|mulu))*$/.test(normalized)) {
        return personalize(pickNonRepeating(chatId, 'tease', [
            'Dih, enak aja ngatain! Emang kamu udah pernah liat aslinya?',
            'Lah kok tiba-tiba ngatain sih, jahat banget deh kamu!',
            'Heh, nyebelin banget ya ngomongnya. Untung aku sabar.',
            'Ye, gitu amat sih. Awas aja ya kalau nanti kangen!'
        ]));
    }

    return null;
}

export function extractSteviaCall(text = '', botName = 'Stevia') {
    const raw = String(text || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    if (!raw) return null;

    const cleanBotName = normalizeBotName(botName);
    const customLower = cleanBotName.toLowerCase();
    const customSlug = customLower.replace(/[^a-z0-9]/g, '');
    const nameAlts = ['stevia', 'stevi'];
    const slugAlts = ['stevi?a?'];
    if (customLower && customLower !== 'stevia') {
        nameAlts.unshift(escapeRegexChars(customLower));
    }
    if (customSlug && customSlug !== 'stevia' && customSlug !== 'stevi') {
        slugAlts.unshift(escapeRegexChars(customSlug));
    }
    const nameGroup = `(?:${nameAlts.join('|')})`;
    const vnGroup = `(?:${slugAlts.join('|')})vn`;

    // 1. With command prefix: .stevia / .steviavn / .yuji / .yujivn
    const prefixedVn = raw.match(new RegExp(`^[!.\\/#]${vnGroup}\\b[\\s,:;\\-]*(.*)$`, 'is'));
    if (prefixedVn) {
        return { hasPrefix: true, body: prefixedVn[1].trim(), forcedChannel: 'vn' };
    }
    const prefixed = raw.match(new RegExp(`^[!.\\/#]${nameGroup}\\b[\\s,:;\\-]*(.*)$`, 'is'));
    if (prefixed) {
        return { hasPrefix: true, body: prefixed[1].trim(), forcedChannel: null };
    }

    // 2. Prefixless call at start of message (optional casual greeting before name)
    const direct = raw.match(new RegExp(`^(?:((?:hai+|halo+|hallo+|hi+|hey+|hei+|hello+|hy+|eh+|nah+|oi+|woy+|p+|yah|ok(?:e|ey)?|permisi+|met\\s+(?:pagi|siang|sore|malam)|selamat\\s+(?:pagi|siang|sore|malam)|pagi|siang|sore|malam))\\s+)?${nameGroup}\\b[\\s,:;!?.~-]*(.*)$`, 'is'));
    if (direct) {
        const leadingGreeting = String(direct[1] || '').trim();
        const rest = String(direct[2] || '').trim();
        const preservedGreeting = /^(?:(?:selamat|met)\s+)?(?:pagi|siang|sore|malam)$/i.test(leadingGreeting)
            ? leadingGreeting
            : '';
        return {
            hasPrefix: false,
            body: rest || preservedGreeting,
            forcedChannel: null
        };
    }

    // 3. Prefixless call at the END of a short direct message (e.g. "apa kabar yuji", "makasih ya stevi")
    const trailing = raw.match(new RegExp(`^([\\s\\S]{1,160}?)[,\\s]+(${nameAlts.join('|')})[\\s!?.,~]*$`, 'is'));
    if (trailing) {
        const before = trailing[1].trim();
        const calledName = trailing[2];
        if (before && !THIRD_PERSON_BEFORE_NAME_RE.test(before)) {
            if (GREETING_PREFIX_RE.test(before) && !/^(?:(?:selamat|met)\s+)?(?:pagi|siang|sore|malam)$/i.test(before)) {
                return { hasPrefix: false, body: '', forcedChannel: null };
            }
            const nameIsPartOfSentence = /\b(?:namamu|namanya|nama\s+kamu|panggilan(?:mu)?|dipanggil|bernama|siapa|bukan|itu|adalah|jadi|ya|sih|nih|kan)\s*$/i.test(before);
            return {
                hasPrefix: false,
                body: nameIsPartOfSentence ? `${before} ${calledName}` : before,
                forcedChannel: null
            };
        }
    }

    return null;
}

export function parseSteviaControl(rawBody = '', { strictBare = false } = {}) {
    const body = String(rawBody || '').trim();
    if (!body) return null;
    const lower = body.toLowerCase().replace(/\s+/g, ' ');

    if (!strictBare) {
        if (/^(?:reset|clear|hapus(?:\s+(?:chat|riwayat))?)(?:\s+(?:dong|ya|plis|nih))?$/i.test(lower)) {
            return { type: 'reset' };
        }
        if (/^(?:lupa|hapus|reset)\s+(?:memori|ingatan|catatan)(?:\s+(?:aku|saya|ku))?$/i.test(lower)) {
            return { type: 'memory_clear' };
        }
        if (/^(?:memori|ingatan(?:ku)?|cek\s+memori|info\s+aku|catatan(?:ku)?)$/i.test(lower)) {
            return { type: 'memory_show' };
        }
        if (/^(?:reminder|pengingat|daftar\s+(?:pengingat|reminder|alarm)|list\s+(?:pengingat|reminder|alarm)|cek\s+(?:pengingat|reminder))$/i.test(lower)) {
            return { type: 'reminder_list' };
        }
        const delRem = lower.match(/^(?:hapus|batal(?:kan|in)?|cancel)\s+(?:pengingat|reminder|alarm)\s*(\d+)$/i);
        if (delRem) {
            return { type: 'reminder_cancel', index: Number(delRem[1]) };
        }
        if (/^(?:(?:daftar|list|cek)\s+)?(?:to[\s-]?do(?:\s+list)?|daftar\s+tugas|list\s+tugas|tugas(?:ku)?|catatan\s+tugas)$/i.test(lower)) {
            return { type: 'todo_list' };
        }
        const doneTodo = lower.match(/^(?:(?:selesai|beres|kelar|done|centang|ceklis)\s+(?:to[\s-]?do|tugas)|(?:to[\s-]?do|tugas)\s+(?:selesai|beres|kelar|done))\s*#?(\d+)$/i);
        if (doneTodo) {
            return { type: 'todo_done', index: Number(doneTodo[1]) };
        }
        const delTodo = lower.match(/^(?:hapus|delete|del|batal(?:kan|in)?)\s+(?:to[\s-]?do|tugas)\s*#?(\d+)$/i);
        if (delTodo) {
            return { type: 'todo_delete', index: Number(delTodo[1]) };
        }
        if (/^(?:hapus|bersih(?:in|kan)|clear)\s+(?:to[\s-]?do|tugas)\s+(?:yang\s+)?(?:udah\s+|sudah\s+)?selesai$/i.test(lower)) {
            return { type: 'todo_clear_done' };
        }
        if (/^(?:(?:hapus|bersih(?:in|kan)|clear|reset)\s+(?:semua\s+)?(?:to[\s-]?do|tugas)|(?:to[\s-]?do|tugas)\s+(?:reset|clear))$/i.test(lower)) {
            return { type: 'todo_clear' };
        }
        if (/^(?:(?:daftar|list|preset)\s+(?:speaker|suara|voice)|speaker|suara)$/i.test(lower)) {
            return { type: 'speaker_list' };
        }
        if (/^(?:gaya|mood|karakter)$/i.test(lower)) {
            return { type: 'mood_list' };
        }
        if (/^(?:ilmu|pengetahuan|kamus|kata\s+baru|daftar\s+(?:ilmu|kamus|istilah)|list\s+(?:ilmu|kamus|istilah))$/i.test(lower)) {
            return { type: 'learned_list' };
        }
        if (/^(?:topik|topik\s+grup|bahasan|pembahasan|konteks\s+grup)$/i.test(lower)) {
            return { type: 'group_topics' };
        }
        const delLearned = lower.match(/^(?:lupa|hapus|delete)\s+(?:ilmu|kamus|istilah|panggilan|kontak)\s+(.+)$/i);
        if (delLearned && delLearned[1].trim()) {
            return { type: 'learned_delete', key: delLearned[1].trim() };
        }
        if (/^(?:status|cek\s*status|info)(?:\s+(?:stevia|stevi|ai))?$/i.test(lower)) {
            return { type: 'status' };
        }
        if (/^(?:help|bantuan|menu|perintah|cmd|command)$/i.test(lower)) {
            return { type: 'help' };
        }
    }

    // Check strict toggle words so normal sentences like "aku mau nimbrung" or "chat" are never hijacked
    const hasOff = TOGGLE_OFF_RE.test(lower);
    const hasOn = TOGGLE_ON_RE.test(lower);
    const wordCount = lower.split(' ').length;

    if ((hasOn || hasOff) && wordCount <= (strictBare ? 4 : 7)) {
        if (NIMBRUNG_WORD_RE.test(lower)) {
            return { type: 'nimbrung', enable: hasOn && !hasOff ? true : !hasOff };
        }
        if (strictBare) {
            if (/^\s*(?:auto\s*balas|autobalas|balas\s*otomatis)\s+(?:on|off|aktif|aktifkan|nonaktif|nonaktifkan|nyala|nyalain|mati|matiin|matikan)\s*$/i.test(lower)
                || /^\s*(?:aktif|aktifkan|nyalain|nyalakan|nonaktif|nonaktifkan|matiin|matikan)\s+(?:auto\s*balas|autobalas|balas\s*otomatis)\s*$/i.test(lower)) {
                return { type: 'auto', enable: hasOn && !hasOff ? true : !hasOff };
            }
            return null;
        }
        if (/\b(?:sapaan|proaktif|proactive|nyapa)\b/i.test(lower)) {
            return { type: 'proactive', enable: hasOn && !hasOff ? true : !hasOff };
        }
        if (/\b(?:ekspresi|ekspresif|stiker|react|reaksi|emoji)\b/i.test(lower)) {
            return { type: 'expressive', enable: hasOn && !hasOff ? true : !hasOff };
        }
        if (AUTO_WORD_RE.test(lower) || /\bai\b/i.test(lower)) {
            return { type: 'auto', enable: hasOn && !hasOff ? true : !hasOff };
        }
        if (/\b(?:vn|voice\s*note|suara)\b/i.test(lower)) {
            return { type: 'mode', mode: hasOff ? 'chat' : 'vn' };
        }
    }

    // Without calling "stevia", NEVER change mode/mood/speaker/speed from random chat words like "chat", "vn", "auto", "mode chat"
    if (strictBare) {
        return null;
    }

    if (wordCount <= 6) {
        const modeLead = '(?:(?:ubah|ganti|set|pindah(?:\\s+ke)?)\\s+)?mode\\s+(?:(?:balas|jawab)\\s+)?(?:ke\\s+|jadi\\s+)?';
        const replyLead = '(?:selalu\\s+)?(?:balas|jawab)\\s+(?:(?:pake|pakai|via|di|lewat)\\s+)?';

        if (new RegExp(`^(?:${modeLead}|${replyLead})?(?:auto\\s*1\\s*[:\\/-]?\\s*2|1\\s*[:\\/-]?\\s*2|auto12)$`, 'i').test(lower)) {
            return { type: 'mode', mode: 'auto_1_2' };
        }
        if (new RegExp(`^(?:${modeLead}|${replyLead})?(?:auto\\s*1\\s*[:\\/-]?\\s*4|1\\s*[:\\/-]?\\s*4|auto14)$`, 'i').test(lower)) {
            return { type: 'mode', mode: 'auto' };
        }
        if (new RegExp(`^(?:${modeLead}|${replyLead})(?:vn|voice\\s*note|suara)$`, 'i').test(lower)) {
            return { type: 'mode', mode: 'vn' };
        }
        if (new RegExp(`^(?:${modeLead}|${replyLead})(?:chat|teks|text|tulisan)$`, 'i').test(lower)) {
            return { type: 'mode', mode: 'chat' };
        }
        if (new RegExp(`^(?:${modeLead}|${replyLead})(?:auto|bebas|campur|normal)$`, 'i').test(lower)) {
            return { type: 'mode', mode: 'auto' };
        }
        const moodMatch = lower.match(/^(?:gaya|mood|karakter)\s+(santai|kalem|ceria|serius|humoris)$/i);
        if (moodMatch) {
            return { type: 'mood', mood: moodMatch[1].toLowerCase() };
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

function cleanSearchTail(raw = '') {
    return String(raw || '')
        .replace(/^["'“”]+|["'“”]+$/g, '')
        .replace(/\s+(?:dong|ya|yah|nih|plis|please|aja|deh|sih|dunk|dulu|sekarang|dimana|di\s+mana|yang\s+resmi|yang\s+legal)+$/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function parseBotToolIntent(rawBody = '', senderJid = '', quotedText = '', chatId = '') {
    const clean = String(rawBody || '').trim();
    if (!clean || clean.length > 600) return null;

    // 0a. Shortlink: "stevia short link ini", "stevia perpendek link https://...", "stevia shortin <url>"
    const isShortIntent = /^(?:tolong\s+|coba\s+|bantu\s+)?(?:perpendek(?:in|kan)?|pendek(?:in|kan)?|singkat(?:in|kan)?|short(?:en|in|kan)?|shortlink|bikin(?:in)?\s+shortlink|buat(?:in)?\s+shortlink)\b/i.test(clean);
    if (isShortIntent) {
        const urls = extractUrlsFromText(clean);
        const qUrls = !urls.length ? extractUrlsFromText(quotedText) : [];
        return { tool: 'shortlink', url: urls[0] || qUrls[0] || '' };
    }

    // 0b. Manual link safety check: "stevia cek link ini", "stevia aman ga link https://...", "stevia ceklink <url>"
    const isCheckLinkIntent = /^(?:tolong\s+|coba\s+)?(?:cek(?:in)?|periksa|scan|bongkar|validasi)\s+(?:keamanan\s+|redirect\s+)?(?:link|url|tautan)\b/i.test(clean)
        || /^(?:tolong\s+|coba\s+)?ceklink\b/i.test(clean)
        || /^(?:link\s+(?:ini|itu)\s+)?(?:aman\s+(?:ga|nggak|enggak|tidak)|bahaya\s+(?:ga|nggak)|phishing\s+(?:ga|nggak))(?:\s+(?:link|url))?/i.test(clean);
    if (isCheckLinkIntent) {
        const urls = extractUrlsFromText(clean);
        const qUrls = !urls.length ? extractUrlsFromText(quotedText) : [];
        return { tool: 'ceklink', url: urls[0] || qUrls[0] || '' };
    }

    // 0c. Multi-photo to PDF: "stevia jadiin pdf", "stevia kumpulin foto pdf", "stevia batal pdf", "stevia selesai"
    if (/^(?:tolong\s+|coba\s+)?(?:batal(?:in|kan)?|cancel|hapus)\s+(?:kumpul(?:in)?\s+)?(?:foto\s+(?:ke\s+|jadi\s+)?)?pdf\b/i.test(clean)) {
        return { tool: 'img2pdf', mode: 'cancel', title: '' };
    }
    const pdfCollectMatch = clean.match(/^(?:tolong\s+|coba\s+)?(?:kumpul(?:in|kan)?|mulai|buka\s+mode|mode)\s+(?:foto\s+(?:ke\s+|jadi\s+)?)?pdf(?:\s+([\s\S]+))?$/i);
    if (pdfCollectMatch) {
        return { tool: 'img2pdf', mode: 'start', title: cleanSearchTail(pdfCollectMatch[1] || '') };
    }
    const pdfBuildMatch =
        clean.match(/^(?:tolong\s+|coba\s+|bantu\s+)?(?:jadi(?:in|kan)?|ubah(?:in|kan)?|gabung(?:in|kan)?|satukan|convert|konversi|buat(?:in|kan)?|bikin(?:in|kan)?)\s+(?:(?:semua\s+)?(?:foto|gambar)(?:-?(?:foto|gambar))?\s+(?:ini|tadi|tersebut)?\s*)?(?:ke|jadi|menjadi)?\s*pdf(?:\s+(?:namanya|judul(?:nya)?|file)?\s*([\s\S]+))?$/i)
        || clean.match(/^(?:foto|gambar)\s+(?:ke|jadi)\s+pdf(?:\s+([\s\S]+))?$/i);
    if (pdfBuildMatch) {
        return { tool: 'img2pdf', mode: 'build', title: cleanSearchTail(pdfBuildMatch[1] || '') };
    }
    if (chatId && isPdfSessionActive(chatId, senderJid) && /^(?:selesai|done|udah|sudah|cukup|gas\s+buat|buat\s+sekarang)(?:\s+([\s\S]+))?$/i.test(clean)) {
        const extra = clean.replace(/^(?:selesai|done|udah|sudah|cukup|gas\s+buat|buat\s+sekarang)\s*/i, '').trim();
        return { tool: 'img2pdf', mode: 'build', title: cleanSearchTail(extra) };
    }

    // 0d. Studio Foto & Edit AI (HD, Anime/Style, Polaroid, Kolase, Crop, Blur, Kompres, Hapus BG, Info Foto)
    if (/^(?:tolong\s+|coba\s+|bantu\s+)?(?:fitur|menu|daftar|cara\s+edit)\s+foto\b/i.test(clean)) {
        return { tool: 'photo_menu' };
    }
    if (/^(?:tolong\s+|coba\s+|bantu\s+)?(?:hd(?:in|kan)?|hdr(?:in|kan)?|remini(?:in|kan)?|upscale|jernih(?:in|kan)?|tajam(?:in|kan)?|perjelas|bagusin)\s+(?:foto|gambar|ini|dong|ya|nih)?/i.test(clean)
        || /\b(?:hd\s*in|jernih(?:in|kan)|upscale|remini)\s+(?:foto|gambar)\b/i.test(clean)) {
        const isHdr = /\b(?:hdr|ultra|tajam)\b/i.test(clean);
        return { tool: 'photo_hd', mode: isHdr ? 'hdr' : 'hd', args: clean.split(/\s+/) };
    }
    if (/^(?:tolong\s+|coba\s+|bantu\s+)?(?:hapus|hilang(?:in|kan)?|buang|bersih(?:in|kan)?)\s+(?:bg|background|latar(?:\s+belakang)?)(?:\s+(?:foto|gambar|ini))?/i.test(clean)) {
        return { tool: 'photo_rmbg' };
    }
    if (/^(?:tolong\s+|coba\s+|bantu\s+)?(?:bikin|buat|gabung(?:in|kan)?|satukan)\s+(?:kolase|collage|grid)(?:\s+(?:foto|gambar))?(?:\s+([\s\S]+))?$/i.test(clean)) {
        const m = clean.match(/\b(1x2|2x1|2x2|horizontal|vertical|vertikal)\b/i);
        return { tool: 'photo_kolase', args: m ? [m[1].toLowerCase()] : [] };
    }
    const polaroidMatch = clean.match(/^(?:tolong\s+|coba\s+|bantu\s+)?(?:bikin|buat(?:in|kan)?|jadi(?:in|kan)?|kasih)\s+(?:bingkai\s+|frame\s+)?polaroid(?:\s+([\s\S]+))?$/i);
    if (polaroidMatch) {
        return { tool: 'photo_polaroid', args: (polaroidMatch[1] || '').trim().split(/\s+/).filter(Boolean) };
    }
    const cropMatch = clean.match(/^(?:tolong\s+|coba\s+|bantu\s+)?(?:crop|potong)\s+(?:foto\s+)?(bulat|circle|lingkaran|square|1:1|4:5|16:9|9:16|3:4|4:3|story|ig)\b/i)
        || clean.match(/^(?:tolong\s+|coba\s+)?(?:jadi(?:in|kan)?|ubah)\s+(?:foto\s+)?(bulat|lingkaran|kotak)\b/i);
    if (cropMatch) {
        return { tool: 'photo_crop', ratio: cropMatch[1].toLowerCase() };
    }
    if (/^(?:tolong\s+|coba\s+)?(?:cek|info|lihat|analisa)\s+(?:warna(?:\s+dominan)?|palet|palette|info|ukuran|resolusi)\s+(?:foto|gambar)\b/i.test(clean)) {
        return { tool: 'photo_info' };
    }
    if (/^(?:tolong\s+|coba\s+)?(?:kompres|kecil(?:in|kan)|ringan(?:in|kan))\s+(?:ukuran\s+)?(?:foto|gambar)(?:\s+(\d+))?/i.test(clean)) {
        const m = clean.match(/(\d{2,4})/);
        return { tool: 'photo_compress', args: m ? [m[1]] : [] };
    }
    if (/^(?:tolong\s+|coba\s+)?(?:blur(?:in|kan)?|sensor(?:in|kan)?)\s+(?:foto|gambar)(?:\s+(\d+))?/i.test(clean)) {
        const m = clean.match(/(\d{1,2})/);
        return { tool: 'photo_blur', args: m ? [m[1]] : [] };
    }
    if (/^(?:tolong\s+|coba\s+)?(?:putar|rotate)\s+(?:foto|gambar)(?:\s+(90|180|270|kiri|kanan))?/i.test(clean)) {
        const m = clean.match(/\b(90|180|270|kiri|kanan)\b/i);
        return { tool: 'photo_rotate', args: m ? [m[1].toLowerCase()] : ['90'] };
    }
    if (/^(?:tolong\s+|coba\s+)?(?:flip|mirror|balik)\s+(?:foto|gambar)(?:\s+(h|v|horizontal|vertikal))?/i.test(clean)) {
        const m = clean.match(/\b(h|v|horizontal|vertikal)\b/i);
        return { tool: 'photo_flip', args: m ? [m[1].toLowerCase()] : ['h'] };
    }
    // Buat gambar / stiker AI lokal (WAJIB dicek sebelum photo_style agar "buatkan gambar kucing dengan gaya anime" tidak salah jadi edit foto!)
    const natStickerGenMatch = clean.match(/^(?:tolong\s+|coba\s+|bantu\s+|bantuin\s+)?(?:buat(?:in|kan)?|bikin(?:in|kan)?|generate)\s+(?:stiker|sticker)\s+(?:ai\s+)?([\s\S]+)$/i);
    if (natStickerGenMatch && natStickerGenMatch[1].trim().length >= 3) {
        return { tool: 'generate_sticker', prompt: natStickerGenMatch[1].trim() };
    }
    const natImgGenMatch = clean.match(/^(?:tolong\s+|coba\s+|bantu\s+|bantuin\s+)?(?:buat(?:in|kan)?|bikin(?:in|kan)?|gambar(?:in|kan)?|lukis(?:in|kan)?|generate|imagine)\s+(?:gambar|foto|ilustrasi|lukisan|art|image)\s+(?:ai\s+)?([\s\S]+)$/i);
    if (natImgGenMatch && natImgGenMatch[1].trim().length >= 3 && !/\b(?:ini|yang\s+ini|di\s+atas)\b/i.test(natImgGenMatch[1])) {
        return { tool: 'generate_image', prompt: natImgGenMatch[1].trim() };
    }

    const styleIntentMatch = clean.match(/^(?:tolong\s+|coba\s+|bantu\s+)?(?:edit(?:in)?|ubah(?:in)?|jadi(?:in|kan)?|ganti|ubah\s+gaya|kasih\s+(?:efek|filter|style)|foto)\s+(?:foto\s+|gambar\s+)?(?:ini\s+)?(?:jadi\s+|ke\s+|style\s+|gaya\s+|efek\s+)?([a-z0-9-]+)(?:\s+(?:dong|ya|nih))?$/i);
    if (styleIntentMatch) {
        const maybeStyle = resolvePhotoStyleKey(styleIntentMatch[1]);
        if (maybeStyle) {
            return { tool: 'photo_style', style: maybeStyle.key };
        }
    }
    if (!/^(?:tolong\s+|coba\s+|bantu\s+|bantuin\s+)?(?:buat(?:in|kan)?|bikin(?:in|kan)?|gambar(?:in|kan)?|generate|imagine)\b/i.test(clean)) {
        for (const token of clean.toLowerCase().split(/\s+/)) {
            if (/^(?:anime|ghibli|kartun|cartoon|sketsa|sketch|cyberpunk|vaporwave|watercolor|pixel|noir|glitch|vintage)$/.test(token)
                && /\b(?:foto|gambar|ini|edit|ubah|jadi(?:in|kan)?|gaya|style)\b/i.test(clean)) {
                const hit = resolvePhotoStyleKey(token);
                if (hit) return { tool: 'photo_style', style: hit.key };
            }
        }
    }

    // 0. Download media from pasted link or replied message:
    // "downloadin ini dong https://...", "tolong unduhin <url>", "download video ini" (reply)
    const hasDownloadVerb = /\b(?:download(?:in|kan)?|unduh(?:in|kan)?|simpan(?:in)?|save(?:in)?|sedot(?:in)?)\b/i.test(clean);
    if (hasDownloadVerb) {
        const urlInBody = clean.match(/https?:\/\/[^\s<>]+/i)?.[0] || '';
        const urlInQuoted = !urlInBody ? (String(quotedText || '').match(/https?:\/\/[^\s<>]+/i)?.[0] || '') : '';
        const targetUrl = (urlInBody || urlInQuoted).replace(/[),.;!?]+$/, '');
        if (targetUrl) {
            return { tool: 'download', url: targetUrl };
        }
        // Only hijack as download-missing-url if user clearly asks to download "ini"/"link"/"video"/"foto"
        if (/^(?:tolong\s+|coba\s+)?(?:download(?:in|kan)?|unduh(?:in|kan)?)\s*(?:ini|link(?:\s+ini)?|video(?:\s+ini)?|foto(?:\s+ini)?|gambar(?:\s+ini)?|reel(?:\s+ini)?|tiktok(?:\s+ini)?|ig(?:\s+ini)?|fb(?:\s+ini)?|yt(?:\s+ini)?|youtube(?:\s+ini)?|dong|ya|nih|plis|please|\s)*$/i.test(clean)) {
            return { tool: 'download', url: '' };
        }
    }

    if (clean.length > 220) return null;

    // 1. Music: "puterin lagu <q>", "downloadin lagu <q>", "cariin lagu <q>", "lagu <q>", "play <q>"
    const playMatch = clean.match(/^(?:tolong\s+|coba\s+)?(?:puter(?:in|kan)?|putar(?:in|kan)?|play|setel(?:in)?|cari(?:in|kan)?|download(?:in|kan)?|unduh(?:in|kan)?|kasih)\s+(?:lagu|musik|song|mp3|audio)\s+(?:judul(?:nya)?\s+)?(.+)$/i)
        || clean.match(/^(?:tolong\s+|coba\s+)?(?:lagu|musik|song)\s+(?:judul(?:nya)?\s+)?(.+)$/i)
        || clean.match(/^(?:tolong\s+)?(?:puterin|putar|play|setel)\s+(.+)$/i);
    if (playMatch && playMatch[1].trim().length >= 2) {
        const q = cleanSearchTail(playMatch[1]);
        if (q && !/^(apa|yang|bagus|seru|dong|ya)$/i.test(q)) {
            return { tool: 'play', query: q };
        }
    }

    // 1b. Video by title: "cariin video <q>", "downloadin video <q>", "video <q>", "vid <q>", "youtube <q>"
    const videoMatch = clean.match(/^(?:tolong\s+|coba\s+)?(?:cari(?:in|kan)?|download(?:in|kan)?|unduh(?:in|kan)?|kasih|ambil(?:in)?)\s+(?:video|vid|yt|youtube)\s+(?:judul(?:nya)?\s+)?(.+)$/i)
        || clean.match(/^(?:tolong\s+|coba\s+)?(?:video|vid|youtube|yt)\s+(?:judul(?:nya)?\s+)?(.+)$/i);
    if (videoMatch && videoMatch[1].trim().length >= 2) {
        const q = cleanSearchTail(videoMatch[1]);
        if (q && !/^(apa|yang|bagus|seru|ini|dong|ya)$/i.test(q)) {
            return { tool: 'video', query: q };
        }
    }

    // 2. Weather: "cuaca <kota>", "cek cuaca di <kota>", "gimana cuaca di <kota>"
    const weatherMatch = clean.match(/^(?:tolong\s+)?(?:(?:cek|gimana|bagaimana|info)\s+)?cuaca(?:\s+(?:di|kota|hari\s+ini\s+di))?(?:\s+([a-zA-Z][a-zA-Z\s]{1,40}))?$/i);
    if (weatherMatch) {
        const requestedCity = String(weatherMatch[1] || '').replace(/\b(sekarang|hari\s+ini|dong|ya|nih)\b/gi, '').trim();
        const savedCity = !requestedCity ? getUserMemory(senderJid).city : '';
        const city = requestedCity || savedCity;
        if (city) return { tool: 'cuaca', query: city };
    }

    // 3. Images: "cari gambar <q>", "cariin foto <q>", "gambar <q>"
    const imgMatch = clean.match(/^(?:tolong\s+)?(?:cari(?:in|kan)?\s+)?(?:gambar|foto|pic|image)\s+(.+)$/i);
    if (imgMatch && imgMatch[1].trim().length >= 2) {
        return { tool: 'gambar', query: cleanSearchTail(imgMatch[1]) };
    }

    // 4. Lyrics: "lirik <q>", "cari lirik <q>"
    const lyricMatch = clean.match(/^(?:tolong\s+)?(?:cari(?:in|kan)?\s+)?lirik(?:\s+lagu)?\s+(.+)$/i);
    if (lyricMatch && lyricMatch[1].trim().length >= 2) {
        return { tool: 'lirik', query: cleanSearchTail(lyricMatch[1]) };
    }

    // 5. Books: "cariin buku <judul>", "cari buku pelajaran <mapel> <jenjang>", "modul ajar <topik>", "buku paket <mapel> kelas <n>"
    const bookMatch = clean.match(/^(?:tolong\s+|coba\s+)?(?:cari(?:in|kan)?|kasih|rekomendasi(?:in|kan)?|info|download(?:in|kan)?|unduh(?:in|kan)?)?\s*(?:buku(?:\s+(?:paket|pelajaran|sekolah|siswa|guru))?|modul(?:\s+(?:ajar|belajar|sekolah))?|bahan\s+ajar|lks|novel|e-?book|komik|kitab)\s+(?:tentang\s+|judul(?:nya)?\s+)?(.+)$/i);
    if (bookMatch && bookMatch[1].trim().length >= 2) {
        const q = cleanSearchTail(bookMatch[1]);
        if (q && !/^(apa|yang|bagus|seru|dong|ya)$/i.test(q)) {
            return { tool: 'buku', query: q };
        }
    }

    // 6. Articles / Journals: "cariin artikel <topik>", "cari jurnal <topik>", "artikel tentang <topik>"
    const articleMatch = clean.match(/^(?:tolong\s+|coba\s+)?(?:cari(?:in|kan)?|kasih|info)?\s*(?:artikel|jurnal|makalah|paper|skripsi|bacaan)\s+(?:tentang\s+|mengenai\s+|soal\s+|judul(?:nya)?\s+)?(.+)$/i);
    if (articleMatch && articleMatch[1].trim().length >= 2) {
        const q = cleanSearchTail(articleMatch[1]);
        if (q && q.length >= 2) {
            return { tool: 'artikel', query: q };
        }
    }

    // 7. Movies & Legal Streaming Links:
    // "cariin film <judul>", "cariin link streaming film <judul>", "nonton <judul> dimana", "link streaming <judul>"
    const movieMatch =
        clean.match(/^(?:tolong\s+|coba\s+)?(?:cari(?:in|kan)?|kasih|info|rekomendasi(?:in|kan)?)?\s*(?:link\s+)?(?:streaming|nonton|tonton)(?:\s+(?:film|movie|series|drakor|anime|bioskop))?\s+(.+)$/i)
        || clean.match(/^(?:tolong\s+|coba\s+)?(?:cari(?:in|kan)?|kasih|info|rekomendasi(?:in|kan)?)?\s*(?:film|movie|series|drakor)\s+(?:judul(?:nya)?\s+|tentang\s+)?(.+)$/i);
    if (movieMatch && movieMatch[1].trim().length >= 2) {
        const q = cleanSearchTail(movieMatch[1].replace(/\b(legal|resmi|sub\s*indo)\b/gi, ''));
        if (q && q.length >= 2) {
            return { tool: 'film', query: q };
        }
    }

    return null;
}

async function executeBotToolIntent({ sock, msg, from, intent, unwrappedMsg = null }) {
    const sender = getSenderIdFromMsg(msg);
    if (intent.tool === 'shortlink') {
        await shortLinkCommand({ sock, msg, from, text: intent.url ? `.short ${intent.url}` : '.short' });
        return true;
    }
    if (intent.tool === 'ceklink') {
        await cekLinkCommand({ sock, msg, from, text: intent.url ? `.ceklink ${intent.url}` : '.ceklink' });
        return true;
    }
    if (intent.tool === 'img2pdf') {
        await imgToPdfCommand({
            sock,
            msg,
            from,
            sender,
            text: intent.title || '',
            unwrappedMsg,
            mode: intent.mode || 'build',
            title: intent.title || ''
        });
        return true;
    }
    if (intent.tool === 'download') {
        if (!intent.url) {
            await sock.sendMessage(from, {
                text: `Link-nya belum ketemu nih.\nKirim atau reply pesan yang ada link videonya ya, contoh:\n*stevia downloadin https://vt.tiktok.com/...*`
            }, { quoted: msg });
            return true;
        }
        await downloaderCommand({ sock, msg, from, text: `.media ${intent.url}` });
        return true;
    }
    if (intent.tool === 'play') {
        clearSearchUserSession(from, sender);
        await play(sock, msg, from, sender, 'play', intent.query.split(/\s+/));
        return true;
    }
    if (intent.tool === 'video') {
        await sock.sendMessage(from, { react: { text: '🔍', key: msg.key } }).catch(() => {});
        const ytRes = await yts(intent.query);
        const videos = (Array.isArray(ytRes?.videos) ? ytRes.videos : [])
            .filter(v => v && v.url && !v.live)
            .slice(0, 8)
            .map(v => ({
                title: v.title || intent.query,
                url: v.url,
                uploader: v.author?.name || '-',
                timestamp: v.timestamp || '-',
                views: Number(v.views || 0)
            }));

        if (!videos.length) {
            await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
            await sock.sendMessage(from, {
                text: `❌ Video tidak ditemukan untuk judul *${intent.query}*.`
            }, { quoted: msg });
            return true;
        }

        const listBody = videos
            .map((v, i) => {
                const shortTitle = v.title.length > 62 ? v.title.slice(0, 59) + '...' : v.title;
                const viewsStr = v.views ? ` · ${v.views.toLocaleString('id-ID')} views` : '';
                return `> *${i + 1}.* ${shortTitle}\n> _${v.uploader} · ${v.timestamp}${viewsStr}_`;
            })
            .join('\n\n');

        const listText = `🎬 *Hasil Pencarian Video*
> Kata kunci: *${intent.query}*

${listBody}

> Balas angka \`1\`–\`${videos.length}\` untuk mengunduh videonya.`;

        const sentMsg = await sock.sendMessage(from, { text: listText }, { quoted: msg });
        saveSearchSession({ from, sender, type: 'video', query: intent.query, results: videos, sentMsg });
        await sock.sendMessage(from, { react: { text: '📋', key: msg.key } }).catch(() => {});
        return true;
    }
    if (intent.tool === 'cuaca') {
        await cuacaCommand({ sock, msg, from, text: `.cuaca ${intent.query}` });
        return true;
    }
    if (intent.tool === 'gambar') {
        await gambarCommand({ sock, msg, from, text: `.gam ${intent.query}` });
        return true;
    }
    if (intent.tool === 'lirik') {
        await lirik(sock, msg, from, sender, 'lirik', intent.query.split(/\s+/));
        return true;
    }
    if (intent.tool === 'buku') {
        await sock.sendMessage(from, { react: { text: '📚', key: msg.key } }).catch(() => {});
        const books = await searchBooksKeyless(intent.query, 6);
        const sentMsg = await sock.sendMessage(from, { text: formatBooksReply(intent.query, books) }, { quoted: msg });
        saveSearchSession({ from, sender, type: 'buku', query: intent.query, results: books, sentMsg });
        await sock.sendMessage(from, { react: { text: books.length ? '✅' : '🔎', key: msg.key } }).catch(() => {});
        return true;
    }
    if (intent.tool === 'artikel') {
        await sock.sendMessage(from, { react: { text: '📰', key: msg.key } }).catch(() => {});
        const articles = await searchArticlesKeyless(intent.query, 5);
        const sentMsg = await sock.sendMessage(from, { text: formatArticlesReply(intent.query, articles) }, { quoted: msg });
        saveSearchSession({ from, sender, type: 'artikel', query: intent.query, results: articles, sentMsg });
        await sock.sendMessage(from, { react: { text: articles.length ? '✅' : '🔎', key: msg.key } }).catch(() => {});
        return true;
    }
    if (intent.tool === 'film') {
        await sock.sendMessage(from, { react: { text: '🎬', key: msg.key } }).catch(() => {});
        const movieData = await searchMoviesKeyless(intent.query, 4);
        await sock.sendMessage(from, { text: formatMoviesReply(intent.query, movieData) }, { quoted: msg });
        await sock.sendMessage(from, { react: { text: movieData.items.length ? '✅' : '🔎', key: msg.key } }).catch(() => {});
        return true;
    }
    if (intent.tool === 'photo_menu') {
        await photoStudioMenuCommand({ sock, msg, from });
        return true;
    }
    if (intent.tool === 'photo_hd') {
        await hdPhotoCommand({ sock, msg, from, cmd: intent.mode || 'hd', args: intent.args || [], unwrappedMsg });
        return true;
    }
    if (intent.tool === 'generate_image') {
        await generateAiImageCommand({ sock, msg, from, rawPrompt: intent.prompt });
        return true;
    }
    if (intent.tool === 'generate_sticker') {
        await generateAiStickerCommand({ sock, msg, from, rawPrompt: intent.prompt });
        return true;
    }
    if (intent.tool === 'photo_style') {
        await stylePhotoCommand({ sock, msg, from, cmd: 'editfoto', args: [intent.style || 'anime'], unwrappedMsg });
        return true;
    }
    if (intent.tool === 'photo_polaroid') {
        await polaroidPhotoCommand({ sock, msg, from, args: intent.args || [], unwrappedMsg });
        return true;
    }
    if (intent.tool === 'photo_kolase') {
        await kolasePhotoCommand({ sock, msg, from, args: intent.args || [], unwrappedMsg });
        return true;
    }
    if (intent.tool === 'photo_crop') {
        await cropPhotoCommand({ sock, msg, from, cmd: 'crop', args: [intent.ratio || '1:1'], unwrappedMsg });
        return true;
    }
    if (intent.tool === 'photo_rmbg') {
        await removeBgPhotoCommand({ sock, msg, from, unwrappedMsg });
        return true;
    }
    if (intent.tool === 'photo_info') {
        await infoPhotoCommand({ sock, msg, from, unwrappedMsg });
        return true;
    }
    if (intent.tool === 'photo_compress') {
        await compressPhotoCommand({ sock, msg, from, args: intent.args || [], unwrappedMsg });
        return true;
    }
    if (intent.tool === 'photo_blur') {
        await blurPhotoCommand({ sock, msg, from, args: intent.args || [], unwrappedMsg });
        return true;
    }
    if (intent.tool === 'photo_rotate') {
        await rotatePhotoCommand({ sock, msg, from, args: intent.args || ['90'], unwrappedMsg });
        return true;
    }
    if (intent.tool === 'photo_flip') {
        await flipPhotoCommand({ sock, msg, from, args: intent.args || ['h'], unwrappedMsg });
        return true;
    }
    return false;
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

const autoVnBagMap = new Map();

function pickAutoReplyIsVn(chatId = 'global', replyMode = 'auto') {
    const isOneToTwo = replyMode === 'auto_1_2';
    const key = `${String(chatId || 'global')}:${isOneToTwo ? '1_2' : '1_4'}`;
    let bag = autoVnBagMap.get(key);
    if (!bag || !bag.length) {
        // Text-first ratio:
        // 'auto_1_2': 1 VN : 2 Chat (total 3 replies)
        // 'auto' / 'auto_1_4': 1 VN : 4 Chat (total 5 replies)
        bag = isOneToTwo
            ? [true, false, false]
            : [true, false, false, false, false];
        for (let i = bag.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [bag[i], bag[j]] = [bag[j], bag[i]];
        }
        if (autoVnBagMap.size > 300) {
            const oldest = autoVnBagMap.keys().next().value;
            if (oldest !== undefined) autoVnBagMap.delete(oldest);
        }
    }
    const isVn = bag.pop();
    autoVnBagMap.set(key, bag);
    return isVn;
}

function isTextSuitableForVn(replyText = '', { isLongForm = false, isIntro = false } = {}) {
    const cleanReply = String(replyText || '').trim();
    const maxLen = isLongForm ? 6500 : (isIntro ? 950 : 280);
    if (!cleanReply || cleanReply.length > maxLen) return false;
    if (/https?:\/\/|```|\n\s*[-*•\d]+\./i.test(cleanReply)) return false;
    return true;
}

function shouldSendAsVoiceNote({ from, channel, fromIncomingVn, replyMode, replyText, isLongForm = false, isIntro = false, cachedAvailable = false }) {
    if (channel === 'vn') return true;
    if (channel === 'chat') return false;
    if (fromIncomingVn) return true;
    if (replyMode === 'vn') return true;
    if (replyMode === 'chat') return false;

    // 'auto' or 'auto_1_2' mode: kirim VN sesekali baik dari cache maupun sintesis AI lokal baru
    if (isLongForm) return false;
    if (!isTextSuitableForVn(replyText, { isLongForm, isIntro })) return false;
    return pickAutoReplyIsVn(from, replyMode);
}

async function handleSteviaControlAction({ sock, msg, from, control, senderName = 'Kamu' }) {
    const senderJid = msg?.key?.participant || msg?.key?.remoteJid || from;

    if (control.type === 'reset') {
        resetLocalAIChat(from);
        if (from.endsWith('@g.us')) clearGroupContext(from, { clearTopics: false });
        await sock.sendMessage(from, {
            text: 'Oke, riwayat obrolan singkat Stevia di chat ini udah direset. Memori permanen & topik utama grup tetap tersimpan.'
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'group_topics') {
        let groupName = '';
        if (from.endsWith('@g.us')) {
            try {
                const meta = await sock.groupMetadata(from);
                groupName = meta?.subject || '';
            } catch {}
        }
        await sock.sendMessage(from, {
            text: formatGroupTopicsText(from, groupName)
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'memory_show') {
        await sock.sendMessage(from, {
            text: formatUserMemoryText(senderJid, senderName)
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'memory_clear') {
        clearUserMemory(senderJid);
        await sock.sendMessage(from, {
            text: 'Oke, memori permanen kamu di Stevia udah dihapus.'
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'learned_list') {
        await sock.sendMessage(from, {
            text: formatLearnedKnowledgeText(from)
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'learned_delete') {
        const removed = deleteLearnedEntry(from, control.key);
        await sock.sendMessage(from, {
            text: removed
                ? `Oke, ilmu/panggilan *${control.key}* sudah aku hapus.`
                : `Aku nggak nemu catatan ilmu/panggilan *${control.key}*. Cek pakai *stevia ilmu*.`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'reminder_list') {
        await sock.sendMessage(from, {
            text: formatReminderListText(from, senderJid)
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'reminder_cancel') {
        const removed = cancelReminderByIndex(from, senderJid, control.index);
        await sock.sendMessage(from, {
            text: removed
                ? `Oke, pengingat *${removed.message}* sudah dibatalkan.`
                : `Pengingat nomor *${control.index}* nggak ditemukan. Cek pakai *stevia reminder*.`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'todo_list') {
        await sock.sendMessage(from, {
            text: formatTodoListText(senderJid, senderName)
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'todo_done') {
        const updated = markTodoDoneByIndex(senderJid, control.index);
        await sock.sendMessage(from, {
            text: updated
                ? `Sip, tugas *${updated.text}* ditandai selesai ✅.`
                : `To-do nomor *${control.index}* nggak ditemukan. Cek pakai *stevia todo*.`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'todo_delete') {
        const removed = deleteTodoByIndex(senderJid, control.index);
        await sock.sendMessage(from, {
            text: removed
                ? `Oke, to-do *${removed.text}* sudah dihapus.`
                : `To-do nomor *${control.index}* nggak ditemukan. Cek pakai *stevia todo*.`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'todo_clear_done') {
        const count = clearTodos(senderJid, { doneOnly: true });
        await sock.sendMessage(from, {
            text: count
                ? `Oke, *${count}* to-do yang sudah selesai dibersihkan.`
                : `Belum ada to-do selesai yang perlu dibersihkan.`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'todo_clear') {
        const count = clearTodos(senderJid, { doneOnly: false });
        await sock.sendMessage(from, {
            text: count
                ? `Oke, semua (*${count}*) daftar to-do kamu sudah dihapus.`
                : `Daftar to-do kamu memang masih kosong.`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'speaker_list') {
        const prefs = getChatAiPrefs(from);
        await sock.sendMessage(from, {
            text: formatSpeakerPresetList(prefs.speakerId)
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'mood_list') {
        const prefs = getChatAiPrefs(from);
        const lines = Object.entries(STEVIA_MOOD_PRESETS).map(([k, v]) => `> \`${k}\` ${v.label}${k === prefs.mood ? ' _(aktif)_' : ''}`);
        await sock.sendMessage(from, {
            text: `🎀 *Gaya Bicara Stevia*\n${lines.join('\n')}\n\n> Ganti: \`stevia gaya kalem / ceria / serius\``
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'mood') {
        updateChatAiPrefs(from, { mood: control.mood });
        await sock.sendMessage(from, {
            text: `Oke, gaya Stevia di chat ini diubah ke *${STEVIA_MOOD_PRESETS[control.mood].label}*.`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'auto') {
        updateChatAiPrefs(from, { autoReply: control.enable });
        await sock.sendMessage(from, {
            text: `Auto-balas Stevia di chat ini sekarang *${control.enable ? 'AKTIF' : 'NONAKTIF'}*.`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'nimbrung') {
        updateChatAiPrefs(from, { nimbrung: control.enable });
        await sock.sendMessage(from, {
            text: `Nimbrung otomatis Stevia di grup ini sekarang *${control.enable ? 'AKTIF' : 'NONAKTIF'}*.`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'proactive') {
        updateChatAiPrefs(ALL_PRIVATE_CHATS_KEY, { proactiveGreeting: control.enable });
        await sock.sendMessage(from, {
            text: `Sapaan proaktif Stevia di chat pribadi (pagi & malam) sekarang *${control.enable ? 'AKTIF' : 'NONAKTIF'}*.`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'expressive') {
        updateChatAiPrefs(from, { expressiveMode: control.enable });
        await sock.sendMessage(from, {
            text: `Reaksi emoji & stiker ekspresif Stevia di chat ini sekarang *${control.enable ? 'AKTIF' : 'NONAKTIF'}*.`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'mode') {
        updateChatAiPrefs(from, { replyMode: control.mode });
        const label = control.mode === 'vn'
            ? 'Selalu Voice Note'
            : (control.mode === 'chat'
                ? 'Selalu Chat Teks'
                : (control.mode === 'auto_1_2'
                    ? 'Auto (1 VN : 2 Chat)'
                    : 'Auto (Utamakan Chat · Jarang VN 1:4)'));
        await sock.sendMessage(from, {
            text: `Mode balasan Stevia sekarang: *${label}*.`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'speaker') {
        updateChatAiPrefs(from, { speakerId: control.speakerId });
        await sock.sendMessage(from, {
            text: `Speaker suara Stevia diubah ke *#${control.speakerId} — ${getSpeakerPresetLabel(control.speakerId)}*.`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'speed') {
        updateChatAiPrefs(from, { speechSpeed: control.speed });
        await sock.sendMessage(from, {
            text: `Kecepatan suara Stevia diubah ke *${control.speed.toFixed(1)}x*.`
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'status') {
        let detectedConn = null;
        try {
            detectedConn = await detectAvailableOllamaModel(1500);
        } catch {}
        const online = Boolean(detectedConn);
        const prefs = getChatAiPrefs(from);
        const pcPrefs = getChatAiPrefs(ALL_PRIVATE_CHATS_KEY);
        const cfg = getOllamaConfig();
        const activeModel = detectedConn?.model || cfg.model;
        const stt = await getSttStatus();
        const remCount = listActiveRemindersForUser(from, senderJid).length;
        const todoPending = getUserTodos(senderJid).filter(t => !t.done).length;
        const learnedStats = getLearnedStats(from);
        const modeLabel = prefs.replyMode === 'vn'
            ? 'VN'
            : (prefs.replyMode === 'chat'
                ? 'Chat'
                : (prefs.replyMode === 'auto_1_2'
                    ? 'Auto (1 VN : 2 Chat)'
                    : 'Auto (1 VN : 4 Chat)'));
        const moodLabel = STEVIA_MOOD_PRESETS[prefs.mood]?.label || 'Santai';
        const nimbrungLabel = !prefs.nimbrung
            ? 'OFF'
            : (prefs.autoReply ? 'ON (tiap 8 chat · jeda 3m)' : 'TERJEDA (Auto Balas OFF)');

        let groupProtectionBlock = '';
        if (from.endsWith('@g.us')) {
            const gCfg = getGroupConfig()[from] || {};
            const modCfg = getGroupModConfig(from);
            const flag = (v) => (v ? 'ON ✅' : 'OFF ❌');
            groupProtectionBlock = `

🛡️ *Proteksi Grup*
> Antibot · *${flag(gCfg.antibot === true)}* · Antistatus · *${flag(gCfg.antistatus === true)}*
> Antilink · *${flag(gCfg.antilink === true)}* · Cek Link · *${flag(gCfg.ceklink !== false)}*
> Badword · *${flag(gCfg.badword === true)}* · Notif · *${flag(gCfg.notif === true)}*
> Gambar Bot · *${flag(gCfg.allowImage !== false)}* · Adzan · *${flag(gCfg.adzan === true)}*
> Anti-Spam · *${flag(modCfg.antispam?.enabled)}* · Anti-Forward · *${flag(modCfg.antiforward?.enabled)}*
> Verifikasi · *${flag(modCfg.verification?.enabled)}*`;
        }

        const botIdentity = resolveBotIdentity(sock, from);
        await sock.sendMessage(from, {
            text: `🌸 *Status ${botIdentity.botName}*
> AI Lokal · ${online ? '🟢 Online' : '🔴 Offline'}
> Model · \`${activeModel}\`
> Nama Bot · *${botIdentity.botName}*
> Profil Suara · *${getVoiceProfileLabel(botIdentity.voiceProfile)}*
> Auto Balas · *${prefs.autoReply ? 'Aktif' : 'Nonaktif'}*
> Nimbrung · *${nimbrungLabel}*
> Ekspresi · *${prefs.expressiveMode ? 'Aktif' : 'Nonaktif'}*
> Sapaan Pribadi · *${pcPrefs.proactiveGreeting ? 'Aktif' : 'Nonaktif'}*
> Mode Balas · *${modeLabel}*
> Gaya · *${moodLabel}*
> Suara VN · ${getTtsStatusLabel(prefs.speakerId, botIdentity.voiceProfile)}
> Pengingat · *${remCount} aktif*
> To-Do · *${todoPending} aktif*
> Belajar · *${learnedStats.aliasesCount} kontak · ${learnedStats.termsCount} istilah*
> Dengar VN · ${stt.available ? `🟢 ${stt.engine}` : '⚪ Belum aktif'}${groupProtectionBlock}

> 🌐 Website · ${String(process.env.LANDING_URL || '').trim().replace(/\/+$/, '') || 'https://mrabot.mrapro.site'}
> 📋 Perintah bot: \`.menu\``
        }, { quoted: msg });
        return true;
    }

    if (control.type === 'help') {
        const botIdentity = resolveBotIdentity(sock, from);
        await sock.sendMessage(from, {
            text:
`🌸 *${botIdentity.botName} AI*
Panggil langsung tanpa titik di awal pesan ✨

*Obrolan*
> \`stevia <pesan>\` ngobrol santai
> \`stevia vn <pesan>\` balas voice note
> \`stevia chat <pesan>\` balas teks
> \`stevia ceritakan dongeng 3 menit\` · \`lanjutkan\`

*Asisten & Pencarian*
> \`stevia inget <info>\` · \`memori\` · \`lupa memori\`
> \`stevia ingetin 30 menit lagi <pesan>\` · \`reminder\`
> \`stevia tiap jam 8 pagi ingetin kerja\`
> \`stevia catat todo <tugas>\` · \`todo\` · \`selesai todo 1\`
> \`stevia puterin lagu <judul>\` · \`lirik <judul>\`
> \`stevia nyanyiin <judul> pake gitar / piano\`
> \`stevia cariin buku <judul>\` · \`artikel <topik>\`
> \`stevia cariin film <judul>\` · \`cuaca <kota>\`
> \`stevia cari gambar <kata>\` · \`downloadin <link>\`
> \`stevia kirim pesan pribadi ke 08xx isi ...\`

*Belajar & Topik Grup*
> \`stevia tag <nama>\` · \`ilmu\` · \`lupa ilmu <kata>\` · \`topik\`

*Pengaturan*
> \`stevia auto on/off\` · \`nimbrung on/off\`
> \`stevia ekspresi on/off\` · \`sapaan on/off\`
> \`stevia mode vn / chat / auto\`
> \`stevia gaya santai / kalem / ceria / serius / humoris\`
> \`stevia daftar speaker\` · \`speaker 0-9\` · \`speed 1.0\`
> \`stevia status\` · \`reset\`

> 🌐 Website · ${String(process.env.LANDING_URL || '').trim().replace(/\/+$/, '') || 'https://mrabot.mrapro.site'}
> 📋 Perintah bot: \`.menu\``
        }, { quoted: msg });
        return true;
    }

    return false;
}

async function generateSteviaText({
    from,
    prompt,
    historyPrompt = null,
    system,
    senderName = '',
    botName = 'Stevia',
    isLongForm = false,
    ensureName = false,
    maxTokens = 200,
    temperature = 0.52,
    maxSentences = 2,
    timeoutMs = 45_000
}) {
    const cleanName = cleanDisplayUsername(senderName);
    const applySanitizer = (raw) => {
        const sanitized = sanitizeSteviaUserReply(raw, cleanName, { isLongForm, ensureName, botName });
        return isLongForm ? sanitized : repairRoboticSteviaReply(sanitized, historyPrompt || prompt, from);
    };

    try {
        const { reply } = await askLocalAI({
            chatId: from,
            prompt,
            historyPrompt,
            system,
            maxTokens,
            temperature,
            maxSentences,
            keepHistory: true,
            timeoutMs,
            postProcessReply: applySanitizer
        });
        return { reply: applySanitizer(reply), error: null };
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
                if (aiResponse) return { reply: applySanitizer(aiResponse), error: null };
            } catch (err) {
                console.error('OpenRouter fallback error (Stevia):', err.response?.data || err.message);
            }
        }

        return { reply: '', error: localErr };
    }
}

const VN_RECORDING_PRESENCE_MS = Math.max(
    5_000,
    Math.min(10_000, Number(process.env.STEVIA_VN_PRESENCE_MS || 7_500))
);

function startBriefRecordingPresence(sock, jid, maxMs = VN_RECORDING_PRESENCE_MS) {
    if (!sock?.sendPresenceUpdate || !jid) return () => {};
    let stopped = false;
    let timer = null;
    const stop = () => {
        if (stopped) return;
        stopped = true;
        if (timer) clearTimeout(timer);
        sock.sendPresenceUpdate('paused', jid).catch(() => {});
    };
    sock.sendPresenceUpdate('recording', jid).catch(() => {});
    timer = setTimeout(stop, maxMs);
    if (typeof timer.unref === 'function') timer.unref();
    return stop;
}

function classifySteviaContext(prompt = '') {
    const clean = String(prompt || '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!clean) return { contextKey: '', maxVariants: 1, suspicious: false };

    // Konteks rawan bikin curiga (dituduh bot/AI, ditanya pembuat, ditanya asli/bukan, tes repetisi) -> maks 5 variasi
    if (/\b(?:bot|robot|ai|chatgpt|gpt|gemini|claude|ollama|llm|npc|auto\s*reply|balasan\s+otomatis|program\s+komputer|bukan\s+manusia|orang\s+beneran|manusia\s+asli|jawaban\s+template)\b/i.test(clean)) {
        return { contextKey: 'intent:accusation_bot', maxVariants: 5, suspicious: true };
    }
    if (/\b(?:siapa\s+(?:yang\s+)?(?:buat|bikin|ciptain|nyiptain|program|koding|coding|dev(?:eloper)?)|pembuat(?:mu|\s+kamu)|creator(?:mu)?|pencipta(?:mu)?|developer(?:mu)?|owner(?:mu)?|yang\s+punya\s+kamu|dikembangin\s+siapa)\b/i.test(clean)) {
        return { contextKey: 'intent:who_made_you', maxVariants: 5, suspicious: true };
    }
    if (/\b(?:kamu\s+(?:nyata|asli|beneran)|orang\s+asli|cewe(?:k)?\s+asli|cewe(?:k)?\s+beneran|beneran\s+cewe(?:k)?|beneran\s+manusia|suara\s+asli|suara\s+beneran|voice\s*note\s+asli|pap\b|foto\s+asli|palsu\s+ya|fake\s+ya)\b/i.test(clean)) {
        return { contextKey: 'intent:are_you_real', maxVariants: 5, suspicious: true };
    }
    if (/\b(?:kok\s+(?:jawab(?:nya|annya)?|balas(?:nya|annya)?)\s+(?:gitu|sama|aneh|kaku|cepet)|ulang\s+(?:terus|mulu|lagi)|jawaban\s+sama|kayak\s+(?:mesin|cs)|customer\s+service|cepet\s+banget\s+(?:balas|bls|jawab)|kok\s+cepet\s+banget)\b/i.test(clean)) {
        return { contextKey: 'intent:repeat_test', maxVariants: 5, suspicious: true };
    }

    // Sapaan/basa-basi pendek yang sering diulang -> maks 5 (greeting utama tetap 8 di GREETING_VARIANTS)
    if (/^(?:(?:selamat|met)\s+)?pagi\b/.test(clean)) {
        return { contextKey: 'intent:morning', maxVariants: 5, suspicious: false };
    }
    if (/^(?:(?:selamat|met)\s+)?siang\b/.test(clean)) {
        return { contextKey: 'intent:afternoon', maxVariants: 5, suspicious: false };
    }
    if (/^(?:(?:selamat|met)\s+)?sore\b/.test(clean)) {
        return { contextKey: 'intent:evening', maxVariants: 5, suspicious: false };
    }
    if (/^(?:(?:selamat|met)\s+)?(?:malam|malem)\b/.test(clean)) {
        return { contextKey: 'intent:night', maxVariants: 5, suspicious: false };
    }
    if (/\b(?:apa\s*kabar|g(?:i)?m(?:a)?na\s*kabar(?:nya)?|kabar\s*(?:g(?:i)?m(?:a)?na|nya)|how\s*are\s*you)\b/i.test(clean)) {
        return { contextKey: 'intent:how_are_you', maxVariants: 5, suspicious: false };
    }
    if (/\b(?:lagi\s*(?:apa|ngapain)|lg\s*(?:apa|ngapain)|ngapain\s*(?:nih|aja|skrg|sekarang)?)\b/i.test(clean)) {
        return { contextKey: 'intent:what_doing', maxVariants: 5, suspicious: false };
    }
    if (/\b(?:makasi(?:h)?|terima\s*kasih|thank(?:s|\s*you)|tengkyu|thx)\b/i.test(clean)) {
        return { contextKey: 'intent:thanks', maxVariants: 5, suspicious: false };
    }
    if (/\b(?:mau\s+tidur|duluan\s+ya|pamit|good\s*night|met\s+tidur|dadah|bye)\b/i.test(clean)) {
        return { contextKey: 'intent:bye_sleep', maxVariants: 5, suspicious: false };
    }

    // Konteks lain yang tidak bikin orang curiga -> cukup 1 saja, tidak perlu generate lagi
    return { contextKey: clean.slice(0, 80), maxVariants: 1, suspicious: false };
}

async function sendSteviaReply({
    sock,
    msg,
    from,
    prompt,
    replyText,
    channel,
    fromIncomingVn,
    isLongForm = false,
    isIntro = false,
    ttsMaxChars = 700,
    stopRecordingPresence = null,
    simulateHumanTyping = false,
    skipTextPoolSave = false,
    skipTtsCache = false,
    disableContextVnPool = false,
    overrideVoiceProfile = null
}) {
    const prefs = getChatAiPrefs(from);
    const botIdentity = resolveBotIdentity(sock, from);
    const ctxInfo = (!isLongForm && !disableContextVnPool) ? classifySteviaContext(prompt) : { contextKey: '', maxVariants: 1, suspicious: false };
    if (!skipTextPoolSave && !disableContextVnPool && ctxInfo.suspicious && replyText && replyText.length <= 400) {
        registerContextTextReply(ctxInfo.contextKey, replyText, ctxInfo.maxVariants);
    }
    const voiceEmo = overrideVoiceProfile || ((!isLongForm && !isIntro)
        ? detectVoiceEmotionProfile({ prompt, replyText, mood: prefs.mood, baseSpeed: prefs.speechSpeed })
        : { emotion: 'neutral', speed: prefs.speechSpeed, cfgStrength: null });
    const ttsOpts = {
        sid: prefs.speakerId,
        voiceProfile: botIdentity.voiceProfile,
        speed: voiceEmo.speed ?? prefs.speechSpeed,
        emotion: voiceEmo.emotion,
        cfgStrength: voiceEmo.cfgStrength,
        maxChars: isLongForm ? Math.max(ttsMaxChars, 1800) : (isIntro ? 950 : 700),
        pauseMs: isLongForm ? 120 : 0,
        isLongForm,
        skipCache: skipTtsCache,
        contextKey: (!isLongForm && !disableContextVnPool) ? ctxInfo.contextKey : '',
        maxContextVariants: ctxInfo.maxVariants
    };
    const isAutoMode = channel === 'default' && !fromIncomingVn && (prefs.replyMode === 'auto' || prefs.replyMode === 'auto_1_2');
    const suitableForBgVn = !isLongForm && isTextSuitableForVn(replyText, { isLongForm, isIntro });
    const cachedAvailable = !skipTtsCache && suitableForBgVn && isVoiceNoteCached(replyText, ttsOpts);
    const pooledContextVn = (!skipTtsCache && !disableContextVnPool && !cachedAvailable && isAutoMode && !isLongForm && ctxInfo.contextKey && voiceEmo.emotion === 'neutral')
        ? getCachedContextVn(ctxInfo.contextKey, from, { minPoolSize: ctxInfo.maxVariants, maxVariants: ctxInfo.maxVariants })
        : null;

    const vnAllowedByBot = !sock?._botFeatures || sock._botFeatures.voiceNote !== false;
    const sendVn = vnAllowedByBot && shouldSendAsVoiceNote({
        from,
        channel,
        fromIncomingVn,
        replyMode: prefs.replyMode,
        replyText,
        isLongForm,
        isIntro,
        cachedAvailable: cachedAvailable || Boolean(pooledContextVn)
    });

    const triggerExpressive = () => {
        if (!isLongForm && !isIntro && prefs.expressiveMode !== false) {
            maybeSendSteviaReaction({ sock, from, msg, text: prompt, replyText }).catch(() => {});
            maybeSendSteviaMoodSticker({ sock, from, msg, text: prompt, replyText, probability: 0.35 }).catch(() => {});
        }
    };

    if (sendVn) {
        const useInstantCache = !skipTtsCache && (cachedAvailable || Boolean(pooledContextVn));
        const stopRecording = useInstantCache ? null : (stopRecordingPresence || startBriefRecordingPresence(sock, from));
        if (useInstantCache && stopRecordingPresence) stopRecordingPresence();
        try {
            const vn = useInstantCache
                ? (cachedAvailable ? await synthesizeVoiceNoteOpus(replyText, ttsOpts) : pooledContextVn)
                : await synthesizeVoiceNoteOpus(replyText, ttsOpts);
            stopRecording?.();
            await sock.sendMessage(from, {
                audio: vn.buffer,
                mimetype: vn.mimetype,
                ptt: true
            }, { quoted: msg });
            triggerExpressive();
            return;
        } catch (ttsErr) {
            stopRecording?.();
            console.error('❌ TTS Voice Note error (Stevia):', ttsErr.message);
        }
    } else {
        if (stopRecordingPresence) stopRecordingPresence();
        if (vnAllowedByBot && !skipTtsCache && !disableContextVnPool && isAutoMode && suitableForBgVn && !cachedAvailable && !pooledContextVn) {
            queueBackgroundVoiceNote(replyText, ttsOpts);
        }
    }

    if (simulateHumanTyping) {
        await sock.sendPresenceUpdate?.('composing', from)?.catch?.(() => {});
        const delayMs = Math.min(1500, Math.max(650, Math.round(String(replyText || '').length * 18)));
        await new Promise(r => setTimeout(r, delayMs));
        await sock.sendPresenceUpdate?.('paused', from)?.catch?.(() => {});
    }

    await sock.sendMessage(from, { text: replyText }, { quoted: msg });
    triggerExpressive();
}

function maybePrimeUnknownTermTeach(chatId = '', senderJid = '', userPrompt = '', aiReply = '') {
    if (!chatId || !userPrompt || !aiReply) return;
    const unsure = /(?:belum\s+tau|nggak\s+tau|ga\s+tau|gak\s+tau|kurang\s+paham|kurang\s+tau|nggak\s+ngerti|bingung|maksudnya\s+apa|belum\s+kenal)/i.test(aiReply);
    if (!unsure) return;

    const cleanQ = String(userPrompt || '').replace(/[?!.,]+$/g, '').trim();
    const mAsk =
        cleanQ.match(/^(?:apa(?:an)?\s+(?:sih\s+|itu\s+)?|arti(?:nya)?\s+(?:kata\s+)?|maksud(?:nya)?\s+(?:dari\s+|kata\s+)?|siapa\s+(?:itu\s+|sih\s+)?)([a-zA-Z0-9\s'-]{2,35})$/i) ||
        cleanQ.match(/^([a-zA-Z0-9\s'-]{2,35})\s+(?:itu\s+)?(?:artinya|maksudnya|siapa)\s+apa$/i);
    if (!mAsk) return;

    const candidate = mAsk[1].trim();
    if (/^(?:aku|kamu|dia|ini|itu|saya|stevia|stevi|bot|ai|yang)$/i.test(candidate)) return;
    setPendingTeach({ chatId, senderJid, type: 'term_meaning', key: candidate });
}

async function handleTeachOrClarify({ sock, msg, from, senderJid, senderName, text, unwrappedMsg }) {
    const contextInfo = getQuotedContextInfo(unwrappedMsg, msg);
    const mentionedJids = Array.isArray(contextInfo?.mentionedJid) ? contextInfo.mentionedJid : [];
    const quotedParticipant = contextInfo?.participant || '';
    const botIds = [sock?.user?.id, sock?.user?.lid].filter(Boolean);
    const pending = getPendingTeach({ chatId: from, senderJid });

    const teachAlias = parseTeachAliasMessage({
        text,
        mentionedJids,
        quotedParticipant,
        botIds,
        pending
    });

    if (teachAlias) {
        let displayName = getCachedContactName([teachAlias.jid]) || '';
        if (!displayName && from.endsWith('@g.us')) {
            try {
                displayName = await resolveMemberDisplayName(sock, from, teachAlias.jid);
            } catch {}
        }
        const saved = saveLearnedAlias({
            chatId: from,
            alias: teachAlias.alias,
            jid: teachAlias.jid,
            displayName,
            learnedBy: senderName
        });
        clearPendingTeach({ chatId: from, senderJid });

        const mentionTag = formatWaMentionTag(teachAlias.jid);
        const aliasLabel = saved?.alias || teachAlias.alias;
        const replyMsg = teachAlias.messageTail
            ? `Oke siap, udah aku inget *${aliasLabel}* itu ${mentionTag}! Langsung aku panggilin nih:\n${mentionTag} ${teachAlias.messageTail}`
            : `Oke siap, udah aku update! Sekarang aku udah kenal *${aliasLabel}* itu ${mentionTag}. Nanti kalau suruh tag tinggal bilang *stevia tag ${aliasLabel}* ya!`;

        await sock.sendMessage(from, {
            text: replyMsg,
            mentions: [teachAlias.jid]
        }, { quoted: msg });
        return true;
    }

    const teachTerm = parseTeachTermMessage({ text, pending });
    if (teachTerm) {
        const saved = saveLearnedTerm({
            chatId: from,
            term: teachTerm.term,
            meaning: teachTerm.meaning,
            learnedBy: senderName
        });
        clearPendingTeach({ chatId: from, senderJid });
        await sock.sendMessage(from, {
            text: `Oke siap, ilmu baru udah aku catet! Sekarang aku paham *${saved?.term || teachTerm.term}* artinya *${saved?.meaning || teachTerm.meaning}*.`
        }, { quoted: msg });
        return true;
    }

    return false;
}

async function handleTagPersonRequest({ sock, msg, from, isGroup, senderJid, activeName, body, mentionedJids = [] }) {
    const tagReq = parseTagPersonIntent(body, mentionedJids);
    if (!tagReq) return false;

    const botIds = [sock?.user?.id, sock?.user?.lid].filter(Boolean);
    const isBotJid = (jid) => Boolean(jid) && botIds.some(b => b && areJidsSameUser(b, jid));
    const directJid = (tagReq.directMentionedJid && !isBotJid(tagReq.directMentionedJid))
        ? tagReq.directMentionedJid
        : '';

    if (directJid) {
        if (!/^(dia|orang|orangnya|ini|itu)$/i.test(tagReq.targetName)) {
            saveLearnedAlias({
                chatId: from,
                alias: tagReq.targetName,
                jid: directJid,
                displayName: getCachedContactName([directJid]) || '',
                learnedBy: activeName
            });
        }
        clearPendingTeach({ chatId: from, senderJid });
        await sock.sendMessage(from, {
            text: `${formatWaMentionTag(directJid)}${tagReq.messageTail ? ` ${tagReq.messageTail}` : ''}`,
            mentions: [directJid]
        }, { quoted: msg });
        return true;
    }

    let resolved = resolveLearnedAlias(from, tagReq.targetName);
    if (!resolved && isGroup) {
        const grpMatch = await resolveGroupMemberByName({ sock, from, targetName: tagReq.targetName });
        if (grpMatch?.jid) {
            resolved = saveLearnedAlias({
                chatId: from,
                alias: tagReq.targetName,
                jid: grpMatch.jid,
                displayName: grpMatch.displayName || '',
                learnedBy: 'group_lookup'
            }) || { jid: grpMatch.jid, alias: tagReq.targetName, displayName: grpMatch.displayName || '' };
        }
    }

    if (resolved?.jid) {
        clearPendingTeach({ chatId: from, senderJid });
        await sock.sendMessage(from, {
            text: `${formatWaMentionTag(resolved.jid)}${tagReq.messageTail ? ` ${tagReq.messageTail}` : ''}`,
            mentions: [resolved.jid]
        }, { quoted: msg });
        return true;
    }

    setPendingTeach({
        chatId: from,
        senderJid,
        type: 'tag_alias',
        key: tagReq.targetName,
        messageTail: tagReq.messageTail
    });

    await sock.sendMessage(from, {
        text: `Aku belum tau nih *${tagReq.targetName}* itu yang mana 🤔 Coba kamu tag orangnya sekali (contoh: *ni yang saya tag @orangnya*) atau reply chat dia bilang *ini ${tagReq.targetName}*, nanti langsung aku inget dan bisa aku tag!`
    }, { quoted: msg });
    return true;
}

async function handleSteviaReminderRequest({ sock, msg, from, isGroup, senderJid, activeName, body, mentionedJids = [] }) {
    const botIds = [sock?.user?.id, sock?.user?.lid].filter(Boolean);
    const isBotJid = (jid) => Boolean(jid) && botIds.some(b => b && areJidsSameUser(b, jid));
    const filteredMentions = (Array.isArray(mentionedJids) ? mentionedJids : []).filter(j => j && !isBotJid(j));

    const reminderReq = parseReminderRequest(body, filteredMentions);
    if (!reminderReq) return false;

    let targetJid = '';
    if (reminderReq.directMentionedJid && !isBotJid(reminderReq.directMentionedJid)) {
        targetJid = reminderReq.directMentionedJid;
        if (reminderReq.targetName && !/^(dia|orang|orangnya|ini|itu)$/i.test(reminderReq.targetName)) {
            saveLearnedAlias({
                chatId: from,
                alias: reminderReq.targetName,
                jid: targetJid,
                displayName: getCachedContactName([targetJid]) || '',
                learnedBy: activeName
            });
        }
    } else if (reminderReq.targetName) {
        let resolved = resolveLearnedAlias(from, reminderReq.targetName);
        if (!resolved && isGroup) {
            const grpMatch = await resolveGroupMemberByName({ sock, from, targetName: reminderReq.targetName });
            if (grpMatch?.jid && !isBotJid(grpMatch.jid)) {
                resolved = saveLearnedAlias({
                    chatId: from,
                    alias: reminderReq.targetName,
                    jid: grpMatch.jid,
                    displayName: grpMatch.displayName || '',
                    learnedBy: 'group_lookup'
                }) || { jid: grpMatch.jid, alias: reminderReq.targetName, displayName: grpMatch.displayName || '' };
            }
        }
        if (resolved?.jid && !isBotJid(resolved.jid)) {
            targetJid = resolved.jid;
        } else {
            await sock.sendMessage(from, {
                text: `Aku belum tau nih *${reminderReq.targetName}* yang mana 🤔 coba tag langsung pakai *@orangnya* ya biar nanti bisa aku ingetin/tag otomatis!`
            }, { quoted: msg });
            return true;
        }
    }

    const prefs = getChatAiPrefs(from);
    try {
        const saved = addReminder({
            chatId: from,
            senderJid,
            targetJid,
            targetName: reminderReq.targetName || '',
            message: reminderReq.message,
            dueAt: reminderReq.dueAt,
            recurring: reminderReq.recurring || null,
            preferVn: !reminderReq.isTagSchedule && prefs.replyMode !== 'chat',
            speakerId: prefs.speakerId,
            speechSpeed: prefs.speechSpeed
        });
        const targetTag = saved.targetJid ? formatWaMentionTag(saved.targetJid) : '';
        const targetPart = targetTag ? `${targetTag} ` : '';
        const replyMsg = saved.recurringLabel
            ? (reminderReq.isTagSchedule
                ? `Siap! Jadwal tag ${targetPart}*${saved.message}* (*${saved.recurringLabel}*) udah dipasang. Tag berikutnya pas *${saved.whenLabel}* (${saved.inLabel} lagi) yaa.`
                : `Siap! Jadwal rutin ${targetPart}*${saved.message}* (*${saved.recurringLabel}*) udah dipasang. Pengingat berikutnya pas *${saved.whenLabel}* (${saved.inLabel} lagi).`)
            : (targetTag
                ? `Siap! Nanti aku ingetin ${targetTag} soal *${saved.message}* pas *${saved.whenLabel}* (${saved.inLabel} lagi) yaa.`
                : `Siap! Nanti aku ingetin *${saved.message}* pas *${saved.whenLabel}* (${saved.inLabel} lagi).`);
        await sock.sendMessage(from, {
            text: replyMsg,
            ...(saved.targetJid ? { mentions: [saved.targetJid] } : {})
        }, { quoted: msg });
    } catch (remErr) {
        await sock.sendMessage(from, {
            text: remErr.message || 'Gagal menyimpan pengingat.'
        }, { quoted: msg });
    }
    return true;
}

export async function handleSteviaSingRequest({ sock, msg, from, senderJid = '', activeName = '', body = '', waitForCompletion = false } = {}) {
    const singIntent = parseSingIntent(body);
    if (!singIntent) return false;

    if (sock?._botFeatures && sock._botFeatures.sing === false) {
        await sock.sendMessage(from, {
            text: '🔇 Fitur nyanyi Stevia sedang dinonaktifkan oleh Owner untuk nomor bot ini.'
        }, { quoted: msg });
        return true;
    }

    const temperKey = resolveTemperUserKey(msg, senderJid);
    const burst = recordCommandBurst(from, temperKey, activeName);
    if (burst.silent) return true;
    if (burst.annoyed && burst.reply) {
        await sendTemperReply({ sock, msg, from, temper: burst });
        if (burst.block) return true;
    }

    const activeTask = getUserActiveTask(from, senderJid);
    if (activeTask) {
        const scold = await resolveDynamicBusyScold({ from, senderJid, label: activeTask.label, activeName });
        await sock.sendMessage(from, { text: scold }, { quoted: msg });
        return true;
    }

    const prefs = getChatAiPrefs(from);

    const runSing = async () => {
        markUserTaskStart(from, senderJid, 'nyanyi');
        let stopRecording = startBriefRecordingPresence(sock, from);
        try {
            await sock.sendMessage(from, { react: { text: '🎤', key: msg.key } }).catch(() => {});
            const song = await resolveSingSongReff({ chatId: from, query: singIntent.query });

            const singInstrument = singIntent.instrument === 'piano' ? 'piano' : 'guitar';
            const singInstrumentLabel = singInstrument === 'piano' ? 'Piano' : 'Gitar Akustik';

            let finalAudio = null;
            let engineLabel = '';
            let backingLabel = '';

            // 1. Prefer real Singing Voice Conversion (Seed-VC + Demucs) if installed on VPS
            if (isSvcReady()) {
                try {
                    let wasQueued = false;
                    const svcAudio = await synthesizeSteviaSingingCoverSvc({
                        song,
                        targetDurationSec: 60,
                        instrument: singInstrument,
                        onQueued: (pos) => {
                            wasQueued = true;
                            stopRecording?.();
                            stopRecording = null;
                            console.log(`⏳ Antrean nyanyi SVC #${pos} untuk "${song.title}" (${singInstrumentLabel})`);
                            sock.sendMessage(from, { react: { text: '⏳', key: msg.key } }).catch(() => {});
                        },
                        onStart: () => {
                            if (wasQueued) {
                                sock.sendMessage(from, { react: { text: '🎤', key: msg.key } }).catch(() => {});
                                stopRecording = startBriefRecordingPresence(sock, from);
                            }
                        }
                    });
                    if (svcAudio?.buffer?.length >= 4000) {
                        finalAudio = svcAudio;
                        engineLabel = svcAudio.fromCache ? 'seed-vc (cache)' : 'seed-vc';
                        backingLabel = singInstrument === 'piano'
                            ? 'Cover Piano (Seed-VC)'
                            : 'Cover Gitar Akustik (Seed-VC)';
                    } else {
                        throw new Error('Hasil audio Seed-VC kosong atau terlalu pendek.');
                    }
                } catch (svcErr) {
                    const allowTtsFallback = String(process.env.SVC_FALLBACK_TTS || 'false').trim().toLowerCase() === 'true';
                    console.error('❌ SVC Seed-VC gagal:', svcErr.message);
                    if (!allowTtsFallback) {
                        stopRecording?.();
                        const shortErr = String(svcErr?.message || 'error tidak diketahui').replace(/\s+/g, ' ').slice(0, 220);
                        await sock.sendMessage(from, {
                            text: `⚠️ Gagal bikin VN nyanyi *${song.title}* (${singInstrumentLabel}).\n> Alasan: ${shortErr}`
                        }, { quoted: msg }).catch(() => {});
                        return;
                    }
                    console.warn(`⚠️ SVC_FALLBACK_TTS=true aktif, fallback ke F5-TTS + ${singInstrumentLabel}.`);
                }
            }

            // 2. Fallback only when SVC is NOT installed yet (or SVC_FALLBACK_TTS=true)
            if (!finalAudio) {
                if (!song.reff || !song.reff.trim()) {
                    stopRecording?.();
                    await sock.sendMessage(from, {
                        text: `⚠️ Maaf, lirik lagu *${song.title}* belum ketemu buat mode TTS biasa.`
                    }, { quoted: msg }).catch(() => {});
                    return;
                }
                const botIdentity = resolveBotIdentity(sock, from);
                const vn = await synthesizeVoiceNoteOpus(song.reff, {
                    sid: prefs.speakerId,
                    voiceProfile: botIdentity.voiceProfile,
                    speed: 0.88,
                    emotion: 'singing',
                    pauseMs: 280,
                    maxChars: 900,
                    priority: 'high'
                });

                if (!vn?.buffer || vn.buffer.length < 2000 || (typeof vn.durationSec === 'number' && vn.durationSec > 0 && vn.durationSec < 1.5)) {
                    throw new Error(`File audio hasil nyanyi terlalu pendek (${vn?.buffer?.length || 0} bytes, ${vn?.durationSec || 0}s).`);
                }

                finalAudio = vn;
                engineLabel = vn.engine || 'f5-tts';
                try {
                    const mixed = await mixVoiceWithAcousticGuitar({
                        voiceBuffer: vn.buffer,
                        song,
                        targetDurationSec: 60,
                        instrument: singInstrument
                    });
                    if (mixed?.buffer?.length >= 2000) {
                        finalAudio = mixed;
                        backingLabel = mixed.backingType === 'karaoke'
                            ? `Karaoke ${singInstrumentLabel}`
                            : singInstrumentLabel;
                    }
                } catch (mixErr) {
                    console.warn(`⚠️ Mix ${singInstrumentLabel.toLowerCase()} gagal, kirim suara Stevia polos:`, mixErr.message);
                }
            }
            stopRecording?.();

            const state = groupNimbrungState.get(from) || { lastAiAt: 0, msgCount: 0 };
            state.lastAiAt = Date.now();
            state.msgCount = 0;
            groupNimbrungState.set(from, state);

            const audioPayload = {
                audio: finalAudio.buffer,
                mimetype: 'audio/ogg; codecs=opus',
                ptt: true
            };
            if (finalAudio.durationSec > 0) audioPayload.seconds = Math.max(1, Math.round(finalAudio.durationSec));
            if (finalAudio.waveform) audioPayload.waveform = finalAudio.waveform;

            await sock.sendMessage(from, audioPayload, { quoted: msg });
            if (!engineLabel.startsWith('seed-vc')) {
                await sock.sendMessage(from, {
                    text: `> ℹ️ Ini masih mode *baca lirik* karena Seed-VC belum aktif di server. Jalankan \`bash setup_svc.sh\` supaya Stevia beneran bernyanyi sesuai nada.`
                }, { quoted: msg }).catch(() => {});
            }
            console.log(`🎤 Stevia nyanyi terkirim [${engineLabel} · ${backingLabel || 'vocal-only'} · ${finalAudio.durationSec ? `${finalAudio.durationSec.toFixed(1)}s` : 'cache'} · ${finalAudio.buffer.length} bytes] "${song.title}"`);
        } catch (err) {
            stopRecording?.();
            console.warn('⚠️ Stevia nyanyi error:', err.message);
            await sock.sendMessage(from, {
                text: `Maaf ya, suaraku lagi serak nih pas mau nyanyi (${err.message || 'TTS belum siap'}). Coba suruh nyanyi lagi bentar lagi yaa!`
            }, { quoted: msg }).catch(() => {});
        } finally {
            markUserTaskEnd(from, senderJid);
        }
    };

    if (waitForCompletion) {
        await runSing();
    } else {
        runSing().catch(async (err) => {
            console.warn('⚠️ Stevia nyanyi fatal error:', err?.message || err);
            await sock.sendMessage(from, {
                text: `⚠️ Maaf, proses nyanyi gagal (${err?.message || 'error tidak diketahui'}). Coba lagi sebentar ya!`
            }, { quoted: msg }).catch(() => {});
        });
    }
    return true;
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
    const botIdentity = resolveBotIdentity(sock, from);
    const call = extractSteviaCall(text, botIdentity.botName);
    const hasPrefix = hasPrefixOverride !== null ? Boolean(hasPrefixOverride) : Boolean(call?.hasPrefix);
    let body = rawBodyOverride;
    let detectedForced = forcedChannel;
    if (body === null || body === undefined) {
        const stripRe = new RegExp(`^[!.\\/#]${buildBotNameRegexSource(botIdentity.botName)}\\b`, 'i');
        body = call ? call.body : String(text || '').replace(stripRe, '').trim();
        if (!detectedForced && call?.forcedChannel) detectedForced = call.forcedChannel;
    }

    const senderJid = msg?.key?.participant || msg?.key?.remoteJid || from;
    const temperKey = resolveTemperUserKey(msg, senderJid);
    const activeName = resolveSpeakerUsername(msg, senderName);
    if (!isGroup && from) recordPrivateChatInteraction(from, activeName || senderName);

    // 1. Check control commands FIRST (never forwarded to AI!)
    const control = parseSteviaControl(body, { strictBare: false });
    if (control) {
        const burst = recordCommandBurst(from, temperKey, activeName);
        if (burst.silent) return true;
        if (burst.annoyed && burst.reply) {
            await sendTemperReply({ sock, msg, from, temper: burst });
            if (burst.block) return true;
        }
        return handleSteviaControlAction({ sock, msg, from, control, senderName: activeName || senderName });
    }

    // Bare "stevia" / "stevi" / custom botName -> instant greeting OR scold only when strictly single-phrase is spammed
    if (!body) {
        const isStrictBareStevia = new RegExp(`^(?:[!./#])?${buildBotNameRegexSource(botIdentity.botName)}[\\s!?.,~]*$`, 'i').test(String(text || '').trim());
        const callTemper = isStrictBareStevia ? recordSteviaCall(from, temperKey, activeName) : { level: 0, silent: false, reply: null };
        if (callTemper.silent) return true;
        if (hasPrefix && detectedForced !== 'vn') {
            if (callTemper.level >= 2 && callTemper.reply) {
                await sendTemperReply({ sock, msg, from, temper: callTemper });
                return true;
            }
            return handleSteviaControlAction({ sock, msg, from, control: { type: 'help' }, senderName: activeName || senderName });
        }
        if (callTemper.level >= 1 && callTemper.reply) {
            await sendTemperReply({ sock, msg, from, temper: callTemper });
            return true;
        }
        const wantVn = detectedForced === 'vn' || fromIncomingVn;
        return sendCachedGreetingReply({
            sock,
            msg,
            from,
            cleanPrompt: text || 'stevia',
            channel: wantVn ? 'vn' : 'default',
            fromIncomingVn,
            senderName: activeName
        });
    }

    // 2. Check DM send intent: "stevia kirim pesan pribadi ke nomor 08xx isi ..."
    const mentionedJids =
        unwrappedMsg?.extendedTextMessage?.contextInfo?.mentionedJid ||
        msg?.message?.extendedTextMessage?.contextInfo?.mentionedJid ||
        [];

    if (isGroup && body) {
        const faqMatch = body.trim().match(/^(?:cek\s+|lihat\s+|apa\s+)?(?:aturan|rules)(?:\s+grup(?:\s+ini)?)?$/i);
        if (faqMatch) {
            await sock.sendMessage(from, { text: formatGroupRulesText(from, 'Grup Ini') }, { quoted: msg });
            return true;
        }
        const notesMatch = body.trim().match(/^(?:cek\s+|lihat\s+)?catatan(?:\s+grup)?(?:\s+(.+))?$/i);
        if (notesMatch) {
            await sock.sendMessage(from, { text: formatGroupNotesText(from, notesMatch[1] || '') }, { quoted: msg });
            return true;
        }
    }

    if (await handleTeachOrClarify({ sock, msg, from, senderJid, senderName: activeName, text: body, unwrappedMsg })) {
        return true;
    }
    if (await handleSteviaReminderRequest({ sock, msg, from, isGroup, senderJid, activeName, body, mentionedJids })) {
        return true;
    }
    if (await handleTagPersonRequest({ sock, msg, from, isGroup, senderJid, activeName, body, mentionedJids })) {
        return true;
    }
    if (await handleSteviaSingRequest({ sock, msg, from, senderJid, activeName, body })) {
        return true;
    }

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

    // 2b-ii. Check personal To-Do add intent: "stevia catat todo beli kopi"
    const todoItems = parseTodoAddRequest(body);
    if (todoItems) {
        try {
            const res = addTodos(senderJid, todoItems);
            const textReply = res.added.length === 0
                ? 'Catatan tugas itu sudah ada di daftar to-do kamu.'
                : (res.added.length === 1
                    ? `Oke, to-do ditambahkan: *${res.added[0].text}* (${res.pendingCount} tugas aktif).`
                    : `Oke, *${res.added.length}* to-do ditambahkan: ${res.added.map(t => `*${t.text}*`).join(', ')} (${res.pendingCount} tugas aktif).`);
            await sock.sendMessage(from, { text: textReply }, { quoted: msg });
        } catch (todoErr) {
            await sock.sendMessage(from, {
                text: todoErr.message || 'Gagal menyimpan daftar to-do.'
            }, { quoted: msg });
        }
        return true;
    }

    // 2b-iii. Respon minta maaf setelah dimarahin / spam: "maaf stevia", "sori", "maaf ya"
    if (isApologyMessage(body)) {
        return handleSteviaApology({ sock, msg, from, senderJid, senderName: activeName, text: body });
    }

    // 2c. Check explicit permanent memory save: "stevia inget aku suka kopi"
    const memFact = parseRememberFact(body);
    if (memFact) {
        updateUserMemory(senderJid, { addFact: memFact });
        await sock.sendMessage(from, {
            text: `Oke, aku ingat ya: *${memFact}*.`
        }, { quoted: msg });
        return true;
    }

    // 2d. Check natural-language bot tool dispatch (download / play / cuaca / gambar / lirik / buku / artikel / film)
    const earlyQuotedInfo = getQuotedContextInfo(unwrappedMsg, msg);
    const earlyQuotedMsg = earlyQuotedInfo?.quotedMessage || null;
    const earlyQuotedFullText = earlyQuotedMsg
        ? String(
            earlyQuotedMsg.conversation ||
            earlyQuotedMsg.extendedTextMessage?.text ||
            earlyQuotedMsg.imageMessage?.caption ||
            earlyQuotedMsg.videoMessage?.caption ||
            ''
        )
        : '';
    const toolIntent = parseBotToolIntent(body, senderJid, earlyQuotedFullText, from);
    if (toolIntent) {
        const burst = recordCommandBurst(from, temperKey, activeName);
        if (burst.silent) return true;
        if (burst.annoyed && burst.reply) {
            await sendTemperReply({ sock, msg, from, temper: burst });
            if (burst.block) return true;
        }
        const activeTask = getUserActiveTask(from, senderJid);
        if (activeTask && ['download', 'play', 'video', 'buku', 'artikel', 'film'].includes(toolIntent.tool)) {
            const scold = await resolveDynamicBusyScold({ from, senderJid, label: activeTask.label, activeName });
            await sock.sendMessage(from, { text: scold }, { quoted: msg });
            return true;
        }
        try {
            await executeBotToolIntent({ sock, msg, from, intent: toolIntent, unwrappedMsg });
            return true;
        } catch (toolErr) {
            console.warn('⚠️ Stevia tool dispatch error:', toolErr.message);
        }
    }

    // 3. Parse channel preference (explicit VN / explicit Chat / default auto mode)
    const { channel, prompt: cleanPrompt } = parseReplyChannel(body, detectedForced);
    if (isApologyMessage(cleanPrompt)) {
        return handleSteviaApology({ sock, msg, from, senderJid, senderName: activeName, text: cleanPrompt });
    }
    const prefs = getChatAiPrefs(from);
    learnFromUserMessage(senderJid, cleanPrompt);
    const longReq = detectLongFormRequest(cleanPrompt, from);
    const botQuestion = !longReq && detectBotQuestion(cleanPrompt);
    const identityQuestion = !longReq && !botQuestion && detectIdentityQuestion(cleanPrompt);
    const effectiveChannel = botQuestion ? 'vn' : ((identityQuestion && channel !== 'chat') ? 'vn' : channel);
    const expectVoice = effectiveChannel === 'vn' || fromIncomingVn || (effectiveChannel === 'default' && prefs.replyMode === 'vn');

    // Instant greeting (hanya kalimat tunggal "stevia" yang kena spam panggilan)
    if (!longReq && isSimpleGreetingPrompt(cleanPrompt)) {
        return sendCachedGreetingReply({ sock, msg, from, cleanPrompt, channel, fromIncomingVn, senderName: activeName });
    }

    // Marah-marah kalau user masih kirim perintah/chat bertumpuk saat download/tugas berjalan
    const activeTaskBeforeChat = getUserActiveTask(from, senderJid);
    if (activeTaskBeforeChat) {
        const scold = await resolveDynamicBusyScold({ from, senderJid, label: activeTaskBeforeChat.label, activeName });
        await sock.sendMessage(from, { text: scold }, { quoted: msg });
        return true;
    }

    // Check-in singkat: tetap pakai AI lokal agar balasannya variatif & nyambung konteks grup, fallback template bila AI sibuk/offline
    const quickFallback = !longReq ? getQuickNaturalReply(cleanPrompt, from, activeName) : null;
    if (quickFallback) {
        const quickReply = await resolveDynamicQuickReply({
            from,
            prompt: cleanPrompt,
            senderName: activeName,
            isGroup,
            senderJid,
            mood: prefs.mood,
            fallbackReply: quickFallback
        });
        recordLocalAIExchange(from, activeName ? `${activeName}: ${cleanPrompt}` : cleanPrompt, quickReply);
        const state = groupNimbrungState.get(from) || { lastAiAt: 0, msgCount: 0 };
        state.lastAiAt = Date.now();
        state.msgCount = 0;
        groupNimbrungState.set(from, state);
        sendSteviaReply({
            sock,
            msg,
            from,
            prompt: cleanPrompt,
            replyText: quickReply,
            channel,
            fromIncomingVn,
            simulateHumanTyping: true
        }).catch(err => console.error('❌ Error quick reply Stevia:', err?.message || err));
        return true;
    }

    // Reuse cached intro VN/text when explicitly asked "perkenalkan dirimu" / "intro" / "biodata"
    if (!longReq && detectIntroRequest(cleanPrompt)) {
        return sendCachedIntroReply({ sock, msg, from, cleanPrompt, channel, fromIncomingVn, senderName: activeName });
    }

    // Jika konteks rawan curiga (selain tuduhan bot, karena tuduhan bot selalu VN baru dari AI lokal)
    const cmdCtxInfo = (!longReq && !identityQuestion && !botQuestion) ? classifySteviaContext(cleanPrompt) : null;
    if (cmdCtxInfo?.suspicious && cmdCtxInfo.contextKey !== 'intent:accusation_bot') {
        const pooledRaw = pickCachedContextTextReply(cmdCtxInfo.contextKey, from, cmdCtxInfo.maxVariants);
        if (pooledRaw) {
            const pooledText = sanitizeSteviaUserReply(pooledRaw, activeName, { ensureName: true });
            recordLocalAIExchange(from, activeName ? `${activeName}: ${cleanPrompt}` : cleanPrompt, pooledText);
            const state = groupNimbrungState.get(from) || { lastAiAt: 0, msgCount: 0 };
            state.lastAiAt = Date.now();
            state.msgCount = 0;
            groupNimbrungState.set(from, state);
            sendSteviaReply({
                sock,
                msg,
                from,
                prompt: cleanPrompt,
                replyText: pooledText,
                channel,
                fromIncomingVn,
                simulateHumanTyping: true,
                skipTextPoolSave: true
            }).catch(err => console.error('❌ Error pooled suspicious reply Stevia:', err?.message || err));
            return true;
        }
    }

    if (!expectVoice) {
        await sock.sendPresenceUpdate?.('composing', from)?.catch?.(() => {});
    }

    const isQuestionPrompt = !longReq && !botQuestion && !identityQuestion && isDirectQuestionPrompt(cleanPrompt);
    const quotedInfo = getQuotedContextInfo(unwrappedMsg, msg);
    const quotedText = replaceRawMentions(getQuotedText(quotedInfo), quotedInfo?.quotedMessage?.extendedTextMessage?.contextInfo?.mentionedJid || []);
    const useGroupTopics = !isQuestionPrompt && !quotedText;
    const recentCtx = (isGroup && !longReq && !isQuestionPrompt && !quotedText) ? getRecentGroupContextLines(from, 3).join('\n') : '';
    const isQuotingLastBotReply = quotedText && getLastLocalAIReply(from).toLowerCase() === quotedText.toLowerCase();
    const cleanPromptResolved = replaceRawMentions(cleanPrompt, mentionedJids);
    const promptWithSpeaker = (isGroup && activeName)
        ? `${activeName} chat: "${cleanPromptResolved}"`
        : cleanPromptResolved;
    let finalPrompt = (quotedText && !isQuotingLastBotReply)
        ? `(Dia lagi nge-reply pesan ini: "${quotedText}")\n\n${promptWithSpeaker}`
        : (recentCtx ? `${promptWithSpeaker}\n\nChat grup barusan (abaikan kalau nggak nyambung):\n${recentCtx}` : promptWithSpeaker);

    if (longReq) {
        rememberStoryState(from, longReq.minutes);
        finalPrompt = longReq.isContinuation
            ? `Lanjutkan cerita/dongeng sebelumnya dengan panjang dan hidup (sekitar ${longReq.targetWords} kata, beberapa paragraf penuh). Jangan mengulang bagian awal dan jangan disingkat.`
            : `${cleanPromptResolved}\n\n(Tuliskan secara lengkap, mengalir, dan panjang sekitar ${longReq.targetWords} kata agar pas dibacakan sekitar ${longReq.minutes} menit. Jangan disingkat jadi 1-2 kalimat.)`;
    } else if (botQuestion) {
        const prevReply = getLastLocalAIReply(from);
        const antiRepeatNote = prevReply
            ? `\n(Jangan mengulang kalimat jawaban sebelumnya: "${String(prevReply).slice(0, 80)}". Buat reaksi baru yang benar-benar beda!)`
            : '\n(Buat reaksi spontan yang unik dan berbeda seperti voice note manusia asli.)';
        finalPrompt = `${finalPrompt}${antiRepeatNote}`;
    }

    // Jalankan AI & TTS tanpa memblokir antrean perintah bot lainnya
    // (lib/localAI.js tetap mengantrekan panggilan Ollama satu per satu)
    const runReply = async () => {
        const stopRecording = expectVoice ? startBriefRecordingPresence(sock, from) : null;
        const keepPresence = (longReq && !expectVoice)
            ? setInterval(() => {
                sock.sendPresenceUpdate?.('composing', from)?.catch?.(() => {});
            }, 9_000)
            : null;
        try {
            const baseSystemForCmd = longReq
                ? STEVIA_STORY_SYSTEM
                : (botQuestion
                    ? `${STEVIA_VOICE_SYSTEM}\n${STEVIA_ANTI_BOT_VOICE_HINT}`
                    : (identityQuestion
                        ? `${expectVoice ? STEVIA_VOICE_SYSTEM : STEVIA_CHAT_SYSTEM}\n${STEVIA_WHOAMI_VOICE_HINT}`
                        : (isQuestionPrompt
                            ? `${expectVoice ? STEVIA_VOICE_SYSTEM : STEVIA_CHAT_SYSTEM}\n${STEVIA_QA_HINT}`
                            : (expectVoice ? STEVIA_VOICE_SYSTEM : STEVIA_CHAT_SYSTEM))));
            const { reply, error } = await generateSteviaText({
                from,
                prompt: finalPrompt,
                historyPrompt: (isGroup && activeName) ? `${activeName}: ${cleanPromptResolved}` : cleanPromptResolved,
                system: buildSteviaSystemPrompt(
                    baseSystemForCmd,
                    { mood: prefs.mood, senderJid, senderName: activeName, isGroup, chatId: from, promptText: cleanPrompt, includeGroupTopics: useGroupTopics, botName: botIdentity.botName, voiceProfile: botIdentity.voiceProfile }
                ),
                senderName: activeName,
                botName: botIdentity.botName,
                isLongForm: Boolean(longReq),
                ensureName: false,
                maxTokens: longReq ? longReq.maxTokens : (expectVoice ? (isQuestionPrompt ? 130 : 95) : (isQuestionPrompt ? 240 : 120)),
                temperature: longReq ? longReq.temperature : (botQuestion ? 0.90 : (identityQuestion ? 0.58 : (isQuestionPrompt ? 0.35 : 0.45))),
                maxSentences: longReq ? 0 : (expectVoice ? (isQuestionPrompt ? 3 : 2) : (isQuestionPrompt ? 4 : 2)),
                timeoutMs: longReq ? longReq.timeoutMs : 45_000
            });

            if (keepPresence) clearInterval(keepPresence);

            if (!reply) {
                if (botQuestion) {
                    const fallbackBotReply = pickBotQuestionFallback(from, activeName);
                    recordLocalAIExchange(from, (isGroup && activeName) ? `${activeName}: ${cleanPrompt}` : cleanPrompt, fallbackBotReply);
                    await sendSteviaReply({
                        sock,
                        msg,
                        from,
                        prompt: cleanPrompt,
                        replyText: fallbackBotReply,
                        channel: 'vn',
                        fromIncomingVn,
                        skipTextPoolSave: true,
                        skipTtsCache: true,
                        disableContextVnPool: true,
                        overrideVoiceProfile: buildAntiBotVoiceVariation(from, prefs.speechSpeed),
                        stopRecordingPresence: stopRecording
                    });
                    return;
                }
                stopRecording?.();
                await sock.sendPresenceUpdate?.('paused', from)?.catch?.(() => {});
                await sock.sendMessage(from, {
                    text: `🌸 *Stevia Belum Siap*\n\n> ${error?.message || 'AI lokal sedang tidak merespons.'}`
                }, { quoted: msg });
                return;
            }

            maybePrimeUnknownTermTeach(from, senderJid, cleanPrompt, reply);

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
                channel: effectiveChannel,
                fromIncomingVn,
                isLongForm: Boolean(longReq),
                ttsMaxChars: longReq ? longReq.ttsMaxChars : 700,
                skipTextPoolSave: botQuestion,
                skipTtsCache: botQuestion,
                disableContextVnPool: botQuestion,
                overrideVoiceProfile: botQuestion ? buildAntiBotVoiceVariation(from, prefs.speechSpeed) : null,
                stopRecordingPresence: stopRecording
            });
        } catch (err) {
            if (keepPresence) clearInterval(keepPresence);
            stopRecording?.();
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
    recordGroupMessage(chatId, senderName || 'User', text);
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

export function replaceRawMentions(rawText = '', mentionedJids = []) {
    const text = String(rawText || '');
    if (!text) return '';
    const mentionNameByDigits = new Map();
    if (Array.isArray(mentionedJids)) {
        for (const jid of mentionedJids) {
            const rawDigits = String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
            if (!rawDigits) continue;
            const resolved = cleanDisplayUsername(getCachedContactName([jid]));
            if (resolved) mentionNameByDigits.set(rawDigits, resolved);
        }
    }
    return text
        .replace(/@(\d{5,})(?:@[a-z.]+)?/gi, (_, digits) => {
            const name = mentionNameByDigits.get(digits);
            return name ? name : '';
        })
        .replace(/\b\d{10,16}\b/g, (digits) => {
            const name = mentionNameByDigits.get(digits);
            return name ? name : '';
        })
        .replace(/\s+/g, ' ')
        .trim();
}

const NIMBRUNG_BANTER_INSULT_RE = /\b(?:kunyuk|monyet|anjing|anjg|ajg|babi|tolol|goblok|gblk|bego|bangsat|bgst|tai|taek|jancok|jancuk|cok|cuk|asu|kontol|memek|ngentot|setan|sialan|bacot|bct|kampret|bajingan|pecun|lonte|pepek|sini\s+(?:lo|lu|kau|km)|maju\s+(?:lo|lu|sini))\b/i;

export function isNimbrungWorthyMessage(rawText = '', resolvedText = '', contextInfo = null) {
    const raw = String(rawText || '').trim();
    const cleaned = String(resolvedText || '')
        .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, ' ')
        .replace(/https?:\/\/\S+/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned || cleaned.length < 12) return false;
    // Skip forwarded messages or pure-mention pokes
    if (contextInfo?.isForwarded) return false;
    const mentionCount = (raw.match(/@\d{5,}/g) || []).length;
    const words = cleaned
        .replace(/[^a-zA-Z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(w => w.length >= 2 && !/^(?:wkwk+|ha+h+a*|he+h+e*|hi+h+i*|hu+h+u*|xixi+|oi+|woy+|woi+|bro|bang|kak|guys|gaes|ges|sini|nih|tuh|lah|deh|sih|dong|kan|yaa*|iyaa*|gak|ga|gk|aja|kok)$/i.test(w));
    if (words.length < 3) return false;
    // Reject if the message starts with @mention ping and only has short banter left
    if (mentionCount > 0 && words.length < 5) return false;
    // Reject insults, profanity, or aggressive teasing banter
    if (NIMBRUNG_BANTER_INSULT_RE.test(cleaned)) return false;
    // Reject weird repeated-character spam
    if (/(.)\1{5,}/i.test(cleaned)) return false;
    return true;
}

export function isValidNimbrungReply(reply = '', triggerText = '', speakerName = '') {
    const text = String(reply || '').trim();
    if (!text) return false;
    if (/^\[?\s*skip\s*\]?[.!,\s]*$/i.test(text)) return false;
    if (/\b\d{9,16}\b/.test(text) || /@\d{5,}/.test(text)) return false;
    if (/^\[?\s*(?:~\s*)?[a-zA-Z][a-zA-Z0-9_.\s]{0,22}\s*\]?\s*:\s+/.test(text)) return false;
    if (text.length < 6 || text.length > 220) return false;
    // Reject obvious garbled stutter tokens like "gada-gatau"
    if (/\b(?:gada-gatau|gatau-gada|ciaa+)\b/i.test(text)) return false;
    const cleanTrigger = String(triggerText || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    const cleanReply = text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleanTrigger.length >= 12 && cleanReply.includes(cleanTrigger)) return false;
    // Reject heavy word-for-word parroting of the trigger message
    const stopSet = new Set(['yang', 'dan', 'ini', 'itu', 'aku', 'kamu', 'dia', 'nya', 'aja', 'nih', 'tuh', 'sih', 'deh', 'kok', 'lah', 'kan', 'gak', 'ga', 'ada', 'lagi', 'udah', 'mau', 'apa', 'dari', 'buat', 'sama', 'kalo', 'kalau', 'tapi', 'juga', 'bisa', 'yang', 'ya', 'iya']);
    const tTokens = cleanTrigger.split(' ').filter(w => w.length >= 3 && !stopSet.has(w));
    const rSet = new Set(cleanReply.split(' ').filter(w => w.length >= 3 && !stopSet.has(w)));
    if (tTokens.length >= 3) {
        let overlap = 0;
        for (const tok of tTokens) {
            if (rSet.has(tok)) overlap += 1;
        }
        if (overlap / tTokens.length >= 0.72) return false;
    }
    if (speakerName) {
        const cleanSpk = cleanDisplayUsername(speakerName).toLowerCase();
        if (cleanSpk && cleanReply === cleanSpk) return false;
    }
    return true;
}

function isDirectQuestionPrompt(prompt = '') {
    const clean = String(prompt || '').trim();
    if (!clean) return false;
    if (/\?/.test(clean)) return true;
    const lower = clean.toLowerCase();
    return /^(?:tolong\s+|coba\s+|eh\s+|kak\s+)?(?:apa(?:kah|an)?|kenapa|knp|mengapa|gimana|gmna|gmn|bagaimana|siapa|kapan|dimana|di\s*mana|berapa|jelasin|jelaskan|terangin|terangkan|maksud(?:nya)?|arti(?:nya)?|bedanya|perbedaan|fungsi|cara\s+|rekomendasi|kenalin)\b/i.test(lower)
        || /\b(?:apa\s+(?:itu|ini|artinya|maksudnya)|ini\s+apa|itu\s+apa|gimana\s+cara|cara\s+kerja|kok\s+bisa)\b/i.test(lower);
}

function unwrapQuotedMessageNode(qm) {
    let cur = qm;
    for (let i = 0; i < 4 && cur && typeof cur === 'object'; i++) {
        if (cur.ephemeralMessage?.message) cur = cur.ephemeralMessage.message;
        else if (cur.viewOnceMessage?.message) cur = cur.viewOnceMessage.message;
        else if (cur.viewOnceMessageV2?.message) cur = cur.viewOnceMessageV2.message;
        else if (cur.viewOnceMessageV2Extension?.message) cur = cur.viewOnceMessageV2Extension.message;
        else if (cur.documentWithCaptionMessage?.message) cur = cur.documentWithCaptionMessage.message;
        else break;
    }
    return cur;
}

export function getQuotedText(contextInfo) {
    const qm = unwrapQuotedMessageNode(contextInfo?.quotedMessage);
    if (!qm || typeof qm !== 'object') return '';
    const interactiveParts = qm.interactiveMessage
        ? [
            qm.interactiveMessage.header?.title,
            qm.interactiveMessage.header?.subtitle,
            qm.interactiveMessage.body?.text,
            qm.interactiveMessage.footer?.text
        ].filter(Boolean)
        : [];
    const templateParts = qm.templateMessage?.hydratedTemplate
        ? [
            qm.templateMessage.hydratedTemplate.hydratedTitleText,
            qm.templateMessage.hydratedTemplate.hydratedContentText,
            qm.templateMessage.hydratedTemplate.hydratedFooterText
        ].filter(Boolean)
        : [];
    const raw =
        qm.conversation ||
        qm.extendedTextMessage?.text ||
        qm.imageMessage?.caption ||
        qm.videoMessage?.caption ||
        qm.documentMessage?.caption ||
        (interactiveParts.length ? interactiveParts.join(' — ') : '') ||
        (qm.buttonsMessage ? [qm.buttonsMessage.contentText, qm.buttonsMessage.footerText].filter(Boolean).join(' — ') : '') ||
        (qm.listMessage ? [qm.listMessage.title, qm.listMessage.description, qm.listMessage.footerText].filter(Boolean).join(' — ') : '') ||
        (templateParts.length ? templateParts.join(' — ') : '') ||
        '';
    const qMentions = qm.extendedTextMessage?.contextInfo?.mentionedJid || [];
    return replaceRawMentions(String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 320), qMentions);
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
    const mentionedJids = Array.isArray(contextInfo?.mentionedJid) ? contextInfo.mentionedJid : [];
    const isReplyToBot = Boolean(
        quotedParticipant &&
        ((botJid && areJidsSameUser(quotedParticipant, botJid)) ||
         (botLid && areJidsSameUser(quotedParticipant, botLid)))
    );
    const isMentionBot = mentionedJids.some(jid =>
        (botJid && areJidsSameUser(jid, botJid)) || (botLid && areJidsSameUser(jid, botLid))
    );

    // Hemat kuota & CPU STT:
    // - Di grup: HANYA cek VN yang me-reply atau me-mention Stevia.
    // - Di pesan pribadi (PC): cek VN (ptt) masuk saat autoReply aktif atau saat me-reply Stevia.
    if (isGroup && !isReplyToBot && !isMentionBot) return false;

    const prefs = getChatAiPrefs(from);
    if (!isGroup) {
        if (!prefs.autoReply && !isReplyToBot) return false;
        if (audioMsg.ptt === false && !isReplyToBot) return false;
    }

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

    const botIdentity = resolveBotIdentity(sock, from);
    const activeName = resolveSpeakerUsername(msg, senderName);
    const extraName = botIdentity.isCustomName ? `|${escapeRegexChars(botIdentity.botName.toLowerCase())}` : '';
    const steviaNameRe = new RegExp(`\\b(?:stevia|stevi|stefia|stevya|stepia|setevia|stefi${extraName})\\b`, 'i');
    const mentionsStevia = steviaNameRe.test(transcript);
    if (isGroup && !mentionsStevia && !isReplyToBot && !isMentionBot) return false;

    const stripped = transcript
        .replace(new RegExp(`^(?:(?:hai+|halo+|hi+|hey+|hei+|eh|oi+)\\s+)?(?:stevia|stevi|stefia|stevya|stepia|setevia|stefi${extraName})\\b[\\s,:;!?.~-]*`, 'i'), '')
        .trim() || transcript;

    if (isGroup) {
        recordGroupContextLine(from, activeName || senderName, `[VN] ${transcript}`);
    }

    return steviaCommand({
        sock,
        msg,
        from,
        isGroup,
        senderName: activeName || senderName,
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

    const activeName = resolveSpeakerUsername(msg, senderName);

    const botIdentity = resolveBotIdentity(sock, from);
    // 1. Always intercept prefixless "<botName> ..." / "stevia ..." FIRST (even if autoReply is OFF!)
    const steviaCall = extractSteviaCall(cleanText, botIdentity.botName);
    if (steviaCall) {
        if (isGroup) {
            recordGroupContextLine(from, activeName || senderName, cleanText);
        }
        return steviaCommand({
            sock,
            msg,
            from,
            isGroup,
            senderName: activeName || senderName,
            text: cleanText,
            unwrappedMsg,
            forcedChannel: steviaCall.forcedChannel,
            rawBodyOverride: steviaCall.body,
            hasPrefixOverride: steviaCall.hasPrefix
        });
    }

    // 1b. Tangkap jawaban ajaran atau koreksi istilah baru (mis. "ni yang saya tag @yusril", "kalau aku bilang X artinya Y")
    const teachSenderJid = msg?.key?.participant || msg?.key?.remoteJid || from;
    if (await handleTeachOrClarify({
        sock,
        msg,
        from,
        senderJid: teachSenderJid,
        senderName: activeName || senderName,
        text: cleanText,
        unwrappedMsg
    })) {
        return true;
    }

    // 2. Always intercept strict bare control phrases like "nimbrung off", "nimbung off", "auto balas off"
    const bareControl = parseSteviaControl(cleanText, { strictBare: true });
    if (bareControl) {
        return handleSteviaControlAction({ sock, msg, from, control: bareControl, senderName: activeName || senderName });
    }

    const prefs = getChatAiPrefs(from);
    if (!prefs.autoReply) return false;

    const botJid = sock?.user?.id;
    const botLid = sock?.user?.lid;
    const quotedParticipant = contextInfo?.participant || '';
    const mentionedJids = Array.isArray(contextInfo?.mentionedJid) ? contextInfo.mentionedJid : [];

    // Bersihkan raw @98321163149341 menjadi nama tampilan (atau hapus bila tidak dikenal)
    const cleanTextForCtx = replaceRawMentions(cleanText, mentionedJids);

    const isReplyToBot = Boolean(
        quotedParticipant &&
        ((botJid && areJidsSameUser(quotedParticipant, botJid)) ||
         (botLid && areJidsSameUser(quotedParticipant, botLid)))
    );

    const isMentionBot = mentionedJids.some(jid =>
        (botJid && areJidsSameUser(jid, botJid)) || (botLid && areJidsSameUser(jid, botLid))
    );

    if (isGroup && cleanTextForCtx) {
        recordGroupContextLine(from, activeName || senderName, cleanTextForCtx);
    }

    const isDirect = !isGroup || isReplyToBot || isMentionBot;
    const now = Date.now();
    const state = groupNimbrungState.get(from) || { lastAiAt: 0, msgCount: 0 };

    if (!isGroup) {
        // Private chat: Stevia replies naturally without blocking other messages
        if (from) recordPrivateChatInteraction(from, activeName || senderName);
        const senderJid = msg?.key?.participant || msg?.key?.remoteJid || from;
        const temperKey = resolveTemperUserKey(msg, senderJid);
        const { channel, prompt: cleanPrompt } = parseReplyChannel(cleanText);
        if (isApologyMessage(cleanPrompt) || isApologyMessage(cleanText)) {
            return handleSteviaApology({ sock, msg, from, senderJid, senderName: activeName, text: cleanText });
        }
        const pcControl = parseSteviaControl(cleanPrompt, { strictBare: false });
        if (pcControl && ['todo_list', 'todo_done', 'todo_delete', 'todo_clear_done', 'todo_clear', 'reminder_list', 'reminder_cancel', 'learned_list', 'learned_delete'].includes(pcControl.type)) {
            return handleSteviaControlAction({ sock, msg, from, control: pcControl, senderName: activeName });
        }
        if (await handleSteviaReminderRequest({ sock, msg, from, isGroup: false, senderJid, activeName, body: cleanPrompt, mentionedJids })) {
            return true;
        }
        if (await handleTagPersonRequest({ sock, msg, from, isGroup: false, senderJid, activeName, body: cleanPrompt, mentionedJids })) {
            return true;
        }
        if (await handleSteviaSingRequest({ sock, msg, from, senderJid, activeName, body: cleanPrompt })) {
            return true;
        }
        const pcTodoItems = parseTodoAddRequest(cleanPrompt);
        if (pcTodoItems) {
            try {
                const res = addTodos(senderJid, pcTodoItems);
                const textReply = res.added.length === 0
                    ? 'Catatan tugas itu sudah ada di daftar to-do kamu.'
                    : (res.added.length === 1
                        ? `Oke, to-do ditambahkan: *${res.added[0].text}* (${res.pendingCount} tugas aktif).`
                        : `Oke, *${res.added.length}* to-do ditambahkan: ${res.added.map(t => `*${t.text}*`).join(', ')} (${res.pendingCount} tugas aktif).`);
                await sock.sendMessage(from, { text: textReply }, { quoted: msg });
            } catch (todoErr) {
                await sock.sendMessage(from, {
                    text: todoErr.message || 'Gagal menyimpan daftar to-do.'
                }, { quoted: msg });
            }
            return true;
        }
        learnFromUserMessage(senderJid, cleanPrompt);
        const longReq = detectLongFormRequest(cleanPrompt, from);
        if (!longReq && isSimpleGreetingPrompt(cleanPrompt)) {
            return sendCachedGreetingReply({ sock, msg, from, cleanPrompt, channel, fromIncomingVn: false, senderName: activeName });
        }
        const activeTaskPc = getUserActiveTask(from, senderJid);
        if (activeTaskPc) {
            const scold = await resolveDynamicBusyScold({ from, senderJid, label: activeTaskPc.label, activeName });
            await sock.sendMessage(from, { text: scold }, { quoted: msg });
            return true;
        }
        const quickFallback = !longReq ? getQuickNaturalReply(cleanPrompt, from, activeName) : null;
        if (quickFallback) {
            const quickReply = await resolveDynamicQuickReply({
                from,
                prompt: cleanPrompt,
                senderName: activeName,
                isGroup: false,
                senderJid,
                mood: prefs.mood,
                fallbackReply: quickFallback
            });
            recordLocalAIExchange(from, cleanPrompt, quickReply);
            sendSteviaReply({
                sock,
                msg,
                from,
                prompt: cleanPrompt,
                replyText: quickReply,
                channel,
                fromIncomingVn: false,
                simulateHumanTyping: true
            }).catch(err => console.error('❌ Error quick reply Stevia PC:', err?.message || err));
            return true;
        }
        if (!longReq && detectIntroRequest(cleanPrompt)) {
            return sendCachedIntroReply({ sock, msg, from, cleanPrompt, channel, fromIncomingVn: false, senderName: activeName });
        }
        const botQuestion = !longReq && detectBotQuestion(cleanPrompt);
        const identityQuestion = !longReq && !botQuestion && detectIdentityQuestion(cleanPrompt);
        const effectiveChannel = botQuestion ? 'vn' : ((identityQuestion && channel !== 'chat') ? 'vn' : channel);
        const pcCtxInfo = (!longReq && !identityQuestion && !botQuestion) ? classifySteviaContext(cleanPrompt) : null;
        if (pcCtxInfo?.suspicious && pcCtxInfo.contextKey !== 'intent:accusation_bot') {
            const pooledRaw = pickCachedContextTextReply(pcCtxInfo.contextKey, from, pcCtxInfo.maxVariants);
            if (pooledRaw) {
                const pooledText = sanitizeSteviaUserReply(pooledRaw, activeName, { ensureName: false });
                recordLocalAIExchange(from, cleanPrompt, pooledText);
                sendSteviaReply({
                    sock,
                    msg,
                    from,
                    prompt: cleanPrompt,
                    replyText: pooledText,
                    channel: effectiveChannel,
                    fromIncomingVn: false,
                    simulateHumanTyping: true,
                    skipTextPoolSave: true
                }).catch(err => console.error('❌ Error pooled suspicious reply Stevia PC:', err?.message || err));
                return true;
            }
        }
        const quotedText = getQuotedText(contextInfo);
        const isQuotingLastBotReply = quotedText && getLastLocalAIReply(from).toLowerCase() === quotedText.toLowerCase();
        const isQuestionPrompt = !longReq && !botQuestion && !identityQuestion && isDirectQuestionPrompt(cleanPrompt);
        let finalPrompt = (quotedText && !isQuotingLastBotReply)
            ? `(Dia lagi nge-reply pesan ini: "${quotedText}")\n\n${cleanPrompt}`
            : cleanPrompt;
        if (longReq) {
            rememberStoryState(from, longReq.minutes);
            finalPrompt = longReq.isContinuation
                ? `Lanjutkan cerita/dongeng sebelumnya dengan panjang dan hidup (sekitar ${longReq.targetWords} kata, beberapa paragraf penuh). Jangan mengulang bagian awal dan jangan disingkat.`
                : `${cleanPrompt}\n\n(Tuliskan secara lengkap, mengalir, dan panjang sekitar ${longReq.targetWords} kata agar pas dibacakan sekitar ${longReq.minutes} menit. Jangan disingkat jadi 1-2 kalimat.)`;
        } else if (botQuestion) {
            const prevReply = getLastLocalAIReply(from);
            const antiRepeatNote = prevReply
                ? `\n(Jangan mengulang kalimat jawaban sebelumnya: "${String(prevReply).slice(0, 80)}". Buat reaksi baru yang benar-benar beda!)`
                : '\n(Buat reaksi spontan yang unik dan berbeda seperti voice note manusia asli.)';
            finalPrompt = `${finalPrompt}${antiRepeatNote}`;
        }
        const expectVoice = effectiveChannel === 'vn' || (effectiveChannel === 'default' && prefs.replyMode === 'vn');
        const applySanitizer = (raw) => {
            const sanitized = sanitizeSteviaUserReply(raw, activeName, { isLongForm: Boolean(longReq), ensureName: false, botName: botIdentity.botName });
            return longReq ? sanitized : repairRoboticSteviaReply(sanitized, cleanPrompt, from);
        };
        (async () => {
            const stopRecording = expectVoice ? startBriefRecordingPresence(sock, from) : null;
            if (!expectVoice) {
                sock.sendPresenceUpdate?.('composing', from)?.catch?.(() => {});
            }
            try {
                const baseSystemPc = longReq
                    ? STEVIA_STORY_SYSTEM
                    : (botQuestion
                        ? `${STEVIA_VOICE_SYSTEM}\n${STEVIA_ANTI_BOT_VOICE_HINT}`
                        : (identityQuestion
                            ? `${expectVoice ? STEVIA_VOICE_SYSTEM : STEVIA_CHAT_SYSTEM}\n${STEVIA_WHOAMI_VOICE_HINT}`
                            : (isQuestionPrompt
                                ? `${expectVoice ? STEVIA_VOICE_SYSTEM : STEVIA_CHAT_SYSTEM}\n${STEVIA_QA_HINT}`
                                : (expectVoice ? STEVIA_VOICE_SYSTEM : STEVIA_CHAT_SYSTEM))));
                const { reply } = await askLocalAI({
                    chatId: from,
                    prompt: finalPrompt,
                    historyPrompt: cleanPrompt,
                    system: buildSteviaSystemPrompt(
                        baseSystemPc,
                        { mood: prefs.mood, senderJid, senderName: '', isGroup: false, chatId: from, promptText: cleanPrompt, botName: botIdentity.botName, voiceProfile: botIdentity.voiceProfile }
                    ),
                    maxTokens: longReq ? longReq.maxTokens : (expectVoice ? (isQuestionPrompt ? 130 : 95) : (isQuestionPrompt ? 240 : 120)),
                    temperature: longReq ? longReq.temperature : (botQuestion ? 0.90 : (identityQuestion ? 0.58 : (isQuestionPrompt ? 0.35 : 0.45))),
                    maxSentences: longReq ? 0 : (expectVoice ? (isQuestionPrompt ? 3 : 2) : (isQuestionPrompt ? 4 : 2)),
                    keepHistory: true,
                    timeoutMs: longReq ? longReq.timeoutMs : 45_000,
                    postProcessReply: applySanitizer
                });
                const cleanPcReply = applySanitizer(reply);
                maybePrimeUnknownTermTeach(from, senderJid, cleanPrompt, cleanPcReply);
                await sendSteviaReply({
                    sock,
                    msg,
                    from,
                    prompt: cleanPrompt,
                    replyText: cleanPcReply,
                    channel: effectiveChannel,
                    fromIncomingVn: false,
                    isLongForm: Boolean(longReq),
                    ttsMaxChars: longReq ? longReq.ttsMaxChars : 700,
                    skipTextPoolSave: botQuestion,
                    skipTtsCache: botQuestion,
                    disableContextVnPool: botQuestion,
                    overrideVoiceProfile: botQuestion ? buildAntiBotVoiceVariation(from, prefs.speechSpeed) : null,
                    stopRecordingPresence: stopRecording
                });
            } catch (err) {
                if (botQuestion) {
                    const fallbackBotReply = pickBotQuestionFallback(from, activeName);
                    recordLocalAIExchange(from, cleanPrompt, fallbackBotReply);
                    await sendSteviaReply({
                        sock,
                        msg,
                        from,
                        prompt: cleanPrompt,
                        replyText: fallbackBotReply,
                        channel: 'vn',
                        fromIncomingVn: false,
                        skipTextPoolSave: true,
                        skipTtsCache: true,
                        disableContextVnPool: true,
                        overrideVoiceProfile: buildAntiBotVoiceVariation(from, prefs.speechSpeed),
                        stopRecordingPresence: stopRecording
                    });
                    return;
                }
                stopRecording?.();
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
        const senderJid = msg?.key?.participant || msg?.key?.remoteJid || from;
        const temperKey = resolveTemperUserKey(msg, senderJid);
        const cleanedCall = cleanText.replace(/^@\d+\s*/i, '').trim() || cleanText;
        const { channel, prompt: cleanPrompt } = parseReplyChannel(cleanedCall);
        if (isApologyMessage(cleanPrompt) || isApologyMessage(cleanedCall)) {
            return handleSteviaApology({ sock, msg, from, senderJid, senderName: activeName, text: cleanedCall });
        }
        if (await handleSteviaReminderRequest({ sock, msg, from, isGroup: true, senderJid, activeName, body: cleanPrompt, mentionedJids })) {
            return true;
        }
        if (await handleTagPersonRequest({ sock, msg, from, isGroup: true, senderJid, activeName, body: cleanPrompt, mentionedJids })) {
            return true;
        }
        if (await handleSteviaSingRequest({ sock, msg, from, senderJid, activeName, body: cleanPrompt })) {
            return true;
        }
        learnFromUserMessage(senderJid, cleanPrompt);
        const longReq = detectLongFormRequest(cleanPrompt, from);
        if (!longReq && isSimpleGreetingPrompt(cleanPrompt)) {
            return sendCachedGreetingReply({ sock, msg, from, cleanPrompt, channel, fromIncomingVn: false, senderName: activeName });
        }
        const activeTaskGrp = getUserActiveTask(from, senderJid);
        if (activeTaskGrp) {
            const scold = await resolveDynamicBusyScold({ from, senderJid, label: activeTaskGrp.label, activeName });
            await sock.sendMessage(from, { text: scold }, { quoted: msg });
            return true;
        }
        const quickFallback = !longReq ? getQuickNaturalReply(cleanPrompt, from, activeName) : null;
        if (quickFallback) {
            const quickReply = await resolveDynamicQuickReply({
                from,
                prompt: cleanPrompt,
                senderName: activeName,
                isGroup: true,
                senderJid,
                mood: prefs.mood,
                fallbackReply: quickFallback
            });
            recordLocalAIExchange(from, cleanPrompt, quickReply);
            state.lastAiAt = Date.now();
            state.msgCount = 0;
            groupNimbrungState.set(from, state);
            sendSteviaReply({
                sock,
                msg,
                from,
                prompt: cleanPrompt,
                replyText: quickReply,
                channel,
                fromIncomingVn: false,
                simulateHumanTyping: true
            }).catch(err => console.error('❌ Error quick reply Stevia Grup:', err?.message || err));
            return true;
        }
        if (!longReq && detectIntroRequest(cleanPrompt)) {
            return sendCachedIntroReply({ sock, msg, from, cleanPrompt, channel, fromIncomingVn: false, senderName: activeName });
        }
        const botQuestion = !longReq && detectBotQuestion(cleanPrompt);
        const identityQuestion = !longReq && !botQuestion && detectIdentityQuestion(cleanPrompt);
        const effectiveChannel = botQuestion ? 'vn' : ((identityQuestion && channel !== 'chat') ? 'vn' : channel);
        const grpCtxInfo = (!longReq && !identityQuestion && !botQuestion) ? classifySteviaContext(cleanPrompt) : null;
        if (grpCtxInfo?.suspicious && grpCtxInfo.contextKey !== 'intent:accusation_bot') {
            const pooledRaw = pickCachedContextTextReply(grpCtxInfo.contextKey, from, grpCtxInfo.maxVariants);
            if (pooledRaw) {
                const pooledText = sanitizeSteviaUserReply(pooledRaw, activeName, { ensureName: false });
                recordLocalAIExchange(from, cleanPrompt, pooledText);
                state.lastAiAt = Date.now();
                state.msgCount = 0;
                groupNimbrungState.set(from, state);
                sendSteviaReply({
                    sock,
                    msg,
                    from,
                    prompt: cleanPrompt,
                    replyText: pooledText,
                    channel: effectiveChannel,
                    fromIncomingVn: false,
                    simulateHumanTyping: true,
                    skipTextPoolSave: true
                }).catch(err => console.error('❌ Error pooled suspicious reply Stevia Grup:', err?.message || err));
                return true;
            }
        }
        const quotedText = getQuotedText(contextInfo);
        const expectVoice = effectiveChannel === 'vn' || (effectiveChannel === 'default' && prefs.replyMode === 'vn');
        const cleanPromptResolved = replaceRawMentions(cleanPrompt, mentionedJids);
        const isQuestionPrompt = !longReq && !botQuestion && !identityQuestion && isDirectQuestionPrompt(cleanPromptResolved);
        const useGroupTopics = !isQuestionPrompt && !quotedText;
        const recentCtx = (!longReq && !isQuestionPrompt && !quotedText) ? getRecentGroupContextLines(from, 3).join('\n') : '';
        const isQuotingLastBotReply = quotedText && getLastLocalAIReply(from).toLowerCase() === quotedText.toLowerCase();
        const promptWithSpeaker = activeName
            ? `${activeName} chat: "${cleanPromptResolved}"`
            : cleanPromptResolved;
        let finalPrompt = (quotedText && !isQuotingLastBotReply)
            ? `(Dia lagi nge-reply pesan ini: "${quotedText}")\n\n${promptWithSpeaker}`
            : (recentCtx ? `${promptWithSpeaker}\n\nChat grup barusan (abaikan kalau nggak nyambung):\n${recentCtx}` : promptWithSpeaker);
        if (longReq) {
            rememberStoryState(from, longReq.minutes);
            finalPrompt = longReq.isContinuation
                ? `Lanjutkan cerita/dongeng sebelumnya dengan panjang dan hidup (sekitar ${longReq.targetWords} kata, beberapa paragraf penuh). Jangan mengulang bagian awal dan jangan disingkat.`
                : `${cleanPromptResolved}\n\n(Tuliskan secara lengkap, mengalir, dan panjang sekitar ${longReq.targetWords} kata agar pas dibacakan sekitar ${longReq.minutes} menit. Jangan disingkat jadi 1-2 kalimat.)`;
        } else if (botQuestion) {
            const prevReply = getLastLocalAIReply(from);
            const antiRepeatNote = prevReply
                ? `\n(Jangan mengulang kalimat jawaban sebelumnya: "${String(prevReply).slice(0, 80)}". Buat reaksi baru yang benar-benar beda!)`
                : '\n(Buat reaksi spontan yang unik dan berbeda seperti voice note manusia asli.)';
            finalPrompt = `${finalPrompt}${antiRepeatNote}`;
        }
        state.lastAiAt = Date.now();
        state.msgCount = 0;
        groupNimbrungState.set(from, state);

        const applySanitizer = (raw) => {
            const sanitized = sanitizeSteviaUserReply(raw, activeName, { isLongForm: Boolean(longReq), ensureName: false, botName: botIdentity.botName });
            return longReq ? sanitized : repairRoboticSteviaReply(sanitized, cleanPromptResolved, from);
        };
        (async () => {
            const stopRecording = expectVoice ? startBriefRecordingPresence(sock, from) : null;
            if (!expectVoice) {
                sock.sendPresenceUpdate?.('composing', from)?.catch?.(() => {});
            }
            try {
                const baseSystemGrp = longReq
                    ? STEVIA_STORY_SYSTEM
                    : (botQuestion
                        ? `${STEVIA_VOICE_SYSTEM}\n${STEVIA_ANTI_BOT_VOICE_HINT}`
                        : (identityQuestion
                            ? `${expectVoice ? STEVIA_VOICE_SYSTEM : STEVIA_CHAT_SYSTEM}\n${STEVIA_WHOAMI_VOICE_HINT}`
                            : (isQuestionPrompt
                                ? `${expectVoice ? STEVIA_VOICE_SYSTEM : STEVIA_CHAT_SYSTEM}\n${STEVIA_QA_HINT}`
                                : (expectVoice ? STEVIA_VOICE_SYSTEM : STEVIA_CHAT_SYSTEM))));
                const { reply } = await askLocalAI({
                    chatId: from,
                    prompt: finalPrompt,
                    historyPrompt: activeName ? `${activeName}: ${cleanPromptResolved}` : cleanPromptResolved,
                    system: buildSteviaSystemPrompt(
                        baseSystemGrp,
                        { mood: prefs.mood, senderJid, senderName: activeName, isGroup: true, chatId: from, promptText: cleanPrompt, includeGroupTopics: useGroupTopics, botName: botIdentity.botName, voiceProfile: botIdentity.voiceProfile }
                    ),
                    maxTokens: longReq ? longReq.maxTokens : (expectVoice ? (isQuestionPrompt ? 130 : 95) : (isQuestionPrompt ? 240 : 120)),
                    temperature: longReq ? longReq.temperature : (botQuestion ? 0.90 : (identityQuestion ? 0.58 : (isQuestionPrompt ? 0.35 : 0.45))),
                    maxSentences: longReq ? 0 : (expectVoice ? (isQuestionPrompt ? 3 : 2) : (isQuestionPrompt ? 4 : 2)),
                    keepHistory: true,
                    timeoutMs: longReq ? longReq.timeoutMs : 45_000,
                    postProcessReply: applySanitizer
                });
                const cleanGrpReply = applySanitizer(reply);
                maybePrimeUnknownTermTeach(from, senderJid, cleanPrompt, cleanGrpReply);
                await sendSteviaReply({
                    sock,
                    msg,
                    from,
                    prompt: cleanPrompt,
                    replyText: cleanGrpReply,
                    channel: effectiveChannel,
                    fromIncomingVn: false,
                    isLongForm: Boolean(longReq),
                    ttsMaxChars: longReq ? longReq.ttsMaxChars : 700,
                    skipTextPoolSave: botQuestion,
                    skipTtsCache: botQuestion,
                    disableContextVnPool: botQuestion,
                    overrideVoiceProfile: botQuestion ? buildAntiBotVoiceVariation(from, prefs.speechSpeed) : null,
                    stopRecordingPresence: stopRecording
                });
            } catch (err) {
                if (botQuestion) {
                    const fallbackBotReply = pickBotQuestionFallback(from, activeName);
                    recordLocalAIExchange(from, cleanPrompt, fallbackBotReply);
                    await sendSteviaReply({
                        sock,
                        msg,
                        from,
                        prompt: cleanPrompt,
                        replyText: fallbackBotReply,
                        channel: 'vn',
                        fromIncomingVn: false,
                        skipTextPoolSave: true,
                        skipTtsCache: true,
                        disableContextVnPool: true,
                        overrideVoiceProfile: buildAntiBotVoiceVariation(from, prefs.speechSpeed),
                        stopRecordingPresence: stopRecording
                    });
                    return;
                }
                stopRecording?.();
                if (err.code !== 'LOCAL_AI_OFFLINE' && err.code !== 'LOCAL_AI_NO_MODEL' && err.code !== 'LOCAL_AI_BUSY') {
                    console.warn('⚠️ Stevia Grup direct error:', err.message);
                }
            }
        })();
        return true;
    }

    // Proactive nimbrung in group (hanya untuk pesan bernilai obrolan nyata, bukan sticker/emoji/ejekan/mention)
    state.msgCount += 1;
    groupNimbrungState.set(from, state);

    if (!prefs.nimbrung) return false;
    if (state.msgCount < NIMBRUNG_MIN_MESSAGES) return false;
    if (now - state.lastAiAt < NIMBRUNG_COOLDOWN_MS) return false;
    if (isLocalAIBusy()) return false;
    if (!isNimbrungWorthyMessage(cleanText, cleanTextForCtx, contextInfo)) return false;

    const recentLines = getRecentGroupContextLines(from, 6);
    const backgroundLines = recentLines.slice(0, -1).slice(-4);
    const backgroundCtx = backgroundLines.join('\n');
    const topTopics = getGroupTopTopics(from, 5).map(t => t.term);
    // Tunda reset penuh sampai benar-benar terkirim; bila SKIP, tunggu beberapa pesan lagi
    state.msgCount = Math.floor(NIMBRUNG_MIN_MESSAGES / 2);
    groupNimbrungState.set(from, state);

    const applyNimbrungSanitizer = (raw) => sanitizeSteviaUserReply(raw, activeName, { ensureName: false, botName: botIdentity.botName });
    (async () => {
        try {
            const topicLine = topTopics.length ? `\nTopik yang sering dibahas di grup ini: ${topTopics.join(', ')}.` : '';
            const bgBlock = backgroundCtx ? `\n\nKonteks singkat sebelumnya (opsional, jangan ditiru formatnya):\n${backgroundCtx}` : '';
            const senderLabel = cleanDisplayUsername(activeName) || 'salah satu member';
            const nimbrungGender = botIdentity.isMale ? 'cowok 21 tahun' : 'cewek 21 tahun';
            const { reply } = await askLocalAI({
                chatId: from,
                prompt: `${senderLabel} chat: "${cleanTextForCtx}"${bgBlock}${topicLine}\n\nKalau pesan ini cuma bercandaan internal, ejekan, atau nggak jelas topiknya buat kamu tanggepin, bales persis satu kata: SKIP\nKalau cocok ditanggepin, tulis 1 kalimat pendek yang santai dan nyambung langsung sama chat barusan (jangan ulang kata-kata pengirim, jangan pakai awalan "nama:", dan jangan tulis angka ID).`,
                system: buildSteviaSystemPrompt(
                    `Kamu ${botIdentity.botName} (${nimbrungGender}) yang sesekali ikut nimbrung santai di grup WhatsApp. Kalau chat nggak cocok ditanggepin, bales persis SKIP. Kalau cocok, bales 1 kalimat pendek yang nyambung dan santai kayak temen ${nimbrungGender} (maksimal 16 kata), nggak baku dan nggak ngelantur. DILARANG niru ucapan pengirim, DILARANG nulis awalan "nama:", DILARANG manggil member ${botIdentity.botName}, dan DILARANG pakai bahasa baku/Saya/Anda.`,
                    { mood: prefs.mood, senderName: activeName, isGroup: true, chatId: from, promptText: cleanTextForCtx, botName: botIdentity.botName, voiceProfile: botIdentity.voiceProfile }
                ),
                maxTokens: 60,
                temperature: 0.35,
                maxSentences: 1,
                keepHistory: false,
                timeoutMs: 35_000,
                skipIfBusy: true,
                postProcessReply: applyNimbrungSanitizer
            });
            const finalNimbrung = applyNimbrungSanitizer(reply);
            if (!isValidNimbrungReply(finalNimbrung, cleanTextForCtx, activeName)) {
                return;
            }
            const curState = groupNimbrungState.get(from) || { lastAiAt: 0, msgCount: 0 };
            curState.lastAiAt = Date.now();
            curState.msgCount = 0;
            groupNimbrungState.set(from, curState);
            await sock.sendPresenceUpdate?.('composing', from)?.catch?.(() => {});
            await new Promise(r => setTimeout(r, 900));
            await sock.sendPresenceUpdate?.('paused', from)?.catch?.(() => {});
            await sock.sendMessage(from, { text: finalNimbrung }, { quoted: msg });
        } catch {
            await sock.sendPresenceUpdate?.('paused', from)?.catch?.(() => {});
        }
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
            text: `🖼️ *Cari Gambar*\n\n> \`.gam kucing lucu\``
        }, { quoted: msg });
    }

    const userDB = getAllUserData();
    const rawId = getSenderRawId(msg);
    const altId = msg?.key?.participantAlt || '';
    const senderIsOwner = isOwner(rawId, altId);
    const senderRes = await resolveRegisteredSender(sock, from, msg, userDB);
    const userKey = senderRes.userKey;
    const user = senderRes.userData;
    if (senderRes.idsChanged) setAllUserData(userDB);

    if ((!user || !senderRes.registered) && !senderIsOwner) {
        return sock.sendMessage(from, {
            text: `🌸 *Belum Terdaftar*\n\n> Daftar dulu pakai \`!daftar Nama | Umur\``
        }, { quoted: msg });
    }

    const userLimit = Number(user?.Vidlimit || 0);
    const bypassLimit = senderIsOwner || userLimit >= 999999;

    if (user && typeof user.Vidlimit !== 'number') user.Vidlimit = 0;

    if (!bypassLimit && userLimit <= 0) {
        return sock.sendMessage(from, {
            text: `✨ *Limit Media Habis*\n\n> Klaim harian pakai \`.lmclaim\``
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
                text: `⚠️ Gambar untuk *${query}* belum ditemukan.`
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
                text: `✨ Semua gambar untuk *${query}* sudah pernah dikirim.\n\nDaftar sudah direset — ketik *.gam ${query}* lagi ya.`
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
                text: `⚠️ Gambar gagal diambil. Coba kata kunci lain ya.`
            }, { quoted: msg });
        }

        usedImagesMap[key].push(selectedImage.imageUrl);
        saveUsedImages();

        const mimeType = mime.lookup(selectedImage.imageUrl) || 'image/jpeg';

        await sock.sendMessage(from, {
            image: imageBuffer,
            mimetype: mimeType,
            caption: `🖼️ *${query}*\n> ${selectedImage.source}`
        }, { quoted: msg });

        if (user && userKey && !bypassLimit) {
            user.Vidlimit = Math.max(0, Number(user.Vidlimit || 0) - 1);
            userDB[userKey] = user;
            setAllUserData(userDB);
        }

        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        }).catch(() => {});
    } catch (err) {
        console.error('❌ Error gambarCommand:', err.response?.data || err.message);
        return sock.sendMessage(from, {
            text: `⚠️ Terjadi kesalahan saat mengambil gambar.`
        }, { quoted: msg });
    }
}

// ─── 🌦️ Cuaca Tanpa API Key (Open-Meteo): !cuaca / .cuaca ────────────────────────
export async function cuacaCommand({ sock, msg, from, text }) {
    const query = String(text || '').replace(/^[!.\/]cuaca\b/i, '').trim();
    if (!query) {
        return sock.sendMessage(from, {
            text: `🌤️ *Cek Cuaca*\n\n> \`.cuaca Bandung\``
        }, { quoted: msg });
    }

    try {
        const w = await fetchWeatherKeyless(query);
        const pesan = `🌤️ *Cuaca Saat Ini*
> Lokasi · *${w.location}*
> Kondisi · ${w.description}
> Suhu · *${w.temperature}°C*
> Kelembapan · ${w.humidity}%
> Angin · ${w.windSpeed} km/j`;

        await sock.sendMessage(from, { text: pesan }, { quoted: msg });
    } catch (err) {
        console.error('Cuaca error:', err.message);
        await sock.sendMessage(from, {
            text: `⚠️ Kota *${query}* tidak ditemukan atau layanan cuaca sedang gangguan.`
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
            text: `🎬 *Cari & Unduh Video*\n\n> \`.vid kucing lucu\`\n> \`.vid https://youtu.be/...\``
        }, { quoted: msg });
    }

    const userDB = getAllUserData();
    const rawId = getSenderRawId(msg);
    const altId = msg?.key?.participantAlt || '';
    const senderIsOwner = isOwner(rawId, altId);
    const senderRes = await resolveRegisteredSender(sock, from, msg, userDB);
    const userKey = senderRes.userKey;
    const user = senderRes.userData;
    if (senderRes.idsChanged) setAllUserData(userDB);

    if ((!user || !senderRes.registered) && !senderIsOwner) {
        return sock.sendMessage(from, {
            text: `🌸 *Belum Terdaftar*\n\n> Daftar dulu pakai \`!daftar Nama | Umur\``
        }, { quoted: msg });
    }

    const userLimit = Number(user?.Vidlimit || 0);
    const bypassLimit = senderIsOwner || userLimit >= 999999;

    if (user && typeof user.Vidlimit !== 'number') user.Vidlimit = 0;

    if (!bypassLimit && userLimit <= 0) {
        return sock.sendMessage(from, {
            text: `✨ *Limit Media Habis*\n\n> Klaim harian pakai \`.lmclaim\``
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
                text: `⚠️ Video untuk *${query}* belum ditemukan.`
            }, { quoted: msg });
        }

        const { stdout, stderr } = await runPython('moduls/downloader_vid.py', [videoUrl]);
        const combinedOutput = `${stdout}\n${stderr}`;
        const match = combinedOutput.match(/\[VIDDONE\](.*?\.mp4)/);
        const filePath = match ? match[1].replace(/\\\\/g, '\\').trim() : null;

        if (!filePath || !fs.existsSync(filePath)) {
            return sock.sendMessage(from, {
                text: `⚠️ Gagal mengunduh video.\n${videoUrl}`
            }, { quoted: msg });
        }

        await sock.sendMessage(from, {
            video: { url: filePath },
            caption: `🎬 *${query}*\n> ${videoUrl}`
        }, { quoted: msg });

        fs.unlinkSync(filePath);
        if (user && userKey && !bypassLimit) {
            user.Vidlimit = Math.max(0, Number(user.Vidlimit || 0) - 1);
            userDB[userKey] = user;
            setAllUserData(userDB);
        }

        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        }).catch(() => {});
    } catch (err) {
        console.error('❌ Error di !vid:', err);
        return sock.sendMessage(from, {
            text: `⚠️ Terjadi kesalahan saat memproses video.\n_${err.message}_`
        }, { quoted: msg });
    }
}

const groupJoinIntroSentAt = new Map();
const GROUP_JOIN_INTRO_COOLDOWN_MS = 5 * 60 * 1000;

const PRIVATE_INTRO_FILE = path.resolve('./database/private_intro_sent.json');
const privateIntroInFlight = new Set();
let privateIntroCache = null;

function loadPrivateIntroSentMap() {
    if (privateIntroCache) return privateIntroCache;
    try {
        if (fs.existsSync(PRIVATE_INTRO_FILE)) {
            const raw = JSON.parse(fs.readFileSync(PRIVATE_INTRO_FILE, 'utf8'));
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                privateIntroCache = raw;
                return privateIntroCache;
            }
        }
    } catch {}
    privateIntroCache = {};
    return privateIntroCache;
}

function savePrivateIntroSentMap() {
    try {
        const map = loadPrivateIntroSentMap();
        fs.mkdirSync(path.dirname(PRIVATE_INTRO_FILE), { recursive: true });
        fs.writeFileSync(PRIVATE_INTRO_FILE, JSON.stringify(map, null, 2));
    } catch {}
}

function isSimpleFirstChatOpener(rawText = '') {
    const clean = String(rawText || '')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/[!?,.;:~"'`]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
    if (!clean) return true;
    if (/https?:\/\//i.test(clean)) return false;
    if (parseBotToolIntent(clean)) return false;
    if (/^(?:assalamualaikum|assalamu'?alaikum|p+|oi+|hai+|halo+|hallo+|hi+|hey+|hei+|hello+|hy+|uy+|euy+|permisi+|yo+|tes+|test+|woy+|stevia|stevi)(?:\s+(?:stevia|stevi|bot|kak|mbak|sis))?$/i.test(clean)) {
        return true;
    }
    if (/^(?:(?:hai+|halo+|hei+|hey+|met|selamat)\s+)?(?:pagi|siang|sore|malam|malem)(?:\s+(?:stevia|stevi))?$/i.test(clean)) {
        return true;
    }
    if (detectBotQuestion(clean)) return false;
    if (detectIntroRequest(clean) || detectIdentityQuestion(clean)) return true;
    const words = clean.split(/\s+/).filter(Boolean);
    if (words.length <= 2 && !/\?/.test(rawText)) return true;
    return false;
}

export async function maybeSendFirstPrivateIntroVn({ sock, msg, from, isGroup = false, senderName = '', text = '', isCommand = false }) {
    if (!sock || !from || isGroup || from.endsWith('@g.us') || from === 'status@broadcast' || isCommand) {
        return 'skip';
    }
    if (msg?.key?.fromMe) return 'skip';
    const prefs = getChatAiPrefs(from);
    if (!prefs.autoReply) return 'skip';

    const userKey = resolveTemperUserKey(msg, from);
    if (!userKey) return 'skip';

    const sentMap = loadPrivateIntroSentMap();
    if (sentMap[userKey] || sentMap[from] || privateIntroInFlight.has(userKey)) {
        return 'skip';
    }

    privateIntroInFlight.add(userKey);
    const botIdentity = resolveBotIdentity(sock, from);
    const isDefaultPersona = !botIdentity.isCustomName && botIdentity.voiceProfile === 'stevia';
    const activeName = resolveSpeakerUsername(msg, senderName);
    const introText = sanitizeSteviaUserReply(getGroupJoinIntroText(botIdentity.botName, botIdentity.voiceProfile), activeName, { ensureName: false, botName: botIdentity.botName });
    const stopRecording = (!isDefaultPersona || !isGroupJoinIntroVnCached())
        ? startBriefRecordingPresence(sock, from)
        : null;

    try {
        sentMap[userKey] = new Date().toISOString();
        sentMap[from] = sentMap[userKey];
        savePrivateIntroSentMap();

        const vn = await getOrCreateGroupJoinIntroVn({ botName: botIdentity.botName, voiceProfile: botIdentity.voiceProfile });
        stopRecording?.();

        await sock.sendMessage(from, {
            audio: vn.buffer,
            mimetype: vn.mimetype,
            ptt: true
        }, { quoted: msg });

        recordLocalAIExchange(
            from,
            activeName ? `${activeName}: ${String(text || 'hai').trim()}` : String(text || 'hai').trim(),
            introText
        );
        console.log(`🎙️ VN perkenalan chat pribadi pertama dikirim ke ${from} (${userKey})`);
        return isSimpleFirstChatOpener(text) ? 'sent_only' : 'sent_and_continue';
    } catch (err) {
        stopRecording?.();
        delete sentMap[userKey];
        delete sentMap[from];
        savePrivateIntroSentMap();
        console.warn(`⚠️ Gagal kirim VN perkenalan PC ke ${from}:`, err.message);
        return 'skip';
    } finally {
        privateIntroInFlight.delete(userKey);
    }
}

export async function sendGroupJoinIntroVn({ sock, groupId }) {
    if (!sock || !groupId) return false;
    const now = Date.now();
    const lastSent = groupJoinIntroSentAt.get(groupId) || 0;
    if (now - lastSent < GROUP_JOIN_INTRO_COOLDOWN_MS) return false;
    groupJoinIntroSentAt.set(groupId, now);
    if (groupJoinIntroSentAt.size > 200) {
        const oldest = groupJoinIntroSentAt.keys().next().value;
        if (oldest !== undefined) groupJoinIntroSentAt.delete(oldest);
    }

    const botIdentity = resolveBotIdentity(sock, groupId);
    const isDefaultPersona = !botIdentity.isCustomName && botIdentity.voiceProfile === 'stevia';
    const stopRecording = (!isDefaultPersona || !isGroupJoinIntroVnCached())
        ? startBriefRecordingPresence(sock, groupId)
        : null;
    try {
        const vn = await getOrCreateGroupJoinIntroVn({ botName: botIdentity.botName, voiceProfile: botIdentity.voiceProfile });
        stopRecording?.();
        await sock.sendMessage(groupId, {
            audio: vn.buffer,
            mimetype: vn.mimetype,
            ptt: true
        });
        return true;
    } catch (err) {
        stopRecording?.();
        console.warn(`⚠️ Gagal kirim VN perkenalan join grup ${groupId}:`, err.message);
        await sock.sendMessage(groupId, { text: getGroupJoinIntroText(botIdentity.botName, botIdentity.voiceProfile) }).catch(() => {});
        return false;
    }
}
