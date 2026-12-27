import { areJidsSameUser, extractMessageContent } from '@whiskeysockets/baileys'

// cache pelanggaran
const statusViolations = {}

const WRAPPER_KEYS = [
    'ephemeralMessage',
    'viewOnceMessage',
    'viewOnceMessageV2',
    'viewOnceMessageV2Extension',
    'documentWithCaptionMessage',
    'editedMessage'
]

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

export default async function antiStatusMention({ sock, msg, groupConfig }) {
    try {
        if (!msg?.message) return

        const from = msg.key?.remoteJid
        if (!from || !from.endsWith('@g.us')) return

        if (!groupConfig?.[from]?.antistatus) return

        const isStatusMention = detectGroupStatusMention(msg)
        if (!isStatusMention) return

        const sender = msg.key.participant || msg.key.remoteJid
        const senderAlt = msg.key.participantAlt
        const botJid = sock.user?.id
        const botLid = sock.user?.lid

        // Ambil metadata grup
        let metadata = null
        try {
            metadata = await sock.groupMetadata(from)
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
                text:
`┏━━━〔 🚫 ANTISTATUS SYSTEM 〕━━━⬣
┃
┃ 👤 @${senderDisplay}
┃
┃ ❌ Pelanggaran tag status
┃ mencapai *${count}x*
┃
┃ ⛔ User dikeluarkan
┃ dari grup
┃
┗━━━━━━━━━━━━━━━━⬣`,
                mentions: [sender]
            })

            await sock.groupParticipantsUpdate(from, [sender], 'remove')
            delete statusViolations[from][violationKey]
            return
        }

        await sock.sendMessage(from, {
            text:
`┏━━━〔 🚫 ANTI STATUS TAG 〕━━━⬣
┃
┃ ⚠️ Peringatan untuk
┃ 👤 @${senderDisplay}
┃
┃ Dilarang menandai grup
┃ di status WhatsApp.
┃ Pesan telah dihapus otomatis.
┃
┃ 📊 Pelanggaran : *${count}/5*
┃
┃ Jika mencapai 5x
┃ akan dikeluarkan dari grup.
┃
┗━━━━━━━━━━━━━━━━⬣`,
            mentions: [sender]
        })
    } catch (err) {
        console.log('AntiStatus Error:', err?.message || err)
    }
}