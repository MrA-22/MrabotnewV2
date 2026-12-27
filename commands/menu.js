import fs from "fs";
import axios from "axios";
import { generateWAMessageFromContent, prepareWAMessageMedia, WAProto, jidNormalizedUser } from "@whiskeysockets/baileys";
import { makeUniqueThumbnail } from "../moduls/unik.js";
import { getGroupConfig } from "../moduls/config.js";
import { getOrCreateMenuGreetingVn, isMenuGreetingVnCached } from "../lib/tts.js";

let cachedBotPp = { buffer: null, fetchedAt: 0 };
const BOT_PP_TTL_MS = 10 * 60 * 1000;

async function getMenuThumbnail(sock) {
        const thumbPath = './bot/menu.jpg';
        const now = Date.now();
        try {
                if (cachedBotPp.buffer && (now - cachedBotPp.fetchedAt) < BOT_PP_TTL_MS) {
                        return await makeUniqueThumbnail(cachedBotPp.buffer);
                }
                const botJid = sock?.user?.id ? jidNormalizedUser(sock.user.id) : '';
                if (botJid) {
                        const ppUrl = await sock.profilePictureUrl(botJid, 'image').catch(() => null);
                        if (ppUrl) {
                                const res = await axios.get(ppUrl, { responseType: 'arraybuffer', timeout: 8_000 });
                                const buf = Buffer.from(res.data);
                                if (buf.length > 500) {
                                        cachedBotPp = { buffer: buf, fetchedAt: now };
                                        return await makeUniqueThumbnail(buf);
                                }
                        }
                }
        } catch {}

        if (fs.existsSync(thumbPath)) {
                try {
                        return await makeUniqueThumbnail(thumbPath);
                } catch (err) {
                        console.error("❌ Gagal buat thumbnail unik:", err);
                }
        }
        return null;
}

async function sendMenuGreetingVn({ sock, msg, from }) {
        let stopRecording = null;
        if (!isMenuGreetingVnCached() && sock?.sendPresenceUpdate && from) {
                let stopped = false;
                let timer = null;
                stopRecording = () => {
                        if (stopped) return;
                        stopped = true;
                        if (timer) clearTimeout(timer);
                        sock.sendPresenceUpdate('paused', from).catch(() => {});
                };
                sock.sendPresenceUpdate('recording', from).catch(() => {});
                timer = setTimeout(stopRecording, 7_500);
                if (typeof timer.unref === 'function') timer.unref();
        }
        try {
                const vn = await getOrCreateMenuGreetingVn();
                stopRecording?.();
                await sock.sendMessage(from, {
                        audio: vn.buffer,
                        mimetype: vn.mimetype,
                        ptt: true
                }, { quoted: msg });
        } catch (err) {
                stopRecording?.();
                console.warn("⚠️ Gagal kirim VN .menu:", err.message);
        }
}

