// commands/q.js (ESM version)
import {
    areJidsSameUser,
    downloadContentFromMessage,
    downloadMediaMessage,
    extractMessageContent
} from '@whiskeysockets/baileys';

const MEDIA_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MEDIA_CACHE_MAX = 200;
const MEDIA_KEYS = ['imageMessage', 'videoMessage', 'ptvMessage', 'audioMessage'];
const VIEW_ONCE_WRAPPERS = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension'];
const HKDF_TYPE_MAP = {
    imageMessage: 'image',
    videoMessage: 'video',
    ptvMessage: 'video',
    audioMessage: 'audio'
};

// Bounded in-memory cache of recent incoming media metadata (no raw buffers stored)
const mediaMessageCache = new Map();
// Ring buffer of recent message shapes (key names/stubType only, no content) to diagnose stripped View Once
const RECENT_SHAPES_MAX = 150;
const recentMessageShapes = new Map();

function recordMessageShape(msg, isViewOnce = false) {
    const id = msg?.key?.id;
    if (!id) return;
    recentMessageShapes.delete(id);
    recentMessageShapes.set(id, {
        hasMessage: Boolean(msg?.message),
        topKeys: msg?.message ? Object.keys(msg.message) : [],
        stubType: msg?.messageStubType ?? null,
        fromMe: Boolean(msg?.key?.fromMe),
        isViewOnce: Boolean(isViewOnce)
    });
    while (recentMessageShapes.size > RECENT_SHAPES_MAX) {
        const oldestKey = recentMessageShapes.keys().next().value;
        if (oldestKey === undefined) break;
        recentMessageShapes.delete(oldestKey);
    }
}

function pruneMediaCache(now = Date.now()) {
    for (const [id, entry] of mediaMessageCache) {
        if (now - entry.savedAt > MEDIA_CACHE_TTL_MS) {
            mediaMessageCache.delete(id);
        }
    }
    while (mediaMessageCache.size > MEDIA_CACHE_MAX) {
        const oldestKey = mediaMessageCache.keys().next().value;
        if (oldestKey === undefined) break;
        mediaMessageCache.delete(oldestKey);
    }
}

function deepUnwrapMessage(raw) {
    let cur = raw;
    let isViewOnce = false;
    for (let i = 0; i < 8 && cur && typeof cur === 'object'; i++) {
        for (const wrap of VIEW_ONCE_WRAPPERS) {
            if (cur[wrap]?.message) {
                isViewOnce = true;
                cur = cur[wrap].message;
                break;
            }
        }
        if (cur.ephemeralMessage?.message) {
            cur = cur.ephemeralMessage.message;
            continue;
        }
        if (cur.documentWithCaptionMessage?.message) {
            cur = cur.documentWithCaptionMessage.message;
            continue;
        }
        if (cur.editedMessage?.message) {
            cur = cur.editedMessage.message;
            continue;
        }
        if (cur.deviceSentMessage?.message) {
            cur = cur.deviceSentMessage.message;
            continue;
        }
        if (cur.associatedChildMessage?.message) {
            cur = cur.associatedChildMessage.message;
            continue;
        }
        const extracted = extractMessageContent(cur);
        if (extracted && extracted !== cur) {
            cur = extracted;
            continue;
        }
        break;
    }
    return { message: cur || null, isViewOnce };
}

function normalizeBytes(val) {
    if (!val) return null;
    if (Buffer.isBuffer(val)) return val.length ? val : null;
    if (val instanceof Uint8Array) return val.length ? Buffer.from(val) : null;
    if (typeof val === 'string') {
        const cleaned = val.replace(/^data:[^;]+;base64,/, '').trim();
        if (!cleaned) return null;
        try {
            const buf = Buffer.from(cleaned, 'base64');
            return buf.length ? buf : null;
        } catch {
            return null;
        }
    }
    if (typeof val === 'object') {
        if (val.type === 'Buffer' && Array.isArray(val.data)) {
            const buf = Buffer.from(val.data);
            return buf.length ? buf : null;
        }
        const numKeys = Object.keys(val).filter(k => /^\d+$/.test(k));
        if (numKeys.length > 0) {
            const maxIdx = Math.max(...numKeys.map(Number));
            const arr = new Uint8Array(maxIdx + 1);
            for (const k of numKeys) {
                arr[Number(k)] = Number(val[k]) & 0xff;
            }
            return Buffer.from(arr);
        }
    }
    return null;
}

