import { areJidsSameUser, downloadMediaMessage, extractMessageContent } from '@whiskeysockets/baileys'
import { getGroupConfig } from '../moduls/config.js'

const MAX_CACHED_MESSAGES = 800
const MAX_SINGLE_MEDIA_BYTES = 8 * 1024 * 1024
const MAX_TOTAL_MEDIA_BYTES = 30 * 1024 * 1024
const CACHE_TTL_MS = 45 * 60 * 1000

const messageCache = new Map() // key: `${remoteJid}:${msgId}` -> entry
let totalMediaBytes = 0

function cleanDisplayId(jid = '') {
    return String(jid || '').split('@')[0].split(':')[0]
}

function makeCacheKey(remoteJid, msgId) {
    return `${remoteJid}:${msgId}`
}

function deleteCacheEntry(key) {
    const existing = messageCache.get(key)
    if (!existing) return
    if (existing.mediaBuffer?.length) {
        totalMediaBytes = Math.max(0, totalMediaBytes - existing.mediaBuffer.length)
    }
    messageCache.delete(key)
}

function pruneMessageCache(now = Date.now()) {
    for (const [key, entry] of messageCache.entries()) {
        if (entry.expiresAt <= now) deleteCacheEntry(key)
    }
    while (messageCache.size > MAX_CACHED_MESSAGES) {
        const oldestKey = messageCache.keys().next().value
        if (!oldestKey) break
        deleteCacheEntry(oldestKey)
    }
    while (totalMediaBytes > MAX_TOTAL_MEDIA_BYTES && messageCache.size > 0) {
        const oldestKey = messageCache.keys().next().value
        if (!oldestKey) break
        deleteCacheEntry(oldestKey)
    }
}

function unwrapContentDeep(rawMessage) {
    if (!rawMessage || typeof rawMessage !== 'object') return null
    let current = extractMessageContent(rawMessage) || rawMessage
    const wrappers = [
        'ephemeralMessage',
        'viewOnceMessage',
        'viewOnceMessageV2',
        'viewOnceMessageV2Extension',
        'documentWithCaptionMessage',
        'editedMessage'
    ]
    for (let depth = 0; depth < 6 && current && typeof current === 'object'; depth++) {
        let next = null
        if (current.protocolMessage?.editedMessage) {
            next = current.protocolMessage.editedMessage
        } else {
            for (const w of wrappers) {
                if (current[w]?.message && typeof current[w].message === 'object') {
                    next = current[w].message
                    break
                }
            }
        }
        if (!next) break
        current = extractMessageContent(next) || next
    }
    return current
}

function extractTextFromContent(content) {
    if (!content) return ''
    return String(
        content.conversation ||
        content.extendedTextMessage?.text ||
        content.imageMessage?.caption ||
        content.videoMessage?.caption ||
        content.documentMessage?.caption ||
        ''
    ).trim()
}

function detectMediaPayload(content) {
    if (!content) return null
    if (content.imageMessage) return { type: 'image', obj: content.imageMessage, mimetype: content.imageMessage.mimetype || 'image/jpeg' }
    if (content.videoMessage) return { type: 'video', obj: content.videoMessage, mimetype: content.videoMessage.mimetype || 'video/mp4' }
    if (content.stickerMessage) return { type: 'sticker', obj: content.stickerMessage, mimetype: content.stickerMessage.mimetype || 'image/webp' }
    if (content.audioMessage) return { type: 'audio', obj: content.audioMessage, mimetype: content.audioMessage.mimetype || 'audio/ogg; codecs=opus', ptt: Boolean(content.audioMessage.ptt) }
    if (content.documentMessage) return { type: 'document', obj: content.documentMessage, mimetype: content.documentMessage.mimetype || 'application/octet-stream', fileName: content.documentMessage.fileName || 'file' }
    return null
}

function isRevokeProtocolMessage(msg) {
    const raw = msg?.message
    const pm = raw?.protocolMessage || raw?.ephemeralMessage?.message?.protocolMessage
    if (!pm) return null
    // Baileys ProtocolMessage.Type.REVOKE === 0
    if (pm.type === 0 || pm.type === 'REVOKE') {
        if (pm.key?.id) return pm.key
    }
    return null
}

/**
 * Simpan pesan grup sementara (hanya untuk grup dengan antidelete aktif!)
 */
