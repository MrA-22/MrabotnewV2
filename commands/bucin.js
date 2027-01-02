import { getAllUserData, setAllUserData } from "../lib/userDB.js";
import {
    resolveTargetIdentity,
    resolveRegisteredSender,
    resolveRegisteredTarget,
    isUserRegistered,
    appendUniqueUserIds
} from "../moduls/user.js";
import { generateCoupleCard, fetchProfileBuffer } from "../lib/coupleCard.js";

const PENDING_TTL_MS = 10 * 60 * 1000;
const pendingAjakan = new Map(); // targetNum -> { pengajakNum, pengajakJid, targetJid, from, expiresAt }
const pendingPutus = new Map();  // targetNum -> { pengajakNum, pengajakJid, targetJid, from, expiresAt }

const COUPLE_GIFTS = Object.freeze([
    { id: "bunga", emoji: "💐", name: "Buket Mawar", price: 25_000, points: 15, xp: 8 },
    { id: "coklat", emoji: "🍫", name: "Coklat Artisan", price: 45_000, points: 28, xp: 14 },
    { id: "boneka", emoji: "🧸", name: "Boneka Teddy", price: 85_000, points: 55, xp: 24 },
    { id: "cincin", emoji: "💍", name: "Cincin Permata", price: 200_000, points: 135, xp: 50 },
    { id: "liburan", emoji: "✈️", name: "Liburan Romantis", price: 500_000, points: 360, xp: 110 }
]);

const ANNIV_MILESTONES = Object.freeze([
    { days: 7, label: "1 Minggu", bonusSaldo: 50_000, bonusXp: 25 },
    { days: 14, label: "2 Minggu", bonusSaldo: 75_000, bonusXp: 35 },
    { days: 30, label: "1 Bulan", bonusSaldo: 150_000, bonusXp: 60 },
    { days: 60, label: "2 Bulan", bonusSaldo: 250_000, bonusXp: 90 },
    { days: 100, label: "100 Hari", bonusSaldo: 400_000, bonusXp: 150 },
    { days: 180, label: "6 Bulan", bonusSaldo: 650_000, bonusXp: 220 },
    { days: 365, label: "1 Tahun", bonusSaldo: 1_500_000, bonusXp: 500 }
]);

function getLoveInfo(u1, u2) {
    const pts = Math.max(Number(u1?.lovePoints) || 0, Number(u2?.lovePoints) || 0);
    const level = Math.max(1, Math.floor(pts / 100) + 1);
    let title = "PDKT Hangat";
    if (level >= 15) title = "Legenda Cinta";
    else if (level >= 10) title = "Soulmate";
    else if (level >= 6) title = "Pasangan Idaman";
    else if (level >= 3) title = "Pasangan Manis";
    else if (level >= 2) title = "Makin Dekat";
    return { points: pts, level, title };
}

function checkAnniversaryMilestone(u1, u2, days) {
    if (days === null || days === undefined) return null;
    const reached = ANNIV_MILESTONES.filter((m) => days >= m.days);
    if (!reached.length) return null;
    const latest = reached[reached.length - 1];
    const lastClaimed = Math.max(Number(u1?.lastAnnivMilestone) || 0, Number(u2?.lastAnnivMilestone) || 0);
    if (latest.days <= lastClaimed) return null;

    for (const u of [u1, u2]) {
        if (!u) continue;
        u.lastAnnivMilestone = latest.days;
        u.saldo = (Number(u.saldo) || 0) + latest.bonusSaldo;
        u.xp = (Number(u.xp) || 0) + latest.bonusXp;
    }
    return latest;
}

function getNextMilestone(days = 0) {
    return ANNIV_MILESTONES.find((m) => m.days > (Number(days) || 0)) || null;
}

function formatRpBucin(val = 0) {
    return `Rp ${Math.max(0, Math.floor(Number(val) || 0)).toLocaleString("id-ID")}`;
}

const BUCIN_QUOTES = [
    "Aku nggak butuh WiFi kencang, yang penting koneksiku sama kamu nggak pernah putus.",
    "Kalau kamu jadi notifikasi, kamu satu-satunya yang nggak akan pernah aku mute.",
    "Kamu tahu bedanya kamu sama kopi? Kopi bikin melek, kamu bikin aku betah melek mikirin kamu.",
    "Cinta aku ke kamu itu kayak bug di malam Jumat — susah hilang dan selalu kepikiran.",
    "Aku bukan fotografer, tapi aku selalu bisa membayangkan masa depan kita berdua.",
    "Kamu kayak charger HP, baru dekat sebentar aja energiku langsung 100%.",
    "Biar waktu yang jalan, asal kamu tetap di sampingku aja.",
    "Aku nggak pandai bikin puisi, tapi aku jago banget bikin kamu senyum (semoga).",
    "Kalau kangen bisa ditukar saldo, aku udah jadi sultan dari kemarin.",
    "Kamu itu alasan kenapa layar HP sering aku cek padahal belum bunyi.",
    "Dunia boleh sibuk, tapi tenangku cuma ada pas ngobrol sama kamu.",
    "Aku nggak cari yang sempurna, cukup yang bikin aku malas nyari yang lain — kayak kamu.",
    "Kalau senyummu ada pajaknya, kayaknya negara ini udah lunas utangnya.",
    "Jangan jauh-jauh ya, sinyal kangenku gampang drop kalau nggak dekat kamu.",
    "Kamu kayak lagu favorit: diulang seribu kali pun nggak pernah bosan.",
    "Di antara ribuan chat masuk, nama kamu selalu jadi yang paling aku tunggu.",
    "Nggak usah heran kenapa langit cerah, mungkin lagi ikut senang lihat kamu senyum.",
    "Kalau hati ada GPS-nya, tujuannya pasti otomatis ke rumah kamu.",
    "Aku rela jadi alarm tiap pagi, asal yang bangun pertama kali selalu dengar suara aku.",
    "Cukup satu pesan singkat dari kamu buat bikin hari yang berantakan jadi rapi lagi.",
    "Kamu itu tipe orang yang bikin aku sadar: ternyata sabar menunggu itu nggak sia-sia.",
    "Kalau harus milih antara tidur cepat atau chat sama kamu, bantal pun aku tinggalin."
];

