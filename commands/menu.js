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
┣ 📜 .menu / !allmenu
┣ 📋 !listmenu
┣ 👑 .owner
┣ 🛠 !adminmenu
╰──────────────⬣

🧠 *STEVIA AI & PENCARIAN*
┣ 🌸 stevia / .stevia (panggil langsung tanpa titik)
┣ 🎙️ stevia vn <pesan> / sebut Stevia di VN (emosi adaptif otomatis)
┣ 🎭 stevia mode / gaya / speaker / speed / status / reset
┣ 🧠 stevia inget <info> / memori · ingetin / tiap jam 8 pagi ingetin <pesan>
┣ 📋 stevia catat todo <tugas> · todo · selesai todo <no> · hapus todo <no>
┣ 🎵 stevia puterin lagu <judul> · !lirik <judul>
┣ 📚 stevia cariin buku / artikel <judul> (reply angka → PDF)
┣ 🎬 stevia cariin film <judul> · .vid <kata kunci>
┣ 🎨 .gam <kata kunci> · .cuaca <kota>
╰──────────────⬣

🎨 *STIKER*
┣ 🖼 .stkr · .toimg
┣ 😵 .strss <teks>
┣ 😂 .stmm <atas>|<bawah>
┣ ✨ .stnim
┣ 🧹 .rstkr <pack>|<author>
┣ 🔊 .stkaudio [teks/reply video/audio]
┣ 🎵 .stkmusik [judul lagu / reply media]
┣ 🎧 .rstaudio [nama sound meme]
╰──────────────⬣

📥 *DOWNLOADER*
┣ ⬇️ .media [link] / stevia downloadin [link]
┣ 🎧 .play [judul lagu] (filter musik ketat)
┣ 📦 !apk [nama aplikasi]
╰──────────────⬣

💘 *BUCIN ZONE*
┣ 💞 !comblang
┣ ❤️ !pacaran yuk @user
┣ 💔 !putus yuk @user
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
┣ 📝 !daftar Nama | Umur
┣ 👤 .profil / !profil
┣ 🎁 !lmclaim · !tflimit @user <jumlah>
╰──────────────⬣

🔧 *ADMIN TOOLS*
┣ 🚪 !adminmenu
┃ ➜ Menampilkan Admin Menu
╰──────────────⬣

📚 *PANDUAN*
┣ 📖 .tutorial
╰──────────────⬣

✦ Trust your ideas  
Enjoy the experience ☁️  
> \`© MR.A Dev – 2026\`
`.trim();
}

