import fs from "fs";
import axios from "axios";
import { generateWAMessageFromContent, prepareWAMessageMedia, WAProto, jidNormalizedUser } from "@whiskeysockets/baileys";
import { makeUniqueThumbnail } from "../moduls/unik.js";
import { getGroupConfig } from "../moduls/config.js";
import { getOrCreateMenuGreetingVn, isMenuGreetingVnCached, normalizeVoiceProfile } from "../lib/tts.js";
import { getChatAiPrefs } from "./ai.js";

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

function resolveMenuPersona(sock = null, from = '', botNameOverride = null, voiceProfileOverride = null) {
        const prefs = from ? getChatAiPrefs(from) : {};
        const rawName = botNameOverride || sock?._botContext?.getBotName?.() || prefs.botName || 'Stevia';
        const botName = String(rawName).trim().slice(0, 32) || 'Stevia';
        const rawVoice = voiceProfileOverride || sock?._botContext?.getVoiceProfile?.() || prefs.voiceProfile || 'stevia';
        const voiceProfile = normalizeVoiceProfile(rawVoice);
        const slug = botName.toLowerCase().replace(/[^a-z0-9]/g, '') || 'stevia';
        return { botName, voiceProfile, slug };
}

async function sendMenuGreetingVn({ sock, msg, from, botName = 'Stevia', voiceProfile = 'stevia' }) {
        let stopRecording = null;
        const isDefault = botName.toLowerCase() === 'stevia' && voiceProfile === 'stevia';
        if ((!isDefault || !isMenuGreetingVnCached()) && sock?.sendPresenceUpdate && from) {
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
                const vn = await getOrCreateMenuGreetingVn({ botName, voiceProfile });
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

function getBotLandingUrl() {
        return String(process.env.LANDING_URL || '').trim().replace(/\/+$/, '') || 'https://mrabot.mrapro.site';
}

export async function menuCommand({ sock, msg, from, senderName, mentionJid, botName: botNameArg = null, voiceProfile: voiceArg = null }) {
        await sock.sendMessage(from, {
                react: {
                        text: "🌸",
                        key: msg.key
                }
        }).catch(() => {});

        const { botName, voiceProfile, slug } = resolveMenuPersona(sock, from, botNameArg, voiceArg);
        const { tanggal, waktu } = getJakartaDateTime();
        const safeName = String(senderName || 'Kamu').trim() || 'Kamu';
        const landingUrl = getBotLandingUrl();

        const menuText = `
🌸 *${botName} Menu*
Hai, *${safeName}* ✨

> ${tanggal} · ${waktu} WIB
> Tekan tombol *Pilih Menu* di bawah untuk langsung menjalankan perintah.
> 🌐 Website · ${landingUrl}

> _${botName} · Mr.A Dev_
`.trim();

        const fallbackText = `
🌸 *${botName} Menu*
Hai, *${safeName}* ✨

> ${tanggal} · ${waktu} WIB

*Daftar Menu*
> \`.allmenu\` semua fitur lengkap
> \`.foto\` studio foto HD & edit style anime dll
> \`.menustiker\` stiker & stiker suara
> \`.tutorial\` panduan penggunaan
> \`.profil\` kartu profil & XP
> \`.lmclaim\` klaim limit harian
> \`.${slug}\` panduan & status AI
> \`.adminmenu\` kontrol grup
> \`.owner\` kontak developer
> 🌐 Website · ${landingUrl}

> _${botName} · Mr.A Dev_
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
                                                        { title: "📸 Studio Foto & Edit", description: "HD foto, anime style, polaroid, kolase & alat foto", id: ".foto" },
                                                        { title: "🎨 Menu Stiker", description: "Stiker foto, teks, emoji & audio", id: ".menustiker" },
                                                        { title: "📖 Panduan", description: `Tutorial cara pakai fitur ${botName}`, id: ".tutorial" },
                                                        { title: "🪪 Profil Saya", description: "Kartu profil, saldo & XP", id: ".profil" },
                                                        { title: "🎁 Klaim Limit", description: "Ambil +10 limit & +15 XP harian", id: ".lmclaim" }
                                                ]
                                        },
                                        {
                                                title: `✨ ${botName} AI & Pencarian`,
                                                rows: [
                                                        { title: "🌸 Panduan AI", description: `Cara ngobrol & fitur pintar ${botName}`, id: `.${slug}` },
                                                        { title: `💫 Status ${botName}`, description: "Cek mode, gaya & suara VN", id: `.${slug} status` },
                                                        { title: "🎀 Gaya Bicara", description: `Pilih gaya obrolan ${botName}`, id: `.${slug} gaya` },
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
                                                                title: `🌸 ${botName}`,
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
                sendMenuGreetingVn({ sock, msg, from, botName, voiceProfile }).catch(() => {});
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
                        title: `🌸 ${botName}`,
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
        sendMenuGreetingVn({ sock, msg, from, botName, voiceProfile }).catch(() => {});
}

// MENU LENGKAP (Command: .allmenu / !allmenu)
export function allMenu({ senderName, botName = 'Stevia' }) {
        const safeName = String(senderName || 'Kamu').trim() || 'Kamu';
        const safeBot = String(botName || 'Stevia').trim().slice(0, 32) || 'Stevia';
        const botCall = safeBot.toLowerCase();
        const landingUrl = getBotLandingUrl();
        return `
🌸 *${safeBot} All Menu*
Hai, *${safeName}* — pilih perintah yang ingin dipakai ✨

*Utama*
> \`.menu\` menu tombol interaktif
> \`.allmenu\` semua fitur lengkap
> \`.tutorial\` panduan penggunaan
> \`.adminmenu\` kontrol grup
> \`.owner\` kontak developer

*${safeBot} AI & Asisten*
> \`${botCall} <pesan>\` ngobrol santai
> \`${botCall} vn <pesan>\` balas voice note
> \`${botCall} mode\` · \`gaya\` · \`speaker\` · \`speed\`
> \`${botCall} status\` · \`reset\` cek & reset chat
> \`${botCall} inget <info>\` · \`memori\`
> \`${botCall} ingetin <waktu> <pesan>\` pengingat
> \`${botCall} catat todo <tugas>\` · \`todo\`
> \`${botCall} nyalakan notif / antibot / antistatus\`
> \`${botCall} tutup / buka grup\` · kontrol grup natural

*Pencarian & Media*
> \`.play <judul>\` cari & unduh lagu MP3
> \`.media <link>\` unduh IG, TikTok, YT, FB
> \`.vid <kata kunci>\` cari & unduh video
> \`.gam <kata kunci>\` cari gambar
> \`.cuaca <kota>\` info cuaca real-time
> \`!lirik <judul>\` cari lirik lagu
> \`!apk <nama>\` unduh file APK
> \`${botCall} cariin buku <judul>\` cari buku PDF
> \`${botCall} cariin artikel <topik>\` cari artikel PDF
> \`${botCall} cariin film <judul>\` info & streaming
> \`.short <link>\` · \`${botCall} short link ini\`
> \`.ceklink <link>\` · auto cek link grup (\`${botCall} matikan ceklink\`)
> \`.qr <link/teks>\` buat QR Code instan
> \`.img2pdf\` · \`${botCall} jadiin pdf\` gabung foto → PDF

*Studio Foto & Edit AI*
> \`.foto\` daftar lengkap studio & gaya foto
> \`.hd\` / \`.hdr\` / \`.remini\` jernihkan & HD-in foto 2x–3x
> \`.toanime\` / \`.to3d\` / \`.manhwa\` / \`.tokartun\` / \`.sketsa\` edit style foto AI
> \`.editfoto <gaya>\` anime, 3d, manhwa, ghibli, shinkai, komik, sketsa, cyberpunk dll
> \`.polaroid [caption]\` bingkai polaroid estetis (\`--gelap\`)
> \`.kolase\` / \`.grid\` gabung 2–6 foto jadi kolase
> \`.crop <rasio>\` · \`.bulat\` potong foto (\`1:1\`, \`4:5\`, \`16:9\`, \`9:16\`, PNG bulat)
> \`.rotate <90|180|270>\` · \`.flip\` · \`.blur\` · \`.wm <teks>\`
> \`.kompres [kb]\` · \`.resize <LxT>\` · \`.hapusbg\` · \`.infofoto\`
> \`.gambar <prompt>\` / \`.imagine\` buat gambar AI lokal (\`--ghibli\` / \`--anime\` / \`--3d\`)
> \`.stikerai <prompt>\` stiker AI transparan · \`.rvo\` buka media sekali lihat

*Stiker*
> \`.stkr\` · \`.toimg\` gambar ↔ stiker
> \`.qc <teks/reply>\` stiker gelembung Quote Chat WA
> \`.strss <teks>\` stiker teks klasik (\`.strssvid\` gerak · \`--hijau\` / \`--hitam\`)
> \`.strsscute <teks>\` · \`.strssbadas <teks>\` stiker teks hias (elemen ikut teks + warna random + \`vid\`)
> \`.stmm <atas>|<bawah>\` stiker meme
> \`.stnim\` stiker animasi video/GIF
> \`.rstkr <pack>|<author>\` ubah pack stiker
> \`.stkaudio <teks/reply>\` stiker suara WA
> \`.stkmusik <judul>\` stiker musik YouTube
> \`.rstaudio <sound>\` stiker + sound meme

*Profil, Ekonomi & Toko*
> \`!daftar Nama | Umur\` daftar akun
> \`.profil\` kartu profil, saldo & XP
> \`.daily\` klaim saldo harian beruntun (streak)
> \`.kerja\` shift kerja berhadiah saldo + bonus pet
> \`.pet\` · \`.pet adopsi\` · \`.pet makan\` · \`.pet main\`
> \`.misi\` · \`!misi klaim\` misi harian berhadiah
> \`.top\` leaderboard visual (saldo/xp/streak/ikan/pasangan)
> \`.toko\` · \`!beli <nomor>\` tema & stiker profil card
> \`.koleksi\` lihat item eksklusif yang dimiliki
> \`.gacha\` · \`!gacha sultan\` kotak kejutan berhadiah
> \`.lmclaim\` klaim +10 limit & +15 XP
> \`!tflimit @user <jumlah>\` · \`!tfsaldo @user <jumlah>\`

*Seru-seruan, Menfess, Bucin & Game*
> \`.menfess <nomor> | <pesan>\` kirim pesan anonim & balas rahasia (PM)
> \`!comblang\` · \`!pacaran yuk @user\` · \`!putus\`
> \`!pasangan\` Couple Card · \`!kado\` · \`!anniv\` · \`!bucin\` · \`!gombal\`
> \`!tebakbendera\` · \`!math [level]\` · \`!skorkuis\` kuis + papan skor
> \`!tebaklagu\` · \`!tebakgambar\` · \`!susunkata\` · \`!fam100\`
> \`!mancing\` · \`!tas\` · \`!akuarium\` · \`!infoikan\`
> \`!tokopancing\` · \`!upgradejoran\` · \`!beliumpan <jenis>\`
> \`!simpanikan <no/rarity>\` · \`!ambilikan <no>\` · \`!jualikan <no/semua>\`
> \`!slot\` · \`!bom\` · \`!kocok\` · \`!rob @user\` · \`!duel @user <taruhan>\`
> \`!truth\` · \`!dare\` · \`!mister\` · \`!roast\` · \`!ramal\`
> \`!tampar\` · \`!pukul\` · \`!cium\` · \`!peluk\`

> 📋 Perintah bot: \`.menu\`
> 🌐 Website & Daftar Fitur · ${landingUrl}
> Prefix didukung: \`!\` \`.\` \`/\` \`#\` · _${safeBot} · Mr.A Dev_
`.trim();
}

export function tutorialMenu(botName = 'Stevia') {
        const safeBot = String(botName || 'Stevia').trim().slice(0, 32) || 'Stevia';
        const botCall = safeBot.toLowerCase();
        const landingUrl = getBotLandingUrl();
        return `
📖 *Panduan ${safeBot}*
Cara singkat pakai semua fitur ✨

*Menu & Navigasi*
> \`.menu\` buka tombol *Pilih Menu*
> \`.allmenu\` lihat semua perintah
> \`.owner\` hubungi developer bot

*Ngobrol dengan ${safeBot} AI*
> \`${botCall} <pesan>\` ngobrol santai tanpa titik
> \`${botCall} vn <pesan>\` balas dengan voice note
> \`${botCall} chat <pesan>\` balas dengan teks
> \`${botCall} gaya <santai/kalem/ceria/serius/humoris>\`
> \`${botCall} mode <auto/1:2/chat/vn>\`
> \`${botCall} auto on/off\` · \`nimbrung on/off\`
> \`${botCall} speaker 0-9\` · \`speed 1.0\`
> \`${botCall} status\` · \`reset\`
> Sebut *"${safeBot}"* di voice note untuk dibalas VN

*Memori, Pengingat & To-Do*
> \`${botCall} inget <info>\` · \`memori\` · \`lupa memori\`
> \`${botCall} ingetin 30 menit lagi <pesan>\`
> \`${botCall} tiap jam 8 pagi ingetin kerja\` · \`reminder\`
> \`${botCall} catat todo <tugas>\` · \`todo\`
> \`${botCall} selesai todo 1\` · \`hapus todo 1\`

*Download & Pencarian*
> \`.media <link>\` IG, TikTok, YT, FB (bisa reply link)
> \`.play <judul>\` balas angka 1–10 untuk unduh MP3
> \`.vid <kata kunci>\` cari video YouTube
> \`.gam <kata kunci>\` cari gambar
> \`.cuaca <kota>\` · \`!lirik <judul>\`
> \`${botCall} cariin buku <judul>\` balas angka → PDF
> \`${botCall} cariin artikel <topik>\` balas angka → PDF
> \`${botCall} cariin film <judul>\` info & streaming
> \`${botCall} short link ini\` · \`.short <link>\`
> \`.ceklink <link>\` + auto-cek link random di grup
> \`${botCall} jadiin pdf\` · \`.img2pdf\` gabung foto → PDF

*Studio Foto & Edit AI*
> \`.hd\` / \`.hdr\` reply/kirim foto untuk dijernihkan & diperbesar HD
> \`.toanime\` / \`.to3d\` / \`.manhwa\` / \`.editfoto <gaya>\` ubah foto ke anime, 3D Pixar, manhwa, komik, sketsa dll
> \`.polaroid [caption]\` · \`.kolase\` · \`.hapusbg\` · \`.infofoto\` · \`.foto\`

*Stiker & Audio*
> \`.stkr\` reply foto/video → stiker · \`.toimg\` → PNG
> \`.qc <teks/reply>\` stiker Quote Chat WA
> \`.strss <teks>\` stiker teks klasik (\`.strssvid\` gerak · \`--hijau\` / \`--hitam\`)
> \`.strsscute <teks>\` · \`.strssbadas <teks>\` stiker teks hias cute/badas (bisa \`vid\`)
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
> 🌐 Website & Panduan · ${landingUrl}
> 📋 Perintah bot: \`.menu\`
`.trim();
}

// MENU STIKER KHUSUS (Command: .menustiker)
export async function menuStiker({ sock, msg, from }) {
        const landingUrl = getBotLandingUrl();
        const menuText = `
🎨 *Menu Stiker*
Pilih format stiker favoritmu ✨

*Stiker Dasar*
> \`.stkr\` balas/kirim gambar jadi stiker
> \`.toimg\` ubah stiker jadi gambar PNG
> \`.qc <teks/reply>\` stiker gelembung Quote Chat WA
> \`.strss <teks>\` stiker teks klasik (\`.strssvid\` gerak · \`--hijau\` / \`--hitam\`)
> \`.strsscute <teks>\` stiker teks pastel lucu (elemen ikut teks + warna random · \`vid\`)
> \`.strssbadas <teks>\` stiker teks gelap badas (elemen ikut teks + warna random · \`--merah/--gold/--cyber\` · \`vid\`)
> \`.stmm <atas>|<bawah>\` stiker meme teks
> \`.stnim\` stiker animasi video atau GIF
> \`.rstkr <pack>|<author>\` ganti pack stiker

*Stiker Audio & Musik*
> \`.stkaudio <teks/reply>\` stiker bersuara WA
> \`.stkmusik <judul lagu>\` stiker musik YouTube
> \`.rstaudio <sound>\` stiker + sound meme

> 🌐 Website · ${landingUrl}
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
