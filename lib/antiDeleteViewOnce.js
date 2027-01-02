import { areJidsSameUser, downloadMediaMessage, extractMessageContent } from '@whiskeysockets/baileys'
import { getGroupConfig } from '../moduls/config.js'
import { getRememberedPhoneForLid } from './contactCache.js'

const MAX_CACHED_MESSAGES = 800
const MAX_SINGLE_MEDIA_BYTES = 8 * 1024 * 1024
const MAX_TOTAL_MEDIA_BYTES = 30 * 1024 * 1024
const CACHE_TTL_MS = 45 * 60 * 1000

const messageCache = new Map() // key: `${remoteJid}:${msgId}` -> entry
let totalMediaBytes = 0

const MAX_VO_ENTRIES = 200
const MAX_VO_TOTAL_BYTES = 25 * 1024 * 1024
const VO_TTL_MS = 30 * 60 * 1000
const viewOnceCache = new Map() // key: `${remoteJid}:${msgId}` -> entry
const viewOnceById = new Map() // key: `${msgId}` -> entry (fallback untuk LID/PN mismatch)
let totalVoBytes = 0

function isSelfJid(sock, jid = '') {
    if (!jid) return false
    return Boolean(
        (sock?.user?.id && areJidsSameUser(jid, sock.user.id)) ||
        (sock?.user?.lid && areJidsSameUser(jid, sock.user.lid))
    )
}

function isSameChatJid(sock, a = '', b = '') {
    if (!a || !b) return false
    if (a === b) return true
    if (areJidsSameUser(a, b)) return true
    if (!a.endsWith('@g.us') && !b.endsWith('@g.us')) {
        if (isSelfJid(sock, a) && isSelfJid(sock, b)) return true
        const pa = a.endsWith('@lid') ? getRememberedPhoneForLid(a) : a
        const pb = b.endsWith('@lid') ? getRememberedPhoneForLid(b) : b
        if (pa && pb && areJidsSameUser(pa, pb)) return true
    }
    return false
}

function deleteVoEntry(key) {
    const existing = viewOnceCache.get(key)
    if (!existing) return
    if (existing.buffer?.length) totalVoBytes = Math.max(0, totalVoBytes - existing.buffer.length)
    viewOnceCache.delete(key)
    if (existing.msgId && viewOnceById.get(existing.msgId) === existing) {
        viewOnceById.delete(existing.msgId)
    }
}

function pruneViewOnceCache(now = Date.now()) {
    for (const [k, v] of viewOnceCache.entries()) {
        if (v.expiresAt <= now) deleteVoEntry(k)
    }
    while (viewOnceCache.size > MAX_VO_ENTRIES) {
        const oldest = viewOnceCache.keys().next().value
        if (!oldest) break
        deleteVoEntry(oldest)
    }
    while (totalVoBytes > MAX_VO_TOTAL_BYTES && viewOnceCache.size > 0) {
        const oldest = viewOnceCache.keys().next().value
        if (!oldest) break
        deleteVoEntry(oldest)
    }
}

function setVoEntry(remoteJid, msgId, entry) {
    const key = makeCacheKey(remoteJid, msgId)
    deleteVoEntry(key)
    const fullEntry = { ...entry, remoteJid, msgId }
    viewOnceCache.set(key, fullEntry)
    viewOnceById.set(msgId, fullEntry)
    if (fullEntry.buffer?.length) totalVoBytes += fullEntry.buffer.length
    pruneViewOnceCache(entry.expiresAt - VO_TTL_MS)
}

function getVoEntry(sock, remoteJid, msgId) {
    if (!msgId) return null
    pruneViewOnceCache()
    const exact = viewOnceCache.get(makeCacheKey(remoteJid, msgId))
    if (exact) return exact
    const byId = viewOnceById.get(msgId)
    if (byId && isSameChatJid(sock, byId.remoteJid, remoteJid)) return byId
    return null
}

