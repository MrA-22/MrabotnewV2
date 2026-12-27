import axios from 'axios';
import dotenv from 'dotenv';
dotenv.config();
import mime from 'mime-types';
import fs from 'fs';
import path from 'path';
import yts from 'yt-search';
import { execFile } from 'child_process';
import { getSenderRawId, resolveToMainId } from '../moduls/user.js';
import {
    askLocalAI,
    resetLocalAIChat,
    searchImagesKeyless,
    fetchWeatherKeyless
} from '../lib/localAI.js';

const dataPath = path.join('./database/gambar.json');
const blacklistPath = path.join('./database/Blacklist.json');

function runPython(scriptPath, args = []) {
    return new Promise((resolve, reject) => {
        const bin = process.platform === 'win32' ? 'python' : 'python3';
        execFile(bin, [scriptPath, ...args], { cwd: process.cwd(), timeout: 120_000 }, (error, stdout, stderr) => {
            if (error) {
                return reject(new Error(stderr || error.message));
            }
            resolve({ stdout, stderr });
        });
    });
}

function isInstagramUrl(url = '') {
    return /instagram\.com|cdninstagram\.com/i.test(url);
}

if (!fs.existsSync('./database')) {
    fs.mkdirSync('./database');
}

let usedImagesMap = {};
if (fs.existsSync(dataPath)) {
    try {
        usedImagesMap = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
    } catch (err) {
        console.error('❌ Gagal load gambar.json:', err);
    }
}

function saveUsedImages() {
    fs.writeFileSync(dataPath, JSON.stringify(usedImagesMap, null, 2));
}

let imageUrlBlacklist = [];
if (fs.existsSync(blacklistPath)) {
    try {
        imageUrlBlacklist = JSON.parse(fs.readFileSync(blacklistPath, 'utf8'));
    } catch {
        imageUrlBlacklist = [];
    }
}

function saveBlacklist() {
    fs.writeFileSync(blacklistPath, JSON.stringify(imageUrlBlacklist, null, 2));
}

// ─── 🔮 AI Lokal Standalone (Ollama, tanpa API key): .om ─────────────────────────
export async function omCommand({ sock, msg, from, text }) {
    const userMessage = String(text || '').replace(/^[!.\/]om\b/i, '').trim();

    if (/^(reset|clear|hapus)$/i.test(userMessage)) {
        resetLocalAIChat(from);
        return sock.sendMessage(from, {
            text: '✅ Riwayat obrolan *.om* berhasil direset!'
        }, { quoted: msg });
    }

    if (!userMessage) {
        return sock.sendMessage(from, {
            text: '❗ Contoh penggunaan:\n*.om siapa presiden RI?*\n*.om reset* — hapus memori obrolan'
        }, { quoted: msg });
    }

    if (msg?.key) {
        await sock.sendMessage(from, {
            react: { text: '⏳', key: msg.key }
        }).catch(() => {});
    }

    // 1. Utamakan AI Lokal Standalone (Ollama di VPS, tanpa API key)
    try {
        const { reply, model } = await askLocalAI({
            chatId: from,
            prompt: userMessage,
            keepHistory: true
        });

        await sock.sendMessage(from, {
            text: `╭──🧠 *AI Bot (${model})* ──⬣\n│ ${reply}\n╰⬣`
        }, { quoted: msg });

        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        }).catch(() => {});
        return;
    } catch (localErr) {
        console.warn('⚠️ Ollama lokal tidak tersedia:', localErr.message);

        // 2. Fallback opsional ke OpenRouter HANYA jika OPENROUTER_API_KEY diisi
        const apiKey = process.env.OPENROUTER_API_KEY;
        if (apiKey) {
            try {
                const response = await axios.post(
                    'https://openrouter.ai/api/v1/chat/completions',
                    {
                        model: 'deepseek/deepseek-chat',
                        messages: [
                            {
                                role: 'system',
                                content: 'Kamu adalah AI yang selalu menjawab dalam Bahasa Indonesia dengan jelas, sopan, dan mudah dipahami.'
                            },
                            { role: 'user', content: userMessage }
                        ],
                        max_tokens: 350
                    },
                    {
                        headers: {
                            Authorization: `Bearer ${apiKey}`,
                            'Content-Type': 'application/json'
                        },
                        timeout: 30_000
                    }
                );
                const aiResponse = response.data?.choices?.[0]?.message?.content?.trim();
                if (aiResponse) {
                    await sock.sendMessage(from, {
                        text: `╭──🧠 *AI Bot* ──⬣\n│ ${aiResponse}\n╰⬣`
                    }, { quoted: msg });
                    return;
                }
            } catch (err) {
                console.error('OpenRouter fallback error:', err.response?.data || err.message);
            }
        }

        await sock.sendMessage(from, {
            react: { text: '❌', key: msg.key }
        }).catch(() => {});
        await sock.sendMessage(from, {
            text: `╭──🚫 *AI LOKAL BELUM SIAP* ──⬣\n│ ${localErr.message}\n╰⬣`.trim()
        }, { quoted: msg });
    }
}

