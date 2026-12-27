// commands/q.js (ESM version)
import fs from 'fs';
import path from 'path';
import { downloadMediaMessage, extractMessageContent } from '@whiskeysockets/baileys';

function deepUnwrapMessage(raw) {
    let cur = raw;
    for (let i = 0; i < 6 && cur; i++) {
        const extracted = extractMessageContent(cur);
        if (extracted && extracted !== cur) {
            cur = extracted;
            continue;
        }
        if (cur.viewOnceMessage?.message) {
            cur = cur.viewOnceMessage.message;
        } else if (cur.viewOnceMessageV2?.message) {
            cur = cur.viewOnceMessageV2.message;
        } else if (cur.viewOnceMessageV2Extension?.message) {
            cur = cur.viewOnceMessageV2Extension.message;
        } else if (cur.ephemeralMessage?.message) {
            cur = cur.ephemeralMessage.message;
        } else if (cur.documentWithCaptionMessage?.message) {
            cur = cur.documentWithCaptionMessage.message;
        } else {
            break;
        }
    }
    return cur || null;
}

function getQuotedInfo(msg) {
    const outer = deepUnwrapMessage(msg?.message);
    if (!outer) return { contextInfo: null, quotedRaw: null, quoted: null };

    const contextInfo =
        outer?.extendedTextMessage?.contextInfo ||
        outer?.imageMessage?.contextInfo ||
        outer?.videoMessage?.contextInfo ||
        outer?.audioMessage?.contextInfo ||
        outer?.stickerMessage?.contextInfo ||
        msg?.message?.extendedTextMessage?.contextInfo ||
        null;

    const quotedRaw = contextInfo?.quotedMessage || null;
    const quoted = quotedRaw ? deepUnwrapMessage(quotedRaw) : null;
    return { contextInfo, quotedRaw, quoted };
}

export async function sendMediaBack({ sock, msg }) {
    const from = msg.key.remoteJid;
    let filePath = null;

    try {
        await sock.sendMessage(from, {
            react: { text: '⏳', key: msg.key }
        }).catch(() => {});

        if (!msg || !msg.message) {
            console.warn('❗ msg.message tidak ditemukan!');
            return;
        }

        const { contextInfo, quoted } = getQuotedInfo(msg);

        if (!quoted) {
            await sock.sendMessage(from, {
                react: { text: '⚠️', key: msg.key }
            }).catch(() => {});
            await sock.sendMessage(from, {
                text: `╭──📥 KIRIM ULANG MEDIA ──⬣
│❗ Silakan *reply* ke media View Once
│   (foto, video, atau voice note) yang ingin diambil.
╰⬣`.trim()
            }, { quoted: msg });
            return;
        }

        const mediaType = ['imageMessage', 'videoMessage', 'audioMessage'].find(
            k => Boolean(quoted[k])
        );

        if (!mediaType) {
            await sock.sendMessage(from, {
                react: { text: '⚠️', key: msg.key }
            }).catch(() => {});
            await sock.sendMessage(from, {
                text: `╭──⚠️ BUKAN MEDIA VIEW ONCE ──⬣
│❗ Pesan yang direply bukan foto, video, atau audio *View Once*.
╰⬣`.trim()
            }, { quoted: msg });
            return;
        }

        const mediaContent = quoted[mediaType];
        const quotedMsg = {
            key: {
                remoteJid: from,
                fromMe: false,
                id: contextInfo?.stanzaId || msg.key.id,
                participant: contextInfo?.participant || msg.key.participant
            },
            message: { [mediaType]: mediaContent }
        };

        const buffer = await downloadMediaMessage(
            quotedMsg,
            'buffer',
            {},
            {
                logger: sock.logger,
                reuploadRequest: sock.updateMediaMessage
            }
        );

        if (!buffer || !buffer.length) {
            throw new Error('Buffer media View Once kosong.');
        }

        const tempDir = path.resolve('./tmp');
        if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
        const ext = mediaType === 'imageMessage' ? 'jpg' : (mediaType === 'videoMessage' ? 'mp4' : 'ogg');
        filePath = path.join(tempDir, `vo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${ext}`);
        fs.writeFileSync(filePath, buffer);

        const timestamp = new Date().toLocaleString('id-ID', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            timeZone: 'Asia/Jakarta'
        });

        const label = mediaType === 'imageMessage'
            ? 'Gambar 🖼️'
            : (mediaType === 'videoMessage' ? 'Video 🎞️' : 'Voice Note 🎙️');

        const caption = `╭──🔁 VIEW ONCE REPLAY ──⬣
│📎 Jenis Media : ${label}
│🔄 Status       : Berhasil diambil ulang
│🕒 Timestamp    : ${timestamp}
╰⬣`.trim();

        const mediaBuf = fs.readFileSync(filePath);
        let sendPayload;

        if (mediaType === 'imageMessage') {
            sendPayload = {
                image: mediaBuf,
                mimetype: mediaContent?.mimetype || 'image/jpeg',
                caption
            };
        } else if (mediaType === 'videoMessage') {
            sendPayload = {
                video: mediaBuf,
                mimetype: mediaContent?.mimetype || 'video/mp4',
                caption
            };
        } else {
            sendPayload = {
                audio: mediaBuf,
                mimetype: mediaContent?.mimetype || 'audio/ogg; codecs=opus',
                ptt: Boolean(mediaContent?.ptt)
            };
        }

        await sock.sendMessage(from, sendPayload, { quoted: msg });

        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        }).catch(() => {});
    } catch (err) {
        console.error('❌ Gagal kirim ulang media View Once:', err?.message || err);
        await sock.sendMessage(from, {
            react: { text: '❌', key: msg.key }
        }).catch(() => {});

        await sock.sendMessage(from, {
            text: `╭──🚫 GAGAL MENGIRIM ──⬣
│❌ Terjadi kesalahan saat mengambil ulang media View Once.
│💡 Pastikan media belum kedaluwarsa di server WhatsApp.
╰⬣`.trim()
        }, { quoted: msg });
    } finally {
        if (filePath && fs.existsSync(filePath)) {
            try { fs.unlinkSync(filePath); } catch {}
        }
    }
}