const GOMBAL_LIST = [
    "Tahu nggak kenapa bintang cuma muncul malam hari? Soalnya siangnya kalah bersinar sama kamu.",
    "Kamu punya peta nggak? Aku barusan tersesat di tatapan kamu.",
    "Kamu nggak capek ya? Dari tadi lari-lari terus di pikiran aku.",
    "Kalau aku jadi angka, aku mau jadi angka 1… biar nggak ada duanya di hati kamu.",
    "Kaki kamu sakit nggak? Abis jatuh dari surga soalnya.",
    "Awan aja bisa berubah bentuk, masa perasaan kamu ke aku nggak mau berubah jadi sayang?",
    "Kamu suka matematika nggak? Kalau aku suka banget… terutama pas ngitung hari menuju jadian sama kamu.",
    "Pantesan tadi hawanya dingin, ternyata kamu lagi jauh dari aku.",
    "Kamu kayak password WiFi: bikin aku pengen dekat biar bisa nyambung terus.",
    "Jangan kebanyakan minum manis ya, soalnya kamu sendiri udah kelebihan manis.",
    "Kalau kamu buku, kamu pasti halaman favorit yang nggak pernah bosan aku baca ulang.",
    "Aku nggak butuh kompas buat cari arah pulang, soalnya pulang terbaik itu di kamu.",
    "Tahu bedanya bulan sama kamu? Bulan menerangi malam, kalau kamu menerangi hari-hariku.",
    "Boleh pinjam pulpen? Aku mau nulis nama kamu di daftar orang paling spesial.",
    "Eh, HP kamu rusak ya? Soalnya namamu nggak muncul di panggilan masukku dari tadi."
];

function cleanNum(jid = "") {
    return String(jid || "")
        .replace(/@s\.whatsapp\.net$/i, "")
        .replace(/@lid$/i, "")
        .replace(/@c\.us$/i, "")
        .replace(/:\d+$/, "")
        .replace(/\D/g, "");
}

function toJid(raw = "") {
    const str = String(raw || "").trim();
    if (!str) return "";
    if (str.includes("@lid")) return str.replace(/:\d+@/, "@");
    const num = cleanNum(str);
    return num ? `${num}@s.whatsapp.net` : "";
}

function formatBucinCard(emoji, title, lines = []) {
    const body = lines.map(l => (l ? `> ${l}` : ">")).join("\n");
    return `${emoji} *${title}*\n${body}`;
}

function cleanupExpired() {
    const now = Date.now();
    for (const [key, val] of pendingAjakan.entries()) {
        if (!val || val.expiresAt <= now) pendingAjakan.delete(key);
    }
    for (const [key, val] of pendingPutus.entries()) {
        if (!val || val.expiresAt <= now) pendingPutus.delete(key);
    }
}

function getMessageText(msg, args) {
    const raw = msg?.message?.conversation
        || msg?.message?.extendedTextMessage?.text
        || msg?.message?.imageMessage?.caption
        || msg?.message?.videoMessage?.caption
        || "";
    if (raw) return raw.trim();
    return Array.isArray(args) ? args.join(" ").trim() : String(args || "").trim();
}

function findPendingByKeys(map, keys = []) {
    for (const k of keys) {
        if (k && map.has(k)) return { mapKey: k, entry: map.get(k) };
    }
    return null;
}

function calcDaysSince(isoOrDate) {
    if (!isoOrDate) return null;
    const ts = Date.parse(isoOrDate);
    if (!Number.isFinite(ts)) {
        // Parse format DD/MM/YYYY dari toLocaleDateString("id-ID")
        const parts = String(isoOrDate).split(/[\/\-]/).map(Number);
        if (parts.length === 3 && parts[0] <= 31 && parts[1] <= 12 && parts[2] >= 2000) {
            const parsed = new Date(parts[2], parts[1] - 1, parts[0]).getTime();
            if (Number.isFinite(parsed)) {
                return Math.max(0, Math.floor((Date.now() - parsed) / 86400000));
            }
        }
        return null;
    }
    return Math.max(0, Math.floor((Date.now() - ts) / 86400000));
}

