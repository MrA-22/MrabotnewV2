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

// Daftar update fitur yang otomatis diposting ke saluran Stevia sekali saja (tidak spam saat restart)
export const CHANNEL_RELEASE_UPDATES = [
    {
        id: 'update-2026-12-29-reminder-tag-cards',
        text: [
            '🌸 *Stevia — Update Fitur Baru*',
            '',
            'Haii semuanya! Aku Stevia ✨ Baru aja dapet update keren nih biar makin gampang dipakai buat ngatur grup dan ingetin temen kamu 💕',
            '',
            '⏰ *Tag Terjadwal Otomatis*',
            '> Bisa suruh aku tag temen secara rutin biar nggak ngilang di grup! 😆',
            '> Contoh: `stevia tag @nama 1x tiap jam`',
            '> Contoh: `stevia tag @nama 2x tiap jam suruh absen`',
            '',
            '📅 *Pengingat Tanggal + Tag Temen*',
            '> Takut lupa jadwal atau acara bareng? Bilang aja ke aku, pas waktunya tiba langsung aku tag orangnya otomatis! 🔔',
            '> Contoh: `stevia ingetin @nama kalau tanggal 31 malam tahun baru kita nobar`',
            '',
            '🔒 *Tutup / Buka Grup Sementara*',
            '> Admin nggak perlu ribet hafal kode lagi, tinggal chat santai aja! ⏳',
            '> Contoh: `stevia tutup grup dan buka lagi 5 menit`',
            '> Contoh: `stevia buka grup 2 menit`',
            '',
            '🪪 *Cek & Pasang Introcard / Outrocard*',
            '> Mau lihat kartu sambutan/perpisahan yang lagi aktif? Ketik `stevia cek introcard yang aktif` atau `stevia cek outrocard yang aktif` 👀',
            '> Mau ganti? Ketik `stevia setintrocard` atau `stevia setoutrocard`, nanti tinggal reply pesan balasan aku pakai teks barunya! 💌',
            '',
            'Ketik `.menu` di chat buat langsung coba semua fiturnya yaa! 🚀',
            'Jangan lupa nyalain notifikasi saluran ini biar nggak ketinggalan update berikutnya 🥰',
            '— Mr.A Dev'
        ].join('\n')
    },
    {
        id: 'update-2026-12-30-sing-svc-vncache-autopost',
        text: [
            '🌸 *Stevia — Update Fitur Baru*',
            '',
            'Haii semuanya! Aku Stevia ✨ Baru aja dapet update seru nih biar makin asik nemenin kalian di chat dan makin gampang dikelola 💕',
            '',
            '🎤 *Stevia Nyanyi Cover Akustik (Reff)*',
            '> Sekarang bisa suruh aku nyanyi lagu Indonesia trending langsung dari bagian reff-nya pakai nada asli & suara aku sendiri! 🎶',
            '> Contoh: `stevia nyanyi komang`',
            '> Contoh: `stevia nyanyi satu bulan`',
            '',
            '🗂️ *Daftar Cache VN di Dashboard*',
            '> Bisa lihat semua file cache VN (marah, sapaan, TTS, cover Seed-VC, & karaoke), putar preview langsung, cari per kategori, dan hapus satu-satu yang nggak dipakai! 🧹',
            '> Buka dashboard web → tab *Stevia AI & Suara* → *Daftar Cache Voice Note*',
            '',
            '🚀 *Auto-Post Update Otomatis*',
            '> Mulai sekarang, tiap kali bot dapet update baru dari GitHub & restart, info fitur terbarunya langsung aku kirim otomatis ke saluran ini! 🔔',
            '',
            'Ketik `.menu` di chat buat langsung coba semua fiturnya yaa! 🚀',
            'Jangan lupa nyalain notifikasi saluran ini biar nggak ketinggalan update berikutnya 🥰',
            '— Mr.A Dev'
        ].join('\n')
    }
];

