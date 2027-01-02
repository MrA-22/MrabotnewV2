import "dotenv/config";
import { makeWASocket, Browsers, DisconnectReason, fetchLatestBaileysVersion, useMultiFileAuthState, extractMessageContent, areJidsSameUser } from "@whiskeysockets/baileys";
import pino from "pino";
import chalk from "chalk";
import figlet from "figlet";
import moment from "moment";
import fs from "fs";
import path from "path";
import os from "os";
import { startDashboardBridge } from "./dashboard_bridge.js"
import messageHandler, { extractCleanMessageText } from "./handlers/messageHandler.js";
import { getGroupConfig, saveGroupConfig, updateGroupConfig } from './moduls/config.js';
const logStream = fs.createWriteStream("bot.log", { flags: "a" })
import antiStatusMention, { rememberStatusPermission } from './lib/AntiStatus.js'
import { cacheMessageForAntiDelete, handlePossibleRevokeMessage, cacheViewOnceMessage } from './lib/antiDeleteViewOnce.js'
import { generateGroupEventCard, generateProfileCard } from './lib/profileCard.js'
import {
    PROFILE_CARD_BG_PRESETS,
    PROFILE_CARD_FONT_OPTIONS,
    STICKER_CATALOG,
    STICKER_CATEGORIES,
    MAX_STICKERS,
    getProfileCardDesign,
    saveProfileCardDesign,
    resetProfileCardDesign,
    saveProfileCardBgImage,
    deleteProfileCardBgImage,
    resolveProfileCardBgBuffer,
    getProfileCardBgDataUrl,
    normalizeScopeKey,
    listProfileCardScopes
} from './lib/profileCardConfig.js'
import { getAllUserData, setAllUserData } from './lib/userDB.js'
import {
    getShopCatalog,
    buyShopItem,
    getUserUnlockedShopItems,
    formatRupiah
} from './lib/economyShop.js'
import { clearUserMemory } from './lib/steviaMemory.js'
import { rememberContactsBatch, rememberMessagePushName, rememberLidPhonePair, resolveMemberDisplayName } from './lib/contactCache.js'
import { isLocalAIOnline, getOllamaConfig, detectAvailableOllamaModel, resetLocalAIChat, prewarmLocalAI } from './lib/localAI.js'
import { prewarmTtsEngines, getTtsStatusLabel, SUPERTONIC_SPEAKER_PRESETS, VOICE_PROFILE_PRESETS, normalizeVoiceProfile, getPreferredTtsEngine, isF5TtsReady, findSupertonicModelDir, getVnCacheStats, clearVnCache, listVnCacheItems, resolveVnCacheFilePath, deleteVnCacheItem, SPEAKER_PREVIEW_SAMPLES, getDefaultSupertonicSid, synthesizeSpeakerPreviewAudio, getOrCreateWebIntroAudio, isWebIntroAudioCached, isSpeakerPreviewCached, WEB_INTRO_TEXT } from './lib/tts.js'
import { buildLeaderboardRows, normalizeLeaderboardCategory } from './lib/leaderboardCard.js'
import { getSttStatus } from './lib/stt.js'
import { startSteviaReminderScheduler, formatWibDateTime } from './lib/steviaReminder.js'
import { listBlockedCallers, removeBlockedCaller, isUserInAngryMode } from './lib/steviaTemper.js'
import { startSteviaProactiveScheduler, getProactiveContactsCount } from './lib/steviaProactive.js'
import { startSteviaChannelPromoScheduler, dispatchChannelPromos, getSteviaChannelUrl, getCurrentWibPromoPeriod } from './lib/steviaChannelPromo.js'
import {
    startSteviaChannelAutoPostScheduler,
    CHANNEL_RELEASE_UPDATES,
    resolveSteviaNewsletterInfo,
    postToSteviaChannel,
    publishLatestChannelUpdate,
    publishDailyChannelContent,
    setSteviaChannelAutoPostEnabled,
    getCurrentGitHeadSha
} from './lib/steviaChannelAutoPost.js'
import { startGroupAutoScheduleScheduler, recordRecentGroupJoin } from './lib/groupModeration.js'
import { sendGroupJoinIntroVn, STEVIA_MOOD_PRESETS, ALL_PRIVATE_CHATS_KEY, getChatAiPrefs, updateChatAiPrefs, loadAiChatConfig, handleIncomingCallReject } from './commands/ai.js'
import { recordIncomingMessage, recordOutgoingMessage, getTrafficStats24h } from './lib/trafficStats.js'
import { isUserRegistered } from './moduls/user.js'
import {
    getOwnerAuthStatus,
    createSessionToken,
    revokeSessionToken,
    extractBearerToken,
    verifySessionFromRequest,
    setupInitialOwnerPassword,
    loginOwnerWithPassword,
    changeOwnerPassword
} from './lib/authManager.js'
import {
    MULTIBOT_FEATURE_CATALOG,
    normalizePhoneNumber,
    setMainBotPhoneResolver,
    getBotRecord,
    getEffectiveFeatures,
    isSteviaPanelEnabledForBot,
    listSubBots,
    getSubBotDetail,
    verifyUserCredentials,
    ensureSubBotRecord,
    resetSubBotPin,
    updateSubBotProfile,
    normalizeBotName,
    updateSubBotFeaturesByOwner,
    updateSubBotFeaturesByUser,
    refreshSubBotGroupsById,
    startSubBot,
    stopSubBot,
    resetSubBotSession,
    deleteSubBot,
    bootActiveSubBots,
    shutdownAllSubBots,
    getMultiBotSummary
} from './lib/multiBotManager.js'
const origLog = console.log
import express from "express";
import qrcode from "qrcode"; 
import axios from "axios"; 

console.log = function (...args) {

    const text = args.join(" ")

    origLog(text)

    logStream.write(text + "\n")

}
// 🔧 Logger custom
const customLogger = pino({
    level: 'error',
    transport: {
        target: 'pino-pretty',
        options: { ignore: 'pid,hostname', colorize: true }
    }
});
// ======================
// Flag Bot aktif / tidak
// ======================
let sock = null
// ======================
// Flag Bot aktif / tidak
// ======================
global.BOT_ACTIVE = false; // bot awalnya mati
const STATUS_FILE = "bot_status.txt";
fs.writeFileSync(STATUS_FILE, global.BOT_ACTIVE ? "RUNNING" : "OFFLINE");
// ======================
// Cache group metadata
// ======================
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms))
const groupMetaCache = {};
const groupMetaInFlight = new Map();
const getGroupMetadataSafe = async (sock, jid) => {
    const cached = groupMetaCache[jid];
    if (cached && cached.expiresAt > Date.now()) return cached.data;
    if (groupMetaInFlight.has(jid)) return groupMetaInFlight.get(jid);
    const req = (async () => {
        try {
            const metadata = await Promise.race([
                sock.groupMetadata(jid),
                new Promise((_, reject) => setTimeout(() => reject(new Error('groupMetadata timeout')), 4500))
            ]);
            if (metadata) {
                groupMetaCache[jid] = { data: metadata, expiresAt: Date.now() + 5 * 60 * 1000 };
                return metadata;
            }
        } catch (err) {
            console.error(`❌ Gagal ambil metadata ${jid}:`, err.message || err);
        } finally {
            groupMetaInFlight.delete(jid);
        }
        return cached?.data || null;
    })();
    groupMetaInFlight.set(jid, req);
    return req;
};


// ------Hadith Sample------
const hadithList = [
    "Sebaik-baik manusia adalah yang paling bermanfaat bagi manusia lainnya. (HR. Ahmad)",
    "Sesungguhnya amal itu tergantung niatnya. (HR. Bukhari & Muslim)",
    "Senyummu kepada saudaramu adalah sedekah. (HR. Tirmidzi)",
    "Tidak sempurna iman seseorang hingga ia mencintai saudaranya seperti mencintai dirinya sendiri. (HR. Bukhari & Muslim)",
    "Sebaik-baik kalian adalah yang paling baik akhlaknya. (HR. Bukhari)",
    "Sedekah tidak akan mengurangi harta. (HR. Muslim)",
    "Barangsiapa menempuh jalan untuk mencari ilmu, Allah akan mudahkan baginya jalan menuju surga. (HR. Muslim)",
    "Orang yang penyayang akan disayangi oleh Yang Maha Penyayang. (HR. Tirmidzi)",
    "Permudahlah dan jangan mempersulit. (HR. Bukhari & Muslim)",
    "Barangsiapa beriman kepada Allah dan hari akhir hendaklah berkata baik atau diam. (HR. Bukhari & Muslim)",
    "Allah tidak melihat rupa kalian tetapi melihat hati kalian. (HR. Muslim)",
    "Tangan di atas lebih baik daripada tangan di bawah. (HR. Bukhari & Muslim)",
    "Doa adalah ibadah. (HR. Tirmidzi)",
    "Sebaik-baik kalian adalah yang belajar Al-Qur'an dan mengajarkannya. (HR. Bukhari)",
    "Orang kuat adalah yang mampu menahan amarahnya. (HR. Bukhari & Muslim)",
    "Barangsiapa memudahkan urusan orang lain, Allah akan memudahkan urusannya. (HR. Muslim)",
    "Jagalah Allah, niscaya Allah menjagamu. (HR. Tirmidzi)",
    "Dunia adalah penjara bagi orang mukmin dan surga bagi orang kafir. (HR. Muslim)",
    "Barangsiapa yang tidak bersyukur kepada manusia maka ia tidak bersyukur kepada Allah. (HR. Tirmidzi)",
    "Sesungguhnya Allah itu baik dan menyukai kebaikan. (HR. Muslim)",

    "Sesungguhnya orang mukmin itu bersaudara. (HR. Bukhari & Muslim)",
    "Sebaik-baik sedekah adalah memberi makan. (HR. Ahmad)",
    "Berikanlah kabar gembira dan jangan membuat orang lari. (HR. Bukhari & Muslim)",
    "Allah mencintai kelembutan dalam segala perkara. (HR. Bukhari & Muslim)",
    "Barangsiapa menutup aib seorang muslim, Allah akan menutup aibnya. (HR. Muslim)",
    "Sesungguhnya kejujuran membawa kepada kebaikan. (HR. Bukhari & Muslim)",
    "Kebohongan membawa kepada keburukan. (HR. Bukhari & Muslim)",
    "Seorang muslim adalah saudara bagi muslim lainnya. (HR. Bukhari & Muslim)",
    "Shalatlah kalian sebagaimana kalian melihat aku shalat. (HR. Bukhari)",
    "Sesungguhnya Allah Maha Lembut dan mencintai kelembutan. (HR. Muslim)",

    "Orang mukmin yang kuat lebih dicintai Allah daripada mukmin yang lemah. (HR. Muslim)",
    "Sebaik-baik manusia adalah yang paling baik kepada keluarganya. (HR. Tirmidzi)",
    "Saling memberi hadiah akan menumbuhkan cinta. (HR. Bukhari)",
    "Barangsiapa beriman kepada Allah dan hari akhir maka hendaklah memuliakan tamunya. (HR. Bukhari & Muslim)",
    "Barangsiapa beriman kepada Allah dan hari akhir maka hendaklah memuliakan tetangganya. (HR. Bukhari & Muslim)",
    "Sesungguhnya Allah mencintai orang yang sabar. (HR. Muslim)",
    "Barangsiapa bersabar maka Allah akan memberinya kesabaran. (HR. Bukhari)",
    "Janganlah marah. (HR. Bukhari)",
    "Senyuman kepada saudaramu adalah sedekah. (HR. Tirmidzi)",
    "Sesungguhnya Allah mencintai orang yang berbuat baik. (HR. Bukhari)",

    "Orang yang paling dekat denganku di hari kiamat adalah yang paling baik akhlaknya. (HR. Tirmidzi)",
    "Sesungguhnya agama itu mudah. (HR. Bukhari)",
    "Barangsiapa membantu saudaranya maka Allah akan membantunya. (HR. Muslim)",
    "Sesungguhnya Allah menyukai jika seseorang melakukan pekerjaan dengan baik. (HR. Baihaqi)",
    "Barangsiapa menempuh jalan mencari ilmu maka Allah mudahkan jalannya menuju surga. (HR. Muslim)",
    "Sesungguhnya doa adalah senjata orang mukmin. (HR. Hakim)",
    "Barangsiapa membaca satu huruf dari Al-Qur'an maka baginya satu kebaikan. (HR. Tirmidzi)",
    "Shalat berjamaah lebih utama daripada shalat sendirian. (HR. Bukhari & Muslim)",
    "Sesungguhnya orang yang paling aku cintai adalah yang paling baik akhlaknya. (HR. Tirmidzi)",
    "Sesungguhnya dunia itu manis dan hijau. (HR. Muslim)",

    "Berbaktilah kepada kedua orang tuamu. (HR. Bukhari)",
    "Ridha Allah tergantung pada ridha orang tua. (HR. Tirmidzi)",
    "Barangsiapa tidak menyayangi maka ia tidak akan disayangi. (HR. Bukhari & Muslim)",
    "Allah mencintai orang yang dermawan. (HR. Tirmidzi)",
    "Sesungguhnya Allah itu indah dan menyukai keindahan. (HR. Muslim)",
    "Orang mukmin tidak suka mencela. (HR. Tirmidzi)",
    "Orang mukmin bukanlah orang yang suka melaknat. (HR. Tirmidzi)",
    "Barangsiapa menjaga lisannya maka ia selamat. (HR. Tirmidzi)",
    "Sesungguhnya malu adalah bagian dari iman. (HR. Bukhari & Muslim)",
    "Kejujuran membawa kepada surga. (HR. Bukhari & Muslim)",

    "Jangan saling membenci. (HR. Muslim)",
    "Jangan saling memutuskan hubungan. (HR. Muslim)",
    "Bertakwalah kepada Allah di mana pun kamu berada. (HR. Tirmidzi)",
    "Ikutilah keburukan dengan kebaikan. (HR. Tirmidzi)",
    "Pergaulilah manusia dengan akhlak yang baik. (HR. Tirmidzi)",

    "Barangsiapa memberi makan orang yang lapar maka Allah akan memberinya makan di hari kiamat. (HR. Tirmidzi)",
    "Barangsiapa memberi minum orang yang haus maka Allah akan memberinya minum di hari kiamat. (HR. Tirmidzi)",
    "Barangsiapa menolong saudaranya maka Allah akan menolongnya. (HR. Muslim)",
    "Sesungguhnya Allah bersama orang yang sabar. (HR. Muslim)",
    "Sesungguhnya amal yang paling dicintai Allah adalah yang kontinu walau sedikit. (HR. Bukhari & Muslim)",

    "Allah merahmati orang yang bersikap lembut. (HR. Bukhari)",
    "Jangan meremehkan kebaikan sekecil apa pun. (HR. Muslim)",
    "Barangsiapa berbuat baik maka ia akan mendapatkan kebaikan. (HR. Muslim)",
    "Allah mencintai orang yang bertakwa. (HR. Muslim)",
    "Sesungguhnya Allah mencintai orang yang sabar. (HR. Muslim)",

    "Sesungguhnya Allah mencintai orang yang bertawakal. (HR. Tirmidzi)",
    "Sesungguhnya Allah mencintai orang yang bersyukur. (HR. Muslim)",
    "Sesungguhnya Allah mencintai orang yang bertaubat. (HR. Muslim)",
    "Sesungguhnya Allah mencintai orang yang bersuci. (HR. Bukhari)",
    "Sesungguhnya Allah mencintai orang yang berbuat adil. (HR. Muslim)",

    "Shalat adalah tiang agama. (HR. Baihaqi)",
    "Puasa adalah perisai. (HR. Bukhari & Muslim)",
    "Zakat membersihkan harta. (HR. Muslim)",
    "Haji yang mabrur tidak ada balasan selain surga. (HR. Bukhari & Muslim)",
    "Orang mukmin yang paling sempurna imannya adalah yang paling baik akhlaknya. (HR. Tirmidzi)",

    "Barangsiapa mengingat Allah maka Allah akan mengingatnya. (HR. Bukhari)",
    "Sesungguhnya dzikir menenangkan hati. (HR. Muslim)",
    "Perbanyaklah mengingat Allah. (HR. Tirmidzi)",
    "Orang yang berdzikir dan yang tidak seperti orang hidup dan mati. (HR. Bukhari)",
    "Allah dekat dengan hamba yang berdoa kepada-Nya. (HR. Muslim)"

]
// ======================
// Template welcome & goodbye
// ======================
const defaultIntroCard = [
    '🌸 *Selamat Datang*',
    '> Halo @user, selamat bergabung di *@group* ✨',
    '> 📅 @tanggal',
    '',
    '> 📋 Perintah bot: `.menu`'
].join('\n');
const defaultOutCard = [
    '🌙 *Sampai Jumpa*',
    '> Terima kasih pernah gabung, @user',
    '> Dari grup *@group* · @tanggal',
    '',
    '> 📋 Perintah bot: `.menu`'
].join('\n');

function renderIntroCard(template, { userTag, groupName }) {
    const now = new Date();
    const tanggal = now.toLocaleDateString('id-ID', {
        timeZone: 'Asia/Jakarta',
        weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
    });
    return template.replace(/@user/g, userTag)
        .replace(/@group/g, groupName)
        .replace(/@tanggal/g, tanggal);
}

// ================= GLOBAL =================
let groupCache = []

global.sentToday = {
    subuh: false,
    dzuhur: false,
    ashar: false,
    maghrib: false,
    isya: false,
    morning: false,
    night: false,
    hadith: false
}
let prayerTimes = {}
let prayerTimesDate = ""
let lastPrayerFetchAttemptAt = 0
let qrGlobal = ""; // simpan QR terbaru
let mainPairingCode = "";
let mainPairingPhone = "";
let mainPairingAt = 0;
let lastDisconnectReason = "";
let cachedBaileysVersion = null;
let broadcastQueue = []
let isBroadcasting = false
setMainBotPhoneResolver(() => [sock?.user?.id, mainPairingPhone].filter(Boolean));

function getJakartaNow() {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Jakarta",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false
    }).formatToParts(new Date())
    const map = Object.fromEntries(parts.map(p => [p.type, p.value]))
    return {
        dateStr: `${map.year}-${map.month}-${map.day}`,
        hour: Number(map.hour) % 24,
        minute: Number(map.minute)
    }
}

let shuffledHadith = []
let hadithIndex = 0

function shuffleHadith() {

    shuffledHadith = [...hadithList]

    for (let i = shuffledHadith.length - 1; i > 0; i--) {

        const j = Math.floor(Math.random() * (i + 1))

            ;[shuffledHadith[i], shuffledHadith[j]] = [shuffledHadith[j], shuffledHadith[i]]

    }

    hadithIndex = 0
}

function getNextHadith() {

    if (shuffledHadith.length === 0 || hadithIndex >= shuffledHadith.length) {
        shuffleHadith()
    }

    const hadith = shuffledHadith[hadithIndex]

    hadithIndex++

    return hadith
}
let stopBroadcastFlag = false;

function addBroadcast(text, targetGroupIds = null) {
    stopBroadcastFlag = false;
    const targets = Array.isArray(targetGroupIds) && targetGroupIds.length > 0
        ? targetGroupIds
        : (groupCache.length > 0
            ? groupCache
            : (() => {
                try {
                    const gl = JSON.parse(fs.readFileSync("./group_list.json", "utf8"));
                    return Array.isArray(gl) ? gl.map(g => g.id) : [];
                } catch { return []; }
            })());

    const validTargets = targets.filter(gid => typeof gid === "string" && gid.endsWith("@g.us"));
    for (const gid of validTargets) {
        broadcastQueue.push({ gid, text });
    }
    try {
        fs.writeFileSync("./broadcast_progress.json", JSON.stringify({
            sent: 0,
            total: broadcastQueue.length,
            running: broadcastQueue.length > 0
        }));
    } catch {}

    processBroadcastQueue()
}

