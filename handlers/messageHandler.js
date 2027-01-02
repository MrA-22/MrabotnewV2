import fs from 'fs';
import path from 'path';
import { extractMessageContent, areJidsSameUser } from '@whiskeysockets/baileys';
import { menuCommand, allMenu, menuStiker, tutorialMenu } from '../commands/menu.js';
import { ownerCommand } from '../commands/owner.js';
import { adminMenuCommand } from '../commands/admin.js';
import { steviaCommand, handleIncomingVoiceNote, gambarCommand, cuacaCommand, vidCommand, handleAutoAIChat, handleSteviaSearchSelection, resolveSpeakerUsername, sendTemperReply, maybeSendFirstPrivateIntroVn, resolveTemperUserKey, handleSteviaApology, resolveBotIdentity } from '../commands/ai.js';
import { recordCommandBurst, getUserActiveTask, pickBusyScold, isApologyMessage, isUserInAngryMode } from '../lib/steviaTemper.js';
import { downloaderCommand, play, handlePlaySelection, Apk } from '../commands/downloader.js';
import { lirik } from '../commands/lirik_ai.js';
import {
    userCommands,
    claimVidCommand,
    tflimitCommand,
    tfsaldoCommand,
    addLimitCommand,
    setLimitCommand,
    remLimitCommand,
    dailyCommand,
    tokoCommand,
    beliCommand,
    koleksiCommand,
    leaderboardCommand,
    misiCommand,
    gachaCommand,
    kerjaCommand,
    petCommand,
    grantAutoXp,
    isOwner
} from "../commands/user.js";
import { bucinCommands } from "../commands/bucin.js";
import {
    funCommands,
    handleDuelResponse,
    whoamiCommand,
    jawabWhoamiCommand,
    tebakLagu,
    skipLagu,
    clueLagu,
    stoplg,
    tebakGambar,
    skipGambar,
    clueGambar,
    stopgm,
    getRandomWaifu,
    getRandomAnime
} from '../commands/game.js';
import { handleQuickQuizCommand, handleQuickQuizAnswer } from '../lib/quickQuizzes.js';
import { handleMenfessCommand, handleIncomingMenfessReply } from '../lib/menfess.js';
import { stickerFromImage, stickerFromText, doodleStickerFromText, memeSticker, stickerAnimasi, stickerReply, toImg, stikerAudio, stikerMusik, replyStickerAudio, handlePendingRstAudio, cekLinkCommand, shortLinkCommand, imgToPdfCommand, qrCodeCommand, quoteChatStickerCommand } from '../commands/tools.js'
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
    resizePhotoCommand,
    watermarkPhotoCommand,
    removeBgPhotoCommand,
    infoPhotoCommand,
    generateAiImageCommand,
    generateAiStickerCommand
} from '../commands/photo.js'
import { vidsCommand } from "../commands/vids.js";
import { handleGroupFeatures, groupTagHandler, handlePendingCardReply } from '../commands/fiturgrup.js';
import { handleVerificationMessage } from '../lib/groupModeration.js';
import { readViewOnceCommand } from '../lib/antiDeleteViewOnce.js';
import { parseSteviaGroupControls, buildSyntheticGroupMsg } from '../lib/steviaGroupControl.js';
import { recordIncomingUserPhoto, isPdfSessionActive } from '../lib/steviaImgToPdf.js';
import { extractUrlsFromText, inspectUrlSafety, formatLinkInspectionReply, shouldNotifyAutoGroupCheck, shouldSkipRecentGroupCheck } from '../lib/steviaLinkGuard.js';
import { dispatchChannelPromos, getCurrentWibPromoPeriod } from '../lib/steviaChannelPromo.js';
import {
    postToSteviaChannel,
    publishLatestChannelUpdate,
    publishDailyChannelContent,
    setSteviaChannelAutoPostEnabled,
    getSteviaChannelAutoPostStatusText
} from '../lib/steviaChannelAutoPost.js';
import { getGroupConfig } from '../moduls/config.js';
import { resolveSenderRealPhone } from '../lib/contactCache.js';
import {
    ensureSubBotRecord,
    startSubBot,
    stopSubBot,
    deleteSubBot,
    resetSubBotPin,
    getBotRecordByPhone,
    getBotRecordByOwnerJid,
    getSubBotDetail,
    normalizePhoneNumber,
    MULTIBOT_FEATURE_CATALOG
} from '../lib/multiBotManager.js';
const groupCache = new Map();
const groupCacheInFlight = new Map();
const GROUP_META_FRESH_MS = 3 * 60 * 1000;
const GROUP_META_STALE_MS = 15 * 60 * 1000;

async function getGroupMetadataCached(jid, sock) {
    const sockKey = sock?.user?.id || sock?._botContext?.botId || 'main';
    const cacheKey = `${sockKey}::${jid}`;
    const now = Date.now();
    const cached = groupCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
        return cached.data;
    }
    if (groupCacheInFlight.has(cacheKey)) {
        return groupCacheInFlight.get(cacheKey);
    }
    const req = (async () => {
        try {
            const metadata = await Promise.race([
                sock.groupMetadata(jid),
                new Promise((_, reject) => setTimeout(() => reject(new Error('groupMetadata timeout')), 4500))
            ]);
            if (metadata) {
                groupCache.set(cacheKey, {
                    data: metadata,
                    expiresAt: Date.now() + GROUP_META_FRESH_MS,
                    staleUntil: Date.now() + GROUP_META_STALE_MS
                });
                if (groupCache.size > 400) {
                    const oldest = groupCache.keys().next().value;
                    if (oldest !== undefined) groupCache.delete(oldest);
                }
                return metadata;
            }
        } catch (err) {
            console.error('❌ Error metadata:', err.message);
        } finally {
            groupCacheInFlight.delete(cacheKey);
        }
        return (cached && cached.staleUntil > Date.now()) ? cached.data : null;
    })();
    groupCacheInFlight.set(cacheKey, req);
    return req;
}

const NESTED_MSG_WRAPPERS = [
    'ephemeralMessage',
    'viewOnceMessage',
    'viewOnceMessageV2',
    'viewOnceMessageV2Extension',
    'documentWithCaptionMessage',
    'editedMessage',
    'associatedChildMessage'
];

export function unwrapMessageDeep(rawMessage) {
    if (!rawMessage || typeof rawMessage !== 'object') return rawMessage;
    let current = extractMessageContent(rawMessage) || rawMessage;
    for (let depth = 0; depth < 6 && current && typeof current === 'object'; depth++) {
        let next = null;
        if (current.protocolMessage?.editedMessage) {
            next = current.protocolMessage.editedMessage;
        } else {
            for (const key of NESTED_MSG_WRAPPERS) {
                if (current[key]?.message && typeof current[key].message === 'object') {
                    next = current[key].message;
                    break;
                }
            }
        }
        if (!next) break;
        current = extractMessageContent(next) || next;
    }
    return current;
}

export function extractCleanMessageText(msgOrMessage) {
    const rawMsg = (msgOrMessage && typeof msgOrMessage === 'object' && 'message' in msgOrMessage)
        ? msgOrMessage.message
        : msgOrMessage;
    if (!rawMsg || typeof rawMsg !== 'object') return '';

    const unwrapped = unwrapMessageDeep(rawMsg) || rawMsg;

    let interactiveReplyText = '';
    if (unwrapped.buttonsResponseMessage?.selectedButtonId) {
        interactiveReplyText = unwrapped.buttonsResponseMessage.selectedButtonId;
    } else if (unwrapped.templateButtonReplyMessage?.selectedId) {
        interactiveReplyText = unwrapped.templateButtonReplyMessage.selectedId;
    } else if (unwrapped.listResponseMessage?.singleSelectReply?.selectedRowId) {
        interactiveReplyText = unwrapped.listResponseMessage.singleSelectReply.selectedRowId;
    } else if (unwrapped.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson) {
        try {
            const parsed = JSON.parse(unwrapped.interactiveResponseMessage.nativeFlowResponseMessage.paramsJson);
            interactiveReplyText = parsed.id || parsed.selectedRowId || '';
        } catch {}
    }
    if (interactiveReplyText) return String(interactiveReplyText);

    const pickFrom = (node) => {
        if (!node || typeof node !== 'object') return '';
        if (typeof node.conversation === 'string' && node.conversation) return node.conversation;
        if (typeof node.extendedTextMessage?.text === 'string' && node.extendedTextMessage.text) return node.extendedTextMessage.text;
        if (typeof node.imageMessage?.caption === 'string' && node.imageMessage.caption) return node.imageMessage.caption;
        if (typeof node.videoMessage?.caption === 'string' && node.videoMessage.caption) return node.videoMessage.caption;
        if (typeof node.documentMessage?.caption === 'string' && node.documentMessage.caption) return node.documentMessage.caption;
        if (typeof node.buttonsMessage?.contentText === 'string' && node.buttonsMessage.contentText) return node.buttonsMessage.contentText;
        if (typeof node.templateMessage?.hydratedTemplate?.hydratedContentText === 'string' && node.templateMessage.hydratedTemplate.hydratedContentText) {
            return node.templateMessage.hydratedTemplate.hydratedContentText;
        }
        return '';
    };

    return pickFrom(unwrapped) || pickFrom(rawMsg) || '';
}

