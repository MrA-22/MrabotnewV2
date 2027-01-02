import sharp from 'sharp'
import fs from 'fs-extra'
import path from 'path'
import util from 'util'
import axios from 'axios'
import twemoji from 'twemoji'
import QRCode from 'qrcode'
import { Sticker } from 'wa-sticker-formatter'
import { execFile } from 'child_process'
import { pipeline } from 'stream/promises'
import { downloadMediaMessage, extractMessageContent, areJidsSameUser } from '@whiskeysockets/baileys'
import { getCachedContactName, resolveMemberDisplayName, resolveSenderRealPhone } from '../lib/contactCache.js'
import { getAllUserData } from '../lib/userDB.js'
import { searchYouTubeTracks } from './downloader.js'
import { downloadAudioSmart } from '../lib/audioDownloader.js'
import {
    extractUrlsFromText,
    inspectUrlSafety,
    formatLinkInspectionReply,
    shortenUrlWithFallback
} from '../lib/steviaLinkGuard.js'
import {
    collectPhotoSourcesForPdf,
    buildPdfFromCollectedItems,
    clearConsumedPdfPhotos,
    startPdfSession,
    cancelPdfSession
} from '../lib/steviaImgToPdf.js'

const execFilePromise = util.promisify(execFile)
const tmpDir = path.resolve('tmp')
await fs.ensureDir(tmpDir)

const emojiFolder = path.resolve('assets/emojis')
const fontSize = 42
const lineHeight = fontSize + 12
/**
 * 🔤 Convert emoji to local SVG if available
 */
export function parseEmojiToSvg(emoji) {
    const codepoints = Array.from(emoji)
        .map(c => c.codePointAt(0).toString(16))
        .join('-')
    const filePath = path.join(emojiFolder, `${codepoints}.svg`)
    if (fs.existsSync(filePath)) {
        return fs.readFileSync(filePath, 'utf-8')
    }
    return `<text x="50%" y="50%" fill="red" dominant-baseline="middle" text-anchor="middle">${emoji}</text>`
}
/**
 * 🧹 Hapus semua file di folder tmp
 */
async function cleanupTmpFolder() {
    try {
        const files = await fs.readdir(tmpDir)

        for (const file of files) {
            const filePath = path.join(tmpDir, file)

            try {
                await fs.unlink(filePath)
            } catch (err) {

                // kalau file masih dipakai, tunggu lalu coba lagi
                if (err.code === 'EBUSY') {
                    await new Promise(r => setTimeout(r, 500))

                    try {
                        await fs.unlink(filePath)
                    } catch (e) {
                        console.log('⚠️ Skip file (still locked):', filePath)
                    }
                } else {
                    console.error('❌ Gagal hapus:', filePath, err)
                }

            }
        }

    } catch (e) {
        console.error('❌ Gagal hapus tmp:', e)
    }
}
/**
 * 📥 Download image/video/sticker message
 */
function getMessageParts(msg) {
    const content = extractMessageContent(msg?.message) || msg?.message || {}
    const contextInfo =
        content?.extendedTextMessage?.contextInfo ||
        content?.imageMessage?.contextInfo ||
        content?.videoMessage?.contextInfo ||
        content?.audioMessage?.contextInfo ||
        content?.stickerMessage?.contextInfo ||
        msg?.message?.extendedTextMessage?.contextInfo ||
        null
    const rawQuoted = contextInfo?.quotedMessage || null
    const quoted = rawQuoted ? (extractMessageContent(rawQuoted) || rawQuoted) : null
    return { content, contextInfo, quoted }
}

async function safeUnlinkFiles(paths = []) {
    for (const p of paths) {
        if (!p) continue
        try {
            if (await fs.pathExists(p)) await fs.unlink(p)
        } catch {}
    }
}

async function downloadAndSaveMessage({ sock, msg, from, type = 'image' }) {
    let messageToDownload
    const { content, contextInfo, quoted } = getMessageParts(msg)

    // Determine which message to download
    if (type === 'image' && quoted?.imageMessage) {
        messageToDownload = {
            key: { remoteJid: from, id: contextInfo.stanzaId, participant: contextInfo.participant },
            message: { imageMessage: quoted.imageMessage }
        }
    } else if (type === 'video' && quoted?.videoMessage) {
        messageToDownload = {
            key: { remoteJid: from, id: contextInfo.stanzaId, participant: contextInfo.participant },
            message: { videoMessage: quoted.videoMessage }
        }
    } else if (type === 'audio' && quoted?.audioMessage) {
        messageToDownload = {
            key: { remoteJid: from, id: contextInfo.stanzaId, participant: contextInfo.participant },
            message: { audioMessage: quoted.audioMessage }
        }
    } else if (quoted?.stickerMessage && type !== 'audio') {
        messageToDownload = {
            key: { remoteJid: from, id: contextInfo.stanzaId, participant: contextInfo.participant },
            message: { stickerMessage: quoted.stickerMessage }
        }
    } else if (content?.imageMessage && type === 'image') {
        messageToDownload = { key: msg.key, message: { imageMessage: content.imageMessage } }
    } else if (content?.videoMessage && type === 'video') {
        messageToDownload = { key: msg.key, message: { videoMessage: content.videoMessage } }
    } else if (content?.audioMessage && type === 'audio') {
        messageToDownload = { key: msg.key, message: { audioMessage: content.audioMessage } }
    } else if (content?.stickerMessage) {
        messageToDownload = { key: msg.key, message: { stickerMessage: content.stickerMessage } }
    }

    if (!messageToDownload) return null

    const ext = type === 'video' ? '.mp4' : (type === 'audio' ? '.bin' : (type === 'image' ? '.jpg' : '.webp'))
    const filePath = path.join(tmpDir, `download_${Date.now()}_${Math.random().toString(36).slice(2, 7)}${ext}`)

    const stream = await downloadMediaMessage(messageToDownload, 'stream', {}, { logger: sock.logger })
    await pipeline(stream, fs.createWriteStream(filePath))

    return filePath
}
const MAX_ANIMATED_STICKER_BYTES = 490_000

async function encodeAnimatedWebpSticker(inputPath, outWebpPath) {
    const profiles = [
        { size: 512, fps: 12, duration: '6', quality: '65' },
        { size: 512, fps: 10, duration: '5', quality: '45' },
        { size: 384, fps: 8, duration: '4', quality: '35' }
    ]

    for (const p of profiles) {
        const vf = `scale=${p.size}:${p.size}:force_original_aspect_ratio=decrease,fps=${p.fps},pad=${p.size}:${p.size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`
        await execFilePromise('ffmpeg', [
            '-y',
            '-i', inputPath,
            '-vf', vf,
            '-loop', '0',
            '-t', p.duration,
            '-an',
            '-vsync', '0',
            '-c:v', 'libwebp',
            '-compression_level', '4',
            '-q:v', p.quality,
            outWebpPath
        ], { timeout: 90_000 })

        if (await fs.pathExists(outWebpPath)) {
            const stat = await fs.stat(outWebpPath)
            if (stat.size > 0 && stat.size <= MAX_ANIMATED_STICKER_BYTES) {
                return await fs.readFile(outWebpPath)
            }
        }
    }

    if (await fs.pathExists(outWebpPath)) {
        const buf = await fs.readFile(outWebpPath)
        if (buf.length > 0) return buf
    }
    throw new Error('Gagal mengonversi video menjadi stiker animasi.')
}

const EMOJI_TEST_RE = /(?:\p{Extended_Pictographic}|\p{Emoji_Presentation})/u
const graphemeSegmenter = typeof Intl?.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null

function splitGraphemes(str = '') {
    const input = String(str || '')
    if (!input) return []
    if (graphemeSegmenter) {
        return Array.from(graphemeSegmenter.segment(input), s => s.segment)
    }
    return Array.from(input)
}

function isEmojiGrapheme(g = '') {
    return EMOJI_TEST_RE.test(g)
}

function tokenizeLineWithEmoji(line = '') {
    const tokens = []
    let textBuf = ''
    for (const g of splitGraphemes(line)) {
        if (isEmojiGrapheme(g)) {
            if (textBuf) {
                tokens.push({ type: 'text', value: textBuf })
                textBuf = ''
            }
            tokens.push({ type: 'emoji', value: g })
        } else {
            textBuf += g
        }
    }
    if (textBuf) tokens.push({ type: 'text', value: textBuf })
    return tokens
}

function visualTextLength(str = '') {
    let total = 0
    for (const g of splitGraphemes(str)) {
        if (isEmojiGrapheme(g)) total += 1.65
        else if (/\s/.test(g)) total += 0.5
        else if (/[ilI1.,!':;|]/.test(g)) total += 0.55
        else if (/[mwMW]/.test(g)) total += 1.25
        else if (/[A-Z]/.test(g)) total += 1.08
        else total += 0.92
    }
    return total
}

function estimateTokenWidth(token, fontSizePx) {
    if (token.type === 'emoji') {
        return fontSizePx * 1.18
    }
    let widthUnits = 0
    for (const ch of token.value) {
        if (ch === ' ') widthUnits += 0.34
        else if (/[ilI1.,!':;|`]/.test(ch)) widthUnits += 0.36
        else if (/[frjt]/.test(ch)) widthUnits += 0.44
        else if (/[mwMW]/.test(ch)) widthUnits += 0.98
        else if (/[A-Z]/.test(ch)) widthUnits += 0.78
        else widthUnits += 0.66
    }
    return widthUnits * fontSizePx
}

function buildTwemojiCodepoints(emoji = '') {
    const raw = twemoji.convert.toCodePoint(String(emoji || '').replace(/\uFE0E/g, ''))
    const noVs = raw.replace(/-fe0f\b/gi, '').replace(/^-+|-+$/g, '')
    return [...new Set([noVs, raw].filter(Boolean))]
}

const emojiMemCache = new Map()

async function getTwemojiPngBuffer(emoji = '') {
    const candidates = buildTwemojiCodepoints(emoji)
    if (!candidates.length) return null
    for (const cp of candidates) {
        if (emojiMemCache.has(cp)) {
            return emojiMemCache.get(cp)
        }
    }
    await fs.ensureDir(emojiFolder)

    for (const cp of candidates) {
        const cachePath = path.join(emojiFolder, `${cp}.png`)
        if (await fs.pathExists(cachePath)) {
            try {
                const buf = await fs.readFile(cachePath)
                if (buf && buf.length > 64) {
                    emojiMemCache.set(cp, buf)
                    return buf
                }
            } catch {}
        }
    }

    const fetchRequests = []
    for (const cp of candidates) {
        const mirrorUrls = [
            `https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/${cp}.png`,
            `https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/${cp}.png`
        ]
        for (const url of mirrorUrls) {
            fetchRequests.push(
                axios.get(url, { responseType: 'arraybuffer', timeout: 2_500 }).then((res) => {
                    const buf = Buffer.from(res.data)
                    if (buf.length > 64) return { cp, buf }
                    throw new Error('empty emoji png')
                })
            )
        }
    }

    try {
        const { cp, buf } = await Promise.any(fetchRequests)
        emojiMemCache.set(cp, buf)
        const cachePath = path.join(emojiFolder, `${cp}.png`)
        await fs.writeFile(cachePath, buf).catch(() => {})
        return buf
    } catch {
        return null
    }
}

async function buildStyledTextLineLayers({
    lines,
    fsSize,
    lineH,
    startY,
    fill = '#111827',
    stroke = '',
    strokeWidth = 0,
    fontWeight = 800,
    canvasWidth = 512
}) {
    const svgNodes = []
    const emojiOverlays = []
    const emojiPx = Math.max(16, Math.round(fsSize * 1.06))
    const emojiCache = new Map()

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        const baselineY = startY + i * lineH
        const tokens = tokenizeLineWithEmoji(line)
        const widths = tokens.map(t => estimateTokenWidth(t, fsSize))
        const totalWidth = widths.reduce((a, b) => a + b, 0)
        let cursorX = (canvasWidth - totalWidth) / 2

        for (let j = 0; j < tokens.length; j++) {
            const tok = tokens[j]
            const w = widths[j]
            if (tok.type === 'text') {
                if (tok.value.trim()) {
                    const safe = escapeXml(tok.value)
                    const xPos = cursorX.toFixed(1)
                    if (stroke && strokeWidth > 0) {
                        svgNodes.push(`<text x="${xPos}" y="${baselineY}" text-anchor="start" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linejoin="round" xml:space="preserve" font-family="Noto Sans, DejaVu Sans, Liberation Sans, sans-serif" font-size="${fsSize}" font-weight="${fontWeight}">${safe}</text>`)
                    }
                    svgNodes.push(`<text x="${xPos}" y="${baselineY}" text-anchor="start" fill="${fill}" xml:space="preserve" font-family="Noto Sans, DejaVu Sans, Liberation Sans, sans-serif" font-size="${fsSize}" font-weight="${fontWeight}">${safe}</text>`)
                }
            } else {
                let rawPng = emojiCache.get(tok.value)
                if (rawPng === undefined) {
                    rawPng = await getTwemojiPngBuffer(tok.value)
                    emojiCache.set(tok.value, rawPng)
                }
                if (rawPng) {
                    const resized = await sharp(rawPng)
                        .resize(emojiPx, emojiPx, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
                        .png()
                        .toBuffer()
                    const left = Math.max(0, Math.min(canvasWidth - emojiPx, Math.round(cursorX + (w - emojiPx) / 2)))
                    const top = Math.max(0, Math.min(canvasWidth - emojiPx, Math.round(baselineY - fsSize * 0.86)))
                    emojiOverlays.push({ input: resized, left, top })
                }
            }
            cursorX += w
        }
    }

    return { svgNodes, emojiOverlays }
}

function wrapStickerWords(rawText, maxUnitsPerLine = 14, maxLines = 6) {
    const paragraphs = String(rawText || '').trim().split(/\r?\n/)
    const lines = []

    for (const para of paragraphs) {
        const words = para.trim().split(/\s+/).filter(Boolean)
        let current = ''
        for (const word of words) {
            if (!current) {
                current = word
            } else if (visualTextLength(current + ' ' + word) <= maxUnitsPerLine) {
                current += ' ' + word
            } else {
                lines.push(current)
                current = word
            }
        }
        if (current) lines.push(current)
    }

    return lines.slice(0, maxLines)
}

/**
 * 🖼 Convert sticker → image
 */
export async function toImg({ sock, msg, from }) {
    await sock.sendMessage(from, {
        react: { text: '⏳', key: msg.key }
    }).catch(() => {})

    const tempFiles = []
    try {
        const filePath = await downloadAndSaveMessage({ sock, msg, from, type: 'sticker' })
        if (filePath) tempFiles.push(filePath)

        if (!filePath) {
            await sock.sendMessage(from, { react: { text: '⚠️', key: msg.key } }).catch(() => {})
            return await sock.sendMessage(from, {
                text: `🖼️ *Stiker ke Gambar*\n> Balas stiker dengan \`.toimg\``
            }, { quoted: msg })
        }

        const output = path.join(tmpDir, `toimg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.png`)
        tempFiles.push(output)

        await sharp(filePath, { animated: false })
            .png()
            .toFile(output)

        const buffer = await fs.readFile(output)

        await sock.sendMessage(from, {
            image: buffer,
            caption: '🖼️ *Sticker berhasil diubah ke gambar!*'
        }, { quoted: msg })

        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        }).catch(() => {})
    } catch (err) {
        console.error('❌ Error toImg:', err)

        await sock.sendMessage(from, {
            react: { text: '❌', key: msg.key }
        }).catch(() => {})

        await sock.sendMessage(from, {
            text: `⚠️ Gagal mengubah stiker menjadi gambar.`
        }, { quoted: msg })
    } finally {
        await safeUnlinkFiles(tempFiles)
    }
}

/**
 * 🖼 Create sticker from image (or auto-route video/gif to animated sticker)
 */
export async function stickerFromImage({ sock, msg, from }) {
    const { content, quoted } = getMessageParts(msg)
    const hasImage = Boolean(quoted?.imageMessage || content?.imageMessage)
    const hasVideo = Boolean(quoted?.videoMessage || content?.videoMessage)

    if (!hasImage && hasVideo) {
        return stickerAnimasi({ sock, msg, from })
    }

    await sock.sendMessage(from, {
        react: { text: '⏳', key: msg.key }
    }).catch(() => {})

    const tempFiles = []
    try {
        const filePath = await downloadAndSaveMessage({ sock, msg, from, type: 'image' })
        if (filePath) tempFiles.push(filePath)

        if (!filePath) {
            await sock.sendMessage(from, { react: { text: '⚠️', key: msg.key } }).catch(() => {})
            return await sock.sendMessage(from, {
                text: `🎨 *Buat Stiker*\n> Kirim atau balas gambar/video dengan \`.stkr\``
            }, { quoted: msg })
        }

        console.log('🖼 Membuat sticker dari gambar...')
        const webpBuffer = await sharp(filePath)
            .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
            .webp({ quality: 85 })
            .toBuffer()

        const sticker = new Sticker(webpBuffer, {
            pack: 'Stevia',
            author: 'Sticker Image',
            type: 'full',
            quality: 80
        })

        const stickerBuffer = await sticker.toBuffer()
        await sock.sendMessage(from, { sticker: stickerBuffer }, { quoted: msg })

        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        }).catch(() => {})
    } catch (err) {
        console.error('❌ Error stickerFromImage:', err)

        await sock.sendMessage(from, {
            react: { text: '❌', key: msg.key }
        }).catch(() => {})

        await sock.sendMessage(from, {
            text: `⚠️ Gagal membuat stiker gambar. Coba lagi sebentar ya.`
        }, { quoted: msg })
    } finally {
        await safeUnlinkFiles(tempFiles)
    }
}