function isPartnerMatch(data, targetNum, targetKey) {
    const p = cleanNum(data?.pasangan || "");
    if (!p) return false;
    return p === targetNum || p === cleanNum(targetKey);
}

function resolveDisplayName(userObj, fallbackNum = "") {
    const n = String(userObj?.name || userObj?.pushName || "").trim();
    if (n) return n;
    return fallbackNum ? `+${fallbackNum}` : "Kamu";
}

async function sendCoupleCardMessage(sock, from, msg, {
    user1Obj,
    user2Obj,
    user1Num,
    user2Num,
    user1Jid,
    user2Jid,
    dateLabel,
    daysTogether,
    loveLevel = 1,
    lovePoints = 0,
    loveTitle = "",
    isJustStarted = false,
    caption,
    mentions = []
}) {
    const botName = sock?._botContext?.getBotName?.() || sock?._botContext?.botName || "Stevia";
    try {
        const [pp1Buffer, pp2Buffer] = await Promise.all([
            fetchProfileBuffer(sock, user1Jid),
            fetchProfileBuffer(sock, user2Jid)
        ]);
        const cardBuffer = await generateCoupleCard({
            user1Name: resolveDisplayName(user1Obj, user1Num),
            user2Name: resolveDisplayName(user2Obj, user2Num),
            pp1Buffer,
            pp2Buffer,
            dateLabel: dateLabel || "-",
            daysTogether: daysTogether ?? 0,
            loveLevel,
            lovePoints,
            loveTitle,
            isJustStarted,
            botName
        });
        await sock.sendMessage(from, {
            image: cardBuffer,
            caption,
            mentions
        }, { quoted: msg });
        return;
    } catch (err) {
        console.warn("⚠️ Gagal render Couple Card, fallback ke teks:", err?.message || err);
    }
    await sock.sendMessage(from, { text: caption, mentions }, { quoted: msg });
}

