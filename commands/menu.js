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

function getJakartaDateTime() {
        const now = new Date();
        const tanggal = now.toLocaleDateString('id-ID', {
                timeZone: 'Asia/Jakarta',
                weekday: 'long',
                year: 'numeric',
                month: 'long',
                day: 'numeric'
        });
        const waktu = now.toLocaleTimeString('id-ID', {
                timeZone: 'Asia/Jakarta',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false
        }).replace(':', '.');
        return { tanggal, waktu };
}

export async function menuCommand({ sock, msg, from, senderName, mentionJid }) {
        await sock.sendMessage(from, {
                react: {
                        text: "🌸",
                        key: msg.key
                }
        }).catch(() => {});

        const { tanggal, waktu } = getJakartaDateTime();
        const safeName = String(senderName || 'Kamu').trim() || 'Kamu';

        const menuText = `
🌸 *Stevia Menu*
Hai, *${safeName}* ✨

> ${tanggal} · ${waktu} WIB
> Tekan tombol *Pilih Menu* di bawah untuk langsung menjalankan perintah.

> _Stevia · Mr.A Dev_
`.trim();

        const fallbackText = `
🌸 *Stevia Menu*
Hai, *${safeName}* ✨

> ${tanggal} · ${waktu} WIB

*Daftar Menu*
> \`.allmenu\` semua fitur lengkap
> \`.menustiker\` stiker & stiker suara
> \`.tutorial\` panduan penggunaan
> \`.profil\` kartu profil & XP
> \`.lmclaim\` klaim limit harian
> \`.stevia\` panduan & status AI
> \`.adminmenu\` kontrol grup
> \`.owner\` kontak developer

> _Stevia · Mr.A Dev_
`.trim();

        const groupConfig = getGroupConfig();
        const allowImage = groupConfig[from]?.allowImage !== false;

        let thumbnail = null;
        if (allowImage) {
                thumbnail = await getMenuThumbnail(sock);
        }

        const selectButtons = [
                {
                        name: "single_select",
                        buttonParamsJson: JSON.stringify({
                                title: "✨ Pilih Menu",
                                sections: [
                                        {
                                                title: "🌸 Menu Utama",
                                                rows: [
                                                        { title: "📜 All Menu", description: "Lihat semua perintah lengkap", id: ".allmenu" },
                                                        { title: "🎨 Menu Stiker", description: "Stiker foto, teks, emoji & audio", id: ".menustiker" },
                                                        { title: "📖 Panduan", description: "Tutorial cara pakai fitur Stevia", id: ".tutorial" },
                                                        { title: "🪪 Profil Saya", description: "Kartu profil, saldo & XP", id: ".profil" },
                                                        { title: "🎁 Klaim Limit", description: "Ambil +10 limit & +15 XP harian", id: ".lmclaim" }
                                                ]
                                        },
                                        {
                                                title: "✨ Stevia AI & Pencarian",
                                                rows: [
                                                        { title: "🌸 Panduan AI", description: "Cara ngobrol & fitur pintar Stevia", id: ".stevia" },
                                                        { title: "💫 Status Stevia", description: "Cek mode, gaya & suara VN", id: ".stevia status" },
                                                        { title: "🎀 Gaya Bicara", description: "Pilih gaya obrolan Stevia", id: ".stevia gaya" },
                                                        { title: "🎵 Cari Lagu (.play)", description: "Format putar & unduh lagu", id: ".play" },
                                                        { title: "📥 Unduh Media (.media)", description: "Download IG, TikTok, YT & FB", id: ".media" },
                                                        { title: "🖼️ Cari Gambar (.gam)", description: "Format pencarian gambar", id: ".gam" },
                                                        { title: "🎬 Cari Video (.vid)", description: "Format pencarian video YT", id: ".vid" },
                                                        { title: "🌤️ Cuaca Jakarta", description: "Contoh cek cuaca real-time", id: ".cuaca Jakarta" }
                                                ]
                                        },
                                        {
                                                title: "🛡️ Grup & Developer",
                                                rows: [
                                                        { title: "🛡️ Admin Menu", description: "Kontrol & keamanan grup", id: ".adminmenu" },
                                                        { title: "👑 Owner", description: "Info & kontak developer", id: ".owner" }
                                                ]
                                        }
                                ]
                        })
                }
        ];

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
                                                                title: "🌸 Stevia",
                                                                subtitle: "AI · Media · Stiker · Hiburan",
                                                                ...headerMedia
                                                        }),
                                                        body: WAProto.Message.InteractiveMessage.Body.fromObject({
                                                                text: menuText
                                                        }),
                                                        footer: WAProto.Message.InteractiveMessage.Footer.fromObject({
                                                                text: "Multi-prefix ! . / #"
                                                        }),
                                                        nativeFlowMessage: WAProto.Message.InteractiveMessage.NativeFlowMessage.fromObject({
                                                                buttons: selectButtons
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
                text: fallbackText,
                contextInfo: mentionJid ? { mentionedJid: [mentionJid] } : {}
        };

        if (allowImage && thumbnail) {
                fallbackMessage.contextInfo.externalAdReply = {
                        title: "🌸 Stevia",
                        body: "AI · Media · Stiker · Hiburan",
                        thumbnail,
                        mediaType: 1,
                        renderLargerThumbnail: true
                };
        }

        try {
                await sock.sendMessage(from, fallbackMessage, { quoted: msg });
        } catch {
                await sock.sendMessage(from, { text: fallbackText }, { quoted: msg });
        }
        sendMenuGreetingVn({ sock, msg, from }).catch(() => {});
}