function extractQuotedTextFromMsg(msg) {
    const { quoted } = getMessageParts(msg)
    if (!quoted) return ''
    return String(
        quoted?.conversation ||
        quoted?.extendedTextMessage?.text ||
        quoted?.imageMessage?.caption ||
        quoted?.videoMessage?.caption ||
        ''
    ).trim()
}

const STRSS_THEMES = Object.freeze({
    white: {
        bg: '#FFFFFF',
        fg: '#BCA6AF',
        pink: '#F9CCE0',
        pinkSoft: '#FCDCEB',
        sunCore: '#FFF066',
        sunRay: '#FFF7A8',
        boxBg: '#FFFCE3',
        label: 'Putih Pastel'
    },
    green: {
        bg: '#F3FBDC',
        fg: '#607E28',
        pink: '#B6DF66',
        pinkSoft: '#CFEFA0',
        sunCore: '#FFE659',
        sunRay: '#FFF4A3',
        boxBg: '#FFFCE3',
        label: 'Hijau Pastel'
    },
    black: {
        bg: '#151318',
        fg: '#F2DCE6',
        pink: '#F5A6CA',
        pinkSoft: '#F8C0DA',
        sunCore: '#FFE869',
        sunRay: '#FFF2A6',
        boxBg: '#2B232A',
        label: 'Hitam Pastel'
    }
})

export function parseBratStickerOptions(rawText = '', quotedText = '', { defaultTheme = 'white', defaultAnimated = false } = {}) {
    let working = String(rawText || '').trim()
    let theme = defaultTheme
    let animated = Boolean(defaultAnimated)
    let forceLower = false

    const flagTokens = working.split(/\s+/)
    let consumed = 0
    for (const tok of flagTokens) {
        const low = tok.toLowerCase()
        if (['--hijau', '--green', '--ijo', '--lime'].includes(low)) {
            theme = 'green'
            consumed += 1
        } else if (['--hitam', '--black', '--dark', '--gelap'].includes(low)) {
            theme = 'black'
            consumed += 1
        } else if (['--putih', '--white'].includes(low)) {
            theme = 'white'
            consumed += 1
        } else if (['--anim', '--animasi', '--vid', '--gif'].includes(low)) {
            animated = true
            consumed += 1
        } else if (['--asli', '--case', '--normal'].includes(low)) {
            forceLower = false
            consumed += 1
        } else if (['--kecil', '--lower'].includes(low)) {
            forceLower = true
            consumed += 1
        } else {
            break
        }
    }

    if (consumed > 0) {
        working = flagTokens.slice(consumed).join(' ').trim()
    }
    if (!working && quotedText) {
        working = String(quotedText).trim()
    }

    const finalText = forceLower ? working.toLowerCase() : working
    return { text: finalText, theme, animated }
}

