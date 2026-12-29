
import { exec } from "child_process";
import path from "path";
import fs from "fs";
import util from "util";
import yts from "yt-search";
import { getSenderRawId, resolveUserKeySmart } from "../moduls/user.js";
import { isOwner } from "./user.js";
import { downloadAudioSmart } from "../lib/audioDownloader.js";
import { downloadMediaSmart } from "../lib/mediaDownloader.js";
import { markUserTaskStart, markUserTaskEnd, getUserActiveTask, pickBusyScold } from "../lib/steviaTemper.js";

const execPromise = util.promisify(exec);
const pythonCmd = process.platform === "win32" ? "py" : "python3";
const DOWNLOAD_DIR = path.resolve("./videos");
const downloadingUsers = new Set();
const PLAY_SESSION_TTL = 10 * 60 * 1000;
const playSessionsByMsgId = new Map();
const playSessionsByUser = new Map();

/* ===================== HELPERS ===================== */

// Hapus emoji dan simbol aneh
function sanitizeFileName(name) {
    return String(name)
        .replace(/[\p{Extended_Pictographic}\p{Emoji}\u200d]+/gu, "")
        .replace(/[^a-zA-Z0-9\s._-]/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

// Format durasi menjadi menit:detik
function formatDuration(sec = 0) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;

    return `${m}:${s.toString().padStart(2, "0")}`;
}

// Ambil file media terbaru dari folder download
async function getLatestMediaFileSafe(dir, retry = 10, delay = 500) {
    for (let attempt = 0; attempt < retry; attempt++) {
        try {
            const files = fs.readdirSync(dir)
                .filter(f => /\.(mp4|jpg|jpeg|png)$/i.test(f))
                .map(f => {
                    try {
                        const full = path.join(dir, f);
                        const stat = fs.statSync(full);

                        return {
                            file: full,
                            time: stat.mtimeMs
                        };
                    } catch {
                        return null;
                    }
                })
                .filter(Boolean)
                .sort((a, b) => b.time - a.time);

            if (files.length) {
                return files[0].file;
            }
        } catch { }

        await new Promise(resolve => setTimeout(resolve, delay));
    }

    return null;
}

/* ===================== DOWNLOADER ===================== */

export async function downloaderCommand({ sock, msg, from, text }) {
    const url = text.trim().split(/\s+/)[1];

    if (!url) {
        return sock.sendMessage(from, {
            text: `📥 *Unduh Media*\n\nKirim link IG, TikTok, YouTube, atau Facebook.\n• Contoh: *.media https://vt.tiktok.com/...*\n\n_Atau reply pesan yang berisi link._`
        }, { quoted: msg });
    }

    const rawId = getSenderRawId(msg);
    const altId = msg?.key?.participantAlt || '';
    const senderIsOwner = isOwner(rawId, altId);

    const users = JSON.parse(
        fs.readFileSync("./database/user.json", "utf-8")
    );

    const userId = await resolveUserKeySmart(sock, from, rawId, users, {
        extraAltIds: [altId].filter(Boolean)
    });

    const user = userId ? users[userId] : null;

    if (!user && !senderIsOwner) {
        return sock.sendMessage(from, {
            text: `🌸 *Belum Terdaftar*\n\nYuk daftar dulu dengan *!daftar Nama | Umur*`
        }, { quoted: msg });
    }

    const userLimit = Number(user?.Vidlimit || 0);
    const bypassLimit = senderIsOwner || userLimit >= 999999;

    if (user && typeof user.Vidlimit !== "number") {
        user.Vidlimit = 0;
    }

    if (!bypassLimit && userLimit <= 0) {
        return sock.sendMessage(from, {
            text: `✨ *Limit Media Habis*\n\nKlaim limit harianmu dengan *.lmclaim* ya.`
        }, { quoted: msg });
    }

    const activeTask = getUserActiveTask(from, rawId || userId);
    if (downloadingUsers.has(userId) || activeTask) {
        const scold = pickBusyScold(activeTask?.label || "download media", `${from}:${rawId || userId}`, msg?.pushName || "");
        return sock.sendMessage(from, {
            text: scold
        }, { quoted: msg });
    }

    downloadingUsers.add(userId);
    markUserTaskStart(from, rawId || userId, "download media");

    await sock.sendMessage(from, {
        react: {
            text: "⏳",
            key: msg.key
        }
    });

    try {
        const result = await downloadMediaSmart(url);
        console.log("📥 Media source:", result.source);

        const files = Array.isArray(result.files) ? result.files : [];
        const singleFile = result.singleFile || null;
        const info = result.info || null;

        // ==============================
        // CAPTION
        // ==============================

        let caption = `📥 *Media Berhasil Diunduh*`;

        if (info) {
            const titleStr = sanitizeFileName(info.title || "-");
            const authorStr = sanitizeFileName(info.uploader || "-");
            const viewsStr = info.view_count ? Number(info.view_count).toLocaleString('id-ID') : '0';
            caption += `\n\n• *${titleStr}*\n• ${authorStr} · ${viewsStr} views`;
        }

        // ==============================
        // KIRIM REACTION
        // ==============================

        await sock.sendMessage(from, {
            react: {
                text: "✅",
                key: msg.key
            }
        });

        // ==============================
        // KIRIM MULTI FILE (ALBUM)
        // ==============================

        if (files.length > 0) {
            for (let i = 0; i < files.length; i++) {
                const filePath = files[i];

                if (!fs.existsSync(filePath)) {
                    console.error("File tidak ditemukan:", filePath);
                    continue;
                }

                const ext = path.extname(filePath).toLowerCase();
                const isVideo = /\.(mp4|mov|mkv|webm)$/i.test(ext);
                const imgMime = ext === ".png" ? "image/png" : (ext === ".webp" ? "image/webp" : "image/jpeg");
                const mediaPayload = isVideo
                    ? { video: fs.readFileSync(filePath), mimetype: "video/mp4" }
                    : { image: fs.readFileSync(filePath), mimetype: imgMime };

                if (i === 0) {
                    await sock.sendMessage(from, {
                        ...mediaPayload,
                        caption: caption
                    }, { quoted: msg });
                } else {
                    await sock.sendMessage(from, mediaPayload);
                }

                await new Promise(resolve => setTimeout(resolve, 150));

                if (fs.existsSync(filePath)) {
                    fs.unlinkSync(filePath);
                }
            }
        }

        // ==============================
        // SINGLE FILE (VIDEO / IMAGE)
        // ==============================

        else if (singleFile) {
            if (!fs.existsSync(singleFile)) {
                throw new Error("File hasil download tidak ditemukan");
            }

            const ext = path.extname(singleFile).toLowerCase();
            const isVideo = /\.(mp4|mov|mkv|webm)$/i.test(ext);
            const imgMime = ext === ".png" ? "image/png" : (ext === ".webp" ? "image/webp" : "image/jpeg");

            await sock.sendMessage(from, {
                [isVideo ? "video" : "image"]: fs.readFileSync(singleFile),
                caption,
                mimetype: isVideo ? "video/mp4" : imgMime
            }, { quoted: msg });

            if (fs.existsSync(singleFile)) {
                fs.unlinkSync(singleFile);
            }

        } else {
            throw new Error("Tidak ada file ditemukan dari Python");
        }

        // ==============================
        // KURANGI LIMIT
        // ==============================

        if (user && userId && !bypassLimit) {
            user.Vidlimit = Math.max(0, Number(user.Vidlimit || 0) - 1);
            users[userId] = user;
            fs.writeFileSync(
                "./database/user.json",
                JSON.stringify(users, null, 2)
            );
        }

    } catch (err) {
        console.error("❌ DOWNLOAD VIDEO GAGAL:");
        console.error("MESSAGE:", err.message);
        console.error("STDOUT:", err.stdout || "");
        console.error("STDERR:", err.stderr || "");

        await sock.sendMessage(from, {
            react: {
                text: "❌",
                key: msg.key
            }
        });

        await sock.sendMessage(from, {
            text: `❌ Gagal mengunduh media.\nError: ${err.message}`
        }, { quoted: msg });

    } finally {
        downloadingUsers.delete(userId);
        markUserTaskEnd(from, rawId || userId);
    }
}

/* ============================================================
PLAY MUSIC (Search List + Reply 1-10)
============================================================ */

function cleanupPlaySessions() {
    const now = Date.now();
    for (const [k, v] of playSessionsByMsgId.entries()) {
        if (now - v.createdAt > PLAY_SESSION_TTL) {
            playSessionsByMsgId.delete(k);
        }
    }
    for (const [k, v] of playSessionsByUser.entries()) {
        if (now - v.createdAt > PLAY_SESSION_TTL) {
            playSessionsByUser.delete(k);
        }
    }
}

function isYouTubeUrl(str = "") {
    return /^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(String(str).trim());
}

function extractYouTubeVideoId(url = "") {
    const raw = String(url || "").trim();
    const match = raw.match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([a-zA-Z0-9_-]{11})/);
    return match ? match[1] : null;
}