// MENU LENGKAP (Command: .allmenu / !allmenu)
export function allMenu({ senderName }) {
        const safeName = String(senderName || 'Kamu').trim() || 'Kamu';
        return `
🌸 *Stevia All Menu*
Hai, *${safeName}* — pilih perintah yang ingin dipakai ✨

*Utama*
> \`.menu\` menu tombol interaktif
> \`.allmenu\` semua fitur lengkap
> \`.tutorial\` panduan penggunaan
> \`.adminmenu\` kontrol grup
> \`.owner\` kontak developer

*Stevia AI & Asisten*
> \`stevia <pesan>\` ngobrol santai
> \`stevia vn <pesan>\` balas voice note
> \`stevia mode\` · \`gaya\` · \`speaker\` · \`speed\`
> \`stevia status\` · \`reset\` cek & reset chat
> \`stevia inget <info>\` · \`memori\`
> \`stevia ingetin <waktu> <pesan>\` pengingat
> \`stevia catat todo <tugas>\` · \`todo\`
> \`stevia nyalakan notif / antibot / antistatus\`
> \`stevia tutup / buka grup\` · kontrol grup natural

*Pencarian & Media*
> \`.play <judul>\` cari & unduh lagu MP3
> \`.media <link>\` unduh IG, TikTok, YT, FB
> \`.vid <kata kunci>\` cari & unduh video
> \`.gam <kata kunci>\` cari gambar
> \`.cuaca <kota>\` info cuaca real-time
> \`!lirik <judul>\` cari lirik lagu
> \`!apk <nama>\` unduh file APK
> \`stevia cariin buku <judul>\` cari buku PDF
> \`stevia cariin artikel <topik>\` cari artikel PDF
> \`stevia cariin film <judul>\` info & streaming
> \`.short <link>\` · \`stevia short link ini\`
> \`.ceklink <link>\` · auto cek link grup (\`stevia matikan ceklink\`)
> \`.img2pdf\` · \`stevia jadiin pdf\` gabung foto → PDF

*Stiker*
> \`.stkr\` · \`.toimg\` gambar ↔ stiker
> \`.strss <teks>\` stiker teks & emoji warna
> \`.stmm <atas>|<bawah>\` stiker meme
> \`.stnim\` stiker animasi video/GIF
> \`.rstkr <pack>|<author>\` ubah pack stiker
> \`.stkaudio <teks/reply>\` stiker suara WA
> \`.stkmusik <judul>\` stiker musik YouTube
> \`.rstaudio <sound>\` stiker + sound meme

*Profil & Limit*
> \`!daftar Nama | Umur\` daftar akun
> \`.profil\` kartu profil, saldo & XP
> \`.lmclaim\` klaim +10 limit & +15 XP
> \`!tflimit @user <jumlah>\` transfer limit

*Seru-seruan & Game*
> \`!comblang\` · \`!pacaran yuk @user\` · \`!putus yuk @user\`
> \`!tebaklagu\` · \`!tebakgambar\` · \`!sambungkata\` · \`!fam100\`
> \`!mancing\` · \`!slot\` · \`!bom\` · \`!kocok\`
> \`!truth\` · \`!dare\` · \`!mister\` · \`!roast\` · \`!ramal\`
> \`!tampar\` · \`!pukul\` · \`!cium\` · \`!peluk\`

> 📋 Perintah bot: \`.menu\`
> Prefix didukung: \`!\` \`.\` \`/\` \`#\` · _Stevia · Mr.A Dev_
`.trim();
}

