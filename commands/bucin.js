import { getAllUserData, setAllUserData } from "../lib/userDB.js";

const pendingAjakan = {}; // pacaran
const pendingPutus = {};  // putus

export const bucinCommands = async (sock, msg, from, sender, cmd, args) => {
    let text = msg.message?.conversation || msg.message?.extendedTextMessage?.text || "";

    if (!text && Array.isArray(args)) {
        text = args.join(" ");
    }

    const mentionJidList = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];

    // === AJAK PACARAN ===
    if (cmd === "pacaran") {
        if (!text.toLowerCase().includes("yuk") || mentionJidList.length === 0) {
            return sock.sendMessage(from, {
                text: `💖 *Ajak Pacaran*\n\n> \`!pacaran yuk @user\``
            }, { quoted: msg });
        }

        const pengajak = sender;
        const yangDiajakJid = mentionJidList[0];
        const yangDiajak = yangDiajakJid.split('@')[0];

        const userDB = getAllUserData();
        const pengajakData = userDB[pengajak];
        const diajakData = userDB[yangDiajak];

        if (!pengajakData || !diajakData) {
            return sock.sendMessage(from, {
                text: `⚠️ *Belum Terdaftar*\n\n> Pastikan kamu dan @${yangDiajak} sudah \`!daftar\`.`,
                mentions: [yangDiajakJid]
            }, { quoted: msg });
        }

        if (pengajakData.pasangan || diajakData.pasangan) {
            return sock.sendMessage(from, {
                text: `💫 *Sudah Punya Pasangan*\n\n> Salah satu dari kalian sudah berpasangan.`,
                mentions: [yangDiajakJid]
            }, { quoted: msg });
        }

        pendingAjakan[yangDiajak] = { pengajak, from, originalMsg: msg };

        await sock.sendMessage(from, {
            text: `💌 *Ajakan Terkirim*\n\n> Kamu mengajak @${yangDiajak} pacaran.`,
            mentions: [yangDiajakJid]
        }, { quoted: msg });

        await sock.sendMessage(from, {
            text: `💘 *Ajakan Pacaran*\n\n> Hai @${yangDiajak}, kamu diajak pacaran oleh @${pengajak}.\n> Balas \`aku mau\` untuk menerima.`,
            mentions: [yangDiajakJid, `${pengajak}@s.whatsapp.net`]
        });
    }

    // === AJAK PUTUS ===
    if (cmd === "putus" && text.toLowerCase().includes("yuk") && mentionJidList.length > 0) {
        const pengajak = sender;
        const yangDiajakJid = mentionJidList[0];
        const yangDiajak = yangDiajakJid.split('@')[0];

        const userDB = getAllUserData();
        const pengajakData = userDB[pengajak];
        const diajakData = userDB[yangDiajak];

        if (!pengajakData || !diajakData) {
            return sock.sendMessage(from, {
                text: `⚠️ *Belum Terdaftar*\n\n> Pastikan kamu dan @${yangDiajak} sudah \`!daftar\`.`,
                mentions: [yangDiajakJid]
            }, { quoted: msg });
        }

        if (pengajakData.pasangan !== yangDiajak || diajakData.pasangan !== pengajak) {
            return sock.sendMessage(from, {
                text: `💫 *Bukan Pasangan*\n\n> Kalian belum tercatat sebagai pasangan.`,
                mentions: [yangDiajakJid]
            }, { quoted: msg });
        }

        pendingPutus[yangDiajak] = { pengajak, from };

        await sock.sendMessage(from, {
            text: `💔 *Ajakan Putus*\n\n> Kamu meminta @${yangDiajak} untuk putus.`,
            mentions: [yangDiajakJid]
        }, { quoted: msg });

        await sock.sendMessage(from, {
            text: `💔 *Konfirmasi Putus*\n\n> @${yangDiajak}, kamu diajak putus oleh @${pengajak}.\n> Balas \`aku mau\` untuk menyetujui.`,
            mentions: [yangDiajakJid, `${pengajak}@s.whatsapp.net`]
        });
    }

    // === RESPON "aku mau"
    if (text.toLowerCase() === "aku mau") {
        const penjawab = sender.split("@")[0];

        if (pendingAjakan[penjawab]) {
            const { pengajak, from } = pendingAjakan[penjawab];
            const userDB = getAllUserData();

            const pengajakData = userDB[pengajak];
            const diajakData = userDB[penjawab];

            if (!pengajakData || !diajakData) return;

            const now = new Date().toLocaleDateString("id-ID", { timeZone: "Asia/Jakarta" });

            pengajakData.pasangan = penjawab;
            pengajakData.tanggalJadian = now;
            diajakData.pasangan = pengajak;
            diajakData.tanggalJadian = now;

            userDB[pengajak] = pengajakData;
            userDB[penjawab] = diajakData;
            setAllUserData(userDB);

            delete pendingAjakan[penjawab];

            await sock.sendMessage(from, {
                text: `💝 *Resmi Pacaran*\n\n> Selamat @${penjawab} & @${pengajak}! ✨\n> Tanggal jadian: *${now}*`,
                mentions: [`${penjawab}@s.whatsapp.net`, `${pengajak}@s.whatsapp.net`]
            }, { quoted: msg });
        } else if (pendingPutus[penjawab]) {
            const { pengajak, from } = pendingPutus[penjawab];
            const userDB = getAllUserData();

            const pengajakData = userDB[pengajak];
            const diajakData = userDB[penjawab];

            if (!pengajakData || !diajakData) return;

            pengajakData.pasangan = "";
            pengajakData.tanggalJadian = "";
            diajakData.pasangan = "";
            diajakData.tanggalJadian = "";

            userDB[pengajak] = pengajakData;
            userDB[penjawab] = diajakData;
            setAllUserData(userDB);

            delete pendingPutus[penjawab];

            await sock.sendMessage(from, {
                text: `💔 *Resmi Putus*\n\n> @${penjawab} dan @${pengajak} sudah berpisah.\n> Semangat move on ya.`,
                mentions: [`${penjawab}@s.whatsapp.net`, `${pengajak}@s.whatsapp.net`]
            }, { quoted: msg });
        }
    }
};