async function processBroadcastQueue() {

    if (isBroadcasting) return
    isBroadcasting = true

    const initialTotal = broadcastQueue.length;
    let sentCount = 0;

    while (broadcastQueue.length > 0) {
        if (stopBroadcastFlag) {
            broadcastQueue = [];
            break;
        }

        const job = broadcastQueue.shift()

        try {

            if (!sock || !sock.user) {
                isBroadcasting = false;
                return;
            }

            await sock.sendMessage(job.gid, { text: job.text })
            sentCount++;
            try {
                fs.writeFileSync("./broadcast_progress.json", JSON.stringify({
                    sent: sentCount,
                    total: initialTotal,
                    running: broadcastQueue.length > 0 && !stopBroadcastFlag
                }));
            } catch {}

            console.log("📤 Broadcast:", job.gid)

        } catch (err) {

            console.log("❌ Gagal kirim:", job.gid)

        }

        await delay(2500) // delay aman WA
    }

    try {
        fs.writeFileSync("./broadcast_progress.json", JSON.stringify({
            sent: sentCount,
            total: initialTotal,
            running: false
        }));
    } catch {}

    isBroadcasting = false
}

async function updatePrayerTimes(force = false) {
    const { dateStr: today } = getJakartaNow()
    const nowMs = Date.now()
    if (!force && prayerTimesDate === today && prayerTimes?.subuh) return
    if (!force && nowMs - lastPrayerFetchAttemptAt < 5 * 60 * 1000) return
    lastPrayerFetchAttemptAt = nowMs

    try {
        const res = await fetch(`https://api.myquran.com/v2/sholat/jadwal/1301/${today}`, {
            signal: AbortSignal.timeout(8000)
        })
        const jkt = await res.json()
        const jadwal = jkt?.data?.jadwal
        if (!jadwal?.subuh || !jadwal?.dzuhur || !jadwal?.ashar || !jadwal?.maghrib || !jadwal?.isya) {
            throw new Error("Respons jadwal Jakarta tidak lengkap")
        }

        prayerTimes = jadwal
        prayerTimesDate = today

        console.log(`🕌 Jadwal adzan Jakarta (${jadwal.tanggal || today}): Subuh ${jadwal.subuh} | Dzuhur ${jadwal.dzuhur} | Ashar ${jadwal.ashar} | Maghrib ${jadwal.maghrib} | Isya ${jadwal.isya}`)
    } catch (err) {
        console.log("❌ Gagal ambil jadwal adzan Jakarta:", err.message)
    }
}
function matchTime(hour, minute, timeStr) {

    if (!timeStr) return false

    const [h, m] = timeStr.split(":").map(Number)

    return hour === h && minute === m
}
async function broadcastAdzan(text) {
    if (!sock || !sock.user || !global.BOT_ACTIVE) return

    const cfg = getGroupConfig()
    const targetGroups = groupCache.filter(gid => gid.endsWith("@g.us") && cfg[gid]?.adzan === true)
    if (!targetGroups.length) {
        console.log("ℹ️ Adzan dilewati: belum ada grup yang mengaktifkan adzan.")
        return
    }

    const audio = fs.readFileSync("./media/azan1.mp3")

    for (let i = 0; i < targetGroups.length; i++) {
        const gid = targetGroups[i];
        if (!sock || !sock.user || !global.BOT_ACTIVE) break;
        try {
            console.log("📢 kirim adzan ke:", gid)

            await sock.sendMessage(gid, {
                audio: audio,
                mimetype: "audio/mpeg"
            })

            await sock.sendMessage(gid, {
                text: text
            })
        } catch (err) {
            console.log("❌ gagal kirim:", gid, err.message)
        }
        if (i < targetGroups.length - 1) await delay(2500);
    }
}
async function broadcastHadith() {

    const hadith = getNextHadith()

    const message = `📜 *Hadits Hari Ini*

${hadith}

✨ Semoga menjadi pengingat dan membawa keberkahan bagi kita semua.

🤲 Selamat menjalani aktivitas hari ini.
`

    const gids = groupCache.filter(gid => gid && gid.endsWith("@g.us"))
    for (let i = 0; i < gids.length; i++) {
        const gid = gids[i]
        if (!sock || !sock.user || !global.BOT_ACTIVE) break
        try {
            await sock.sendMessage(gid, {
                text: message
            })
        } catch {}
        if (i < gids.length - 1) await delay(2500)
    }
}

// ================= FUNCTION =================
let lastGroupFetch = 0

// ======================
// GLOBAL BOT
// ======================

let schedulerStarted = false
let lastResetTime = 0; // simpan waktu terakhir reset

setInterval(async () => {
    if (!sock || !sock.user) return;

    const now = Date.now();

    const INTERVAL_14_HARI = 14 * 24 * 60 * 60 * 1000; // ✅ 14 hari

    const RESET_FILE = './database/lastreset.json';
    const CHAT_COUNT_PATH = './database/chatcount.json';

    // load waktu reset terakhir
    if (fs.existsSync(RESET_FILE)) {
        const data = JSON.parse(fs.readFileSync(RESET_FILE));
        lastResetTime = data.lastReset || 0;
    } else {
        // kalau belum ada file, buat
        fs.writeFileSync(RESET_FILE, JSON.stringify({
            lastReset: now
        }, null, 2));
        return;
    }

    // cek apakah sudah 14 hari
    if (now - lastResetTime >= INTERVAL_14_HARI) {

        console.log("🧹 Reset 14 hari dimulai...");

        let chatCount = {};
        if (fs.existsSync(CHAT_COUNT_PATH)) {
            chatCount = JSON.parse(fs.readFileSync(CHAT_COUNT_PATH));
        }

        // 🔥 kirim top user ke semua grup
        for (const groupId in chatCount) {
            const users = chatCount[groupId];

            const sorted = Object.entries(users)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 3);

            let text = `╭──📊 *RESET 14 HARIAN* ──⬣
│ Statistik pesan telah direset!
│
│ 🏆 Top Member 14 Hari:
`;

            if (sorted.length === 0) {
                text += `│ (Belum ada data)\n`;
            } else {
                sorted.forEach((u, i) => {
                    const medal = ['🥇', '🥈', '🥉'][i] || '🏅';
                    text += `│ ${medal} @${u[0].split('@')[0]} (${u[1]} pesan)\n`;
                });
            }

            text += `╰─────────────⬣`;

            try {
                await sock.sendMessage(groupId, {
                    text,
                    mentions: sorted.map(u => u[0])
                });
            } catch (err) {
                console.log("❌ Gagal kirim ke:", groupId);
            }
        }

        // 🧹 reset data
        fs.writeFileSync(CHAT_COUNT_PATH, JSON.stringify({}, null, 2));

        // simpan waktu reset baru
        fs.writeFileSync(RESET_FILE, JSON.stringify({
            lastReset: now
        }, null, 2));

        console.log("✅ Reset 14 hari selesai");
    }

}, 60000);
// ======================
// UPDATE GROUP CACHE SAFE
// ======================
let isFetchingGroups = false
let groupRetryTimer = null
let groupBackoffMs = 15 * 60 * 1000
const GROUP_FETCH_COOLDOWN_MS = 30 * 60 * 1000
const GROUP_BACKOFF_MAX_MS = 60 * 60 * 1000
const GROUP_COOLDOWN_FILE = "./tmp/group_fetch_cooldown.json"

function loadGroupCacheFromDisk() {
    try {
        if (fs.existsSync("./group_list.json")) {
            const list = JSON.parse(fs.readFileSync("./group_list.json", "utf8"))
            if (Array.isArray(list) && list.length > 0 && groupCache.length === 0) {
                groupCache = list.map(g => g.id).filter(Boolean)
            }
        }
    } catch {}
    try {
        if (fs.existsSync(GROUP_COOLDOWN_FILE)) {
            const state = JSON.parse(fs.readFileSync(GROUP_COOLDOWN_FILE, "utf8"))
            if (typeof state?.nextAllowedAt === "number") {
                return state.nextAllowedAt
            }
        }
    } catch {}
    return 0
}

function saveGroupCooldown(nextAllowedAt) {
    try {
        fs.mkdirSync("./tmp", { recursive: true })
        fs.writeFileSync(GROUP_COOLDOWN_FILE, JSON.stringify({ nextAllowedAt }))
    } catch {}
}

let nextGroupFetchAllowedAt = loadGroupCacheFromDisk()

async function updateGroupCache(force = false) {
    if (!sock || !sock.user) return
    if (isFetchingGroups) return

    const now = Date.now()
    if (now < nextGroupFetchAllowedAt) {
        return
    }
    if (!force && now - lastGroupFetch < GROUP_FETCH_COOLDOWN_MS) {
        return
    }

    isFetchingGroups = true
    try {
        const groupsData = await sock.groupFetchAllParticipating()
        const groupIds = Object.keys(groupsData)

        groupCache = groupIds
        lastGroupFetch = Date.now()
        nextGroupFetchAllowedAt = lastGroupFetch + GROUP_FETCH_COOLDOWN_MS
        groupBackoffMs = 15 * 60 * 1000
        saveGroupCooldown(nextGroupFetchAllowedAt)
        if (groupRetryTimer) {
            clearTimeout(groupRetryTimer)
            groupRetryTimer = null
        }

        const groupList = []
        let userCount = 0
        for (const gid of groupIds) {
            const meta = groupsData[gid]
            if (!meta) continue
            try {
                if (Array.isArray(meta.participants)) rememberContactsBatch(meta.participants)
            } catch {}
            userCount += meta.participants?.length || 0
            groupList.push({
                id: gid,
                name: meta.subject,
                size: meta.participants?.length || 0
            })
        }

        fs.writeFileSync(STATS_FILE, JSON.stringify({
            groups: groupIds.length,
            users: userCount
        }, null, 2))
        fs.writeFileSync(GROUP_FILE, JSON.stringify(groupList, null, 2))

        console.log(`✅ Group list updated: ${groupIds.length} grup`)
    } catch (err) {
        const msg = err?.message || String(err)
        console.log("❌ Gagal update group cache:", msg)

        if (msg.includes("rate-overlimit")) {
            const waitMs = groupBackoffMs
            groupBackoffMs = Math.min(groupBackoffMs * 2, GROUP_BACKOFF_MAX_MS)
            lastGroupFetch = Date.now()
            nextGroupFetchAllowedAt = lastGroupFetch + waitMs
            saveGroupCooldown(nextGroupFetchAllowedAt)
            console.log(`⏳ Rate limit... tunggu ${Math.round(waitMs / 60000)} menit sebelum coba lagi`)
            if (groupRetryTimer) clearTimeout(groupRetryTimer)
            groupRetryTimer = setTimeout(() => {
                groupRetryTimer = null
                updateGroupCache(true)
            }, waitMs)
            if (typeof groupRetryTimer.unref === 'function') groupRetryTimer.unref()
        }
    } finally {
        isFetchingGroups = false
    }
}

async function checkPrayerTime(hour, minute) {

    const prayers = [
        { key: "subuh", name: "SUBUH" },
        { key: "dzuhur", name: "DZUHUR" },
        { key: "ashar", name: "ASHAR" },
        { key: "maghrib", name: "MAGHRIB" },
        { key: "isya", name: "ISYA" }
    ]

    for (const p of prayers) {
        if (global.sentToday[p.key]) continue

        const timeStr = prayerTimes?.[p.key]
        if (!matchTime(hour, minute, timeStr)) continue

        const finalMessage = `🕌 *Adzan ${p.name}* (${timeStr} WIB)

Alhamdulillah, waktu sholat *${p.name}* untuk wilayah *Jakarta (WIB)* sudah masuk.

Yuk sejenak tinggalkan aktivitas dan menunaikan sholat terlebih dahulu.

Semoga Allah menerima ibadah kita semua 🤲`

        console.log(`🕌 Adzan ${p.name} Jakarta (${timeStr} WIB)`)

        await broadcastAdzan(finalMessage)

        global.sentToday[p.key] = true

        break
    }
}
let schedulerInterval = null

function startScheduler() {

    if (schedulerInterval) {
        console.log("⚠️ Scheduler sudah berjalan")
        return
    }

    console.log("🕒 Scheduler started")
    updatePrayerTimes().catch(() => {})

    schedulerInterval = setInterval(async () => {

        const jkt = getJakartaNow()
        const nowWITA = new Date().toLocaleString("en-US", { timeZone: "Asia/Makassar" })
        const wita = new Date(nowWITA)

        const hourWIB = jkt.hour
        const minuteWIB = jkt.minute
        const hourWITA = wita.getHours()
        const minuteWITA = wita.getMinutes()

        console.log(`⏰ Jakarta/WIB ${String(hourWIB).padStart(2, "0")}:${String(minuteWIB).padStart(2, "0")} | Groups: ${groupCache.length}`)

        if (prayerTimesDate !== jkt.dateStr) {
            await updatePrayerTimes()
        }

        if (!groupCache.length) return

        try {

            // PAGI
            if (hourWIB === 8 && minuteWIB >= 5 && minuteWIB <= 10 && !global.sentToday.morning) {

                console.log("🌅 Mengirim pesan pagi...")

                addBroadcast(`☀️ *SELAMAT PAGI SEMUA!* ☀️

Bangun dengan senyum, tarik napas dalam, dan sambut hari dengan semangat baru! 🌿`)

                global.sentToday.morning = true
            }

            // MALAM
            if (hourWIB === 22 && minuteWIB === 2 && !global.sentToday.night) {

                console.log("🌙 Mengirim pesan malam...")

                addBroadcast(`🌙 *SELAMAT MALAM & ISTIRAHAT* 🌙

Hari ini sudah berakhir, saatnya recharge tubuh dan pikiran.`)

                global.sentToday.night = true
            }
            // HADITS HARIAN
            if (hourWITA === 5 && minuteWITA === 15 && !global.sentToday.hadith) {

                console.log("📜 Mengirim hadits harian...")

                await broadcastHadith()

                global.sentToday.hadith = true
            }
            await checkPrayerTime(hourWIB, minuteWIB)

        } catch (err) {

            console.log("Scheduler error:", err)

        }

        // reset harian (WIB)
        if (hourWIB === 0 && minuteWIB === 1) {

            global.sentToday = {
                subuh: false,
                dzuhur: false,
                ashar: false,
                maghrib: false,
                isya: false,
                morning: false,
                night: false,
                hadith: false
            }

            await updatePrayerTimes(true)

            console.log("🔄 Reset scheduler flag")
        }

    }, 60000)
}
setInterval(() => {

    const used = process.memoryUsage().heapUsed / 1024 / 1024

    if (used > 500) {
        console.log(`⚠️ Memory tinggi: ${used.toFixed(2)} MB`)
        global.gc?.()
    }
    global.sentToday
}, 300000)
// ======================
// Status siap
// ======================
let isReady = false;
setTimeout(() => {
    isReady = true;
    console.log("✅ Bot siap terima event peserta grup");
}, 10000);

// ======================
// Function kirim pesan aman
// ======================
async function safeSendMessage(sock, jid, message) {

    if (!global.BOT_ACTIVE) return;

    try {

        const cfg = getGroupConfig()

        if (
            jid.endsWith("@g.us") &&
            cfg[jid]?.allowImage === false &&
            message.systemImage
        ) {

            const text = message.caption || message.text || ""

            message = {
                text,
                mentions: message.mentions || []
            }

        }

        delete message.systemImage

        await sock.sendMessage(jid, message)

    } catch (err) {

        console.error("❌ Error kirim pesan:", err)

    }

}
// ======================
// Admin command queue
// ======================
const STATS_FILE = "./bot_stats.json"
const GROUP_FILE = "./group_list.json"
process.on("uncaughtException", err => {
    console.log("🔥 BOT CRASH:", err)
})

process.on("unhandledRejection", err => {
    console.log("🔥 PROMISE ERROR:", err)
})
setInterval(() => {
    if (!global.BOT_ACTIVE || !sock || !sock.user) return
    updateGroupCache()
}, 10 * 60 * 1000)


const app = express();
const PORT = process.env.PORT || 3000;
app.set("trust proxy", 1);