function estimateStrssTokenWidth(token, fontSizePx) {
    if (token.type === 'emoji') {
        return fontSizePx * 1.08
    }
    let units = 0
    for (const ch of token.value) {
        if (ch === ' ') units += 0.30
        else if (/[ilI1.,!':;|`j]/.test(ch)) units += 0.28
        else if (/[frtJ]/.test(ch)) units += 0.38
        else if (/[mw]/.test(ch)) units += 0.90
        else if (/[MW@OQG]/.test(ch)) units += 0.92
        else if (/[A-Z]/.test(ch)) units += 0.70
        else if (/[bdghknopq]/.test(ch)) units += 0.62
        else units += 0.54
    }
    return units * fontSizePx
}

function measureStrssWordWidth(word, fontSizePx) {
    const tokens = tokenizeLineWithEmoji(word)
    return tokens.reduce((sum, t) => sum + estimateStrssTokenWidth(t, fontSizePx), 0)
}

function measureStrssLineWidth(words, fontSizePx, spaceRatio = 0.32) {
    if (!words || !words.length) return 0
    const spaceW = fontSizePx * spaceRatio
    let total = 0
    for (let i = 0; i < words.length; i++) {
        total += measureStrssWordWidth(words[i], fontSizePx)
        if (i > 0) total += spaceW
    }
    return total
}

function wrapStrssLines(text, fontSizePx, maxTopW, maxW, maxLines = 7) {
    const rawParas = String(text || '').trim().split(/\r?\n/).map(p => p.trim()).filter(Boolean)
    if (!rawParas.length) return []

    // Jika user menulis baris baru manual, pertahankan struktur barisnya (wrap jika terlalu lebar)
    if (rawParas.length > 1) {
        const lines = []
        const spaceW = fontSizePx * 0.32
        for (let pIdx = 0; pIdx < rawParas.length; pIdx++) {
            const words = rawParas[pIdx].split(/\s+/).filter(Boolean)
            let cur = []
            let curW = 0
            for (const word of words) {
                const limitW = lines.length === 0 ? maxTopW : maxW
                const ww = measureStrssWordWidth(word, fontSizePx)
                if (cur.length === 0) {
                    cur.push(word)
                    curW = ww
                } else if (curW + spaceW + ww <= limitW) {
                    cur.push(word)
                    curW += spaceW + ww
                } else {
                    lines.push(cur)
                    cur = [word]
                    curW = ww
                }
            }
            if (cur.length) lines.push(cur)
        }
        return lines.slice(0, maxLines)
    }

    const allWords = rawParas[0].split(/\s+/).filter(Boolean)
    if (allWords.length === 1) {
        return [[allWords[0]]]
    }
    if (allWords.length === 2) {
        // Gaya khas screenshot: baris atas 1 kata, baris bawah 1 kata di dalam kotak highlight
        return [[allWords[0]], [allWords[1]]]
    }

    // 3+ kata: wrap alami, namun baris 0 menyisakan ruang untuk matahari kuning di kanan atas
    const lines = []
    const spaceW = fontSizePx * 0.32
    let cur = []
    let curW = 0
    for (let i = 0; i < allWords.length; i++) {
        const word = allWords[i]
        const limitW = lines.length === 0 ? maxTopW : maxW
        const ww = measureStrssWordWidth(word, fontSizePx)
        if (cur.length === 0) {
            cur.push(word)
            curW = ww
        } else if (curW + spaceW + ww <= limitW) {
            // Sisakan minimal 1 kata terakhir agar masuk ke kotak bawah jika masih di baris pertama & sudah >=2 kata
            const isLastWord = i === allWords.length - 1
            if (isLastWord && lines.length === 0 && cur.length >= 1) {
                lines.push(cur)
                cur = [word]
                curW = ww
            } else {
                cur.push(word)
                curW += spaceW + ww
            }
        } else {
            lines.push(cur)
            cur = [word]
            curW = ww
        }
    }
    if (cur.length) lines.push(cur)

    return lines.slice(0, maxLines)
}

function computeStrssLayout(text, { canvasSize = 512, pad = 40 } = {}) {
    const maxW = canvasSize - pad * 2
    const sunReserveW = 114
    const maxTopW = maxW - sunReserveW
    const boxMaxTextW = maxW - 44
    const totalWords = String(text || '').trim().split(/\s+/).filter(Boolean).length

    for (let fsSize = 90; fsSize >= 28; fsSize -= 2) {
        const lines = wrapStrssLines(text, fsSize, maxTopW, boxMaxTextW, 7)
        if (!lines.length) continue
        const renderedWords = lines.reduce((acc, l) => acc + l.length, 0)
        if (renderedWords < totalWords && fsSize > 30) continue

        const boxPadX = Math.max(20, Math.round(fsSize * 0.28))
        const boxPadY = Math.max(10, Math.round(fsSize * 0.14))
        const lineH = Math.round(fsSize * 1.26)
        const extraBoxGap = lines.length > 1 ? Math.round(fsSize * 0.24) : 0
        const sparkleTopSpace = lines.length === 1 ? 82 : Math.round(fsSize * 0.36)
        const bottomDashSpace = 30
        const totalContentH = sparkleTopSpace + (lines.length * lineH) + extraBoxGap + (boxPadY * 2) + bottomDashSpace
        if (totalContentH > canvasSize - pad * 1.3 && fsSize > 30) continue

        let fitsAllWidth = true
        for (let idx = 0; idx < lines.length; idx++) {
            const w = measureStrssLineWidth(lines[idx], fsSize, 0.32)
            const limit = (lines.length > 1 && idx === 0)
                ? maxTopW
                : (idx === lines.length - 1 ? boxMaxTextW : maxW)
            if (w > limit) {
                fitsAllWidth = false
                break
            }
        }
        if (!fitsAllWidth && fsSize > 30) continue

        return {
            fsSize,
            lineH,
            lines,
            pad,
            maxW,
            sunReserveW,
            boxPadX,
            boxPadY,
            extraBoxGap,
            canvasSize
        }
    }

    const fallbackSize = 28
    return {
        fsSize: fallbackSize,
        lineH: Math.round(fallbackSize * 1.26),
        lines: wrapStrssLines(text, fallbackSize, maxTopW, boxMaxTextW, 9),
        pad,
        maxW,
        sunReserveW,
        boxPadX: 18,
        boxPadY: 8,
        extraBoxGap: 10,
        canvasSize
    }
}

function buildSunSvg(cx, cy, radius, themeObj) {
    const rays = []
    const rayCount = 10
    const innerR = radius + 8
    const outerR = radius + 17
    for (let i = 0; i < rayCount; i++) {
        const angle = (i * 2 * Math.PI) / rayCount - Math.PI / 2
        const x1 = cx + Math.cos(angle) * innerR
        const y1 = cy + Math.sin(angle) * innerR
        const x2 = cx + Math.cos(angle) * outerR
        const y2 = cy + Math.sin(angle) * outerR
        rays.push(
            `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${themeObj.sunRay}" stroke-width="6" stroke-linecap="round" opacity="0.92"/>`
        )
    }
    return `
        <g>
            <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(radius + 6).toFixed(1)}" fill="${themeObj.sunRay}" opacity="0.45"/>
            ${rays.join('\n            ')}
            <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${radius.toFixed(1)}" fill="${themeObj.sunCore}"/>
        </g>
    `
}

function buildSparkleDashesSvg(anchorX, anchorY, scale = 1, color = '#F9CCE0') {
    // 3 coretan garis miring pastel pink di kiri-atas huruf pertama (seperti stiker gOod mowning)
    const strokes = [
        { angleDeg: -102, dist: 14 * scale, len: 14 * scale },
        { angleDeg: -135, dist: 16 * scale, len: 17 * scale },
        { angleDeg: -168, dist: 14 * scale, len: 14 * scale }
    ]
    return strokes.map(s => {
        const rad = (s.angleDeg * Math.PI) / 180
        const x1 = anchorX + Math.cos(rad) * s.dist
        const y1 = anchorY + Math.sin(rad) * s.dist
        const x2 = anchorX + Math.cos(rad) * (s.dist + s.len)
        const y2 = anchorY + Math.sin(rad) * (s.dist + s.len)
        const sw = Math.max(5.5, 7.5 * scale)
        return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${color}" stroke-width="${sw.toFixed(1)}" stroke-linecap="round"/>`
    }).join('\n')
}

async function renderStrssFramePng(visibleWordCount = null, layout, themeObj, emojiCache = new Map()) {
    const { fsSize, lineH, lines, pad, sunReserveW, boxPadX, boxPadY, extraBoxGap, canvasSize } = layout
    const lastIdx = lines.length - 1
    const hasTopLines = lines.length > 1

    const totalTextH = lines.length * lineH + extraBoxGap + (boxPadY * 2)
    const singleSunHeadroom = hasTopLines ? 0 : 34
    const topVisualPad = Math.max(pad + 16 + singleSunHeadroom, Math.round((canvasSize - totalTextH - 18) / 2) + singleSunHeadroom)
    const fontFamily = "'Noto Sans', 'Liberation Sans', 'DejaVu Sans', sans-serif"
    const emojiPx = Math.max(18, Math.round(fsSize * 0.94))
    const normalSpace = fsSize * 0.32

    // Hitung lebar tiap baris terlebih dahulu untuk menentukan posisi seimbang
    const lineWidths = lines.map(words => measureStrssLineWidth(words, fsSize, 0.32))
    const bottomBoxW = Math.min(
        canvasSize - pad * 1.1,
        Math.max(lineWidths[lastIdx] + boxPadX * 2, hasTopLines ? Math.min(canvasSize - pad * 1.4, lineWidths[0] + sunReserveW * 0.88) : 190)
    )
    const blockLeft = Math.max(pad - 6, Math.round((canvasSize - bottomBoxW) / 2))

    // Hitung batas kiri dan kanan komposisi agar rapi
    const topShiftX = hasTopLines
        ? Math.max(blockLeft + 10, Math.round((canvasSize - (lineWidths[0] + sunReserveW * 0.78)) / 2))
        : blockLeft + boxPadX

    const bgDoodles = []
    const fgNodes = []
    const emojiOverlays = []

    let wordsLeft = visibleWordCount === null ? Infinity : Math.max(0, visibleWordCount)

    // Posisi koordinat box baris terakhir
    const boxY = topVisualPad + (lastIdx * lineH) + extraBoxGap
    const boxH = Math.round(fsSize * 1.12) + boxPadY * 2
    const boxX = Math.max(20, Math.round((canvasSize - bottomBoxW) / 2))

    // Tentukan kapan highlight box & garis bawah muncul pada mode animasi
    let wordsBeforeLastLine = 0
    for (let i = 0; i < lastIdx; i++) wordsBeforeLastLine += lines[i].length
    const showBottomBox = visibleWordCount === null || visibleWordCount > wordsBeforeLastLine

    // 1) Gambar matahari kuning di kanan atas (sejajar baris pertama / mengambang bersih di atas kanan box jika 1 baris)
    const sunRadius = Math.max(26, Math.min(44, Math.round(fsSize * 0.56)))
    const sunCx = hasTopLines
        ? Math.min(canvasSize - pad - sunRadius * 0.55, Math.max(topShiftX + lineWidths[0] + sunRadius + 16, boxX + bottomBoxW - sunRadius * 0.65))
        : Math.min(canvasSize - pad - sunRadius * 0.6, boxX + bottomBoxW - sunRadius * 0.45)
    const sunCy = hasTopLines
        ? Math.max(pad + sunRadius * 0.65, topVisualPad + Math.round(fsSize * 0.48))
        : Math.max(pad + sunRadius * 0.75, boxY - sunRadius - 18)
    bgDoodles.push(buildSunSvg(sunCx, sunCy, sunRadius, themeObj))

    // 2) Gambar kotak pastel kuning berbingkai pink di baris terakhir
    if (showBottomBox) {
        bgDoodles.push(
            `<rect x="${boxX}" y="${boxY}" width="${bottomBoxW.toFixed(1)}" height="${boxH}" rx="7" fill="${themeObj.boxBg}" stroke="${themeObj.pink}" stroke-width="5.5"/>`
        )
        // Coretan pink pendek di kanan bawah box
        const dashY = boxY + boxH + 17
        const dashW = Math.min(115, Math.max(58, bottomBoxW * 0.30))
        const dashX2 = boxX + bottomBoxW - 6
        const dashX1 = dashX2 - dashW
        bgDoodles.push(
            `<line x1="${dashX1.toFixed(1)}" y1="${dashY.toFixed(1)}" x2="${dashX2.toFixed(1)}" y2="${dashY.toFixed(1)}" stroke="${themeObj.pink}" stroke-width="9" stroke-linecap="round"/>`
        )
    }

    // 3) Render 3 goresan sparkle pink di kiri atas huruf pertama
    const firstAnchorX = hasTopLines ? topShiftX + 2 : boxX + 8
    const firstAnchorY = hasTopLines ? topVisualPad + Math.round(fsSize * 0.14) : boxY + 6
    const sparkleScale = Math.max(0.75, Math.min(1.15, fsSize / 76))
    if (visibleWordCount === null || visibleWordCount >= 1) {
        bgDoodles.push(buildSparkleDashesSvg(firstAnchorX, firstAnchorY, sparkleScale, themeObj.pinkSoft))
    }

    // 4) Render setiap baris & kata
    for (let i = 0; i < lines.length; i++) {
        if (wordsLeft <= 0) break
        const words = lines[i]
        const isLast = i === lastIdx
        const lineW = lineWidths[i]

        const baselineY = isLast
            ? boxY + boxPadY + Math.round(fsSize * 0.88)
            : topVisualPad + (i * lineH) + Math.round(fsSize * 0.86)

        // Kumpulkan kata yang terlihat pada baris ini
        const visibleWords = []
        for (let wIdx = 0; wIdx < words.length; wIdx++) {
            if (wordsLeft <= 0) break
            wordsLeft -= 1
            visibleWords.push(words[wIdx])
        }
        if (!visibleWords.length) break

        // Cek apakah baris berisi emoji — jika murni teks, render dalam 1 <text> agar spasi antar kata alami sempurna
        const joinedVisible = visibleWords.join(' ')
        const lineTokens = tokenizeLineWithEmoji(joinedVisible)
        const hasEmoji = lineTokens.some(t => t.type === 'emoji')

        let startLineX
        if (isLast) {
            startLineX = boxX + (bottomBoxW - lineW) / 2
        } else if (i === 0) {
            startLineX = topShiftX
        } else {
            startLineX = Math.max(blockLeft, (canvasSize - lineW) / 2)
        }

        let renderedWidthOnThisLine = 0

        if (!hasEmoji) {
            if (isLast) {
                fgNodes.push(
                    `<text x="${(boxX + bottomBoxW / 2).toFixed(1)}" y="${baselineY}" text-anchor="middle" fill="${themeObj.fg}" xml:space="preserve" font-family="${fontFamily}" font-size="${fsSize}" font-weight="500" letter-spacing="-0.01em">${escapeXml(joinedVisible)}</text>`
                )
            } else if (i === 0) {
                fgNodes.push(
                    `<text x="${startLineX.toFixed(1)}" y="${baselineY}" text-anchor="start" fill="${themeObj.fg}" xml:space="preserve" font-family="${fontFamily}" font-size="${fsSize}" font-weight="500" letter-spacing="-0.01em">${escapeXml(joinedVisible)}</text>`
                )
            } else {
                fgNodes.push(
                    `<text x="${(canvasSize / 2).toFixed(1)}" y="${baselineY}" text-anchor="middle" fill="${themeObj.fg}" xml:space="preserve" font-family="${fontFamily}" font-size="${fsSize}" font-weight="500" letter-spacing="-0.01em">${escapeXml(joinedVisible)}</text>`
                )
            }
            renderedWidthOnThisLine = measureStrssLineWidth(visibleWords, fsSize, 0.32)
        } else {
            let cursorX = startLineX
            for (let wIdx = 0; wIdx < visibleWords.length; wIdx++) {
                const tokens = tokenizeLineWithEmoji(visibleWords[wIdx])
                for (const tok of tokens) {
                    const tw = estimateStrssTokenWidth(tok, fsSize)
                    if (tok.type === 'text') {
                        if (tok.value.trim()) {
                            fgNodes.push(
                                `<text x="${cursorX.toFixed(1)}" y="${baselineY}" text-anchor="start" fill="${themeObj.fg}" xml:space="preserve" font-family="${fontFamily}" font-size="${fsSize}" font-weight="500" letter-spacing="-0.01em">${escapeXml(tok.value)}</text>`
                            )
                        }
                    } else {
                        let rawPng = emojiCache.get(tok.value)
                        if (rawPng === undefined) {
                            rawPng = await getTwemojiPngBuffer(tok.value)
                            emojiCache.set(tok.value, rawPng)
                        }
                        if (rawPng) {
                            const resized = await sharp(rawPng)
                                .resize(emojiPx, emojiPx, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
                                .png()
                                .toBuffer()
                            const left = Math.max(0, Math.min(canvasSize - emojiPx, Math.round(cursorX + (tw - emojiPx) / 2)))
                            const top = Math.max(0, Math.min(canvasSize - emojiPx, Math.round(baselineY - fsSize * 0.80)))
                            emojiOverlays.push({ input: resized, left, top })
                        }
                    }
                    cursorX += tw
                }
                renderedWidthOnThisLine = cursorX - startLineX
                cursorX += normalSpace
            }
        }

        // Garis bawah pink pastel di bawah baris pertama (bila ada lebih dari 1 baris)
        if (hasTopLines && i === 0 && renderedWidthOnThisLine > 8) {
            const ulY = baselineY + Math.max(13, Math.round(fsSize * 0.19))
            const ulStart = startLineX + 2
            const ulEnd = startLineX + Math.max(24, renderedWidthOnThisLine - 2)
            bgDoodles.push(
                `<line x1="${ulStart.toFixed(1)}" y1="${ulY}" x2="${ulEnd.toFixed(1)}" y2="${ulY}" stroke="${themeObj.pink}" stroke-width="${Math.max(5.5, Math.round(fsSize * 0.085))}" stroke-linecap="round"/>`
            )
        }
    }

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasSize}" height="${canvasSize}" viewBox="0 0 ${canvasSize} ${canvasSize}">
        <rect x="0" y="0" width="${canvasSize}" height="${canvasSize}" fill="${themeObj.bg}"/>
        ${bgDoodles.join('\n        ')}
        ${fgNodes.join('\n        ')}
    </svg>`

    const basePng = await sharp(Buffer.from(svg)).png().toBuffer()
    const composited = emojiOverlays.length > 0
        ? await sharp(basePng).composite(emojiOverlays).png().toBuffer()
        : basePng

    // Sentuhan lembut agar teks & ornamen pastel menyatu halus seperti stiker WhatsApp aesthetic
    return await sharp(composited)
        .resize(340, 340, { kernel: sharp.kernel.cubic })
        .resize(canvasSize, canvasSize, { kernel: sharp.kernel.cubic })
        .blur(0.45)
        .png()
        .toBuffer()
}

export async function buildBratStickerBuffer({ text = '', theme = 'white', animated = false } = {}) {
    const cleanText = String(text || '').trim()
    if (!cleanText) throw new Error('Teks stiker kosong.')
    const themeObj = STRSS_THEMES[theme] || STRSS_THEMES.white
    const layout = computeStrssLayout(cleanText, { canvasSize: 512, pad: 42 })
    const emojiCache = new Map()
    const totalRenderedWords = layout.lines.reduce((acc, l) => acc + l.length, 0)

    if (!animated || totalRenderedWords <= 1) {
        const pngBuf = await renderStrssFramePng(null, layout, themeObj, emojiCache)
        const sticker = new Sticker(pngBuf, {
            pack: 'Stevia',
            author: 'Strss Sticker',
            type: 'full',
            quality: 88
        })
        return { buffer: await sticker.toBuffer(), animated: false, theme: themeObj.label }
    }

    const stepTargets = []
    if (totalRenderedWords <= 14) {
        for (let w = 1; w <= totalRenderedWords; w++) stepTargets.push(w)
    } else {
        for (let i = 1; i <= 14; i++) {
            const count = Math.max(1, Math.min(totalRenderedWords, Math.round((i / 14) * totalRenderedWords)))
            if (!stepTargets.includes(count)) stepTargets.push(count)
        }
        if (stepTargets[stepTargets.length - 1] !== totalRenderedWords) stepTargets.push(totalRenderedWords)
    }

    const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    const frameDir = path.join(tmpDir, `strss_anim_${stamp}`)
    const outWebpPath = path.join(tmpDir, `strss_anim_${stamp}.webp`)
    await fs.ensureDir(frameDir)

    try {
        let frameIndex = 0
        let lastFrameBuf = null
        for (const wc of stepTargets) {
            lastFrameBuf = await renderStrssFramePng(wc, layout, themeObj, emojiCache)
            await fs.writeFile(path.join(frameDir, `frame_${String(frameIndex).padStart(3, '0')}.png`), lastFrameBuf)
            frameIndex += 1
        }
        // Tahan frame penuh terakhir sedikit lebih lama
        for (let hold = 0; hold < 4 && lastFrameBuf; hold++) {
            await fs.writeFile(path.join(frameDir, `frame_${String(frameIndex).padStart(3, '0')}.png`), lastFrameBuf)
            frameIndex += 1
        }

        const qualities = ['75', '56', '38']
        let webpBuf = null
        for (const q of qualities) {
            await execFilePromise('ffmpeg', [
                '-y',
                '-framerate', '3',
                '-i', path.join(frameDir, 'frame_%03d.png'),
                '-loop', '0',
                '-an',
                '-c:v', 'libwebp',
                '-compression_level', '4',
                '-q:v', q,
                outWebpPath
            ], { timeout: 60_000 })

            if (await fs.pathExists(outWebpPath)) {
                const candidate = await fs.readFile(outWebpPath)
                webpBuf = candidate
                if (candidate.length <= MAX_ANIMATED_STICKER_BYTES) break
            }
        }

        if (!webpBuf || !webpBuf.length) {
            throw new Error('Gagal membuat frame animasi Strss.')
        }

        const sticker = new Sticker(webpBuf, {
            pack: 'Stevia',
            author: 'Strss Anim',
            type: 'full',
            quality: 82,
            animated: true
        })
        return { buffer: await sticker.toBuffer(), animated: true, theme: themeObj.label }
    } finally {
        await fs.remove(frameDir).catch(() => {})
        await safeUnlinkFiles([outWebpPath])
    }
}

/**
 * ✅ Stiker Teks Strss (gaya pastel cute + matahari & highlight box, support emoji, warna, reply & animasi)
 */
export async function stickerFromText({ sock, msg, from, text, defaultTheme = 'white', defaultAnimated = false }) {
    const quotedText = extractQuotedTextFromMsg(msg)
    const parsed = parseBratStickerOptions(text, quotedText, { defaultTheme, defaultAnimated })

    if (!parsed.text) {
        return await sock.sendMessage(from, {
            text: [
                '✨ *Stiker Teks Strss*',
                '> `.strss gOod mowning` (gaya pastel default)',
                '> `.strss --hijau menyala abangkuh` / `.strsshijau ...` (hijau pastel)',
                '> `.strss --hitam mode malam` / `.strsshitam ...` (hitam pastel)',
                '> `.strssvid kata demi kata` / `.strss --anim ...` (stiker gerak)',
                '> Bisa juga reply pesan teman lalu ketik `.strss` atau `.strssvid`'
            ].join('\n')
        }, { quoted: msg })
    }

    await sock.sendMessage(from, {
        react: { text: '⏳', key: msg.key }
    }).catch(() => {})

    try {
        const res = await buildBratStickerBuffer(parsed)
        await sock.sendMessage(from, { sticker: res.buffer }, { quoted: msg })

        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        }).catch(() => {})
    } catch (e) {
        console.error('❌ Error stickerFromText:', e)
        await sock.sendMessage(from, {
            react: { text: '❌', key: msg.key }
        }).catch(() => {})
        await sock.sendMessage(from, {
            text: `⚠️ Gagal membuat stiker teks.`
        }, { quoted: msg })
    }
}

/**
 * 📝 Create meme sticker (single SVG overlay with stroke — zero clipping, supports emoji)
 */
export async function memeSticker({ sock, msg, from, text }) {
    const raw = String(text || '').trim()
    if (!raw) {
        return await sock.sendMessage(from, {
            text: `🎨 *Stiker Meme*\n> \`.stmm atas|bawah\`\n> \`.stmm ketawa|banget\` sambil reply gambar`
        }, { quoted: msg })
    }

    await sock.sendMessage(from, {
        react: { text: '⏳', key: msg.key }
    }).catch(() => {})

    const tempFiles = []
    try {
        let topText = ''
        let bottomText = ''
        if (raw.includes('|')) {
            const parts = raw.split('|')
            topText = (parts[0] || '').trim()
            bottomText = parts.slice(1).join('|').trim()
        } else {
            bottomText = raw
        }

        const filePath = await downloadAndSaveMessage({ sock, msg, from, type: 'image' })
        if (filePath) tempFiles.push(filePath)

        if (!filePath || !(await fs.pathExists(filePath))) {
            await sock.sendMessage(from, { react: { text: '⚠️', key: msg.key } }).catch(() => {})
            return await sock.sendMessage(from, {
                text: `⚠️ Kirim atau balas gambar dulu dengan *.stmm atas|bawah*.`
            }, { quoted: msg })
        }

        const buildMemeBlock = async (blockText, position) => {
            if (!blockText) return { svgNodes: [], emojiOverlays: [] }
            const upper = blockText.toUpperCase()
            const lines = wrapStickerWords(upper, 14.5, 3)
            const maxLineUnits = Math.max(...lines.map(l => visualTextLength(l)), 1)
            const size = Math.max(30, Math.min(54, Math.floor(455 / (maxLineUnits * 0.62))))
            const lh = Math.round(size * 1.18)
            const startY = position === 'top'
                ? 24 + size
                : 512 - 24 - (lines.length - 1) * lh
            return buildStyledTextLineLayers({
                lines,
                fsSize: size,
                lineH: lh,
                startY,
                fill: '#FFFFFF',
                stroke: '#000000',
                strokeWidth: 10,
                fontWeight: 900
            })
        }

        const topBlock = await buildMemeBlock(topText, 'top')
        const bottomBlock = await buildMemeBlock(bottomText, 'bottom')
        const overlaySvg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
            ${topBlock.svgNodes.join('\n')}
            ${bottomBlock.svgNodes.join('\n')}
        </svg>`

        const memeBuffer = await sharp(filePath)
            .resize(512, 512, { fit: 'cover', position: 'attention' })
            .composite([
                { input: Buffer.from(overlaySvg), top: 0, left: 0 },
                ...topBlock.emojiOverlays,
                ...bottomBlock.emojiOverlays
            ])
            .webp({ quality: 88 })
            .toBuffer()

        const sticker = new Sticker(memeBuffer, {
            pack: 'Stevia',
            author: 'Meme Sticker',
            type: 'full',
            quality: 80
        })
        const stickerBuffer = await sticker.toBuffer()
        await sock.sendMessage(from, { sticker: stickerBuffer }, { quoted: msg })

        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        }).catch(() => {})
    } catch (e) {
        console.error('❌ Error memeSticker:', e)
        await sock.sendMessage(from, {
            react: { text: '❌', key: msg.key }
        }).catch(() => {})
        await sock.sendMessage(from, {
            text: `⚠️ Gagal membuat stiker meme.`
        }, { quoted: msg })
    } finally {
        await safeUnlinkFiles(tempFiles)
    }
}

function escapeXml(unsafe) {
    return String(unsafe || '').replace(/[<>&'"]/g, (c) => {
        switch (c) {
            case '<': return '&lt;'
            case '>': return '&gt;'
            case '&': return '&amp;'
            case '\'': return '&apos;'
            case '"': return '&quot;'
            default: return c
        }
    })
}

/**
 * 🎞 Create animated sticker from video/gif/image (safe execFile + WhatsApp size cap)
 */
export async function stickerAnimasi({ sock, msg, from }) {
    await sock.sendMessage(from, {
        react: { text: '⏳', key: msg.key }
    }).catch(() => {})

    const tempFiles = []
    try {
        const videoFile = await downloadAndSaveMessage({ sock, msg, from, type: 'video' })
        const inputFile = videoFile || await downloadAndSaveMessage({ sock, msg, from, type: 'image' })
        if (inputFile) tempFiles.push(inputFile)

        if (!inputFile) {
            await sock.sendMessage(from, { react: { text: '⚠️', key: msg.key } }).catch(() => {})
            return await sock.sendMessage(from, {
                text: `✨ *Stiker Animasi*\n> Kirim atau balas video/GIF dengan \`.stnim\``
            }, { quoted: msg })
        }

        const outputFile = path.join(tmpDir, `anim_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.webp`)
        tempFiles.push(outputFile)

        console.log(`🎬 Membuat sticker animasi dari: ${inputFile}`)
        const rawWebp = videoFile
            ? await encodeAnimatedWebpSticker(inputFile, outputFile)
            : await sharp(inputFile)
                .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
                .webp({ quality: 85 })
                .toBuffer()

        const sticker = new Sticker(rawWebp, {
            pack: 'Stevia',
            author: 'Sticker Anim',
            type: 'full',
            categories: ['🤖', '🎬'],
            quality: 75,
            animated: Boolean(videoFile)
        })
        const stickerBuffer = await sticker.toBuffer()

        await sock.sendMessage(from, { sticker: stickerBuffer }, { quoted: msg })

        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        }).catch(() => {})
    } catch (err) {
        console.error('❌ Error stickerAnimasi:', err)
        await sock.sendMessage(from, {
            react: { text: '❌', key: msg.key }
        }).catch(() => {})
        await sock.sendMessage(from, {
            text: `⚠️ Gagal membuat stiker animasi.`
        }, { quoted: msg })
    } finally {
        await safeUnlinkFiles(tempFiles)
    }
}