export async function cacheMessageForAntiDelete(sock, msg) {
    try {
        const remoteJid = msg?.key?.remoteJid || ''
        if (!remoteJid.endsWith('@g.us')) return
        if (msg?.key?.fromMe) return
        if (getGroupConfig()[remoteJid]?.antidelete !== true) return

        const msgId = msg?.key?.id
        if (!msgId || !msg?.message) return
        if (isRevokeProtocolMessage(msg)) return

        const senderJid = msg.key?.participant || msg.participant || remoteJid
        const isSelfBot = (sock?.user?.id && areJidsSameUser(senderJid, sock.user.id))
            || (sock?.user?.lid && areJidsSameUser(senderJid, sock.user.lid))
        if (isSelfBot) return

        const content = unwrapContentDeep(msg.message)
        if (!content) return

        const text = extractTextFromContent(content)
        const media = detectMediaPayload(content)
        if (!text && !media) return

        let mediaBuffer = null
        if (media) {
            const declaredLen = Number(media.obj?.fileLength || 0)
            if (!declaredLen || declaredLen <= MAX_SINGLE_MEDIA_BYTES) {
                try {
                    const dl = await downloadMediaMessage(
                        { key: msg.key, message: { [`${media.type}Message`]: media.obj } },
                        'buffer',
                        {},
                        { logger: sock?.logger }
                    )
                    if (dl && dl.length > 0 && dl.length <= MAX_SINGLE_MEDIA_BYTES) {
                        mediaBuffer = dl
                    }
                } catch {}
            }
        }

        const key = makeCacheKey(remoteJid, msgId)
        deleteCacheEntry(key)

        const now = Date.now()
        messageCache.set(key, {
            remoteJid,
            msgId,
            senderJid,
            pushName: msg.pushName || '',
            text,
            mediaType: media?.type || '',
            mimetype: media?.mimetype || '',
            fileName: media?.fileName || '',
            ptt: Boolean(media?.ptt),
            mediaBuffer,
            createdAt: now,
            expiresAt: now + CACHE_TTL_MS
        })
        if (mediaBuffer?.length) {
            totalMediaBytes += mediaBuffer.length
        }
        pruneMessageCache(now)
    } catch {}
}

/**
 * Tangani event pesan ditarik/dihapus (REVOKE) jika antidelete grup aktif.
 * Mengembalikan true jika pesan berhasil ditangani.
 */
export async function handlePossibleRevokeMessage(sock, msg) {
    try {
        const remoteJid = msg?.key?.remoteJid || ''
        if (!remoteJid.endsWith('@g.us')) return false
        const targetKey = isRevokeProtocolMessage(msg)
        if (!targetKey) return false
        if (getGroupConfig()[remoteJid]?.antidelete !== true) return false

        const key = makeCacheKey(remoteJid, targetKey.id)
        const cached = messageCache.get(key)
        if (!cached) return false
        deleteCacheEntry(key)

        const senderJid = cached.senderJid || targetKey.participant || ''
        const senderTag = senderJid ? `@${cleanDisplayId(senderJid)}` : 'Pengguna'
        const mentions = senderJid ? [senderJid] : []

        const headerLines = [
            '♻️ *Anti-Delete — Pesan Ditarik*',
            `> Pengirim: ${senderTag}`
        ]

        if (cached.mediaBuffer && cached.mediaType === 'image') {
            if (cached.text) headerLines.push(`> Caption: ${cached.text}`)
            await sock.sendMessage(remoteJid, {
                image: cached.mediaBuffer,
                caption: headerLines.join('\n'),
                mentions
            })
            return true
        }
        if (cached.mediaBuffer && cached.mediaType === 'video') {
            if (cached.text) headerLines.push(`> Caption: ${cached.text}`)
            await sock.sendMessage(remoteJid, {
                video: cached.mediaBuffer,
                caption: headerLines.join('\n'),
                mentions
            })
            return true
        }
        if (cached.mediaBuffer && cached.mediaType === 'sticker') {
            await sock.sendMessage(remoteJid, {
                text: [...headerLines, '> Jenis: *Stiker*'].join('\n'),
                mentions
            })
            await sock.sendMessage(remoteJid, { sticker: cached.mediaBuffer })
            return true
        }
        if (cached.mediaBuffer && cached.mediaType === 'audio') {
            await sock.sendMessage(remoteJid, {
                text: [...headerLines, `> Jenis: *${cached.ptt ? 'Pesan Suara (VN)' : 'Audio'}*`].join('\n'),
                mentions
            })
            await sock.sendMessage(remoteJid, {
                audio: cached.mediaBuffer,
                mimetype: cached.mimetype || 'audio/ogg; codecs=opus',
                ptt: cached.ptt
            })
            return true
        }
        if (cached.mediaBuffer && cached.mediaType === 'document') {
            if (cached.text) headerLines.push(`> Caption: ${cached.text}`)
            await sock.sendMessage(remoteJid, {
                document: cached.mediaBuffer,
                mimetype: cached.mimetype || 'application/octet-stream',
                fileName: cached.fileName || 'file-dihapus',
                caption: headerLines.join('\n'),
                mentions
            })
            return true
        }

        if (cached.text) {
            headerLines.push(`> Pesan: ${cached.text}`)
        } else if (cached.mediaType) {
            headerLines.push(`> Media (*${cached.mediaType}*) gagal disimpan ulang.`)
        }
        await sock.sendMessage(remoteJid, {
            text: headerLines.join('\n'),
            mentions
        })
        return true
    } catch {
        return false
    }
}

