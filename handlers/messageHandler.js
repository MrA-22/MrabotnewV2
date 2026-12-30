import fs from 'fs';
import path from 'path';
import { extractMessageContent, areJidsSameUser } from '@whiskeysockets/baileys';
import { menuCommand, allMenu, menuStiker, tutorialMenu } from '../commands/menu.js';
import { ownerCommand } from '../commands/owner.js';
import { adminMenuCommand } from '../commands/admin.js';
import { steviaCommand, handleIncomingVoiceNote, gambarCommand, cuacaCommand, vidCommand, handleAutoAIChat, handleSteviaSearchSelection, resolveSpeakerUsername, sendTemperReply, maybeSendFirstPrivateIntroVn, resolveTemperUserKey, handleSteviaApology } from '../commands/ai.js';
import { recordCommandBurst, getUserActiveTask, pickBusyScold, isApologyMessage, isUserInAngryMode } from '../lib/steviaTemper.js';
import { downloaderCommand, play, handlePlaySelection, Apk } from '../commands/downloader.js';
import { lirik } from '../commands/lirik_ai.js';
import { userCommands, claimVidCommand, tflimitCommand, addLimitCommand, setLimitCommand, remLimitCommand, grantAutoXp, isOwner } from "../commands/user.js";
import { bucinCommands } from "../commands/bucin.js";
import {
    funCommands,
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
import { stickerFromImage, stickerFromText, memeSticker, stickerAnimasi, stickerReply, toImg, stikerAudio, stikerMusik, replyStickerAudio, handlePendingRstAudio, cekLinkCommand, shortLinkCommand, imgToPdfCommand } from '../commands/tools.js'
import { vidsCommand } from "../commands/vids.js";
import { handleGroupFeatures, groupTagHandler, handlePendingCardReply } from '../commands/fiturgrup.js';
import { handleVerificationMessage } from '../lib/groupModeration.js';
import { parseSteviaGroupControl, buildSyntheticGroupMsg } from '../lib/steviaGroupControl.js';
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
const groupCache = new Map();

async function getGroupMetadataCached(jid, sock) {
    if (groupCache.has(jid)) {
        return groupCache.get(jid);
    }
    try {
        const metadata = await sock.groupMetadata(jid);
        groupCache.set(jid, metadata);
        // Cache 1 menit
        setTimeout(() => groupCache.delete(jid), 60_000);
        return metadata;
    } catch (err) {
        console.error('❌ Error metadata:', err.message);
        return null;
    }
}

export default async function messageHandler(m, sock,) {
    const msg = m;
    const from = msg.key?.remoteJid || "";
    if (!msg.message || !from || from === "status@broadcast" || from.endsWith("@newsletter") || from.endsWith("@broadcast")) return;
    // ANTI SPAM — Jangan balas/react pesan bot sendiri (termasuk Assalamualaikum)
    if (msg.key?.fromMe) return;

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

    const unwrappedMsg = extractMessageContent(msg.message) || msg.message;
    const type = Object.keys(unwrappedMsg)[0];
    let interactiveReplyText = "";
    if (unwrappedMsg.buttonsResponseMessage?.selectedButtonId) {
        interactiveReplyText = unwrappedMsg.buttonsResponseMessage.selectedButtonId;
    } else if (unwrappedMsg.templateButtonReplyMessage?.selectedId) {
        interactiveReplyText = unwrappedMsg.templateButtonReplyMessage.selectedId;
    } else if (unwrappedMsg.listResponseMessage?.singleSelectReply?.selectedRowId) {
        interactiveReplyText = unwrappedMsg.listResponseMessage.singleSelectReply.selectedRowId;
    } else if (unwrappedMsg.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson) {
        try {
            const parsed = JSON.parse(unwrappedMsg.interactiveResponseMessage.nativeFlowResponseMessage.paramsJson);
            interactiveReplyText = parsed.id || parsed.selectedRowId || "";
        } catch {}
    }

    const text = interactiveReplyText || ((type === "conversation")
        ? unwrappedMsg.conversation
        : (unwrappedMsg[type]?.text || unwrappedMsg[type]?.caption || ""));
    // ==== AUTO REPLY: ASSALAMUALAIKUM (REACTION) ====
    const pesanMasuk = text.toLowerCase();
    if (pesanMasuk.includes("Wa'alaikumussalam warahmatullahi wabarakatuh 🌟")) return;
    if (pesanMasuk.includes("assalamualaikum") || pesanMasuk.includes("assalamu'alaikum")) {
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
            await maybeSendFirstPrivateIntroVn({ sock, msg, from, isGroup, senderName: pcIntroName, text, isCommand: false });
        }
        return;
    }

    // VERIFIKASI MEMBER BARU GRUP + ANTI-BOT SHIELD (cek sebelum aturan sapaan/AI/command)
    if (isGroup) {
        const verifAction = await handleVerificationMessage({
            sock,
            msg,
            from,
            sender: msg.key.participant || msg.key.remoteJid || '',
            senderAlt: msg.key.participantAlt || '',
            text,
            isBotAdmin
        });
        if (verifAction) return;
    }

    // VN PERKENALAN OTOMATIS SAAT CHAT PRIBADI PERTAMA KALI (sebelum rule sapaan / AI)
    const multiPrefixEarly = ['!', '.', '/', '#'];
    const isCmdEarly = Boolean(text && multiPrefixEarly.includes(text[0]));
    if (!isGroup && !isCmdEarly) {
        const pcIntroName = resolveSpeakerUsername(msg, msg.pushName || '') || "Pengguna";
        const pcIntroResult = await maybeSendFirstPrivateIntroVn({
            sock,
            msg,
            from,
            isGroup,
            senderName: pcIntroName,
            text,
            isCommand: false
        });
        if (pcIntroResult === 'sent_only') return;
    }

    const sapaan = pesanMasuk.toLowerCase().trim();
    let balasan = '';
    let reaction = '';
    let handledByRule = false;

    const regexSapaan = /^(p+|oi+|hai+|halo+|hallo+|hy+|uy+|hey+|hello+|permisi+|yo+|tes+|woy+|euy+)$/;

    // Deteksi mabar fleksibel
    const isMabar = sapaan.includes("mabar");
    const isMabarFlexible = /maba+r+/i.test(sapaan);

    if (regexSapaan.test(sapaan) || isMabar || isMabarFlexible) {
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
    const isCommand = multiPrefix.includes(text[0]);
    const fullArgs = isCommand ? text.slice(1).trim().split(/\s+/) : [];
    const cmd = isCommand ? fullArgs[0].toLowerCase() : '';
    const args = fullArgs.slice(1); // <-- args sebagai array

    const senderName = resolveSpeakerUsername(msg, msg.pushName || '') || "Pengguna";
    const senderJid = msg.key.participant || msg.key.remoteJid || "";
    const sender = senderJid.split('@')[0].split(':')[0];
    const reply = (text) => sock.sendMessage(from, { text }, { quoted: msg });

    // REKAM FOTO MASUK SECARA PASIF UNTUK FITUR FOTO KE PDF ("stevia jadiin pdf" / ".img2pdf")
    if (unwrappedMsg?.imageMessage) {
        const photoState = recordIncomingUserPhoto({ chatId: from, senderJid, msg, unwrappedMsg });
        if (photoState.inSession && !text) {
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
        const pickedSearch = await handleSteviaSearchSelection(sock, msg, from, sender, text, unwrappedMsg);
        if (pickedSearch) return;
        const pickedPlay = await handlePlaySelection(sock, msg, from, sender, text, unwrappedMsg);
        if (pickedPlay) return;
        const completedRstAudio = await handlePendingRstAudio({ sock, msg, from, sender, unwrappedMsg });
        if (completedRstAudio) return;
    }

    // RESPON MINTA MAAF (Jika user mengirim kata maaf/sori saat mode marah atau ke Stevia)
    const temperKey = resolveTemperUserKey(msg, senderJid);
    if (isApologyMessage(text) && (isUserInAngryMode(from, temperKey) || !isGroup || /^(!|\.|\/|#)?stevia\b/i.test(text))) {
        await handleSteviaApology({ sock, msg, from, senderJid, senderName, text });
        return;
    }

    // CEK SPAM / COMMAND BERTUMPUK (4x+ marah pakai VN + sebut username; stevia command punya tracker sendiri)
    if (isCommand && !["stevia", "stevi", "steviavn", "stevivn", "setlimit", "addlimit", "remlimit"].includes(cmd)) {
        const temperKey = resolveTemperUserKey(msg, senderJid);
        const burst = recordCommandBurst(from, temperKey, senderName);
        if (burst.silent) return;
        if (burst.annoyed && burst.reply) {
            await sendTemperReply({ sock, msg, from, temper: burst });
            if (burst.block) return;
        }
        const heavyCmds = ["media", "play", "gam", "vid", "vids", "apk", "lirik", "cuaca", "stiker", "s", "sticker", "brat", "stmm", "stnim", "stkrnim", "toimg"];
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
            mentionJid
        });
    }

    if (cmd === "allmenu") {
        const senderName = msg.pushName || "Kamu"; // fallback jika tidak ada nama
        const menuText = allMenu({ senderName });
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
            { text: tutorialMenu() },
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

    // KONTROL GRUP NATURAL VIA STEVIA (mis. "stevia nyalakan notif", "stevia tutup grup", "stevia nyalakan antibot")
    if (!handledByRule) {
        const steviaGroupCtrl = parseSteviaGroupControl(text);
        if (steviaGroupCtrl) {
            const grpBurst = recordCommandBurst(from, temperKey, senderName);
            if (grpBurst.silent) return;
            if (grpBurst.annoyed && grpBurst.reply) {
                await sendTemperReply({ sock, msg, from, temper: grpBurst });
                if (grpBurst.block) return;
            }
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
    }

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

    // Auto EXP untuk user terdaftar (cooldown 30 detik)
    grantAutoXp(msg, isCommand ? 5 : 3);

    // TAG SEMUA
    if (['tagall', 'hidetag'].includes(cmd)) {
        const groupId = msg.key.remoteJid; // ← tambahkan ini sebelum dipanggil
        return await groupTagHandler({ sock, msg, from, cmd, args, groupId });
    }

    if (cmd === "stkr") {
        await stickerFromImage({ sock, msg, from })
    } else if (cmd === "strss") {
        const textSticker = args.join(" ")
        await stickerFromText({ sock, msg, from, text: textSticker })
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
    }
    if (cmd === "toimg") {
        await toImg({ sock, msg, from })
    }
    if (["ceklink", "checklink"].includes(cmd)) {
        return await cekLinkCommand({ sock, msg, from, text });
    }
    if (["short", "shortlink", "shorten"].includes(cmd)) {
        return await shortLinkCommand({ sock, msg, from, text });
    }
    if (["img2pdf", "topdf", "fotopdf"].includes(cmd) || (cmd === "selesai" && isPdfSessionActive(from, senderJid))) {
        return await imgToPdfCommand({ sock, msg, from, sender, text, unwrappedMsg });
    }

    // COMMAND AI (STEVIA)
    if (["stevia", "stevi", "steviavn", "stevivn"].includes(cmd)) {
        return await steviaCommand({ sock, msg, from, isGroup, senderName, text, unwrappedMsg });
    }

    if (["promosaluran", "sharesaluran", "sharechannel"].includes(cmd)) {
        if (!isOwner(senderJid, msg.key?.participantAlt || '')) {
            return await reply('❌ Perintah ini khusus Owner bot.');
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
        return await reply(`📣 Promo saluran Stevia (*${period}*) terkirim ke *${res.sentCount}/${res.totalEligible}* grup.`);
    }

    if (["postsaluran", "updatesaluran", "postchannel"].includes(cmd)) {
        if (!isOwner(senderJid, msg.key?.participantAlt || '')) {
            return await reply('❌ Perintah ini khusus Owner bot.');
        }
        const arg0 = String(args[0] || '').toLowerCase();
        if (!arg0 || arg0 === 'status') {
            const quotedCtx = unwrappedMsg?.extendedTextMessage?.contextInfo?.quotedMessage;
            const quotedText = quotedCtx?.conversation || quotedCtx?.extendedTextMessage?.text || quotedCtx?.imageMessage?.caption || '';
            if (!arg0 && quotedText.trim()) {
                const res = await postToSteviaChannel(sock, quotedText.trim());
                return await reply(res.ok ? '📢 Isi pesan yang di-reply berhasil diposting ke saluran Stevia!' : `⚠️ ${res.error}`);
            }
            const statusText = await getSteviaChannelAutoPostStatusText(sock);
            return await reply(statusText);
        }
        if (arg0 === 'on' || arg0 === 'aktif') {
            setSteviaChannelAutoPostEnabled(true);
            return await reply('✅ Auto-post konten ke saluran Stevia *diaktifkan*.');
        }
        if (arg0 === 'off' || arg0 === 'mati') {
            setSteviaChannelAutoPostEnabled(false);
            return await reply('⏸️ Auto-post konten ke saluran Stevia *dinonaktifkan*.');
        }
        if (arg0 === 'update') {
            const res = await publishLatestChannelUpdate(sock, { force: true });
            return await reply(res.ok ? '📢 Update terbaru berhasil diposting ke saluran Stevia!' : `⚠️ ${res.error}`);
        }
        if (arg0 === 'auto' || arg0 === 'harian') {
            const res = await publishDailyChannelContent(sock, { force: true });
            return await reply(res.ok ? '📢 Konten harian berhasil diposting ke saluran Stevia!' : `⚠️ ${res.error}`);
        }
        const customText = text.replace(/^[!.\/#]\s*(?:postsaluran|updatesaluran|postchannel)\b/i, '').trim();
        if (!customText) {
            return await reply('Format: `.postsaluran <teks>`, atau reply pesan dengan `.postsaluran`.');
        }
        const res = await postToSteviaChannel(sock, customText);
        return await reply(res.ok ? '📢 Pesan berhasil diposting ke saluran Stevia!' : `⚠️ ${res.error}`);
    }

    if (cmd === "gam") {
        await gambarCommand({ sock, msg, from, text });
    }

    if (cmd === "cuaca") {
        await cuacaCommand({ sock, msg, from, text });
    }

    if (cmd === "vid") {
        await vidCommand({ sock, msg, from, text });
    }

    if (cmd === "vids") {
        await vidsCommand({ sock, msg, from, text });
    }


    if (cmd === "media") {
        await downloaderCommand({ sock, msg, from, text });
    }

    if (cmd === "play") {
        return await play(sock, msg, from, sender, cmd, args);
    }

    if (cmd === "apk") {
        return await Apk(sock, msg, from, sender, cmd, args);
    }
    
    if (cmd === "lirik") {
        return lirik(sock, msg, from, sender, cmd, args);
    }

    // PROFIL & USER
    if (['daftar', 'profil'].includes(cmd)) {
        await userCommands(sock, msg, from, sender, cmd, args);
    }

    if (cmd === "lmclaim") {
        return await claimVidCommand({ sock, msg, from });
    }
    if (cmd === "tflimit") {
        return tflimitCommand({ sock, msg, from, args });
    }
    if (cmd === "addlimit") {
        console.log("COMMAND ADDLIMIT KEPANGGIL");
        return addLimitCommand({ sock, msg, from, args });
    }
    if (cmd === "setlimit") return setLimitCommand({ sock, msg, from, args });
    if (cmd === "remlimit") return remLimitCommand({ sock, msg, from, args });

    // BUCIN
    if (['pacaran', 'putus'].includes(cmd)) {
        await bucinCommands(sock, msg, from, sender, cmd, args);
    }

    const safeText = typeof text === 'string' ? text.toLowerCase() : "";
    if (["aku mau", "yaudah ayo"].includes(safeText)) {
        handledByRule = true;
        await bucinCommands(sock, msg, from, sender, "", text);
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

    if (cmd === "waifu") {
        // ⏳ reaction loading
        await sock.sendMessage(from, {
            react: {
                text: "⏳",
                key: msg.key
            }
        });

        const img = await getRandomWaifu();

        await sock.sendMessage(from, {
            image: { url: img },
            caption: "Random Waifu 💖"
        }, { quoted: msg });

        // ✅ reaction selesai
        await sock.sendMessage(from, {
            react: {
                text: "✅",
                key: msg.key
            }
        });
    }
    if (cmd === "anime") {
        // ⏳ reaction loading
        await sock.sendMessage(from, {
            react: {
                text: "⏳",
                key: msg.key
            }
        });

        const anime = await getRandomAnime();

        await sock.sendMessage(from, {
            image: { url: anime.image },
            caption:
                `🎬 *${anime.title}*

            ${anime.synopsis || "Sinopsis tidak tersedia"}
            🔗 ${anime.url}`
        }, { quoted: msg });

        // ✅ reaction selesai
        await sock.sendMessage(from, {
            react: {
                text: "✅",
                key: msg.key
            }
        });
    }

    // STEVIA: VOICE NOTE MASUK & AUTO-BALAS / NIMBRUNG / PANGGIL TANPA PREFIX
    if (!isCommand && !handledByRule) {
        if (unwrappedMsg?.audioMessage) {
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
        const handledByAi = await handleAutoAIChat({
            sock,
            msg,
            from,
            isGroup,
            senderName,
            text,
            unwrappedMsg
        });

        // AUTO CEK LINK AMAN DI GRUP (jika link tidak dihapus antilink & bukan panggilan/perintah ke Stevia)
        const liveCfg = getGroupConfig();
        const isDirectSteviaCall = /^\s*(?:[!./#])?(?:stevia|stevi)\b/i.test(String(text || ''));
        const detectedUrls = (isGroup && !msg.key.fromMe && liveCfg[from]?.ceklink !== false && text && !isDirectSteviaCall)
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