/**
 * 🧹 Rewrite sticker pack & author metadata (works inside ephemeral/group chats)
 */
export async function stickerReply({ sock, msg, from, text }) {
    await sock.sendMessage(from, {
        react: { text: '⏳', key: msg.key }
    }).catch(() => {})

    try {
        const { contextInfo, quoted } = getMessageParts(msg)
        if (!quoted?.stickerMessage) {
            await sock.sendMessage(from, { react: { text: '⚠️', key: msg.key } }).catch(() => {})
            return await sock.sendMessage(from, {
                text: `✨ *Ubah Pack Stiker*\n> \`.rstkr pack|author\` sambil reply stiker\n> Contoh: \`.rstkr Stevia|Sticker\``
            }, { quoted: msg })
        }

        const buffer = await downloadMediaMessage(
            {
                key: {
                    remoteJid: from,
                    id: contextInfo?.stanzaId,
                    participant: contextInfo?.participant
                },
                message: { stickerMessage: quoted.stickerMessage }
            },
            'buffer',
            {},
            { logger: sock.logger }
        )

        let pack = 'Stevia'
        let author = 'Sticker'

        if (text && String(text).trim()) {
            const parts = String(text).split('|').map(s => s.trim())
            if (parts[0]) pack = parts[0]
            if (parts[1]) author = parts[1]
        }

        const isAnimated = Boolean(quoted.stickerMessage?.isAnimated)
        console.log(`🎨 Membuat sticker baru: pack="${pack}", author="${author}", animated=${isAnimated}`)
        const sticker = new Sticker(buffer, {
            pack,
            author,
            type: 'full',
            quality: 80,
            animated: isAnimated
        })

        const stickerBuffer = await sticker.toBuffer()
        await sock.sendMessage(from, { sticker: stickerBuffer }, { quoted: msg })

        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        }).catch(() => {})
    } catch (err) {
        console.error('❌ Error stickerReply:', err)
        await sock.sendMessage(from, {
            react: { text: '❌', key: msg.key }
        }).catch(() => {})
        await sock.sendMessage(from, {
            text: `⚠️ Gagal memproses stiker.`
        }, { quoted: msg })
    }
}

function wrapLinesForAudioSticker(rawText, maxCharsPerLine = 11) {
    const words = String(rawText || '').trim().split(/\s+/).filter(Boolean);
    const lines = [];
    let current = '';
    for (const word of words) {
        if (!current) {
            current = word;
        } else if ((current + ' ' + word).length <= maxCharsPerLine) {
            current += ' ' + word;
        } else {
            lines.push(current);
            current = word;
        }
    }
    if (current) lines.push(current);
    return lines.slice(0, 8);
}

