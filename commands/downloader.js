
import { exec, execFile } from "child_process";
import path from "path";
import fs from "fs";
import util from "util";
import yts from "yt-search";
import { getSenderRawId, resolveToMainId } from "../moduls/user.js";
import axios from "axios";

const execPromise = util.promisify(exec);
const execFilePromise = util.promisify(execFile);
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
            text: `╭──📥 DOWNLOADER ──⬣
│❗ Masukkan URL yang valid.
│📌 Contoh: .media https://vt.tiktok.com/...
╰⬣`
        }, { quoted: msg });
    }

    const rawId = getSenderRawId(msg);
    const userId = resolveToMainId(rawId);

    const users = JSON.parse(
        fs.readFileSync("./database/user.json")
    );

    const user = users[userId];

    if (!user) {
        return sock.sendMessage(from, {
            text: `╭──📥 DOWNLOADER ──⬣
│🚫 Kamu belum terdaftar.
│✅ Gunakan !daftar
╰⬣`
        }, { quoted: msg });
    }

    if (typeof user.Vidlimit !== "number") {
        user.Vidlimit = 0;
    }

    if (user.Vidlimit <= 0) {
        return sock.sendMessage(from, {
            text: `╭──📥 DOWNLOADER ──⬣
│🚫 Limit video kamu habis.
│🎁 Klaim harian: !lmclaim
╰⬣`
        }, { quoted: msg });
    }

    if (downloadingUsers.has(userId)) {
        return sock.sendMessage(from, {
            text: `╭──📥 DOWNLOADER ──⬣
│⏳ Kamu masih mengunduh media.
╰⬣`
        }, { quoted: msg });
    }

    downloadingUsers.add(userId);

    await sock.sendMessage(from, {
        react: {
            text: "⏳",
            key: msg.key
        }
    });

    try {
        const pythonPath = path.resolve("./moduls/downloader.py");

        const { stdout, stderr } = await execPromise(
            `${pythonCmd} "${pythonPath}" "${url}"`,
            {
                maxBuffer: 50 * 1024 * 1024
            }
        );

        if (stderr) {
            console.error("PYTHON STDERR:", stderr);
        }

        // ==============================
        // PARSE MULTI FILE (SLIDESHOW)
        // ==============================

        let files = [];

        stdout.split(/\r?\n/).forEach(line => {
            if (line.startsWith("::FILES::")) {
                try {
                    files = JSON.parse(
                        line.replace("::FILES::", "")
                    );
                } catch (error) {
                    console.error("Gagal membaca FILES:", error.message);
                }
            }
        });

        // ==============================
        // PARSE SINGLE FILE FALLBACK
        // ==============================

        let singleFile = null;

        const fileLine = stdout
            .split(/\r?\n/)
            .find(line => line.startsWith("::FILE::"));

        if (fileLine) {
            singleFile = fileLine
                .replace("::FILE::", "")
                .trim();
        }

        // ==============================
        // CAPTION
        // ==============================

        let caption = `╭━━━〔 📥 DOWNLOADER 〕━━━⬣`;

        const infoLine = stdout
            .split(/\r?\n/)
            .find(line => line.startsWith("::INFO::"));

        if (infoLine) {
            try {
                const info = JSON.parse(
                    infoLine.replace("::INFO::", "")
                );

                caption += `

┃ 🎞️ Judul   : ${sanitizeFileName(info.title || "-")}
┃ 📤 Channel : ${sanitizeFileName(info.uploader || "-")}
┃ 👁️ Views   : ${info.view_count || 0}
╰━━━━━━━━━━━━━━━━⬣`;

            } catch (error) {
                console.error("Gagal membaca INFO:", error.message);

                caption += `

╰━━━━━━━━━━━━━━━━⬣`;
            }
        } else {
            caption += `

╰━━━━━━━━━━━━━━━━⬣`;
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

                if (i === 0) {
                    await sock.sendMessage(from, {
                        image: { url: filePath },
                        caption: caption
                    }, { quoted: msg });

                } else {
                    await sock.sendMessage(from, {
                        image: { url: filePath }
                    });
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
            const isVideo = ext === ".mp4";

            await sock.sendMessage(from, {
                [isVideo ? "video" : "image"]: fs.readFileSync(singleFile),
                caption,
                mimetype: isVideo ? "video/mp4" : "image/jpeg"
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

        user.Vidlimit -= 1;

        users[userId] = user;

        fs.writeFileSync(
            "./database/user.json",
            JSON.stringify(users, null, 2)
        );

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

export async function searchYouTubeTracks(query, limit = 10) {
    const res = await yts(query);
    const videos = Array.isArray(res?.videos) ? res.videos : [];
    const singles = videos.filter(v => v && v.url && !v.live && (v.seconds || 0) > 0 && (v.seconds || 0) <= 1200);
    const picked = (singles.length >= 3 ? singles : videos.filter(v => v && v.url)).slice(0, limit);

    return picked.map(v => ({
        title: v.title || query,
        url: v.url,
        thumbnail: v.thumbnail || v.image || null,
        uploader: v.author?.name || "-",
        duration: Number(v.seconds) || 0,
        timestamp: v.timestamp || formatDuration(Number(v.seconds) || 0)
    }));
}

async function downloadAndSendTrack(sock, msg, from, track) {
    const senderKey = `${from}:play`;
    if (downloadingUsers.has(senderKey)) {
        await sock.sendMessage(from, {
            text: "⏳ Sedang mengunduh lagu sebelumnya, tunggu sebentar ya."
        }, { quoted: msg });
        return;
    }

    downloadingUsers.add(senderKey);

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

    const caption = `╭━━━〔 🎵 *PLAY MUSIC* 〕━━━⬣
┃ 🎧 Judul   : ${title}
┃ 📺 Channel : ${uploader}
┃ ⏱️ Durasi  : ${track.timestamp || formatDuration(duration)}
┃ ⏳ Status  : Mengunduh audio...
╰━━━━━━━━━━━━━━━━⬣`;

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
        // 1) Download via downloader_lagu.py (execFile avoids shell escaping issues)
        try {
            const scriptPath = path.resolve("./moduls/downloader_lagu.py");
            const cliArgs = videoUrl ? ["--url", videoUrl] : [title];
            const { stdout, stderr } = await execFilePromise(
                pythonCmd,
                [scriptPath, ...cliArgs],
                { maxBuffer: 50 * 1024 * 1024, timeout: 180_000 }
            );

            if (stderr) {
                console.error("YT-DLP STDERR:", stderr);
            }

            const mp3Match = stdout.match(/::SUCCESS::(.+)/);
            const titleMatch = stdout.match(/::TITLE::(.+)/);
            const urlMatch = stdout.match(/::URL::(.+)/);
            const thumbMatch = stdout.match(/::THUMB::(.+)/);
            const uploaderMatch = stdout.match(/::UPLOADER::(.+)/);
            const durationMatch = stdout.match(/::DURATION::(.+)/);
            const errMatch = stdout.match(/::ERROR::(.+)/);

            if (titleMatch) title = titleMatch[1].trim();
            if (urlMatch) videoUrl = urlMatch[1].trim();
            if (thumbMatch && thumbMatch[1].trim()) thumbnail = thumbMatch[1].trim();
            if (uploaderMatch) uploader = uploaderMatch[1].trim();
            if (durationMatch) duration = parseInt(durationMatch[1], 10) || duration;

            if (mp3Match) {
                audioPath = mp3Match[1].trim();
            } else if (errMatch) {
                console.error("❌ YT-DLP ERROR:", errMatch[1].trim());
            }
        } catch (e) {
            console.error("❌ PROSES YT-DLP GAGAL:", e.message);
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

        // 2) Fallback API if yt-dlp is unavailable or failed
        if (!success && videoUrl) {
            try {
                const res = await axios.get(
                    `https://ytdl-api.caliphdev.com/download/audio?url=${encodeURIComponent(videoUrl)}`,
                    { timeout: 30_000 }
                );
                const dlUrl = res.data?.result?.download_url;
                if (dlUrl) {
                    await sock.sendMessage(from, {
                        audio: { url: dlUrl },
                        mimetype: "audio/mpeg",
                        fileName: `${sanitizeFileName(title)}.mp3`
                    }, { quoted: msg });
                    success = true;
                }
            } catch (e) {
                console.error("❌ FALLBACK AUDIO GAGAL:", e.message);
            }
        }

        if (!success && videoUrl) {
            await sock.sendMessage(from, {
                text: `🎧 Audio gagal dikirim saat ini.\n🔗 Link YouTube: ${videoUrl}`
            }, { quoted: msg });
        }

        await sock.sendMessage(from, {
            react: { text: success ? "✅" : "❌", key: msg.key }
        }).catch(() => {});
    } finally {
        downloadingUsers.delete(senderKey);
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
            text: `╭──🎵 *PLAY MUSIC* ──⬣
│ ❗ Masukkan judul lagu atau nama penyanyi.
│
│ 📌 Contoh:
│ ➜ .play afgan
│ ➜ .play menerima luka
│ ➜ .play https://youtu.be/...
╰⬣`
        }, { quoted: msg });
    }

    // If user directly sends a YouTube URL, download immediately
    if (isYouTubeUrl(query)) {
        return downloadAndSendTrack(sock, msg, from, {
            title: "YouTube Audio",
            url: query,
            thumbnail: null,
            uploader: "-",
            duration: 0,
            timestamp: "-"
        });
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
                const shortTitle = item.title.length > 65 ? item.title.slice(0, 62) + "..." : item.title;
                return `│ *${idx + 1}.* ${shortTitle}\n│    ↳ ${item.uploader} · ${item.timestamp}`;
            })
            .join("\n│\n");

        const listText = `╭──🎵 *HASIL PENCARIAN LAGU* ──⬣
│ 🔎 Kata kunci: *${query}*
│
${listBody}
╰────────────────⬣

💡 *Reply pesan ini dengan angka 1 - ${results.length}* untuk mendownload lagunya!`;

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
