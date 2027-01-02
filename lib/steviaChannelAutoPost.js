import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { getSteviaChannelUrl, extractChannelInviteCode } from './steviaChannelPromo.js';
import { askLocalAI } from './localAI.js';

const execFileAsync = promisify(execFile);

const STATE_FILE = path.resolve('./database/stevia_channel_autopost.json');
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const MIN_DAILY_GAP_MS = 4 * 60 * 60 * 1000;
const META_CACHE_TTL_MS = 30 * 60 * 1000;

let autoPostTimer = null;
let autoPostRunning = false;
let channelMetaCache = { url: '', info: null, fetchedAt: 0 };

// Daftar pembaruan fitur yang otomatis dikirim ke saluran Stevia sekali saja (tidak mengulang saat dijalankan ulang)
export const CHANNEL_RELEASE_UPDATES = [
    {
        id: 'update-2026-12-29-reminder-tag-cards',
        text: [
            '🌸 *Stevia — Pembaruan Fitur Baru*',
            '',
            'Halo semuanya! Aku Stevia ✨ Baru saja dapat pembaruan keren nih supaya makin mudah dipakai untuk mengatur grup dan mengingatkan teman kamu 💕',
            '',
            '⏰ *Penandaan Terjadwal Otomatis*',
            '> Bisa minta aku menandai teman secara rutin supaya tidak menghilang di grup! 😆',
            '> Contoh: `stevia tag @nama 1x tiap jam`',
            '> Contoh: `stevia tag @nama 2x tiap jam suruh absen`',
            '',
            '📅 *Pengingat Tanggal + Penandaan Teman*',
            '> Takut lupa jadwal atau acara bareng? Bilang saja ke aku, saat waktunya tiba langsung aku tandai orangnya otomatis! 🔔',
            '> Contoh: `stevia ingetin @nama kalau tanggal 31 malam tahun baru kita nobar`',
            '',
            '🔒 *Tutup / Buka Grup Sementara*',
            '> Pengurus grup tidak perlu repot menghafal kode lagi, tinggal kirim pesan santai saja! ⏳',
            '> Contoh: `stevia tutup grup dan buka lagi 5 menit`',
            '> Contoh: `stevia buka grup 2 menit`',
            '',
            '🪪 *Cek & Pasang Kartu Sambutan / Perpisahan*',
            '> Mau lihat kartu sambutan atau perpisahan yang sedang aktif? Ketik `stevia cek introcard yang aktif` atau `stevia cek outrocard yang aktif` 👀',
            '> Mau ganti? Ketik `stevia setintrocard` atau `stevia setoutrocard`, lalu tinggal balas pesan dari aku dengan teks barunya! 💌',
            '',
            'Ketik `.menu` di obrolan untuk langsung mencoba semua fiturnya ya! 🚀',
            'Jangan lupa nyalakan notifikasi saluran ini agar tidak ketinggalan pembaruan berikutnya 🥰',
            '— Mr.A Dev'
        ].join('\n')
    },
    {
        id: 'update-2026-12-30-sing-svc-vncache-autopost',
        text: [
            '🌸 *Stevia — Pembaruan Fitur Baru*',
            '',
            'Halo semuanya! Aku Stevia ✨ Baru saja dapat pembaruan seru nih supaya makin asyik menemani kalian di obrolan dan makin mudah dikelola 💕',
            '',
            '🎤 *Nyanyian Akustik Bagian Reff*',
            '> Sekarang bisa minta aku menyanyikan lagu Indonesia populer langsung dari bagian reff dengan nada asli dan suaraku sendiri! 🎶',
            '> Contoh: `stevia nyanyi komang`',
            '> Contoh: `stevia nyanyi satu bulan`',
            '',
            '🗂️ *Daftar Simpanan Pesan Suara di Panel Kontrol*',
            '> Bisa lihat semua berkas simpanan pesan suara (marah, sapaan, suara teks, nyanyian, dan karaoke), putar pratinjau langsung, cari per kategori, lalu hapus satu per satu yang sudah tidak dipakai! 🧹',
            '> Buka panel kontrol → tab *Stevia & Suara* → *Daftar Simpanan Pesan Suara*',
            '',
            '🚀 *Kiriman Pembaruan Otomatis*',
            '> Mulai sekarang, setiap kali bot mendapat pembaruan terbaru dan dijalankan ulang, info fitur terbarunya langsung aku kirim otomatis ke saluran ini! 🔔',
            '',
            'Ketik `.menu` di obrolan untuk langsung mencoba semua fiturnya ya! 🚀',
            'Jangan lupa nyalakan notifikasi saluran ini agar tidak ketinggalan pembaruan berikutnya 🥰',
            '— Mr.A Dev'
        ].join('\n')
    },
    {
        id: 'update-2026-12-31-nama-bot-suara-steve',
        text: [
            '🌸 *Stevia — Pembaruan Fitur Baru*',
            '',
            'Halo semuanya! Aku Stevia ✨ Sekarang ada pembaruan baru biar bot kamu makin terasa pribadi dan makin nyaman dipakai 💕',
            '',
            '🪪 *Ganti Nama Bot Sesuka Hati*',
            '> Sekarang kamu bisa mengubah nama panggilan bot sendiri lewat panel kontrol (contohnya menjadi Yuji atau nama lain pilihanmu)!',
            '> Sapaan, daftar menu, hingga cara memanggil bot di WhatsApp akan langsung menyesuaikan nama barumu.',
            '',
            '🎙️ *Pilihan Suara Stevia & Steve*',
            '> Suara pesan suara bot sekarang bisa dipilih antara *Stevia* (perempuan, lembut & ceria) atau *Steve* (laki-laki, santai & alami)!',
            '> Atur langsung lewat menu *Identitas & Suara Bot* di ringkasan panel kontrol.',
            '',
            '🇮🇩 *Pengumuman Saluran Full Bahasa Indonesia*',
            '> Seluruh pengumuman pembaruan, saran harian, dan promosi saluran sekarang ditulis sepenuhnya dalam Bahasa Indonesia agar lebih jelas dan nyaman dibaca.',
            '',
            'Ketik `.menu` di obrolan untuk langsung mencoba semua fiturnya ya! 🚀',
            'Jangan lupa nyalakan notifikasi saluran ini agar tidak ketinggalan pembaruan berikutnya 🥰',
            '— Mr.A Dev'
        ].join('\n')
    },
    {
        id: 'update-2027-01-01-mega-fitur-ekonomi-mancing-web',
        text: [
            '🌸 *Stevia — Pembaruan Besar Fitur & Website Resmi*',
            '',
            'Halo semuanya! Aku Stevia ✨ Baru saja dapat pembaruan super lengkap biar obrolan grup, permainan, sampai website resmi makin seru dan nyaman dipakai 💕',
            '',
            '🎣 *Mancing RPG, Akuarium & Upgrade Joran*',
            '> Tangkap ikan Umum sampai *Legendaris & Mitik* di `!mancing`, cek isi tas di `!tas`, simpan aman di `!akuarium` (`!simpanikan` / `!ambilikan`), lalu jual lewat `!jualikan` untuk dapat Saldo, XP, dan Limit Media! 🐠',
            '> Tingkatkan peluang hoki & percepat jeda lewat `!tokopancing`, `!upgradejoran`, dan `!beliumpan`.',
            '',
            '🛒 *Daily Streak, Toko Visual, Pasangan & Ekonomi Grup*',
            '> Klaim saldo harian beruntun di `!daily`, belanja tema & stiker lengkap dengan gambar katalognya di `!toko` / `!beli` (`!koleksi`), selesaikan `!misi`, coba `!gacha`, duel & transfer saldo (`!duel`, `!tfsaldo`, `!rob`), serta cek Papan Peringkat Visual di `!top`! 🏆',
            '> Untuk yang berpasangan (`!pacaran`), kini ada *Kartu Pasangan* otomatis di `!pasangan`, kirim `!kado` untuk naik level cinta, dan bonus perayaan `!anniv` 💞',
            '',
            '💌 *Menfess Anonim, Kerja, Pet, Kuis & Alat Cepat*',
            '> Kirim pesan rahasia lewat chat pribadi pakai `.menfess <nomor> | <pesan>` lengkap dengan balasan dua arah (`.balasmenfess` / balas pesan) & `.stopmenfess`! 🤫',
            '> Rawat peliharaan di `.pet`, kumpulkan gaji harian lewat `.kerja`, adu cepat di `.tebakbendera`, `.math`, `.susunkata` (`.skorkuis`), bikin QR instan lewat `.qr`, ubah teks jadi stiker teks di `.strss` / `.strssvid` (bisa `--hijau` / `--hitam` / `--anim`), serta stiker gelembung chat WhatsApp pakai `.qc` ✨',
            '',
            '🌐 *Website Resmi, Suara Asli Stevia & Portal Terpisah*',
            '> Kunjungi website resmi bot di https://mrabot.mrapro.site — sekarang langsung menyapa dengan *suara perkenalan asli Stevia* saat dibuka, bisa coba dengar semua karakter suara langsung di browser, dan ada Papan Peringkat langsung! 🎙️',
            '> Portal pengguna tersedia di https://usermrabot.mrapro.site, panel pemilik di https://ownermrabot.mrapro.site, serta info & web pribadi pengembang di `.owner` (https://mrapro.site).',
            '> Pencocokan akun `@lid` & tag `@~nama` di seluruh perintah kini juga sudah jauh lebih rapi agar akun terdaftar tidak dianggap belum daftar lagi ✅',
            '',
            'Ketik `.menu` atau `.allmenu` di obrolan untuk mencoba semuanya ya! 🚀',
            'Jangan lupa nyalakan notifikasi saluran ini agar tidak ketinggalan pembaruan berikutnya 🥰',
            '— Mr.A Dev'
        ].join('\n')
    },
    {
        id: 'update-2027-01-02-upgrade-foto-studio-ai',
        text: [
            '🌸 *Stevia — Pembaruan Studio Foto & Edit AI*',
            '',
            'Halo semuanya! Aku Stevia ✨ Studio Foto & Edit AI baru saja di-upgrade total biar hasil edit foto makin jernih, tajam, dan bergaya ilustrasi asli 💕',
            '',
            '✨ *HD / HDR / Remini Super-Resolution (Real-ESRGAN AI)*',
            '> `.hd`, `.hdr`, dan `.remini` kini menggunakan *Real-ESRGAN AI* untuk menaikkan resolusi 2x–4x secara jernih tanpa bintik burik.',
            '> Bisa tambah `--doc` di belakang perintah untuk mengirim file dokumen asli tanpa kompresi WhatsApp!',
            '',
            '🎨 *Edit Foto Gaya Ilustrasi AI (Ghibli, Manhwa, Anime, 3D & Sketsa)*',
            '> `.toghibli` (Studio Ghibli), `.manhwa` / `.webtoon` (Komik Korea), `.toanime` (Anime Jepang 2D), `.to3d` / `.pixar` (3D Disney/Pixar), `.toshinkai`, `.tokartun` / `.komik`, dan `.sketsa` / `.manga` kini ditenagai AI generatif (**EasyControl Ghibli**, **Qwen-Image-Edit**, **FLUX.1-Kontext**) + *DCT-Net & RealESR Anime* agar garis, mata, rambut, dan shading tampil halus.',
            '',
            '🪄 *Hapus Background AI (RMBG-1.4)*',
            '> `.hapusbg` / `.nobg` kini diproses dengan *RMBG-1.4 AI* menghasilkan PNG transparan rapi yang siap dijadikan stiker lewat `.stkr`!',
            '',
            'Ketik `.foto` atau `.menu` di obrolan untuk langsung mencoba semua fiturnya ya! 🚀',
            'Jangan lupa nyalakan notifikasi saluran ini agar tidak ketinggalan pembaruan berikutnya 🥰',
            '— Mr.A Dev'
        ].join('\n')
    }
];