async function renderTextStickerPng(text, outPngPath) {
    const lines = wrapLinesForAudioSticker(text.toUpperCase(), 11);
    const count = Math.max(1, lines.length);
    const fontSize = count <= 2 ? 72 : count <= 4 ? 58 : count <= 6 ? 48 : 40;
    const lineHeight = Math.round(fontSize * 1.18);
    const totalHeight = count * lineHeight;
    const startY = Math.round((512 - totalHeight) / 2 + fontSize * 0.82);

    const textElements = lines.map((line, i) => {
        const y = startY + i * lineHeight;
        return `<text x="256" y="${y}" text-anchor="middle" fill="#182C2E" font-family="Noto Sans Display, sans-serif" font-size="${fontSize}" font-weight="800" letter-spacing="1">${escapeXml(line)}</text>`;
    }).join('\n');

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
        <rect width="512" height="512" fill="#FFFFFF"/>
        ${textElements}
    </svg>`;

    await sharp(Buffer.from(svg)).png().toFile(outPngPath);
}

const MAX_SOUND_STICKER_BYTES = 950_000
const MAX_SOUND_STICKER_SECONDS = 28

/**
 * Encode any audio/video file into a WhatsApp-compliant Ogg Opus sound buffer
 * (<= 950 KB, <= 28 seconds) for native Baileys 7.3.1 sound stickers.
 */
async function encodeStickerSoundOpus(inputPath, outOggPath, maxSeconds = MAX_SOUND_STICKER_SECONDS) {
    const durationSec = Math.min(MAX_SOUND_STICKER_SECONDS, Math.max(1, maxSeconds))
    const bitrates = ['48k', '32k', '24k']

    for (const bitrate of bitrates) {
        await execFilePromise('ffmpeg', [
            '-y',
            '-i', inputPath,
            '-vn',
            '-t', String(durationSec),
            '-ac', '1',
            '-ar', '48000',
            '-c:a', 'libopus',
            '-b:a', bitrate,
            '-vbr', 'on',
            '-application', 'audio',
            outOggPath
        ], { timeout: 60_000 })

        if (await fs.pathExists(outOggPath)) {
            const stat = await fs.stat(outOggPath)
            if (stat.size > 0 && stat.size <= MAX_SOUND_STICKER_BYTES) {
                return await fs.readFile(outOggPath)
            }
        }
    }

    // Fallback: trim shorter if still > 950 KB
    await execFilePromise('ffmpeg', [
        '-y',
        '-i', inputPath,
        '-vn',
        '-t', '15',
        '-ac', '1',
        '-ar', '48000',
        '-c:a', 'libopus',
        '-b:a', '24k',
        outOggPath
    ], { timeout: 60_000 })

    const buf = await fs.readFile(outOggPath)
    if (!buf.length || buf.length > 999_000) {
        throw new Error('Ukuran audio melebihi batas stiker suara (1 MB).')
    }
    return buf
}

async function synthesizeIndonesianTts(text, outOggPath, tempFiles = []) {
    const clean = String(text || '').trim().slice(0, 200)
    if (!clean) return null
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(clean)}&tl=id&client=tw-ob`
    const res = await fetch(url, {
        headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
    })
    if (!res.ok) throw new Error(`TTS HTTP ${res.status}`)
    const mp3Buf = Buffer.from(await res.arrayBuffer())
    const mp3Path = path.join(tmpDir, `tts_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.mp3`)
    tempFiles.push(mp3Path)
    await fs.writeFile(mp3Path, mp3Buf)
    return await encodeStickerSoundOpus(mp3Path, outOggPath, 28)
}

async function downloadMusicSnippetOpus(query, outOggPath, tempFiles = []) {
    let track = {
        title: query,
        url: null,
        thumbnail: null,
        uploader: '-',
        duration: 0,
        timestamp: '-'
    }

    try {
        const tracks = await searchYouTubeTracks(query, 1)
        if (tracks.length) {
            track = tracks[0]
        }
    } catch (err) {
        console.warn('⚠️ yt-search gagal untuk stiker musik, lanjut ke SoundCloud:', err.message)
    }

    const dl = await downloadAudioSmart({ url: track.url, title: track.title || query })
    const rawAudioPath = dl.filePath
    tempFiles.push(rawAudioPath)
    if (!track.thumbnail && dl.thumbnail) track.thumbnail = dl.thumbnail
    if ((!track.title || track.title === query) && dl.title) track.title = dl.title
    if (!track.url && dl.url) track.url = dl.url

    const soundBuffer = await encodeStickerSoundOpus(rawAudioPath, outOggPath, 28)
    return { soundBuffer, track }
}

function decodeHtmlEntities(str = '') {
    return String(str)
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&#x27;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .trim()
}

export async function searchMyInstantsSounds(query, limit = 8) {
    const clean = String(query || '').trim()
    if (!clean) return []

    const searchUrl = `https://www.myinstants.com/en/search/?name=${encodeURIComponent(clean)}`
    const res = await axios.get(searchUrl, {
        timeout: 15_000,
        headers: {
            'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            'Accept-Language': 'en-US,en;q=0.9'
        },
        responseType: 'text'
    })

    const html = typeof res.data === 'string' ? res.data : ''
    const blocks = html.split(/<div[^>]+class="instant"[^>]*>/i).slice(1)
    const results = []

    for (const block of blocks) {
        const playMatch = block.match(/play\('([^']+\.mp3)'/i)
        if (!playMatch) continue
        const relPath = playMatch[1]
        if (!relPath.startsWith('/media/sounds/')) continue

        const mp3Url = new URL(relPath, 'https://www.myinstants.com').toString()
        if (!mp3Url.startsWith('https://www.myinstants.com/media/sounds/')) continue

        const titleMatch = block.match(/class="instant-link[^"]*"[^>]*>([^<]+)</i)
        const title = decodeHtmlEntities(titleMatch ? titleMatch[1] : clean) || clean

        results.push({ title, url: mp3Url })
        if (results.length >= limit) break
    }

    return results
}

async function downloadMyInstantsSoundOpus(query, outOggPath, tempFiles = []) {
    const results = await searchMyInstantsSounds(query, 8)
    if (!results.length) {
        throw new Error(`Sound "${query}" tidak ditemukan di MyInstants.`)
    }

    // Prefer exact or starts-with title match; otherwise take top MyInstants result
    const qLower = String(query || '').trim().toLowerCase()
    const chosen =
        results.find(r => r.title.toLowerCase() === qLower) ||
        results.find(r => r.title.toLowerCase().startsWith(qLower)) ||
        results[0]

    const dlRes = await axios.get(chosen.url, {
        responseType: 'arraybuffer',
        timeout: 15_000,
        maxContentLength: 10 * 1024 * 1024,
        headers: {
            'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            'Referer': 'https://www.myinstants.com/'
        }
    })

    const buf = Buffer.from(dlRes.data)
    if (!buf.length) {
        throw new Error('File audio MyInstants kosong.')
    }

    const mp3Path = path.join(tmpDir, `myinstants_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.mp3`)
    tempFiles.push(mp3Path)
    await fs.writeFile(mp3Path, buf)

    const soundBuffer = await encodeStickerSoundOpus(mp3Path, outOggPath, 28)
    return { soundBuffer, title: chosen.title, url: chosen.url }
}

async function resolveRstAudioSound(cleanText, audioOutPath, tempFiles = []) {
    if (/^tts\s+/i.test(cleanText)) {
        const soundBuffer = await synthesizeIndonesianTts(cleanText.replace(/^tts\s+/i, ''), audioOutPath, tempFiles)
        return { soundBuffer, author: 'Stiker Suara' }
    }

    // 1. Prioritize meme sounds from MyInstants (e.g. .rstaudio fahh)
    try {
        const meme = await downloadMyInstantsSoundOpus(cleanText, audioOutPath, tempFiles)
        if (meme.soundBuffer?.length) {
            return { soundBuffer: meme.soundBuffer, author: meme.title.slice(0, 32) || 'Meme Sound' }
        }
    } catch (memeErr) {
        console.warn('⚠️ MyInstants tidak ketemu untuk .rstaudio, lanjut ke musik/TTS:', memeErr.message)
    }

    // 2. Fallback to music search (SoundCloud / YouTube)
    try {
        const music = await downloadMusicSnippetOpus(cleanText, audioOutPath, tempFiles)
        if (music.soundBuffer?.length) {
            return { soundBuffer: music.soundBuffer, author: 'Stiker Musik' }
        }
    } catch (musicErr) {
        console.warn('⚠️ Lagu tidak ketemu untuk .rstaudio, fallback ke TTS:', musicErr.message)
    }

    // 3. Final fallback to Indonesian TTS
    const soundBuffer = await synthesizeIndonesianTts(cleanText, audioOutPath, tempFiles)
    return { soundBuffer, author: 'Stiker Suara' }
}

