import { getAllUserData, setAllUserData } from "../lib/userDB.js";

const pendingAjakan = {}; // pacaran
const pendingPutus = {};  // putus

export const bucinCommands = async (sock, msg, from, sender, cmd, args) => {
    let text = msg.message?.conversation || msg.message?.extendedTextMessage?.text || "";

    // Jika `args` dikirim (array), gabungkan jadi string
    if (!text && Array.isArray(args)) {
        text = args.join(" ");
    }

    const mentionJidList = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];

    // === AJAK PACARAN ===
    if (cmd === "pacaran") {
        if (!text.toLowerCase().includes("yuk") || mentionJidList.length === 0) {
            return sock.sendMessage(from, {
                text: `💖 *Ajak Pacaran*\n\nGunakan format:\n• *!pacaran yuk @user*`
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
                text: `⚠️ Pastikan kamu dan @${yangDiajak} sudah terdaftar dengan *!daftar* ya.`,
                mentions: [yangDiajakJid]
            }, { quoted: msg });
        }

        if (pengajakData.pasangan || diajakData.pasangan) {
            return sock.sendMessage(from, {
                text: `💫 Salah satu dari kalian sudah punya pasangan.`,
                mentions: [yangDiajakJid]
            }, { quoted: msg });
        }

        pendingAjakan[yangDiajak] = { pengajak, from, originalMsg: msg };

        await sock.sendMessage(from, {
            text: `💌 *Ajakan Terkirim*\n\nKamu mengajak @${yangDiajak} pacaran.`,
            mentions: [yangDiajakJid]
        }, { quoted: msg });

        await sock.sendMessage(from, {
            text: `💘 *Ajakan Pacaran*\n\nHai @${yangDiajak}, kamu diajak pacaran oleh @${pengajak}.\n_Balas dengan *aku mau* untuk menerima._`,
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
                text: `⚠️ Pastikan kamu dan @${yangDiajak} sudah terdaftar dengan *!daftar* ya.`,
                mentions: [yangDiajakJid]
            }, { quoted: msg });
        }

        if (pengajakData.pasangan !== yangDiajak || diajakData.pasangan !== pengajak) {
            return sock.sendMessage(from, {
                text: `💫 Kalian belum tercatat sebagai pasangan.`,
                mentions: [yangDiajakJid]
            }, { quoted: msg });
        }

        pendingPutus[yangDiajak] = { pengajak, from };

        await sock.sendMessage(from, {
            text: `💔 *Ajakan Putus*\n\nKamu meminta @${yangDiajak} untuk putus.`,
            mentions: [yangDiajakJid]
        }, { quoted: msg });

        await sock.sendMessage(from, {
            text: `💔 *Konfirmasi Putus*\n\n@${yangDiajak}, kamu diajak putus oleh @${pengajak}.\n_Balas dengan *aku mau* untuk menyetujui._`,
            mentions: [yangDiajakJid, `${pengajak}@s.whatsapp.net`]
        });
    }

    // === RESPON "aku mau"
    if (text.toLowerCase() === "aku mau") {
        const penjawab = sender.split("@")[0];

        // === Terima ajakan pacaran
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
                text: `💝 *Resmi Pacaran*\n\nSelamat @${penjawab} & @${pengajak}! ✨\n• Tanggal jadian — *${now}*`,
                mentions: [`${penjawab}@s.whatsapp.net`, `${pengajak}@s.whatsapp.net`]
            }, { quoted: msg });
        }

        // === Terima ajakan putus
        else if (pendingPutus[penjawab]) {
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
                text: `💔 *Resmi Putus*\n\n@${penjawab} dan @${pengajak} sudah berpisah.\n_Semangat move on ya._`,
                mentions: [`${penjawab}@s.whatsapp.net`, `${pengajak}@s.whatsapp.net`]
            }, { quoted: msg });
        }
    }
};
