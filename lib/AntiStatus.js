import { areJidsSameUser, extractMessageContent } from '@whiskeysockets/baileys'

// cache pelanggaran
const statusViolations = {}

// cache izin status ("izin min") dari status@broadcast / groupStatus (TTL 10 menit)
const PERMISSION_TTL_MS = 10 * 60 * 1000
const PERMISSION_CACHE_MAX = 200
const statusPermissionCache = new Map()

const PERMISSION_REGEX = /\bizin\s+min\b/i

const WRAPPER_KEYS = [
    'ephemeralMessage',
    'viewOnceMessage',
    'viewOnceMessageV2',
    'viewOnceMessageV2Extension',
    'documentWithCaptionMessage',
    'editedMessage'
]

function cleanId(jid = '') {
    return String(jid || '')
        .replace(/@s\.whatsapp\.net$/i, '')
        .replace(/@lid$/i, '')
        .replace(/:\d+$/, '')
        .replace(/[^0-9]/g, '')
}

function prunePermissionCache(now = Date.now()) {
    for (const [k, ts] of statusPermissionCache) {
        if (now - ts > PERMISSION_TTL_MS) {
            statusPermissionCache.delete(k)
        }
    }
    while (statusPermissionCache.size > PERMISSION_CACHE_MAX) {
        const oldest = statusPermissionCache.keys().next().value
        if (oldest === undefined) break
        statusPermissionCache.delete(oldest)
    }
}

function extractAllText(root) {
    const parts = []
    const seen = new WeakSet()

    function walk(node, depth) {
        if (!node || typeof node !== 'object' || depth > 8) return
        if (seen.has(node)) return
        seen.add(node)

        for (const [key, val] of Object.entries(node)) {
            if (typeof val === 'string') {
                if (['conversation', 'text', 'caption', 'contentText', 'hydratedContentText', 'title', 'description'].includes(key)) {
                    parts.push(val)
                }
            } else if (val && typeof val === 'object' && !ArrayBuffer.isView(val) && !Buffer.isBuffer(val)) {
                walk(val, depth + 1)
            }
        }
    }

    walk(root, 0)
    return parts.join(' ')
}

function detectGroupStatusMention(msg) {
    if (!msg) return false
    if (msg.isGroupStatus === true) return true

    // Walk nested wrapper messages without losing outer protocol wrappers
    let cursor = msg.message
    let depth = 0
    while (cursor && typeof cursor === 'object' && depth < 6) {
        if (cursor.groupStatusMentionMessage) return true
        if (cursor.groupStatusMessage) return true
        if (cursor.groupStatusMessageV2) return true

        const proto = cursor.protocolMessage
        if (proto && (proto.type === 25 || proto.type === 'STATUS_MENTION_MESSAGE')) {
            return true
        }

        // Check contextInfo across standard media/text message types
        for (const val of Object.values(cursor)) {
            const ctx = val && typeof val === 'object' ? val.contextInfo : null
            if (ctx && (ctx.groupStatusMentionMessage || ctx.isGroupStatus === true)) {
                return true
            }
        }

        let next = null
        for (const key of WRAPPER_KEYS) {
            if (cursor[key]?.message) {
                next = cursor[key].message
                break
            }
        }
        cursor = next
        depth++
    }

    const extracted = extractMessageContent(msg.message)
    if (extracted?.groupStatusMentionMessage || extracted?.groupStatusMessage || extracted?.groupStatusMessageV2) {
        return true
    }

    return false
}

/**
 * Catat izin "izin min" ketika status@broadcast atau status mention masuk,
 * karena notifikasi groupStatusMentionMessage di grup sering tidak menyertakan caption status.
 */
export function rememberStatusPermission(msg) {
    if (!msg?.message) return
    const remoteJid = msg.key?.remoteJid || ''
    // Only cache separate status@broadcast captions (inline group mentions are checked directly)
    if (remoteJid !== 'status@broadcast') return

    const allText = extractAllText(msg.message)
    if (!PERMISSION_REGEX.test(allText)) return

    const now = Date.now()
    const keys = [
        cleanId(msg.key?.participant),
        cleanId(msg.key?.participantAlt)
    ].filter(Boolean)

    if (msg.key?.id) {
        statusPermissionCache.set(`id:${msg.key.id}`, now)
    }
    for (const k of keys) {
        statusPermissionCache.set(`u:${k}`, now)
    }
    prunePermissionCache(now)
}

