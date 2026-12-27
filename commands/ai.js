import axios from 'axios';
import dotenv from 'dotenv';
dotenv.config();
import mime from 'mime-types';
import fs from 'fs';
import path from 'path';
import yts from 'yt-search';
import { execFile } from 'child_process';
import { getSenderRawId, resolveToMainId } from '../moduls/user.js';
import { areJidsSameUser } from '@whiskeysockets/baileys';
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
    return {
        autoReply: entry.autoReply !== false,   // default ON (PC & reply/mention di grup)
        nimbrung: entry.nimbrung !== false      // default ON (nimbrung di grup)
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
                text: `⏳ Tunggu *${remain} detik* sebelum mengirim pesan pribadi lagi lewat *.om*.`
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

    await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});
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

// ─── 🔮 AI Lokal Standalone (Ollama, tanpa API key): .om ─────────────────────────
export async function omCommand({ sock, msg, from, text, unwrappedMsg = null }) {
    const userMessage = String(text || '').replace(/^[!.\/]om\b/i, '').trim();

    if (/^(reset|clear|hapus)$/i.test(userMessage)) {
        resetLocalAIChat(from);
        return sock.sendMessage(from, {
            text: '✅ Riwayat obrolan *.om* berhasil direset!'
        }, { quoted: msg });
    }

    const lowerUserMsg = userMessage.toLowerCase();

    if (lowerUserMsg.includes('auto') && (lowerUserMsg.includes('on') || lowerUserMsg.includes('off') || lowerUserMsg.includes('mati') || lowerUserMsg.includes('aktif') || lowerUserMsg.includes('hidup'))) {
        const isOff = /\b(off|mati|nonaktif|disable|tutup)\b/i.test(lowerUserMsg);
        const isOn = /\b(on|hidup|aktif|enable|buka)\b/i.test(lowerUserMsg);
        const enableAuto = isOn ? true : (isOff ? false : !lowerUserMsg.includes('off') && !lowerUserMsg.includes('mati'));
        updateChatAiPrefs(from, { autoReply: enableAuto });
        return sock.sendMessage(from, {
            text: `✅ Balas otomatis AI di chat ini sekarang *${enableAuto ? 'AKTIF' : 'NONAKTIF'}*.`
        }, { quoted: msg });
    }

    if (lowerUserMsg.includes('nimbrung') && (lowerUserMsg.includes('on') || lowerUserMsg.includes('off') || lowerUserMsg.includes('mati') || lowerUserMsg.includes('aktif') || lowerUserMsg.includes('hidup'))) {
        const isOff = /\b(off|mati|nonaktif|disable|tutup)\b/i.test(lowerUserMsg);
        const isOn = /\b(on|hidup|aktif|enable|buka)\b/i.test(lowerUserMsg);
        const enableNimbrung = isOn ? true : (isOff ? false : !lowerUserMsg.includes('off') && !lowerUserMsg.includes('mati'));
        updateChatAiPrefs(from, { nimbrung: enableNimbrung });
        return sock.sendMessage(from, {
            text: `✅ AI nimbrung otomatis di grup ini sekarang *${enableNimbrung ? 'AKTIF' : 'NONAKTIF'}*.`
        }, { quoted: msg });
    }

    if (/^status$/i.test(userMessage)) {
        const online = await isLocalAIOnline(1500);
        const prefs = getChatAiPrefs(from);
        const cfg = getOllamaConfig();
        return sock.sendMessage(from, {
            text: `╭──🧠 *STATUS AI LOKAL* ──⬣
│ ⚙️ Status    : ${online ? '🟢 Online' : '🔴 Offline'}
│ 🤖 Model     : ${cfg.model}
│ 💬 Auto Balas: ${prefs.autoReply ? 'ON' : 'OFF'}
│ 👥 Nimbrung  : ${prefs.nimbrung ? 'ON' : 'OFF'}
╰⬣`
        }, { quoted: msg });
    }

    if (!userMessage) {
        return sock.sendMessage(from, {
            text:
`╭──🧠 *PERINTAH AI (.om)* ──⬣
│ • *.om <pertanyaan>* — Tanya AI lokal
│ • *.om kirim pesan pribadi ke nomor 08xx isi pesan ...*
│ • *.om auto on/off* — Aktif/matikan balas chat
│ • *.om nimbrung on/off* — Aktif/matikan nimbrung grup
│ • *.om status* — Cek status Ollama & mode AI
│ • *.om reset* — Hapus memori chat
╰⬣`
        }, { quoted: msg });
    }

    if (msg?.key) {
        await sock.sendMessage(from, {
            react: { text: '⏳', key: msg.key }
        }).catch(() => {});
    }

    // 0. Cek perintah kirim pesan pribadi ke nomor WA (regex cepat -> fallback ekstraksi Ollama)
    const mentionedJids =
        unwrappedMsg?.extendedTextMessage?.contextInfo?.mentionedJid ||
        msg?.message?.extendedTextMessage?.contextInfo?.mentionedJid ||
        [];

    let dmIntent = parseSendDmCommand(userMessage, mentionedJids);

    if (!dmIntent && /\b(kirim|chat|wa|pc|dm|bilang)\b/i.test(userMessage) && /\+?[0-9][0-9\s\-]{7,18}[0-9]/.test(userMessage)) {
        try {
            const { reply: jsonRaw } = await askLocalAI({
                prompt: `Ekstrak nomor WA dan isi pesan dari kalimat berikut. Balas HANYA JSON valid format {"phone":"...","message":"..."} tanpa penjelasan lain:\n"${userMessage}"`,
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
                const body = String(parsed.message || '').trim();
                if (digits && body) {
                    dmIntent = { targetDigits: digits, targetJid: `${digits}@s.whatsapp.net`, message: body };
                }
            }
        } catch {}
    }

    if (dmIntent) {
        try {
            await executeSendDm({ sock, msg, from, intent: dmIntent });
            return;
        } catch (dmErr) {
            await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
            await sock.sendMessage(from, {
                text: `❌ Gagal mengirim pesan pribadi: ${dmErr.message || 'Terjadi kesalahan.'}`
            }, { quoted: msg });
            return;
        }
    }

    // 1. Utamakan AI Lokal Standalone (Ollama di VPS, tanpa API key)
    try {
        const { reply, model } = await askLocalAI({
            chatId: from,
            prompt: userMessage,
            keepHistory: true
        });

        await sock.sendMessage(from, {
            text: `╭──🧠 *AI Bot (${model})* ──⬣\n│ ${reply}\n╰⬣`
        }, { quoted: msg });

        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        }).catch(() => {});
        return;
    } catch (localErr) {
        console.warn('⚠️ Ollama lokal tidak tersedia:', localErr.message);

        // 2. Fallback opsional ke OpenRouter HANYA jika OPENROUTER_API_KEY diisi
        const apiKey = process.env.OPENROUTER_API_KEY;
        if (apiKey) {
            try {
                const response = await axios.post(
                    'https://openrouter.ai/api/v1/chat/completions',
                    {
                        model: 'deepseek/deepseek-chat',
                        messages: [
                            {
                                role: 'system',
                                content: 'Kamu adalah AI yang selalu menjawab dalam Bahasa Indonesia dengan jelas, sopan, dan mudah dipahami.'
                            },
                            { role: 'user', content: userMessage }
                        ],
                        max_tokens: 350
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
                if (aiResponse) {
                    await sock.sendMessage(from, {
                        text: `╭──🧠 *AI Bot* ──⬣\n│ ${aiResponse}\n╰⬣`
                    }, { quoted: msg });
                    return;
                }
            } catch (err) {
                console.error('OpenRouter fallback error:', err.response?.data || err.message);
            }
        }

        await sock.sendMessage(from, {
            react: { text: '❌', key: msg.key }
        }).catch(() => {});
        await sock.sendMessage(from, {
            text: `╭──🚫 *AI LOKAL BELUM SIAP* ──⬣\n│ ${localErr.message}\n╰⬣`.trim()
        }, { quoted: msg });
    }
}

// ─── 💬 Auto-Reply Chat Pribadi & Nimbrung / Balas di Grup ─────────────────────────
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

export async function handleAutoAIChat({ sock, msg, from, isGroup, senderName, text, unwrappedMsg }) {
    const cleanText = String(text || '').trim();
    if (!cleanText || cleanText.length < 2) return false;
    if (/^https?:\/\/\S+$/i.test(cleanText)) return false;

    const prefs = getChatAiPrefs(from);
    if (!prefs.autoReply) return false;

    const contextInfo = getQuotedContextInfo(unwrappedMsg, msg);
    if (hasActiveTriviaGame(from, contextInfo)) return false;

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

    const isCalledByName = isGroup && (
        /^(?:mr\.?a|bot|om)\b[\s,!?]/i.test(cleanText) ||
        /\b(?:mr\.?\s?a\s*bot)\b/i.test(cleanText)
    );

    const isDirect = !isGroup || isReplyToBot || isMentionBot || isCalledByName;
    const now = Date.now();
    const state = groupNimbrungState.get(from) || { lastAiAt: 0, msgCount: 0 };

    if (!isGroup) {
        // Private chat: reply naturally to every normal message
        try {
            const { reply } = await askLocalAI({
                chatId: from,
                prompt: `${senderName}: ${cleanText}`,
                system: 'Kamu adalah teman ngobrol AI yang asyik, santai, dan natural seperti manusia di chat pribadi WhatsApp. Balas pesan user dengan bahasa gaul/sehari-hari yang luwes, ramah, hangat, dan ringkas (1-3 kalimat saja, tanpa awalan robotik atau kaku).',
                maxTokens: 220,
                temperature: 0.75,
                keepHistory: true,
                timeoutMs: 60_000
            });
            await sock.sendMessage(from, { text: reply }, { quoted: msg });
            return true;
        } catch (err) {
            if (err.code !== 'LOCAL_AI_OFFLINE' && err.code !== 'LOCAL_AI_NO_MODEL' && err.code !== 'LOCAL_AI_BUSY') {
                console.warn('⚠️ Auto-AI PC error:', err.message);
            }
            return false;
        }
    }

    // Group chat: direct mention/reply OR periodic proactive nimbrung
    if (isDirect) {
        if (now - state.lastAiAt < DIRECT_GROUP_COOLDOWN_MS) return false;
        const recentCtx = (groupContextMap.get(from) || []).slice(-6).join('\n');
        const cleanedCall = cleanText.replace(/^(?:@\d+|mr\.?a|bot)\s*/i, '').trim() || cleanText;

        try {
            const { reply } = await askLocalAI({
                chatId: from,
                prompt: `Percakapan grup terbaru:\n${recentCtx}\n\n${senderName} bilang ke kamu: ${cleanedCall}`,
                system: 'Kamu adalah MR.A Bot, member yang asyik dan santai di grup WhatsApp. Balas langsung obrolan/pertanyaan mereka dengan singkat, nyambung, ramah, dan natural dalam Bahasa Indonesia (1-3 kalimat saja).',
                maxTokens: 180,
                temperature: 0.75,
                keepHistory: true,
                timeoutMs: 60_000
            });
            state.lastAiAt = Date.now();
            state.msgCount = 0;
            groupNimbrungState.set(from, state);
            await sock.sendMessage(from, { text: reply }, { quoted: msg });
            return true;
        } catch (err) {
            if (err.code !== 'LOCAL_AI_OFFLINE' && err.code !== 'LOCAL_AI_NO_MODEL' && err.code !== 'LOCAL_AI_BUSY') {
                console.warn('⚠️ Auto-AI Grup direct error:', err.message);
            }
            return false;
        }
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
    try {
        const { reply } = await askLocalAI({
            chatId: from,
            prompt: `Obrolan grup barusan:\n${recentCtx}\n\nIkut nimbrung sebentar sesuai topik yang lagi dibahas.`,
            system: 'Kamu adalah MR.A Bot yang ikut nimbrung santai di grup WhatsApp. Beri 1 komentar singkat (1-2 kalimat) yang nyambung, seru, atau membantu sesuai obrolan terbaru dalam Bahasa Indonesia sehari-hari. Jangan kepanjangan.',
            maxTokens: 110,
            temperature: 0.8,
            keepHistory: false,
            timeoutMs: 45_000,
            skipIfBusy: true
        });
        state.lastAiAt = Date.now();
        state.msgCount = 0;
        groupNimbrungState.set(from, state);
        await sock.sendMessage(from, { text: reply }, { quoted: msg });
        return true;
    } catch {
        return false;
    }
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