function extractHostnameSafe(rawUrl) {
    const str = String(rawUrl || "").trim();
    if (!str) return "";
    try {
        const parsed = new URL(/^https?:\/\//i.test(str) ? str : `https://${str}`);
        return parsed.hostname.toLowerCase();
    } catch {
        return "";
    }
}

const PUBLIC_USER_DASH_URL = String(process.env.PUBLIC_DASHBOARD_URL || "").trim().replace(/\/+$/, "");
const PUBLIC_OWNER_DASH_URL = String(process.env.OWNER_DASHBOARD_URL || "").trim().replace(/\/+$/, "");
const PUBLIC_LANDING_URL = String(process.env.LANDING_URL || "").trim().replace(/\/+$/, "");
const USER_DASH_HOST = extractHostnameSafe(PUBLIC_USER_DASH_URL);
const OWNER_DASH_HOST = extractHostnameSafe(PUBLIC_OWNER_DASH_URL);
const LANDING_HOST = extractHostnameSafe(PUBLIC_LANDING_URL);

function getRequestHost(req) {
    const rawHost = String(req.headers["x-forwarded-host"] || req.headers.host || req.hostname || "");
    return rawHost.split(",")[0].split(":")[0].trim().toLowerCase();
}

function getRequestProto(req) {
    const rawProto = String(req.headers["x-forwarded-proto"] || req.protocol || "https");
    return rawProto.split(",")[0].trim().toLowerCase() === "http" ? "http" : "https";
}

function getDomainRole(req) {
    const reqHost = getRequestHost(req);
    if (!reqHost) return "default";
    if (USER_DASH_HOST && reqHost === USER_DASH_HOST && USER_DASH_HOST !== OWNER_DASH_HOST && USER_DASH_HOST !== LANDING_HOST) {
        return "user";
    }
    if (OWNER_DASH_HOST && reqHost === OWNER_DASH_HOST && OWNER_DASH_HOST !== LANDING_HOST) {
        return "owner";
    }
    if (LANDING_HOST && reqHost === LANDING_HOST) {
        return "landing";
    }
    if (/^usermrabot\./i.test(reqHost)) return "user";
    if (/^ownermrabot\./i.test(reqHost)) return "owner";
    if (/^mrabot\./i.test(reqHost)) return "landing";
    return "default";
}

function isUserDomainRequest(req) {
    return getDomainRole(req) === "user";
}

function isOwnerDomainRequest(req) {
    return getDomainRole(req) === "owner";
}

function resolvePortalUrls(req) {
    const reqHost = getRequestHost(req);
    const reqProto = getRequestProto(req);
    const subMatch = reqHost.match(/^(?:usermrabot|ownermrabot|mrabot)\.(.+)$/i);
    const baseDomain = subMatch ? subMatch[1] : "";

    const landingUrl = PUBLIC_LANDING_URL || (baseDomain ? `${reqProto}://mrabot.${baseDomain}` : "/");
    const userDashboardUrl = PUBLIC_USER_DASH_URL
        ? ((PUBLIC_OWNER_DASH_URL && PUBLIC_OWNER_DASH_URL.toLowerCase() === PUBLIC_USER_DASH_URL.toLowerCase())
            ? `${PUBLIC_USER_DASH_URL}/user`
            : PUBLIC_USER_DASH_URL)
        : (baseDomain ? `${reqProto}://usermrabot.${baseDomain}` : "/user");
    const ownerDashboardUrl = PUBLIC_OWNER_DASH_URL || (baseDomain ? `${reqProto}://ownermrabot.${baseDomain}` : "/owner");

    return { landingUrl, userDashboardUrl, ownerDashboardUrl, reqHost, role: getDomainRole(req) };
}

app.use(express.json({ limit: '6mb' }));
// Prevent direct static access to index.html on the dedicated user or landing domains
app.use((req, res, next) => {
    const role = getDomainRole(req);
    if (role === "user" && (req.path === "/index.html" || req.path === "/owner" || req.path === "/console" || req.path === "/qr" || req.path === "/get-qr")) {
        const userHtml = path.resolve("public", "user.html");
        if ((req.path === "/index.html" || req.path === "/owner" || req.path === "/console") && fs.existsSync(userHtml)) {
            return res.sendFile(userHtml);
        }
        return res.status(403).send("Halaman ini hanya tersedia untuk Owner.");
    }
    if (role === "landing" && req.path === "/index.html") {
        const { ownerDashboardUrl } = resolvePortalUrls(req);
        if (/^https?:\/\//i.test(ownerDashboardUrl)) {
            return res.redirect(302, ownerDashboardUrl);
        }
    }
    return next();
});
app.use(express.static(path.resolve("public"), { index: false }));

const BOT_COMMANDS_CATALOG = [
    { cmd: ".menu", cat: "Utama", desc: "Menampilkan menu interaktif dengan tombol cepat & sapaan VN" },
    { cmd: ".allmenu", cat: "Utama", desc: "Menampilkan daftar lengkap seluruh fitur bot" },
    { cmd: ".tutorial", cat: "Utama", desc: "Panduan lengkap penggunaan perintah bot" },
    { cmd: ".owner", cat: "Utama", desc: "Informasi & kontak developer MR.A Dev" },
    { cmd: "!adminmenu", cat: "Admin Grup", desc: "Daftar perintah khusus admin grup" },
    { cmd: "stevia / .stevia <pesan>", cat: "AI & Suara", desc: "Ngobrol dengan Stevia AI lokal (sapa username, anti-spam 4x VN marah 10 variasi)" },
    { cmd: "maaf stevia / sori", cat: "AI & Suara", desc: "Minta maaf setelah dimarahin spam untuk meluluhkan Stevia & mereset timer marahnya" },
    { cmd: "stevia vn <pesan>", cat: "AI & Suara", desc: "Minta Stevia balas langsung pakai voice note dengan emosi adaptif (manja, semangat, ngantuk malam)" },
    { cmd: "stevia status / reset", cat: "AI & Suara", desc: "Cek model Ollama aktif, TTS/STT, pengingat, atau reset riwayat obrolan" },
    { cmd: "stevia auto / nimbrung on|off", cat: "AI & Suara", desc: "Atur auto-balas dan nimbrung otomatis Stevia di chat atau grup" },
    { cmd: "stevia ekspresi / sapaan on|off", cat: "AI & Suara", desc: "Aktif/nonaktifkan reaksi emoji + stiker ekspresif serta sapaan pagi/malam di chat pribadi" },
    { cmd: "stevia mode auto|auto 1:2|chat|vn", cat: "AI & Suara", desc: "Pilih mode balasan: Auto (1 VN : 4 Chat), Auto (1 VN : 2 Chat), selalu Chat, atau selalu VN" },
    { cmd: "Auto-Tolak Call & Video Call", cat: "Proteksi", desc: "Tolak telepon/VC otomatis, kirim VN alasan, ancaman di ke-4x, dan auto-blokir nomor di ke-5x berturut-turut (bisa dibuka dari dashboard)" },
    { cmd: "stevia gaya <santai|kalem|ceria|serius|humoris>", cat: "AI & Suara", desc: "Ubah gaya bicara Stevia di chat aktif" },
    { cmd: "stevia speaker <0-9> / speed <0.5-2.0>", cat: "AI & Suara", desc: "Atur preset suara dan kecepatan voice note Stevia" },
    { cmd: "stevia inget <info> / memori", cat: "AI & Suara", desc: "Simpan, lihat, atau hapus memori permanen tentang user" },
    { cmd: "stevia tag <nama> / ilmu", cat: "AI & Suara", desc: "Panggil/tag member (jika belum kenal bisa diajari via @tag atau 'ini <nama>') dan pelajari istilah/kalimat baru otomatis" },
    { cmd: "stevia ingetin <waktu/jadwal> <pesan>", cat: "AI & Suara", desc: "Pasang pengingat sekali jalan atau rutin harian/kerja (cth: tiap jam 8 pagi ingetin kerja)" },
    { cmd: "stevia catat todo <tugas> / todo", cat: "AI & Suara", desc: "Catat, cek, tandai selesai, atau hapus daftar tugas pribadi (To-Do)" },
    { cmd: "stevia downloadin <link>", cat: "AI & Suara", desc: "Download media dari link di chat atau reply pesan berisi link" },
    { cmd: "stevia cariin buku / artikel <judul>", cat: "AI & Suara", desc: "Cari buku & artikel PDF gratis lalu reply angka untuk kirim dokumen" },
    { cmd: "stevia cariin film <judul>", cat: "AI & Suara", desc: "Cari informasi film, sinopsis, dan tautan streaming legal" },
    { cmd: "stevia puterin lagu <judul>", cat: "AI & Suara", desc: "Cari & putar lagu dengan filter ketat khusus musik/audio resmi" },
    { cmd: ".gam <kata kunci>", cat: "AI & Suara", desc: "Pencarian gambar gratis tanpa API key" },
    { cmd: ".cuaca <kota>", cat: "AI & Suara", desc: "Info cuaca real-time gratis (Open-Meteo)" },
    { cmd: ".vid <kata kunci>", cat: "AI & Suara", desc: "Pencarian & unduh video YouTube tanpa API key (reply angka)" },
    { cmd: "!lirik <judul lagu>", cat: "AI & Suara", desc: "Cari lirik lagu gratis (LRCLIB) dengan cache" },
    { cmd: ".stkr", cat: "Stiker", desc: "Ubah gambar atau reply foto menjadi stiker" },
    { cmd: ".strss <teks> / .strssvid", cat: "Stiker", desc: "Stiker teks & emoji Strss klasik (opsional --hijau, --hitam, --anim)" },
    { cmd: ".strsscute <teks> / .strsscutevid", cat: "Stiker", desc: "Stiker teks hias pastel lucu dengan ornamen ikut teks & warna random" },
    { cmd: ".strssbadas <teks> / .strssbadasvid", cat: "Stiker", desc: "Stiker teks gelap badas dengan ornamen ikut teks & warna random (--merah/--gold/--cyber/--toxic)" },
    { cmd: ".stmm <atas>|<bawah>", cat: "Stiker", desc: "Buat stiker meme dari gambar" },
    { cmd: ".stnim", cat: "Stiker", desc: "Buat stiker animasi dari video/GIF" },
    { cmd: ".rstkr <pack>|<author>", cat: "Stiker", desc: "Ubah metadata pack & author stiker" },
    { cmd: ".stkaudio <teks / reply video/audio>", cat: "Stiker", desc: "Buat Stiker Bersuara asli WA (ikon speaker) · Stevia" },
    { cmd: ".stkmusik <judul lagu / reply media>", cat: "Stiker", desc: "Buat Stiker Musik langsung dari lagu YouTube · Stevia" },
    { cmd: ".rstaudio <nama sound>", cat: "Stiker", desc: "Gabungkan stiker/gambar dengan sound meme Indonesia dari berbagai website" },
    { cmd: ".qc <teks / reply>", cat: "Stiker", desc: "Buat stiker gelembung Quote Chat WA dengan foto profil" },
    { cmd: ".toimg", cat: "Stiker", desc: "Ubah stiker kembali menjadi gambar PNG" },
    { cmd: ".qr <link/teks>", cat: "AI & Suara", desc: "Buat gambar QR Code instan siap pindai" },
    { cmd: ".foto / .hd / .hdr", cat: "Foto & Edit", desc: "Studio Foto: tingkatkan resolusi HD & jernihkan foto buram 2x–3x" },
    { cmd: ".toanime / .to3d / .editfoto <style>", cat: "Foto & Edit", desc: "Edit foto AI: Anime Jepang, 3D Pixar, Manhwa, Komik, Ghibli, Shinkai, Sketsa Pensil & lainnya" },
    { cmd: ".polaroid / .kolase / .hapusbg", cat: "Foto & Edit", desc: "Bingkai Polaroid, kolase multi-foto, dan hapus background jadi PNG transparan" },
    { cmd: ".crop / .bulat / .rotate / .flip / .blur", cat: "Foto & Edit", desc: "Potong rasio / bulat, putar, balik mirror, atau sensor blur foto" },
    { cmd: ".kompres / .resize / .wm / .infofoto", cat: "Foto & Edit", desc: "Kompres target KB, ubah dimensi piksel, tambah watermark & cek palet warna dominan" },
    { cmd: ".menfess <nomor> | <pesan>", cat: "Bucin", desc: "Kirim pesan anonim lewat PM dan dukung balas rahasia dua arah" },
    { cmd: ".media <url>", cat: "Downloader", desc: "Unduh media TikTok, YouTube, Instagram, Facebook, dll" },
    { cmd: ".play <judul/penyanyi>", cat: "Downloader", desc: "Cari lagu YouTube (filter khusus musik, bebas podcast/vlog) lalu reply angka" },
    { cmd: "!apk <nama aplikasi>", cat: "Downloader", desc: "Unduh file APK Android" },
    { cmd: "!daftar <Nama> | <Umur>", cat: "Profil & Saldo", desc: "Daftar akun bot & bonus saldo Rp 500.000" },
    { cmd: ".profil", cat: "Profil & Saldo", desc: "Tampilkan kartu profil visual (Level, Saldo, Limit, XP)" },
    { cmd: "!daily", cat: "Profil & Saldo", desc: "Klaim saldo harian beruntun (streak) hingga bonus besar" },
    { cmd: ".kerja", cat: "Profil & Saldo", desc: "Kerja shift harian berhadiah saldo, XP & bonus peliharaan" },
    { cmd: ".pet [adopsi|makan|main]", cat: "Profil & Saldo", desc: "Adopsi & rawat peliharaan virtual untuk bonus gaji dan hadiah" },
    { cmd: "!misi / !misi klaim", cat: "Profil & Saldo", desc: "Selesaikan misi harian & klaim hadiah tambahan" },
    { cmd: "!top [saldo|xp|streak|ikan|pasangan]", cat: "Profil & Saldo", desc: "Leaderboard visual PNG member & pasangan terbaik" },
    { cmd: "!toko / !beli <no>", cat: "Profil & Saldo", desc: "Beli tema & stiker eksklusif untuk Studio Profil Card" },
    { cmd: "!gacha [sultan] [jumlah]", cat: "Profil & Saldo", desc: "Buka kotak kejutan berhadiah saldo, XP, limit, ikan & item" },
    { cmd: "!tfsaldo @user <jumlah>", cat: "Profil & Saldo", desc: "Transfer saldo ke user lain (mendukung 50k, 100rb, 1jt)" },
    { cmd: "!lmclaim", cat: "Profil & Saldo", desc: "Klaim +10 limit media harian" },
    { cmd: "!tflimit @user <jumlah>", cat: "Profil & Saldo", desc: "Transfer limit media ke pengguna lain" },
    { cmd: "!comblang", cat: "Bucin", desc: "Cari pasangan acak sesama anggota grup" },
    { cmd: "!pacaran yuk @user", cat: "Bucin", desc: "Ajak pengguna lain berpasangan di bot" },
    { cmd: "!pasangan", cat: "Bucin", desc: "Lihat Couple Card PNG, hari bersama & level cinta" },
    { cmd: "!kado [nama]", cat: "Bucin", desc: "Kirim hadiah ke pasangan untuk menaikkan level cinta" },
    { cmd: "!anniv", cat: "Bucin", desc: "Cek milestone & klaim bonus anniversary pasangan" },
    { cmd: "!putus yuk @user", cat: "Bucin", desc: "Akhiri status berpasangan" },
    { cmd: ".tebakbendera", cat: "Game", desc: "Kuis tebak bendera negara 5 ronde berhadiah saldo + papan skor" },
    { cmd: ".math [mudah|sedang|sulit]", cat: "Game", desc: "Kuis hitung cepat berhadiah saldo & XP + papan skor" },
    { cmd: ".skorkuis", cat: "Game", desc: "Lihat papan skor otomatis kuis grup dan global" },
    { cmd: "!tebaklagu", cat: "Game", desc: "Tebak judul lagu dari cuplikan audio" },
    { cmd: "!tebakgambar", cat: "Game", desc: "Tebak objek dari gambar" },
    { cmd: "!susunkata", cat: "Game", desc: "Susun kata acak 10 ronde berhadiah saldo" },
    { cmd: "!mancing", cat: "Game", desc: "Memancing ikan umum hingga mitik ke tas & akuarium" },
    { cmd: "!tokopancing / !upgradejoran / !beliumpan", cat: "Game", desc: "Upgrade joran & beli umpan untuk peluang ikan langka" },
    { cmd: "!tas / !akuarium / !jualikan", cat: "Game", desc: "Kelola koleksi ikan di tas, akuarium, atau jual jadi saldo" },
    { cmd: "!rob @user / !duel @user <taruhan>", cat: "Game", desc: "Aksi rampok berhadiah atau tantang duel taruhan saldo" },
    { cmd: "!slot / !bom / !kocok", cat: "Game", desc: "Permainan mini game cepat berhadiah saldo" },
    { cmd: "!fam100", cat: "Game", desc: "Kuis Family 100 grup" },
    { cmd: "!truth / !dare", cat: "Game", desc: "Kartu pertanyaan jujur atau tantangan" },
    { cmd: "!tagall [pesan]", cat: "Admin Grup", desc: "Mention seluruh anggota grup (maks 5x/hari)" },
    { cmd: "!hidetag [pesan]", cat: "Admin Grup", desc: "Kirim pengumuman tag tersembunyi" },
    { cmd: "!antilink on/off", cat: "Admin Grup", desc: "Blokir & peringatkan tautan tanpa izin" },
    { cmd: "!antistatus on/off", cat: "Admin Grup", desc: "Hapus tag status WhatsApp grup" },
    { cmd: "!badword on/off", cat: "Admin Grup", desc: "Filter kata kasar otomatis" },
    { cmd: "!antibot on/off", cat: "Admin Grup", desc: "Deteksi dan blokir bot lain di grup" },
    { cmd: "!notif on/off", cat: "Admin Grup", desc: "Kartu selamat datang & perpisahan member" },
    { cmd: "!gruppic on/off", cat: "Admin Grup", desc: "Izinkan/nonaktifkan gambar sistem di grup" },
    { cmd: "!clg / !opg", cat: "Admin Grup", desc: "Tutup atau buka izin kirim pesan grup" },
    { cmd: "!kick @user", cat: "Admin Grup", desc: "Keluarkan anggota dari grup" },
    { cmd: "!setqc <HH:MM>|<judul>|<isi>", cat: "Admin Grup", desc: "Jadwalkan pesan pengingat otomatis" },
    { cmd: "!autoclose / !autoopen <HH:MM>", cat: "Admin Grup", desc: "Jadwal kunci & buka grup otomatis harian (WIB)" },
    { cmd: "!antispam / !antiforward on|off", cat: "Admin Grup", desc: "Hapus spam beruntun & pesan forward/promosi otomatis" },
    { cmd: "!warn / !unwarn / !cekwarn", cat: "Admin Grup", desc: "Sistem peringatan pelanggar grup (3x warn otomatis kick)" },
    { cmd: "!verifikasi / !shield on|off", cat: "Admin Grup", desc: "Verifikasi soal pertambahan/perkalian simpel (5 menit) khusus suspek bot/tukang rusuh + Anti-Bot Shield" },
    { cmd: "!setrules / !rules / !setcatatan / !catatan", cat: "Admin Grup", desc: "Aturan & catatan resmi grup yang otomatis dipahami Stevia" },
    { cmd: "!lapor / !tagadmin", cat: "Admin Grup", desc: "Laporkan pesan atau panggil semua admin grup otomatis" },
    { cmd: ".jadibot <nomor>", cat: "Multi-Bot", desc: "Daftar & terima kode pairing WhatsApp + PIN dashboard user (khusus chat pribadi)" },
    { cmd: ".jadibotqr <nomor>", cat: "Multi-Bot", desc: "Daftar bot baru lalu tautkan lewat QR di dashboard /user" },
    { cmd: ".statusbot", cat: "Multi-Bot", desc: "Cek status koneksi & fitur aktif bot milikmu" },
    { cmd: ".resetpinbot", cat: "Multi-Bot", desc: "Buat PIN baru untuk masuk ke dashboard user (/user)" },
    { cmd: ".stopbot / .delbot", cat: "Multi-Bot", desc: "Hentikan sementara atau hapus bot milikmu dari server" }
];

function readJsonSafe(filePath, fallback) {
    try {
        if (fs.existsSync(filePath)) {
            return JSON.parse(fs.readFileSync(filePath, "utf8"));
        }
    } catch {}
    return fallback;
}

function readLogsSafe(limit = 50) {
    try {
        if (!fs.existsSync("./bot.log")) return [];
        const raw = fs.readFileSync("./bot.log", "utf8");
        return raw.split(/\r?\n/).filter(Boolean).slice(-limit);
    } catch {
        return [];
    }
}

// ======================
// HEALTH CHECK RENDER
// ======================
app.get("/health", (req, res) => {
    res.status(200).json({
        status: "OK",
        service: "Stevia",
        api: "ONLINE",
        uptime: process.uptime(),
        whatsapp: sock?.user ? "CONNECTED" : "DISCONNECTED"
    });
});

// ROOT ROUTE (HOST-AWARE: usermrabot -> user.html, ownermrabot -> index.html, mrabot/default -> landing.html)
app.get("/", (req, res) => {
    const role = getDomainRole(req);
    if (role === "user") {
        const userHtml = path.resolve("public", "user.html");
        if (fs.existsSync(userHtml)) {
            return res.sendFile(userHtml);
        }
        return res.status(404).send("Halaman dashboard user belum tersedia.");
    }
    if (role === "owner") {
        const ownerHtml = path.resolve("public", "index.html");
        if (fs.existsSync(ownerHtml)) {
            return res.sendFile(ownerHtml);
        }
        return res.status(404).send("Halaman Console Owner belum tersedia.");
    }
    const landingPath = path.resolve("public", "landing.html");
    if (fs.existsSync(landingPath)) {
        return res.sendFile(landingPath);
    }
    const fallbackIndex = path.resolve("public", "index.html");
    if (fs.existsSync(fallbackIndex)) {
        return res.sendFile(fallbackIndex);
    }
    res.send("✅ Stevia API RUNNING 🚀");
});

// DEDICATED OWNER CONSOLE (redirects to ownermrabot on dedicated landing host, serves directly on owner/default)
app.get(["/owner", "/console"], (req, res) => {
    const role = getDomainRole(req);
    if (role === "user") {
        const userHtml = path.resolve("public", "user.html");
        if (fs.existsSync(userHtml)) {
            return res.sendFile(userHtml);
        }
        return res.status(403).send("Halaman ini hanya tersedia untuk Owner.");
    }
    if (role === "landing") {
        const { ownerDashboardUrl } = resolvePortalUrls(req);
        if (/^https?:\/\//i.test(ownerDashboardUrl) && extractHostnameSafe(ownerDashboardUrl) !== getRequestHost(req)) {
            return res.redirect(302, ownerDashboardUrl);
        }
    }
    const htmlPath = path.resolve("public", "index.html");
    if (fs.existsSync(htmlPath)) {
        return res.sendFile(htmlPath);
    }
    res.status(404).send("Halaman Console Owner belum tersedia.");
});

// DEDICATED USER DASHBOARD (redirects to usermrabot on dedicated landing/owner host, serves directly on user/default)
app.get("/user", (req, res) => {
    const role = getDomainRole(req);
    if (role === "landing" || role === "owner") {
        const { userDashboardUrl } = resolvePortalUrls(req);
        if (/^https?:\/\//i.test(userDashboardUrl) && extractHostnameSafe(userDashboardUrl) !== getRequestHost(req)) {
            return res.redirect(302, userDashboardUrl);
        }
    }
    const htmlPath = path.resolve("public", "user.html");
    if (fs.existsSync(htmlPath)) {
        return res.sendFile(htmlPath);
    }
    res.status(404).send("Halaman dashboard user belum tersedia.");
});

// PUBLIC STATS API FOR LANDING PAGE
app.get("/api/public/stats", async (req, res) => {
    try {
        const stats = readJsonSafe("./bot_stats.json", { groups: 0, users: 0 });
        const groups = readJsonSafe("./group_list.json", []);
        const userDB = getAllUserData();
        const registeredUsers = Object.values(userDB).filter((u) => isUserRegistered(u)).length;
        const multiSummary = getMultiBotSummary();
        const traffic = getTrafficStats24h();

        const totalGroups = Array.isArray(groups) && groups.length > 0 ? groups.length : (stats.groups || 0);
        const totalUsers = Array.isArray(groups) && groups.length > 0
            ? groups.reduce((acc, g) => acc + (Number(g.size) || 0), 0)
            : (stats.users || 0);

        const rawBotNum = sock?.user?.id ? String(sock.user.id).split(":")[0].replace(/\D/g, "") : "";
        const { landingUrl, userDashboardUrl, ownerDashboardUrl } = resolvePortalUrls(req);

        return res.json({
            ok: true,
            botName: "Stevia",
            botActive: Boolean(global.BOT_ACTIVE),
            whatsappConnected: Boolean(sock?.user),
            botNumber: rawBotNum || null,
            channelUrl: getSteviaChannelUrl(),
            uptimeSeconds: Math.floor(process.uptime()),
            totalGroups,
            totalUsers,
            registeredUsers,
            activeMultiBots: Number(multiSummary?.connected || 0),
            totalMultiBots: Number(multiSummary?.total || 0),
            commandCount: BOT_COMMANDS_CATALOG.length,
            introAudioReady: isWebIntroAudioCached() || isF5TtsReady(),
            introAudioCached: isWebIntroAudioCached(),
            f5Ready: isF5TtsReady(),
            landingUrl,
            userDashboardUrl,
            ownerDashboardUrl,
            traffic
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: "Gagal memuat statistik publik." });
    }
});

// PUBLIC STEVIA INTRO AUDIO (F5-TTS PERMANEN)
app.get("/api/public/intro-audio", async (req, res) => {
    try {
        const result = await getOrCreateWebIntroAudio({ priority: "high" });
        res.setHeader("Content-Type", result.mimetype || "audio/mpeg");
        res.setHeader("Cache-Control", "public, max-age=86400");
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("X-TTS-Engine", result.engine || "f5-tts-indo");
        return res.send(result.buffer);
    } catch (err) {
        const status = err?.statusCode || 503;
        return res.status(status).json({
            ok: false,
            error: err?.message || "Audio perkenalan F5-TTS Stevia sedang disiapkan oleh bot."
        });
    }
});

// PUBLIC VOICE SPEAKERS LIST (Speaker 0-9)
app.get("/api/public/voices", (req, res) => {
    const defaultSid = getDefaultSupertonicSid();
    const f5Ready = isF5TtsReady();
    const hasSupertonic = Boolean(findSupertonicModelDir());
    const voices = Object.entries(SUPERTONIC_SPEAKER_PRESETS).map(([id, label]) => {
        const sid = Number(id);
        const cached = isSpeakerPreviewCached(sid);
        const engineLabel = sid <= 4
            ? (f5Ready || cached ? "F5-TTS Stevia" : (hasSupertonic ? "Supertonic 3" : "F5-TTS Stevia"))
            : (hasSupertonic ? "Supertonic 3" : "Neural Pria");
        return {
            sid,
            label,
            gender: sid >= 5 ? "Pria" : "Wanita",
            engineLabel,
            cached,
            command: `stevia speaker ${sid}`,
            sampleText: SPEAKER_PREVIEW_SAMPLES[sid]?.sampleText || "",
            previewUrl: `/api/public/voices/${sid}/preview`,
            isDefault: sid === defaultSid
        };
    });
    return res.json({
        ok: true,
        defaultSid,
        f5Ready,
        introAudioReady: isWebIntroAudioCached() || f5Ready,
        introAudioUrl: "/api/public/intro-audio",
        introText: WEB_INTRO_TEXT,
        voices
    });
});

// PUBLIC VOICE PREVIEW AUDIO STREAM (Speaker 0-9)
app.get("/api/public/voices/:id/preview", async (req, res) => {
    const rawId = Number(req.params.id);
    if (!Number.isInteger(rawId) || rawId < 0 || rawId > 9) {
        return res.status(400).json({ ok: false, error: "Speaker ID harus antara 0 sampai 9." });
    }
    try {
        const result = await synthesizeSpeakerPreviewAudio(rawId, { priority: "high" });
        res.setHeader("Content-Type", result.mimetype || "audio/mpeg");
        res.setHeader("Cache-Control", "public, max-age=86400");
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("X-TTS-Engine", result.engine || "f5-tts-indo");
        return res.send(result.buffer);
    } catch (err) {
        console.warn(`⚠️ Gagal membuat preview speaker ${rawId}:`, err?.message || err);
        const status = err?.statusCode || 503;
        return res.status(status).json({
            ok: false,
            error: err?.message || "Preview audio F5-TTS sedang disiapkan."
        });
    }
});

// PUBLIC LIVE LEADERBOARD (Sanitized, no raw phone/JID exposed)
app.get("/api/public/leaderboard", (req, res) => {
    try {
        const category = normalizeLeaderboardCategory(String(req.query.category || "saldo"));
        const rawLimit = Number(req.query.limit || 8);
        const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(20, Math.round(rawLimit))) : 8;
        const userDB = getAllUserData();
        const lb = buildLeaderboardRows(userDB, category, { limit });
        const safeRows = (lb.rows || []).map((r) => ({
            rank: r.rank,
            name: r.name,
            sub: r.sub,
            valueText: r.valueText,
            badgeText: r.badgeText
        }));
        return res.json({
            ok: true,
            category: lb.category,
            title: lb.meta?.title || "LEADERBOARD",
            subtitle: lb.meta?.subtitle || "",
            unitLabel: lb.meta?.unitLabel || "",
            totalEntries: Number(lb.totalEntries || 0),
            rows: safeRows,
            updatedAt: Date.now()
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: "Gagal memuat leaderboard publik." });
    }
});

