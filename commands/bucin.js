import { getAllUserData, setAllUserData } from "../lib/userDB.js";
import { generateCoupleCard, fetchProfileBuffer } from "../lib/coupleCard.js";

const PENDING_TTL_MS = 10 * 60 * 1000;
const pendingAjakan = new Map(); // targetNum -> { pengajakNum, pengajakJid, targetJid, from, expiresAt }
const pendingPutus = new Map();  // targetNum -> { pengajakNum, pengajakJid, targetJid, from, expiresAt }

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

function findUserKey(userDB, rawId) {
    if (!userDB || !rawId) return null;
    const rawStr = String(rawId).trim();
    const num = cleanNum(rawStr);
    const candidates = [
        rawStr,
        num,
        num ? `${num}@s.whatsapp.net` : "",
        num ? `${num}@c.us` : ""
    ].filter(Boolean);

    for (const k of candidates) {
        if (Object.prototype.hasOwnProperty.call(userDB, k)) return k;
    }
    if (num) {
        for (const k of Object.keys(userDB)) {
            if (cleanNum(k) === num) return k;
        }
    }
    return null;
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

function getTargetJid(msg, text) {
    const ctx = msg?.message?.extendedTextMessage?.contextInfo
        || msg?.message?.imageMessage?.contextInfo
        || {};
    if (ctx.mentionedJid?.length) return ctx.mentionedJid[0];
    if (ctx.participant) return ctx.participant;
    const m = String(text || "").match(/@(\d{8,16})/);
    return m ? `${m[1]}@s.whatsapp.net` : "";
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
    const senderNum = cleanNum(senderRaw) || cleanNum(sender);
    const senderJid = toJid(senderRaw) || toJid(sender);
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
        const userKey = findUserKey(userDB, senderRaw) || findUserKey(userDB, sender);
        if (!userKey) {
            await sock.sendMessage(from, {
                text: formatBucinCard("⚠️", "BELUM TERDAFTAR", [
                    "Kamu belum terdaftar di sistem.",
                    "Ketik `!daftar Nama | Umur` dulu ya."
                ])
            }, { quoted: msg });
            return true;
        }

        const userData = userDB[userKey];
        const partnerNum = cleanNum(userData?.pasangan || "");
        if (!partnerNum) {
            await sock.sendMessage(from, {
                text: formatBucinCard("🌸", "STATUS CINTA", [
                    `Nama: @${senderNum}`,
                    "Status: *Jomblo Bahagia* ✨",
                    "",
                    "Mau ajak seseorang? Ketik `!pacaran yuk @user`"
                ]),
                mentions: senderJid ? [senderJid] : []
            }, { quoted: msg });
            return true;
        }

        const partnerJid = toJid(userData.pasangan);
        const partnerKey = findUserKey(userDB, partnerJid) || findUserKey(userDB, partnerNum);
        const partnerData = partnerKey ? userDB[partnerKey] : null;
        const days = calcDaysSince(userData.tanggalJadianIso || userData.tanggalJadian);
        const lamaText = days === null ? "-" : (days === 0 ? "Hari ini (baru jadian! 🎉)" : `${days} hari`);
        const tglText = userData.tanggalJadian || "-";

        const caption = formatBucinCard("💞", "KARTU PASANGAN", [
            `Kamu: @${senderNum}`,
            `Pasangan: @${partnerNum}`,
            `Jadian sejak: *${tglText}*`,
            `Lama bersama: *${lamaText}*`,
            "",
            "Semoga langgeng terus ya ✨"
        ]);
        await sendCoupleCardMessage(sock, from, msg, {
            user1Obj: userData,
            user2Obj: partnerData,
            user1Num: senderNum,
            user2Num: partnerNum,
            user1Jid: senderJid,
            user2Jid: partnerJid,
            dateLabel: tglText,
            daysTogether: days ?? 0,
            isJustStarted: false,
            caption,
            mentions: [senderJid, partnerJid].filter(Boolean)
        });
        return true;
    }

    // === AJAK PACARAN ===
    if (cmd === "pacaran") {
        const targetRaw = getTargetJid(msg, text);
        if (!targetRaw) {
            await sock.sendMessage(from, {
                text: formatBucinCard("💖", "AJAK PACARAN", [
                    "Tag atau reply orang yang mau kamu ajak!",
                    "Contoh: `!pacaran yuk @user`"
                ])
            }, { quoted: msg });
            return true;
        }

        const targetNum = cleanNum(targetRaw);
        const targetJid = toJid(targetRaw);

        if (!targetNum || targetNum === senderNum) {
            await sock.sendMessage(from, {
                text: formatBucinCard("😅", "TIDAK BISA", [
                    "Masa iya pacaran sama diri sendiri? Tag orang lain ya!"
                ])
            }, { quoted: msg });
            return true;
        }

        if ((botNum && targetNum === botNum) || (botLidNum && targetNum === botLidNum)) {
            await sock.sendMessage(from, {
                text: formatBucinCard("🤖", "EITS MALU DEH", [
                    "Aku cuma bot, nggak bisa diajak pacaran~ Cari manusia sungguhan ya!"
                ])
            }, { quoted: msg });
            return true;
        }

        const userDB = getAllUserData();
        const pengajakKey = findUserKey(userDB, senderRaw) || findUserKey(userDB, sender);
        const diajakKey = findUserKey(userDB, targetRaw);

        if (!pengajakKey || !diajakKey) {
            const missing = !pengajakKey && !diajakKey
                ? `Kamu dan @${targetNum} belum terdaftar.`
                : (!pengajakKey ? "Kamu belum terdaftar." : `@${targetNum} belum terdaftar.`);
            await sock.sendMessage(from, {
                text: formatBucinCard("⚠️", "BELUM TERDAFTAR", [
                    missing,
                    "Ketik `!daftar Nama | Umur` dulu ya."
                ]),
                mentions: [targetJid]
            }, { quoted: msg });
            return true;
        }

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
                    `Yah, @${targetNum} sudah punya pasangan nih.`,
                    "Sabar ya, masih banyak yang lain!"
                ]),
                mentions: [targetJid]
            }, { quoted: msg });
            return true;
        }

        pendingAjakan.set(targetNum, {
            pengajakNum: senderNum,
            pengajakJid: senderJid,
            pengajakKey,
            targetNum,
            targetJid,
            targetKey: diajakKey,
            from,
            expiresAt: Date.now() + PENDING_TTL_MS
        });

        await sock.sendMessage(from, {
            text: formatBucinCard("💘", "TEMBAK / AJAKAN PACARAN", [
                `Hai @${targetNum}, kamu ditembak oleh @${senderNum}!`,
                "",
                "Balas *`aku mau`* untuk menerima 💖",
                "Balas *`gak mau`* untuk menolak 💔",
                "Berlaku selama 10 menit."
            ]),
            mentions: [targetJid, senderJid].filter(Boolean)
        }, { quoted: msg });
        return true;
    }

    // === AJAK PUTUS ===
    if (cmd === "putus") {
        const userDB = getAllUserData();
        const pengajakKey = findUserKey(userDB, senderRaw) || findUserKey(userDB, sender);
        if (!pengajakKey) {
            await sock.sendMessage(from, {
                text: formatBucinCard("⚠️", "BELUM TERDAFTAR", [
                    "Kamu belum terdaftar.",
                    "Ketik `!daftar Nama | Umur` dulu ya."
                ])
            }, { quoted: msg });
            return true;
        }

        const pengajakData = userDB[pengajakKey];
        let targetRaw = getTargetJid(msg, text);
        // Jika user cuma ketik !putus tanpa tag, otomatis ambil pasangannya
        if (!targetRaw && cleanNum(pengajakData.pasangan)) {
            targetRaw = toJid(pengajakData.pasangan);
        }

        if (!targetRaw) {
            await sock.sendMessage(from, {
                text: formatBucinCard("💔", "AJAK PUTUS", [
                    "Kamu belum punya pasangan, atau belum tag pasanganmu.",
                    "Contoh: `!putus @pasangan`"
                ])
            }, { quoted: msg });
            return true;
        }

        const targetNum = cleanNum(targetRaw);
        const targetJid = toJid(targetRaw);
        const diajakKey = findUserKey(userDB, targetRaw);

        if (!diajakKey || !isPartnerMatch(pengajakData, targetNum, diajakKey)) {
            await sock.sendMessage(from, {
                text: formatBucinCard("💫", "BUKAN PASANGAN", [
                    `Kamu dan @${targetNum} tidak tercatat sebagai pasangan.`
                ]),
                mentions: [targetJid]
            }, { quoted: msg });
            return true;
        }

        pendingPutus.set(targetNum, {
            pengajakNum: senderNum,
            pengajakJid: senderJid,
            pengajakKey,
            targetNum,
            targetJid,
            targetKey: diajakKey,
            from,
            expiresAt: Date.now() + PENDING_TTL_MS
        });

        await sock.sendMessage(from, {
            text: formatBucinCard("💔", "KONFIRMASI PUTUS", [
                `Hai @${targetNum}, @${senderNum} meminta untuk putus.`,
                "",
                "Balas *`aku mau`* untuk menyetujui",
                "Balas *`gak mau`* untuk mempertahankan hubungan",
                "Berlaku selama 10 menit."
            ]),
            mentions: [targetJid, senderJid].filter(Boolean)
        }, { quoted: msg });
        return true;
    }

    // === RESPON TERIMA / TOLAK ===
    const acceptWords = ["aku mau", "yaudah ayo", "mau"];
    const declineWords = ["gak mau", "ga mau", "tidak mau", "tolak", "batal"];

    if (acceptWords.includes(lowerText)) {
        const ajakan = pendingAjakan.get(senderNum);
        if (ajakan && ajakan.from === from) {
            const userDB = getAllUserData();
            const pengajakKey = findUserKey(userDB, ajakan.pengajakKey) || findUserKey(userDB, ajakan.pengajakJid);
            const diajakKey = findUserKey(userDB, ajakan.targetKey) || findUserKey(userDB, senderJid);
            pendingAjakan.delete(senderNum);

            if (!pengajakKey || !diajakKey) return true;

            const nowDate = new Date();
            const nowLabel = nowDate.toLocaleDateString("id-ID", { timeZone: "Asia/Jakarta" });
            const nowIso = nowDate.toISOString();

            userDB[pengajakKey].pasangan = senderNum;
            userDB[pengajakKey].tanggalJadian = nowLabel;
            userDB[pengajakKey].tanggalJadianIso = nowIso;

            userDB[diajakKey].pasangan = ajakan.pengajakNum;
            userDB[diajakKey].tanggalJadian = nowLabel;
            userDB[diajakKey].tanggalJadianIso = nowIso;

            setAllUserData(userDB);

            const caption = formatBucinCard("💝", "RESMI PACARAN", [
                `Selamat @${ajakan.pengajakNum} & @${senderNum}! 🎉`,
                `Tanggal jadian: *${nowLabel}*`,
                "",
                "Cek kartu pasangan kalian kapan aja dengan `!pasangan`."
            ]);
            await sendCoupleCardMessage(sock, from, msg, {
                user1Obj: userDB[pengajakKey],
                user2Obj: userDB[diajakKey],
                user1Num: ajakan.pengajakNum,
                user2Num: senderNum,
                user1Jid: ajakan.pengajakJid,
                user2Jid: senderJid,
                dateLabel: nowLabel,
                daysTogether: 0,
                isJustStarted: true,
                caption,
                mentions: [ajakan.pengajakJid, senderJid].filter(Boolean)
            });
            return true;
        }

        const putus = pendingPutus.get(senderNum);
        if (putus && putus.from === from) {
            const userDB = getAllUserData();
            const pengajakKey = findUserKey(userDB, putus.pengajakKey) || findUserKey(userDB, putus.pengajakJid);
            const diajakKey = findUserKey(userDB, putus.targetKey) || findUserKey(userDB, senderJid);
            pendingPutus.delete(senderNum);

            if (pengajakKey && userDB[pengajakKey]) {
                userDB[pengajakKey].pasangan = "";
                userDB[pengajakKey].tanggalJadian = "";
                userDB[pengajakKey].tanggalJadianIso = "";
            }
            if (diajakKey && userDB[diajakKey]) {
                userDB[diajakKey].pasangan = "";
                userDB[diajakKey].tanggalJadian = "";
                userDB[diajakKey].tanggalJadianIso = "";
            }
            setAllUserData(userDB);

            await sock.sendMessage(from, {
                text: formatBucinCard("💔", "RESMI PUTUS", [
                    `@${senderNum} dan @${putus.pengajakNum} resmi berpisah.`,
                    "Semoga tetap berteman baik dan semangat move on ya."
                ]),
                mentions: [senderJid, putus.pengajakJid].filter(Boolean)
            }, { quoted: msg });
            return true;
        }
    }

    if (declineWords.includes(lowerText)) {
        const ajakan = pendingAjakan.get(senderNum);
        if (ajakan && ajakan.from === from) {
            pendingAjakan.delete(senderNum);
            await sock.sendMessage(from, {
                text: formatBucinCard("🥀", "AJAKAN DITOLAK", [
                    `@${senderNum} menolak ajakan pacaran dari @${ajakan.pengajakNum}.`,
                    "Jangan berkecil hati ya, mungkin lain kali!"
                ]),
                mentions: [senderJid, ajakan.pengajakJid].filter(Boolean)
            }, { quoted: msg });
            return true;
        }

        const putus = pendingPutus.get(senderNum);
        if (putus && putus.from === from) {
            pendingPutus.delete(senderNum);
            await sock.sendMessage(from, {
                text: formatBucinCard("🫶", "PUTUS DIBATALKAN", [
                    `@${senderNum} belum mau berpisah dari @${putus.pengajakNum}.`,
                    "Coba dibicarakan baik-baik dulu ya ✨"
                ]),
                mentions: [senderJid, putus.pengajakJid].filter(Boolean)
            }, { quoted: msg });
            return true;
        }
    }

    return false;
};