const DAILY_CONTENT_POOL = {
    pagi: [
        [
            '🌸 *Stevia — Saran Pagi*',
            '',
            'Pagi semuanya! ☀️ Jangan lupa absen dulu di `!daily` supaya beruntun harianmu tidak putus, lalu intip misi harian di `!misi` untuk tambahan saldo & XP 💫',
            '',
            '💼 *Kerja & Peliharaan*',
            '> Kumpulkan gaji lewat `.kerja` dan rawat teman kecilmu di `.pet` supaya bonus penghasilanmu makin besar 🐾',
            '',
            '🌐 *Website Resmi Stevia*',
            '> Mau dengar suara asli Stevia dan lihat peringkat teratas langsung dari peramban? Mampir ke https://mrabot.mrapro.site ya ✨',
            '',
            'Ketik `.menu` di obrolan untuk langsung mencoba fiturnya ya! ✨',
            '— Mr.A Dev'
        ].join('\n'),
        [
            '🌸 *Stevia — Info Mancing & Toko*',
            '',
            'Pagi teman-teman! 🌼 Lagi santai? Yuk lempar kail di `!mancing`, siapa tahu hari ini dapat ikan *Legendaris* atau *Mitik* berhadiah Limit Media 🎣✨',
            '',
            '🐠 *Akuarium & Upgrade Joran*',
            '> Simpan ikan langka favoritmu di `!akuarium` (`!simpanikan`), atau tingkatkan joran di `!tokopancing` biar makin hoki!',
            '',
            '🛒 *Katalog Visual Profil Card*',
            '> Mau mempercantik kartu profilmu? Ketik `!toko` untuk melihat gambar pratinjau tema dan stiker eksklusif 🎨',
            '',
            'Ketik `.menu` di obrolan untuk langsung mencoba fiturnya ya! 🚀',
            '— Mr.A Dev'
        ].join('\n'),
        [
            '🌸 *Stevia — Sapaan Pagi*',
            '',
            'Selamat pagi semuanya! 🌷 Jangan lupa minum air putih dulu supaya segar dan semangat menjalani hari ini 💪✨',
            '',
            '💬 *Teman Ngobrol & Hiburan*',
            '> Obrolan teks & pesan suara alami supaya berbincang makin asyik 🎙️',
            '> Kirim pesan rahasia lewat chat pribadi pakai `.menfess <nomor> | <pesan>` atau bikin stiker gelembung chat dengan `.qc` 💌',
            '> Adu cepat kuis berhadiah di grup dengan `.tebakbendera`, `.math`, dan `.susunkata` 🎉',
            '',
            'Ketik `.menu` di obrolan untuk langsung mencoba fiturnya ya! 💕',
            '— Mr.A Dev'
        ].join('\n')
    ],
    malam: [
        [
            '🌸 *Stevia — Teman Santai Malam*',
            '',
            'Malam semuanya! 🌙 Bagaimana hari ini, aman kan? Kalau lagi senggang sebelum tidur, mampir santai bareng aku yuk ✨',
            '',
            '🏆 *Cek Peringkat & Kuis Malam*',
            '> Penasaran siapa paling tajir atau kolektor ikan terbesar di grup? Cek lewat `!top` atau kunjungi https://mrabot.mrapro.site 👀',
            '',
            '💌 *Curhat Anonim Lewat Menfess*',
            '> Mau kirim salam atau pengakuan rahasia ke seseorang? Kirim chat pribadi ke aku pakai `.menfess <nomor> | <pesan>` ya 🤫',
            '',
            'Ketik `.menu` di obrolan untuk langsung mencoba fiturnya ya! 💫',
            '— Mr.A Dev'
        ].join('\n'),
        [
            '🌸 *Stevia — Cara Ganti Kartu & Kado Pasangan*',
            '',
            'Malam teman-teman! 🌃 Untuk yang sudah punya pasangan di `!pasangan`, jangan lupa rawat tingkat cintanya biar makin awet! 💞',
            '',
            '🎁 *Kado & Peringatan Hari Jadi*',
            '> Kirim kejutan lewat `!kado` untuk menaikkan level kemesraan pada kartu berdua, dan cek hari jadi di `!anniv` 💌',
            '',
            '🪪 *Kartu Sambutan Grup*',
            '> Mau ubah teks kartu sambutan grup? Ketik `stevia setintrocard` lalu balas pesanku dengan teks pilihanmu 🎀',
            '',
            'Ketik `.menu` di obrolan untuk langsung mencoba fiturnya ya! 🥰',
            '— Mr.A Dev'
        ].join('\n'),
        [
            '🌸 *Stevia — Santai Sebelum Tidur*',
            '',
            'Selamat malam semuanya! 😴 Jangan lupa istirahat cukup ya supaya besok kembali bugar 💤',
            '',
            '🎵 *Putar Lagu & Stiker Cepat*',
            '> Putar lagu favoritmu lewat `.play <judul>` atau ubah kalimat lucumu jadi stiker gelembung WhatsApp dengan `.qc <teks>` 🎧',
            '',
            '📅 *Pengingat Acara*',
            '> Ketik `stevia ingetin @nama kalau tanggal ...` supaya tidak ada janji yang terlewat 🔔',
            '',
            'Ketik `.menu` di obrolan untuk langsung mencoba fiturnya ya! ✨',
            '— Mr.A Dev'
        ].join('\n')
    ]
};