export const bucinCommands = async (sock, msg, from, sender, cmd, args) => {
    cleanupExpired();

    const text = getMessageText(msg, args);
    const lowerText = text.toLowerCase().trim();
    const senderRaw = msg?.key?.participant || msg?.participant || sender || from;
    const senderAlt = msg?.key?.participantAlt || msg?.participantAlt || "";
    const senderNum = cleanNum(senderAlt) || cleanNum(senderRaw) || cleanNum(sender);
    const senderJid = toJid(senderAlt) || toJid(senderRaw) || toJid(sender);
    const botNum = cleanNum(sock?.user?.id || "");
    const botLidNum = cleanNum(sock?.user?.lid || "");

    // === QUOTES BUCIN / GOMBAL ===
    if (cmd === "bucin" || cmd === "gombal") {
        const pool = cmd === "gombal" ? GOMBAL_LIST : BUCIN_QUOTES;
        const pick = pool[Math.floor(Math.random() * pool.length)];
        const label = cmd === "gombal" ? "GOMBALAN MANIS" : "KATA BUCIN";
        await sock.sendMessage(from, {
            text: formatBucinCard(cmd === "gombal" ? "😘" : "💗", label, [
                `"${pick}"`,
                "",
                `Kirim lagi: \`!${cmd}\``
            ])
        }, { quoted: msg });
        return true;
    }

    // === CEK STATUS PASANGAN ===
    if (["pasangan", "statuscinta", "jadian"].includes(cmd)) {
        const userDB = getAllUserData();
        const senderRes = await resolveRegisteredSender(sock, from, msg, userDB, { extraSender: sender });
        if (senderRes.idsChanged) setAllUserData(userDB);
        if (!senderRes.userKey || !senderRes.registered) {
            await sock.sendMessage(from, {
                text: formatBucinCard("⚠️", "BELUM TERDAFTAR", [
                    "Kamu belum terdaftar di sistem.",
                    "Ketik `!daftar Nama | Umur` dulu ya."
                ])
            }, { quoted: msg });
            return true;
        }

        const userData = senderRes.userData;
        const activeSenderNum = senderRes.senderNum || senderNum;
        const activeSenderJid = senderRes.senderJid || senderJid;
        const partnerNumRaw = cleanNum(userData?.pasangan || "");
        if (!partnerNumRaw) {
            await sock.sendMessage(from, {
                text: formatBucinCard("🌸", "STATUS CINTA", [
                    `Nama: @${activeSenderNum}`,
                    "Status: *Jomblo Bahagia* ✨",
                    "",
                    "Mau ajak seseorang? Ketik `!pacaran yuk @user`"
                ]),
                mentions: activeSenderJid ? [activeSenderJid] : []
            }, { quoted: msg });
            return true;
        }

        const partnerResolved = await resolveTargetIdentity(sock, from, toJid(userData.pasangan), userDB, {
            extraAltIds: [partnerNumRaw]
        });
        const partnerKey = partnerResolved.userKey;
        const partnerData = partnerKey ? userDB[partnerKey] : null;
        if (partnerData && appendUniqueUserIds(partnerData, ...(partnerResolved.ids || []))) {
            setAllUserData(userDB);
        }
        const partnerNum = cleanNum(partnerKey && /^\d{7,15}$/.test(partnerKey) ? partnerKey : partnerNumRaw) || partnerNumRaw;
        const partnerJid = toJid(partnerData?.ids?.find(id => String(id).endsWith("@s.whatsapp.net")) || partnerNum || userData.pasangan);
        const days = calcDaysSince(userData.tanggalJadianIso || userData.tanggalJadian);
        const lamaText = days === null ? "-" : (days === 0 ? "Hari ini (baru jadian! 🎉)" : `${days} hari`);
        const tglText = userData.tanggalJadian || "-";
        const love = getLoveInfo(userData, partnerData);
        const annivBonus = checkAnniversaryMilestone(userData, partnerData, days);
        if (annivBonus) setAllUserData(userDB);
        const nextMs = getNextMilestone(days ?? 0);

        const caption = formatBucinCard("💞", "KARTU PASANGAN", [
            `Kamu: @${activeSenderNum}`,
            `Pasangan: @${partnerNum}`,
            `Jadian sejak: *${tglText}*`,
            `Lama bersama: *${lamaText}*`,
            `Level Cinta: *Lv.${love.level} ${love.title}* (${love.points} pts)`,
            ...(annivBonus ? [`🎊 *ANNIVERSARY ${annivBonus.label}!* Bonus +${formatRpBucin(annivBonus.bonusSaldo)} & +${annivBonus.bonusXp} XP untuk berdua!`] : []),
            ...(nextMs ? [`Target berikut: *${nextMs.label}* (${nextMs.days - (days ?? 0)} hari lagi)`] : []),
            "",
            "Kirim hadiah pakai `!kado <nama>` · Info: `!anniv`"
        ]);
        await sendCoupleCardMessage(sock, from, msg, {
            user1Obj: userData,
            user2Obj: partnerData,
            user1Num: activeSenderNum,
            user2Num: partnerNum,
            user1Jid: activeSenderJid,
            user2Jid: partnerJid,
            dateLabel: tglText,
            daysTogether: days ?? 0,
            loveLevel: love.level,
            lovePoints: love.points,
            loveTitle: love.title,
            isJustStarted: false,
            caption,
            mentions: [activeSenderJid, partnerJid].filter(Boolean)
        });
        return true;
    }

    // === KADO PASANGAN (!kado) & ANNIVERSARY (!anniv) ===
    if (cmd === "anniv" || cmd === "anniversary") {
        const userDB = getAllUserData();
        const senderRes = await resolveRegisteredSender(sock, from, msg, userDB, { extraSender: sender });
        if (senderRes.idsChanged) setAllUserData(userDB);
        if (!senderRes.userKey || !senderRes.registered) {
            await sock.sendMessage(from, {
                text: formatBucinCard("⚠️", "BELUM TERDAFTAR", ["Ketik `!daftar Nama | Umur` dulu ya."])
            }, { quoted: msg });
            return true;
        }
        const userData = senderRes.userData;
        const partnerNumRaw = cleanNum(userData?.pasangan || "");
        if (!partnerNumRaw) {
            await sock.sendMessage(from, {
                text: formatBucinCard("🌸", "ANNIVERSARY", ["Kamu belum punya pasangan. Ajak seseorang dengan `!pacaran yuk @user`!"])
            }, { quoted: msg });
            return true;
        }
        const partnerResolved = await resolveTargetIdentity(sock, from, toJid(userData.pasangan), userDB, { extraAltIds: [partnerNumRaw] });
        const partnerData = partnerResolved.userKey ? userDB[partnerResolved.userKey] : null;
        const days = calcDaysSince(userData.tanggalJadianIso || userData.tanggalJadian) ?? 0;
        const love = getLoveInfo(userData, partnerData);
        const annivBonus = checkAnniversaryMilestone(userData, partnerData, days);
        if (annivBonus) setAllUserData(userDB);
        const nextMs = getNextMilestone(days);
        const msLines = ANNIV_MILESTONES.map((m) => {
            const done = days >= m.days ? "✅" : "⏳";
            return `${done} *${m.label}* (${m.days} hr) — +${formatRpBucin(m.bonusSaldo)} & +${m.bonusXp} XP`;
        });
        await sock.sendMessage(from, {
            text: formatBucinCard("📅", "MILESTONE ANNIVERSARY", [
                `Lama bersama: *${days} hari* · Cinta: *Lv.${love.level} ${love.title}* (${love.points} pts)`,
                ...(annivBonus ? [`🎊 *BARU TERCAPAI (${annivBonus.label})!* Hadiah langsung masuk untuk berdua!`] : []),
                ...(nextMs ? [`Menuju *${nextMs.label}*: ${nextMs.days - days} hari lagi`] : ["🏆 Semua milestone anniversary telah tercapai!"]),
                "",
                ...msLines,
                "",
                "Kirim kado biar level cinta naik: `!kado`"
            ])
        }, { quoted: msg });
        return true;
    }

    if (cmd === "kado" || cmd === "hadiahcinta") {
        const userDB = getAllUserData();
        const senderRes = await resolveRegisteredSender(sock, from, msg, userDB, { extraSender: sender });
        if (senderRes.idsChanged) setAllUserData(userDB);
        if (!senderRes.userKey || !senderRes.registered) {
            await sock.sendMessage(from, {
                text: formatBucinCard("⚠️", "BELUM TERDAFTAR", ["Ketik `!daftar Nama | Umur` dulu ya."])
            }, { quoted: msg });
            return true;
        }
        const userData = senderRes.userData;
        const partnerNumRaw = cleanNum(userData?.pasangan || "");
        if (!partnerNumRaw) {
            await sock.sendMessage(from, {
                text: formatBucinCard("🎁", "KADO PASANGAN", ["Kamu harus punya pasangan dulu untuk mengirim kado. Ketik `!pacaran yuk @user`!"])
            }, { quoted: msg });
            return true;
        }

        const q = String(Array.isArray(args) ? (args[0] || "") : args).trim().toLowerCase();
        if (!q) {
            const list = COUPLE_GIFTS.map((g) => `${g.emoji} *${g.name}* (\`${g.id}\`) — ${formatRpBucin(g.price)} · +${g.points} Cinta & +${g.xp} XP`);
            await sock.sendMessage(from, {
                text: formatBucinCard("🎁", "DAFTAR KADO PASANGAN", [
                    `Saldo kamu: *${formatRpBucin(userData.saldo)}*`,
                    "",
                    ...list,
                    "",
                    "Kirim kado: `!kado <nama>` (contoh: `!kado bunga`)"
                ])
            }, { quoted: msg });
            return true;
        }

        const gift = COUPLE_GIFTS.find((g) => g.id === q || g.name.toLowerCase().includes(q));
        if (!gift) {
            await sock.sendMessage(from, {
                text: formatBucinCard("❌", "KADO TIDAK DITEMUKAN", ["Pilih dari: `bunga`, `coklat`, `boneka`, `cincin`, atau `liburan`. Cek `!kado`."])
            }, { quoted: msg });
            return true;
        }

        const saldo = Number(userData.saldo) || 0;
        if (saldo < gift.price) {
            await sock.sendMessage(from, {
                text: formatBucinCard("💸", "SALDO KURANG", [
                    `Harga ${gift.emoji} *${gift.name}*: *${formatRpBucin(gift.price)}*`,
                    `Saldo kamu: *${formatRpBucin(saldo)}*`
                ])
            }, { quoted: msg });
            return true;
        }

        const partnerResolved = await resolveTargetIdentity(sock, from, toJid(userData.pasangan), userDB, { extraAltIds: [partnerNumRaw] });
        const partnerKey = partnerResolved.userKey;
        const partnerData = partnerKey ? userDB[partnerKey] : null;
        if (!partnerData) {
            await sock.sendMessage(from, {
                text: formatBucinCard("⚠️", "PASANGAN TIDAK DITEMUKAN", ["Data pasanganmu belum ditemukan di sistem."])
            }, { quoted: msg });
            return true;
        }

        const prevLove = getLoveInfo(userData, partnerData);
        const newPoints = prevLove.points + gift.points;
        userData.saldo = saldo - gift.price;
        userData.lovePoints = newPoints;
        partnerData.lovePoints = newPoints;
        userData.xp = (Number(userData.xp) || 0) + gift.xp;
        partnerData.xp = (Number(partnerData.xp) || 0) + gift.xp;
        const newLove = getLoveInfo(userData, partnerData);
        const leveledUp = newLove.level > prevLove.level;
        setAllUserData(userDB);

        const activeSenderNum = senderRes.senderNum || senderNum;
        const activeSenderJid = senderRes.senderJid || senderJid;
        const partnerNum = cleanNum(partnerKey && /^\d{7,15}$/.test(partnerKey) ? partnerKey : partnerNumRaw) || partnerNumRaw;
        const partnerJid = toJid(partnerData?.ids?.find(id => String(id).endsWith("@s.whatsapp.net")) || partnerNum || userData.pasangan);
        const days = calcDaysSince(userData.tanggalJadianIso || userData.tanggalJadian) ?? 0;

        const caption = formatBucinCard(gift.emoji, "KADO TERKIRIM!", [
            `@${activeSenderNum} mengirim *${gift.name}* untuk @${partnerNum}!`,
            `Poin Cinta: *+${gift.points}* → *${newLove.points} pts* (*Lv.${newLove.level} ${newLove.title}*)`,
            `Bonus XP berdua: *+${gift.xp} XP*`,
            ...(leveledUp ? [`🎉 *LEVEL CINTA NAIK!* Sekarang *Lv.${newLove.level} ${newLove.title}*!`] : []),
            `Sisa saldomu: *${formatRpBucin(userData.saldo)}*`
        ]);
        await sendCoupleCardMessage(sock, from, msg, {
            user1Obj: userData,
            user2Obj: partnerData,
            user1Num: activeSenderNum,
            user2Num: partnerNum,
            user1Jid: activeSenderJid,
            user2Jid: partnerJid,
            dateLabel: userData.tanggalJadian || "-",
            daysTogether: days,
            loveLevel: newLove.level,
            lovePoints: newLove.points,
            loveTitle: newLove.title,
            isJustStarted: false,
            caption,
            mentions: [activeSenderJid, partnerJid].filter(Boolean)
        });
        return true;
    }

    // === AJAK PACARAN ===
    if (cmd === "pacaran") {
        const userDB = getAllUserData();
        const senderRes = await resolveRegisteredSender(sock, from, msg, userDB, { extraSender: sender });
        const targetRes = await resolveRegisteredTarget(sock, from, msg, args, userDB);
        if (senderRes.idsChanged || targetRes.idsChanged) {
            setAllUserData(userDB);
        }

        if (!targetRes.foundRef) {
            await sock.sendMessage(from, {
                text: formatBucinCard("💖", "AJAK PACARAN", [
                    "Tag atau reply orang yang mau kamu ajak!",
                    "Contoh: `!pacaran yuk @user`"
                ])
            }, { quoted: msg });
            return true;
        }

        const activeSenderNum = senderRes.senderNum || senderNum;
        const activeSenderJid = senderRes.senderJid || senderJid;
        const targetNum = targetRes.targetNum;
        const targetJid = targetRes.targetJid;
        const targetLabel = targetNum ? `@${targetNum}` : `*${targetRes.displayName}*`;
        const targetMentions = targetJid ? [targetJid] : [];

        if (
            (senderRes.userKey && targetRes.userKey && senderRes.userKey === targetRes.userKey) ||
            (targetNum && activeSenderNum && targetNum === activeSenderNum)
        ) {
            await sock.sendMessage(from, {
                text: formatBucinCard("😅", "TIDAK BISA", [
                    "Masa iya pacaran sama diri sendiri? Tag orang lain ya!"
                ])
            }, { quoted: msg });
            return true;
        }

        if (targetNum && ((botNum && targetNum === botNum) || (botLidNum && targetNum === botLidNum))) {
            await sock.sendMessage(from, {
                text: formatBucinCard("🤖", "EITS MALU DEH", [
                    "Aku cuma bot, nggak bisa diajak pacaran~ Cari manusia sungguhan ya!"
                ])
            }, { quoted: msg });
            return true;
        }

        const pengajakOk = Boolean(senderRes.userKey && senderRes.registered);
        const diajakOk = Boolean(targetRes.userKey && targetRes.registered);

        if (!pengajakOk || !diajakOk) {
            const missing = !pengajakOk && !diajakOk
                ? `Kamu dan ${targetLabel} belum terdaftar.`
                : (!pengajakOk ? "Kamu belum terdaftar." : `${targetLabel} belum terdaftar.`);
            await sock.sendMessage(from, {
                text: formatBucinCard("⚠️", "BELUM TERDAFTAR", [
                    missing,
                    "Ketik `!daftar Nama | Umur` dulu ya."
                ]),
                mentions: targetMentions
            }, { quoted: msg });
            return true;
        }

        const pengajakKey = senderRes.userKey;
        const diajakKey = targetRes.userKey;
        const pengajakData = userDB[pengajakKey];
        const diajakData = userDB[diajakKey];

        if (cleanNum(pengajakData.pasangan)) {
            await sock.sendMessage(from, {
                text: formatBucinCard("💫", "SUDAH BERPASANGAN", [
                    "Kamu masih punya pasangan nih, jangan mendua ya!",
                    "Cek pasanganmu dengan `!pasangan`."
                ])
            }, { quoted: msg });
            return true;
        }

        if (cleanNum(diajakData.pasangan)) {
            await sock.sendMessage(from, {
                text: formatBucinCard("💔", "SUDAH ADA YANG PUNYA", [
                    `Yah, ${targetLabel} sudah punya pasangan nih.`,
                    "Sabar ya, masih banyak yang lain!"
                ]),
                mentions: targetMentions
            }, { quoted: msg });
            return true;
        }

        const pendingKey = targetNum || diajakKey;
        pendingAjakan.set(pendingKey, {
            pengajakNum: activeSenderNum,
            pengajakJid: activeSenderJid,
            pengajakKey,
            targetNum,
            targetJid,
            targetKey: diajakKey,
            from,
            expiresAt: Date.now() + PENDING_TTL_MS
        });

        await sock.sendMessage(from, {
            text: formatBucinCard("💘", "TEMBAK / AJAKAN PACARAN", [
                `Hai ${targetLabel}, kamu ditembak oleh @${activeSenderNum}!`,
                "",
                "Balas *`aku mau`* untuk menerima 💖",
                "Balas *`gak mau`* untuk menolak 💔",
                "Berlaku selama 10 menit."
            ]),
            mentions: [targetJid, activeSenderJid].filter(Boolean)
        }, { quoted: msg });
        return true;
    }

    // === AJAK PUTUS ===
    if (cmd === "putus") {
        const userDB = getAllUserData();
        const senderRes = await resolveRegisteredSender(sock, from, msg, userDB, { extraSender: sender });
        if (senderRes.idsChanged) setAllUserData(userDB);
        if (!senderRes.userKey || !senderRes.registered) {
            await sock.sendMessage(from, {
                text: formatBucinCard("⚠️", "BELUM TERDAFTAR", [
                    "Kamu belum terdaftar.",
                    "Ketik `!daftar Nama | Umur` dulu ya."
                ])
            }, { quoted: msg });
            return true;
        }

        const pengajakKey = senderRes.userKey;
        const pengajakData = senderRes.userData;
        const activeSenderNum = senderRes.senderNum || senderNum;
        const activeSenderJid = senderRes.senderJid || senderJid;

        let targetRes = await resolveRegisteredTarget(sock, from, msg, args, userDB);
        if (targetRes.idsChanged) setAllUserData(userDB);

        // Jika user cuma ketik !putus tanpa tag, otomatis ambil pasangannya
        if (!targetRes.foundRef && cleanNum(pengajakData.pasangan)) {
            const pNumRaw = cleanNum(pengajakData.pasangan);
            const pResolved = await resolveTargetIdentity(sock, from, toJid(pengajakData.pasangan), userDB, {
                extraAltIds: [pNumRaw]
            });
            const pKey = pResolved.userKey;
            const pData = pKey ? userDB[pKey] : null;
            const pNum = cleanNum(pKey && /^\d{7,15}$/.test(pKey) ? pKey : pNumRaw) || pNumRaw;
            const pJid = toJid(pData?.ids?.find(id => String(id).endsWith("@s.whatsapp.net")) || pNum || pengajakData.pasangan);
            targetRes = {
                foundRef: true,
                userKey: pKey,
                userData: pData,
                registered: isUserRegistered(pData),
                targetNum: pNum,
                targetJid: pJid,
                displayName: pData?.name || pData?.pushName || pResolved.displayName || `@${pNum}`
            };
        }

        if (!targetRes.foundRef) {
            await sock.sendMessage(from, {
                text: formatBucinCard("💔", "AJAK PUTUS", [
                    "Kamu belum punya pasangan, atau belum tag pasanganmu.",
                    "Contoh: `!putus @pasangan`"
                ])
            }, { quoted: msg });
            return true;
        }

        const targetNum = targetRes.targetNum;
        const targetJid = targetRes.targetJid;
        const diajakKey = targetRes.userKey;
        const targetLabel = targetNum ? `@${targetNum}` : `*${targetRes.displayName}*`;

        if (!diajakKey || !isPartnerMatch(pengajakData, targetNum, diajakKey)) {
            await sock.sendMessage(from, {
                text: formatBucinCard("💫", "BUKAN PASANGAN", [
                    `Kamu dan ${targetLabel} tidak tercatat sebagai pasangan.`
                ]),
                mentions: targetJid ? [targetJid] : []
            }, { quoted: msg });
            return true;
        }

        const pendingKey = targetNum || diajakKey;
        pendingPutus.set(pendingKey, {
            pengajakNum: activeSenderNum,
            pengajakJid: activeSenderJid,
            pengajakKey,
            targetNum,
            targetJid,
            targetKey: diajakKey,
            from,
            expiresAt: Date.now() + PENDING_TTL_MS
        });

        await sock.sendMessage(from, {
            text: formatBucinCard("💔", "KONFIRMASI PUTUS", [
                `Hai ${targetLabel}, @${activeSenderNum} meminta untuk putus.`,
                "",
                "Balas *`aku mau`* untuk menyetujui",
                "Balas *`gak mau`* untuk mempertahankan hubungan",
                "Berlaku selama 10 menit."
            ]),
            mentions: [targetJid, activeSenderJid].filter(Boolean)
        }, { quoted: msg });
        return true;
    }

    // === RESPON TERIMA / TOLAK ===
    const acceptWords = ["aku mau", "yaudah ayo", "mau"];
    const declineWords = ["gak mau", "ga mau", "tidak mau", "tolak", "batal"];

    if (acceptWords.includes(lowerText) || declineWords.includes(lowerText)) {
        const userDB = getAllUserData();
        const senderRes = await resolveRegisteredSender(sock, from, msg, userDB, { extraSender: sender });
        const lookupKeys = [
            senderRes.senderNum,
            senderRes.userKey,
            cleanNum(senderRaw),
            cleanNum(senderAlt),
            senderNum
        ].filter(Boolean);
        const activeSenderNum = senderRes.senderNum || senderNum;
        const activeSenderJid = senderRes.senderJid || senderJid;

        if (acceptWords.includes(lowerText)) {
            const ajakanHit = findPendingByKeys(pendingAjakan, lookupKeys);
            if (ajakanHit && ajakanHit.entry.from === from) {
                const ajakan = ajakanHit.entry;
                const pengajakResolved = await resolveTargetIdentity(sock, from, ajakan.pengajakKey, userDB, {
                    extraAltIds: [ajakan.pengajakJid]
                });
                const diajakResolved = await resolveTargetIdentity(sock, from, ajakan.targetKey, userDB, {
                    extraAltIds: [activeSenderJid, senderRaw, senderAlt]
                });
                const pengajakKey = pengajakResolved.userKey || ajakan.pengajakKey;
                const diajakKey = diajakResolved.userKey || senderRes.userKey || ajakan.targetKey;
                pendingAjakan.delete(ajakanHit.mapKey);

                if (!pengajakKey || !diajakKey || !userDB[pengajakKey] || !userDB[diajakKey]) return true;

                appendUniqueUserIds(userDB[pengajakKey], ...(pengajakResolved.ids || []));
                appendUniqueUserIds(userDB[diajakKey], ...(diajakResolved.ids || []), senderRaw, senderAlt);

                const nowDate = new Date();
                const nowLabel = nowDate.toLocaleDateString("id-ID", { timeZone: "Asia/Jakarta" });
                const nowIso = nowDate.toISOString();

                userDB[pengajakKey].pasangan = activeSenderNum;
                userDB[pengajakKey].tanggalJadian = nowLabel;
                userDB[pengajakKey].tanggalJadianIso = nowIso;
                userDB[pengajakKey].lovePoints = 0;
                userDB[pengajakKey].lastAnnivMilestone = 0;

                userDB[diajakKey].pasangan = ajakan.pengajakNum;
                userDB[diajakKey].tanggalJadian = nowLabel;
                userDB[diajakKey].tanggalJadianIso = nowIso;
                userDB[diajakKey].lovePoints = 0;
                userDB[diajakKey].lastAnnivMilestone = 0;

                setAllUserData(userDB);

                const caption = formatBucinCard("💝", "RESMI PACARAN", [
                    `Selamat @${ajakan.pengajakNum} & @${activeSenderNum}! 🎉`,
                    `Tanggal jadian: *${nowLabel}*`,
                    "",
                    "Cek kartu pasangan: `!pasangan` · Kirim kado: `!kado`"
                ]);
                await sendCoupleCardMessage(sock, from, msg, {
                    user1Obj: userDB[pengajakKey],
                    user2Obj: userDB[diajakKey],
                    user1Num: ajakan.pengajakNum,
                    user2Num: activeSenderNum,
                    user1Jid: ajakan.pengajakJid,
                    user2Jid: activeSenderJid,
                    dateLabel: nowLabel,
                    daysTogether: 0,
                    loveLevel: 1,
                    lovePoints: 0,
                    loveTitle: "Baru Jadian",
                    isJustStarted: true,
                    caption,
                    mentions: [ajakan.pengajakJid, activeSenderJid].filter(Boolean)
                });
                return true;
            }

            const putusHit = findPendingByKeys(pendingPutus, lookupKeys);
            if (putusHit && putusHit.entry.from === from) {
                const putus = putusHit.entry;
                const pengajakResolved = await resolveTargetIdentity(sock, from, putus.pengajakKey, userDB, {
                    extraAltIds: [putus.pengajakJid]
                });
                const diajakResolved = await resolveTargetIdentity(sock, from, putus.targetKey, userDB, {
                    extraAltIds: [activeSenderJid, senderRaw, senderAlt]
                });
                const pengajakKey = pengajakResolved.userKey || putus.pengajakKey;
                const diajakKey = diajakResolved.userKey || senderRes.userKey || putus.targetKey;
                pendingPutus.delete(putusHit.mapKey);

                if (pengajakKey && userDB[pengajakKey]) {
                    userDB[pengajakKey].pasangan = "";
                    userDB[pengajakKey].tanggalJadian = "";
                    userDB[pengajakKey].tanggalJadianIso = "";
                    userDB[pengajakKey].lovePoints = 0;
                    userDB[pengajakKey].lastAnnivMilestone = 0;
                }
                if (diajakKey && userDB[diajakKey]) {
                    userDB[diajakKey].pasangan = "";
                    userDB[diajakKey].tanggalJadian = "";
                    userDB[diajakKey].tanggalJadianIso = "";
                    userDB[diajakKey].lovePoints = 0;
                    userDB[diajakKey].lastAnnivMilestone = 0;
                }
                setAllUserData(userDB);

                await sock.sendMessage(from, {
                    text: formatBucinCard("💔", "RESMI PUTUS", [
                        `@${activeSenderNum} dan @${putus.pengajakNum} resmi berpisah.`,
                        "Semoga tetap berteman baik dan semangat move on ya."
                    ]),
                    mentions: [activeSenderJid, putus.pengajakJid].filter(Boolean)
                }, { quoted: msg });
                return true;
            }
        }

        if (declineWords.includes(lowerText)) {
            const ajakanHit = findPendingByKeys(pendingAjakan, lookupKeys);
            if (ajakanHit && ajakanHit.entry.from === from) {
                const ajakan = ajakanHit.entry;
                pendingAjakan.delete(ajakanHit.mapKey);
                await sock.sendMessage(from, {
                    text: formatBucinCard("🥀", "AJAKAN DITOLAK", [
                        `@${activeSenderNum} menolak ajakan pacaran dari @${ajakan.pengajakNum}.`,
                        "Jangan berkecil hati ya, mungkin lain kali!"
                    ]),
                    mentions: [activeSenderJid, ajakan.pengajakJid].filter(Boolean)
                }, { quoted: msg });
                return true;
            }

            const putusHit = findPendingByKeys(pendingPutus, lookupKeys);
            if (putusHit && putusHit.entry.from === from) {
                const putus = putusHit.entry;
                pendingPutus.delete(putusHit.mapKey);
                await sock.sendMessage(from, {
                    text: formatBucinCard("🫶", "PUTUS DIBATALKAN", [
                        `@${activeSenderNum} belum mau berpisah dari @${putus.pengajakNum}.`,
                        "Coba dibicarakan baik-baik dulu ya ✨"
                    ]),
                    mentions: [activeSenderJid, putus.pengajakJid].filter(Boolean)
                }, { quoted: msg });
                return true;
            }
        }
    }

    return false;
};