const NON_SONG_REGEX = /\b(podcast|wawancara|interview|ngobrol|curhat|cerita\s+dibalik|kisah\s+di\s+balik|berita|news|gosip|infotainment|klarifikasi|reaction|reaksi|react\b|review|bedah\s+lagu|tutorial|vlog|behind\s+the\s+scenes?|unboxing|prank|parodi|parody|komedi|meme|talk\s*show|q\s*&\s*a|press\s+conference|konferensi\s+pers|meet\s+and\s+greet|backstage|soundcheck|cek\s+sound|rehearsal|latihan|fancam|shorts?|status\s+wa|story\s+wa|jedag\s+jedug|full\s+album|kumpulan\s+lagu|koleksi\s+lagu|playlist|kompilasi|compilation|mixtape|non\s*stop|terbaik\s+dan\s+terhits|viral\s+terhits|\d+\s*(?:jam|hours?)|live\s+streaming|misteri|sejarah|profil|biodata|siapa\s+itu|fakta\s+unik)\b/i;

const OFFICIAL_LABEL_REGEX = /\b(vevo|official|records?|music|musica|aquarius|sony|universal|warner|trinity|hits\s+records|nagaswara|ascada|pro-?m|mymusic|emotion|falcon|starhits)\b/i;

function normalizeSongTitleKey(title = "") {
    return String(title || "")
        .toLowerCase()
        .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
        .replace(/\b(official|music|video|lyric|lyrics|lirik|audio|mv|m\/v|hd|4k|visualizer|full|terbaru|20\d{2})\b/g, " ")
        .replace(/[^a-z0-9]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

export async function searchYouTubeTracks(query, limit = 10) {
    const cleanQuery = String(query || "").trim();
    if (!cleanQuery) return [];
    const qLower = cleanQuery.toLowerCase();
    const qTokens = qLower.split(/\s+/).filter(w => w.length >= 2);

    const userWantsCover = /\bcover\b/i.test(cleanQuery);
    const userWantsRemix = /\b(remix|dj|koplo|jedag)\b/i.test(cleanQuery);
    const userWantsKaraoke = /\b(karaoke|instrumental|minus\s*one)\b/i.test(cleanQuery);
    const userWantsLive = /\b(live|konser|concert|acoustic|akustik)\b/i.test(cleanQuery);

    // Fetch from 2 music-oriented queries in parallel for clean song results
    const queries = [
        `${cleanQuery} official audio`,
        `${cleanQuery} official music video lyric`
    ];
    const settled = await Promise.allSettled(queries.map(q => yts(q)));
    const rawList = [];
    const seenIds = new Set();
    for (const s of settled) {
        if (s.status !== "fulfilled") continue;
        for (const v of (s.value?.videos || [])) {
            if (!v || !v.url || !v.videoId || seenIds.has(v.videoId)) continue;
            seenIds.add(v.videoId);
            rawList.push(v);
        }
    }

    const scoreTrack = (v, { strictDuration = true } = {}) => {
        if (v.live) return null;
        const dur = Number(v.seconds) || 0;
        if (strictDuration) {
            if (dur < 90 || dur > 480) return null; // 1:30 - 8:00
        } else {
            if (dur < 60 || dur > 600) return null; // 1:00 - 10:00
        }

        const title = String(v.title || "");
        const author = String(v.author?.name || "");
        const combined = `${title} ${author}`;
        const combinedLower = combined.toLowerCase();

        // Hard reject non-song content (podcasts, interviews, gossip, compilations, full albums, news, etc.)
        if (NON_SONG_REGEX.test(combined)) return null;
        if (/^#?shorts?\b/i.test(title.trim())) return null;

        // Require at least one query word to match title or channel
        if (qTokens.length) {
            const matchedAny = qTokens.some(tok => combinedLower.includes(tok));
            if (!matchedAny) return null;
        }

        let score = 0;
        const isTopic = /\s-\s*topic$/i.test(author.trim());
        const isOfficialChannel = OFFICIAL_LABEL_REGEX.test(author);
        const hasOfficialMusicTag = /\b(official\s+music\s+video|official\s+video|official\s+audio|official\s+lyric|official\s+mv|visualizer|\bm\/v\b|\bmv\b)\b/i.test(title);
        const hasLyricOrAudio = /\b(lyric|lyrics|lirik|audio|single|feat\.?|ft\.?|video\s+lirik)\b/i.test(title);

        if (isTopic) score += 55;
        if (isOfficialChannel) score += 40;
        if (hasOfficialMusicTag) score += 45;
        else if (hasLyricOrAudio) score += 25;

        // Real song signal: require at least one genuine music indicator OR "Artist - Song" format
        const hasArtistTitleSep = /\s[-–|]\s/.test(title);
        if (!isTopic && !isOfficialChannel && !hasOfficialMusicTag && !hasLyricOrAudio) {
            if (!hasArtistTitleSep) return null;
            score -= 10;
        }

        // Exact token relevance bonus (helps avoid unrelated artist names like "Afghan Jalebi" when searching "afgan")
        const matchedCount = qTokens.filter(tok => combinedLower.includes(tok)).length;
        score += matchedCount * 15;
        if (author.toLowerCase().includes(qLower)) score += 30;
        if (title.toLowerCase().includes(qLower)) score += 20;

        // Sweet spot duration bonus (2:30 - 5:30)
        if (dur >= 150 && dur <= 330) score += 20;

        // Penalize covers / remixes / karaoke / live unless user asked for them
        if (!userWantsCover && /\bcover\b/i.test(title)) score -= 45;
        if (!userWantsRemix && /\b(remix|dj\b|koplo|sped\s*up|slowed|reverb|8d)\b/i.test(title)) score -= 45;
        if (!userWantsKaraoke && /\b(karaoke|instrumental|minus\s*one)\b/i.test(title)) score -= 60;
        if (!userWantsLive && /\b(live\s+at|live\s+performance|live\s+session|konser)\b/i.test(title)) score -= 25;

        if (score < 15) return null;
        return { v, score };
    };

    let scored = rawList.map(v => scoreTrack(v, { strictDuration: true })).filter(Boolean);
    if (scored.length < 3) {
        scored = rawList.map(v => scoreTrack(v, { strictDuration: false })).filter(Boolean);
    }

    scored.sort((a, b) => b.score - a.score || (Number(b.v.views) || 0) - (Number(a.v.views) || 0));

    // Deduplicate identical songs across channels (keep highest-scoring official version)
    const finalItems = [];
    const seenTitleKeys = new Set();
    for (const { v } of scored) {
        const key = normalizeSongTitleKey(v.title);
        if (key && key.length >= 4 && seenTitleKeys.has(key)) continue;
        if (key) seenTitleKeys.add(key);
        finalItems.push({
            title: v.title || cleanQuery,
            url: v.url,
            thumbnail: v.thumbnail || v.image || null,
            uploader: v.author?.name || "-",
            duration: Number(v.seconds) || 0,
            timestamp: v.timestamp || formatDuration(Number(v.seconds) || 0)
        });
        if (finalItems.length >= limit) break;
    }

    return finalItems;
}

async function downloadAndSendTrack(sock, msg, from, track) {
    const senderRaw = getSenderRawId(msg) || from;
    const senderKey = `${from}:play`;
    const activeTask = getUserActiveTask(from, senderRaw);
    if (downloadingUsers.has(senderKey) || activeTask) {
        await sock.sendMessage(from, {
            text: pickBusyScold(activeTask?.label || "download lagu", `${from}:${senderRaw}`, msg?.pushName || "")
        }, { quoted: msg });
        return;
    }

    downloadingUsers.add(senderKey);
    markUserTaskStart(from, senderRaw, "download lagu");

    await sock.sendMessage(from, {
        react: { text: "⏳", key: msg.key }
    }).catch(() => {});

    let title = track.title || "Audio";
    let videoUrl = track.url || null;
    let thumbnail = track.thumbnail || null;
    let uploader = track.uploader || "-";
    let duration = Number(track.duration) || 0;
    let audioPath = null;
    let success = false;

    const caption = `🎵 *Memutar Lagu*\n\n• *${title}*\n• ${uploader} · ${track.timestamp || formatDuration(duration)}\n\n_Sedang menyiapkan audio..._`;

    try {
        if (thumbnail) {
            await sock.sendMessage(from, {
                image: { url: thumbnail },
                caption
            }, { quoted: msg });
        } else {
            await sock.sendMessage(from, { text: caption }, { quoted: msg });
        }
    } catch (e) {
        console.error("❌ GAGAL MENGIRIM CAPTION / THUMBNAIL:", e.message);
    }

    try {
        // 1) Download via downloadAudioSmart (Python yt-dlp if available -> pure Node.js SoundCloud fallback)
        try {
            const dl = await downloadAudioSmart({ url: videoUrl, title });
            console.log("🎵 Audio source:", dl.source);
            audioPath = dl.filePath;
            if (!track.title && dl.title) title = dl.title;
            if (!videoUrl && dl.url) videoUrl = dl.url;
            if (!thumbnail && dl.thumbnail) thumbnail = dl.thumbnail;
            if (uploader === "-" && dl.uploader) uploader = dl.uploader;
            if (!duration && dl.duration) duration = dl.duration;
        } catch (e) {
            console.error("❌ PROSES DOWNLOAD AUDIO GAGAL:", e.message);
        }

        // Send MP3 file if downloaded
        if (audioPath && fs.existsSync(audioPath)) {
            try {
                const buffer = fs.readFileSync(audioPath);
                await sock.sendMessage(from, {
                    audio: buffer,
                    mimetype: "audio/mpeg",
                    fileName: `${sanitizeFileName(title)}.mp3`
                }, { quoted: msg });
                success = true;
            } catch (e) {
                console.error("❌ GAGAL MENGIRIM AUDIO:", e.message);
            } finally {
                try { fs.unlinkSync(audioPath); } catch {}
            }
        }

        if (!success && videoUrl) {
            await sock.sendMessage(from, {
                text: `🎧 Audio gagal dikirim saat ini.\n🔗 Link: ${videoUrl}`
            }, { quoted: msg });
        }

        await sock.sendMessage(from, {
            react: { text: success ? "✅" : "❌", key: msg.key }
        }).catch(() => {});
    } finally {
        downloadingUsers.delete(senderKey);
        markUserTaskEnd(from, senderRaw);
    }
}

export async function handlePlaySelection(sock, msg, from, sender, text, unwrappedMsg) {
    const trimmed = String(text || "").trim();
    if (!/^\d{1,2}$/.test(trimmed)) return false;

    cleanupPlaySessions();

    const contextInfo = unwrappedMsg?.extendedTextMessage?.contextInfo;
    const quotedId = contextInfo?.stanzaId || null;

    let session = null;
    let matchedByQuote = false;

    if (quotedId && playSessionsByMsgId.has(quotedId)) {
        session = playSessionsByMsgId.get(quotedId);
        matchedByQuote = true;
    } else if (!quotedId) {
        const userSession = playSessionsByUser.get(`${from}:${sender}`);
        if (userSession) {
            session = userSession;
        }
    }

    if (!session || !Array.isArray(session.results) || !session.results.length) {
        return false;
    }

    const choice = parseInt(trimmed, 10);
    if (choice < 1 || choice > session.results.length) {
        if (matchedByQuote) {
            await sock.sendMessage(from, {
                text: `❗ Pilih angka antara *1* sampai *${session.results.length}*.`
            }, { quoted: msg });
            return true;
        }
        return false;
    }

    const selected = session.results[choice - 1];
    await downloadAndSendTrack(sock, msg, from, selected);
    return true;
}

export async function play(sock, msg, from, sender, cmd, args) {
    if (!Array.isArray(args)) {
        args = [];
    }

    const query = args.join(" ").trim();

    if (!query) {
        return sock.sendMessage(from, {
            text: `🎵 *Cari & Putar Lagu*\n\nTulis judul lagu, nama penyanyi, atau link YouTube:\n• *.play afgan*\n• *.play menerima luka*\n• *.play https://youtu.be/...*`
        }, { quoted: msg });
    }

    // If user directly sends a YouTube URL, resolve real metadata so SoundCloud fallback works too
    if (isYouTubeUrl(query)) {
        let resolvedTrack = {
            title: "YouTube Audio",
            url: query,
            thumbnail: null,
            uploader: "-",
            duration: 0,
            timestamp: "-"
        };
        const vid = extractYouTubeVideoId(query);
        if (vid) {
            try {
                const meta = await yts({ videoId: vid });
                if (meta?.title) {
                    const sec = Number(meta.seconds) || 0;
                    resolvedTrack = {
                        title: meta.title,
                        url: meta.url || query,
                        thumbnail: meta.thumbnail || meta.image || null,
                        uploader: meta.author?.name || "-",
                        duration: sec,
                        timestamp: meta.timestamp || formatDuration(sec)
                    };
                }
            } catch (e) {
                console.warn("⚠️ Gagal ambil metadata URL YouTube:", e.message);
            }
        }
        return downloadAndSendTrack(sock, msg, from, resolvedTrack);
    }

    cleanupPlaySessions();

    await sock.sendMessage(from, {
        react: { text: "🔍", key: msg.key }
    }).catch(() => {});

    try {
        const results = await searchYouTubeTracks(query, 10);

        if (!results.length) {
            await sock.sendMessage(from, {
                react: { text: "❌", key: msg.key }
            }).catch(() => {});
            return sock.sendMessage(from, {
                text: `❌ Lagu tidak ditemukan untuk kata kunci *${query}*.`
            }, { quoted: msg });
        }

        const listBody = results
            .map((item, idx) => {
                const shortTitle = item.title.length > 62 ? item.title.slice(0, 59) + "..." : item.title;
                return `*${idx + 1}.* ${shortTitle}\n   _${item.uploader} · ${item.timestamp}_`;
            })
            .join("\n\n");

        const listText = `🎵 *Hasil Pencarian Lagu*
Kata kunci: *${query}*

${listBody}

_Balas pesan ini dengan angka *1–${results.length}* untuk mengunduh lagunya._`;

        const sentMsg = await sock.sendMessage(from, { text: listText }, { quoted: msg });

        const sessionData = {
            from,
            sender,
            results,
            createdAt: Date.now()
        };

        if (sentMsg?.key?.id) {
            playSessionsByMsgId.set(sentMsg.key.id, sessionData);
        }
        playSessionsByUser.set(`${from}:${sender}`, {
            ...sessionData,
            msgId: sentMsg?.key?.id || null
        });

        await sock.sendMessage(from, {
            react: { text: "📋", key: msg.key }
        }).catch(() => {});
    } catch (err) {
        console.error("❌ GAGAL MENCARI LAGU:", err.message);
        await sock.sendMessage(from, {
            react: { text: "❌", key: msg.key }
        }).catch(() => {});
        await sock.sendMessage(from, {
            text: `❌ Gagal mencari lagu untuk *${query}*. Coba lagi sebentar.`
        }, { quoted: msg });
    }
}

/* ============================================================
DOWNLOAD APK
============================================================ */

export async function Apk(sock, msg, from, sender, cmd, args) {
    if (msg.key.fromMe) return;

    const appName = args.join(" ");

    if (!appName) {
        return sock.sendMessage(from, {
            text: "❌ Contoh: !downloadapk WhatsApp"
        }, { quoted: msg });
    }

    await sock.sendMessage(from, {
        react: {
            text: "⏳",
            key: msg.key
        }
    });

    try {
        const { stdout, stderr } = await execPromise(
            `python ./moduls/download_apk.py "${appName}"`,
            {
                maxBuffer: 50 * 1024 * 1024
            }
        );

        if (stderr) {
            console.error("APK STDERR:", stderr);
        }

        const apkPath = stdout.trim();

        if (!apkPath || !fs.existsSync(apkPath)) {
            return sock.sendMessage(from, {
                text: "❌ APK gagal diunduh."
            }, { quoted: msg });
        }

        const fileSizeMB = fs.statSync(apkPath).size / (1024 * 1024);

        // BATAS WA
        if (fileSizeMB > 100) {
            fs.unlinkSync(apkPath);

            return sock.sendMessage(from, {
                text: `⚠️ APK terlalu besar (${fileSizeMB.toFixed(1)} MB)\nWA tidak mendukung.`
            }, { quoted: msg });
        }

        await sock.sendMessage(from, {
            document: fs.readFileSync(apkPath),
            mimetype: "application/vnd.android.package-archive",
            fileName: `${appName}.apk`,
            caption: `📦 *${appName}*`
        }, { quoted: msg });

        fs.unlinkSync(apkPath);

        await sock.sendMessage(from, {
            react: {
                text: "✅",
                key: msg.key
            }
        });

    } catch (err) {
        console.error("❌ DOWNLOAD APK GAGAL:", err);

        await sock.sendMessage(from, {
            text: "⚠️ Terjadi kesalahan saat download APK."
        }, { quoted: msg });
    }
}