export async function menuCommand({ sock, msg, from, senderName, mentionJid }) {
        await sock.sendMessage(from, {
                react: {
                        text: "📋",
                        key: msg.key
                }
        }).catch(() => {});
        const tanggal = new Date().toLocaleDateString('id-ID', {
                weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
        });
        const waktu = new Date().toLocaleTimeString('id-ID', {
                hour: '2-digit', minute: '2-digit'
        });

        const menuText = `
═══〔 🌸 *STEVIA MENU* 〕═══⬣
┃ Halo, *\`${senderName}\`* ! Aku siap bantu 💖
┃
┃ 📆 *Tanggal* : ${tanggal}
┃ ⏰ *Waktu*   : ${waktu}
┃
┃ ✦ Bot WhatsApp
┃ ✦ AI • Tools • Game • Stiker • Stiker Suara
╰════════════════════⬣

📌 *PILIH MENU MELALUI TOMBOL DI BAWAH*
┣ 📜 *All Menu* — Semua fitur bot
┣ 🎨 *Menu Stiker* — Stiker & Stiker Audio
┣ 🪪 *Profil Saya* — Kartu profil & XP
┣ 📚 *Tutorial* — Panduan penggunaan bot
┣ 🛡️ *Admin Menu* — Kontrol & proteksi grup
┣ 👑 *Owner* — Kontak developer bot
╰──────────────⬣

> © MR.A Dev – 2026
`.trim();

        const groupConfig = getGroupConfig();
        const allowImage = groupConfig[from]?.allowImage !== false;

        let thumbnail = null;
        if (allowImage) {
                thumbnail = await getMenuThumbnail(sock);
        }

        const quickButtons = [
                { display_text: "📜 All Menu", id: ".allmenu" },
                { display_text: "🎨 Menu Stiker", id: ".menustiker" },
                { display_text: "🪪 Profil Saya", id: ".profil" },
                { display_text: "📚 Tutorial", id: ".tutorial" },
                { display_text: "🛡️ Admin Menu", id: ".adminmenu" },
                { display_text: "👑 Owner", id: ".owner" }
        ].map(btn => ({
                name: "quick_reply",
                buttonParamsJson: JSON.stringify({
                        display_text: btn.display_text,
                        id: btn.id
                })
        }));

        try {
                let headerMedia = {};
                if (allowImage && thumbnail) {
                        const media = await prepareWAMessageMedia(
                                { image: thumbnail },
                                { upload: sock.waUploadToServer }
                        );
                        headerMedia = {
                                hasMediaAttachment: true,
                                imageMessage: media.imageMessage
                        };
                }

                const interactiveMsg = generateWAMessageFromContent(
                        from,
                        {
                                viewOnceMessage: {
                                        message: {
                                                messageContextInfo: {
                                                        deviceListMetadata: {},
                                                        deviceListMetadataVersion: 2
                                                },
                                                interactiveMessage: WAProto.Message.InteractiveMessage.fromObject({
                                                        header: WAProto.Message.InteractiveMessage.Header.fromObject({
                                                                title: "🌸 MENU UTAMA STEVIA",
                                                                subtitle: "Bot WhatsApp – AI ✦ Game ✦ Tools",
                                                                ...headerMedia
                                                        }),
                                                        body: WAProto.Message.InteractiveMessage.Body.fromObject({
                                                                text: menuText
                                                        }),
                                                        footer: WAProto.Message.InteractiveMessage.Footer.fromObject({
                                                                text: "MR.A Dev · Multi-prefix ! . / #"
                                                        }),
                                                        nativeFlowMessage: WAProto.Message.InteractiveMessage.NativeFlowMessage.fromObject({
                                                                buttons: quickButtons
                                                        }),
                                                        contextInfo: mentionJid ? { mentionedJid: [mentionJid] } : undefined
                                                })
                                        }
                                }
                        },
                        { quoted: msg, userJid: sock.user?.id ? jidNormalizedUser(sock.user.id) : undefined }
                );

                await sock.relayMessage(from, interactiveMsg.message, {
                        messageId: interactiveMsg.key.id,
                        additionalNodes: [
                                {
                                        tag: "biz",
                                        attrs: {},
                                        content: [
                                                {
                                                        tag: "interactive",
                                                        attrs: { type: "native_flow", v: "1" },
                                                        content: [
                                                                { tag: "native_flow", attrs: { v: "9", name: "mixed" } }
                                                        ]
                                                }
                                        ]
                                }
                        ]
                });
                sendMenuGreetingVn({ sock, msg, from }).catch(() => {});
                return;
        } catch (err) {
                console.warn("⚠️ Interactive button menu fallback:", err.message);
        }

        const fallbackMessage = {
                text: menuText,
                contextInfo: mentionJid ? { mentionedJid: [mentionJid] } : {}
        };

        if (allowImage && thumbnail) {
                fallbackMessage.contextInfo.externalAdReply = {
                        title: "🌸 MENU UTAMA STEVIA",
                        body: "Bot WhatsApp – AI ✦ Game ✦ Tools",
                        thumbnail,
                        mediaType: 1,
                        renderLargerThumbnail: true
                };
        }

        try {
                await sock.sendMessage(from, fallbackMessage, { quoted: msg });
        } catch {
                await sock.sendMessage(from, { text: menuText }, { quoted: msg });
        }
        sendMenuGreetingVn({ sock, msg, from }).catch(() => {});
}
// MENU LENGKAP (Command: !allmenu)
export function allMenu({ senderName }) {
        return `
╭═══〔 🌸 *STEVIA SYSTEM* 〕═══⬣
┣ 🤖 Bot WhatsApp ✦ AI ✦ Game ✦ Tools
┣ Halo, *\`${senderName}\`* 👋
╰════════════════════⬣

📌 *MENU UTAMA*
┣ 📜 !allmenu
┣ 📋 !listmenu
┣ 👑 .owner
┣ 🛠 !adminmenu
╰──────────────⬣

🧠 *AI & TOOLS*
┣ 🌸 stevia / .stevia (AI lokal tanpa titik, chat & VN cewek)
┣ 🎙️ stevia vn <pesan> / sebut Stevia di VN
┣ 🎨 .gam
┣ 🌦 .cuaca
╰──────────────⬣

🎨 *STIKER*
┣ 🖼 .stkr
┣ 😵 .strss
┣ 😂 .stmm
┣ ✨ .stnim
┣ 🧹 .rstkr
┣ 🔊 .stkaudio [teks/reply video/audio]
┣ 🎵 .stkmusik [judul lagu / reply media]
╰──────────────⬣

📥 *DOWNLOADER*
┣ ⬇️ .media [semua link]
╰──────────────⬣

💘 *BUCIN ZONE*
┣ 💞 !comblang
┣ ❤️ !pacaran yuk 
┣ 💔 !putus yuk 
╰──────────────⬣

🎮 *GAME*
┣ 🎵 !tebaklagu
┣ 🖼️ !tebakgambar
┣ 🔠 !sambungkata
┣ 🎣 !mancing
┣ 🎰 !slot
┣ 💣 !bom
┣ 🧠 !fam100
┣ 🎲 !kocok
┣ 🤔 !truth
┣ 🔥 !dare
┣ ❓ !mister
┣ 😈 !roast
┣ 🔮 !ramal
┣ 🖐️ !tampar
┣ 👊 !pukul
┣ 😘 !cium
┣ 🫂 !peluk
╰──────────────⬣

💰 *SALDO & PROFIL*
┣ 📝 !daftar
┣ 👤 !profil
╰──────────────⬣

🔧 *ADMIN TOOLS*
┣ 🚪 !adminmenu
┃ ➜ Menampilkan Admin Menu
╰──────────────⬣

📚 *PANDUAN*
┣ 📖 !tutorial
╰──────────────⬣

✦ Trust your ideas  
Enjoy the experience ☁️  
> \`© Mr.A Dev – 2025\`
`.trim();
}