// ─── 🖼️ Pencarian Gambar Tanpa API Key: .gam / !gam ─────────────────────────
export async function gambarCommand({ sock, msg, from, text }) {
    await sock.sendMessage(from, {
        react: { text: '⏳', key: msg.key }
    }).catch(() => {});

    const query = String(text || '').replace(/^[!.\/]gam\b/i, '').trim();
    if (!query) {
        return sock.sendMessage(from, {
            text: `
╭──🖼️ *FORMAT GAMBAR* ──⬣
│ ❗ Masukkan kata kunci pencarian.
│ 📌 Contoh: *.gam kucing lucu*
╰⬣`.trim()
        }, { quoted: msg });
    }

    const userDB = JSON.parse(fs.readFileSync('./database/user.json', 'utf-8'));
    const rawId = getSenderRawId(msg);
    const userKey = resolveToMainId(rawId);
    const user = userDB?.[String(userKey)] ?? null;

    if (!user) {
        return sock.sendMessage(from, {
            text: `
╭──🖼️ *GAMBAR* ──⬣
│ 🚫 Kamu belum terdaftar.
│ ✅ Gunakan *!daftar* untuk mendaftar!
╰⬣`.trim()
        }, { quoted: msg });
    }

    if (typeof user.Vidlimit !== 'number') user.Vidlimit = 0;

    if (user.Vidlimit <= 0) {
        return sock.sendMessage(from, {
            text: `
╭──🖼️ *GAMBAR* ──⬣
│ 🚫 Limit unduhan gambar kamu habis.
│ 🎁 Gunakan *!lmclaim* untuk klaim limit harian.
╰⬣`.trim()
        }, { quoted: msg });
    }

    try {
        let images = await searchImagesKeyless(query, 15);

        // Jika hasil kosong & Ollama aktif, coba terjemahkan kata kunci ke Bahasa Inggris lalu cari ulang
        if (images.length === 0) {
            try {
                const { reply: engQuery } = await askLocalAI({
                    prompt: `Translate this image search query to short English keywords only (max 3 words, no quotes, no explanation): ${query}`,
                    system: 'Output only the English search keywords.',
                    maxTokens: 20,
                    temperature: 0.1,
                    keepHistory: false,
                    timeoutMs: 15_000
                });
                const cleanEng = String(engQuery || '').replace(/["'.\n]/g, '').trim();
                if (cleanEng && cleanEng.toLowerCase() !== query.toLowerCase()) {
                    images = await searchImagesKeyless(cleanEng, 15);
                }
            } catch {}
        }

        // Fallback opsional ke Serper hanya jika SERPER_API_KEY diisi
        if (images.length === 0 && process.env.SERPER_API_KEY) {
            try {
                const response = await axios.post('https://google.serper.dev/images', { q: query }, {
                    headers: {
                        'X-API-KEY': process.env.SERPER_API_KEY,
                        'Content-Type': 'application/json'
                    },
                    timeout: 15_000
                });
                images = response.data?.images || [];
            } catch (serperErr) {
                console.warn('⚠️ Serper fallback gagal:', serperErr.message);
            }
        }

        if (images.length === 0) {
            return sock.sendMessage(from, {
                text: `
╭─ ❌ *GAMBAR TIDAK DITEMUKAN* ─⬣
│ 🔍 Tidak ada hasil untuk *${query}*
╰⬣`.trim()
            }, { quoted: msg });
        }

        images = images.filter(img =>
            img.imageUrl &&
            img.imageUrl.startsWith('http') &&
            !imageUrlBlacklist.includes(img.imageUrl) &&
            !isInstagramUrl(img.imageUrl) &&
            !isInstagramUrl(img.source || '')
        );

        const key = `${from}-${query.toLowerCase()}`;
        usedImagesMap[key] = usedImagesMap[key] || [];
        const unusedImages = images.filter(img => !usedImagesMap[key].includes(img.imageUrl));

        if (unusedImages.length === 0) {
            usedImagesMap[key] = [];
            saveUsedImages();
            return sock.sendMessage(from, {
                text: `
╭─ ✅ *SEMUA GAMBAR SUDAH DILIHAT* ─⬣
│ 🔁 Semua gambar untuk *${query}* sudah pernah dikirim.
│ 📌 Reset ulang, silakan ketik *.gam ${query}* lagi.
╰⬣`.trim()
            }, { quoted: msg });
        }

        // Coba sampai 4 kandidat bila ada situs gambar yang memblokir download
        const shuffled = [...unusedImages].sort(() => Math.random() - 0.5).slice(0, 4);
        let selectedImage = null;
        let imageBuffer = null;

        for (const candidate of shuffled) {
            try {
                const imageResponse = await axios.get(candidate.imageUrl, {
                    responseType: 'arraybuffer',
                    timeout: 15_000,
                    maxContentLength: 12 * 1024 * 1024,
                    headers: {
                        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
                        'Accept': 'image/*,*/*;q=0.8'
                    }
                });
                const buf = Buffer.from(imageResponse.data);
                if (imageResponse.status === 200 && buf.length > 1000) {
                    selectedImage = candidate;
                    imageBuffer = buf;
                    break;
                }
            } catch {
                imageUrlBlacklist.push(candidate.imageUrl);
                saveBlacklist();
            }
        }

        if (!imageBuffer || !selectedImage) {
            return sock.sendMessage(from, {
                text: `
╭─❌ *GAGAL MENGAMBIL GAMBAR* ─⬣
│ ⚠️ Gambar diblokir atau gagal diakses. Coba kata kunci lain.
╰⬣`.trim()
            }, { quoted: msg });
        }

        usedImagesMap[key].push(selectedImage.imageUrl);
        saveUsedImages();

        const mimeType = mime.lookup(selectedImage.imageUrl) || 'image/jpeg';

        await sock.sendMessage(from, {
            image: imageBuffer,
            mimetype: mimeType,
            caption: `╭──📸 *Gambar:* ─⬣\n│ ${query}\n│🌐 Sumber: ${selectedImage.source}\n╰⬣`
        }, { quoted: msg });

        user.Vidlimit -= 1;
        userDB[userKey] = user;
        fs.writeFileSync('./database/user.json', JSON.stringify(userDB, null, 2));

        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        }).catch(() => {});
    } catch (err) {
        console.error('❌ Error gambarCommand:', err.response?.data || err.message);
        return sock.sendMessage(from, {
            text: `
╭──❌ *ERROR GAMBAR* ──⬣
│ 🚫 Terjadi kesalahan saat mengambil gambar.
╰⬣`.trim()
        }, { quoted: msg });
    }
}