function hasStatusPermission(msg, senderTargets = [], metadata = null) {
    const inlineText = extractAllText(msg.message)
    if (PERMISSION_REGEX.test(inlineText)) return true

    const now = Date.now()
    prunePermissionCache(now)

    if (msg.key?.id) {
        const key = `id:${msg.key.id}`
        const ts = statusPermissionCache.get(key)
        if (ts && now - ts <= PERMISSION_TTL_MS) {
            statusPermissionCache.delete(key)
            return true
        }
    }

    const candidates = new Set()
    for (const t of senderTargets) {
        const cid = cleanId(t)
        if (cid) candidates.add(cid)
    }

    if (metadata?.participants) {
        for (const p of metadata.participants) {
            const pIds = [p.id, p.lid, p.phoneNumber].filter(Boolean)
            const matched = senderTargets.filter(Boolean).some(t => pIds.some(pid => areJidsSameUser(pid, t)))
            if (matched) {
                for (const pid of pIds) {
                    const cid = cleanId(pid)
                    if (cid) candidates.add(cid)
                }
            }
        }
    }

    for (const cid of candidates) {
        const key = `u:${cid}`
        const ts = statusPermissionCache.get(key)
        if (ts && now - ts <= PERMISSION_TTL_MS) {
            for (const c of candidates) statusPermissionCache.delete(`u:${c}`)
            return true
        }
    }

    return false
}

export default async function antiStatusMention({ sock, msg, groupConfig }) {
    try {
        if (!msg?.message) return

        // Always cache "izin min" permissions when status messages pass through
        rememberStatusPermission(msg)

        const from = msg.key?.remoteJid
        if (!from || !from.endsWith('@g.us')) return

        if (!groupConfig?.[from]?.antistatus) return

        const isStatusMention = detectGroupStatusMention(msg)
        if (!isStatusMention) return

        const sender = msg.key.participant || msg.key.remoteJid
        const senderAlt = msg.key.participantAlt
        const botJid = sock.user?.id
        const botLid = sock.user?.lid

        // Ambil metadata grup dengan batas waktu 4.5 detik agar tidak memblokir antrean pesan
        let metadata = null
        try {
            metadata = await Promise.race([
                sock.groupMetadata(from),
                new Promise((_, reject) => setTimeout(() => reject(new Error('groupMetadata timeout')), 4500))
            ])
        } catch (err) {
            console.error('❌ AntiStatus gagal ambil metadata grup:', err.message)
        }

        const matchParticipant = (p, targets) => {
            const pIds = [p.id, p.lid, p.phoneNumber].filter(Boolean)
            return targets.filter(Boolean).some(t => pIds.some(pid => areJidsSameUser(pid, t)))
        }

        const isSenderAdmin = metadata?.participants?.some(p =>
            p.admin && matchParticipant(p, [sender, senderAlt])
        )

        // ADMIN BEBAS
        if (isSenderAdmin) return

        // IZIN MIN: Jika status memuat keterangan "izin min", jangan dihapus & jangan dihitung pelanggaran
        if (hasStatusPermission(msg, [sender, senderAlt], metadata)) {
            console.log(`✅ AntiStatus mengizinkan tag status dari ${sender} di ${from} (izin min)`)
            await sock.sendMessage(from, {
                react: { text: '✅', key: msg.key }
            }).catch(() => {})
            return
        }

        const isBotAdmin = metadata?.participants?.some(p =>
            p.admin && matchParticipant(p, [botJid, botLid])
        )

        if (metadata && !isBotAdmin) {
            console.log(`⚠️ AntiStatus: bot bukan admin di ${from}, tidak dapat menghapus pesan.`)
            return
        }

        // Hapus pesan tag status grup (gunakan key lengkap agar berhasil di grup @lid maupun @s.whatsapp.net)
        const deleteKey = {
            remoteJid: from,
            fromMe: Boolean(msg.key.fromMe),
            id: msg.key.id,
            participant: msg.key.participant
        }

        await sock.sendMessage(from, { delete: deleteKey })
        console.log(`🗑️ AntiStatus menghapus tag status dari ${sender} di ${from}`)

        const senderDisplay = String(sender).split('@')[0].split(':')[0]

        // Counter pelanggaran
        const violationKey = senderDisplay
        if (!statusViolations[from]) statusViolations[from] = {}
        if (!statusViolations[from][violationKey]) statusViolations[from][violationKey] = 0

        statusViolations[from][violationKey]++
        const count = statusViolations[from][violationKey]

        // Kick jika >= 5
        if (count >= 5) {
            await sock.sendMessage(from, {
                text: `🚫 *Anti-Status Grup*\n> @${senderDisplay} dikeluarkan karena pelanggaran tag status mencapai *${count}x*.`,
                mentions: [sender]
            })

            await sock.groupParticipantsUpdate(from, [sender], 'remove')
            delete statusViolations[from][violationKey]
            return
        }

        await sock.sendMessage(from, {
            text: `⚠️ *Peringatan Anti-Status*\n> Hai @${senderDisplay}, mohon tidak menandai grup di status WhatsApp ya. Pesan dihapus otomatis.\n> Pelanggaran · *${count}/5*\n\n> _Tambahkan \`izin min\` di status agar tidak terhapus. Ke-5x akan dikeluarkan._`,
            mentions: [sender]
        })
    } catch (err) {
        console.log('AntiStatus Error:', err?.message || err)
    }
}