export function tutorialMenu() {
        return `
📖 *Panduan Stevia*
Cara singkat pakai semua fitur ✨

*Menu & Navigasi*
> \`.menu\` buka tombol *Pilih Menu*
> \`.allmenu\` lihat semua perintah
> \`.owner\` hubungi developer bot

*Ngobrol dengan Stevia AI*
> \`stevia <pesan>\` ngobrol santai tanpa titik
> \`stevia vn <pesan>\` balas dengan voice note
> \`stevia chat <pesan>\` balas dengan teks
> \`stevia gaya <santai/kalem/ceria/serius/humoris>\`
> \`stevia mode <auto/1:2/chat/vn>\`
> \`stevia auto on/off\` · \`nimbrung on/off\`
> \`stevia speaker 0-9\` · \`speed 1.0\`
> \`stevia status\` · \`reset\`
> Sebut *"Stevia"* di voice note untuk dibalas VN

*Memori, Pengingat & To-Do*
> \`stevia inget <info>\` · \`memori\` · \`lupa memori\`
> \`stevia ingetin 30 menit lagi <pesan>\`
> \`stevia tiap jam 8 pagi ingetin kerja\` · \`reminder\`
> \`stevia catat todo <tugas>\` · \`todo\`
> \`stevia selesai todo 1\` · \`hapus todo 1\`

*Download & Pencarian*
> \`.media <link>\` IG, TikTok, YT, FB (bisa reply link)
> \`.play <judul>\` balas angka 1–10 untuk unduh MP3
> \`.vid <kata kunci>\` cari video YouTube
> \`.gam <kata kunci>\` cari gambar
> \`.cuaca <kota>\` · \`!lirik <judul>\`
> \`stevia cariin buku <judul>\` balas angka → PDF
> \`stevia cariin artikel <topik>\` balas angka → PDF
> \`stevia cariin film <judul>\` info & streaming
> \`stevia short link ini\` · \`.short <link>\`
> \`.ceklink <link>\` + auto-cek link random di grup
> \`stevia jadiin pdf\` · \`.img2pdf\` gabung foto → PDF

*Stiker & Audio*
> \`.stkr\` reply foto/video → stiker · \`.toimg\` → PNG
> \`.strss <teks>\` stiker teks + emoji warna
> \`.stmm <atas>|<bawah>\` stiker meme
> \`.stnim\` stiker animasi · \`.rstkr <pack>|<author>\`
> \`.stkaudio <teks/reply>\` stiker suara WA
> \`.stkmusik <judul>\` · \`.rstaudio <sound>\`

*Akun, Limit & Grup*
> \`!daftar Nama | Umur\` daftar sekali saja
> \`.profil\` cek saldo, XP & sisa limit
> \`.lmclaim\` klaim +10 limit tiap hari
> \`!tflimit @user <jumlah>\` transfer limit
> \`.adminmenu\` perintah khusus admin grup

> 💡 Reply pesan saat butuh media/link, tag user saat butuh target.
> 📋 Perintah bot: \`.menu\`
`.trim();
}

// MENU STIKER KHUSUS (Command: .menustiker)
export async function menuStiker({ sock, msg, from }) {
        const menuText = `
🎨 *Menu Stiker*
Pilih format stiker favoritmu ✨

*Stiker Dasar*
> \`.stkr\` balas/kirim gambar jadi stiker
> \`.toimg\` ubah stiker jadi gambar PNG
> \`.strss <teks>\` stiker teks + emoji berwarna
> \`.stmm <atas>|<bawah>\` stiker meme teks
> \`.stnim\` stiker animasi video atau GIF
> \`.rstkr <pack>|<author>\` ganti pack stiker

*Stiker Audio & Musik*
> \`.stkaudio <teks/reply>\` stiker bersuara WA
> \`.stkmusik <judul lagu>\` stiker musik YouTube
> \`.rstaudio <sound>\` stiker + sound meme

> 📋 Perintah bot: \`.menu\`
`.trim();

        await sock.sendMessage(from, { text: menuText }, { quoted: msg });

        await sock.sendMessage(from, {
                react: {
                        text: "🎨",
                        key: msg.key
                }
        }).catch(() => {});
}