export function tutorialMenu() {

        return `
╭═══〔 📚 *TUTORIAL STEVIA* 〕═══⬣
┃ Panduan menggunakan fitur bot
╰════════════════════⬣

📌 *MENU UTAMA*
┣ 📜 !allmenu
┃ ➜ Menampilkan semua menu bot
┃
┣ 📋 !listmenu
┃ ➜ Menampilkan menu ringkas
┃
┣ 👑 .owner
┃ ➜ Menghubungi owner bot
╰──────────────⬣

🧠 *AI & TOOLS*
┣ 🌸 stevia / stevi <obrolan> (atau .stevia)
┃ ➜ Tanpa titik! Bisa balas chat atau VN cewek:
┃   *stevia vn <pesan>*, *stevia kirim pesan pribadi ke ...*,
┃   *.stevia auto on/off*, *.stevia nimbrung on/off*,
┃   *.stevia mode vn/chat/auto*, *.stevia status*, *.stevia reset*
┃
┣ 🎙️ Sebut "Stevia" di Voice Note
┃ ➜ Stevia dengar & balas langsung pakai VN cewek
┃
┣ 🎨 .gam kata kunci
┃ ➜ Cari gambar gratis tanpa API key
┃
┣ 🌦 .cuaca kota
┃ ➜ Melihat cuaca kota real-time
╰──────────────⬣

🎨 *STIKER*
┣ 🖼 .stkr
┃ ➜ Reply gambar/video jadi stiker
┃
┣ 😵 .strss
┃ ➜ Stiker dengan efek stress
┃
┣ 😂 .stmm teks atas | teks bawah
┃ ➜ Membuat stiker meme
┃
┣ ✨ .stnim
┃ ➜ Membuat stiker animasi
┃
┣ 🧹 .rstkr
┃ ➜ Menganti pack dan autor stiker
┃
┣ 🔊 .stkaudio <teks> / reply video/audio
┃ ➜ Stiker bersuara asli WA (ikon speaker mute/unmute)
┃
┣ 🎵 .stkmusik <judul lagu> / reply media
┃ ➜ Stiker musik langsung dari lagu YouTube
╰──────────────⬣

📥 *DOWNLOADER*
┣ ⬇️ .media link
┃ ➜ Download media dari:
┃   YouTube, TikTok, Instagram, dll
┃
┣ 📌 Contoh
┃ ➜ .media https://youtube.com/xxxx
╰──────────────⬣

💘 *BUCIN ZONE*
┣ 💞 !comblang
┃ ➜ Random jodoh di grup
┃
┣ ❤️ !pacaran yuk @user
┃ ➜ Mengajak seseorang pacaran
┃
┣ 💔 !putus yuk @user
┃ ➜ Putus dengan pasangan
╰──────────────⬣

🎮 *GAME*
┣ 🎵 !tebaklagu
┃ ➜ Tebak judul lagu dari audio
┃
┣ 🖼 !tebakgambar
┃ ➜ Tebak gambar yang dikirim bot
┃
┣ 🎵 !sambungkata
┃ ➜ Susun huruf yang tersedia hingga menjadi sebuah kalimat
┃
┣ 🎣 !mancing
┃ ➜ Game memancing ikan
┃
┣ 🎰 !slot
┃ ➜ Game mesin slot
┃
┣ 💣 !bom
┃ ➜ Game bom keberuntungan
┃
┣ 🧠 !fam100
┃ ➜ Game Family 100
┃
┣ 🤔 !truth
┃ ➜ Pertanyaan jujur
┃
┣ 🔥 !dare
┃ ➜ Tantangan lucu
┃
┣ ❓ !Mister
┃ ➜ Jawaban random
┃
┣ 🖐️ !tampar
┃ ➜ minigame untuk menampar
┃
┣ 👊 !pukul
┃ ➜ minigame untuk memukul
┃
┣ 😘 !cium
┃ ➜ minigame untuk mencium
┃
┣ 🫂 !peluk
┃ ➜ minigame untuk memeluk
╰──────────────⬣

💰 *SALDO & PROFIL*
┣ 📝 !daftar Nama | Umur
┃ ➜ Daftar akun di bot
┃
┣ 👤 !profil
┃ ➜ Melihat profil & saldo
╰──────────────⬣

🔧 *ADMIN TOOLS*
┣ 🚪 !kick @user
┃ ➜ Mengeluarkan member
┃
┣ 📣 !tagall
┃ ➜ Tag semua anggota
┃
┣ 👻 !hidetag pesan
┃ ➜ Kirim pesan tanpa terlihat tag
┃
┣ 🔒 !clg
┃ ➜ Menutup grup
┃
┣ 🔓 !opg
┃ ➜ Membuka grup
┃
┣ 🎴 !setintrocard / !setoutcard
┃ ➜ !setintrocard : Mengatur kartu intro member masuk
┃ ➜ !setoutcard   : Mengatur kartu keluar member
┃
┣ 🔔 !notif on/off
┃ ➜ On  : Mengaktifkan notifikasi member masuk/keluar
┃ ➜ Off : Fitur dimatikan
┃
┣ 🖼️ !gruppic on/off
┃ ➜ On  : Bot akan mengirim gambar di grup
┃ ➜ Off : Fitur dimatikan
┃
┣ 🚫 !antistatus on/off
┃ ➜ On  : semua member dapat mentag grup status
┃ ➜ Off : Fitur dimatikan
╰──────────────⬣

✨ *TIPS PENGGUNAAN*
┣ 📌 Reply pesan jika fitur butuh media
┣ 📌 Tag user jika fitur butuh target
┣ 📌 Gunakan link lengkap untuk downloader
╰──────────────⬣

🤖 Selamat menggunakan bot!

Enjoy the experience ☁️  
> © Mr.A Dev – 2025
`.trim();

}
// FUNGSI BANTU – Kotak format
function formatBoxedText(title, lines) {
        const top = `╭── 🃏 ${title} ──⬣`;
        const body = lines.map(line => `│${line}`).join('\n');
        const bottom = '╰⬣';
        return `${top}\n${body}\n${bottom}`;
}