function cloneMediaMeta(media) {
    if (!media || typeof media !== 'object') return null;
    const mediaKey = normalizeBytes(media.mediaKey);
    return {
        url: typeof media.url === 'string' && media.url.trim() ? media.url.trim() : undefined,
        directPath: typeof media.directPath === 'string' && media.directPath.trim() ? media.directPath.trim() : undefined,
        mediaKey: mediaKey || undefined,
        fileSha256: normalizeBytes(media.fileSha256) || undefined,
        fileEncSha256: normalizeBytes(media.fileEncSha256) || undefined,
        fileLength: media.fileLength,
        mediaKeyTimestamp: media.mediaKeyTimestamp,
        mimetype: media.mimetype,
        caption: media.caption,
        ptt: Boolean(media.ptt),
        gifPlayback: Boolean(media.gifPlayback),
        seconds: media.seconds,
        width: media.width,
        height: media.height,
        viewOnce: Boolean(media.viewOnce)
    };
}

function hasUsablePointer(meta) {
    return Boolean(meta?.mediaKey && (meta.directPath || meta.url));
}

function findMediaType(unwrapped) {
    if (!unwrapped || typeof unwrapped !== 'object') return null;
    return MEDIA_KEYS.find(k => Boolean(unwrapped[k])) || null;
}

export function rememberViewOnceMessage(msg) {
    if (!msg?.key?.id) return;
    if (!msg?.message) {
        recordMessageShape(msg, false);
        return;
    }
    const { message: unwrapped, isViewOnce } = deepUnwrapMessage(msg.message);
    recordMessageShape(msg, isViewOnce);
    const mediaType = findMediaType(unwrapped);
    if (!mediaType) {
        if (isViewOnce) {
            console.log('[VO-CACHE] skip (no mediaType):', {
                id: msg.key.id,
                keys: Object.keys(msg.message || {}),
                innerKeys: Object.keys(unwrapped || {})
            });
        }
        return;
    }

    const meta = cloneMediaMeta(unwrapped[mediaType]);
    const usable = hasUsablePointer(meta);
    if (isViewOnce || meta?.viewOnce) {
        console.log('[VO-CACHE]', usable ? 'saved:' : 'stripped by WA:', {
            id: msg.key.id,
            mediaType,
            fromMe: Boolean(msg.key.fromMe),
            hasUrl: Boolean(meta?.url),
            hasDirectPath: Boolean(meta?.directPath),
            hasMediaKey: Boolean(meta?.mediaKey)
        });
    }
    if (!usable) return;

    const now = Date.now();
    mediaMessageCache.delete(msg.key.id);
    mediaMessageCache.set(msg.key.id, {
        key: {
            remoteJid: msg.key.remoteJid,
            fromMe: Boolean(msg.key.fromMe),
            id: msg.key.id,
            participant: msg.key.participant || undefined
        },
        mediaType,
        mediaMeta: meta,
        isViewOnce: isViewOnce || meta.viewOnce,
        savedAt: now
    });
    pruneMediaCache(now);
}

function getQuotedInfo(msg) {
    const { message: outer } = deepUnwrapMessage(msg?.message);
    if (!outer) return { contextInfo: null, quoted: null, quotedIsViewOnce: false };

    const contextInfo =
        outer?.extendedTextMessage?.contextInfo ||
        outer?.imageMessage?.contextInfo ||
        outer?.videoMessage?.contextInfo ||
        outer?.ptvMessage?.contextInfo ||
        outer?.audioMessage?.contextInfo ||
        outer?.documentMessage?.contextInfo ||
        outer?.stickerMessage?.contextInfo ||
        msg?.message?.extendedTextMessage?.contextInfo ||
        null;

    const quotedRaw = contextInfo?.quotedMessage || null;
    if (!quotedRaw) return { contextInfo, quoted: null, quotedIsViewOnce: false };

    const { message: quoted, isViewOnce } = deepUnwrapMessage(quotedRaw);
    return { contextInfo, quoted, quotedIsViewOnce: isViewOnce };
}

function resolveFromMe(sock, contextInfo, cachedKey) {
    if (cachedKey && typeof cachedKey.fromMe === 'boolean') return cachedKey.fromMe;
    const participant = contextInfo?.participant;
    if (!participant) return false;
    const meId = sock?.user?.id;
    const meLid = sock?.user?.lid;
    if (meId && areJidsSameUser(participant, meId)) return true;
    if (meLid && areJidsSameUser(participant, meLid)) return true;
    return false;
}