async function renderMusicCoverPng(title, thumbUrl, outPngPath) {
    const safeTitle = escapeXml(String(title || 'STIKER MUSIK').slice(0, 32))
    let bgBuffer = null
    if (thumbUrl) {
        try {
            const res = await axios.get(thumbUrl, { responseType: 'arraybuffer', timeout: 15_000 })
            bgBuffer = await sharp(Buffer.from(res.data))
                .resize(512, 512, { fit: 'cover' })
                .png()
                .toBuffer()
        } catch {}
    }

    if (!bgBuffer) {
        const fallbackSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">
            <defs>
                <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stop-color="#0F172A"/>
                    <stop offset="100%" stop-color="#1E3A5F"/>
                </linearGradient>
            </defs>
            <rect width="512" height="512" fill="url(#g)"/>
            <circle cx="256" cy="220" r="95" fill="#1E293B" stroke="#38BDF8" stroke-width="5"/>
            <text x="256" y="248" text-anchor="middle" fill="#38BDF8" font-family="Noto Sans Display, sans-serif" font-size="82" font-weight="700">♪</text>
            <text x="256" y="405" text-anchor="middle" fill="#FFFFFF" font-family="Noto Sans Display, sans-serif" font-size="30" font-weight="700">${safeTitle}</text>
        </svg>`
        await sharp(Buffer.from(fallbackSvg)).png().toFile(outPngPath)
        return
    }

    const overlaySvg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">
        <defs>
            <linearGradient id="scrim" x1="0" y1="0" x2="0" y2="1">
                <stop offset="55%" stop-color="#000000" stop-opacity="0"/>
                <stop offset="100%" stop-color="#000000" stop-opacity="0.82"/>
            </linearGradient>
        </defs>
        <rect width="512" height="512" fill="url(#scrim)"/>
        <text x="256" y="476" text-anchor="middle" fill="#FFFFFF" font-family="Noto Sans Display, sans-serif" font-size="24" font-weight="700">${safeTitle}</text>
    </svg>`

    await sharp(bgBuffer)
        .composite([{ input: Buffer.from(overlaySvg), top: 0, left: 0 }])
        .png()
        .toFile(outPngPath)
}

/**
 * 🔊 Create Native WhatsApp Sound / Music Sticker (ikon speaker mute/unmute di stiker)
 * Supports:
 * - Video (reply/send): animated WebP + embedded audio from video
 * - Audio/VN (reply/send): image/text/cover + embedded audio
 * - Music search (.stkmusik <judul> or reply image/video/sticker + .stkmusik <judul>)
 * - Text TTS (.stkaudio <teks> or reply image/sticker + <teks>)
 */
export async function stikerAudio({ sock, msg, from, text = '', isMusicMode = false }) {
    await sock.sendMessage(from, {
        react: { text: '⏳', key: msg.key }
    }).catch(() => {})

    const tempFiles = []

    try {
        const { content, quoted } = getMessageParts(msg)
        const cleanText = String(text || '').trim()

        const hasAudio = Boolean(quoted?.audioMessage || content?.audioMessage)
        const hasVideo = Boolean(quoted?.videoMessage || content?.videoMessage)
        const hasImage = Boolean(quoted?.imageMessage || content?.imageMessage)
        const hasSticker = Boolean(quoted?.stickerMessage)

        if (!hasAudio && !hasVideo && !hasImage && !hasSticker && !cleanText) {
            return await sock.sendMessage(from, {
                text: isMusicMode
                    ? `🎵 *Stiker Musik*
> \`.stkmusik <judul lagu>\` ambil cover & audio
> \`.stkmusik <judul>\` sambil reply media
> \`.stkmusik\` sambil reply video/audio`
                    : `🔊 *Stiker Suara*
> \`.stkaudio\` reply video jadi stiker bersuara
> \`.stkaudio [teks]\` reply audio/VN
> \`.stkaudio <teks>\` teks + suara AI
> \`.stkmusik <judul lagu>\` stiker musik YT`
            }, { quoted: msg })
        }

        const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
        const stickerPngPath = path.join(tmpDir, `stkaudio_${stamp}.png`)
        const stickerWebpPath = path.join(tmpDir, `stkaudio_${stamp}.webp`)
        const audioOutPath = path.join(tmpDir, `stkaudio_${stamp}.ogg`)
        tempFiles.push(stickerPngPath, stickerWebpPath, audioOutPath)

        let isVideoSource = false
        let soundBuffer = null
        let musicTrack = null

        // 1. Prepare Native Sound Buffer (Ogg Opus <= 950KB, <= 28s)
        if (hasAudio) {
            const rawAudioPath = await downloadAndSaveMessage({ sock, msg, from, type: 'audio' })
            if (!rawAudioPath) throw new Error('Audio gagal diunduh.')
            tempFiles.push(rawAudioPath)
            soundBuffer = await encodeStickerSoundOpus(rawAudioPath, audioOutPath, 28)
        } else if (isMusicMode && cleanText) {
            const musicRes = await downloadMusicSnippetOpus(cleanText, audioOutPath, tempFiles)
            soundBuffer = musicRes.soundBuffer
            musicTrack = musicRes.track
        } else if (hasVideo) {
            isVideoSource = true
            const vidPath = await downloadAndSaveMessage({ sock, msg, from, type: 'video' })
            if (!vidPath) throw new Error('Video gagal diunduh.')
            tempFiles.push(vidPath)

            // Extract embedded audio track from video
            try {
                soundBuffer = await encodeStickerSoundOpus(vidPath, audioOutPath, 28)
            } catch (err) {
                console.warn('⚠️ Video tidak memiliki audio valid untuk stiker suara:', err.message)
            }

            // Convert video to 512x512 animated WebP
            await execFilePromise('ffmpeg', [
                '-y',
                '-i', vidPath,
                '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,fps=12,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
                '-loop', '0',
                '-t', '6',
                '-an',
                '-vsync', '0',
                '-c:v', 'libwebp',
                '-q:v', '65',
                stickerWebpPath
            ], { timeout: 90_000 })
        } else if (cleanText) {
            soundBuffer = await synthesizeIndonesianTts(cleanText, audioOutPath, tempFiles)
        }

        // 2. Prepare Sticker Visual (if not already built from video)
        if (!isVideoSource) {
            if (hasVideo) {
                // Case: replied video + .stkmusik <judul> or replied video + audio
                isVideoSource = true
                const vidPath = await downloadAndSaveMessage({ sock, msg, from, type: 'video' })
                if (!vidPath) throw new Error('Video gagal diunduh.')
                tempFiles.push(vidPath)

                await execFilePromise('ffmpeg', [
                    '-y',
                    '-i', vidPath,
                    '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,fps=12,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
                    '-loop', '0',
                    '-t', '6',
                    '-an',
                    '-vsync', '0',
                    '-c:v', 'libwebp',
                    '-q:v', '65',
                    stickerWebpPath
                ], { timeout: 90_000 })
            } else if (hasImage) {
                const imgPath = await downloadAndSaveMessage({ sock, msg, from, type: 'image' })
                if (!imgPath) throw new Error('Gambar gagal diunduh.')
                tempFiles.push(imgPath)
                await sharp(imgPath)
                    .resize(512, 512, { fit: 'cover' })
                    .png()
                    .toFile(stickerPngPath)
            } else if (hasSticker) {
                const stPath = await downloadAndSaveMessage({ sock, msg, from, type: 'sticker' })
                if (!stPath) throw new Error('Stiker gagal diunduh.')
                tempFiles.push(stPath)
                await sharp(stPath)
                    .resize(512, 512, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 0 } })
                    .png()
                    .toFile(stickerPngPath)
            } else if (musicTrack) {
                await renderMusicCoverPng(musicTrack.title, musicTrack.thumbnail, stickerPngPath)
            } else if (isMusicMode) {
                await renderMusicCoverPng(cleanText || 'STIKER MUSIK', null, stickerPngPath)
            } else {
                const displayText = cleanText || 'STIKER SUARA'
                await renderTextStickerPng(displayText, stickerPngPath)
            }

            if (!isVideoSource) {
                await execFilePromise('ffmpeg', [
                    '-y',
                    '-loop', '1',
                    '-i', stickerPngPath,
                    '-t', '0.5',
                    '-vf', 'fps=4,scale=512:512',
                    '-loop', '0',
                    '-c:v', 'libwebp',
                    '-q:v', '75',
                    stickerWebpPath
                ], { timeout: 60_000 })
            }
        }

        const stickerAuthor = (isMusicMode || musicTrack) ? 'Stiker Musik' : 'Stiker Suara'
        const sticker = new Sticker(await fs.readFile(stickerWebpPath), {
            pack: 'Stevia',
            author: stickerAuthor,
            type: 'full',
            categories: ['🔊', '🎵'],
            quality: 75,
            animated: true
        })
        const stickerBuffer = await sticker.toBuffer()

        if (!soundBuffer || !soundBuffer.length) {
            throw new Error('Tidak ada audio valid untuk disematkan ke stiker.')
        }

        // Send TRUE native WhatsApp sound sticker (ikon speaker mute/unmute di stiker)
        await sock.sendMessage(from, {
            sticker: stickerBuffer,
            sound: soundBuffer
        }, { quoted: msg })

        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        }).catch(() => {})
    } catch (err) {
        console.error('❌ Error stikerAudio:', err)
        await sock.sendMessage(from, {
            react: { text: '❌', key: msg.key }
        }).catch(() => {})
        await sock.sendMessage(from, {
            text: `⚠️ *${isMusicMode ? 'Stiker Musik' : 'Stiker Suara'} Gagal*\n\n${err.message || 'Gagal memproses stiker bersuara.'}`
        }, { quoted: msg })
    } finally {
        await safeUnlinkFiles(tempFiles)
    }
}

export async function stikerMusik(params) {
    return stikerAudio({ ...params, isMusicMode: true })
}

const RST_AUDIO_TTL = 5 * 60 * 1000
const pendingRstAudioSessions = new Map()

function cleanupRstAudioSessions() {
    const now = Date.now()
    for (const [key, session] of pendingRstAudioSessions.entries()) {
        if (now - session.createdAt > RST_AUDIO_TTL) {
            safeUnlinkFiles([session.visualPath, session.audioPath]).catch(() => {})
            pendingRstAudioSessions.delete(key)
        }
    }
}

async function buildStickerWebpFromVisual(visualPath, visualType, outWebpPath) {
    if (visualType === 'video') {
        return await encodeAnimatedWebpSticker(visualPath, outWebpPath)
    }

    if (visualType === 'sticker') {
        const meta = await sharp(visualPath, { animated: true }).metadata().catch(() => ({}))
        const isAnimated = Boolean(meta?.pages && meta.pages > 1)
        if (isAnimated) {
            return await fs.readFile(visualPath)
        }
    }

    const tempPng = `${outWebpPath}.png`
    try {
        await sharp(visualPath)
            .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
            .png()
            .toFile(tempPng)

        await execFilePromise('ffmpeg', [
            '-y',
            '-loop', '1',
            '-i', tempPng,
            '-t', '0.5',
            '-vf', 'fps=4,scale=512:512',
            '-loop', '0',
            '-c:v', 'libwebp',
            '-q:v', '75',
            outWebpPath
        ], { timeout: 60_000 })

        return await fs.readFile(outWebpPath)
    } finally {
        await safeUnlinkFiles([tempPng])
    }
}

async function sendCombinedSoundSticker({ sock, msg, from, visualPath, visualType, soundBuffer, author = 'Stiker Suara' }) {
    const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    const webpPath = path.join(tmpDir, `rstaudio_${stamp}.webp`)
    try {
        const rawWebp = await buildStickerWebpFromVisual(visualPath, visualType, webpPath)
        const sticker = new Sticker(rawWebp, {
            pack: 'Stevia',
            author,
            type: 'full',
            categories: ['🔊', '🎵'],
            quality: 75,
            animated: true
        })
        const stickerBuffer = await sticker.toBuffer()

        await sock.sendMessage(from, {
            sticker: stickerBuffer,
            sound: soundBuffer
        }, { quoted: msg })
    } finally {
        await safeUnlinkFiles([webpPath])
    }
}

/**
 * 🔊 Reply stiker/gambar/video lalu tambahkan suara/lagu:
 * - Reply stiker/gambar/video + `.rstaudio <judul lagu / teks suara>`
 * - Reply stiker/gambar/video + `.rstaudio` -> kirim/reply audio sendiri
 * - Reply audio/VN + `.rstaudio` -> kirim/reply stiker/gambar/video
 */
export async function replyStickerAudio({ sock, msg, from, sender = '', text = '' }) {
    cleanupRstAudioSessions()
    const cleanText = String(text || '').trim()
    const sessionKey = `${from}:${sender || from}`

    if (/^(batal|cancel|reset)$/i.test(cleanText)) {
        const old = pendingRstAudioSessions.get(sessionKey)
        if (old) {
            await safeUnlinkFiles([old.visualPath, old.audioPath])
            pendingRstAudioSessions.delete(sessionKey)
        }
        return await sock.sendMessage(from, {
            text: '✅ Sesi *.rstaudio* dibatalkan.'
        }, { quoted: msg })
    }

    const { content, quoted } = getMessageParts(msg)
    const hasSticker = Boolean(quoted?.stickerMessage || content?.stickerMessage)
    const hasImage = Boolean(quoted?.imageMessage || content?.imageMessage)
    const hasVideo = Boolean(quoted?.videoMessage || content?.videoMessage)
    const hasAudio = Boolean(quoted?.audioMessage || content?.audioMessage)
    const hasVisual = hasSticker || hasImage || hasVideo

    const visualType = hasSticker ? 'sticker' : (hasImage ? 'image' : (hasVideo ? 'video' : null))
    const pending = pendingRstAudioSessions.get(sessionKey)

    // No media & no text & no pending session -> show clear guide
    if (!hasVisual && !hasAudio && !cleanText) {
        return await sock.sendMessage(from, {
            text: `🎧 *Reply Stiker Audio*
> \`.rstaudio <sound>\` reply stiker/gambar/video
> \`.rstaudio tts <teks>\` pakai suara AI
> \`.rstaudio\` lalu kirim audio atau stiker
> \`.rstaudio batal\` batalkan sesi`
        }, { quoted: msg })
    }

    await sock.sendMessage(from, {
        react: { text: '⏳', key: msg.key }
    }).catch(() => {})

    const tempFiles = []
    try {
        const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
        const audioOutPath = path.join(tmpDir, `rstaudio_${stamp}.ogg`)
        tempFiles.push(audioOutPath)

        // CASE 1: Complete pending VISUAL session using uploaded audio or song/TTS text
        if (pending?.mode === 'await_audio' && (hasAudio || cleanText)) {
            let soundBuffer = null
            let author = 'Stiker Suara'

            if (hasAudio) {
                const rawAudio = await downloadAndSaveMessage({ sock, msg, from, type: 'audio' })
                if (!rawAudio) throw new Error('Audio gagal diunduh.')
                tempFiles.push(rawAudio)
                soundBuffer = await encodeStickerSoundOpus(rawAudio, audioOutPath, 28)
            } else {
                const resolved = await resolveRstAudioSound(cleanText, audioOutPath, tempFiles)
                soundBuffer = resolved.soundBuffer
                author = resolved.author
            }

            if (!soundBuffer?.length) throw new Error('Audio gagal diproses.')

            await sendCombinedSoundSticker({
                sock, msg, from,
                visualPath: pending.visualPath,
                visualType: pending.visualType,
                soundBuffer,
                author
            })

            await safeUnlinkFiles([pending.visualPath])
            pendingRstAudioSessions.delete(sessionKey)
            return await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {})
        }

        // CASE 2: Complete pending AUDIO session using replied/sent sticker/image/video
        if (pending?.mode === 'await_visual' && hasVisual) {
            const visualPath = await downloadAndSaveMessage({ sock, msg, from, type: visualType })
            if (!visualPath) throw new Error('Media visual gagal diunduh.')
            tempFiles.push(visualPath)

            const soundBuffer = await fs.readFile(pending.audioPath)
            await sendCombinedSoundSticker({
                sock, msg, from,
                visualPath,
                visualType,
                soundBuffer,
                author: 'Stiker Suara'
            })

            await safeUnlinkFiles([pending.audioPath])
            pendingRstAudioSessions.delete(sessionKey)
            return await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {})
        }

        // CASE 3: Replied/sent visual + song name or TTS text right away!
        if (hasVisual && cleanText) {
            const visualPath = await downloadAndSaveMessage({ sock, msg, from, type: visualType })
            if (!visualPath) throw new Error('Stiker/gambar gagal diunduh.')
            tempFiles.push(visualPath)

            const { soundBuffer, author } = await resolveRstAudioSound(cleanText, audioOutPath, tempFiles)

            if (!soundBuffer?.length) throw new Error('Audio gagal diproses.')

            await sendCombinedSoundSticker({
                sock, msg, from,
                visualPath,
                visualType,
                soundBuffer,
                author
            })

            return await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {})
        }

        // CASE 4: Replied/sent visual with NO text -> wait for user's uploaded audio
        if (hasVisual && !cleanText) {
            const visualPath = await downloadAndSaveMessage({ sock, msg, from, type: visualType })
            if (!visualPath) throw new Error('Stiker/gambar gagal diunduh.')

            if (pending) await safeUnlinkFiles([pending.visualPath, pending.audioPath])
            pendingRstAudioSessions.set(sessionKey, {
                mode: 'await_audio',
                visualPath,
                visualType,
                createdAt: Date.now()
            })

            await sock.sendMessage(from, { react: { text: '🎧', key: msg.key } }).catch(() => {})
            return await sock.sendMessage(from, {
                text: `✅ *${visualType === 'sticker' ? 'Stiker' : (visualType === 'image' ? 'Gambar' : 'Video')}* tersimpan!\n\nSekarang kirim atau reply *audio / voice note* kamu sendiri (langsung kirim saja atau reply dengan *.rstaudio*).\nKetik *.rstaudio batal* untuk membatalkan.`
            }, { quoted: msg })
        }

        // CASE 5: Replied/sent audio with NO visual -> wait for user's sticker/image/video
        if (hasAudio && !hasVisual) {
            const rawAudio = await downloadAndSaveMessage({ sock, msg, from, type: 'audio' })
            if (!rawAudio) throw new Error('Audio gagal diunduh.')
            tempFiles.push(rawAudio)

            const savedOggPath = path.join(tmpDir, `rstaudio_saved_${stamp}.ogg`)
            await encodeStickerSoundOpus(rawAudio, savedOggPath, 28)

            if (pending) await safeUnlinkFiles([pending.visualPath, pending.audioPath])
            pendingRstAudioSessions.set(sessionKey, {
                mode: 'await_visual',
                audioPath: savedOggPath,
                createdAt: Date.now()
            })

            await sock.sendMessage(from, { react: { text: '🖼️', key: msg.key } }).catch(() => {})
            return await sock.sendMessage(from, {
                text: '✅ *Audio* tersimpan!\n\nSekarang kirim atau reply *stiker / gambar / video* yang ingin diberi suara ini (langsung kirim saja atau reply dengan *.rstaudio*).\nKetik *.rstaudio batal* untuk membatalkan.'
            }, { quoted: msg })
        }

        // CASE 6: Only text (no visual & no pending session) -> explain
        await sock.sendMessage(from, { react: { text: '⚠️', key: msg.key } }).catch(() => {})
        return await sock.sendMessage(from, {
            text: `⚠️ Balas stiker/gambar/video lalu ketik \`.rstaudio ${cleanText}\``
        }, { quoted: msg })
    } catch (err) {
        console.error('❌ Error replyStickerAudio:', err)
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {})
        await sock.sendMessage(from, {
            text: `⚠️ *Stiker Audio Gagal*\n\n${err.message || 'Gagal membuat stiker bersuara.'}`
        }, { quoted: msg })
    } finally {
        await safeUnlinkFiles(tempFiles)
    }
}