// ─── 🌦️ Cuaca Tanpa API Key (Open-Meteo): !cuaca / .cuaca ────────────────────────
export async function cuacaCommand({ sock, msg, from, text }) {
    const query = String(text || '').replace(/^[!.\/]cuaca\b/i, '').trim();
    if (!query) {
        return sock.sendMessage(from, {
            text: `
╭──🌦️ *FORMAT CUACA* ──⬣
│ ❗ Masukkan nama kota!
│ 📌 Contoh: *.cuaca Bandung*
╰⬣`.trim()
        }, { quoted: msg });
    }

    try {
        const w = await fetchWeatherKeyless(query);
        const pesan = `
╭──🌤 CUACA SAAT INI ──⬣
│ 📍 Lokasi      : ${w.location}
│ 📋 Cuaca       : ${w.description}
│ 🌡 Suhu        : ${w.temperature}°C
│ 💧 Kelembapan  : ${w.humidity}%
│ 💨 Angin       : ${w.windSpeed} km/j
╰⬣`.trim();

        await sock.sendMessage(from, { text: pesan }, { quoted: msg });
    } catch (err) {
        console.error('Cuaca error:', err.message);
        await sock.sendMessage(from, {
            text: `
╭──❌ *CUACA GAGAL* ──⬣
│ 🚫 Kota tidak ditemukan atau layanan cuaca sedang gangguan.
╰⬣`.trim()
        }, { quoted: msg });
    }
}