export function getAntiDeleteCacheStats() {
    pruneMessageCache()
    return {
        entries: messageCache.size,
        mediaBytes: totalMediaBytes
    }
}

function extractViewOnceFromQuoted(quotedRaw) {
    if (!quotedRaw || typeof quotedRaw !== 'object') return null

    const wrapperKeys = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension']
    let candidate = quotedRaw
    let markedViewOnce = false

    for (const wk of wrapperKeys) {
        if (candidate?.[wk]?.message) {
            candidate = candidate[wk].message
            markedViewOnce = true
            break
        }
    }

    const inner = extractMessageContent(candidate) || candidate
    if (inner?.imageMessage && (markedViewOnce || inner.imageMessage.viewOnce)) {
        return { type: 'image', obj: inner.imageMessage }
    }
    if (inner?.videoMessage && (markedViewOnce || inner.videoMessage.viewOnce)) {
        return { type: 'video', obj: inner.videoMessage }
    }
    if (inner?.audioMessage && (markedViewOnce || inner.audioMessage.viewOnce)) {
        return { type: 'audio', obj: inner.audioMessage }
    }
    // Juga izinkan jika wrapper ada tapi properti media langsung di dalamnya
    if (markedViewOnce) {
        if (inner?.imageMessage) return { type: 'image', obj: inner.imageMessage }
        if (inner?.videoMessage) return { type: 'video', obj: inner.videoMessage }
        if (inner?.audioMessage) return { type: 'audio', obj: inner.audioMessage }
    }
    return null
}

/**
 * Perintah .rvo / .viewonce — buka media sekali lihat yang di-reply
 */
export async function readViewOnceCommand({ sock, msg, from }) {
    const content = extractMessageContent(msg?.message) || msg?.message || {}
    const ctx =
        content?.extendedTextMessage?.contextInfo ||
        content?.imageMessage?.contextInfo ||
        content?.videoMessage?.contextInfo ||
        content?.documentMessage?.contextInfo ||
        msg?.message?.extendedTextMessage?.contextInfo ||
        null
    const quotedRaw = ctx?.quotedMessage || null

    if (!quotedRaw) {
        return sock.sendMessage(from, {
            text: [
                '👁️ *Baca Media Sekali Lihat (`.rvo` / `.viewonce`)*',
                '> Balas foto, video, atau pesan suara *sekali lihat* dengan perintah `.rvo`.'
            ].join('\n')
        }, { quoted: msg })
    }

    const vo = extractViewOnceFromQuoted(quotedRaw)
    if (!vo) {
        return sock.sendMessage(from, {
            text: '⚠️ Pesan yang dibalas bukan media *sekali lihat* (view-once).'
        }, { quoted: msg })
    }

    await sock.sendMessage(from, { react: { text: '👁️', key: msg.key } }).catch(() => {})
    try {
        const cleanMedia = { ...vo.obj, viewOnce: false }
        const buffer = await downloadMediaMessage(
            {
                key: { remoteJid: from, id: ctx?.stanzaId, participant: ctx?.participant },
                message: { [`${vo.type}Message`]: cleanMedia }
            },
            'buffer',
            {},
            { logger: sock?.logger }
        )
        if (!buffer || !buffer.length) {
            throw new Error('Media tidak berhasil diunduh')
        }

        const origCaption = String(vo.obj?.caption || '').trim()
        const caption = [
            '👁️ *View-Once Dibuka*',
            ...(origCaption ? [`> Caption: ${origCaption}`] : [])
        ].join('\n')

        if (vo.type === 'image') {
            await sock.sendMessage(from, { image: buffer, caption }, { quoted: msg })
        } else if (vo.type === 'video') {
            await sock.sendMessage(from, { video: buffer, caption }, { quoted: msg })
        } else if (vo.type === 'audio') {
            await sock.sendMessage(from, {
                audio: buffer,
                mimetype: vo.obj?.mimetype || 'audio/ogg; codecs=opus',
                ptt: Boolean(vo.obj?.ptt)
            }, { quoted: msg })
        }
        await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {})
    } catch (err) {
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {})
        await sock.sendMessage(from, {
            text: `⚠️ Gagal membuka media sekali lihat: ${err?.message || 'media mungkin sudah kedaluwarsa'}`
        }, { quoted: msg })
    }
}