export async function handlePendingRstAudio({ sock, msg, from, sender = '', unwrappedMsg }) {
    cleanupRstAudioSessions()
    const sessionKey = `${from}:${sender || from}`
    const pending = pendingRstAudioSessions.get(sessionKey)
    if (!pending) return false

    const hasAudio = Boolean(unwrappedMsg?.audioMessage)
    const hasVisual = Boolean(unwrappedMsg?.stickerMessage || unwrappedMsg?.imageMessage || unwrappedMsg?.videoMessage)

    if ((pending.mode === 'await_audio' && hasAudio) || (pending.mode === 'await_visual' && hasVisual)) {
        await replyStickerAudio({ sock, msg, from, sender, text: '' })
        return true
    }

    return false
}

function resolveUrlFromMsgOrQuoted(rawArgsText = '', msg = null) {
    const direct = extractUrlsFromText(rawArgsText)
    if (direct.length) return direct[0]

    const { quoted } = getMessageParts(msg)
    const quotedText = String(
        quoted?.conversation ||
        quoted?.extendedTextMessage?.text ||
        quoted?.imageMessage?.caption ||
        quoted?.videoMessage?.caption ||
        quoted?.documentMessage?.caption ||
        ''
    )
    const fromQuoted = extractUrlsFromText(quotedText)
    return fromQuoted[0] || ''
}