export default async function messageHandler(m, sock, botContext = null) {
    const isSubBot = Boolean(botContext?.isSubBot);
    const activeFeatures = isSubBot
        ? (typeof botContext.getFeatures === 'function' ? botContext.getFeatures() : (sock?._botFeatures || {}))
        : null;
    const isFeatOn = (key) => (!isSubBot || activeFeatures?.[key] !== false);
    const notifyFeatOff = async (label) => {
        try {
            await sock.sendMessage(m.key.remoteJid, {
                text: `🔇 Fitur *${label}* sedang dinonaktifkan oleh Owner untuk nomor bot ini.`
            }, { quoted: m });
        } catch {}
    };

    const msg = m;
    const from = msg.key?.remoteJid || "";
    if (!msg.message || !from || from === "status@broadcast" || from.endsWith("@newsletter") || from.endsWith("@broadcast")) return;

    const unwrappedMsg = unwrapMessageDeep(msg.message) || msg.message;
    const rawExtractedText = extractCleanMessageText(msg);
    const text = String(rawExtractedText || '');
    const trimmedText = text.trim();
    const multiPrefixEarly = ['!', '.', '/', '#'];
    const isCmdEarly = Boolean(trimmedText && multiPrefixEarly.includes(trimmedText[0]));

    // ANTI SPAM — Jangan pernah balas/react pesan yang dikirim oleh bot sendiri
    if (msg.key?.id && sock?._botSentIds?.has(msg.key.id)) return;
    if (msg.key?.fromMe) {
        const isSelfChat = Boolean(
            (sock?.user?.id && areJidsSameUser(from, sock.user.id)) ||
            (sock?.user?.lid && areJidsSameUser(from, sock.user.lid))
        );
        const allowFromMe = Boolean(isCmdEarly && (botContext?.allowFromMeCommand || isSelfChat));
        if (!allowFromMe) return;
    }

    const isGroup = from.endsWith("@g.us");
    const metadata = isGroup ? await getGroupMetadataCached(from, sock) : null;
    // ======================
    // GROUP PERMISSION
    // ======================
    let isAdmin = false
    let isBotAdmin = false

    if (isGroup && metadata) {
        const participants = metadata.participants || []

        const senderJid = msg.key.participant || msg.key.remoteJid
        const senderAlt = msg.key.participantAlt
        const botJid = sock.user?.id
        const botLid = sock.user?.lid

        const matchParticipant = (p, targetIds) => {
            const pIds = [p.id, p.lid, p.phoneNumber].filter(Boolean);
            return targetIds.filter(Boolean).some(t => pIds.some(pid => areJidsSameUser(pid, t)));
        };

        const senderData = participants.find(p => matchParticipant(p, [senderJid, senderAlt]))
        const botData = participants.find(p => matchParticipant(p, [botJid, botLid]))

        isAdmin = Boolean(senderData?.admin)
        isBotAdmin = Boolean(botData?.admin)
    }

    // ==== AUTO REPLY: ASSALAMUALAIKUM (REACTION) — hanya untuk chat biasa, jangan ganggu command (.strss assalamualaikum, dll.) ====
    const pesanMasuk = trimmedText.toLowerCase();
    if (!isCmdEarly && pesanMasuk.includes("wa'alaikumussalam warahmatullahi wabarakatuh")) return;
    if (!isCmdEarly && (pesanMasuk.includes("assalamualaikum") || pesanMasuk.includes("assalamu'alaikum"))) {
        // Kirim reaction emoji
        await sock.sendMessage(from, {
            react: {
                text: '🕌', // Emoji reaction
                key: msg.key, // Reaksikan ke pesan yang dikirim user
            }
        });

        await sock.sendMessage(from, {
            text: `Wa'alaikumussalam warahmatullahi wabarakatuh 🌟`,
        }, { quoted: msg });

        if (!isGroup && !msg.key.fromMe) {
            const pcIntroName = resolveSpeakerUsername(msg, msg.pushName || '') || "Pengguna";
            await maybeSendFirstPrivateIntroVn({ sock, msg, from, isGroup, senderName: pcIntroName, text: trimmedText, isCommand: false });
        }
        return;
    }

    // VERIFIKASI MEMBER BARU GRUP + ANTI-BOT SHIELD (cek sebelum aturan sapaan/AI/command)
    if (isGroup && isFeatOn('groupModeration')) {
        const verifAction = await handleVerificationMessage({
            sock,
            msg,
            from,
            sender: msg.key.participant || msg.key.remoteJid || '',
            senderAlt: msg.key.participantAlt || '',
            text: trimmedText,
            isBotAdmin
        });
        if (verifAction) return;
    }

    const botIdentity = resolveBotIdentity(sock, from);
    const isDirectBotCallEarly = Boolean(!isCmdEarly && trimmedText && new RegExp(`^(?:(?:hai+|halo+|hi+|hey+|hei+|hello+|hy+|eh+|oi+|woy+)\\s+)?(?:stevia|stevi|${botIdentity.botName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})\\b`, 'i').test(trimmedText));

    // VN PERKENALAN OTOMATIS SAAT CHAT PRIBADI PERTAMA KALI (hanya untuk chat biasa, bukan command atau panggilan langsung ke bot)
    if (!isGroup && !isCmdEarly && !isDirectBotCallEarly && isFeatOn('localAI') && isFeatOn('voiceNote')) {
        const pcIntroName = resolveSpeakerUsername(msg, msg.pushName || '') || "Pengguna";
        const pcIntroResult = await maybeSendFirstPrivateIntroVn({
            sock,
            msg,
            from,
            isGroup,
            senderName: pcIntroName,
            text: trimmedText,
            isCommand: false
        });
        if (pcIntroResult === 'sent_only') return;
    }

    const sapaan = pesanMasuk.trim();
    let balasan = '';
    let reaction = '';
    let handledByRule = false;

    const regexSapaan = /^(p+|oi+|hai+|halo+|hallo+|hy+|uy+|hey+|hello+|permisi+|yo+|tes+|woy+|euy+)$/;

    // Deteksi mabar fleksibel (jangan ganggu command eksplisit)
    const isMabar = !isCmdEarly && sapaan.includes("mabar");
    const isMabarFlexible = !isCmdEarly && /maba+r+/i.test(sapaan);

    if (!isCmdEarly && (regexSapaan.test(sapaan) || isMabar || isMabarFlexible)) {
        handledByRule = true;

        // ======================
        // 🔥 Balasan khusus mabar
        // ======================
        if (isMabar || isMabarFlexible) {
            balasan = 'Ayo mabar! Ini ID ML ku: 95384250 😎';
            reaction = '🎮';

            const imagePath = path.join(process.cwd(), "media", "mabar.jpg");

            await sock.sendMessage(from, {
                image: fs.readFileSync(imagePath),
                caption: balasan
            }, { quoted: msg });

            await sock.sendMessage(from, {
                react: {
                    text: reaction,
                    key: msg.key
                }
            });

            return;
        }

        // ======================
        // BALASAN SAPAAN LAIN
        // ======================
        if (/^p+$/.test(sapaan)) {
            balasan = 'apa lu p p p  si paing p dah';
            reaction = '🥰';
        } else if (/^oi+$/.test(sapaan)) {
            balasan = 'oi kenapa ko kah';
            reaction = '👀';
        } else if (/^hai+$/.test(sapaan)) {
            balasan = 'hai juga, ada apa?';
            reaction = '😊';
        } else if (/^(halo+|hallo+)$/.test(sapaan)) {
            balasan = 'halo juga kamu 😄';
            reaction = '👋';
        } else if (/^hy+$/.test(sapaan)) {
            balasan = 'iya hy juga';
            reaction = '🙃';
        } else if (/^uy+$/.test(sapaan)) {
            balasan = 'apa uy?';
            reaction = '🤨';
        } else if (/^hey+$/.test(sapaan)) {
            balasan = 'hey hey, santai aja';
            reaction = '😎';
        } else if (/^hello+$/.test(sapaan)) {
            balasan = 'hello juga 👋';
            reaction = '👋';
        } else if (/^permisi+$/.test(sapaan)) {
            balasan = 'iya, silakan masuk 🙏';
            reaction = '🙏';
        } else if (/^yo+$/.test(sapaan)) {
            balasan = 'yo juga, ada apa bro?';
            reaction = '✌';
        } else if (/^tes+$/.test(sapaan)) {
            balasan = 'tes... 1 2 3, masuk kok 🎤';
            reaction = '🎙';
        } else if (/^woy+$/.test(sapaan)) {
            balasan = 'woy apaan sih 😅';
            reaction = '😅';
        } else if (/^euy+$/.test(sapaan)) {
            balasan = 'euy apaan euy 🤔';
            reaction = '🤔';
        }

        await sock.sendMessage(from, { text: balasan }, { quoted: msg });

        await sock.sendMessage(from, {
            react: {
                text: reaction,
                key: msg.key
            }
        });
    }

    // MULTI PREFIX: ! . / #
    const multiPrefix = ['!', '.', '/', '#'];
    const isCommand = Boolean(trimmedText && multiPrefix.includes(trimmedText[0]));
    const fullArgs = isCommand ? trimmedText.slice(1).trim().split(/\s+/) : [];
    const cmd = isCommand ? (fullArgs[0] || '').toLowerCase() : '';
    const args = fullArgs.slice(1); // <-- args sebagai array

    const senderName = resolveSpeakerUsername(msg, msg.pushName || '') || "Pengguna";
    const senderJid = msg.key.participant || msg.key.remoteJid || "";
    const sender = senderJid.split('@')[0].split(':')[0];
    const reply = (text) => sock.sendMessage(from, { text }, { quoted: msg });

    // REKAM FOTO MASUK SECARA PASIF UNTUK FITUR FOTO KE PDF ("stevia jadiin pdf" / ".img2pdf")
    if (unwrappedMsg?.imageMessage) {
        const photoState = recordIncomingUserPhoto({ chatId: from, senderJid, msg, unwrappedMsg });
        if (photoState.inSession && !trimmedText) {
            await sock.sendMessage(from, { react: { text: '📄', key: msg.key } }).catch(() => {});
        }
    }

    // HANDLE REPLY UNTUK PASANG INTROCARD / OUTROCARD (sebelum prefix check agar template berawalan simbol tetap tersimpan)
    if (isGroup) {
        const cardReplyHandled = await handlePendingCardReply({ sock, msg, from, isGroup, metadata, isAdmin });
        if (cardReplyHandled) return;
    }

    // HANDLE REPLY ANGKA UNTUK LIST .play, BUKU/ARTIKEL STEVIA & SESI .rstaudio
    if (!isCommand) {
        if (isFeatOn('localAI') || isFeatOn('searchTools')) {
            const pickedSearch = await handleSteviaSearchSelection(sock, msg, from, sender, text, unwrappedMsg);
            if (pickedSearch) return;
        }
        if (isFeatOn('downloader')) {
            const pickedPlay = await handlePlaySelection(sock, msg, from, sender, text, unwrappedMsg);
            if (pickedPlay) return;
        }
        if (isFeatOn('stickers')) {
            const completedRstAudio = await handlePendingRstAudio({ sock, msg, from, sender, unwrappedMsg });
            if (completedRstAudio) return;
        }
    }

    const customBotSlug = (botIdentity.isCustomName && botIdentity.triggerSlug && !['menu', 'allmenu', 'tutorial', 'owner', 'adminmenu', 'play', 'media', 'gam', 'vid', 'vids', 'apk', 'lirik', 'cuaca', 'stkr', 's', 'sticker', 'toimg', 'profil', 'daftar', 'slot', 'bom', 'mancing', 'jadibot', 'stopbot', 'delbot', 'statusbot', 'cekbot', 'foto', 'menufoto', 'hd', 'hdr', 'remini', 'upscale', 'jernih', 'toanime', 'editfoto', 'polaroid', 'kolase', 'crop', 'bulat', 'hapusbg', 'infofoto'].includes(botIdentity.triggerSlug))
        ? botIdentity.triggerSlug
        : '';
    const isCustomBotCmd = Boolean(customBotSlug && (cmd === customBotSlug || cmd === `${customBotSlug}vn`));
    const isSteviaCmd = ["stevia", "stevi", "steviavn", "stevivn"].includes(cmd) || isCustomBotCmd;
    const isSteviaVnCmd = ["steviavn", "stevivn"].includes(cmd) || Boolean(customBotSlug && cmd === `${customBotSlug}vn`);
    const customNameRe = botIdentity.isCustomName
        ? new RegExp(`^(!|\\.|\\/|#)?(?:stevia|stevi|${botIdentity.botName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})\\b`, 'i')
        : /^(!|\.|\/|#)?stevia\b/i;

    // RESPON MINTA MAAF (Jika user mengirim kata maaf/sori saat mode marah atau ke bot)
    const temperKey = resolveTemperUserKey(msg, senderJid);
    if (isFeatOn('localAI') && isApologyMessage(text) && (isUserInAngryMode(from, temperKey) || !isGroup || customNameRe.test(text))) {
        await handleSteviaApology({ sock, msg, from, senderJid, senderName, text });
        return;
    }

    // CEK SPAM / COMMAND BERTUMPUK (4x+ marah pakai VN + sebut username; ai command punya tracker sendiri)
    if (isCommand && !isSteviaCmd && !["setlimit", "addlimit", "remlimit"].includes(cmd)) {
        const temperKey = resolveTemperUserKey(msg, senderJid);
        const burst = recordCommandBurst(from, temperKey, senderName);
        if (burst.silent) return;
        if (burst.annoyed && burst.reply) {
            await sendTemperReply({ sock, msg, from, temper: burst });
            if (burst.block) return;
        }
        const heavyCmds = ["media", "play", "gam", "vid", "vids", "apk", "lirik", "cuaca", "stiker", "s", "sticker", "stikerai", "stkrai", "stickerai", "gambar", "imagine", "genimg", "buatgambar", "aiimg", "strss", "strssvid", "strssvideo", "strssgif", "strsshijau", "strsshitam", "strsscute", "strsscutevid", "stkcute", "stkcutevid", "strssdoodle", "strssbadas", "strssbadasvid", "stkbadas", "stkbadasvid", "badas", "badasvid", "stmm", "stnim", "stkrnim", "toimg", "hd", "hdr", "remini", "upscale", "jernih", "toanime", "animefoto", "jadianime", "to3d", "3d", "pixar", "disney", "animasi3d", "cartoon3d", "toghibli", "shinkai", "toshinkai", "tokartun", "kartun", "komik", "comic", "popart", "artstyle", "manhwa", "tomanhwa", "webtoon", "handdrawn", "ilustrasi", "sketsa", "sketch", "manga", "pensil", "pencil", "lukisan", "watercolor", "cyberpunk", "neon", "vintage", "retro", "sepia", "noir", "bw", "pixel", "glitch", "vaporwave", "editfoto", "stylefoto", "efekfoto", "filterfoto", "polaroid", "frame", "kolase", "grid", "crop", "bulat", "kompres", "compress", "resize", "wm", "watermark", "hapusbg", "nobg", "rmbg", "infofoto", "palette"];
        if (heavyCmds.includes(cmd)) {
            const activeTask = getUserActiveTask(from, senderJid);
            if (activeTask && cmd !== "media" && cmd !== "play") {
                return sock.sendMessage(from, {
                    text: pickBusyScold(activeTask.label, `${from}:${senderJid}`, senderName)
                }, { quoted: msg });
            }
        }
    }

    // MENU UTAMA
    if (cmd === "menu") {
        const mentionJid = senderJid;
        await menuCommand({
            sock,
            msg,
            from,
            senderName,
            mentionJid,
            botName: botIdentity.botName,
            voiceProfile: botIdentity.voiceProfile
        });
    }

    if (cmd === "allmenu") {
        const senderName = msg.pushName || "Kamu"; // fallback jika tidak ada nama
        const menuText = allMenu({ senderName, botName: botIdentity.botName });
        await sock.sendMessage(from, {
            react: {
                text: "📜",
                key: msg.key
            }
        }).catch(() => {});
        await sock.sendMessage(from, {
            text: menuText,
            mentions: senderJid ? [senderJid] : [],
        }, { quoted: msg });
    }
    if (cmd === "tutorial") {

        return sock.sendMessage(
            from,
            { text: tutorialMenu(botIdentity.botName) },
            { quoted: msg }
        );

    }

    if (/^owner\??$/i.test(cmd)) {
        await ownerCommand({ sock, msg, from });
    }

    if (cmd === "menustiker") {
        return menuStiker({ sock, msg, from });
    }

    // MENU ADMIN
    if (cmd === "adminmenu") {
        const mentionJid = msg.key.participant || msg.key.remoteJid;
        await adminMenuCommand({
            sock,
            msg,
            from,
            mentionJid
        });
    }

    // MULTI-BOT / JADIBOT (Hanya di nomor Bot Utama)
    if (['jadibot', 'pairing', 'codebot', 'connectbot', 'jadibotqr', 'statusbot', 'cekbot', 'stopbot', 'delbot', 'resetpinbot'].includes(cmd)) {
        if (isSubBot) {
            return await reply('ℹ️ Perintah kelola Multi-Bot hanya tersedia di nomor Bot Utama.');
        }
        const dashboardBase = String(process.env.PUBLIC_DASHBOARD_URL || '').trim().replace(/\/+$/, '');
        const ownerBase = String(process.env.OWNER_DASHBOARD_URL || '').trim().replace(/\/+$/, '');
        const landingUrl = String(process.env.LANDING_URL || '').trim().replace(/\/+$/, '') || 'https://mrabot.mrapro.site';
        const userDashUrl = dashboardBase
            ? ((ownerBase && ownerBase.toLowerCase() === dashboardBase.toLowerCase()) ? `${dashboardBase}/user` : dashboardBase)
            : 'https://usermrabot.mrapro.site';

        const detectedSender = await resolveSenderRealPhone({ sock, msg, from, senderJid });
        const defaultPhone = detectedSender?.phone || '';

        if (['jadibot', 'pairing', 'codebot', 'connectbot', 'jadibotqr', 'resetpinbot'].includes(cmd) && isGroup) {
            return await reply('🔒 Demi keamanan kode pairing & PIN dashboard, silakan kirim perintah ini lewat *chat pribadi* ke nomor bot utama ya.');
        }

        const resolveRequesterPhone = () => {
            const rawArg = args.join('').trim();
            if (rawArg) return normalizePhoneNumber(rawArg);
            return defaultPhone;
        };

        const resolveExistingBotRecord = () => {
            const explicitPhone = args.join('').trim() ? normalizePhoneNumber(args.join('').trim()) : '';
            if (explicitPhone) return getBotRecordByPhone(explicitPhone);
            if (defaultPhone) {
                const byPhone = getBotRecordByPhone(defaultPhone);
                if (byPhone) return byPhone;
            }
            return getBotRecordByOwnerJid([senderJid, from, msg.key?.remoteJidAlt, msg.key?.participantAlt, detectedSender?.phoneJid]);
        };

        if (['jadibot', 'pairing', 'codebot', 'connectbot'].includes(cmd)) {
            const targetPhone = resolveRequesterPhone();
            if (!targetPhone) {
                return await reply('Nomor WhatsApp kamu belum terlihat otomatis oleh WhatsApp (privacy ID aktif). Kirim sekali dengan format:\n`.jadibot 6281234567890`');
            }
            const ensured = ensureSubBotRecord({
                phone: targetPhone,
                ownerJid: senderJid,
                displayName: senderName || targetPhone
            });
            if (!ensured.ok) return await reply(`⚠️ ${ensured.error}`);
            const botRecord = ensured.bot;
            await reply('⏳ Menyiapkan kode pairing WhatsApp untuk nomor *' + targetPhone + '*...');

            const pinNote = ensured.issuedPin
                ? `\n\n🔐 *Dashboard User*\n> Link: ${userDashUrl}\n> Landing Page: ${landingUrl}\n> Nomor: \`${targetPhone}\`\n> PIN: \`${ensured.issuedPin}\`\n_Simpan PIN ini baik-baik. Untuk buat PIN baru: \`.resetpinbot\`_`
                : `\n\n🔐 *Dashboard User*\n> Link: ${userDashUrl}\n> Landing Page: ${landingUrl}\n> Login dengan nomor \`${targetPhone}\` + PIN kamu (lupa? ketik \`.resetpinbot\`).`;

            let pairingMessageSent = false;
            const sendPairingMessage = async (code) => {
                if (!code || pairingMessageSent) return;
                pairingMessageSent = true;
                await sock.sendMessage(from, {
                    text: `✅ *Kode Pairing WhatsApp*\n\n> Nomor: *${targetPhone}*\n> Kode: *\`${code}\`*\n\n*Cara Login:*\n1. Buka WhatsApp di HP nomor tersebut\n2. Masuk *Perangkat Tertaut* → *Tautkan Perangkat*\n3. Pilih *Tautkan dengan nomor telepon saja*\n4. Masukkan kode *${code}*${pinNote}`
                }, { quoted: msg });
            };

            const started = await startSubBot(botRecord.id, {
                mode: 'pairing',
                onPairingCode: async ({ code }) => {
                    await sendPairingMessage(code);
                }
            });

            if (started.pairingCode) {
                await sendPairingMessage(started.pairingCode);
                return;
            }
            if (!started.ok) {
                return await reply(`❌ Gagal menyiapkan kode pairing: ${started.error}${pinNote}`);
            }
            if (started.alreadyConnected) {
                const pinHint = ensured.issuedPin ? `\n> PIN Dashboard: \`${ensured.issuedPin}\`` : '';
                return await reply(`✅ Nomor *${targetPhone}* sudah terhubung sebagai bot!${pinHint}\n> Dashboard User: ${userDashUrl}\n> Landing Page: ${landingUrl}`);
            }
            if (!pairingMessageSent) {
                const errHint = started.bot?.lastError ? `\n> Info: ${started.bot.lastError}` : '';
                const pinHint = ensured.issuedPin ? `\n> PIN Dashboard: \`${ensured.issuedPin}\`` : '';
                return await reply(`⏳ Kode pairing belum muncul otomatis.${errHint}${pinHint}\n> Dashboard User: ${userDashUrl}\n> Landing Page: ${landingUrl}\n> Alternatif cepat: ketik \`.jadibotqr ${targetPhone}\` lalu scan QR di Dashboard User.`);
            }
            return;
        }

        if (cmd === 'jadibotqr') {
            const targetPhone = resolveRequesterPhone();
            if (!targetPhone) {
                return await reply('Nomor WhatsApp kamu belum terlihat otomatis. Kirim dengan format:\n`.jadibotqr 6281234567890`');
            }
            const ensured = ensureSubBotRecord({
                phone: targetPhone,
                ownerJid: senderJid,
                displayName: senderName || targetPhone
            });
            if (!ensured.ok) return await reply(`⚠️ ${ensured.error}`);
            await startSubBot(ensured.bot.id, { mode: 'qr' });
            const pinLine = ensured.issuedPin
                ? `\n> PIN Login: \`${ensured.issuedPin}\``
                : `\n> Gunakan PIN sebelumnya (atau ketik \`.resetpinbot\`).`;
            return await reply(`📱 *Mode QR Siap*\n> Nomor: *${targetPhone}*\n> Dashboard User: ${userDashUrl}\n> Landing Page: ${landingUrl}${pinLine}\n\nLogin di dashboard user untuk memindai QR WhatsApp.`);
        }

        if (cmd === 'resetpinbot') {
            const botRecord = resolveExistingBotRecord();
            if (!botRecord) return await reply('Belum ada bot terdaftar untuk nomor kamu. Ketik `.jadibot` dulu.');
            if (botRecord.ownerJid && !areJidsSameUser(botRecord.ownerJid, senderJid) && !isOwner(senderJid, msg.key?.participantAlt || '') && botRecord.phone !== defaultPhone) {
                return await reply('❌ Kamu hanya bisa mereset PIN milik bot kamu sendiri.');
            }
            const reset = resetSubBotPin(botRecord.id);
            if (!reset.ok) return await reply(`⚠️ ${reset.error}`);
            return await reply(`🔐 *PIN Dashboard User Diperbarui*\n> Nomor: \`${reset.phone}\`\n> PIN Baru: \`${reset.pin}\`\n> Link: ${userDashUrl}\n> Landing Page: ${landingUrl}`);
        }

        if (['statusbot', 'cekbot'].includes(cmd)) {
            const botRecord = resolveExistingBotRecord();
            if (!botRecord) return await reply('Belum ada bot terdaftar untuk nomor ini. Chat `.jadibot` di private bot utama untuk mulai.');
            const detail = await getSubBotDetail(botRecord.id, { includeQr: false, includeGroups: false });
            const featLines = MULTIBOT_FEATURE_CATALOG
                .filter(f => !['allowUserDashboard', 'allowUserFeatureToggle'].includes(f.key))
                .map(f => `> ${detail?.effectiveFeatures?.[f.key] ? '✅' : '❌'} ${f.label}`)
                .join('\n');
            return await reply(`🤖 *Status Bot ${detail.phone}*\n> Status: *${detail.whatsappConnected ? 'Terhubung' : detail.status}*\n> Grup: *${detail.groupsCount || 0}*\n> Dashboard: ${userDashUrl}\n> Landing Page: ${landingUrl}\n\n*Fitur Aktif:*\n${featLines}`);
        }

        if (['stopbot', 'delbot'].includes(cmd)) {
            const botRecord = resolveExistingBotRecord();
            if (!botRecord) return await reply('Belum ada bot terdaftar untuk nomor tersebut.');
            if (botRecord.ownerJid && !areJidsSameUser(botRecord.ownerJid, senderJid) && !isOwner(senderJid, msg.key?.participantAlt || '') && botRecord.phone !== defaultPhone) {
                return await reply('❌ Kamu hanya bisa mengatur bot milik kamu sendiri.');
            }
            if (cmd === 'delbot') {
                deleteSubBot(botRecord.id);
                return await reply(`🗑️ Bot *${botRecord.phone}* berhasil dihapus & sesi dibersihkan.`);
            }
            stopSubBot(botRecord.id);
            return await reply(`⏸️ Bot *${botRecord.phone}* berhasil dihentikan.`);
        }
    }

    // KONTROL GRUP NATURAL VIA STEVIA (tunggal & multi-command, mis. "stevia nyalain badword, antilink, antispam")
    if (!handledByRule && isFeatOn('localAI') && isFeatOn('groupModeration')) {
        const steviaGroupCtrls = parseSteviaGroupControls(trimmedText, botIdentity.botName);
        if (steviaGroupCtrls.length > 0) {
            const grpBurst = recordCommandBurst(from, temperKey, senderName);
            if (grpBurst.silent) return;
            if (grpBurst.annoyed && grpBurst.reply) {
                await sendTemperReply({ sock, msg, from, temper: grpBurst });
                if (grpBurst.block) return;
            }

            if (steviaGroupCtrls.length === 1) {
                const steviaGroupCtrl = steviaGroupCtrls[0];
                if (steviaGroupCtrl.cmd === 'adminmenu') {
                    await adminMenuCommand({ sock, msg, from, mentionJid: senderJid });
                    return;
                }
                if (!isGroup) {
                    return sock.sendMessage(from, {
                        text: '✨ *Kontrol Grup Stevia*\n> Perintah kontrol grup hanya bisa dipakai di dalam grup ya.'
                    }, { quoted: msg });
                }
                const execMsg = buildSyntheticGroupMsg(msg, steviaGroupCtrl);
                if (['tagall', 'hidetag'].includes(steviaGroupCtrl.cmd)) {
                    return await groupTagHandler({
                        sock,
                        msg: execMsg,
                        from,
                        cmd: steviaGroupCtrl.cmd,
                        args: steviaGroupCtrl.args,
                        groupId: from
                    });
                }
                await handleGroupFeatures({
                    sock,
                    msg: execMsg,
                    cmd: steviaGroupCtrl.cmd,
                    args: steviaGroupCtrl.args,
                    metadata,
                    isGroup,
                    isAdmin,
                    isBotAdmin,
                    reply
                });
                return;
            }

            if (!isGroup) {
                return sock.sendMessage(from, {
                    text: '✨ *Kontrol Grup Stevia*\n> Perintah kontrol grup hanya bisa dipakai di dalam grup ya.'
                }, { quoted: msg });
            }

            const batchLines = [];
            const seenErrors = new Set();
            let currentCaptured = [];
            const captureSock = new Proxy(sock, {
                get(target, prop) {
                    if (prop === 'sendMessage') {
                        return async (jid, content, opts) => {
                            if (jid === from && content && typeof content.text === 'string' && !content.image && !content.audio && !content.video && !content.document && !content.sticker) {
                                currentCaptured.push(content.text);
                                return { key: { id: 'batch-captured' } };
                            }
                            return target.sendMessage(jid, content, opts);
                        };
                    }
                    const val = Reflect.get(target, prop, target);
                    return typeof val === 'function' ? val.bind(target) : val;
                }
            });
            const captureReply = async (textOrContent) => {
                const txt = typeof textOrContent === 'string' ? textOrContent : textOrContent?.text;
                if (typeof txt === 'string') currentCaptured.push(txt);
            };

            const summarizeOutcome = (ctrl, texts) => {
                const label = `${ctrl.cmd}${ctrl.args?.length ? ` ${ctrl.args.join(' ')}` : ''}`;
                const joined = texts.join('\n').trim();
                if (!joined) return { line: `> ℹ️ *${label}* — Diproses`, errKey: '' };
                const firstLine = joined
                    .split(/\r?\n/)
                    .map(l => l.replace(/^[>\s]+/, '').trim())
                    .find(Boolean) || '';
                const cleanLine = firstLine.replace(/\s+/g, ' ').slice(0, 120);
                const isPermErr = /(?:hanya admin|bot harus menjadi admin|bukan admin|owner bot)/i.test(joined);
                if (isPermErr) {
                    return { line: `> ❌ *${label}* — ${cleanLine}`, errKey: cleanLine.toLowerCase() };
                }
                const icon = /(?:❌|gagal|tidak bisa|error)/i.test(firstLine) ? '❌'
                    : (/(?:✅|aktif|berhasil|nyala|dibuka|ditutup|nonaktif|dimatikan|off)/i.test(firstLine) ? '✅' : 'ℹ️');
                return { line: `> ${icon} *${label}* — ${cleanLine}`, errKey: '' };
            };

            for (const ctrl of steviaGroupCtrls) {
                if (ctrl.cmd === 'adminmenu') {
                    await adminMenuCommand({ sock, msg, from, mentionJid: senderJid });
                    continue;
                }
                currentCaptured = [];
                const execMsg = buildSyntheticGroupMsg(msg, ctrl);
                if (['tagall', 'hidetag'].includes(ctrl.cmd)) {
                    await groupTagHandler({
                        sock,
                        msg: execMsg,
                        from,
                        cmd: ctrl.cmd,
                        args: ctrl.args,
                        groupId: from
                    });
                    batchLines.push(`> ✅ *${ctrl.cmd}* — Terkirim`);
                    continue;
                }
                await handleGroupFeatures({
                    sock: captureSock,
                    msg: execMsg,
                    cmd: ctrl.cmd,
                    args: ctrl.args,
                    metadata,
                    isGroup,
                    isAdmin,
                    isBotAdmin,
                    reply: captureReply
                });
                const summary = summarizeOutcome(ctrl, currentCaptured);
                if (summary.errKey) {
                    if (seenErrors.has(summary.errKey)) continue;
                    seenErrors.add(summary.errKey);
                }
                batchLines.push(summary.line);
            }

            if (batchLines.length > 0) {
                const header = seenErrors.size > 0 && batchLines.length === 1
                    ? '⚠️ *Kontrol Grup Multi-Perintah*'
                    : `✨ *Kontrol Grup Multi-Perintah (${steviaGroupCtrls.length} perintah)*`;
                await sock.sendMessage(from, {
                    text: [header, ...batchLines].join('\n')
                }, { quoted: msg });
            }
            return;
        }
    }

    if (isFeatOn('groupModeration')) {
        const groupResult = await handleGroupFeatures({
            sock,
            msg,
            cmd,
            args,
            metadata,
            isGroup,
            isAdmin,
            isBotAdmin,
            reply
        });
        if (['ANTIBOT_KICKED', 'MOD_KICKED', 'MOD_WARNED', 'MOD_DELETED_SILENT', 'MOD_HANDLED'].includes(groupResult)) return;
    }

    // Auto EXP untuk user terdaftar (cooldown 30 detik)
    grantAutoXp(msg, isCommand ? 5 : 3);

    // TAG SEMUA
    if (['tagall', 'hidetag'].includes(cmd)) {
        if (!isFeatOn('groupModeration')) return await notifyFeatOff('Moderasi Grup');
        const groupId = msg.key.remoteJid; // ← tambahkan ini sebelum dipanggil
        return await groupTagHandler({ sock, msg, from, cmd, args, groupId });
    }

    if (["stkr", "strss", "strssvid", "strssvideo", "strssgif", "strsshijau", "strsshitam", "strsscute", "strsscutevid", "stkcute", "stkcutevid", "strssdoodle", "strssbadas", "strssbadasvid", "stkbadas", "stkbadasvid", "badas", "badasvid", "stmm", "stnim", "stkrnim", "rstkr", "stikeraudio", "stkaudio", "stikersuara", "stiksuara", "stsuara", "stikermusik", "stkmusik", "stmusik", "rstaudio", "rsta", "toimg", "qc", "quotechat"].includes(cmd)) {
        if (!isFeatOn('stickers')) return await notifyFeatOff('Stiker');
    }
    if (cmd === "stkr") {
        await stickerFromImage({ sock, msg, from })
    } else if (["strss", "strssvid", "strssvideo", "strssgif", "strsshijau", "strsshitam"].includes(cmd)) {
        const textSticker = args.join(" ")
        const defaultTheme = cmd === "strsshijau" ? "green" : (cmd === "strsshitam" ? "black" : "white")
        const defaultAnimated = ["strssvid", "strssvideo", "strssgif"].includes(cmd)
        await stickerFromText({ sock, msg, from, text: textSticker, defaultTheme, defaultAnimated })
    } else if (["strsscute", "strsscutevid", "stkcute", "stkcutevid", "strssdoodle", "strssbadas", "strssbadasvid", "stkbadas", "stkbadasvid", "badas", "badasvid"].includes(cmd)) {
        const textSticker = args.join(" ")
        const defaultStyle = ["strssbadas", "strssbadasvid", "stkbadas", "stkbadasvid", "badas", "badasvid"].includes(cmd) ? "badas" : "cute"
        const defaultAnimated = cmd.endsWith("vid")
        await doodleStickerFromText({ sock, msg, from, text: textSticker, defaultStyle, defaultAnimated })
    } else if (cmd === "stmm") {
        const textMeme = args.join(" ")
        await memeSticker({ sock, msg, from, text: textMeme })
    } else if (["stnim", "stkrnim"].includes(cmd)) {
        await stickerAnimasi({ sock, msg, from })
    } else if (cmd === "rstkr") {
        return stickerReply({ sock, msg, from, text: args.join(" ") })
    } else if (["stikeraudio", "stkaudio", "stikersuara", "stiksuara", "stsuara"].includes(cmd)) {
        await stikerAudio({ sock, msg, from, text: args.join(" ") })
    } else if (["stikermusik", "stkmusik", "stmusik"].includes(cmd)) {
        await stikerMusik({ sock, msg, from, text: args.join(" ") })
    } else if (["rstaudio", "rsta"].includes(cmd)) {
        await replyStickerAudio({ sock, msg, from, sender, text: args.join(" ") })
    } else if (["qc", "quotechat"].includes(cmd)) {
        return await quoteChatStickerCommand({ sock, msg, from, args, text, senderName })
    }
    if (cmd === "toimg") {
        await toImg({ sock, msg, from })
    }
    if (["qr", "qrcode"].includes(cmd)) {
        return await qrCodeCommand({ sock, msg, from, args, text });
    }
    if (["menfess", "confess", "balasmenfess", "balasconfess", "stopmenfess", "stopconfess"].includes(cmd)) {
        if (isSubBot) return await reply('ℹ️ Fitur Menfess Anonim tersedia di nomor Bot Utama.');
        return await handleMenfessCommand({
            sock,
            msg,
            from,
            senderJid,
            senderAltJid: msg.key?.participantAlt || msg.key?.remoteJidAlt || '',
            cmd,
            args,
            text,
            isGroup
        });
    }
    if (["ceklink", "checklink"].includes(cmd)) {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        return await cekLinkCommand({ sock, msg, from, text });
    }
    if (["short", "shortlink", "shorten"].includes(cmd)) {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        return await shortLinkCommand({ sock, msg, from, text });
    }
    if (["img2pdf", "topdf", "fotopdf"].includes(cmd) || (cmd === "selesai" && isPdfSessionActive(from, senderJid))) {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        return await imgToPdfCommand({ sock, msg, from, sender, text, unwrappedMsg });
    }

    // STUDIO FOTO: HD, EDIT STYLE ANIME DLL & UTILITAS FOTO
    if (["foto", "menufoto", "photostudio"].includes(cmd)) {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        return await photoStudioMenuCommand({ sock, msg, from });
    }
    if (["hd", "hdr", "remini", "upscale", "jernih", "jernihkan"].includes(cmd)) {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        return await hdPhotoCommand({ sock, msg, from, cmd, args, unwrappedMsg });
    }
    if ([
        "editfoto", "stylefoto", "efekfoto", "filterfoto",
        "toanime", "animefoto", "jadianime", "toghibli", "shinkai", "toshinkai",
        "to3d", "3d", "pixar", "disney", "animasi3d", "cartoon3d",
        "tokartun", "jadikartun", "kartun", "komik", "comic", "popart", "artstyle",
        "manhwa", "tomanhwa", "webtoon", "handdrawn", "ilustrasi",
        "sketsa", "sketch", "tosketch", "manga", "pensil", "pencil", "lukisan", "watercolor", "catair",
        "cyberpunk", "neon", "vintage", "retro", "sepia", "noir", "bw", "hitamputih",
        "pixel", "8bit", "glitch", "vaporwave", "warm", "cool"
    ].includes(cmd)) {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        return await stylePhotoCommand({ sock, msg, from, cmd, args, unwrappedMsg });
    }
    if (["polaroid", "frame", "bingkai"].includes(cmd)) {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        return await polaroidPhotoCommand({ sock, msg, from, args, unwrappedMsg });
    }
    if (["kolase", "collage", "grid"].includes(cmd)) {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        return await kolasePhotoCommand({ sock, msg, from, args, unwrappedMsg });
    }
    if (["crop", "square", "bulat", "circle", "lingkaran"].includes(cmd)) {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        return await cropPhotoCommand({ sock, msg, from, cmd, args, unwrappedMsg });
    }
    if (["rotate", "putar"].includes(cmd)) {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        return await rotatePhotoCommand({ sock, msg, from, args, unwrappedMsg });
    }
    if (["flip", "mirror"].includes(cmd)) {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        return await flipPhotoCommand({ sock, msg, from, args, unwrappedMsg });
    }
    if (["blur", "sensor"].includes(cmd)) {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        return await blurPhotoCommand({ sock, msg, from, args, unwrappedMsg });
    }
    if (["kompres", "compress"].includes(cmd)) {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        return await compressPhotoCommand({ sock, msg, from, args, unwrappedMsg });
    }
    if (cmd === "resize") {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        return await resizePhotoCommand({ sock, msg, from, args, unwrappedMsg });
    }
    if (["wm", "watermark"].includes(cmd)) {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        return await watermarkPhotoCommand({ sock, msg, from, args, unwrappedMsg });
    }
    if (["hapusbg", "nobg", "rmbg", "removebg"].includes(cmd)) {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        return await removeBgPhotoCommand({ sock, msg, from, unwrappedMsg });
    }
    if (["infofoto", "palette", "cekfoto", "warnawarna"].includes(cmd)) {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        return await infoPhotoCommand({ sock, msg, from, unwrappedMsg });
    }
    if (["gambar", "imagine", "genimg", "buatgambar", "aiimg"].includes(cmd)) {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        return await generateAiImageCommand({ sock, msg, from, args });
    }
    if (["stikerai", "stkrai", "stickerai"].includes(cmd)) {
        if (!isFeatOn('stickers')) return await notifyFeatOff('Stiker');
        return await generateAiStickerCommand({ sock, msg, from, args });
    }
    if (["rvo", "viewonce", "bukasekali"].includes(cmd)) {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        return await readViewOnceCommand({ sock, msg, from });
    }

    // COMMAND NATURAL BUAT GAMBAR / STIKER AI (mis. "stevia buatin gambar kucing astronot --ghibli")
    if (isSteviaCmd && !handledByRule) {
        const cleanBody = String(trimmedText || '')
            .replace(new RegExp(`^(?:[!./#@])?(?:${String(botIdentity.botName || 'stevia').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|stevia?)[\\s,:!\\-]+`, 'i'), '')
            .replace(/^(?:(?:tolong|coba|dong|bisa|mohon|please|pls|bantuin|bantu|yuk|ya|kak)\s+)+/i, '')
            .trim();
        const natStickerMatch = cleanBody.match(/^(?:buat(?:in|kan)?|bikin(?:in|kan)?|generate)\s+(?:stiker|sticker)\s+(?:ai\s+)?([\s\S]+)$/i);
        if (natStickerMatch && natStickerMatch[1].trim().length >= 3 && !unwrappedMsg?.imageMessage && !msg?.message?.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage) {
            if (!isFeatOn('stickers')) return await notifyFeatOff('Stiker');
            return await generateAiStickerCommand({ sock, msg, from, rawPrompt: natStickerMatch[1].trim() });
        }
        const natImgMatch = cleanBody.match(/^(?:buat(?:in|kan)?|bikin(?:in|kan)?|gambar(?:in|kan)?|generate|imagine)\s+(?:gambar|foto|ilustrasi|lukisan|art|image)\s+(?:ai\s+)?([\s\S]+)$/i);
        if (natImgMatch && natImgMatch[1].trim().length >= 3) {
            if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
            return await generateAiImageCommand({ sock, msg, from, rawPrompt: natImgMatch[1].trim() });
        }
    }

    // COMMAND AI (STEVIA / CUSTOM BOT NAME)
    if (isSteviaCmd) {
        if (!isFeatOn('localAI')) return await notifyFeatOff('AI Lokal (Ollama)');
        if (isSteviaVnCmd && !isFeatOn('voiceNote')) return await notifyFeatOff('Voice Note (TTS)');
        return await steviaCommand({ sock, msg, from, isGroup, senderName, text, unwrappedMsg });
    }

    if (["promosaluran", "sharesaluran", "sharechannel"].includes(cmd)) {
        if (isSubBot || !isOwner(senderJid, msg.key?.participantAlt || '')) {
            return await reply('❌ Perintah ini khusus pemilik bot utama.');
        }
        const arg0 = String(args[0] || '').toLowerCase();
        const onlyHere = isGroup && ['here', 'sini', 'ini'].includes(arg0);
        const period = ['pagi', 'sore', 'malam'].includes(arg0) ? arg0 : getCurrentWibPromoPeriod();
        const res = await dispatchChannelPromos(sock, {
            forcePeriod: period,
            ignoreMinuteOffset: true,
            ignoreSlotGuard: true,
            targetGroupIds: onlyHere ? [from] : null
        });
        return await reply(`📣 Promosi saluran Stevia (*${period}*) terkirim ke *${res.sentCount}/${res.totalEligible}* grup.`);
    }

    if (cmd === "postsaluran" || cmd === "updatesaluran" || cmd === "postchannel") {
        if (isSubBot || !isOwner(senderJid, msg.key?.participantAlt || '')) {
            return await reply('❌ Perintah ini khusus pemilik bot utama.');
        }
        const arg0 = String(args[0] || '').toLowerCase();
        if (!arg0 || arg0 === 'status') {
            const quotedCtx = unwrappedMsg?.extendedTextMessage?.contextInfo?.quotedMessage;
            const quotedText = quotedCtx?.conversation || quotedCtx?.extendedTextMessage?.text || quotedCtx?.imageMessage?.caption || '';
            if (!arg0 && quotedText.trim()) {
                const res = await postToSteviaChannel(sock, quotedText.trim());
                return await reply(res.ok ? '📢 Isi pesan yang dibalas berhasil dikirim ke saluran Stevia!' : `⚠️ ${res.error}`);
            }
            const statusText = await getSteviaChannelAutoPostStatusText(sock);
            return await reply(statusText);
        }
        if (arg0 === 'on' || arg0 === 'aktif') {
            setSteviaChannelAutoPostEnabled(true);
            return await reply('✅ Kiriman otomatis ke saluran Stevia *diaktifkan*.');
        }
        if (arg0 === 'off' || arg0 === 'mati') {
            setSteviaChannelAutoPostEnabled(false);
            return await reply('⏸️ Kiriman otomatis ke saluran Stevia *dinonaktifkan*.');
        }
        if (arg0 === 'update') {
            const res = await publishLatestChannelUpdate(sock, { force: true });
            return await reply(res.ok ? '📢 Pembaruan terbaru berhasil dikirim ke saluran Stevia!' : `⚠️ ${res.error}`);
        }
        if (arg0 === 'auto' || arg0 === 'harian') {
            const res = await publishDailyChannelContent(sock, { force: true });
            return await reply(res.ok ? '📢 Kiriman harian berhasil dikirim ke saluran Stevia!' : `⚠️ ${res.error}`);
        }
        const customText = text.replace(/^[!.\/#]\s*(?:postsaluran|updatesaluran|postchannel)\b/i, '').trim();
        if (!customText) {
            return await reply('Format: `.postsaluran <teks>`, atau balas pesan dengan `.postsaluran`.');
        }
        const res = await postToSteviaChannel(sock, customText);
        return await reply(res.ok ? '📢 Pesan berhasil dikirim ke saluran Stevia!' : `⚠️ ${res.error}`);
    }

    if (cmd === "gam") {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        await gambarCommand({ sock, msg, from, text });
    }

    if (cmd === "cuaca") {
        if (!isFeatOn('searchTools')) return await notifyFeatOff('Tools & Pencarian');
        await cuacaCommand({ sock, msg, from, text });
    }

    if (cmd === "vid") {
        if (!isFeatOn('downloader')) return await notifyFeatOff('Downloader & Musik');
        await vidCommand({ sock, msg, from, text });
    }

    if (cmd === "vids") {
        if (!isFeatOn('downloader')) return await notifyFeatOff('Downloader & Musik');
        await vidsCommand({ sock, msg, from, text });
    }


    if (cmd === "media") {
        if (!isFeatOn('downloader')) return await notifyFeatOff('Downloader & Musik');
        await downloaderCommand({ sock, msg, from, text });
    }

    if (cmd === "play") {
        if (!isFeatOn('downloader')) return await notifyFeatOff('Downloader & Musik');
        return await play(sock, msg, from, sender, cmd, args);
    }

    if (cmd === "apk") {
        if (!isFeatOn('downloader')) return await notifyFeatOff('Downloader & Musik');
        return await Apk(sock, msg, from, sender, cmd, args);
    }
    
    if (cmd === "lirik") {
        if (!isFeatOn('downloader')) return await notifyFeatOff('Downloader & Musik');
        return lirik(sock, msg, from, sender, cmd, args);
    }

    // PROFIL & USER
    if (['daftar', 'profil'].includes(cmd)) {
        await userCommands(sock, msg, from, sender, cmd, args);
    }

    if (cmd === "lmclaim") {
        return await claimVidCommand({ sock, msg, from });
    }
    if (cmd === "daily" || cmd === "absen") {
        return await dailyCommand({ sock, msg, from });
    }
    if (cmd === "toko" || cmd === "shop" || cmd === "previewitem" || cmd === "lihatitem") {
        return await tokoCommand({ sock, msg, from, args });
    }
    if (cmd === "beli" || cmd === "buy") {
        return await beliCommand({ sock, msg, from, args });
    }
    if (cmd === "koleksi") {
        return await koleksiCommand({ sock, msg, from });
    }
    if (cmd === "top" || cmd === "rank" || cmd === "leaderboard") {
        return await leaderboardCommand({ sock, msg, from, args });
    }
    if (cmd === "misi" || cmd === "quest") {
        return await misiCommand({ sock, msg, from, args });
    }
    if (cmd === "klaimmisi" || cmd === "claimquest") {
        return await misiCommand({ sock, msg, from, args, autoClaim: true });
    }
    if (cmd === "gacha" || cmd === "box" || cmd === "mysterybox") {
        return await gachaCommand({ sock, msg, from, args });
    }
    if (cmd === "kerja" || cmd === "work") {
        return await kerjaCommand({ sock, msg, from });
    }
    if (cmd === "pet" || cmd === "peliharaan") {
        return await petCommand({ sock, msg, from, args });
    }
    if (cmd === "adopsipet") {
        return await petCommand({ sock, msg, from, args, subOverride: 'adopsi' });
    }
    if (cmd === "kasihmakan" || cmd === "feedpet") {
        return await petCommand({ sock, msg, from, args, subOverride: 'makan' });
    }
    if (cmd === "petmain" || cmd === "mainpet") {
        return await petCommand({ sock, msg, from, args, subOverride: 'main' });
    }
    if (cmd === "tfsaldo" || cmd === "transfersaldo" || cmd === "kirimsaldo") {
        return await tfsaldoCommand({ sock, msg, from, args });
    }
    if (cmd === "tflimit") {
        return tflimitCommand({ sock, msg, from, args });
    }
    if (cmd === "addlimit") {
        if (isSubBot) return await reply('❌ Perintah ini khusus Owner bot utama.');
        console.log("COMMAND ADDLIMIT KEPANGGIL");
        return addLimitCommand({ sock, msg, from, args });
    }
    if (cmd === "setlimit") {
        if (isSubBot) return await reply('❌ Perintah ini khusus Owner bot utama.');
        return setLimitCommand({ sock, msg, from, args });
    }
    if (cmd === "remlimit") {
        if (isSubBot) return await reply('❌ Perintah ini khusus Owner bot utama.');
        return remLimitCommand({ sock, msg, from, args });
    }

    // BUCIN & GAME
    if (isFeatOn('games')) {
        if (['pacaran', 'putus', 'pasangan', 'statuscinta', 'jadian', 'bucin', 'gombal', 'kado', 'hadiahcinta', 'anniv', 'anniversary'].includes(cmd)) {
            await bucinCommands(sock, msg, from, sender, cmd, args);
        }

        const safeText = typeof text === 'string' ? text.trim().toLowerCase() : "";
        if (["aku mau", "yaudah ayo", "mau", "gak mau", "ga mau", "tidak mau", "tolak", "batal"].includes(safeText)) {
            const handledBucin = await bucinCommands(sock, msg, from, sender, "", text);
            if (handledBucin) handledByRule = true;
        }
        if (["terima", "gas duel", "tolak", "tolak duel"].includes(safeText)) {
            const handledDuel = await handleDuelResponse(sock, msg, from, sender, text);
            if (handledDuel) handledByRule = true;
        }

        // FUN COMMANDS
        await funCommands(sock, msg, from, sender, cmd, args);
        if (cmd === "whoami") {
            return await whoamiCommand(sock, msg, from);
        }
        await jawabWhoamiCommand(sock, msg, from, sender);

        // TEBAK LAGU
        await tebakLagu(sock, msg, from, sender, cmd, args);
        if (cmd === "skiplg") return await skipLagu(sock, msg, from);
        if (cmd === "cluelg") return await clueLagu(sock, msg, from, sender);
        if (cmd === "stoplg") return await stoplg(sock, msg, from, sender, cmd, args);

        // === TEBAK GAMBAR ===
        await tebakGambar(sock, msg, from, sender, cmd, args);
        if (cmd === "skipgm") return await skipGambar(sock, msg, from, sender, cmd);
        if (cmd === "cluegm") return await clueGambar(sock, msg, from, sender, cmd);
        if (cmd === "stopgm") return await stopgm(sock, msg, from, sender, cmd, args);

        // === KUIS CEPAT & PAPAN SKOR (.tebakbendera, .math, .skorkuis) ===
        if (['tebakbendera', 'bendera', 'flag', 'math', 'matematika', 'hitung', 'kuis', 'quiz', 'skorkuis', 'quizrank', 'skorquiz', 'skipkuis', 'skipquiz', 'stopkuis', 'stopquiz'].includes(cmd)) {
            return await handleQuickQuizCommand({ sock, msg, from, cmd, args, senderName });
        }

        if (cmd === "waifu") {
            await sock.sendMessage(from, { react: { text: "⏳", key: msg.key } });
            try {
                const img = await getRandomWaifu();
                await sock.sendMessage(from, {
                    image: { url: img },
                    caption: "💖 *RANDOM WAIFU*\n> Ketik `!waifu` lagi untuk gambar lain."
                }, { quoted: msg });
                await sock.sendMessage(from, { react: { text: "✅", key: msg.key } });
            } catch (err) {
                console.error("❌ Gagal ambil waifu:", err?.message || err);
                await sock.sendMessage(from, {
                    text: "❌ *GAGAL*\n> Server gambar waifu sedang sibuk, coba lagi sebentar ya."
                }, { quoted: msg });
            }
        }
        if (cmd === "anime") {
            await sock.sendMessage(from, { react: { text: "⏳", key: msg.key } });
            try {
                const anime = await getRandomAnime();
                const shortSynopsis = String(anime.synopsis || "Sinopsis tidak tersedia").slice(0, 600);
                await sock.sendMessage(from, {
                    image: { url: anime.image },
                    caption: `🎬 *${anime.title}*\n> ${shortSynopsis.replace(/\n+/g, "\n> ")}\n> 🔗 ${anime.url}`
                }, { quoted: msg });
                await sock.sendMessage(from, { react: { text: "✅", key: msg.key } });
            } catch (err) {
                console.error("❌ Gagal ambil anime:", err?.message || err);
                await sock.sendMessage(from, {
                    text: "❌ *GAGAL*\n> Server rekomendasi anime sedang sibuk, coba lagi sebentar ya."
                }, { quoted: msg });
            }
        }
    } else if (['pacaran', 'putus', 'pasangan', 'statuscinta', 'jadian', 'bucin', 'gombal', 'kado', 'hadiahcinta', 'anniv', 'anniversary', 'whoami', 'tebaklagu', 'tebakgambar', 'sambungkata', 'susunkata', 'sk', 'comblang', 'kocok', 'tampar', 'cium', 'peluk', 'pukul', 'mister', 'roast', 'ramal', 'mancing', 'tokopancing', 'joran', 'upgradejoran', 'beliumpan', 'tas', 'tasikan', 'akuarium', 'koleksiikan', 'simpanikan', 'pajangikan', 'ambilikan', 'lepasikan', 'jualikan', 'infoikan', 'daftarikan', 'slot', 'bom', 'rob', 'curi', 'rampok', 'duel', 'fam100', 'truth', 'dare', 'waifu', 'anime', 'tebakbendera', 'bendera', 'flag', 'math', 'matematika', 'hitung', 'kuis', 'quiz', 'skorkuis', 'quizrank', 'skorquiz', 'skipkuis', 'skipquiz', 'stopkuis', 'stopquiz'].includes(cmd)) {
        return await notifyFeatOff('Game & Hiburan');
    }

    // STEVIA: VOICE NOTE MASUK & AUTO-BALAS / NIMBRUNG / PANGGIL TANPA PREFIX
    if (!isCommand && !handledByRule) {
        if (!isSubBot && await handleIncomingMenfessReply({
            sock,
            msg,
            from,
            senderJid,
            senderAltJid: msg.key?.participantAlt || msg.key?.remoteJidAlt || '',
            text,
            isGroup
        })) {
            return;
        }
        if (isFeatOn('games') && await handleQuickQuizAnswer({ sock, msg, from, text, senderName })) {
            return;
        }
        if (unwrappedMsg?.audioMessage) {
            if (!isFeatOn('stt')) return;
            await handleIncomingVoiceNote({
                sock,
                msg,
                from,
                isGroup,
                senderName,
                unwrappedMsg
            });
            return;
        }
        const handledByAi = isFeatOn('localAI')
            ? await handleAutoAIChat({
                sock,
                msg,
                from,
                isGroup,
                senderName,
                text,
                unwrappedMsg
            })
            : false;

        // AUTO CEK LINK AMAN DI GRUP (jika link tidak dihapus antilink & bukan panggilan/perintah ke Bot)
        const liveCfg = getGroupConfig();
        const isDirectSteviaCall = customNameRe.test(String(text || '').trim());
        const detectedUrls = (isFeatOn('searchTools') && isGroup && !msg.key.fromMe && liveCfg[from]?.ceklink !== false && text && !isDirectSteviaCall)
            ? extractUrlsFromText(text)
            : [];
        if (detectedUrls.length > 0 && (!handledByAi || /https?:\/\//i.test(text))) {
            (async () => {
                for (const u of detectedUrls.slice(0, 2)) {
                    if (shouldSkipRecentGroupCheck(from, u)) continue;
                    try {
                        const report = await inspectUrlSafety(u);
                        if (!shouldNotifyAutoGroupCheck(report)) {
                            if (report.isMajorTrusted) {
                                await sock.sendMessage(from, { react: { text: '🛡️', key: msg.key } }).catch(() => {});
                            }
                            continue;
                        }
                        await sock.sendMessage(from, {
                            text: formatLinkInspectionReply(report, { isAuto: true })
                        }, { quoted: msg });
                        const reactIcon = report.severity === 'danger' ? '🚨' : (report.severity === 'warning' ? '⚠️' : '🔍');
                        await sock.sendMessage(from, { react: { text: reactIcon, key: msg.key } }).catch(() => {});
                    } catch {}
                }
            })();
        }
    }

}