// ======================
// AUTH MIDDLEWARE
// ======================
function requireOwnerAuth(req, res, next) {
    if (isUserDomainRequest(req)) {
        return res.status(403).json({ ok: false, error: "Endpoint Owner tidak tersedia di domain User." });
    }
    const sess = verifySessionFromRequest(req);
    if (!sess || sess.role !== "owner") {
        return res.status(401).json({ ok: false, error: "Sesi owner tidak valid atau sudah berakhir. Silakan login ulang." });
    }
    req.ownerSession = sess;
    return next();
}

function requireUserAuth(req, res, next) {
    const sess = verifySessionFromRequest(req);
    if (!sess || sess.role !== "user" || !sess.botId) {
        return res.status(401).json({ ok: false, error: "Sesi user tidak valid atau sudah berakhir. Silakan login ulang." });
    }
    const record = getBotRecord(sess.botId);
    if (!record) {
        revokeSessionToken(sess.token);
        return res.status(401).json({ ok: false, error: "Bot tidak lagi terdaftar." });
    }
    const eff = getEffectiveFeatures(record);
    if (eff.allowUserDashboard === false) {
        return res.status(403).json({ ok: false, error: "Akses dashboard user untuk nomor ini sedang dinonaktifkan oleh Owner." });
    }
    req.userSession = sess;
    return next();
}

// ======================
// AUTH ROUTES (PUBLIC)
// ======================
app.get("/api/auth/status", (req, res) => {
    const sess = verifySessionFromRequest(req);
    const onUserDomain = isUserDomainRequest(req);
    const onOwnerDomain = isOwnerDomainRequest(req);
    const { landingUrl, userDashboardUrl, ownerDashboardUrl } = resolvePortalUrls(req);
    res.json({
        ok: true,
        isUserDomain: onUserDomain,
        isOwnerDomain: onOwnerDomain,
        landingUrl,
        userDashboardUrl,
        ownerDashboardUrl,
        owner: onUserDomain ? { envControlled: true, hasPassword: true, needsSetup: false } : getOwnerAuthStatus(),
        authenticated: Boolean(sess),
        role: sess?.role || null,
        botId: sess?.role === "user" ? sess.botId : null
    });
});

app.post("/api/auth/owner/setup", (req, res) => {
    if (isUserDomainRequest(req)) {
        return res.status(403).json({ ok: false, error: "Setup Owner hanya tersedia di domain dashboard Owner." });
    }
    const result = setupInitialOwnerPassword(req.body?.password);
    if (!result.ok) {
        return res.status(result.status || 400).json({ ok: false, error: result.error });
    }
    console.log("🔐 Password Owner dashboard berhasil dibuat untuk pertama kali.");
    return res.json({ ok: true, token: result.token, role: "owner" });
});

app.post("/api/auth/owner/login", (req, res) => {
    if (isUserDomainRequest(req)) {
        return res.status(403).json({ ok: false, error: "Login Owner hanya tersedia di domain dashboard Owner." });
    }
    const result = loginOwnerWithPassword(req.body?.password);
    if (!result.ok) {
        return res.status(result.status || 401).json({ ok: false, error: result.error });
    }
    return res.json({ ok: true, token: result.token, role: "owner" });
});

app.post("/api/auth/user/login", (req, res) => {
    const { phone, pin } = req.body || {};
    const verified = verifyUserCredentials(phone, pin);
    if (!verified) {
        return res.status(401).json({ ok: false, error: "Nomor WhatsApp atau PIN salah, atau akses dashboard user dinonaktifkan Owner." });
    }
    const token = createSessionToken({ role: "user", botId: verified.botId, phone: verified.phone });
    return res.json({
        ok: true,
        token,
        role: "user",
        botId: verified.botId,
        phone: verified.phone,
        displayName: verified.displayName
    });
});

app.post("/api/auth/logout", (req, res) => {
    revokeSessionToken(extractBearerToken(req));
    res.json({ ok: true });
});