export function tutorialMenu() {

        return `
╭═══〔 📚 *TUTORIAL STEVIA* 〕═══⬣
┃ Panduan menggunakan fitur bot
╰════════════════════⬣

📌 *MENU UTAMA*
┣ 📜 .menu / !allmenu
┃ ➜ Menampilkan menu utama & semua fitur bot
┃
┣ 📋 !listmenu
┃ ➜ Menampilkan menu ringkas
┃
┣ 👑 .owner
┃ ➜ Menghubungi owner bot
╰──────────────⬣

🧠 *STEVIA AI & VOICE NOTE*
┣ 🌸 stevia / stevi <obrolan> (tanpa titik)
┃ ➜ Ngobrol santai, Stevia sapa namamu otomatis:
┃   *stevia vn <pesan>*, *stevia chat <pesan>*,
┃   *stevia mode auto/1:2/chat/vn*, *stevia gaya santai/kalem/ceria/serius/humoris*,
┃   *stevia speaker 0-9*, *stevia speed 1.0*,
┃   *stevia auto on/off*, *stevia nimbrung on/off*,
┃   *stevia status*, *stevia reset*
┃
┣ 🎙️ Sebut "Stevia" di Voice Note
┃ ➜ Stevia dengar & balas langsung pakai VN suara cewek (intonasi manja/semangat/ngantuk malam otomatis)
┃
┣ 🧠 Memori, Pengingat Rutin & To-Do
┃ ➜ *stevia inget <info>* · *stevia memori* · *stevia lupa memori*
┃ ➜ *stevia ingetin 30 menit lagi <pesan>* · *stevia tiap jam 8 pagi ingetin kerja* · *reminder*
┃ ➜ *stevia catat todo <tugas>* · *todo* · *selesai todo 1* · *hapus todo 1*
┃
┣ 🔎 Pencarian Pintar Stevia
┃ ➜ *stevia cariin buku <judul>* / *artikel <topik>* (reply angka → kirim PDF)
┃ ➜ *stevia cariin film <judul>* (info & tautan streaming)
┃ ➜ *stevia puterin lagu <judul>* / *stevia cari video <judul>*
┃
┣ 🎨 .gam <kata kunci> · 🌦 .cuaca <kota> · 🎶 !lirik <judul>
┃ ➜ Gratis real-time tanpa API key
╰──────────────⬣

🎨 *STIKER*
┣ 🖼 .stkr / .toimg
┃ ➜ Reply gambar/video jadi stiker, atau stiker ke PNG
┃
┣ 😵 .strss <teks>
┃ ➜ Stiker teks & emoji besar
┃
┣ 😂 .stmm teks atas | teks bawah
┃ ➜ Membuat stiker meme
┃
┣ ✨ .stnim
┃ ➜ Membuat stiker animasi
┃
┣ 🧹 .rstkr <pack>|<author>
┃ ➜ Mengganti pack dan author stiker
┃
┣ 🔊 .stkaudio <teks> / reply video/audio
┃ ➜ Stiker bersuara asli WA (ikon speaker mute/unmute)
┃
┣ 🎵 .stkmusik <judul lagu> / reply media
┃ ➜ Stiker musik langsung dari lagu YouTube
┃
┣ 🎧 .rstaudio <nama sound>
┃ ➜ Reply stiker/gambar + sound meme MyInstants
╰──────────────⬣

📥 *DOWNLOADER*
┣ ⬇️ .media <link> atau *stevia downloadin <link>*
┃ ➜ Download media TikTok, YouTube, Instagram, Facebook, dll (bisa reply link)
┃
┣ 🎵 .play <judul/penyanyi> & 🎬 .vid <kata kunci>
┃ ➜ Cari lagu (filter musik ketat) / video YouTube lalu reply angka 1–10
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
┣ 🔠 !sambungkata
┃ ➜ Susun kata berantai bersama member grup
┃
┣ 🎣 !mancing · 🎰 !slot · 💣 !bom · 🧠 !fam100
┣ 🤔 !truth · 🔥 !dare · ❓ !mister · 😈 !roast · 🔮 !ramal
┣ 🖐️ !tampar · 👊 !pukul · 😘 !cium · 🫂 !peluk
╰──────────────⬣

💰 *SALDO & PROFIL*
┣ 📝 !daftar Nama | Umur
┃ ➜ Daftar akun di bot
┃
┣ 👤 .profil / !profil
┃ ➜ Melihat profil, XP & saldo
┃
┣ 🎁 !lmclaim · !tflimit @user <jumlah>
┃ ➜ Klaim & transfer limit media harian
╰──────────────⬣

🔧 *ADMIN & GRUP TOOLS*
┣ 🚪 !kick @user · 📣 !tagall · 👻 !hidetag <pesan>
┣ 🔒 !clg / 🔓 !opg · ⏰ !setqc · 🕒 !autoclose / !autoopen <HH:MM>
┣ 🛡️ !antispam / !antiforward / !verifikasi / !shield on/off · ⚠️ !warn / !cekwarn
┣ 📜 !setrules / !rules · 📌 !setcatatan / !catatan · 🚨 !lapor / !tagadmin
┣ 🎴 !setintrocard / !setoutcard · 🔔 !notif / !gruppic on/off
┣ 🤖 !antilink / !antistatus / !badword / !antibot on/off
╰──────────────⬣

✨ *TIPS PENGGUNAAN*
┣ 📌 Reply pesan jika fitur butuh media atau link
┣ 📌 Tag user jika fitur butuh target
┣ 📌 Jangan spam Stevia 4x berturut-turut biar gak diomelin pakai VN 😅
╰──────────────⬣

🤖 Selamat menggunakan bot!

Enjoy the experience ☁️  
> © MR.A Dev – 2026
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