async function streamToBuffer(stream) {
    const chunks = [];
    for await (const chunk of stream) {
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}

function buildSafeLogger(logger) {
    return {
        info: (...args) => { try { logger?.info?.(...args); } catch {} },
        debug: (...args) => { try { logger?.debug?.(...args); } catch {} },
        warn: (...args) => { try { logger?.warn?.(...args); } catch {} },
        error: (...args) => { try { logger?.error?.(...args); } catch {} }
    };
}

function getErrorStatus(err) {
    const code = err?.output?.statusCode ?? err?.status ?? err?.response?.status;
    return typeof code === 'number' ? code : null;
}

async function downloadMediaBuffer({ sock, msgKey, mediaType, mediaMeta }) {
    const dlType = HKDF_TYPE_MAP[mediaType];
    if (!dlType) throw new Error(`Tipe media tidak didukung: ${mediaType}`);
    if (!hasUsablePointer(mediaMeta)) {
        const err = new Error('Data media (mediaKey/url/directPath) tidak tersedia di pesan reply maupun cache bot.');
        err.code = 'MISSING_MEDIA_POINTER';
        throw err;
    }

    const errors = [];

    // 1. Direct download via directPath (works even when `url` is omitted)
    try {
        const stream = await downloadContentFromMessage(
            {
                mediaKey: mediaMeta.mediaKey,
                directPath: mediaMeta.directPath,
                url: mediaMeta.url
            },
            dlType
        );
        const buf = await streamToBuffer(stream);
        if (buf.length > 0) return buf;
    } catch (err) {
        errors.push(err);
    }

    // 2. Fallback: URL-only (in case directPath host differs from the signed URL host)
    if (mediaMeta.directPath && mediaMeta.url) {
        try {
            const stream = await downloadContentFromMessage(
                {
                    mediaKey: mediaMeta.mediaKey,
                    url: mediaMeta.url
                },
                dlType
            );
            const buf = await streamToBuffer(stream);
            if (buf.length > 0) return buf;
        } catch (err) {
            errors.push(err);
        }
    }

    // 3. Fallback: request media re-upload from WhatsApp (handles 403/404/410)
    const msgMediaKey = mediaType === 'ptvMessage' ? 'videoMessage' : mediaType;
    const syntheticMsg = {
        key: msgKey,
        message: {
            [msgMediaKey]: {
                ...mediaMeta,
                mediaKey: mediaMeta.mediaKey
            }
        }
    };

    const lastStatus = getErrorStatus(errors[errors.length - 1]);
    const shouldReupload = typeof sock?.updateMediaMessage === 'function' &&
        (lastStatus === null || [403, 404, 410, 502, 503].includes(lastStatus));

    if (shouldReupload) {
        try {
            const updated = await sock.updateMediaMessage(syntheticMsg);
            const updatedMedia = updated?.message?.[msgMediaKey] || syntheticMsg.message[msgMediaKey];
            const updatedMeta = cloneMediaMeta(updatedMedia);
            if (hasUsablePointer(updatedMeta)) {
                const stream = await downloadContentFromMessage(
                    {
                        mediaKey: updatedMeta.mediaKey,
                        directPath: updatedMeta.directPath,
                        url: updatedMeta.url
                    },
                    dlType
                );
                const buf = await streamToBuffer(stream);
                if (buf.length > 0) return buf;
            }
        } catch (err) {
            errors.push(err);
        }
    }

    // 4. Final fallback: Baileys downloadMediaMessage when URL is present
    if (mediaMeta.url) {
        try {
            const buf = await downloadMediaMessage(
                syntheticMsg,
                'buffer',
                {},
                {
                    logger: buildSafeLogger(sock?.logger),
                    reuploadRequest: typeof sock?.updateMediaMessage === 'function'
                        ? sock.updateMediaMessage
                        : undefined
                }
            );
            if (buf && buf.length > 0) return buf;
        } catch (err) {
            errors.push(err);
        }
    }

    throw errors[errors.length - 1] || new Error('Buffer media kosong.');
}

function mergeMediaMeta(primary, fallback) {
    if (!primary && !fallback) return null;
    if (!primary) return fallback;
    if (!fallback) return primary;
    return {
        ...fallback,
        ...Object.fromEntries(
            Object.entries(primary).filter(([, v]) => v !== undefined && v !== null)
        )
    };
}

export async function sendMediaBack({ sock, msg }) {
    const from = msg.key.remoteJid;
    let diag = {};

    try {
        await sock.sendMessage(from, {
            react: { text: '⏳', key: msg.key }
        }).catch(() => {});

        if (!msg || !msg.message) {
            console.warn('❗ msg.message tidak ditemukan!');
            return;
        }

        const { contextInfo, quoted } = getQuotedInfo(msg);
        const stanzaId = contextInfo?.stanzaId || null;
        const cached = stanzaId ? mediaMessageCache.get(stanzaId) : null;

        if (!quoted && !cached) {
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

        const quotedType = findMediaType(quoted);
        const mediaType = quotedType || cached?.mediaType || null;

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

        const quotedMeta = quotedType ? cloneMediaMeta(quoted[quotedType]) : null;
        // Prefer whichever copy has usable download pointers (cache protects against stripped quotes)
        const mediaMeta = hasUsablePointer(quotedMeta)
            ? mergeMediaMeta(quotedMeta, cached?.mediaMeta)
            : mergeMediaMeta(cached?.mediaMeta, quotedMeta);

        const msgKey = {
            remoteJid: cached?.key?.remoteJid || from,
            fromMe: resolveFromMe(sock, contextInfo, cached?.key),
            id: stanzaId || msg.key.id,
            participant: cached?.key?.participant || contextInfo?.participant || msg.key.participant || undefined
        };

        diag = {
            mediaType,
            stanzaId,
            fromCache: Boolean(cached),
            usedCachePointer: !hasUsablePointer(quotedMeta) && hasUsablePointer(cached?.mediaMeta),
            hasUrl: Boolean(mediaMeta?.url),
            hasDirectPath: Boolean(mediaMeta?.directPath),
            hasMediaKey: Boolean(mediaMeta?.mediaKey),
            fromMe: msgKey.fromMe
        };

        const mediaBuf = await downloadMediaBuffer({ sock, msgKey, mediaType, mediaMeta });

        const timestamp = new Date().toLocaleString('id-ID', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            timeZone: 'Asia/Jakarta'
        });

        const label = mediaType === 'imageMessage'
            ? 'Gambar 🖼️'
            : (mediaType === 'videoMessage' || mediaType === 'ptvMessage' ? 'Video 🎞️' : 'Voice Note 🎙️');

        const caption = `╭──🔁 VIEW ONCE REPLAY ──⬣
│📎 Jenis Media : ${label}
│🔄 Status       : Berhasil diambil ulang
│🕒 Timestamp    : ${timestamp}
╰⬣`.trim();

        let sendPayload;
        if (mediaType === 'imageMessage') {
            sendPayload = {
                image: mediaBuf,
                mimetype: mediaMeta?.mimetype || 'image/jpeg',
                caption
            };
        } else if (mediaType === 'videoMessage' || mediaType === 'ptvMessage') {
            sendPayload = {
                video: mediaBuf,
                mimetype: mediaMeta?.mimetype || 'video/mp4',
                caption,
                ...(mediaMeta?.gifPlayback ? { gifPlayback: true } : {})
            };
        } else {
            sendPayload = {
                audio: mediaBuf,
                mimetype: mediaMeta?.mimetype || 'audio/ogg; codecs=opus',
                ptt: Boolean(mediaMeta?.ptt)
            };
        }

        try {
            await sock.sendMessage(from, sendPayload, { quoted: msg });
        } catch (sendErr) {
            if ((mediaType === 'videoMessage' || mediaType === 'ptvMessage') && sendPayload.mimetype !== 'video/mp4') {
                await sock.sendMessage(from, {
                    video: mediaBuf,
                    mimetype: 'video/mp4',
                    caption
                }, { quoted: msg });
            } else {
                throw sendErr;
            }
        }

        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        }).catch(() => {});
    } catch (err) {
        const status = getErrorStatus(err);
        const originalShape = diag.stanzaId ? (recentMessageShapes.get(diag.stanzaId) || { seen: false }) : null;
        console.error('❌ Gagal kirim ulang media View Once:', {
            message: err?.message || String(err),
            code: err?.code,
            status,
            ...diag,
            originalShape
        });

        await sock.sendMessage(from, {
            react: { text: '❌', key: msg.key }
        }).catch(() => {});

        let hint = '💡 Pastikan media belum kedaluwarsa di server WhatsApp.';
        if (err?.code === 'MISSING_MEDIA_POINTER') {
            hint = '💡 WhatsApp tidak menyertakan kunci media di pesan reply ini. Pastikan bot sedang aktif saat foto/video View Once masuk ke chat.';
        } else if (status === 403 || status === 404 || status === 410) {
            hint = '💡 Media sudah kedaluwarsa atau dihapus dari server WhatsApp (HTTP ' + status + ').';
        }

        await sock.sendMessage(from, {
            text: `╭──🚫 GAGAL MENGIRIM ──⬣
│❌ Terjadi kesalahan saat mengambil ulang media View Once.
│${hint}
╰⬣`.trim()
        }, { quoted: msg });
    }
}