// ─── 🎬 Pencarian Video Tanpa API Key (yt-search): !vid / .vid ────────────────────────
export async function vidCommand({ sock, msg, from, text }) {
    await sock.sendMessage(from, {
        react: { text: '⏳', key: msg.key }
    }).catch(() => {});

    const query = String(text || '').replace(/^[!.\/]vid\b/i, '').trim();
    if (!query) {
        return sock.sendMessage(from, {
            text: `
╭── 🎬 *FORMAT VIDEO* ─⬣
│ ❗ Masukkan kata kunci atau link video.
│ 📌 Contoh: *.vid ikan tomat*
╰⬣`.trim()
        }, { quoted: msg });
    }

    const userDB = JSON.parse(fs.readFileSync('./database/user.json', 'utf-8'));
    const rawId = getSenderRawId(msg);
    const userKey = resolveToMainId(rawId);
    const user = userDB?.[String(userKey)] ?? null;

    if (!user) {
        return sock.sendMessage(from, {
            text: `╭──🎬 VIDEO ──⬣
│ 🚫 Kamu belum terdaftar.
│ ✅ Gunakan *!daftar* untuk mendaftar!
╰⬣`
        }, { quoted: msg });
    }

    if (typeof user.Vidlimit !== 'number') user.Vidlimit = 0;

    if (user.Vidlimit <= 0) {
        return sock.sendMessage(from, {
            text: `╭──🎬 VIDEO ──⬣
│ 🚫 Limit unduhan video kamu habis.
│ 🎁 Gunakan *!lmclaim* untuk klaim limit harian.
╰⬣`
        }, { quoted: msg });
    }

    try {
        let videoUrl = /^https?:\/\//i.test(query) ? query : null;
        if (!videoUrl) {
            const ytRes = await yts(query);
            videoUrl = ytRes?.videos?.[0]?.url || null;
        }

        if (!videoUrl) {
            return sock.sendMessage(from, {
                text: `
╭─❌ *VIDEO TIDAK DITEMUKAN* ─⬣
│ 🔍 Tidak ada hasil untuk *${query}*
╰⬣`.trim()
            }, { quoted: msg });
        }

        const { stdout, stderr } = await runPython('moduls/downloader_vid.py', [videoUrl]);
        const combinedOutput = `${stdout}\n${stderr}`;
        const match = combinedOutput.match(/\[VIDDONE\](.*?\.mp4)/);
        const filePath = match ? match[1].replace(/\\\\/g, '\\').trim() : null;

        if (!filePath || !fs.existsSync(filePath)) {
            return sock.sendMessage(from, {
                text: `
╭─❌ *GAGAL UNDUH VIDEO* ─⬣
│ 🚫 Gagal mengunduh video. Link: ${videoUrl}
╰⬣`.trim()
            }, { quoted: msg });
        }

        await sock.sendMessage(from, {
            video: { url: filePath },
            caption: `╭──🎥 *Video:* ─⬣\n│ ${query}\n│🌐 ${videoUrl}\n╰⬣`
        }, { quoted: msg });

        fs.unlinkSync(filePath);
        user.Vidlimit -= 1;
        userDB[userKey] = user;
        fs.writeFileSync('./database/user.json', JSON.stringify(userDB, null, 2));

        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        }).catch(() => {});
    } catch (err) {
        console.error('❌ Error di !vid:', err);
        return sock.sendMessage(from, {
            text: `
╭─❌ *KESALAHAN* ─⬣
│ 🚫 Terjadi error saat proses pencarian atau download.
│ 💡 ${err.message}
╰⬣`.trim()
        }, { quoted: msg });
    }
}