function defaultState() {
    return {
        enabled: true,
        postedUpdateIds: [],
        lastPostedGitSha: '',
        lastDailySlot: '',
        lastPostAt: 0,
        lastTipIdx: { pagi: -1, malam: -1 },
        lastChannelJid: '',
        lastRole: '',
        lastError: ''
    };
}

function loadAutoPostState() {
    try {
        if (!fs.existsSync(STATE_FILE)) return defaultState();
        const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return {
                enabled: parsed.enabled !== false,
                postedUpdateIds: Array.isArray(parsed.postedUpdateIds) ? parsed.postedUpdateIds : [],
                lastPostedGitSha: String(parsed.lastPostedGitSha || ''),
                lastDailySlot: String(parsed.lastDailySlot || ''),
                lastPostAt: Number(parsed.lastPostAt || 0),
                lastTipIdx: {
                    pagi: Number.isInteger(parsed.lastTipIdx?.pagi) ? parsed.lastTipIdx.pagi : -1,
                    malam: Number.isInteger(parsed.lastTipIdx?.malam) ? parsed.lastTipIdx.malam : -1
                },
                lastChannelJid: String(parsed.lastChannelJid || ''),
                lastRole: String(parsed.lastRole || ''),
                lastError: String(parsed.lastError || '')
            };
        }
    } catch {}
    return defaultState();
}

function saveAutoPostState(state) {
    try {
        fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
        fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
    } catch {}
}