export async function cekLinkCommand({ sock, msg, from, text = '' }) {
    const cleanInput = String(text || '').replace(/^[!.\/#](?:ceklink|checklink)\b/i, '').trim()
    const targetUrl = resolveUrlFromMsgOrQuoted(cleanInput, msg)

    if (!targetUrl) {
        return sock.sendMessage(from, {
            text: `🔍 *Cek Keamanan Link*\n> Kirim atau reply pesan yang ada link-nya.\n> Contoh: \`.ceklink https://bit.ly/contoh\`\n\n> 📋 Perintah bot: \`.menu\``
        }, { quoted: msg })
    }

    await sock.sendMessage(from, { react: { text: '🔍', key: msg.key } }).catch(() => {})
    try {
        const report = await inspectUrlSafety(targetUrl)
        const replyText = formatLinkInspectionReply(report, { isAuto: false })
        await sock.sendMessage(from, { text: replyText }, { quoted: msg })
        const reactIcon = report.severity === 'danger' ? '🚨' : (report.severity === 'warning' ? '⚠️' : '✅')
        await sock.sendMessage(from, { react: { text: reactIcon, key: msg.key } }).catch(() => {})
    } catch (err) {
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {})
        await sock.sendMessage(from, {
            text: `⚠️ *Cek Link Gagal*\n> ${err.message || 'Tidak bisa memeriksa link tersebut.'}`
        }, { quoted: msg })
    }
}

export async function shortLinkCommand({ sock, msg, from, text = '' }) {
    const cleanInput = String(text || '').replace(/^[!.\/#](?:short|shortlink|shorten)\b/i, '').trim()
    const targetUrl = resolveUrlFromMsgOrQuoted(cleanInput, msg)

    if (!targetUrl) {
        return sock.sendMessage(from, {
            text: `🔗 *Perpendek Link*\n> Kirim atau reply pesan yang ada link-nya.\n> Contoh: \`.short https://contoh.com/halaman-panjang\`\n> Atau reply link lalu tulis \`stevia short link ini\``
        }, { quoted: msg })
    }

    await sock.sendMessage(from, { react: { text: '⏳', key: msg.key } }).catch(() => {})
    try {
        const res = await shortenUrlWithFallback(targetUrl)
        const origPreview = res.originalUrl.length > 75 ? `${res.originalUrl.slice(0, 72)}...` : res.originalUrl
        await sock.sendMessage(from, {
            text: `🔗 *Link Berhasil Diperpendek*\n> Shortlink: *${res.shortUrl}*\n> Asal: _${origPreview}_\n> Layanan: ${res.provider}\n\n> 📋 Perintah bot: \`.menu\``
        }, { quoted: msg })
        await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {})
    } catch (err) {
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {})
        await sock.sendMessage(from, {
            text: `⚠️ *Gagal Perpendek Link*\n> ${err.message || 'Terjadi kesalahan saat memendekkan link.'}`
        }, { quoted: msg })
    }
}

function sanitizePdfFilename(raw = '') {
    const clean = String(raw || '')
        .replace(/[^a-zA-Z0-9\s._-]/g, ' ')
        .replace(/\s+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 48)
    return clean ? (clean.toLowerCase().endsWith('.pdf') ? clean : `${clean}.pdf`) : `Stevia_Foto_${new Date().toISOString().slice(0, 10)}.pdf`
}

export async function imgToPdfCommand({ sock, msg, from, sender = '', text = '', unwrappedMsg = null, mode = 'auto', title = '' }) {
    const senderJid = msg?.key?.participant || msg?.key?.remoteJid || sender || from
    const cleanArg = String(title || String(text || '').replace(/^[!.\/#](?:img2pdf|topdf|fotopdf|selesai)\b/i, '')).trim()
    const subLower = cleanArg.toLowerCase()

    const effectiveMode = mode !== 'auto'
        ? mode
        : (/^(?:mulai|start|kumpul(?:in)?|collect)\b/i.test(subLower)
            ? 'start'
            : (/^(?:batal|cancel|reset|hapus)\b/i.test(subLower)
                ? 'cancel'
                : 'build'))

    if (effectiveMode === 'cancel') {
        const cancelled = cancelPdfSession(from, senderJid)
        return sock.sendMessage(from, {
            text: cancelled
                ? '🗑️ *Sesi Foto ke PDF Dibatalkan*\n> Antrean foto sudah dikosongkan.'
                : 'ℹ️ Belum ada sesi pengumpulan foto PDF yang aktif.'
        }, { quoted: msg })
    }

    if (effectiveMode === 'start') {
        const titleOnly = cleanArg.replace(/^(?:mulai|start|kumpul(?:in)?|collect)\s*/i, '').trim()
        const existingCount = startPdfSession(from, senderJid, titleOnly)
        return sock.sendMessage(from, {
            text: `📄 *Mode Foto ke PDF Aktif*\n> Kirim semua foto yang mau digabung secara berurutan${existingCount ? ` (sudah masuk *${existingCount}* foto terbaru)` : ''}.\n> Kalau sudah semua, balas \`stevia selesai\` atau \`stevia jadiin pdf\`.\n> Batal: \`stevia batal pdf\``
        }, { quoted: msg })
    }

    const { items, customTitle } = collectPhotoSourcesForPdf({
        chatId: from,
        senderJid,
        msg,
        unwrappedMsg
    })

    if (!items.length) {
        startPdfSession(from, senderJid, cleanArg)
        return sock.sendMessage(from, {
            text: `📄 *Foto ke PDF*\n> Belum ada foto yang terkumpul.\n> Kirim foto-foto kamu sekarang secara berurutan (aku kasih reaksi 📄 tiap foto masuk), lalu ketik \`stevia selesai\` atau \`stevia jadiin pdf\`!\n> _(Atau kirim beberapa foto berurutan dulu, baru ketik \`stevia jadiin pdf\`)_`
        }, { quoted: msg })
    }

    await sock.sendMessage(from, { react: { text: '⏳', key: msg.key } }).catch(() => {})
    try {
        const { buffer, pageCount } = await buildPdfFromCollectedItems(sock, items)
        const fileName = sanitizePdfFilename(
            (/^(?:selesai|done|buat|ok|oke)$/i.test(cleanArg) ? '' : cleanArg) || customTitle
        )
        clearConsumedPdfPhotos(from, senderJid)

        await sock.sendMessage(from, {
            document: buffer,
            mimetype: 'application/pdf',
            fileName,
            caption: `📄 *Foto Berhasil Jadi PDF*\n> File: *${fileName}*\n> Total halaman: *${pageCount} foto*\n\n> 📋 Perintah bot: \`.menu\``
        }, { quoted: msg })

        await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {})
    } catch (err) {
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {})
        await sock.sendMessage(from, {
            text: `⚠️ *Gagal Membuat PDF*\n> ${err.message || 'Gagal menggabungkan foto ke PDF.'}`
        }, { quoted: msg })
    }
}

export async function qrCodeCommand({ sock, msg, from, args = [], text = '' }) {
    const { quoted } = getMessageParts(msg);
    const quotedText = quoted?.conversation
        || quoted?.extendedTextMessage?.text
        || quoted?.imageMessage?.caption
        || quoted?.videoMessage?.caption
        || '';
    const argText = Array.isArray(args) ? args.join(' ').trim() : String(args || '').trim();
    const fallbackText = String(text || '').replace(/^[!.\/#](?:qr|qrcode)\b/i, '').trim();
    const payload = (argText || fallbackText || quotedText).trim();

    if (!payload) {
        return sock.sendMessage(from, {
            text: [
                '🔳 *BUAT QR CODE*',
                '> Format: `.qr <link atau teks>` (atau reply pesan)',
                '> Contoh: `.qr https://mrabot.mrapro.site`'
            ].join('\n')
        }, { quoted: msg });
    }

    await sock.sendMessage(from, { react: { text: '⏳', key: msg.key } }).catch(() => {});
    try {
        const qrPng = await QRCode.toBuffer(payload.slice(0, 1000), {
            type: 'png',
            width: 640,
            margin: 2,
            errorCorrectionLevel: 'M',
            color: { dark: '#0F172A', light: '#FFFFFF' }
        });
        const cardSvg = `
<svg width="720" height="800" xmlns="http://www.w3.org/2000/svg">
  <rect width="720" height="800" rx="36" fill="#16181A"/>
  <rect x="20" y="20" width="680" height="760" rx="28" fill="#202428" stroke="#2E3339" stroke-width="2"/>
  <text x="52" y="72" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" font-weight="700" fill="#5EEAD4">STEVIA QR CODE</text>
  <rect x="40" y="96" width="640" height="640" rx="24" fill="#FFFFFF"/>
  <text x="360" y="762" text-anchor="middle" font-family="DejaVu Sans Mono, monospace" font-size="16" fill="#A1A1AA">${escapeXmlLocal(payload.length > 52 ? payload.slice(0, 49) + '...' : payload)}</text>
</svg>`;
        const finalBuf = await sharp(Buffer.from(cardSvg))
            .composite([{ input: qrPng, top: 96, left: 40 }])
            .png({ compressionLevel: 8 })
            .toBuffer();

        await sock.sendMessage(from, {
            image: finalBuf,
            caption: `🔳 *QR Code Berhasil Dibuat*\n> Isi: \`${payload.slice(0, 160)}${payload.length > 160 ? '...' : ''}\`\n> 🌐 ${String(process.env.LANDING_URL || '').trim().replace(/\/+$/, '') || 'https://mrabot.mrapro.site'}`
        }, { quoted: msg });
        await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (err) {
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await sock.sendMessage(from, {
            text: `⚠️ Gagal membuat QR Code: ${err?.message || 'terjadi kesalahan'}`
        }, { quoted: msg });
    }
}

function escapeXmlLocal(str = '') {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function wrapQuoteLines(input = '', maxChars = 28, maxLines = 8) {
    const clean = String(input || '').replace(/\r/g, '').trim();
    const paragraphs = clean.split('\n');
    const lines = [];
    for (const para of paragraphs) {
        const words = para.split(/\s+/).filter(Boolean);
        if (words.length === 0) {
            if (lines.length < maxLines) lines.push('');
            continue;
        }
        let cur = '';
        for (const w of words) {
            if (w.length > maxChars) {
                if (cur) {
                    lines.push(cur);
                    cur = '';
                }
                for (let i = 0; i < w.length; i += maxChars) {
                    if (lines.length >= maxLines) break;
                    lines.push(w.slice(i, i + maxChars));
                }
                continue;
            }
            const next = cur ? `${cur} ${w}` : w;
            if (next.length > maxChars) {
                lines.push(cur);
                cur = w;
            } else {
                cur = next;
            }
            if (lines.length >= maxLines) break;
        }
        if (cur && lines.length < maxLines) lines.push(cur);
        if (lines.length >= maxLines) break;
    }
    if (lines.length === maxLines && clean.length > lines.join(' ').length + 4) {
        lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, Math.max(0, maxChars - 3))}...`;
    }
    return lines.slice(0, maxLines);
}

export async function resolveQuoteChatSender({ sock = null, msg = null, from = '', senderName = '', contextInfo = null, quoted = null } = {}) {
    const isQuoting = Boolean(quoted && contextInfo?.participant);
    const ownCandidates = [
        msg?.key?.participantAlt,
        msg?.key?.participant,
        msg?.key?.senderPn,
        !String(from || '').endsWith('@g.us') ? from : '',
        msg?.key?.remoteJid && !String(msg.key.remoteJid).endsWith('@g.us') ? msg.key.remoteJid : ''
    ].filter(Boolean);
    const ownPrimary = ownCandidates[0] || from;
    const targetJid = isQuoting ? contextInfo.participant : ownPrimary;

    const cleanCandidateName = (val) => {
        const s = String(val || '').replace(/\s+/g, ' ').trim();
        if (!s) return '';
        const noAt = s.replace(/^@+/, '').trim();
        if (!noAt || /^\d{7,}$/.test(noAt)) return '';
        return noAt;
    };

    const isBotTarget = Boolean(
        sock?.user && (
            (sock.user.id && areJidsSameUser(targetJid, sock.user.id)) ||
            (sock.user.lid && areJidsSameUser(targetJid, sock.user.lid))
        )
    );
    if (isBotTarget) {
        return {
            displayName: String(sock?._botContext?.getBotName?.() || sock?.user?.name || 'Stevia').trim() || 'Stevia',
            targetJid,
            avatarJids: [sock?.user?.id, targetJid].filter(Boolean)
        };
    }

    const resolvedTargetPhone = await resolveSenderRealPhone({
        sock,
        msg: isQuoting ? null : msg,
        from,
        senderJid: targetJid
    }).catch(() => null);

    let isSameAsOwn = !isQuoting || ownCandidates.some((j) => {
        try { return areJidsSameUser(j, targetJid); } catch { return j === targetJid; }
    });
    if (!isSameAsOwn && resolvedTargetPhone?.phone) {
        const resolvedOwnPhone = await resolveSenderRealPhone({
            sock,
            msg,
            from,
            senderJid: ownPrimary
        }).catch(() => null);
        if (resolvedOwnPhone?.phone && resolvedOwnPhone.phone === resolvedTargetPhone.phone) {
            isSameAsOwn = true;
        }
    }

    const jidCandidates = [
        targetJid,
        resolvedTargetPhone?.phoneJid || '',
        ...(isSameAsOwn ? ownCandidates : [])
    ].filter(Boolean);

    let groupMeta = null;
    if (String(from || '').endsWith('@g.us') && typeof sock?.groupMetadata === 'function') {
        groupMeta = await sock.groupMetadata(from).catch(() => null);
    }

    let resolvedName = '';

    // 1. Jika pesan milik pengirim sendiri / reply pesan sendiri -> prioritaskan pushName WA
    if (isSameAsOwn) {
        resolvedName = cleanCandidateName(msg?.pushName) || cleanCandidateName(senderName);
    }

    // 2. Cek nama kontak WA dari cache (notify / pushName dari pesan masuk sebelumnya)
    if (!resolvedName) {
        resolvedName = cleanCandidateName(getCachedContactName(jidCandidates));
    }

    // 3. Cek group metadata & Baileys LID mapping lewat resolveMemberDisplayName
    let memberInfo = null;
    if (!resolvedName && sock) {
        memberInfo = await resolveMemberDisplayName({
            sock,
            participant: targetJid,
            phoneNumber: resolvedTargetPhone?.phoneJid || '',
            groupMeta
        }).catch(() => null);
        if (memberInfo?.displayName && !['Member Baru', 'Anggota Grup'].includes(memberInfo.displayName)) {
            const candidate = cleanCandidateName(memberInfo.displayName);
            if (candidate && !/^\+?\d[\d\s-]{6,}$/.test(candidate)) {
                resolvedName = candidate;
            }
        }
    }

    // 4. Cek database user bot (prioritas pushName WA, baru nama daftar)
    if (!resolvedName) {
        try {
            const userDB = getAllUserData();
            const idDigits = jidCandidates
                .map((j) => String(j).split('@')[0].split(':')[0].replace(/\D/g, ''))
                .filter(Boolean);
            for (const key of idDigits) {
                const u = userDB[key];
                if (u) {
                    resolvedName = cleanCandidateName(u.pushName) || cleanCandidateName(u.name);
                    if (resolvedName) break;
                }
            }
            if (!resolvedName) {
                for (const u of Object.values(userDB || {})) {
                    const uIds = Array.isArray(u?.ids) ? u.ids : [];
                    const hit = uIds.some((id) => idDigits.includes(String(id).split('@')[0].split(':')[0].replace(/\D/g, '')));
                    if (hit) {
                        resolvedName = cleanCandidateName(u?.pushName) || cleanCandidateName(u?.name);
                        if (resolvedName) break;
                    }
                }
            }
        } catch {}
    }

    // 5. Fallback terakhir: format nomor HP asli (JANGAN tampilkan angka mentah @lid!)
    if (!resolvedName) {
        if (memberInfo?.displayName && /^\+\d/.test(memberInfo.displayName)) {
            resolvedName = memberInfo.displayName;
        } else if (resolvedTargetPhone?.phone) {
            const d = resolvedTargetPhone.phone;
            resolvedName = d.startsWith('62') && d.length >= 10
                ? `+62 ${d.slice(2, 5)}-${d.slice(5, 9)}${d.length > 9 ? '-' + d.slice(9) : ''}`
                : `+${d}`;
        } else {
            resolvedName = 'Pengguna WA';
        }
    }

    const avatarJids = [
        resolvedTargetPhone?.phoneJid,
        memberInfo?.fetchJid,
        targetJid
    ].filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);

    return {
        displayName: String(resolvedName).slice(0, 28),
        targetJid,
        avatarJids
    };
}

export async function quoteChatStickerCommand({ sock, msg, from, args = [], text = '', senderName = '' }) {
    const { contextInfo, quoted } = getMessageParts(msg);
    const quotedText = quoted?.conversation
        || quoted?.extendedTextMessage?.text
        || quoted?.imageMessage?.caption
        || quoted?.videoMessage?.caption
        || '';
    const argText = Array.isArray(args) ? args.join(' ').trim() : String(args || '').trim();
    const fallbackText = String(text || '').replace(/^[!.\/#](?:qc|quotechat)\b/i, '').trim();
    const quoteText = (argText || fallbackText || quotedText).trim();

    if (!quoteText) {
        return sock.sendMessage(from, {
            text: [
                '💬 *STIKER QUOTE CHAT (.qc)*',
                '> Format: `.qc <teks>` atau reply pesan orang lain dengan `.qc`',
                '> Contoh: `.qc jangan lupa makan siang ya!`'
            ].join('\n')
        }, { quoted: msg });
    }

    await sock.sendMessage(from, { react: { text: '⏳', key: msg.key } }).catch(() => {});

    try {
        const { displayName, avatarJids } = await resolveQuoteChatSender({
            sock,
            msg,
            from,
            senderName,
            contextInfo,
            quoted
        });

        let avatarBuf = null;
        if (avatarJids.length > 0 && typeof sock?.profilePictureUrl === 'function') {
            for (const avJid of avatarJids) {
                try {
                    const ppUrl = await sock.profilePictureUrl(avJid, 'image').catch(() => null);
                    if (ppUrl) {
                        const res = await axios.get(ppUrl, { responseType: 'arraybuffer', timeout: 6000 });
                        if (res.data && res.data.byteLength > 200) {
                            const circleMask = Buffer.from('<svg width="80" height="80"><circle cx="40" cy="40" r="40" fill="#fff"/></svg>');
                            avatarBuf = await sharp(Buffer.from(res.data))
                                .resize(80, 80, { fit: 'cover' })
                                .composite([{ input: circleMask, blend: 'dest-in' }])
                                .png()
                                .toBuffer();
                            break;
                        }
                    }
                } catch {}
            }
        }

        const accentPalette = ['#5EEAD4', '#38BDF8', '#F472B6', '#FBBF24', '#A78BFA', '#4ADE80'];
        let hash = 0;
        for (let i = 0; i < displayName.length; i++) hash = (hash * 31 + displayName.charCodeAt(i)) >>> 0;
        const nameColor = accentPalette[hash % accentPalette.length];

        const lines = wrapQuoteLines(quoteText, 24, 8);
        const isShortQuote = lines.length <= 2 && quoteText.length <= 28;
        const textSize = isShortQuote ? 28 : 24;
        const lineH = isShortQuote ? 36 : 33;
        const nameSize = 20;
        const charFactor = textSize * 0.56;

        const maxCharsInLine = Math.max(displayName.length + 2, ...lines.map((l) => l.length), 10);
        const bubbleW = Math.min(392, Math.max(270, Math.round(maxCharsInLine * charFactor + 68)));
        const bubbleH = Math.min(440, Math.max(122, 68 + lines.length * lineH + 28));
        const totalW = 512;
        const totalH = 512;
        const avatarX = 18;
        const bubbleX = 110;
        const bubbleY = Math.round((totalH - bubbleH) / 2);
        const avatarY = bubbleY;

        const nowTime = new Date().toLocaleTimeString('id-ID', {
            timeZone: 'Asia/Jakarta',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
        }).replace(':', '.');

        const initialChar = escapeXmlLocal((displayName.replace(/^[@~\s]+/, '')[0] || 'S').toUpperCase());
        const fallbackAvatarSvg = `
  <circle cx="${avatarX + 40}" cy="${avatarY + 40}" r="40" fill="#0F766E"/>
  <text x="${avatarX + 40}" y="${avatarY + 51}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="34" font-weight="700" fill="#FFFFFF">${initialChar}</text>`;

        const textLinesSvg = lines.map((line, idx) => (
            `<text x="${bubbleX + 22}" y="${bubbleY + 68 + idx * lineH}" font-family="Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="${textSize}" fill="#F4F4F5">${escapeXmlLocal(line)}</text>`
        )).join('\n  ');

        const svg = `
<svg width="${totalW}" height="${totalH}" xmlns="http://www.w3.org/2000/svg">
  ${avatarBuf ? '' : fallbackAvatarSvg}
  <path d="M ${bubbleX - 13} ${bubbleY + 16} L ${bubbleX + 6} ${bubbleY + 8} L ${bubbleX + 6} ${bubbleY + 34} Z" fill="#1F2C34"/>
  <rect x="${bubbleX}" y="${bubbleY}" width="${bubbleW}" height="${bubbleH}" rx="24" fill="#1F2C34" stroke="#2D3D46" stroke-width="1.5"/>
  <text x="${bubbleX + 22}" y="${bubbleY + 34}" font-family="Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="${nameSize}" font-weight="700" fill="${nameColor}">${escapeXmlLocal(displayName)}</text>
  ${textLinesSvg}
  <text x="${bubbleX + bubbleW - 18}" y="${bubbleY + bubbleH - 14}" text-anchor="end" font-family="Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="14" fill="#8696A0">${escapeXmlLocal(nowTime)}</text>
</svg>`;

        let img = sharp(Buffer.from(svg));
        if (avatarBuf) {
            img = img.composite([{ input: avatarBuf, top: avatarY, left: avatarX }]);
        }
        const webpBuf = await img.webp({ quality: 90 }).toBuffer();
        const sticker = new Sticker(webpBuf, {
            pack: 'Stevia Quote Chat',
            author: displayName,
            type: 'full',
            quality: 85
        });
        const stickerBuf = await sticker.toBuffer();
        await sock.sendMessage(from, { sticker: stickerBuf }, { quoted: msg });
        await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (err) {
        console.error('❌ Error quoteChatStickerCommand:', err);
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await sock.sendMessage(from, {
            text: `⚠️ Gagal membuat stiker quote chat: ${err?.message || 'terjadi kesalahan'}`
        }, { quoted: msg });
    }
}