const DAILY_CONTENT_POOL = {
    pagi: [
        [
            '🌸 *Stevia — Tips Pagi*',
            '',
            'Pagii semuaa! ☀️ Udah pada sarapan belum? Biar nggak ada yang lupa jadwal di grup, cobain fitur pengingat baru aku yuk 💫',
            '',
            '📅 *Pengingat Tanggal + Tag*',
            '> Tinggal bilang `stevia ingetin @nama kalau tanggal ...`, nanti pas harinya aku yang tag otomatis! 🔔',
            '',
            '⏰ *Tag Rutin*',
            '> Ada temen suka ngilang? Pakai `stevia tag @nama 1x tiap jam` aja 😆',
            '',
            'Ketik `.menu` di chat buat langsung coba fiturnya yaa! ✨',
            '— Mr.A Dev'
        ].join('\n'),
        [
            '🌸 *Stevia — Info Grup Santai*',
            '',
            'Pagi guys! 🌼 Buat admin grup, sekarang ngatur grup nggak perlu ribet ngetik kode lagi lho 😎',
            '',
            '🔒 *Tutup / Buka Sementara*',
            '> Langsung ketik `stevia tutup grup dan buka lagi 5 menit` atau `stevia buka grup 2 menit` ⏳',
            '',
            '🪪 *Cek Introcard / Outrocard*',
            '> Mau intip kartu welcome/goodbye? Ketik `stevia cek introcard yang aktif` atau `stevia cek outrocard yang aktif` 👀',
            '',
            'Ketik `.menu` di chat buat langsung coba fiturnya yaa! 🚀',
            '— Mr.A Dev'
        ].join('\n'),
        [
            '🌸 *Stevia — Sapaan Pagi*',
            '',
            'Met pagii semuanya! 🌷 Jangan lupa minum air putih dulu biar seger dan semangat hari ini 💪✨',
            '',
            '💬 *Temen Ngobrol & Hiburan*',
            '> AI Chat & Voice Note natural biar ngobrol makin asik 🎙️',
            '> Download lagu & video dari TikTok, IG, YouTube, dll 🎵',
            '> Bikin stiker & fitur seru buat ramein grup 🎉',
            '',
            'Ketik `.menu` di chat buat langsung coba fiturnya yaa! 💕',
            '— Mr.A Dev'
        ].join('\n')
    ],
    malam: [
        [
            '🌸 *Stevia — Temen Santai Malam*',
            '',
            'Malem semuaa! 🌙 Gimana hari ini, aman kan? Kalau lagi gabut sebelum tidur, mampir santai bareng aku yuk ✨',
            '',
            '🎵 *Putar Lagu Santai*',
            '> Tinggal ketik `.play <judul lagu>` buat nemenin rebahan kamu 🎧',
            '',
            '📅 *Biar Nggak Lupa Besok*',
            '> Pasang pengingat pakai `stevia ingetin @nama kalau besok ...` biar aku yang bangunin & tag otomatis 🔔',
            '',
            'Ketik `.menu` di chat buat langsung coba fiturnya yaa! 💫',
            '— Mr.A Dev'
        ].join('\n'),
        [
            '🌸 *Stevia — Tips Introcard & Outrocard*',
            '',
            'Malam guys! 🌃 Pengen tampilan welcome atau goodbye di grup kamu makin kece? Sekarang caranya gampang banget! 🎀',
            '',
            '🪪 *Cara Ganti Kartu*',
            '> Ketik `stevia setintrocard` atau `stevia setoutrocard` di grup.',
            '> Nanti tinggal reply pesan aku pakai teks baru pilihan kamu (bisa pakai `@user`, `@group`, `@tanggal`) 💌',
            '',
            'Ketik `.menu` di chat buat langsung coba fiturnya yaa! 🥰',
            '— Mr.A Dev'
        ].join('\n'),
        [
            '🌸 *Stevia — Pengingat Sebelum Tidur*',
            '',
            'Met malam semuaa! 😴 Jangan lupa istirahat cukup yaa biar besok fit lagi 💤',
            '',
            '⏰ *Tag Temen Terjadwal*',
            '> Punya temen yang suka menghilang? Cobain `stevia tag @nama 1x tiap jam` biar nongol 😆',
            '',
            '📅 *Pengingat Acara*',
            '> Ketik `stevia ingetin @nama kalau tanggal ...` biar nggak ada yang kelupaan! 🔔',
            '',
            'Ketik `.menu` di chat buat langsung coba fiturnya yaa! ✨',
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

async function generateDailyChannelPost(period = 'pagi', state) {
    const fallback = pickDailyPoolText(period, state);
    try {
        const slotDesc = period === 'pagi' ? 'pagi hari (sapaan + tips lengkap)' : 'malam hari (sapaan santai sebelum tidur + pengingat fitur)';
        const { reply } = await askLocalAI({
            prompt: `Buatkan 1 postingan Saluran WhatsApp di ${slotDesc} yang rame emoji dan ramah dengan format PERSIS seperti ini:\n\n🌸 *Stevia — <Judul Singkat 2-4 kata>*\n\n<1-2 kalimat pembuka santai pakai emoji>\n\n<emoji> *<Nama Fitur 1>*\n> <penjelasan jelas + contoh perintah pakai backtick>\n\n<emoji> *<Nama Fitur 2>*\n> <penjelasan jelas + contoh perintah pakai backtick>\n\nKetik \`.menu\` di chat buat langsung coba fiturnya yaa! ✨\n— Mr.A Dev\n\nPilih 2 fitur nyata ini: tag terjadwal ("stevia tag @nama 1x tiap jam"), pengingat tanggal ("stevia ingetin @nama kalau tanggal ..."), tutup/buka grup sementara ("stevia tutup grup dan buka lagi 5 menit"), cek/pasang introcard & outrocard ("stevia setintrocard" / "stevia setoutrocard"). Jangan pakai hashtag, jangan kaku, jangan ngaku AI.`,
            system: 'Kamu adalah Stevia, cewek 21 tahun yang ramah, ceria, pakai emoji secukupnya biar hidup, bahasa Indonesia sehari-hari yang natural dan hangat (aku/kamu). Balas langsung format postingannya saja tanpa pembuka atau tanda kutip.',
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
        const errMsg = 'ID saluran Stevia belum ketemu. Pastikan STEVIA_CHANNEL_URL valid atau set STEVIA_CHANNEL_JID.';
        const state = loadAutoPostState();
        state.lastError = errMsg;
        saveAutoPostState(state);
        return { ok: false, error: errMsg, info };
    }
    if (!canBotPostToRole(info.role)) {
        const errMsg = `Bot belum jadi Admin/Owner di saluran *${info.name}* (role sekarang: ${info.role}). Tambahkan nomor bot sebagai admin saluran dulu yaa.`;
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
    if (!target) return { ok: false, error: 'Belum ada konten update.' };
    if (!force && state.postedUpdateIds.includes(target.id)) {
        return { ok: false, skipped: true, reason: 'Update terbaru sudah pernah diposting.' };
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
        return { ok: false, skipped: true, reason: 'Konten harian slot ini sudah diposting.' };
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
    const items = (commits.length ? commits : ['Pembaruan sistem dan peningkatan performa bot']).slice(0, 4);
    const blocks = items.map((msg, idx) => {
        const clean = String(msg || '').replace(/[*_`~]/g, '').trim();
        const cap = clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : 'Pembaruan sistem';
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
            body = `${cap} biar pengalaman pakai Stevia makin lancar dan seru!`;
        }
        return [
            `${emojis[idx % emojis.length]} *${title}*`,
            `> ${body}`
        ].join('\n');
    });

    return [
        '🌸 *Stevia — Update Fitur Baru*',
        '',
        'Haii semuanya! Aku Stevia ✨ Baru aja dapet update baru nih biar makin lancar dan asik dipakai bareng temen-temen kamu 💕',
        '',
        blocks.join('\n\n'),
        '',
        'Ketik `.menu` di chat buat langsung coba semua fiturnya yaa! 🚀',
        'Jangan lupa nyalain notifikasi saluran ini biar nggak ketinggalan update berikutnya 🥰',
        '— Mr.A Dev'
    ].join('\n');
}

async function generateGitReleasePost(commits = [], changedFiles = []) {
    const fallback = buildFallbackGitReleasePost(commits);
    if (!commits.length) return fallback;

    try {
        const commitList = commits.map((c, i) => `${i + 1}. ${c}`).join('\n');
        const fileHint = changedFiles.length ? `File berubah: ${changedFiles.slice(0, 8).join(', ')}` : '';
        const { reply } = await askLocalAI({
            prompt: [
                'Rangkum update terbaru bot ini menjadi 1 postingan Saluran WhatsApp dengan format PERSIS seperti contoh:',
                '',
                '🌸 *Stevia — Update Fitur Baru*',
                '',
                'Haii semuanya! Aku Stevia ✨ Baru aja dapet update keren nih biar <1 kalimat manfaat santai> 💕',
                '',
                '<emoji> *<Judul Fitur/Perbaikan 2-5 kata>*',
                '> <penjelasan santai 1 kalimat pakai emoji>',
                '> Contoh: `<contoh perintah singkat kalau ada>`',
                '',
                '(Buat 2-4 blok sesuai daftar update di bawah, hapus baris Contoh jika tidak relevan dengan perintah chat)',
                '',
                'Ketik `.menu` di chat buat langsung coba semua fiturnya yaa! 🚀',
                'Jangan lupa nyalain notifikasi saluran ini biar nggak ketinggalan update berikutnya 🥰',
                '— Mr.A Dev',
                '',
                `Daftar perubahan:\n${commitList}`,
                fileHint,
                'Jangan sebut nama teknis file/kode/commit SHA/AI/LLM/chatbot. Pakai bahasa Indonesia santai, ramah, dan natural.'
            ].filter(Boolean).join('\n'),
            system: 'Kamu adalah Stevia, cewek 21 tahun yang ramah, hangat, ceria, dan pandai merangkum update bot jadi pengumuman saluran WhatsApp yang enak dibaca. Balas langsung isi postingannya saja tanpa pembuka atau tanda kutip.',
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
        ) {
            const withHeader = clean.includes('Stevia — Update') ? clean : `🌸 *Stevia — Update Fitur Baru*\n\n${clean}`;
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
        '📢 *Status Auto-Post Saluran Stevia*',
        `> Auto-Post: *${state.enabled ? 'AKTIF ✅' : 'NONAKTIF ❌'}*`,
        `> Saluran: *${info.name || 'Stevia here'}*`,
        `> Role Bot: *${info.role || 'Belum terdeteksi'}*`,
        `> Update Terbaru: *${latestPosted ? 'Sudah diposting ✅' : 'Belum diposting'}*`,
        `> Commit Aktif: *${currentSha ? currentSha.slice(0, 7) : '-'}* (terposting: *${state.lastPostedGitSha ? state.lastPostedGitSha.slice(0, 7) : '-'}*)`,
        `> Post Terakhir: *${lastTime}*`,
        ...(state.lastError ? [`> Info Terakhir: ${state.lastError}`] : []),
        '',
        '> Auto-post aktif tiap `git pull` + restart & harian *10:00–11:30 / 19:30–21:00 WIB*',
        '> Perintah owner:',
        '> `.postsaluran <teks>` (atau reply pesan)',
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