export function getWibAutoPostWindow(nowTs = Date.now()) {
    const wib = new Date(nowTs + WIB_OFFSET_MS);
    const hour = wib.getUTCHours();
    const minute = wib.getUTCMinutes();
    const totalMinutes = hour * 60 + minute;
    const yyyy = wib.getUTCFullYear();
    const mm = String(wib.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(wib.getUTCDate()).padStart(2, '0');
    const dateKey = `${yyyy}-${mm}-${dd}`;

    // Pagi: 10:00 - 11:30 WIB
    if (totalMinutes >= 10 * 60 && totalMinutes <= 11 * 60 + 30) {
        return { period: 'pagi', slotKey: `${dateKey}:pagi` };
    }
    // Malam: 19:30 - 21:00 WIB
    if (totalMinutes >= 19 * 60 + 30 && totalMinutes <= 21 * 60) {
        return { period: 'malam', slotKey: `${dateKey}:malam` };
    }
    return null;
}

export async function resolveSteviaNewsletterInfo(sock, { forceRefresh = false } = {}) {
    const envJid = String(process.env.STEVIA_CHANNEL_JID || '').trim();
    const channelUrl = getSteviaChannelUrl();
    const now = Date.now();

    if (!forceRefresh && channelMetaCache.info && channelMetaCache.url === channelUrl && (now - channelMetaCache.fetchedAt) < META_CACHE_TTL_MS) {
        return channelMetaCache.info;
    }

    let jid = envJid && envJid.endsWith('@newsletter') ? envJid : '';
    let name = 'Stevia here';
    let role = '';

    const inviteCode = extractChannelInviteCode(channelUrl);
    if (typeof sock?.newsletterMetadata === 'function') {
        try {
            const meta = jid
                ? await sock.newsletterMetadata('jid', jid)
                : (inviteCode ? await sock.newsletterMetadata('invite', inviteCode) : null);
            if (meta) {
                if (meta.id && String(meta.id).endsWith('@newsletter')) {
                    jid = String(meta.id);
                }
                const threadName = meta?.thread_metadata?.name?.text || meta?.name;
                if (threadName) name = String(threadName).trim();
                const viewerRole = meta?.viewer_metadata?.role;
                if (viewerRole) role = String(viewerRole).toUpperCase();
            }
        } catch {}
    }

    if (!jid) {
        const saved = loadAutoPostState();
        if (saved.lastChannelJid && saved.lastChannelJid.endsWith('@newsletter')) {
            jid = saved.lastChannelJid;
        }
    }

    const info = { jid, name, role, url: channelUrl };
    if (jid) {
        channelMetaCache = { url: channelUrl, info, fetchedAt: now };
        const state = loadAutoPostState();
        state.lastChannelJid = jid;
        if (role) state.lastRole = role;
        saveAutoPostState(state);
    }
    return info;
}

function canBotPostToRole(role = '') {
    const r = String(role || '').toUpperCase();
    if (!r) return true; // role tidak tersedia dari metadata, coba kirim langsung
    return r === 'OWNER' || r === 'ADMIN';
}

function pickDailyPoolText(period = 'pagi', state) {
    const pool = DAILY_CONTENT_POOL[period] || DAILY_CONTENT_POOL.pagi;
    const prevIdx = state?.lastTipIdx?.[period] ?? -1;
    const candidates = pool.map((_, i) => i).filter(i => i !== prevIdx);
    const chosenIdx = candidates[Math.floor(Math.random() * candidates.length)] ?? 0;
    return { text: pool[chosenIdx], index: chosenIdx };
}

const ENGLISH_INDICATOR_RE = /\b(?:the|and|with|for|from|that|this|into|now|new|add|added|remove|removed|delete|deleted|rename|renamed|replace|replaced|update|updated|updates|fix|fixed|bug|feature|features|improve|improved|change|changes|changed|show|hide|support|enable|enabled|disable|disabled|allow|check|make|use|using|user|users|voice|male|female|label|labels|button|buttons|settings|config|error|issue|default|custom|profile|dashboard|preview|cache|restart|commit|merge|branch|file|files|code|build|deploy|release|auto-post|autopost|follow|join|share|drop|random|guys|welcome|goodbye|reply|download|trending|cover|role)\b/gi;

function stripProtectedChannelTokens(text = '') {
    return String(text || '')
        .replace(/`[^`]*`/g, ' ')
        .replace(/https?:\/\/\S+/g, ' ')
        .replace(/Mr\.A Dev|WhatsApp|YouTube|TikTok|Instagram|Facebook|GitHub|Stevia|Steve|Yuji/gi, ' ');
}

export function hasExcessiveEnglish(text = '', maxHits = 2) {
    const cleaned = stripProtectedChannelTokens(text);
    const matches = cleaned.match(ENGLISH_INDICATOR_RE) || [];
    return matches.length >= maxHits;
}

const COMMIT_PHRASE_MAP = [
    [/\bremove\s+visible\s+sub[- ]?bot\s+labels?\b/gi, 'menghapus tulisan sub-bot agar tampilan lebih bersih'],
    [/\bsub[- ]?bot\b/gi, 'bot tambahan'],
    [/\bcustom\s+bot\s+name\b/gi, 'fitur ganti nama bot sesuka hati'],
    [/\bmale\s+voice(?:\s+profile)?\b/gi, 'pilihan suara laki-laki'],
    [/\bfemale\s+voice(?:\s+profile)?\b/gi, 'pilihan suara perempuan'],
    [/\bvoice\s+profile\b/gi, 'pilihan karakter suara'],
    [/\bvoice\s+note\b/gi, 'pesan suara'],
    [/\bauto[- ]?post\b/gi, 'kiriman otomatis'],
    [/\bchannel\s+update(?:s)?\b/gi, 'pembaruan saluran'],
    [/\bgroup\s+moderation\b/gi, 'pengaturan keamanan grup'],
    [/\bwelcome\s+(?:card|message)\b/gi, 'kartu sambutan'],
    [/\bgoodbye\s+(?:card|message)\b/gi, 'kartu perpisahan'],
    [/\bbug\s+fix(?:es)?\b/gi, 'perbaikan kendala'],
    [/\bperformance\s+improv(?:ement|ements)\b/gi, 'peningkatan kecepatan dan kenyamanan'],
    [/\bui\s+polish\b/gi, 'perapian tampilan'],
    [/\bdark\s+mode\b/gi, 'tampilan gelap'],
    [/\blogin\s+page\b/gi, 'halaman masuk akun'],
    [/\buser\s+dashboard\b/gi, 'panel kontrol pengguna'],
    [/\bowner\s+dashboard\b/gi, 'panel kontrol pemilik']
];

const COMMIT_WORD_MAP = {
    add: 'penambahan',
    added: 'menambahkan',
    adding: 'menambahkan',
    fix: 'perbaikan',
    fixed: 'memperbaiki',
    fixes: 'perbaikan',
    update: 'pembaruan',
    updated: 'memperbarui',
    updates: 'pembaruan',
    remove: 'menghapus',
    removed: 'menghapus',
    delete: 'menghapus',
    deleted: 'menghapus',
    rename: 'ubah nama',
    renamed: 'mengubah nama',
    replace: 'mengganti',
    replaced: 'mengganti',
    improve: 'peningkatan',
    improved: 'meningkatkan',
    improvement: 'peningkatan',
    improvements: 'peningkatan',
    refactor: 'perapian',
    cleanup: 'perapian',
    clean: 'perapian',
    support: 'dukungan',
    enable: 'mengaktifkan',
    enabled: 'mengaktifkan',
    disable: 'menonaktifkan',
    disabled: 'menonaktifkan',
    allow: 'mengizinkan',
    change: 'perubahan',
    changed: 'mengubah',
    changes: 'perubahan',
    switch: 'beralih',
    new: 'baru',
    custom: 'pilihan sendiri',
    default: 'bawaan',
    visible: 'tampilan',
    label: 'tulisan',
    labels: 'tulisan',
    text: 'teks',
    message: 'pesan',
    messages: 'pesan',
    reply: 'balasan',
    replies: 'balasan',
    button: 'tombol',
    buttons: 'tombol',
    menu: 'menu',
    channel: 'saluran',
    group: 'grup',
    groups: 'grup',
    user: 'pengguna',
    users: 'pengguna',
    owner: 'pemilik',
    name: 'nama',
    names: 'nama',
    voice: 'suara',
    voices: 'suara',
    audio: 'suara',
    male: 'laki-laki',
    female: 'perempuan',
    profile: 'profil',
    settings: 'pengaturan',
    setting: 'pengaturan',
    config: 'pengaturan',
    dashboard: 'panel kontrol',
    cache: 'simpanan sementara',
    preview: 'pratinjau',
    search: 'pencarian',
    download: 'unduhan',
    downloader: 'pengunduh',
    reminder: 'pengingat',
    reminders: 'pengingat',
    sticker: 'stiker',
    stickers: 'stiker',
    error: 'kendala',
    errors: 'kendala',
    bug: 'kendala',
    bugs: 'kendala',
    issue: 'kendala',
    issues: 'kendala',
    performance: 'performa',
    speed: 'kecepatan',
    indonesian: 'Bahasa Indonesia',
    language: 'bahasa',
    full: 'penuh',
    for: 'untuk',
    with: 'dengan',
    and: 'dan',
    to: 'ke',
    in: 'di',
    from: 'dari',
    on: 'pada',
    of: 'dari',
    the: '',
    a: '',
    an: ''
};

const COMMON_ID_COMMIT_WORDS = new Set([
    'yang', 'dan', 'untuk', 'dengan', 'dari', 'ke', 'di', 'pada', 'agar', 'supaya', 'biar', 'bisa',
    'tidak', 'nggak', 'sudah', 'baru', 'lebih', 'makin', 'saat', 'kalau', 'atau', 'semua', 'jadi',
    'tambah', 'tambahkan', 'penambahan', 'ubah', 'ganti', 'hapus', 'menghapus', 'perbaiki', 'perbaikan',
    'perbarui', 'pembaruan', 'tingkatkan', 'peningkatan', 'rapikan', 'perapian', 'dukungan', 'aktifkan',
    'mengaktifkan', 'nonaktifkan', 'menonaktifkan', 'izinkan', 'mengizinkan', 'fitur', 'bot', 'tambahan',
    'nama', 'sesuka', 'hati', 'pilihan', 'karakter', 'suara', 'pesan', 'laki-laki', 'perempuan', 'tulisan',
    'teks', 'balasan', 'tombol', 'menu', 'saluran', 'grup', 'pengguna', 'pemilik', 'profil', 'pengaturan',
    'panel', 'kontrol', 'simpanan', 'sementara', 'pratinjau', 'pencarian', 'unduhan', 'pengunduh', 'pengingat',
    'stiker', 'kendala', 'performa', 'kecepatan', 'kenyamanan', 'bahasa', 'indonesia', 'penuh', 'tampilan',
    'bersih', 'rapi', 'otomatis', 'kiriman', 'kartu', 'sambutan', 'perpisahan', 'halaman', 'masuk', 'akun',
    'bawaan', 'sendiri', 'stevia', 'steve', 'yuji', 'whatsapp', 'youtube', 'tiktok', 'instagram'
]);

export function translateCommitToIndonesian(raw = '') {
    const original = String(raw || '').replace(/[*_`~]/g, '').replace(/\s+/g, ' ').trim();
    if (!original) return 'Pembaruan sistem dan peningkatan kenyamanan pemakaian';

    const hadConventionalPrefix = /^(?:feat|fix|chore|refactor|perf|style|docs|update)(?:\([^)]*\))?:\s*/i.test(original);
    let text = original.replace(/^(?:feat|fix|chore|refactor|perf|style|docs|update)(?:\([^)]*\))?:\s*/i, '').trim();
    const hadEnglishMarker = hadConventionalPrefix || hasExcessiveEnglish(text, 1);

    let mappedWordCount = 0;
    const beforePhrase = text;
    for (const [pattern, replacement] of COMMIT_PHRASE_MAP) {
        text = text.replace(pattern, replacement);
    }
    const phraseMatched = text !== beforePhrase;

    // Jika masih mengandung kata bahasa Inggris, terjemahkan per kata
    if (hadEnglishMarker || hasExcessiveEnglish(text, 1)) {
        text = text
            .split(/(\s+|[,.;:!?/()-]+)/)
            .map((token) => {
                const lower = token.toLowerCase();
                if (Object.prototype.hasOwnProperty.call(COMMIT_WORD_MAP, lower)) {
                    mappedWordCount += 1;
                    return COMMIT_WORD_MAP[lower];
                }
                return token;
            })
            .join('')
            .replace(/\s+/g, ' ')
            .replace(/\s+([,.;:!?])/g, '$1')
            .trim();
    }

    const words = text.toLowerCase().match(/[a-z]{3,}(?:-[a-z]+)?/g) || [];
    const unknownWords = words.filter(w => !COMMON_ID_COMMIT_WORDS.has(w));
    const looksMostlyUntranslated = (hadEnglishMarker || phraseMatched || mappedWordCount > 0)
        && unknownWords.length >= 2
        && (unknownWords.length / Math.max(1, words.length)) >= 0.35;

    // Pengaman akhir: kalau masih dominan bahasa Inggris / istilah teknis, pakai ringkasan Indonesia yang bersih
    if (!text || text.length < 4 || hasExcessiveEnglish(text, 2) || looksMostlyUntranslated) {
        return 'Pembaruan fitur dan peningkatan kenyamanan pemakaian';
    }

    return text.charAt(0).toUpperCase() + text.slice(1);
}