// MENU STIKER KHUSUS (Command: !menu stiker)
export async function menuStiker({ sock, msg, from }) {
        const lines = [
                '    🖼 *.stkr*',
                '   ➠  Balas/kirim gambar → jadi stiker',
                '',
                '   ✏️ *.strss <teks>*',
                '   ➠ Ubah teks jadi stiker besar',
                '',
                '   📝 *.stmm <atas>|<bawah>*',
                '   ➠ Gambar jadi stiker meme teks',
                '   ➠ Bisa pakai emoji 🐶😂🔥',
                '',
                '   🎞 *.stnim*',
                '   ➠ Buat stiker animasi dari video/gif.',
                '',
                '   🔊 *.stkaudio <teks>* / reply video',
                '   ➠ Stiker bersuara asli WA (ikon speaker)',
                '',
                '   🎵 *.stkmusik <judul lagu>*',
                '   ➠ Stiker musik dari lagu YouTube / reply media',
                '',
                '   🎧 *.rstaudio <nama sound / lagu>*',
                '   ➠ Reply stiker/gambar + sound meme MyInstants (cth: fahh)',
        ];

        const menuText = formatBoxedText('MENU STIKER', lines);

        await sock.sendMessage(from, { text: menuText }, { quoted: msg });

        // 🌀 Tambahkan reaction
        await sock.sendMessage(from, {
                react: {
                        text: "🎨",
                        key: msg.key
                }
        });
}