// ======================
// USER DASHBOARD ROUTES (ISOLATED PER BOT)
// ======================
app.get("/api/user/me", requireUserAuth, async (req, res) => {
    try {
        const bot = await getSubBotDetail(req.userSession.botId, { includeQr: true, includeGroups: true });
        if (!bot) return res.status(404).json({ ok: false, error: "Bot tidak ditemukan." });
        return res.json({
            ok: true,
            bot,
            featureCatalog: MULTIBOT_FEATURE_CATALOG,
            voiceProfiles: Object.values(VOICE_PROFILE_PRESETS)
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal memuat data bot." });
    }
});

app.post("/api/user/bot/profile", requireUserAuth, (req, res) => {
    const { botName, voiceProfile, displayName } = req.body || {};
    const patch = {};
    if (botName !== undefined) {
        patch.botName = normalizeBotName(botName);
    }
    if (voiceProfile !== undefined) {
        patch.voiceProfile = normalizeVoiceProfile(voiceProfile);
    }
    if (displayName !== undefined) {
        patch.displayName = String(displayName || "").trim().slice(0, 60);
    }
    const result = updateSubBotProfile(req.userSession.botId, patch);
    if (!result.ok) {
        return res.status(404).json({ ok: false, error: result.error });
    }
    return res.json({ ok: true, bot: result.bot, voiceProfiles: Object.values(VOICE_PROFILE_PRESETS) });
});

// USER PROFILE CARD DESIGNER ROUTES
function buildProfileCardPreviewSampleData(isOwnerScope = false, botName = 'Stevia') {
    if (isOwnerScope) {
        return {
            name: 'Mr. A',
            umur: 24,
            saldo: 99e21,
            xp: 9999,
            Vidlimit: 999999,
            pasangan: ''
        };
    }
    return {
        name: `Pengguna ${botName || 'Stevia'}`,
        umur: 21,
        saldo: 1250000,
        xp: 185,
        Vidlimit: 42,
        pasangan: ''
    };
}

function cleanPhoneDigits(raw = "") {
    return String(raw || "")
        .replace(/@.*/, "")
        .replace(/:\d+$/, "")
        .replace(/\D/g, "");
}

function resolveStudioUserRecord(botId, dbOverride = null) {
    const botRecord = getBotRecord(botId);
    const digits = cleanPhoneDigits(botRecord?.phone || botRecord?.ownerJid || "");
    const db = dbOverride || getAllUserData();
    if (!digits) return { botRecord, db, userKey: null, userObj: null };

    if (db[digits]) return { botRecord, db, userKey: digits, userObj: db[digits] };
    for (const [k, v] of Object.entries(db)) {
        if (cleanPhoneDigits(k) === digits) {
            return { botRecord, db, userKey: k, userObj: v };
        }
        if (Array.isArray(v?.ids) && v.ids.some((id) => cleanPhoneDigits(id) === digits)) {
            return { botRecord, db, userKey: k, userObj: v };
        }
    }
    return { botRecord, db, userKey: null, userObj: null };
}

app.get("/api/user/profile-card", requireUserAuth, (req, res) => {
    try {
        const botId = req.userSession.botId;
        const { botRecord, userKey, userObj } = resolveStudioUserRecord(botId);
        const scopeKey = `bot:${botId}`;
        const design = getProfileCardDesign(scopeKey, { fallbackToDefaultUser: true });
        const customBgDataUrl = getProfileCardBgDataUrl(scopeKey, { fallbackToDefaultUser: true });
        const unlockedShopItems = getUserUnlockedShopItems(userObj);
        return res.json({
            ok: true,
            scope: scopeKey,
            botName: normalizeBotName(botRecord?.botName),
            design,
            customBgDataUrl,
            userRegistered: Boolean(userKey),
            userSaldo: userObj ? Math.max(0, Number(userObj.saldo) || 0) : 0,
            userDailyStreak: userObj ? Math.max(0, Number(userObj.dailyStreak) || 0) : 0,
            unlockedShopItems,
            shopCatalog: getShopCatalog(userObj),
            presets: PROFILE_CARD_BG_PRESETS.filter(p => !p.ownerOnly),
            fonts: PROFILE_CARD_FONT_OPTIONS,
            stickers: STICKER_CATALOG,
            stickerCategories: STICKER_CATEGORIES,
            maxStickers: MAX_STICKERS
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal memuat desain profil card." });
    }
});

app.post("/api/user/profile-card", requireUserAuth, (req, res) => {
    try {
        const botId = req.userSession.botId;
        const { userObj } = resolveStudioUserRecord(botId);
        const unlockedShopItems = getUserUnlockedShopItems(userObj);
        const scopeKey = `bot:${botId}`;
        const saved = saveProfileCardDesign(scopeKey, req.body?.design || req.body || {}, { unlockedShopItems });
        return res.json({ ok: true, scope: scopeKey, design: saved, unlockedShopItems });
    } catch (err) {
        return res.status(400).json({ ok: false, error: err?.message || "Gagal menyimpan desain profil card." });
    }
});

app.post("/api/user/profile-card/buy", requireUserAuth, (req, res) => {
    try {
        const botId = req.userSession.botId;
        const itemId = String(req.body?.itemId || "").trim();
        const { db, userKey } = resolveStudioUserRecord(botId);
        if (!userKey) {
            return res.status(400).json({
                ok: false,
                error: "Akun WhatsApp kamu belum terdaftar. Ketik !daftar Nama | Umur di WhatsApp dulu."
            });
        }
        const result = buyShopItem(db, userKey, itemId);
        if (!result.ok) {
            if (result.reason === "not_found") {
                return res.status(404).json({ ok: false, error: "Item tidak ditemukan di katalog toko." });
            }
            if (result.reason === "already_owned") {
                return res.json({
                    ok: true,
                    alreadyOwned: true,
                    item: result.item,
                    userSaldo: Math.max(0, Number(db[userKey]?.saldo) || 0),
                    unlockedShopItems: getUserUnlockedShopItems(db[userKey])
                });
            }
            if (result.reason === "insufficient_saldo") {
                return res.status(400).json({
                    ok: false,
                    error: `Saldo kurang! Harga ${result.item.name} ${formatRupiah(result.item.price)}, kurang ${formatRupiah(result.shortage)}. Klaim !daily dulu ya.`
                });
            }
            return res.status(400).json({ ok: false, error: "Gagal membeli item." });
        }
        setAllUserData(db);
        return res.json({
            ok: true,
            item: result.item,
            userSaldo: result.newSaldo,
            unlockedShopItems: result.ownedItems
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal memproses pembelian." });
    }
});

app.post("/api/user/profile-card/upload-bg", requireUserAuth, async (req, res) => {
    try {
        const scopeKey = `bot:${req.userSession.botId}`;
        const result = await saveProfileCardBgImage(scopeKey, req.body?.imageDataUrl || "");
        return res.json({ ok: true, scope: scopeKey, ...result });
    } catch (err) {
        return res.status(400).json({ ok: false, error: err?.message || "Gagal mengunggah gambar latar." });
    }
});

app.delete("/api/user/profile-card/bg", requireUserAuth, (req, res) => {
    try {
        const scopeKey = `bot:${req.userSession.botId}`;
        const design = deleteProfileCardBgImage(scopeKey);
        return res.json({ ok: true, scope: scopeKey, design });
    } catch (err) {
        return res.status(400).json({ ok: false, error: err?.message || "Gagal menghapus gambar latar." });
    }
});

app.post("/api/user/profile-card/reset", requireUserAuth, (req, res) => {
    try {
        const scopeKey = `bot:${req.userSession.botId}`;
        const design = resetProfileCardDesign(scopeKey);
        return res.json({ ok: true, scope: scopeKey, design });
    } catch (err) {
        return res.status(400).json({ ok: false, error: err?.message || "Gagal mereset desain profil card." });
    }
});

app.post("/api/user/profile-card/preview", requireUserAuth, async (req, res) => {
    try {
        const botId = req.userSession.botId;
        const botRecord = getBotRecord(botId);
        const botName = normalizeBotName(botRecord?.botName);
        const scopeKey = `bot:${botId}`;
        const incomingDesign = req.body?.design || getProfileCardDesign(scopeKey, { fallbackToDefaultUser: true });
        const bgBuffer = resolveProfileCardBgBuffer(scopeKey, incomingDesign);
        const sampleData = buildProfileCardPreviewSampleData(false, botName);
        const pngBuf = await generateProfileCard({
            data: sampleData,
            ppBuffer: null,
            isOwner: false,
            design: incomingDesign,
            bgBuffer,
            botName
        });
        return res.json({ ok: true, imageDataUrl: `data:image/png;base64,${pngBuf.toString("base64")}` });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal merender pratinjau kartu." });
    }
});

app.post("/api/user/bot/start", requireUserAuth, async (req, res) => {
    try {
        const mode = req.body?.mode === "pairing" ? "pairing" : "qr";
        const result = await startSubBot(req.userSession.botId, { mode });
        if (!result.ok) {
            return res.status(400).json({ ok: false, error: result.error || "Gagal menjalankan bot." });
        }
        return res.json(result);
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal menjalankan bot." });
    }
});

app.post("/api/user/bot/stop", requireUserAuth, (req, res) => {
    const result = stopSubBot(req.userSession.botId);
    return res.json(result);
});

app.post("/api/user/bot/reset-session", requireUserAuth, async (req, res) => {
    try {
        const mode = req.body?.mode === "pairing" ? "pairing" : "qr";
        const result = await resetSubBotSession(req.userSession.botId, { restart: true, mode });
        return res.json(result);
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal mereset sesi." });
    }
});

app.post("/api/user/bot/features", requireUserAuth, (req, res) => {
    const result = updateSubBotFeaturesByUser(req.userSession.botId, req.body?.features || {});
    if (!result.ok) {
        return res.status(403).json({ ok: false, error: result.error });
    }
    return res.json(result);
});

app.post("/api/user/bot/refresh-groups", requireUserAuth, async (req, res) => {
    try {
        const result = await refreshSubBotGroupsById(req.userSession.botId);
        if (!result.ok) {
            return res.status(400).json({ ok: false, error: result.error || "Gagal menyegarkan grup bot." });
        }
        return res.json(result);
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal menyegarkan grup bot." });
    }
});

app.get("/api/user/groups", requireUserAuth, async (req, res) => {
    try {
        const bot = await getSubBotDetail(req.userSession.botId, { includeQr: false, includeGroups: true });
        if (!bot) return res.status(404).json({ ok: false, error: "Bot tidak ditemukan." });
        const config = getGroupConfig();
        const groups = (Array.isArray(bot.groups) ? bot.groups : []).map(g => {
            const cfg = config[g.id] || {};
            return {
                id: g.id,
                name: g.name || g.id,
                size: g.size || 0,
                settings: {
                    adzan: cfg.adzan === true,
                    notif: Boolean(cfg.notif),
                    antilink: Boolean(cfg.antilink),
                    antistatus: Boolean(cfg.antistatus),
                    badword: Boolean(cfg.badword),
                    antibot: Boolean(cfg.antibot),
                    allowImage: cfg.allowImage !== false
                }
            };
        });
        return res.json({
            ok: true,
            groups,
            groupModerationEnabled: Boolean(bot.effectiveFeatures?.groupModeration !== false),
            phone: bot.phone
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal memuat grup bot." });
    }
});

app.post("/api/user/group-config", requireUserAuth, async (req, res) => {
    try {
        const { groupId, key, value } = req.body || {};
        const allowedKeys = ["adzan", "notif", "antilink", "antistatus", "badword", "antibot", "allowImage"];
        const moderationKeys = ["notif", "antilink", "antistatus", "badword", "antibot"];
        if (!groupId || !allowedKeys.includes(key)) {
            return res.status(400).json({ ok: false, error: "Parameter grup atau pengaturan tidak valid." });
        }
        const bot = await getSubBotDetail(req.userSession.botId, { includeQr: false, includeGroups: true });
        if (!bot) return res.status(404).json({ ok: false, error: "Bot tidak ditemukan." });
        const joinedIds = new Set((Array.isArray(bot.groups) ? bot.groups : []).map(g => g.id));
        if (!joinedIds.has(groupId)) {
            return res.status(403).json({ ok: false, error: "Grup ini tidak diikuti oleh bot Anda." });
        }
        if (moderationKeys.includes(key) && bot.effectiveFeatures?.groupModeration === false) {
            return res.status(403).json({ ok: false, error: "Fitur Moderasi Grup untuk bot ini dinonaktifkan oleh Owner." });
        }
        updateGroupConfig(groupId, (entry) => {
            entry[key] = Boolean(value);
        });
        return res.json({ ok: true, groupId, key, value: Boolean(value) });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal mengubah pengaturan grup." });
    }
});

app.get("/api/user/stevia", requireUserAuth, async (req, res) => {
    try {
        const bot = await getSubBotDetail(req.userSession.botId, { includeQr: false, includeGroups: true });
        if (!bot) return res.status(404).json({ ok: false, error: "Bot tidak ditemukan." });
        if (!isSteviaPanelEnabledForBot(bot)) {
            return res.status(403).json({ ok: false, error: "Halaman Kontrol AI dinonaktifkan oleh Owner." });
        }

        let detectedConn = null;
        try {
            detectedConn = await detectAvailableOllamaModel(900);
        } catch {}
        const ollamaCfg = getOllamaConfig();
        const sttStatus = await getSttStatus().catch(() => ({ available: false, engine: "Belum aktif" }));

        const chats = (Array.isArray(bot.groups) ? bot.groups : []).map(g => ({
            id: g.id,
            name: g.name || g.id,
            type: "group",
            size: g.size || 0,
            prefs: getChatAiPrefs(g.id)
        }));

        return res.json({
            ok: true,
            botName: bot.botName || "Stevia",
            voiceProfile: bot.voiceProfile || "stevia",
            engine: {
                aiOnline: Boolean(detectedConn),
                activeModel: detectedConn?.model || ollamaCfg.model,
                ttsLabel: getTtsStatusLabel(null, bot.voiceProfile || "stevia"),
                sttAvailable: Boolean(sttStatus?.available) && bot.effectiveFeatures?.stt !== false,
                sttEngine: bot.effectiveFeatures?.stt === false ? "Dinonaktifkan Owner" : (sttStatus?.engine || "Belum aktif"),
                moods: Object.entries(STEVIA_MOOD_PRESETS).map(([id, v]) => ({ id, label: v.label })),
                speakers: Object.entries(SUPERTONIC_SPEAKER_PRESETS).map(([id, label]) => ({ id: Number(id), label })),
                voiceProfiles: Object.values(VOICE_PROFILE_PRESETS)
            },
            features: bot.effectiveFeatures,
            chats
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal memuat kontrol AI." });
    }
});

app.post("/api/user/stevia-config", requireUserAuth, async (req, res) => {
    try {
        const bot = await getSubBotDetail(req.userSession.botId, { includeQr: false, includeGroups: true });
        if (!bot) return res.status(404).json({ ok: false, error: "Bot tidak ditemukan." });
        if (!isSteviaPanelEnabledForBot(bot)) {
            return res.status(403).json({ ok: false, error: "Halaman Kontrol AI dinonaktifkan oleh Owner." });
        }

        const { chatId, action, autoReply, nimbrung, expressiveMode, replyMode, mood, speakerId, speechSpeed } = req.body || {};
        if (!chatId || typeof chatId !== "string") {
            return res.status(400).json({ ok: false, error: "chatId tidak valid." });
        }
        const joinedIds = new Set((Array.isArray(bot.groups) ? bot.groups : []).map(g => g.id));
        if (!joinedIds.has(chatId)) {
            return res.status(403).json({ ok: false, error: "Anda hanya dapat mengatur grup yang diikuti oleh bot Anda." });
        }

        if (action === "reset_history") {
            resetLocalAIChat(chatId);
            return res.json({ ok: true, chatId, action: "reset_history" });
        }

        const patch = {};
        if (typeof autoReply === "boolean") patch.autoReply = autoReply;
        if (typeof nimbrung === "boolean") patch.nimbrung = nimbrung;
        if (typeof expressiveMode === "boolean") patch.expressiveMode = expressiveMode;
        if (mood && STEVIA_MOOD_PRESETS[mood]) patch.mood = mood;

        if (bot.effectiveFeatures?.voiceNote !== false) {
            if (["auto", "auto_1_2", "auto_1_4", "chat", "vn"].includes(replyMode)) patch.replyMode = replyMode;
            if (speakerId === null || speakerId === "") {
                patch.speakerId = null;
            } else if (speakerId !== undefined && Number.isFinite(Number(speakerId))) {
                patch.speakerId = Math.max(0, Math.min(9, Math.round(Number(speakerId))));
            }
            if (speechSpeed === null || speechSpeed === "") {
                patch.speechSpeed = null;
            } else if (speechSpeed !== undefined && Number.isFinite(Number(speechSpeed))) {
                patch.speechSpeed = Math.max(0.5, Math.min(2.0, Number(speechSpeed)));
            }
        }

        const updated = updateChatAiPrefs(chatId, patch);
        return res.json({ ok: true, chatId, prefs: updated });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal menyimpan pengaturan AI." });
    }
});

app.get("/api/user/commands", requireUserAuth, (req, res) => {
    const record = getBotRecord(req.userSession.botId);
    if (!record) return res.status(404).json({ ok: false, error: "Bot tidak ditemukan." });
    const eff = getEffectiveFeatures(record);
    const commands = BOT_COMMANDS_CATALOG.filter(c => {
        if (c.cat === "Multi-Bot") return false;
        if (c.cat === "Downloader") return eff.downloader !== false;
        if (c.cat === "Stiker") return eff.stickers !== false;
        if (c.cat === "Game" || c.cat === "Bucin") return eff.games !== false;
        if (c.cat === "Admin Grup") return eff.groupModeration !== false;
        if (c.cat === "Proteksi") return eff.callReject !== false;
        if (c.cat === "AI & Suara") {
            const cmdLower = String(c.cmd || "").toLowerCase();
            if (cmdLower.startsWith(".gam") || cmdLower.startsWith(".cuaca")) return eff.searchTools !== false;
            if (cmdLower.startsWith(".vid") || cmdLower.startsWith("!lirik") || cmdLower.includes("downloadin") || cmdLower.includes("puterin lagu")) {
                return eff.downloader !== false;
            }
            if (eff.localAI === false) return false;
            if ((cmdLower.includes(" vn ") || cmdLower.includes("speaker")) && eff.voiceNote === false) return false;
            return true;
        }
        return true;
    });
    return res.json({ ok: true, commands, features: eff });
});

// Protect all remaining /api/* endpoints for Owner only
app.use("/api", requireOwnerAuth);

let lastCpuTimes = null;

function readCpuUsagePercent() {
    const cpus = os.cpus() || [];
    let idle = 0;
    let total = 0;
    for (const cpu of cpus) {
        const t = cpu.times || {};
        idle += t.idle || 0;
        total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.idle || 0) + (t.irq || 0);
    }
    const prev = lastCpuTimes;
    lastCpuTimes = { idle, total };
    if (!prev || total <= prev.total) {
        const load1 = os.loadavg?.()[0] || 0;
        return cpus.length ? Math.min(100, Math.max(0, Math.round((load1 / cpus.length) * 100))) : 0;
    }
    const diffIdle = idle - prev.idle;
    const diffTotal = total - prev.total;
    if (diffTotal <= 0) return 0;
    return Math.min(100, Math.max(0, Math.round((1 - diffIdle / diffTotal) * 100)));
}

function getSystemMetrics() {
    const totalMem = os.totalmem() || 0;
    const freeMem = os.freemem() || 0;
    const usedMem = Math.max(0, totalMem - freeMem);
    const memPct = totalMem > 0 ? Math.min(100, Math.round((usedMem / totalMem) * 100)) : 0;

    const cpus = os.cpus() || [];
    const cpuPct = readCpuUsagePercent();
    const loadAvg1m = Number((os.loadavg?.()[0] || 0).toFixed(2));

    let disk = null;
    try {
        if (typeof fs.statfsSync === "function") {
            const st = fs.statfsSync(path.resolve("."));
            const bsize = Number(st.bsize) || 0;
            const totalDisk = bsize * (Number(st.blocks) || 0);
            const freeDisk = bsize * (Number(st.bavail ?? st.bfree) || 0);
            const usedDisk = Math.max(0, totalDisk - freeDisk);
            const diskPct = totalDisk > 0 ? Math.min(100, Math.round((usedDisk / totalDisk) * 100)) : 0;
            disk = {
                totalBytes: totalDisk,
                freeBytes: freeDisk,
                usedBytes: usedDisk,
                usedPercent: diskPct
            };
        }
    } catch {}

    return {
        cpu: {
            percent: cpuPct,
            cores: cpus.length || 1,
            loadAvg1m
        },
        ram: {
            totalBytes: totalMem,
            freeBytes: freeMem,
            usedBytes: usedMem,
            usedPercent: memPct
        },
        disk
    };
}

// DASHBOARD DATA API
app.get("/api/dashboard", async (req, res) => {
    try {
        const stats = readJsonSafe("./bot_stats.json", { groups: 0, users: 0 });
        const groups = readJsonSafe("./group_list.json", []);
        const progress = readJsonSafe("./broadcast_progress.json", { sent: 0, total: 0, running: false });
        const statusText = fs.existsSync("./bot_status.txt") ? fs.readFileSync("./bot_status.txt", "utf8").trim() : "OFFLINE";

        let qrDataUrl = null;
        if (qrGlobal && !sock?.user) {
            try {
                qrDataUrl = await qrcode.toDataURL(qrGlobal);
            } catch {}
        }

        const totalGroups = Array.isArray(groups) && groups.length > 0 ? groups.length : (stats.groups || 0);
        const totalUsers = Array.isArray(groups) && groups.length > 0
            ? groups.reduce((acc, g) => acc + (Number(g.size) || 0), 0)
            : (stats.users || 0);

        let detectedConn = null;
        try {
            detectedConn = await detectAvailableOllamaModel(900);
        } catch {}
        const ollamaCfg = getOllamaConfig();
        const activeModel = detectedConn?.model || ollamaCfg.model;
        const aiOnline = Boolean(detectedConn);
        const ttsLabel = getTtsStatusLabel();
        const sttStatus = await getSttStatus().catch(() => ({ available: false, engine: "Belum aktif" }));
        const ttsReady = getPreferredTtsEngine() === "f5" ? isF5TtsReady() : true;

        res.json({
            botActive: Boolean(global.BOT_ACTIVE),
            statusText,
            whatsappConnected: Boolean(sock?.user),
            lastDisconnectReason,
            accountName: sock?.user?.name || (sock?.user?.id ? sock.user.id.split(":")[0] : null),
            uptimeSeconds: Math.floor(process.uptime()),
            qrDataUrl,
            pairingCode: mainPairingCode,
            pairingPhone: mainPairingPhone,
            pairingAt: mainPairingAt,
            multiBotSummary: getMultiBotSummary(),
            totalGroups,
            totalUsers,
            commandCount: BOT_COMMANDS_CATALOG.length,
            sessionPath: "./session",
            stevia: {
                aiOnline,
                activeModel,
                configuredModel: ollamaCfg.model,
                ttsLabel,
                ttsReady,
                sttAvailable: Boolean(sttStatus?.available),
                sttEngine: sttStatus?.engine || "Belum aktif"
            },
            services: [
                {
                    name: `Stevia AI Lokal (${activeModel})`,
                    description: "Ollama lokal VPS · sapa username user, nimbrung & anti-spam 4x VN",
                    ready: aiOnline
                },
                {
                    name: `Suara Voice Note (${ttsLabel})`,
                    description: "VN natural & 10 variasi VN marah manusiawi saat spam",
                    ready: ttsReady
                },
                {
                    name: `Pendengar VN / STT (${sttStatus?.engine || "Belum aktif"})`,
                    description: "Transkripsi voice note masuk saat memanggil Stevia",
                    ready: Boolean(sttStatus?.available)
                },
                {
                    name: "Pencarian Pintar & Downloader (.play / .vid / .gam / !lirik)",
                    description: "Filter lagu ketat, PDF buku/artikel, film, cuaca tanpa API key",
                    ready: true
                },
                {
                    name: "Proteksi Call & Video Call Otomatis",
                    description: "Tolak call/VC otomatis, VN alasan adaptif, ancaman di ke-4 & blokir di ke-5 berturut-turut",
                    ready: true
                },
                {
                    name: "Respon Minta Maaf & Luluh Stevia",
                    description: "Deteksi 'maaf stevia' / 'sori' saat kena marah/spam untuk luluh seketika & reset timer",
                    ready: true
                }
            ],
            broadcastProgress: progress,
            system: getSystemMetrics(),
            logs: readLogsSafe(45)
        });
    } catch (err) {
        res.status(500).json({ ok: false, error: err?.message || "Internal server error" });
    }
});

app.post("/api/bot/toggle", async (req, res) => {
    const action = req.body?.action;
    if (action === "stop") {
        stopBot();
        return res.json({ ok: true, botActive: false });
    }
    if (action === "start") {
        if (!global.BOT_ACTIVE) {
            startBot();
        }
        return res.json({ ok: true, botActive: true });
    }
    if (global.BOT_ACTIVE) {
        stopBot();
        return res.json({ ok: true, botActive: false });
    } else {
        startBot();
        return res.json({ ok: true, botActive: true });
    }
});

app.post("/api/bot/reset-session", async (req, res) => {
    try {
        stopBot();
        qrGlobal = "";
        mainPairingCode = "";
        mainPairingPhone = "";
        mainPairingAt = 0;
        if (fs.existsSync("./session")) {
            fs.rmSync("./session", { recursive: true, force: true });
        }
        fs.mkdirSync("./session", { recursive: true });
        console.log("🔄 Sesi ./session direset, memulai ulang koneksi WhatsApp...");
        setTimeout(() => startBot(), 800);
        res.json({ ok: true });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.post("/api/bot/pairing-code", async (req, res) => {
    try {
        const cleanPhone = normalizePhoneNumber(req.body?.phone || "");
        if (!cleanPhone) {
            return res.status(400).json({ ok: false, error: "Nomor WhatsApp tidak valid (gunakan format 628xxx atau 08xxx)." });
        }
        if (sock?.user) {
            return res.status(400).json({ ok: false, error: "Bot utama sudah terhubung. Reset sesi terlebih dahulu jika ingin menautkan nomor lain." });
        }
        if (mainPairingCode && mainPairingPhone === cleanPhone && (Date.now() - mainPairingAt) < 20000) {
            return res.json({ ok: true, pairingCode: mainPairingCode, phone: mainPairingPhone });
        }
        if (!sock || !global.BOT_ACTIVE) {
            await startBot();
        }
        // Tunggu socket siap maksimal 8 detik
        const deadline = Date.now() + 8000;
        while ((!sock || isStartingBot) && Date.now() < deadline) {
            await new Promise(r => setTimeout(r, 250));
        }
        if (!sock) {
            return res.status(503).json({ ok: false, error: "Socket WhatsApp utama belum siap. Coba lagi beberapa detik." });
        }
        if (sock.user) {
            return res.status(400).json({ ok: false, error: "Bot utama sudah terhubung." });
        }
        await new Promise(r => setTimeout(r, 1200));
        const rawCode = await sock.requestPairingCode(cleanPhone);
        const cleaned = String(rawCode || "").replace(/[^A-Z0-9]/gi, "").toUpperCase();
        const formatted = cleaned.length === 8 ? `${cleaned.slice(0, 4)}-${cleaned.slice(4)}` : cleaned;
        mainPairingCode = formatted;
        mainPairingPhone = cleanPhone;
        mainPairingAt = Date.now();
        console.log(`🔑 Kode pairing bot utama dibuat untuk ${cleanPhone}.`);
        return res.json({ ok: true, pairingCode: formatted, phone: cleanPhone });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal membuat kode pairing bot utama." });
    }
});

app.get("/api/groups", (req, res) => {
    const groups = readJsonSafe("./group_list.json", []);
    const config = getGroupConfig();
    const merged = (Array.isArray(groups) ? groups : []).map(g => {
        const cfg = config[g.id] || {};
        return {
            id: g.id,
            name: g.name || g.id,
            size: g.size || 0,
            settings: {
                adzan: cfg.adzan === true,
                notif: Boolean(cfg.notif),
                antilink: Boolean(cfg.antilink),
                antistatus: Boolean(cfg.antistatus),
                badword: Boolean(cfg.badword),
                antibot: Boolean(cfg.antibot),
                allowImage: cfg.allowImage !== false
            }
        };
    });
    const enabledAdzanCount = merged.filter(g => g.settings.adzan).length;
    res.json({
        groups: merged,
        prayerSchedule: {
            location: "Kota Jakarta (WIB)",
            date: prayerTimes?.tanggal || prayerTimesDate || null,
            enabledGroups: enabledAdzanCount,
            times: prayerTimes?.subuh
                ? {
                    subuh: prayerTimes.subuh,
                    dzuhur: prayerTimes.dzuhur,
                    ashar: prayerTimes.ashar,
                    maghrib: prayerTimes.maghrib,
                    isya: prayerTimes.isya
                }
                : null
        }
    });
});

app.post("/api/group-config", (req, res) => {
    const { groupId, key, value } = req.body || {};
    const allowedKeys = ["adzan", "notif", "antilink", "antistatus", "badword", "antibot", "allowImage"];
    if (!groupId || !allowedKeys.includes(key)) {
        return res.status(400).json({ ok: false, error: "Invalid groupId or key" });
    }
    updateGroupConfig(groupId, (entry) => {
        entry[key] = Boolean(value);
    });
    console.log(`⚙️ Pengaturan grup ${groupId}: ${key} = ${Boolean(value)}`);
    res.json({ ok: true, groupId, key, value: Boolean(value) });
});

app.get("/api/stevia", async (req, res) => {
    try {
        const groups = readJsonSafe("./group_list.json", []);
        const aiCfg = loadAiChatConfig();
        const chatMap = new Map();

        chatMap.set(ALL_PRIVATE_CHATS_KEY, {
            id: ALL_PRIVATE_CHATS_KEY,
            name: "Semua Chat Pribadi",
            subtitle: "Berlaku untuk semua chat pribadi (PC)",
            type: "private_global",
            size: 0,
            prefs: getChatAiPrefs(ALL_PRIVATE_CHATS_KEY)
        });

        for (const g of Array.isArray(groups) ? groups : []) {
            if (!g?.id) continue;
            chatMap.set(g.id, {
                id: g.id,
                name: g.name || g.id,
                type: "group",
                size: g.size || 0,
                prefs: getChatAiPrefs(g.id)
            });
        }

        for (const cid of Object.keys(aiCfg)) {
            if (!cid || !cid.endsWith("@g.us") || chatMap.has(cid)) continue;
            chatMap.set(cid, {
                id: cid,
                name: cid,
                type: "group",
                size: 0,
                prefs: getChatAiPrefs(cid)
            });
        }

        let detectedConn = null;
        try {
            detectedConn = await detectAvailableOllamaModel(900);
        } catch {}
        const ollamaCfg = getOllamaConfig();
        const sttStatus = await getSttStatus().catch(() => ({ available: false, engine: "Belum aktif" }));

        const globalPrefs = getChatAiPrefs(ALL_PRIVATE_CHATS_KEY);
        res.json({
            engine: {
                aiOnline: Boolean(detectedConn),
                activeModel: detectedConn?.model || ollamaCfg.model,
                ttsLabel: getTtsStatusLabel(null, globalPrefs.voiceProfile || "stevia"),
                sttAvailable: Boolean(sttStatus?.available),
                sttEngine: sttStatus?.engine || "Belum aktif",
                moods: Object.entries(STEVIA_MOOD_PRESETS).map(([id, v]) => ({ id, label: v.label })),
                speakers: Object.entries(SUPERTONIC_SPEAKER_PRESETS).map(([id, label]) => ({ id: Number(id), label })),
                voiceProfiles: Object.values(VOICE_PROFILE_PRESETS)
            },
            chats: Array.from(chatMap.values()),
            proactiveContacts: getProactiveContactsCount(),
            blockedCallers: listBlockedCallers(),
            vnCache: getVnCacheStats()
        });
    } catch (err) {
        res.status(500).json({ ok: false, error: err?.message || "Gagal memuat konfigurasi AI" });
    }
});

app.post("/api/stevia-config", (req, res) => {
    try {
        const { chatId, action, autoReply, nimbrung, expressiveMode, proactiveGreeting, replyMode, mood, speakerId, speechSpeed, botName, voiceProfile } = req.body || {};
        if (!chatId || typeof chatId !== "string") {
            return res.status(400).json({ ok: false, error: "chatId tidak valid" });
        }

        if (action === "reset_history") {
            resetLocalAIChat(chatId);
            console.log(`🧹 Riwayat AI direset via dashboard: ${chatId}`);
            return res.json({ ok: true, chatId, action: "reset_history" });
        }

        const patch = {};
        if (typeof autoReply === "boolean") patch.autoReply = autoReply;
        if (typeof nimbrung === "boolean") patch.nimbrung = nimbrung;
        if (typeof expressiveMode === "boolean") patch.expressiveMode = expressiveMode;
        if (typeof proactiveGreeting === "boolean") patch.proactiveGreeting = proactiveGreeting;
        if (["auto", "auto_1_2", "auto_1_4", "chat", "vn"].includes(replyMode)) patch.replyMode = replyMode;
        if (mood && STEVIA_MOOD_PRESETS[mood]) patch.mood = mood;
        if (botName !== undefined) patch.botName = normalizeBotName(botName);
        if (voiceProfile !== undefined) patch.voiceProfile = normalizeVoiceProfile(voiceProfile);
        if (speakerId === null || speakerId === "") {
            patch.speakerId = null;
        } else if (speakerId !== undefined && Number.isFinite(Number(speakerId))) {
            patch.speakerId = Math.max(0, Math.min(9, Math.round(Number(speakerId))));
        }
        if (speechSpeed === null || speechSpeed === "") {
            patch.speechSpeed = null;
        } else if (speechSpeed !== undefined && Number.isFinite(Number(speechSpeed))) {
            patch.speechSpeed = Math.max(0.5, Math.min(2.0, Number(speechSpeed)));
        }

        const updated = updateChatAiPrefs(chatId, patch);
        console.log(`🌸 Pengaturan AI ${chatId} diperbarui:`, JSON.stringify(patch));
        res.json({ ok: true, chatId, prefs: updated });
    } catch (err) {
        res.status(500).json({ ok: false, error: err?.message || "Gagal menyimpan pengaturan AI" });
    }
});

app.post("/api/stevia-unblock", async (req, res) => {
    try {
        const jid = String(req.body?.jid || "").trim();
        if (!jid) {
            return res.status(400).json({ ok: false, error: "Nomor atau JID tidak valid" });
        }
        let waSynced = false;
        if (sock && sock.user) {
            try {
                await sock.updateBlockStatus(jid, "unblock");
                waSynced = true;
            } catch (waErr) {
                console.warn(`⚠️ Gagal unblock WA untuk ${jid}:`, waErr?.message || waErr);
            }
        }
        const removed = removeBlockedCaller(jid);
        console.log(`🔓 Buka blokir nomor ${jid} via dashboard (WA synced: ${waSynced})`);
        res.json({
            ok: true,
            removed,
            waSynced,
            blockedCallers: listBlockedCallers()
        });
    } catch (err) {
        res.status(500).json({ ok: false, error: err?.message || "Gagal membuka blokir nomor" });
    }
});

app.get("/api/stevia-vn-cache", (req, res) => {
    try {
        const category = String(req.query?.category || "all").toLowerCase();
        const limit = Number(req.query?.limit || 300);
        const result = listVnCacheItems({ category, limit });
        return res.json({ ok: true, ...result });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal memuat daftar cache VN" });
    }
});

app.get("/api/stevia-vn-cache/audio", (req, res) => {
    try {
        const itemId = String(req.query?.id || "");
        const resolved = resolveVnCacheFilePath(itemId);
        if (!resolved) {
            return res.status(404).json({ ok: false, error: "File audio cache VN tidak ditemukan" });
        }
        res.setHeader("Content-Type", "audio/ogg");
        res.setHeader("Cache-Control", "no-store");
        return res.sendFile(resolved.filePath);
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal memutar cache VN" });
    }
});

app.delete("/api/stevia-vn-cache/item", (req, res) => {
    try {
        const itemId = String(req.query?.id || req.body?.id || "");
        const result = deleteVnCacheItem(itemId);
        console.log(`🗑️ Cache VN dihapus via dashboard: ${result.id}`);
        return res.json(result);
    } catch (err) {
        const code = Number(err?.statusCode) || 500;
        return res.status(code).json({ ok: false, error: err?.message || "Gagal menghapus file cache VN" });
    }
});

app.post("/api/stevia-vn-cache", (req, res) => {
    try {
        const action = String(req.body?.action || "check").toLowerCase();
        const scope = String(req.body?.scope || "all").toLowerCase();
        if (action === "list") {
            const limit = Number(req.body?.limit || 300);
            const result = listVnCacheItems({ category: scope, limit });
            return res.json({ ok: true, action: "list", scope, ...result });
        }
        if (action === "delete") {
            const itemId = String(req.body?.id || "");
            const result = deleteVnCacheItem(itemId);
            console.log(`🗑️ Cache VN dihapus via dashboard: ${result.id}`);
            return res.json({ ...result, action: "delete" });
        }
        if (action === "clear") {
            const { removedCount, stats } = clearVnCache(scope);
            console.log(`🧹 Cache VN (${scope}) dibersihkan via dashboard (${removedCount} file dihapus).`);
            return res.json({ ok: true, action: "clear", scope, removedCount, stats });
        }
        const stats = getVnCacheStats();
        return res.json({ ok: true, action: "check", scope, stats });
    } catch (err) {
        const code = Number(err?.statusCode) || 500;
        res.status(code).json({ ok: false, error: err?.message || "Gagal mengelola cache VN" });
    }
});

app.post("/api/broadcast", (req, res) => {
    const message = String(req.body?.message || "").trim();
    const groupId = req.body?.groupId ? String(req.body.groupId) : null;
    if (!message) {
        return res.status(400).json({ ok: false, error: "Pesan broadcast kosong" });
    }
    if (!sock || !sock.user) {
        return res.status(400).json({ ok: false, error: "WhatsApp belum terhubung" });
    }
    const targets = groupId && groupId !== "ALL" ? [groupId] : null;
    addBroadcast(message, targets);
    res.json({ ok: true });
});

app.post("/api/broadcast/stop", (req, res) => {
    stopBroadcastFlag = true;
    broadcastQueue = [];
    console.log("⛔ Broadcast dihentikan via dashboard");
    res.json({ ok: true });
});

app.get("/api/logs", (req, res) => {
    res.json({ logs: readLogsSafe(200) });
});

app.get("/api/commands", (req, res) => {
    res.json({ commands: BOT_COMMANDS_CATALOG });
});

// ======================
// OWNER MULTI-BOT MANAGEMENT ROUTES
// ======================
app.get("/api/owner/multibots", (req, res) => {
    res.json({
        ok: true,
        bots: listSubBots(),
        summary: getMultiBotSummary(),
        featureCatalog: MULTIBOT_FEATURE_CATALOG
    });
});

app.get("/api/owner/multibots/:botId", async (req, res) => {
    try {
        const detail = await getSubBotDetail(String(req.params.botId || ""), { includeQr: true, includeGroups: true });
        if (!detail) return res.status(404).json({ ok: false, error: "Bot tidak ditemukan." });
        return res.json({ ok: true, bot: detail, featureCatalog: MULTIBOT_FEATURE_CATALOG, voiceProfiles: Object.values(VOICE_PROFILE_PRESETS) });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal memuat detail bot." });
    }
});

app.post("/api/owner/multibots", async (req, res) => {
    try {
        const { phone, displayName, mode, features } = req.body || {};
        const regResult = ensureSubBotRecord({
            phone,
            displayName,
            initialFeatures: features && typeof features === "object" ? features : null,
            regeneratePin: false
        });
        if (!regResult.ok) {
            return res.status(400).json({ ok: false, error: regResult.error });
        }
        const botId = regResult.bot.id;
        const startMode = mode === "pairing" ? "pairing" : "qr";
        const startResult = await startSubBot(botId, { mode: startMode });
        const detail = await getSubBotDetail(botId, { includeQr: true, includeGroups: false });
        return res.json({
            ok: true,
            bot: detail,
            isNew: regResult.isNew,
            issuedPin: regResult.issuedPin || null,
            pairingCode: startResult?.pairingCode || detail?.pairingCode || null,
            startError: startResult?.ok ? null : (startResult?.error || null)
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal mendaftarkan bot." });
    }
});

app.post("/api/owner/multibots/:botId/profile", (req, res) => {
    const botId = String(req.params.botId || "");
    const { botName, voiceProfile, displayName } = req.body || {};
    const patch = {};
    if (botName !== undefined) patch.botName = normalizeBotName(botName);
    if (voiceProfile !== undefined) patch.voiceProfile = normalizeVoiceProfile(voiceProfile);
    if (displayName !== undefined) patch.displayName = String(displayName || "").trim().slice(0, 60);
    const result = updateSubBotProfile(botId, patch);
    if (!result.ok) {
        return res.status(404).json({ ok: false, error: result.error });
    }
    return res.json({ ok: true, bot: result.bot, voiceProfiles: Object.values(VOICE_PROFILE_PRESETS) });
});

app.post("/api/owner/multibots/:botId/action", async (req, res) => {
    try {
        const botId = String(req.params.botId || "");
        const action = String(req.body?.action || "").toLowerCase();
        if (!getBotRecord(botId)) {
            return res.status(404).json({ ok: false, error: "Bot tidak ditemukan." });
        }
        if (action === "start") {
            const result = await startSubBot(botId, { mode: "qr" });
            return res.json(result);
        }
        if (action === "pairing") {
            const result = await startSubBot(botId, { mode: "pairing" });
            return res.json(result);
        }
        if (action === "qr") {
            const result = await startSubBot(botId, { mode: "qr" });
            return res.json(result);
        }
        if (action === "stop") {
            return res.json(stopSubBot(botId));
        }
        if (action === "reset-session") {
            const mode = req.body?.mode === "pairing" ? "pairing" : "qr";
            const result = await resetSubBotSession(botId, { restart: true, mode });
            return res.json(result);
        }
        if (action === "reset-pin") {
            return res.json(resetSubBotPin(botId));
        }
        return res.status(400).json({ ok: false, error: "Aksi bot tidak dikenali." });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal menjalankan aksi bot." });
    }
});

app.post("/api/owner/multibots/:botId/features", (req, res) => {
    const botId = String(req.params.botId || "");
    const result = updateSubBotFeaturesByOwner(
        botId,
        req.body?.features || {},
        req.body?.userEditableFeatures || {}
    );
    if (!result.ok) {
        return res.status(404).json({ ok: false, error: result.error });
    }
    return res.json(result);
});

app.delete("/api/owner/multibots/:botId", (req, res) => {
    const botId = String(req.params.botId || "");
    const result = deleteSubBot(botId);
    if (!result.ok) {
        return res.status(404).json({ ok: false, error: result.error });
    }
    return res.json(result);
});

app.post("/api/owner/password", (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    const result = changeOwnerPassword(currentPassword, newPassword);
    if (!result.ok) {
        return res.status(result.status || 400).json({ ok: false, error: result.error });
    }
    return res.json({ ok: true });
});

// ======================
// OWNER PROFILE CARD DESIGNER ROUTES
// ======================
function resolveOwnerCardScope(raw = "owner") {
    return normalizeScopeKey(raw || "owner");
}

app.get("/api/owner/profile-card", (req, res) => {
    try {
        const scopeKey = resolveOwnerCardScope(req.query.scope);
        const design = getProfileCardDesign(scopeKey, { fallbackToDefaultUser: scopeKey.startsWith("bot:") });
        const customBgDataUrl = getProfileCardBgDataUrl(scopeKey, { fallbackToDefaultUser: scopeKey.startsWith("bot:") });
        const bots = listSubBots().map(b => ({ id: b.id, phone: b.phone, displayName: b.displayName, botName: b.botName }));
        return res.json({
            ok: true,
            scope: scopeKey,
            isOwnerScope: scopeKey === "owner",
            design,
            customBgDataUrl,
            customScopes: listProfileCardScopes(),
            bots,
            presets: PROFILE_CARD_BG_PRESETS,
            fonts: PROFILE_CARD_FONT_OPTIONS,
            stickers: STICKER_CATALOG,
            stickerCategories: STICKER_CATEGORIES,
            maxStickers: MAX_STICKERS
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal memuat desain profil card." });
    }
});

app.post("/api/owner/profile-card", (req, res) => {
    try {
        const scopeKey = resolveOwnerCardScope(req.body?.scope || req.query.scope);
        const saved = saveProfileCardDesign(scopeKey, req.body?.design || {});
        return res.json({ ok: true, scope: scopeKey, design: saved });
    } catch (err) {
        return res.status(400).json({ ok: false, error: err?.message || "Gagal menyimpan desain profil card." });
    }
});

app.post("/api/owner/profile-card/upload-bg", async (req, res) => {
    try {
        const scopeKey = resolveOwnerCardScope(req.body?.scope || req.query.scope);
        const result = await saveProfileCardBgImage(scopeKey, req.body?.imageDataUrl || "");
        return res.json({ ok: true, scope: scopeKey, ...result });
    } catch (err) {
        return res.status(400).json({ ok: false, error: err?.message || "Gagal mengunggah gambar latar." });
    }
});

app.delete("/api/owner/profile-card/bg", (req, res) => {
    try {
        const scopeKey = resolveOwnerCardScope(req.query.scope || req.body?.scope);
        const design = deleteProfileCardBgImage(scopeKey);
        return res.json({ ok: true, scope: scopeKey, design });
    } catch (err) {
        return res.status(400).json({ ok: false, error: err?.message || "Gagal menghapus gambar latar." });
    }
});

app.post("/api/owner/profile-card/reset", (req, res) => {
    try {
        const scopeKey = resolveOwnerCardScope(req.body?.scope || req.query.scope);
        const design = resetProfileCardDesign(scopeKey);
        return res.json({ ok: true, scope: scopeKey, design });
    } catch (err) {
        return res.status(400).json({ ok: false, error: err?.message || "Gagal mereset desain profil card." });
    }
});

app.post("/api/owner/profile-card/preview", async (req, res) => {
    try {
        const scopeKey = resolveOwnerCardScope(req.body?.scope || req.query.scope);
        const isOwnerScope = scopeKey === "owner";
        const botId = scopeKey.startsWith("bot:") ? scopeKey.slice(4) : "";
        const botRec = botId ? getBotRecord(botId) : null;
        const botName = botRec ? normalizeBotName(botRec.botName) : "Stevia";
        const incomingDesign = req.body?.design || getProfileCardDesign(scopeKey, { fallbackToDefaultUser: scopeKey.startsWith("bot:") });
        const bgBuffer = resolveProfileCardBgBuffer(scopeKey, incomingDesign);
        const sampleData = buildProfileCardPreviewSampleData(isOwnerScope, botName);
        const pngBuf = await generateProfileCard({
            data: sampleData,
            ppBuffer: null,
            isOwner: isOwnerScope,
            design: incomingDesign,
            bgBuffer,
            botName
        });
        return res.json({ ok: true, imageDataUrl: `data:image/png;base64,${pngBuf.toString("base64")}` });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal merender pratinjau kartu." });
    }
});

// ======================
// OWNER REAL BOT FEATURES: SALURAN WA, USERS DB, REMINDERS, TODOS, MEMORIES
// ======================
function readJsonSafeObject(filePath, fallback) {
    try {
        if (!fs.existsSync(filePath)) return fallback;
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
        return parsed ?? fallback;
    } catch {
        return fallback;
    }
}

app.get("/api/owner/channel", async (req, res) => {
    try {
        const stateFile = path.resolve("./database/stevia_channel_autopost.json");
        const state = readJsonSafeObject(stateFile, { enabled: true, postedUpdateIds: [], lastDailySlot: "", lastPostAt: 0, lastError: "", lastPostedGitSha: "" });
        const url = getSteviaChannelUrl();
        const latest = CHANNEL_RELEASE_UPDATES[CHANNEL_RELEASE_UPDATES.length - 1] || null;
        const currentSha = await getCurrentGitHeadSha();
        let info = { jid: "", name: "Stevia here", role: "Belum terdeteksi" };
        if (sock && sock.user && global.BOT_ACTIVE) {
            try {
                info = await resolveSteviaNewsletterInfo(sock, { forceRefresh: false });
            } catch {}
        }
        return res.json({
            ok: true,
            botConnected: Boolean(sock && sock.user && global.BOT_ACTIVE),
            url,
            info,
            enabled: state.enabled !== false,
            lastDailySlot: state.lastDailySlot || "",
            lastPostAt: state.lastPostAt || 0,
            lastError: state.lastError || "",
            currentSha: currentSha ? currentSha.slice(0, 7) : "-",
            lastPostedGitSha: state.lastPostedGitSha ? String(state.lastPostedGitSha).slice(0, 7) : "-",
            latestUpdate: latest ? {
                id: latest.id,
                posted: Array.isArray(state.postedUpdateIds) && state.postedUpdateIds.includes(latest.id),
                preview: latest.text
            } : null,
            currentPeriod: getCurrentWibPromoPeriod()
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal memuat status saluran." });
    }
});

app.post("/api/owner/channel/toggle", (req, res) => {
    try {
        const enabled = Boolean(req.body?.enabled);
        const state = setSteviaChannelAutoPostEnabled(enabled);
        return res.json({ ok: true, enabled: Boolean(state.enabled) });
    } catch (err) {
        return res.status(400).json({ ok: false, error: err?.message || "Gagal mengubah status kiriman otomatis." });
    }
});

app.post("/api/owner/channel/post", async (req, res) => {
    try {
        if (!sock || !sock.user || !global.BOT_ACTIVE) {
            return res.status(400).json({ ok: false, error: "Bot utama belum terhubung ke WhatsApp." });
        }
        const type = String(req.body?.type || "custom").toLowerCase();
        let result;
        if (type === "update") {
            result = await publishLatestChannelUpdate(sock, { force: true });
        } else if (type === "daily") {
            const period = req.body?.period === "malam" ? "malam" : (req.body?.period === "pagi" ? "pagi" : null);
            result = await publishDailyChannelContent(sock, { period, force: true });
        } else {
            const text = String(req.body?.text || "").trim();
            if (text.length < 3) {
                return res.status(400).json({ ok: false, error: "Teks pengumuman saluran terlalu pendek." });
            }
            result = await postToSteviaChannel(sock, text.slice(0, 3000));
        }
        if (!result?.ok) {
            return res.status(400).json({ ok: false, error: result?.error || result?.reason || "Gagal mengirim ke saluran." });
        }
        return res.json({ ok: true, info: result.info || null });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal mengirim ke saluran." });
    }
});

app.post("/api/owner/channel/promo", async (req, res) => {
    try {
        if (!sock || !sock.user || !global.BOT_ACTIVE) {
            return res.status(400).json({ ok: false, error: "Bot utama belum terhubung ke WhatsApp." });
        }
        const period = ["pagi", "sore", "malam"].includes(req.body?.period) ? req.body.period : getCurrentWibPromoPeriod();
        const result = await dispatchChannelPromos(sock, { period, force: true, maxGroups: 12 });
        return res.json({ ok: true, period, result });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal mengirim promosi saluran ke grup." });
    }
});

app.get("/api/owner/users", (req, res) => {
    try {
        const search = String(req.query.q || "").trim().toLowerCase();
        const db = getAllUserData();
        const items = Object.entries(db).map(([key, val]) => {
            const u = val && typeof val === "object" ? val : {};
            const xp = Number(u.xp || 0);
            return {
                key,
                name: String(u.name || u.pushName || key),
                umur: u.umur ?? "",
                saldo: Number(u.saldo || 0),
                xp,
                level: Math.floor(xp / 50) + 1,
                Vidlimit: Number(u.Vidlimit || 0),
                pasangan: String(u.pasangan || ""),
                tanggalJadian: String(u.tanggalJadian || "")
            };
        }).filter(u => {
            if (!search) return true;
            return u.key.toLowerCase().includes(search) || u.name.toLowerCase().includes(search) || u.pasangan.toLowerCase().includes(search);
        }).sort((a, b) => b.xp - a.xp || b.saldo - a.saldo);
        return res.json({ ok: true, total: Object.keys(db).length, users: items.slice(0, 200) });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal memuat data pengguna." });
    }
});

app.post("/api/owner/users/update", (req, res) => {
    try {
        const { key, name, umur, saldo, xp, Vidlimit, addLimit, unlimited } = req.body || {};
        const cleanKey = String(key || "").trim();
        if (!cleanKey) return res.status(400).json({ ok: false, error: "ID pengguna tidak valid." });
        const db = getAllUserData();
        if (!db[cleanKey]) return res.status(404).json({ ok: false, error: "Pengguna tidak ditemukan." });
        const entry = { ...db[cleanKey] };
        if (name !== undefined && String(name).trim()) entry.name = String(name).trim().slice(0, 40);
        if (umur !== undefined && umur !== "") entry.umur = Math.max(1, Math.min(120, Math.round(Number(umur) || 0)));
        if (saldo !== undefined && saldo !== "" && Number.isFinite(Number(saldo))) entry.saldo = Math.max(0, Number(saldo));
        if (xp !== undefined && xp !== "" && Number.isFinite(Number(xp))) entry.xp = Math.max(0, Math.round(Number(xp)));
        if (unlimited === true) {
            entry.Vidlimit = 999999;
        } else if (addLimit !== undefined && Number.isFinite(Number(addLimit)) && Number(addLimit) !== 0) {
            const cur = Number(entry.Vidlimit || 0);
            entry.Vidlimit = Math.max(0, cur >= 999999 ? cur : cur + Math.round(Number(addLimit)));
        } else if (Vidlimit !== undefined && Vidlimit !== "" && Number.isFinite(Number(Vidlimit))) {
            entry.Vidlimit = Math.max(0, Math.round(Number(Vidlimit)));
        }
        db[cleanKey] = entry;
        setAllUserData(db);
        return res.json({ ok: true, key: cleanKey, user: entry });
    } catch (err) {
        return res.status(400).json({ ok: false, error: err?.message || "Gagal memperbarui data pengguna." });
    }
});

app.delete("/api/owner/users/:key", (req, res) => {
    try {
        const cleanKey = String(req.params.key || "").trim();
        const db = getAllUserData();
        if (!db[cleanKey]) return res.status(404).json({ ok: false, error: "Pengguna tidak ditemukan." });
        delete db[cleanKey];
        setAllUserData(db);
        return res.json({ ok: true, key: cleanKey });
    } catch (err) {
        return res.status(400).json({ ok: false, error: err?.message || "Gagal menghapus pengguna." });
    }
});

app.get("/api/owner/reminders", (req, res) => {
    try {
        const list = readJsonSafeObject(path.resolve("./database/stevia_reminders.json"), []);
        const items = (Array.isArray(list) ? list : [])
            .filter(r => r && !r.done)
            .sort((a, b) => Number(a.dueAt || 0) - Number(b.dueAt || 0))
            .map(r => ({
                id: String(r.id || ""),
                chatId: String(r.chatId || ""),
                creatorJid: String(r.creatorJid || ""),
                text: String(r.text || ""),
                dueAt: Number(r.dueAt || 0),
                dueLabel: r.dueAt ? formatWibDateTime(Number(r.dueAt)) : "-",
                recurring: Boolean(r.recurring)
            }));
        return res.json({ ok: true, reminders: items });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal memuat daftar pengingat." });
    }
});

app.delete("/api/owner/reminders/:id", (req, res) => {
    try {
        const id = String(req.params.id || "").trim();
        const filePath = path.resolve("./database/stevia_reminders.json");
        const list = readJsonSafeObject(filePath, []);
        if (!Array.isArray(list)) return res.status(404).json({ ok: false, error: "Pengingat tidak ditemukan." });
        const next = list.filter(r => String(r?.id || "") !== id);
        if (next.length === list.length) return res.status(404).json({ ok: false, error: "Pengingat tidak ditemukan." });
        fs.writeFileSync(filePath, JSON.stringify(next, null, 2));
        return res.json({ ok: true, id });
    } catch (err) {
        return res.status(400).json({ ok: false, error: err?.message || "Gagal menghapus pengingat." });
    }
});

app.get("/api/owner/todos", (req, res) => {
    try {
        const all = readJsonSafeObject(path.resolve("./database/stevia_todos.json"), {});
        const items = [];
        if (all && typeof all === "object" && !Array.isArray(all)) {
            for (const [userKey, list] of Object.entries(all)) {
                if (!Array.isArray(list)) continue;
                for (const t of list) {
                    if (!t || !t.text) continue;
                    items.push({
                        userKey,
                        id: String(t.id || ""),
                        text: String(t.text || ""),
                        done: Boolean(t.done),
                        createdAt: t.createdAt || null
                    });
                }
            }
        }
        return res.json({ ok: true, todos: items });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal memuat daftar tugas." });
    }
});

app.delete("/api/owner/todos/:userKey/:id", (req, res) => {
    try {
        const userKey = String(req.params.userKey || "").replace(/[^0-9a-zA-Z_-]/g, "");
        const id = String(req.params.id || "").trim();
        const filePath = path.resolve("./database/stevia_todos.json");
        const all = readJsonSafeObject(filePath, {});
        if (!all[userKey] || !Array.isArray(all[userKey])) return res.status(404).json({ ok: false, error: "Tugas tidak ditemukan." });
        const next = all[userKey].filter(t => String(t?.id || "") !== id);
        if (next.length === all[userKey].length) return res.status(404).json({ ok: false, error: "Tugas tidak ditemukan." });
        if (next.length) all[userKey] = next; else delete all[userKey];
        fs.writeFileSync(filePath, JSON.stringify(all, null, 2));
        return res.json({ ok: true, userKey, id });
    } catch (err) {
        return res.status(400).json({ ok: false, error: err?.message || "Gagal menghapus tugas." });
    }
});

app.get("/api/owner/memories", (req, res) => {
    try {
        const all = readJsonSafeObject(path.resolve("./database/stevia_memory.json"), {});
        const items = Object.entries(all || {}).map(([userKey, m]) => ({
            userKey,
            nickname: String(m?.nickname || ""),
            city: String(m?.city || ""),
            likes: Array.isArray(m?.likes) ? m.likes : [],
            facts: Array.isArray(m?.facts) ? m.facts : []
        }));
        return res.json({ ok: true, memories: items, blockedCallers: listBlockedCallers() });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err?.message || "Gagal memuat memori AI." });
    }
});

app.delete("/api/owner/memories/:userKey", (req, res) => {
    try {
        const userKey = String(req.params.userKey || "").replace(/[^0-9a-zA-Z_-]/g, "");
        if (!userKey) return res.status(400).json({ ok: false, error: "ID user tidak valid." });
        clearUserMemory(userKey);
        return res.json({ ok: true, userKey });
    } catch (err) {
        return res.status(400).json({ ok: false, error: err?.message || "Gagal menghapus memori AI." });
    }
});

app.delete("/api/owner/blocked-callers/:jid", (req, res) => {
    try {
        const jid = decodeURIComponent(String(req.params.jid || ""));
        const removed = removeBlockedCaller(jid);
        return res.json({ ok: true, removed, jid });
    } catch (err) {
        return res.status(400).json({ ok: false, error: err?.message || "Gagal membuka blokir penelepon." });
    }
});

app.use("/api", (req, res) => {
    res.status(404).json({ ok: false, error: "API endpoint tidak ditemukan" });
});

app.use("/api", (err, req, res, next) => {
    res.status(500).json({ ok: false, error: err?.message || "Server error" });
});

// QR ENDPOINT
app.get("/qr", async (req, res) => {
    console.log("🔥 /qr diakses");
    tampilkanQR(req, res);
});

// QR ENDPOINT untuk URL /get-qr
app.get("/get-qr", async (req, res) => {
    console.log("🔥 /get-qr diakses");
    tampilkanQR(req, res);
});

// Raw public QR pages protected — direct Owner to login on main dashboard
async function tampilkanQR(req, res) {
    res.status(403).send(`
        <!DOCTYPE html>
        <html lang="id">
        <head>
            <meta charset="utf-8" />
            <title>Stevia - Akses Dilindungi</title>
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <style>
                body { background: #16181A; background-image: linear-gradient(to right, rgba(255,255,255,0.04) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.04) 1px, transparent 1px); background-size: 36px 36px; color: #F3F4F6; font-family: system-ui, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 24px; }
                .card { background: rgba(28,31,34,0.92); border: 1px solid #2A2E33; border-radius: 14px; max-width: 420px; width: 100%; padding: 28px; text-align: center; }
                p { color: #9CA3AF; font-size: 14px; line-height: 1.5; }
                a { display: inline-block; margin-top: 16px; background: #0F766E; color: #fff; text-decoration: none; padding: 10px 18px; border-radius: 8px; font-size: 14px; font-weight: 600; }
            </style>
        </head>
        <body>
            <div class="card">
                <h2 style="margin:0 0 8px">QR Bot Utama Dilindungi</h2>
                <p style="margin:0;color:#64748B;font-size:14px;line-height:1.5">Silakan masuk ke Dashboard Owner untuk memindai QR atau membuat Kode Pairing bot utama.</p>
                <a href="/">Buka Dashboard Owner</a>
            </div>
        </body>
        </html>
    `);
}

// JALANKAN SERVER SATU KALI SAJA
app.listen(PORT, "0.0.0.0", () => {
    console.log(`🌐 Server jalan di port ${PORT}`);
    updatePrayerTimes().catch(() => {});
});

let isStartingBot = false;
let manualStopRequested = false;
let reconnectTimeout = null;
let qcSchedulerInterval = null;

function clearReconnectTimer() {
    if (reconnectTimeout) {
        clearTimeout(reconnectTimeout);
        reconnectTimeout = null;
    }
}

function scheduleReconnect(delayMs = 5000) {
    if (manualStopRequested || reconnectTimeout) return;
    reconnectTimeout = setTimeout(() => {
        reconnectTimeout = null;
        startBot().catch(err => console.warn("⚠️ Gagal reconnect WhatsApp:", err?.message || err));
    }, delayMs);
    if (typeof reconnectTimeout.unref === "function") reconnectTimeout.unref();
}

function stopBot() {
    manualStopRequested = true;
    global.BOT_ACTIVE = false;
    qrGlobal = "";
    mainPairingCode = "";
    mainPairingPhone = "";
    mainPairingAt = 0;
    clearReconnectTimer();
    if (qcSchedulerInterval) {
        clearInterval(qcSchedulerInterval);
        qcSchedulerInterval = null;
    }
    if (global.qrResetTimeout) {
        clearTimeout(global.qrResetTimeout);
        global.qrResetTimeout = null;
    }
    fs.writeFileSync("bot_status.txt", "OFFLINE");
    if (sock) {
        const oldSock = sock;
        sock = null;
        try {
            oldSock.ev.removeAllListeners();
        } catch {}
        try {
            oldSock.end(new Error("Stopped via dashboard"));
        } catch {}
    }
}

async function startBot() {
    if (isStartingBot) return;
    if (global.BOT_ACTIVE && sock) {
        console.log("⚠️ Bot sudah aktif");
        return;
    }

    manualStopRequested = false;
    lastDisconnectReason = "";
    clearReconnectTimer();
    isStartingBot = true;
    global.BOT_ACTIVE = true;
    try { fs.writeFileSync("bot_status.txt", "RUNNING"); } catch {}

    try {
        await new Promise(r => setTimeout(r, 800));
        if (manualStopRequested) return;

        const sessionDir = path.resolve("./session");
        fs.mkdirSync(sessionDir, { recursive: true });
        console.log("💾 Menggunakan sesi lokal disk di ./session");

        const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
        let version = cachedBaileysVersion;
        if (!version) {
            try {
                const latest = await Promise.race([
                    fetchLatestBaileysVersion(),
                    new Promise((_, reject) => setTimeout(() => reject(new Error("Baileys version timeout")), 4000))
                ]);
                if (latest?.version) {
                    version = latest.version;
                    cachedBaileysVersion = version;
                }
            } catch (verErr) {
                console.warn("⚠️ Gagal mengambil versi terbaru Baileys, lanjut pakai default:", verErr?.message || verErr);
            }
        }

        if (manualStopRequested) return;
        if (sock) {
            const staleSock = sock;
            sock = null;
            try { staleSock.ev.removeAllListeners(); } catch {}
            try { staleSock.end(new Error("Replaced by new socket")); } catch {}
        }

        global.BOT_ACTIVE = true;
        fs.writeFileSync("bot_status.txt", "RUNNING");
        const sentMessageCache = new Map();
        const botSentIds = new Set();
        const currentSock = makeWASocket({
            ...(version ? { version } : {}),
            logger: customLogger,
            auth: state,

            browser: Browsers.ubuntu('Chrome'),

            // koneksi stabil (jaga koneksi tetap hidup di VPS & hindari trigger spam online terus)
            connectTimeoutMs: 60000,
            defaultQueryTimeoutMs: 60000,
            keepAliveIntervalMs: 25000,
            retryRequestDelayMs: 500,

            // performa
            markOnlineOnConnect: false,
            syncFullHistory: false,
            emitOwnEvents: false,
            cachedGroupMetadata: async (jid) => groupMetaCache[jid]?.data || groupMetaCache[jid],
            getMessage: async (key) => (key?.id ? sentMessageCache.get(key.id) : undefined),

            // anti crash
            generateHighQualityLinkPreview: false,

            patchMessageBeforeSending: (message) => {
                return message
            }
        });
        currentSock._botSentIds = botSentIds;
        const rawSendMessage = currentSock.sendMessage.bind(currentSock);
        currentSock.sendMessage = async (...args) => {
            const res = await rawSendMessage(...args);
            try {
                recordOutgoingMessage(1);
                const msgId = res?.key?.id;
                if (msgId) {
                    botSentIds.add(msgId);
                    if (botSentIds.size > 1000) {
                        const oldest = botSentIds.values().next().value;
                        if (oldest !== undefined) botSentIds.delete(oldest);
                    }
                    if (res?.message) {
                        sentMessageCache.set(msgId, res.message);
                        if (sentMessageCache.size > 500) {
                            const oldestKey = sentMessageCache.keys().next().value;
                            if (oldestKey !== undefined) sentMessageCache.delete(oldestKey);
                        }
                    }
                }
            } catch {}
            return res;
        };
        sock = currentSock;
        isStartingBot = false;


    
    // ======================
    // WHATSAPP CONNECTION
    // ======================

    let credsWriteChain = Promise.resolve();
    sock.ev.on("creds.update", () => {
        credsWriteChain = credsWriteChain
            .then(() => saveCreds())
            .catch(err => console.warn("⚠️ Gagal simpan creds.json:", err?.message || err));
    });

    sock.ev.on("connection.update", async (update) => {
        const { connection, lastDisconnect, qr } = update;

        // ======================
        // GENERATE QR CODE
        // ======================

        if (qr) {
            qrGlobal = qr;
            console.log("📱 QR WhatsApp siap dipindai di dashboard.");

            if (process.env.FLASK_QR_URL) {
                try {
                    const qrImage = await qrcode.toDataURL(qr);
                    await fetch(`${process.env.FLASK_QR_URL}/set-qr`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ qr: qrImage })
                    });
                } catch {}
            }

            // QR EXPIRED TIMEOUT
            if (global.qrResetTimeout) {
                clearTimeout(global.qrResetTimeout);
            }

            global.qrResetTimeout = setTimeout(() => {
                if (sock && !sock.user && (!mainPairingCode || (Date.now() - mainPairingAt) > 120000)) {
                    console.log("🔄 QR kedaluwarsa, meminta QR baru...");
                    sock.end(new Error("QR Expired Timeout"));
                }
            }, 45000);
        }
        
        // ======================
        // CONNECTION CLOSED
        // ======================

        if (connection === "close") {
            if (sock !== currentSock) return;
            sock = null;

            if (global.qrResetTimeout) {
                clearTimeout(global.qrResetTimeout);
                global.qrResetTimeout = null;
            }

            const statusCode =
                lastDisconnect?.error?.output?.statusCode || lastDisconnect?.error?.message || "closed";

            console.log("❌ Koneksi terputus:", statusCode);

            if (manualStopRequested || statusCode === "Stopped via dashboard") {
                global.BOT_ACTIVE = false;
                lastDisconnectReason = "Dihentikan manual";
                fs.writeFileSync("bot_status.txt", "OFFLINE");
                console.log("🛑 Bot dihentikan manual.");
            } else if (statusCode === DisconnectReason.connectionReplaced || Number(statusCode) === 440) {
                global.BOT_ACTIVE = false;
                lastDisconnectReason = "Sesi dipakai proses lain (440)";
                fs.writeFileSync("bot_status.txt", "OFFLINE");
                console.log("⚠️ Sesi dipakai di tempat lain / proses ganda (440). Hentikan proses duplikat lalu jalankan lagi.");
            } else if (statusCode === DisconnectReason.loggedOut || Number(statusCode) === 401) {
                lastDisconnectReason = "Sesi logout (401) — membuat QR baru...";
                console.log("⚠️ Sesi WhatsApp logout (401). Mereset ./session dan membuat QR baru...");
                try {
                    const credsPath = path.resolve("./session/creds.json");
                    if (fs.existsSync(credsPath)) {
                        fs.copyFileSync(credsPath, path.resolve("./session_loggedout_backup.json"));
                    }
                    fs.rmSync(path.resolve("./session"), { recursive: true, force: true });
                    fs.mkdirSync(path.resolve("./session"), { recursive: true });
                } catch {}
                global.BOT_ACTIVE = true;
                fs.writeFileSync("bot_status.txt", "RUNNING");
                scheduleReconnect(2000);
            } else {
                lastDisconnectReason = `Menghubungkan ulang (${statusCode})`;
                global.BOT_ACTIVE = true;
                fs.writeFileSync("bot_status.txt", "RUNNING");
                console.log("🔄 Mencoba menghubungkan ulang...");
                scheduleReconnect(5000);
            }
        }

        // ======================
        // CONNECTION OPEN
        // ======================

        if (connection === "open") {
            console.log("✅ WhatsApp berhasil terhubung!");

            qrGlobal = "";
            mainPairingCode = "";
            mainPairingPhone = "";
            mainPairingAt = 0;
            lastDisconnectReason = "";
            global.BOT_ACTIVE = true;
            fs.writeFileSync("bot_status.txt", "RUNNING");

            if (global.qrResetTimeout) {
                clearTimeout(global.qrResetTimeout);
                global.qrResetTimeout = null;
            }

            const t = setTimeout(() => updateGroupCache().catch(() => {}), 15000);
            if (typeof t.unref === 'function') t.unref();
            startScheduler();
            startSteviaReminderScheduler(sock);
            startSteviaProactiveScheduler(sock, {
                getPrivatePrefs: () => getChatAiPrefs(ALL_PRIVATE_CHATS_KEY),
                isAngryUser: (cid) => isUserInAngryMode(cid, cid)
            });
            startSteviaChannelPromoScheduler(sock, {
                getTargetGroups: () => (groupCache.length ? [...groupCache] : []),
                getGroupMeta: (gid) => groupMetaCache[gid] || null,
                getGroupConfig: () => getGroupConfig()
            });
            startSteviaChannelAutoPostScheduler(sock);
            startGroupAutoScheduleScheduler(sock);
        }
    });

    // ======================
    // Incoming Call & Video Call Handler (Tolak Otomatis + Smart VN + Auto-Blokir)
    // ======================
    sock.ev.on("call", async (callEvents) => {
        if (!global.BOT_ACTIVE || !Array.isArray(callEvents)) return;
        for (const call of callEvents) {
            if (!call || !call.id || !call.from) continue;
            // Hanya tangani panggilan masuk ('offer')
            if (call.status === "offer") {
                try {
                    // 1. Langsung tolak panggilan
                    await sock.rejectCall(call.id, call.from);
                    console.log(`📵 Panggilan ${call.isVideo ? "Video" : "Suara"} dari ${call.from} langsung ditolak.`);
                } catch (rejErr) {
                    console.warn(`⚠️ Gagal rejectCall ${call.id}:`, rejErr.message);
                }

                // 2. Balas VN alasan adaptif, ancaman di ke-4x, auto-blokir nomor di ke-5x berturut-turut
                handleIncomingCallReject({ sock, call }).catch(err => {
                    console.error("❌ Gagal proses penolakan call Stevia:", err?.message || err);
                });
            }
        }
    });
    
    
    // ======================
    // QC scheduler
    // ======================
    if (qcSchedulerInterval) clearInterval(qcSchedulerInterval);
    qcSchedulerInterval = setInterval(async () => {
        if (!global.BOT_ACTIVE || !sock) return;
        if (!fs.existsSync('./database/qc.json')) return;
        const qcData = JSON.parse(fs.readFileSync('./database/qc.json'));
        const now = new Date();
        const jam = now.toTimeString().slice(0, 5);

        for (const groupId in qcData) {
            const qcs = qcData[groupId];
            const qcNow = qcs.filter(q => q.time === jam);
            if (qcNow.length === 0) continue;

            try {
                const metadata = await getGroupMetadataSafe(sock, groupId);
                if (!metadata) continue;
                const mentions = metadata.participants.map(p => p.id);

                for (const qc of qcNow) {
                    const text = `╭──📢 ${qc.title.toUpperCase()} ──⬣\n│ 🕒 ${qc.time}\n╰─────────────⭓\n${qc.content}`;
                    await safeSendMessage(sock, groupId, { text, mentions });
                }
            } catch (err) { console.error(`❌ Gagal kirim QC ke grup ${groupId}:`, err.message); }
        }
    }, 60 * 1000);
    if (typeof qcSchedulerInterval.unref === 'function') qcSchedulerInterval.unref();

    function isSelfBotParticipant(entry) {
        const botTargets = [sock?.user?.id, sock?.user?.lid].filter(Boolean);
        if (!botTargets.length) return false;
        const candidates = typeof entry === "string"
            ? [entry]
            : [entry?.id, entry?.phoneNumber, entry?.lid].filter(Boolean);
        for (const cand of candidates) {
            for (const target of botTargets) {
                try {
                    if (areJidsSameUser(cand, target)) return true;
                } catch {}
                const candUser = String(cand).split("@")[0].split(":")[0];
                const targetUser = String(target).split("@")[0].split(":")[0];
                if (candUser && targetUser && candUser === targetUser) return true;
            }
        }
        return false;
    }

    // ======================
    // Group join via invite / link (groups.upsert)
    // ======================
    sock.ev.on("groups.upsert", async (groups) => {
        if (!isReady || !global.BOT_ACTIVE || !Array.isArray(groups)) return;
        for (const grp of groups) {
            const gid = grp?.id;
            if (!gid || !gid.endsWith("@g.us")) continue;
            if (groupCache.includes(gid)) continue;
            const includesSelf = !Array.isArray(grp.participants) || !grp.participants.length
                ? true
                : grp.participants.some(p => isSelfBotParticipant(p));
            if (!includesSelf) continue;
            groupCache.push(gid);
            const introTimer = setTimeout(() => {
                sendGroupJoinIntroVn({ sock, groupId: gid }).catch(() => {});
            }, 2500);
            if (typeof introTimer.unref === "function") introTimer.unref();
        }
    });

    // ======================
    // Group participant update
    // ======================
    sock.ev.on("group-participants.update", async (update) => {
        if (!isReady || !global.BOT_ACTIVE) return;

        const { id, participants, action } = update;
        delete groupMetaCache[id];

        try {

            const groupMeta = await getGroupMetadataSafe(sock, id)
            if (!groupMeta) return

            const groupName = groupMeta.subject

            if (action === "add" && Array.isArray(participants) && participants.some(p => isSelfBotParticipant(p))) {
                if (!groupCache.includes(id)) groupCache.push(id);
                const introTimer = setTimeout(() => {
                    sendGroupJoinIntroVn({ sock, groupId: id }).catch(() => {});
                }, 2500);
                if (typeof introTimer.unref === "function") introTimer.unref();
            }

            if (action === "add" && Array.isArray(participants)) {
                for (const p of participants) {
                    if (isSelfBotParticipant(p)) continue;
                    const participantObj = typeof p === "object" ? p : null;
                    const participant = typeof p === "string" ? p : (p?.id || p?.phoneNumber || p?.lid || "");
                    if (!participant) continue;
                    recordRecentGroupJoin(id, participant, participantObj?.phoneNumber || "");
                }
            }

            const groupConfig = getGroupConfig()

            if (!groupConfig[id]?.notif) return

            for (const p of participants) {
                if (isSelfBotParticipant(p)) continue;

                const participantObj = typeof p === "object" ? p : null
                const participant = typeof p === "string" ? p : (p?.id || p?.phoneNumber || p?.lid || "")
                if (!participant) continue
                const phoneNumber = participantObj?.phoneNumber || ""
                const userTag = `@${participant.split("@")[0].split(":")[0]}`

                if (action !== "add" && action !== "remove") continue

                const template = action === "add"
                    ? (groupConfig[id]?.introcard || defaultIntroCard)
                    : (groupConfig[id]?.outcard || defaultOutCard)
                const caption = renderIntroCard(template, { userTag, groupName }).replace(/\\n/g, '\n')

                // Resolve nama asli member + nomor telepon (username tampil utama, nomor kecil di samping)
                const { displayName, username, phoneDisplay, fetchJid } = await resolveMemberDisplayName({
                    sock,
                    participant,
                    phoneNumber,
                    participantObj,
                    groupMeta,
                    action
                })

                let ppBuffer = null
                try {
                    const ppUrl = await sock.profilePictureUrl(fetchJid, "image")
                    if (ppUrl) {
                        const res = await axios.get(ppUrl, { responseType: "arraybuffer", timeout: 10000 })
                        ppBuffer = Buffer.from(res.data)
                    }
                } catch {}

                let cardBuffer = null
                try {
                    cardBuffer = await generateGroupEventCard({
                        action,
                        userName: username || displayName,
                        userPhone: phoneDisplay || '',
                        groupName,
                        memberCount: groupMeta.participants?.length || 0,
                        ppBuffer
                    })
                } catch (cardErr) {
                    console.error("❌ Gagal render group event card:", cardErr.message)
                }

                if (cardBuffer) {
                    await safeSendMessage(sock, id, {
                        image: cardBuffer,
                        caption,
                        mentions: [participant]
                    })
                } else {
                    await safeSendMessage(sock, id, {
                        text: caption,
                        mentions: [participant]
                    })
                }
            }

        } catch (e) {
            console.error("❌ Error handle group update:", e)
        }
    })

    // ======================
    // Messages (Multi-command concurrent dispatcher)
    // ======================
    const MAX_CONCURRENT_HANDLERS = 20
    let activeHandlers = 0
    const queue = []
    const recentProcessedMsgIds = new Map()

    const processSingleMessage = async (m) => {
        try {
            // jalankan anti status dulu (khusus grup berfitur antistatus / status@broadcast)
            await antiStatusMention({
                sock,
                msg: m,
                groupConfig: getGroupConfig()
            })

            // ❌ CEK BOT ACTIVE SEBELUM HANDLER
            const rawBody = extractCleanMessageText(m).trim();
            const isCommand = Boolean(rawBody && ['!', '.', '/', '#'].includes(rawBody[0]));
            if (!global.BOT_ACTIVE && isCommand) {
                await sock.sendMessage(m.key.remoteJid, {
                    text: '⚠️ Bot sedang OFF. Tidak bisa menerima command.'
                });
                return;
            }

            // baru handler utama (berjalan paralel per pesan agar multi-command tidak saling tunggu)
            await messageHandler(m, sock)
        } catch (e) {
            console.log("Handler error:", e)
        }
    }

    const drainQueue = () => {
        while (activeHandlers < MAX_CONCURRENT_HANDLERS && queue.length > 0) {
            const m = queue.shift()
            activeHandlers++
            processSingleMessage(m).finally(() => {
                activeHandlers--
                drainQueue()
            })
        }
    }

    sock.ev.on('contacts.upsert', (contacts) => {
        try { rememberContactsBatch(contacts) } catch {}
    })

    sock.ev.on('contacts.update', (contacts) => {
        try { rememberContactsBatch(contacts) } catch {}
    })

    sock.ev.on('lid-mapping.update', (pair) => {
        try {
            if (pair?.lid && pair?.pn) rememberLidPhonePair(pair.lid, pair.pn)
        } catch {}
    })

    sock.ev.on('messages.upsert', async ({ messages }) => {
        if (!Array.isArray(messages) || !messages.length) return
        const now = Date.now()
        if (recentProcessedMsgIds.size > 1500) {
            for (const [k, exp] of recentProcessedMsgIds.entries()) {
                if (exp <= now) recentProcessedMsgIds.delete(k)
            }
        }

        for (const msg of messages) {
            if (!msg) continue
            try { rememberMessagePushName(msg) } catch {}
            if (!msg.message) continue
            const msgId = msg.key?.id
            if (msgId) {
                if (botSentIds.has(msgId)) continue
                const prevExp = recentProcessedMsgIds.get(msgId)
                if (prevExp && prevExp > now) continue
                recentProcessedMsgIds.set(msgId, now + 60_000)
            }

            try { rememberStatusPermission(msg) } catch {}

            const remoteJid = msg.key?.remoteJid || ''
            if (!remoteJid || remoteJid === 'status@broadcast' || remoteJid.endsWith('@newsletter') || remoteJid.endsWith('@broadcast')) {
                continue
            }

            // Jangan blok groupStatusMentionMessage meskipun dikirim bersama batch lain
            const hasGroupStatus = Boolean(
                msg.isGroupStatus ||
                msg.message?.groupStatusMentionMessage ||
                msg.message?.groupStatusMessageV2 ||
                msg.message?.groupStatusMessage ||
                msg.message?.ephemeralMessage?.message?.groupStatusMentionMessage
            )

            const msgTextTrimmed = extractCleanMessageText(msg).trim()
            const isExplicitFromMeCmd = /^[.!/#][a-zA-Z0-9_]/.test(msgTextTrimmed)
            const isSelfChat = Boolean(
                (sock?.user?.id && areJidsSameUser(remoteJid, sock.user.id)) ||
                (sock?.user?.lid && areJidsSameUser(remoteJid, sock.user.lid))
            )
            // Simpan sementara media sekali lihat (private, self-chat & grup, termasuk fromMe dari perangkat tertaut)
            // agar .rvo tetap bisa membuka walau WhatsApp menghapus mediaKey di reply
            cacheViewOnceMessage(sock, msg).catch(() => {})

            if (!hasGroupStatus && msg.key?.fromMe && !(isExplicitFromMeCmd && isSelfChat)) continue

            // Tangani Anti-Delete (REVOKE) & simpan sementara pesan grup bila fitur antidelete aktif
            if (remoteJid.endsWith('@g.us') && !msg.key?.fromMe) {
                const isRevoke = Boolean(
                    msg.message?.protocolMessage?.type === 0 ||
                    msg.message?.protocolMessage?.type === 'REVOKE' ||
                    msg.message?.ephemeralMessage?.message?.protocolMessage?.type === 0 ||
                    msg.message?.ephemeralMessage?.message?.protocolMessage?.type === 'REVOKE'
                )
                if (isRevoke) {
                    handlePossibleRevokeMessage(sock, msg).catch(() => {})
                    continue
                }
                cacheMessageForAntiDelete(sock, msg).catch(() => {})
            }

            if (!msg.key?.fromMe) {
                try { recordIncomingMessage(1) } catch {}
            }

            queue.push(msg)
        }

        drainQueue()
    })
    } catch (startErr) {
        global.BOT_ACTIVE = false;
        fs.writeFileSync("bot_status.txt", "OFFLINE");
        console.error("❌ Gagal memulai koneksi WhatsApp:", startErr?.message || startErr);
        scheduleReconnect(5000);
    } finally {
        isStartingBot = false;
    }
}

function updateStatusFile(status) {
    try {
        fs.writeFileSync('./bot_status.txt', status, 'utf8');
    } catch (err) {
        console.error("❌ Gagal memperbarui status:", err.message);
    }
}

setInterval(() => {

    if (!fs.existsSync("command_queue.txt")) return

    const data = fs.readFileSync("command_queue.txt", "utf8").trim()

    if (!data) return

    const commands = data.split("\n")

    const remaining = []

    commands.forEach(cmd => {

        cmd = cmd.trim()

        if (!cmd) return

        console.log("📥 CMD:", cmd)

        if (cmd.startsWith("!startbot")) {

            startBot()
            return

        }

        if (cmd.startsWith("!stopbot")) {

            stopBot()
            return

        }

        // command lain biarkan
        remaining.push(cmd)

    })

    fs.writeFileSync("command_queue.txt", remaining.join("\n"))

}, 60000)
// ======================
// Tampilan awal di console
// ======================
console.clear();
console.log(chalk.cyan(figlet.textSync("STEVIA", { horizontalLayout: "default" })));
console.log(chalk.green(`⏰ ${moment().format("LLLL")}`));
console.log(chalk.yellow("🔄 Memulai bot..."));

let steviaPrewarmScheduled = false;
function scheduleSteviaPrewarm() {
    if (steviaPrewarmScheduled) return;
    steviaPrewarmScheduled = true;
    const timer = setTimeout(async () => {
        try {
            await prewarmLocalAI();
        } catch {}
        try {
            await prewarmTtsEngines();
        } catch {}
    }, 3000);
    if (typeof timer.unref === 'function') timer.unref();
}

// ======================
// Jalankan bot & shutdown rapi saat PM2 restart
// ======================
let shuttingDown = false;
async function gracefulShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`🛑 Menerima sinyal ${signal}, menutup koneksi WhatsApp dengan rapi...`);
    try {
        clearReconnectTimer();
        shutdownAllSubBots();
        if (sock) {
            try { sock.ws?.close(); } catch {}
        }
        await new Promise(r => setTimeout(r, 400));
    } catch {}
    process.exit(0);
}
process.on("SIGINT", () => { gracefulShutdown("SIGINT"); });
process.on("SIGTERM", () => { gracefulShutdown("SIGTERM"); });

startBot();
scheduleSteviaPrewarm();
const subBootTimer = setTimeout(() => {
    bootActiveSubBots().catch(err => console.warn("⚠️ Gagal menyalakan sub-bot aktif:", err?.message || err));
}, 4000);
if (typeof subBootTimer.unref === "function") subBootTimer.unref();