async function generateDailyChannelPost(period = 'pagi', state) {
    const fallback = pickDailyPoolText(period, state);
    try {
        const slotDesc = period === 'pagi' ? 'pagi hari (sapaan hangat + saran fitur)' : 'malam hari (sapaan santai sebelum tidur + pengingat fitur)';
        const { reply } = await askLocalAI({
            prompt: `Buatkan 1 kiriman Saluran WhatsApp pada ${slotDesc} yang ramah, penuh emoji secukupnya, dan WAJIB 100% BAHASA INDONESIA dengan format PERSIS seperti ini:\n\n🌸 *Stevia — <Judul Singkat 2-4 kata>*\n\n<1-2 kalimat pembuka santai pakai emoji>\n\n<emoji> *<Nama Fitur 1>*\n> <penjelasan jelas + contoh perintah pakai backtick>\n\n<emoji> *<Nama Fitur 2>*\n> <penjelasan jelas + contoh perintah pakai backtick>\n\nKetik \`.menu\` di obrolan untuk langsung mencoba fiturnya ya! ✨\n— Mr.A Dev\n\nPilih 2 fitur nyata ini: mancing ikan langka sampai mitik ("!mancing", "!akuarium", "!jualikan", "!tokopancing"), klaim harian & toko profil visual ("!daily", "!toko", "!misi", "!top"), pasangan & kado ("!pasangan", "!kado"), kerja & peliharaan (".kerja", ".pet"), pesan anonim (".menfess <nomor> | <pesan>"), stiker gelembung chat & QR (".qc <teks>", ".qr <link>"), kuis cepat (".tebakbendera", ".math", ".susunkata"), penandaan terjadwal ("stevia tag @nama 1x tiap jam"), tutup/buka grup sementara ("stevia tutup grup dan buka lagi 5 menit"), atau website resmi Stevia (https://mrabot.mrapro.site). Jangan pakai tanda pagar (#), jangan kaku, jangan pakai kata bahasa Inggris (seperti update, guys, follow, join, share, reply, welcome, goodbye, random, drop, download, preview, tips, chat, VN) kecuali nama perintah di dalam tanda kutip miring atau nama merek. Jangan mengaku sebagai program otomatis.`,
            system: 'Kamu adalah Stevia, perempuan 21 tahun yang ramah, ceria, dan selalu menulis pengumuman saluran WhatsApp dalam 100% Bahasa Indonesia sehari-hari yang hangat dan alami (aku/kamu). Balas langsung isi kirimannya saja tanpa kata pengantar atau tanda kutip.',
            maxTokens: 260,
            temperature: 0.85,
            keepHistory: false,
            timeoutMs: 25_000
        });
        const clean = String(reply || '').replace(/^["'“”]+|["'“”]+$/g, '').trim();
        if (
            clean.length >= 60
            && clean.length <= 900
            && /^>\s+/m.test(clean)
            && !/\b(AI|chatbot|model bahasa|asisten virtual|LLM)\b/i.test(clean)
            && !hasExcessiveEnglish(clean, 2)
        ) {
            const normalized = clean.includes('Mr.A Dev') ? clean : `${clean}\n— Mr.A Dev`;
            return { text: normalized, index: fallback.index, usedAi: true };
        }
    } catch {}
    return { ...fallback, usedAi: false };
}

export async function postToSteviaChannel(sock, content, { updateState = null } = {}) {
    if (!sock || !sock.user) {
        return { ok: false, error: 'Bot belum terhubung ke WhatsApp.' };
    }
    const info = await resolveSteviaNewsletterInfo(sock);
    if (!info.jid) {
        const errMsg = 'ID saluran Stevia belum ditemukan. Pastikan alamat saluran valid atau atur STEVIA_CHANNEL_JID.';
        const state = loadAutoPostState();
        state.lastError = errMsg;
        saveAutoPostState(state);
        return { ok: false, error: errMsg, info };
    }
    if (!canBotPostToRole(info.role)) {
        const errMsg = `Bot belum menjadi Pengurus atau Pemilik di saluran *${info.name}* (peran saat ini: ${info.role}). Tambahkan nomor bot sebagai pengurus saluran terlebih dahulu ya.`;
        const state = loadAutoPostState();
        state.lastError = errMsg;
        saveAutoPostState(state);
        return { ok: false, error: errMsg, info };
    }

    const payload = typeof content === 'string' ? { text: content } : content;
    try {
        await sock.sendMessage(info.jid, payload);
        const state = loadAutoPostState();
        state.lastPostAt = Date.now();
        state.lastChannelJid = info.jid;
        if (info.role) state.lastRole = info.role;
        state.lastError = '';
        if (typeof updateState === 'function') updateState(state);
        saveAutoPostState(state);
        console.log(`📢 Konten berhasil diposting ke saluran Stevia (${info.jid})`);
        return { ok: true, info };
    } catch (err) {
        const errMsg = err?.message || String(err);
        const state = loadAutoPostState();
        state.lastError = errMsg;
        saveAutoPostState(state);
        console.warn('⚠️ Gagal posting ke saluran Stevia:', errMsg);
        return { ok: false, error: errMsg, info };
    }
}

export async function publishLatestChannelUpdate(sock, { force = false } = {}) {
    const state = loadAutoPostState();
    const target = CHANNEL_RELEASE_UPDATES[CHANNEL_RELEASE_UPDATES.length - 1];
    if (!target) return { ok: false, error: 'Belum ada isi pembaruan.' };
    if (!force && state.postedUpdateIds.includes(target.id)) {
        return { ok: false, skipped: true, reason: 'Pembaruan terbaru sudah pernah dikirim.' };
    }
    return postToSteviaChannel(sock, target.text, {
        updateState: (st) => {
            if (!st.postedUpdateIds.includes(target.id)) {
                st.postedUpdateIds.push(target.id);
            }
        }
    });
}

export async function publishDailyChannelContent(sock, { period = null, force = false } = {}) {
    const nowTs = Date.now();
    const state = loadAutoPostState();
    const wib = new Date(nowTs + WIB_OFFSET_MS);
    const activePeriod = period || (wib.getUTCHours() < 15 ? 'pagi' : 'malam');
    const yyyy = wib.getUTCFullYear();
    const mm = String(wib.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(wib.getUTCDate()).padStart(2, '0');
    const slotKey = `${yyyy}-${mm}-${dd}:${activePeriod}`;

    if (!force && state.lastDailySlot === slotKey) {
        return { ok: false, skipped: true, reason: 'Kiriman harian pada waktu ini sudah terkirim.' };
    }

    const picked = await generateDailyChannelPost(activePeriod, state);
    return postToSteviaChannel(sock, picked.text, {
        updateState: (st) => {
            if (!force) st.lastDailySlot = slotKey;
            st.lastTipIdx[activePeriod] = picked.index;
        }
    });
}

async function runGitCmd(args = []) {
    try {
        const { stdout } = await execFileAsync('git', args, { timeout: 5_000 });
        return String(stdout || '').trim();
    } catch {
        return '';
    }
}

export async function getCurrentGitHeadSha() {
    const sha = await runGitCmd(['rev-parse', 'HEAD']);
    return /^[a-f0-9]{7,40}$/i.test(sha) ? sha : '';
}

function cleanCommitSubject(raw = '') {
    return String(raw || '')
        .replace(/^(?:feat|fix|chore|refactor|perf|style|docs|update)(?:\([^)]*\))?:\s*/i, '')
        .replace(/\s+/g, ' ')
        .trim();
}

export async function getGitDeltaSince(prevSha = '', headSha = '') {
    const current = headSha || await getCurrentGitHeadSha();
    if (!current) return null;

    let commitsRaw = '';
    let filesRaw = '';
    if (prevSha && prevSha !== current && /^[a-f0-9]{7,40}$/i.test(prevSha)) {
        commitsRaw = await runGitCmd(['log', '--no-merges', '--pretty=format:%s', `${prevSha}..${current}`, '-n', '8']);
        filesRaw = await runGitCmd(['diff', '--name-only', `${prevSha}..${current}`]);
    }
    if (!commitsRaw) {
        commitsRaw = await runGitCmd(['log', '--no-merges', '--pretty=format:%s', '-n', '4']);
    }

    const commits = commitsRaw
        .split(/\r?\n/)
        .map(cleanCommitSubject)
        .filter(line => line.length >= 4 && !/^(?:merge|wip|initial commit)/i.test(line));
    const uniqueCommits = [...new Set(commits)].slice(0, 5);

    const changedFiles = filesRaw
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean);

    // Skip trivial asset-only or readme-only commits
    const onlyTrivial = changedFiles.length > 0 && changedFiles.every(f =>
        /^public\/assets\/aistudio\//i.test(f)
        || /^README\.md$/i.test(f)
        || /^\.gitignore$/i.test(f)
        || /^\.env\.example$/i.test(f)
    );

    return {
        headSha: current,
        shortSha: current.slice(0, 7),
        commits: uniqueCommits,
        changedFiles,
        onlyTrivial
    };
}

export function buildFallbackGitReleasePost(commits = []) {
    const emojis = ['✨', '⚡', '🎶', '🛠️', '💫'];
    const rawItems = (commits.length ? commits : ['Pembaruan sistem dan peningkatan performa bot']).slice(0, 4);
    const translated = [...new Set(rawItems.map(translateCommitToIndonesian))];
    const items = translated.length ? translated : ['Pembaruan sistem dan peningkatan kenyamanan pemakaian'];

    const blocks = items.map((cap, idx) => {
        const parts = cap.split(/\s+[-—:]\s+/, 2);
        let title;
        let body;
        if (parts.length === 2 && parts[0].length >= 4 && parts[1].length >= 6) {
            title = parts[0].trim();
            body = parts[1].charAt(0).toUpperCase() + parts[1].slice(1).trim();
        } else if (cap.length > 44) {
            title = `${cap.slice(0, 41).trim()}...`;
            body = cap;
        } else {
            title = cap;
            body = `${cap} supaya pengalaman memakai Stevia makin lancar dan menyenangkan!`;
        }
        return [
            `${emojis[idx % emojis.length]} *${title}*`,
            `> ${body}`
        ].join('\n');
    });

    return [
        '🌸 *Stevia — Pembaruan Fitur Baru*',
        '',
        'Halo semuanya! Aku Stevia ✨ Baru saja dapat pembaruan baru nih supaya makin lancar dan asyik dipakai bersama teman-teman kamu 💕',
        '',
        blocks.join('\n\n'),
        '',
        'Ketik `.menu` di obrolan untuk langsung mencoba semua fiturnya ya! 🚀',
        'Jangan lupa nyalakan notifikasi saluran ini agar tidak ketinggalan pembaruan berikutnya 🥰',
        '— Mr.A Dev'
    ].join('\n');
}

async function generateGitReleasePost(commits = [], changedFiles = []) {
    const fallback = buildFallbackGitReleasePost(commits);
    if (!commits.length) return fallback;

    try {
        const commitList = commits.map((c, i) => `${i + 1}. ${c}`).join('\n');
        const fileHint = changedFiles.length ? `Berkas berubah: ${changedFiles.slice(0, 8).join(', ')}` : '';
        const { reply } = await askLocalAI({
            prompt: [
                'Rangkum pembaruan terbaru bot ini menjadi 1 kiriman Saluran WhatsApp dalam 100% BAHASA INDONESIA dengan format PERSIS seperti contoh:',
                '',
                '🌸 *Stevia — Pembaruan Fitur Baru*',
                '',
                'Halo semuanya! Aku Stevia ✨ Baru saja dapat pembaruan keren nih supaya <1 kalimat manfaat santai> 💕',
                '',
                '<emoji> *<Judul Fitur/Perbaikan 2-5 kata>*',
                '> <penjelasan santai 1 kalimat pakai emoji>',
                '> Contoh: `<contoh perintah singkat kalau ada>`',
                '',
                '(Buat 2-4 bagian sesuai daftar perubahan di bawah, hapus baris Contoh jika tidak relevan dengan perintah obrolan)',
                '',
                'Ketik `.menu` di obrolan untuk langsung mencoba semua fiturnya ya! 🚀',
                'Jangan lupa nyalakan notifikasi saluran ini agar tidak ketinggalan pembaruan berikutnya 🥰',
                '— Mr.A Dev',
                '',
                `Daftar perubahan (terjemahkan semua yang berbahasa Inggris ke Bahasa Indonesia alami):\n${commitList}`,
                fileHint,
                'ATURAN WAJIB: 100% Bahasa Indonesia alami dan ramah. Jangan gunakan kata bahasa Inggris (seperti update, guys, follow, join, reply, dashboard, cache, preview, restart, feature, fix, error, dll.) kecuali nama perintah di dalam tanda kutip miring atau nama merek (WhatsApp, YouTube, TikTok, Instagram, Stevia, Steve, Mr.A Dev). Jangan sebut nama teknis berkas, kode, atau istilah pemrograman.'
            ].filter(Boolean).join('\n'),
            system: 'Kamu adalah Stevia, perempuan 21 tahun yang ramah, hangat, ceria, dan pandai merangkum pembaruan bot menjadi pengumuman saluran WhatsApp dalam 100% Bahasa Indonesia yang enak dibaca. Balas langsung isi pengumumannya saja tanpa kata pengantar atau tanda kutip.',
            maxTokens: 420,
            temperature: 0.72,
            keepHistory: false,
            timeoutMs: 28_000,
            skipIfBusy: true
        });

        const clean = String(reply || '').replace(/^["'“”]+|["'“”]+$/g, '').trim();
        if (
            clean.length >= 110
            && clean.length <= 1500
            && /^>\s+/m.test(clean)
            && !/\b(chatbot|model bahasa|asisten virtual|LLM|commit sha)\b/i.test(clean)
            && !hasExcessiveEnglish(clean, 2)
        ) {
            const withHeader = /Stevia — (?:Pembaruan|Update)/i.test(clean) ? clean : `🌸 *Stevia — Pembaruan Fitur Baru*\n\n${clean}`;
            return withHeader.includes('Mr.A Dev') ? withHeader : `${withHeader}\n— Mr.A Dev`;
        }
    } catch {}

    return fallback;
}

export async function runSteviaChannelAutoPostTick(sock, { nowTs = Date.now() } = {}) {
    if (autoPostRunning || !sock || !global.BOT_ACTIVE || !sock.user) return;
    const state = loadAutoPostState();
    if (!state.enabled) return;

    autoPostRunning = true;
    try {
        const currentSha = await getCurrentGitHeadSha();

        // 1. Cek apakah rilis update manual terbaru belum pernah diposting ke saluran
        const latestUpdate = CHANNEL_RELEASE_UPDATES[CHANNEL_RELEASE_UPDATES.length - 1];
        if (latestUpdate && !state.postedUpdateIds.includes(latestUpdate.id)) {
            const res = await postToSteviaChannel(sock, latestUpdate.text, {
                updateState: (st) => {
                    for (const u of CHANNEL_RELEASE_UPDATES) {
                        if (!st.postedUpdateIds.includes(u.id)) {
                            st.postedUpdateIds.push(u.id);
                        }
                    }
                    // Tandai commit sekarang sudah diwakili pengumuman rilis ini agar tidak dobel
                    if (currentSha) st.lastPostedGitSha = currentSha;
                }
            });
            if (res.ok) return;
            if (res.error && /Admin\/Owner/i.test(res.error)) return;
        }

        // 2. Deteksi update Git baru setelah git pull & restart
        if (currentSha && currentSha !== state.lastPostedGitSha) {
            if (!state.lastPostedGitSha) {
                // Pertama kali diaktifkan: simpan baseline commit tanpa spam riwayat lama
                state.lastPostedGitSha = currentSha;
                saveAutoPostState(state);
            } else {
                const delta = await getGitDeltaSince(state.lastPostedGitSha, currentSha);
                if (delta && !delta.onlyTrivial && delta.commits.length > 0) {
                    const postText = await generateGitReleasePost(delta.commits, delta.changedFiles);
                    const res = await postToSteviaChannel(sock, postText, {
                        updateState: (st) => {
                            st.lastPostedGitSha = currentSha;
                        }
                    });
                    if (res.ok) {
                        console.log(`🚀 Auto-post update git baru (${delta.shortSha}) terkirim ke saluran Stevia.`);
                        return;
                    }
                    if (res.error && /Admin\/Owner/i.test(res.error)) return;
                } else {
                    state.lastPostedGitSha = currentSha;
                    saveAutoPostState(state);
                }
            }
        }

        // 3. Cek jadwal posting harian santai (pagi 10:00-11:30 WIB, malam 19:30-21:00 WIB)
        const win = getWibAutoPostWindow(nowTs);
        if (!win) return;
        if (state.lastDailySlot === win.slotKey) return;
        if (state.lastPostAt && (nowTs - state.lastPostAt) < MIN_DAILY_GAP_MS) return;

        await publishDailyChannelContent(sock, { period: win.period, force: false });
    } finally {
        autoPostRunning = false;
    }
}

export function setSteviaChannelAutoPostEnabled(enabled) {
    const state = loadAutoPostState();
    state.enabled = Boolean(enabled);
    saveAutoPostState(state);
    return state;
}

export async function getSteviaChannelAutoPostStatusText(sock) {
    const state = loadAutoPostState();
    const info = await resolveSteviaNewsletterInfo(sock, { forceRefresh: true });
    const latest = CHANNEL_RELEASE_UPDATES[CHANNEL_RELEASE_UPDATES.length - 1];
    const latestPosted = latest ? state.postedUpdateIds.includes(latest.id) : false;
    const currentSha = await getCurrentGitHeadSha();
    const lastTime = state.lastPostAt
        ? new Date(state.lastPostAt + WIB_OFFSET_MS).toISOString().replace('T', ' ').slice(0, 16) + ' WIB'
        : 'Belum pernah';
    return [
        '📢 *Status Kiriman Otomatis Saluran Stevia*',
        `> Kiriman Otomatis: *${state.enabled ? 'AKTIF ✅' : 'NONAKTIF ❌'}*`,
        `> Saluran: *${info.name || 'Stevia here'}*`,
        `> Peran Bot: *${info.role || 'Belum terdeteksi'}*`,
        `> Pembaruan Terbaru: *${latestPosted ? 'Sudah dikirim ✅' : 'Belum dikirim'}*`,
        `> Versi Aktif: *${currentSha ? currentSha.slice(0, 7) : '-'}* (terkirim: *${state.lastPostedGitSha ? state.lastPostedGitSha.slice(0, 7) : '-'}*)`,
        `> Kiriman Terakhir: *${lastTime}*`,
        ...(state.lastError ? [`> Keterangan Terakhir: ${state.lastError}`] : []),
        '',
        '> Kiriman otomatis aktif tiap pembaruan & jadwal harian *10:00–11:30 / 19:30–21:00 WIB*',
        '> Perintah pemilik:',
        '> `.postsaluran <teks>` (atau balas pesan)',
        '> `.postsaluran update` · `.postsaluran auto`',
        '> `.postsaluran on/off/status`'
    ].join('\n');
}

export function startSteviaChannelAutoPostScheduler(sock) {
    if (autoPostTimer) {
        clearInterval(autoPostTimer);
        autoPostTimer = null;
    }
    autoPostTimer = setInterval(() => {
        runSteviaChannelAutoPostTick(sock).catch(() => {});
    }, 60_000);
    if (typeof autoPostTimer.unref === 'function') autoPostTimer.unref();

    const initialTimer = setTimeout(() => {
        runSteviaChannelAutoPostTick(sock).catch(() => {});
    }, 45_000);
    if (typeof initialTimer.unref === 'function') initialTimer.unref();
}