function hasDownloadableMediaInfo(mediaObj) {
    return Boolean(
        mediaObj &&
        typeof mediaObj === 'object' &&
        (mediaObj.url || mediaObj.directPath || mediaObj.thumbnailDirectPath)
    )
}

/**
 * Cache otomatis media sekali lihat (private, self-chat & grup, termasuk fromMe dari perangkat tertaut)
 * saat pesan pertama kali masuk, karena WhatsApp modern menghapus url/directPath/mediaKey di quotedMessage!
 */
export async function cacheViewOnceMessage(sock, msg) {
    try {
        const remoteJid = msg?.key?.remoteJid || ''
        const msgId = msg?.key?.id
        if (!remoteJid || !msgId || !msg?.message) return
        if (remoteJid === 'status@broadcast' || remoteJid.endsWith('@newsletter')) return

        const vo = extractViewOnceFromQuoted(msg.message)
        if (!vo) return

        const now = Date.now()
        const fromMe = Boolean(msg?.key?.fromMe)

        if (!hasDownloadableMediaInfo(vo.obj)) {
            setVoEntry(remoteJid, msgId, {
                status: 'stripped_on_arrival',
                type: vo.type,
                fromMe,
                buffer: null,
                expiresAt: now + VO_TTL_MS
            })
            console.log(`[RVO] Pesan sekali lihat ${msgId} (${vo.type}, fromMe=${fromMe}) diterima TANPA url/directPath dari WhatsApp`)
            return
        }

        const declaredLen = Number(vo.obj?.fileLength || 0)
        if (declaredLen && declaredLen > MAX_SINGLE_MEDIA_BYTES) {
            setVoEntry(remoteJid, msgId, {
                status: 'too_large',
                type: vo.type,
                fromMe,
                buffer: null,
                expiresAt: now + VO_TTL_MS
            })
            return
        }

        const cleanMedia = { ...vo.obj, viewOnce: false }
        let buffer = null
        try {
            buffer = await downloadMediaMessage(
                { key: msg.key, message: { [`${vo.type}Message`]: cleanMedia } },
                'buffer',
                {},
                { logger: sock?.logger, reuploadRequest: sock?.updateMediaMessage }
            )
        } catch (dlErr) {
            setVoEntry(remoteJid, msgId, {
                status: 'download_failed',
                type: vo.type,
                fromMe,
                reason: dlErr?.message || 'gagal mengunduh media',
                buffer: null,
                expiresAt: now + VO_TTL_MS
            })
            console.log(`[RVO] Gagal unduh cache ${msgId} (${vo.type}, fromMe=${fromMe}): ${dlErr?.message || dlErr}`)
            return
        }

        if (!buffer || !buffer.length || buffer.length > MAX_SINGLE_MEDIA_BYTES) return

        setVoEntry(remoteJid, msgId, {
            status: 'cached',
            type: vo.type,
            fromMe,
            buffer,
            mimetype: vo.obj?.mimetype || '',
            ptt: Boolean(vo.obj?.ptt),
            caption: String(vo.obj?.caption || '').trim(),
            expiresAt: now + VO_TTL_MS
        })
        console.log(`[RVO] Cache OK ${msgId} (${vo.type}, fromMe=${fromMe}, ${buffer.length} bytes)`)
    } catch {}
}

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

    const voWrappers = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension']
    const containerWrappers = ['deviceSentMessage', 'ephemeralMessage', 'documentWithCaptionMessage', 'editedMessage']
    let candidate = quotedRaw
    let markedViewOnce = false

    for (let depth = 0; depth < 6 && candidate && typeof candidate === 'object'; depth++) {
        let next = null
        for (const wk of voWrappers) {
            if (candidate?.[wk]?.message && typeof candidate[wk].message === 'object') {
                next = candidate[wk].message
                markedViewOnce = true
                break
            }
        }
        if (!next) {
            for (const cw of containerWrappers) {
                if (candidate?.[cw]?.message && typeof candidate[cw].message === 'object') {
                    next = candidate[cw].message
                    break
                }
            }
        }
        if (!next && candidate?.protocolMessage?.editedMessage && typeof candidate.protocolMessage.editedMessage === 'object') {
            next = candidate.protocolMessage.editedMessage
        }
        if (!next) break
        candidate = next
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
        let buffer = null
        let mediaType = vo.type
        let origCaption = String(vo.obj?.caption || '').trim()
        let mimetype = vo.obj?.mimetype || ''
        let ptt = Boolean(vo.obj?.ptt)

        // 1. Jika quoted payload masih membawa url/directPath, unduh langsung
        if (hasDownloadableMediaInfo(vo.obj)) {
            const cleanMedia = { ...vo.obj, viewOnce: false }
            const dl = await downloadMediaMessage(
                {
                    key: { remoteJid: from, id: ctx?.stanzaId, participant: ctx?.participant },
                    message: { [`${vo.type}Message`]: cleanMedia }
                },
                'buffer',
                {},
                { logger: sock?.logger, reuploadRequest: sock?.updateMediaMessage }
            )
            if (dl && dl.length) buffer = dl
        }

        // 2. Fallback cache saat media sekali lihat pertama masuk (untuk pesan yg di-strip WhatsApp / LID<->PN / self-chat)
        const cachedVo = ctx?.stanzaId ? getVoEntry(sock, from, ctx.stanzaId) : null
        if (!buffer && cachedVo?.buffer?.length) {
            buffer = cachedVo.buffer
            mediaType = cachedVo.type || mediaType
            origCaption = cachedVo.caption || origCaption
            mimetype = cachedVo.mimetype || mimetype
            ptt = Boolean(cachedVo.ptt)
        }

        if (!buffer || !buffer.length) {
            await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {})
            let reasonLine = '> WhatsApp menyembunyikan data media pada balasan pesan ini (mis. dikirim sebelum bot aktif atau dari perangkat lain). Coba kirim ulang pesan sekali lihatnya lalu balas lagi dengan `.rvo`.'
            if (cachedVo?.status === 'stripped_on_arrival') {
                reasonLine = cachedVo.fromMe
                    ? '> WhatsApp tidak mengirim file media sekali lihat yang kamu kirim sendiri dari perangkat lain ke perangkat tertaut (bot). Coba tes kirim pesan sekali lihat *dari nomor lain* ke chat ini atau grup, lalu balas dengan `.rvo`.'
                    : '> WhatsApp mengirim pesan sekali lihat ini tanpa data media (`url`/`directPath`), jadi bot tidak bisa mengunduhnya.'
            } else if (cachedVo?.status === 'too_large') {
                reasonLine = '> Ukuran media sekali lihat melebihi batas cache (8 MB) dan WhatsApp menghapus tautan pada balasan pesan.'
            } else if (cachedVo?.status === 'download_failed') {
                reasonLine = `> Bot sempat melihat pesan ini masuk, tapi gagal mengunduh medianya (${cachedVo.reason || 'media kedaluwarsa'}).`
            }
            return sock.sendMessage(from, {
                text: [
                    '⚠️ *Media sekali lihat tidak bisa diunduh.*',
                    reasonLine
                ].join('\n')
            }, { quoted: msg })
        }

        const caption = [
            '👁️ *View-Once Dibuka*',
            ...(origCaption ? [`> Caption: ${origCaption}`] : [])
        ].join('\n')

        if (mediaType === 'image') {
            await sock.sendMessage(from, { image: buffer, caption }, { quoted: msg })
        } else if (mediaType === 'video') {
            await sock.sendMessage(from, { video: buffer, caption }, { quoted: msg })
        } else if (mediaType === 'audio') {
            await sock.sendMessage(from, {
                audio: buffer,
                mimetype: mimetype || 'audio/ogg; codecs=opus',
                ptt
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
