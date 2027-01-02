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

const BRAT_THEMES = Object.freeze({
    white: { bg: '#FFFFFF', fg: '#0B0B0B', label: 'Putih' },
    green: { bg: '#8ACE00', fg: '#0B0B0B', label: 'Hijau' },
    black: { bg: '#0B0B0B', fg: '#FFFFFF', label: 'Hitam' }
})

export function parseBratStickerOptions(rawText = '', quotedText = '', { defaultTheme = 'white', defaultAnimated = false } = {}) {
    let working = String(rawText || '').trim()
    let theme = defaultTheme
    let animated = Boolean(defaultAnimated)
    let preserveCase = false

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
            preserveCase = true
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

    const finalText = preserveCase ? working : working.toLowerCase()
    return { text: finalText, theme, animated }
}

function estimateBratTokenWidth(token, fontSizePx) {
    if (token.type === 'emoji') {
        return fontSizePx * 1.06
    }
    let units = 0
    for (const ch of token.value) {
        if (ch === ' ') units += 0.28
        else if (/[ilI1.,!':;|`jtf]/.test(ch)) units += 0.34
        else if (/[mwMW@]/.test(ch)) units += 0.82
        else if (/[A-Z]/.test(ch)) units += 0.64
        else units += 0.50
    }
    return units * fontSizePx
}

function measureBratWordWidth(word, fontSizePx) {
    const tokens = tokenizeLineWithEmoji(word)
    return tokens.reduce((sum, t) => sum + estimateBratTokenWidth(t, fontSizePx), 0)
}

function wrapBratLines(text, fontSizePx, maxWidth = 436, maxLines = 9) {
    const paragraphs = String(text || '').trim().split(/\r?\n/)
    const spaceW = fontSizePx * 0.28
    const lines = []

    for (const para of paragraphs) {
        const words = para.trim().split(/\s+/).filter(Boolean)
        if (!words.length) continue
        let currentWords = []
        let currentW = 0

        for (const word of words) {
            const wordW = measureBratWordWidth(word, fontSizePx)
            if (currentWords.length === 0) {
                currentWords.push(word)
                currentW = wordW
            } else if (currentW + spaceW + wordW <= maxWidth) {
                currentWords.push(word)
                currentW += spaceW + wordW
            } else {
                lines.push(currentWords)
                currentWords = [word]
                currentW = wordW
            }
        }
        if (currentWords.length) lines.push(currentWords)
    }

    return lines.slice(0, maxLines)
}

function computeBratLayout(text, { canvasSize = 512, pad = 38 } = {}) {
    const maxW = canvasSize - pad * 2
    const maxH = canvasSize - pad * 2
    const totalWords = String(text || '').trim().split(/\s+/).filter(Boolean).length

    for (let fsSize = 98; fsSize >= 28; fsSize -= 2) {
        const lines = wrapBratLines(text, fsSize, maxW, 10)
        if (!lines.length) continue
        const renderedWords = lines.reduce((acc, l) => acc + l.length, 0)
        if (renderedWords < totalWords && fsSize > 30) continue

        const lineH = Math.round(fsSize * 1.12)
        const totalH = lines.length * lineH
        if (totalH > maxH) continue

        let fitsAllWidth = true
        for (const words of lines) {
            const wSum = words.reduce((s, w) => s + measureBratWordWidth(w, fsSize), 0) + Math.max(0, words.length - 1) * (fsSize * 0.24)
            if (wSum > maxW * 1.03) {
                fitsAllWidth = false
                break
            }
        }
        if (!fitsAllWidth && fsSize > 30) continue

        return { fsSize, lineH, lines, pad, maxW, canvasSize }
    }

    const fallbackSize = 28
    return {
        fsSize: fallbackSize,
        lineH: Math.round(fallbackSize * 1.12),
        lines: wrapBratLines(text, fallbackSize, maxW, 12),
        pad,
        maxW,
        canvasSize
    }
}

async function renderBratFramePng(visibleWordCount = null, layout, themeObj, emojiCache = new Map()) {
    const { fsSize, lineH, lines, pad, maxW, canvasSize } = layout
    const totalH = lines.length * lineH
    const startY = lines.length === 1
        ? Math.round((canvasSize - totalH) / 2 + fsSize * 0.82)
        : Math.round(Math.max(pad + fsSize * 0.84, (canvasSize - totalH) / 2 + fsSize * 0.80))

    const svgNodes = []
    const emojiOverlays = []
    const emojiPx = Math.max(16, Math.round(fsSize * 0.98))
    const fontFamily = 'Liberation Sans Narrow, Arial Narrow, Liberation Sans, Noto Sans, sans-serif'

    let wordsLeft = visibleWordCount === null ? Infinity : Math.max(0, visibleWordCount)

    for (let i = 0; i < lines.length; i++) {
        if (wordsLeft <= 0) break
        const words = lines[i]
        const baselineY = startY + i * lineH
        const wordWidths = words.map(w => measureBratWordWidth(w, fsSize))
        const sumWordsW = wordWidths.reduce((a, b) => a + b, 0)
        const normalSpace = fsSize * 0.28

        let cursorX
        let wordGap = normalSpace
        if (lines.length === 1) {
            const totalW = sumWordsW + Math.max(0, words.length - 1) * normalSpace
            cursorX = Math.max(pad, (canvasSize - totalW) / 2)
        } else {
            cursorX = pad
            if (i < lines.length - 1 && words.length >= 2) {
                const free = Math.max(0, maxW - sumWordsW)
                wordGap = Math.min(fsSize * 1.55, Math.max(fsSize * 0.22, free / (words.length - 1)))
            }
        }

        for (let wIdx = 0; wIdx < words.length; wIdx++) {
            if (wordsLeft <= 0) break
            wordsLeft -= 1
            const word = words[wIdx]
            const tokens = tokenizeLineWithEmoji(word)
            for (const tok of tokens) {
                const tw = estimateBratTokenWidth(tok, fsSize)
                if (tok.type === 'text') {
                    if (tok.value.trim()) {
                        const safe = escapeXml(tok.value)
                        svgNodes.push(
                            `<text x="${cursorX.toFixed(1)}" y="${baselineY}" text-anchor="start" fill="${themeObj.fg}" xml:space="preserve" font-family="${fontFamily}" font-size="${fsSize}" font-weight="500" letter-spacing="-0.015em">${safe}</text>`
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
                        const top = Math.max(0, Math.min(canvasSize - emojiPx, Math.round(baselineY - fsSize * 0.82)))
                        emojiOverlays.push({ input: resized, left, top })
                    }
                }
                cursorX += tw
            }
            cursorX += wordGap
        }
    }

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasSize}" height="${canvasSize}" viewBox="0 0 ${canvasSize} ${canvasSize}">
        <rect x="0" y="0" width="${canvasSize}" height="${canvasSize}" fill="${themeObj.bg}"/>
        ${svgNodes.join('\n')}
    </svg>`

    const basePng = await sharp(Buffer.from(svg)).png().toBuffer()
    const composited = emojiOverlays.length > 0
        ? await sharp(basePng).composite(emojiOverlays).png().toBuffer()
        : basePng

    // Sentuhan khas Strss klasik: sedikit low-res & blur lembut
    return await sharp(composited)
        .resize(280, 280, { kernel: sharp.kernel.cubic })
        .resize(canvasSize, canvasSize, { kernel: sharp.kernel.cubic })
        .blur(0.55)
        .png()
        .toBuffer()
}

async function encodeAnimatedFramesToSticker(frames, { author = 'Strss Anim', fps = 2.6, holdCount = 9 } = {}) {
    const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    const frameDir = path.join(tmpDir, `strss_anim_${stamp}`)
    const outWebpPath = path.join(tmpDir, `strss_anim_${stamp}.webp`)
    await fs.ensureDir(frameDir)

    try {
        let frameIndex = 0
        let lastFrameBuf = null
        for (const buf of frames) {
            lastFrameBuf = buf
            await fs.writeFile(path.join(frameDir, `frame_${String(frameIndex).padStart(3, '0')}.png`), buf)
            frameIndex += 1
        }
        // Tahan frame penuh terakhir cukup lama (~3.5 detik) agar tidak berkedip cepat di akhir
        const maxSafeFrames = Math.max(frames.length + 4, Math.floor(9.4 * fps))
        const finalHoldCount = Math.max(5, Math.min(holdCount, maxSafeFrames - frames.length))
        for (let hold = 0; hold < finalHoldCount && lastFrameBuf; hold++) {
            await fs.writeFile(path.join(frameDir, `frame_${String(frameIndex).padStart(3, '0')}.png`), lastFrameBuf)
            frameIndex += 1
        }

        const qualities = ['74', '54', '36']
        let webpBuf = null
        for (const q of qualities) {
            await execFilePromise('ffmpeg', [
                '-y',
                '-framerate', String(fps),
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
            throw new Error('Gagal membuat frame animasi stiker.')
        }

        const sticker = new Sticker(webpBuf, {
            pack: 'Stevia',
            author,
            type: 'full',
            quality: 82,
            animated: true
        })
        return await sticker.toBuffer()
    } finally {
        await fs.remove(frameDir).catch(() => {})
        await safeUnlinkFiles([outWebpPath])
    }
}

export async function buildBratStickerBuffer({ text = '', theme = 'white', animated = false } = {}) {
    const cleanText = String(text || '').trim()
    if (!cleanText) throw new Error('Teks stiker kosong.')
    const themeObj = BRAT_THEMES[theme] || BRAT_THEMES.white
    const layout = computeBratLayout(cleanText, { canvasSize: 512, pad: 38 })
    const emojiCache = new Map()
    const totalRenderedWords = layout.lines.reduce((acc, l) => acc + l.length, 0)

    if (!animated || totalRenderedWords <= 1) {
        const pngBuf = await renderBratFramePng(null, layout, themeObj, emojiCache)
        const sticker = new Sticker(pngBuf, {
            pack: 'Stevia',
            author: 'Strss Sticker',
            type: 'full',
            quality: 85
        })
        return { buffer: await sticker.toBuffer(), animated: false, theme: themeObj.label }
    }

    const stepTargets = []
    if (totalRenderedWords <= 13) {
        for (let w = 1; w <= totalRenderedWords; w++) stepTargets.push(w)
    } else {
        for (let i = 1; i <= 13; i++) {
            const count = Math.max(1, Math.min(totalRenderedWords, Math.round((i / 13) * totalRenderedWords)))
            if (!stepTargets.includes(count)) stepTargets.push(count)
        }
        if (stepTargets[stepTargets.length - 1] !== totalRenderedWords) stepTargets.push(totalRenderedWords)
    }

    const frames = []
    for (const wc of stepTargets) {
        frames.push(await renderBratFramePng(wc, layout, themeObj, emojiCache))
    }

    const webpStickerBuf = await encodeAnimatedFramesToSticker(frames, {
        author: 'Strss Anim',
        fps: 2.6,
        holdCount: 10
    })
    return { buffer: webpStickerBuf, animated: true, theme: themeObj.label }
}

/**
 * ✅ Stiker Teks Strss Klasik (support emoji, warna, reply & animasi)
 */
export async function stickerFromText({ sock, msg, from, text, defaultTheme = 'white', defaultAnimated = false }) {
    const quotedText = extractQuotedTextFromMsg(msg)
    const parsed = parseBratStickerOptions(text, quotedText, { defaultTheme, defaultAnimated })

    if (!parsed.text) {
        return await sock.sendMessage(from, {
            text: [
                '✨ *Stiker Teks Strss*',
                '> `.strss lagi capek banget 😎` (latar putih)',
                '> `.strss --hijau menyala abangkuh` / `.strsshijau ...` (hijau)',
                '> `.strss --hitam mode malam` / `.strsshitam ...` (hitam)',
                '> `.strssvid kata demi kata` / `.strss --anim ...` (stiker gerak)',
                '> Mau gaya hias lucu atau gelap? Coba `.strsscute` atau `.strssbadas` ✨🔥'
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

// =========================================================================
// ✨ STIKER TEKS HIAS CUTE & BADAS (Elemen, Warna & Ornamen Full Random)
// =========================================================================

const lastDoodlePick = {
    cute: { paletteKey: '', left: '', right: '', bottom: '', box: '' },
    badas: { paletteKey: '', left: '', right: '', bottom: '', box: '' }
}

function pickRandomFresh(arr, lastVal = '') {
    if (!arr || !arr.length) return null
    if (arr.length === 1) return arr[0]
    const filtered = lastVal ? arr.filter(x => x !== lastVal) : arr
    const pool = filtered.length ? filtered : arr
    return pool[Math.floor(Math.random() * pool.length)]
}

const CUTE_PALETTES = Object.freeze({
    butterPink: {
        bg: '#FFFFFF',
        fg: '#BCA6AF',
        accent: '#F9CCE0',
        accentSoft: '#FCDCEB',
        ornamentMain: '#FFF066',
        ornamentSub: '#FFF7A8',
        boxBg: '#FFFCE3',
        label: 'Cute Butter Pink'
    },
    skyCloud: {
        bg: '#FFFFFF',
        fg: '#90A5C0',
        accent: '#BAE6FD',
        accentSoft: '#FBCFE8',
        ornamentMain: '#FDE68A',
        ornamentSub: '#DBEAFE',
        boxBg: '#F4FAFF',
        label: 'Cute Sky Cloud'
    },
    strawberryMilk: {
        bg: '#FFFFFF',
        fg: '#C58FA3',
        accent: '#F9A8D4',
        accentSoft: '#FBCFE8',
        ornamentMain: '#FDA4AF',
        ornamentSub: '#FFE4E6',
        boxBg: '#FFF5F8',
        label: 'Cute Strawberry'
    },
    lavenderDream: {
        bg: '#FFFFFF',
        fg: '#9D93B8',
        accent: '#DDD6FE',
        accentSoft: '#EDE9FE',
        ornamentMain: '#FDE68A',
        ornamentSub: '#FBCFE8',
        boxBg: '#F8F6FF',
        label: 'Cute Lavender'
    },
    matchaMint: {
        bg: '#FFFFFF',
        fg: '#84A396',
        accent: '#A7F3D0',
        accentSoft: '#BAE6FD',
        ornamentMain: '#93C5FD',
        ornamentSub: '#FDE68A',
        boxBg: '#F3FCF8',
        label: 'Cute Matcha'
    },
    peachSorbet: {
        bg: '#FFFFFF',
        fg: '#B99184',
        accent: '#FED7AA',
        accentSoft: '#FECACA',
        ornamentMain: '#F9A8D4',
        ornamentSub: '#FEF3C7',
        boxBg: '#FFF8F1',
        label: 'Cute Peach'
    },
    lemonBerry: {
        bg: '#FFFFFF',
        fg: '#AEA088',
        accent: '#FDE047',
        accentSoft: '#FBCFE8',
        ornamentMain: '#F9A8D4',
        ornamentSub: '#FEF9C3',
        boxBg: '#FEFCE8',
        label: 'Cute Lemon'
    },
    cottonCandy: {
        bg: '#FFFFFF',
        fg: '#9B97B8',
        accent: '#F5D0FE',
        accentSoft: '#BAE6FD',
        ornamentMain: '#7DD3FC',
        ornamentSub: '#FBCFE8',
        boxBg: '#FDF4FF',
        label: 'Cute Candy'
    },
    roseQuartz: {
        bg: '#FFFFFF',
        fg: '#B97896',
        accent: '#F472B6',
        accentSoft: '#FBCFE8',
        ornamentMain: '#FDA4AF',
        ornamentSub: '#FFE4E6',
        boxBg: '#FFF1F7',
        label: 'Cute Rose Quartz'
    },
    blossomPink: {
        bg: '#FFFFFF',
        fg: '#B8849B',
        accent: '#F9A8D4',
        accentSoft: '#FCE7F3',
        ornamentMain: '#FDE68A',
        ornamentSub: '#FBCFE8',
        boxBg: '#FFF6FA',
        label: 'Cute Blossom'
    },
    berryCream: {
        bg: '#FFFFFF',
        fg: '#A478A8',
        accent: '#E879F9',
        accentSoft: '#F5D0FE',
        ornamentMain: '#F9A8D4',
        ornamentSub: '#FAE8FF',
        boxBg: '#FDF2FF',
        label: 'Cute Berry Cream'
    }
})

const BADAS_PALETTES = Object.freeze({
    crimson: {
        bg: '#09090D',
        grid: '#18131A',
        fg: '#F8FAFC',
        accent: '#EF4444',
        accentSoft: '#991B1B',
        ornamentMain: '#FACC15',
        ornamentSub: '#EF4444',
        boxBg: '#1D090D',
        boxFg: '#FEE2E2',
        label: 'Badas Crimson'
    },
    gold: {
        bg: '#0B0A08',
        grid: '#1A1710',
        fg: '#FAF5E8',
        accent: '#F59E0B',
        accentSoft: '#92400E',
        ornamentMain: '#FBBF24',
        ornamentSub: '#FDE68A',
        boxBg: '#1C1608',
        boxFg: '#FEF3C7',
        label: 'Badas Gold'
    },
    cyber: {
        bg: '#080B12',
        grid: '#101A2B',
        fg: '#F0FDFA',
        accent: '#22D3EE',
        accentSoft: '#A855F7',
        ornamentMain: '#22D3EE',
        ornamentSub: '#E879F9',
        boxBg: '#091926',
        boxFg: '#CFFAFE',
        label: 'Badas Cyber'
    },
    violet: {
        bg: '#0B0914',
        grid: '#181229',
        fg: '#F1F5F9',
        accent: '#A855F7',
        accentSoft: '#6B21A8',
        ornamentMain: '#C084FC',
        ornamentSub: '#F43F5E',
        boxBg: '#180E29',
        boxFg: '#F3E8FF',
        label: 'Badas Violet'
    },
    toxic: {
        bg: '#070D09',
        grid: '#112217',
        fg: '#F7FEE7',
        accent: '#84CC16',
        accentSoft: '#3F6212',
        ornamentMain: '#22D3EE',
        ornamentSub: '#BEF264',
        boxBg: '#0E1E12',
        boxFg: '#ECFCCB',
        label: 'Badas Toxic'
    },
    inferno: {
        bg: '#0D0807',
        grid: '#24140D',
        fg: '#FFF7ED',
        accent: '#F97316',
        accentSoft: '#9A3412',
        ornamentMain: '#FACC15',
        ornamentSub: '#EF4444',
        boxBg: '#221009',
        boxFg: '#FFEDD5',
        label: 'Badas Inferno'
    },
    bloodRose: {
        bg: '#0D070A',
        grid: '#24101A',
        fg: '#FFF1F2',
        accent: '#F43F5E',
        accentSoft: '#881337',
        ornamentMain: '#FDA4AF',
        ornamentSub: '#F8FAFC',
        boxBg: '#240A13',
        boxFg: '#FFE4E6',
        label: 'Badas Rose'
    },
    chrome: {
        bg: '#0B0C10',
        grid: '#1B202C',
        fg: '#F8FAFC',
        accent: '#38BDF8',
        accentSoft: '#475569',
        ornamentMain: '#CBD5E1',
        ornamentSub: '#38BDF8',
        boxBg: '#141923',
        boxFg: '#E2E8F0',
        label: 'Badas Chrome'
    },
    obsidianRed: {
        bg: '#060608',
        grid: '#1F0B0E',
        fg: '#FFFFFF',
        accent: '#DC2626',
        accentSoft: '#7F1D1D',
        ornamentMain: '#F8FAFC',
        ornamentSub: '#EF4444',
        boxBg: '#170709',
        boxFg: '#FEF2F2',
        label: 'Badas Obsidian'
    },
    abyssTeal: {
        bg: '#050C0B',
        grid: '#0E2420',
        fg: '#ECFDF5',
        accent: '#10B981',
        accentSoft: '#065F46',
        ornamentMain: '#2DD4BF',
        ornamentSub: '#FACC15',
        boxBg: '#091E1A',
        boxFg: '#D1FAE5',
        label: 'Badas Abyss'
    }
})

const CUTE_LEFT_VARIANTS = ['sparkles', 'heart', 'twinstar', 'drops', 'puff', 'clover', 'musicnote', 'miniflower', 'kiss', 'ribbonCurl', 'sparkleTrio', 'butterflyMini']
const CUTE_RIGHT_VARIANTS = ['sun', 'moon', 'cutlery', 'bow', 'cloud', 'crown', 'cherry', 'catpaw', 'flower', 'butterfly', 'boba', 'bang', 'wave', 'returnArrow', 'brokenHeart', 'lipstick', 'perfume', 'mirror', 'strawberry', 'cupcake', 'diamond', 'ribbonHeart']
const CUTE_BOTTOM_VARIANTS = ['dash', 'dots3', 'sparklePair', 'miniHearts', 'pawTiny', 'doubleWave', 'starDots', 'miniBow', 'pearlChain', 'laceScallop', 'twinCherries', 'ribbonTie']
const CUTE_BOX_STYLES = ['rounded', 'dashed', 'double', 'pill', 'scallop', 'pearlBox', 'ribbonBox']
const CUTE_UNDERLINES = ['round', 'wavy', 'dotted', 'double']

const BADAS_LEFT_VARIANTS = ['slashes', 'spikes', 'bang', 'reticle', 'chevrons', 'trispikes', 'glitchbars', 'fangs', 'clawLeft', 'lightningMini', 'crossSwords', 'hazardBars']
const BADAS_RIGHT_VARIANTS = ['bolt', 'crown', 'darkmoon', 'thorns', 'blade', 'horns', 'crosshair', 'flame', 'skull', 'wings', 'shuriken', 'hazard', 'wave', 'returnArrow', 'brokenHeart', 'katana', 'scythe', 'vortex', 'tigerClaw', 'chainLink', 'phoenix', 'shieldSpike']
const BADAS_BOTTOM_VARIANTS = ['hazardSlant', 'clawScratches', 'chevronsBottom', 'barcodeTicks', 'doubleBoltTiny', 'hudCorner', 'cautionDots', 'angledShard', 'chainBar', 'spikeRow', 'radarSweep', 'doubleSlashGlow']
const BADAS_BOX_STYLES = ['bevel', 'brackets', 'tech', 'hazardFrame', 'splitCut', 'spikedArmor', 'cyberHud']
const BADAS_UNDERLINES = ['slash', 'doubleSlash', 'jagged', 'segmented']

export function parseDoodleStickerOptions(rawText = '', quotedText = '', { defaultStyle = 'cute', defaultAnimated = false } = {}) {
    let working = String(rawText || '').trim()
    let style = defaultStyle
    let colorVariant = 'auto'
    let animated = Boolean(defaultAnimated)

    const flagTokens = working.split(/\s+/)
    let consumed = 0
    for (const tok of flagTokens) {
        const low = tok.toLowerCase()
        if (['--cute', '--pastel', '--imut'].includes(low)) {
            style = 'cute'
            consumed += 1
        } else if (['--badas', '--dark', '--edgy', '--garang'].includes(low)) {
            style = 'badas'
            consumed += 1
        } else if (['--merah', '--red', '--crimson'].includes(low)) {
            colorVariant = 'crimson'
            consumed += 1
        } else if (['--gold', '--emas'].includes(low)) {
            colorVariant = 'gold'
            consumed += 1
        } else if (['--cyber', '--neon', '--biru', '--blue'].includes(low)) {
            colorVariant = style === 'badas' ? 'cyber' : 'skyCloud'
            consumed += 1
        } else if (['--ungu', '--violet', '--lilac'].includes(low)) {
            colorVariant = style === 'badas' ? 'violet' : 'lavenderDream'
            consumed += 1
        } else if (['--pink', '--love'].includes(low)) {
            colorVariant = style === 'badas' ? 'bloodRose' : 'strawberryMilk'
            consumed += 1
        } else if (['--hijau', '--mint', '--toxic'].includes(low)) {
            colorVariant = style === 'badas' ? 'toxic' : 'matchaMint'
            consumed += 1
        } else if (['--orange', '--api', '--peach'].includes(low)) {
            colorVariant = style === 'badas' ? 'inferno' : 'peachSorbet'
            consumed += 1
        } else if (['--chrome', '--silver'].includes(low)) {
            colorVariant = 'chrome'
            consumed += 1
        } else if (['--anim', '--animasi', '--vid', '--gif'].includes(low)) {
            animated = true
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

    return { text: working, style, colorVariant, animated }
}

function detectDoodleSemanticCue(text = '', style = 'cute') {
    const low = String(text || '').toLowerCase()
    if (!low) return null

    // 1. Baperan / Galau / Sedih / Patah Hati / Kangen -> hati retak + air mata
    if (/(\bbaper\w*\b|\bgalau\w*\b|\bsedih\b|\bnangis\b|\bmewek\b|\bpatah\s*hati\b|\bsakit\s*hati\b|\bkecewa\b|\boverthinking\b|\bhancur\b|\bpilu\b|\bnyesek\b|\bluka\b|\brindu\b|\bkangen\b|\bmellow\b|\bcry\b|\bsad\b|💔|😭|😢|🥺)/i.test(low)) {
        return {
            rightPool: ['brokenHeart'],
            leftPool: style === 'badas' ? ['bang', 'fangs', 'spikes'] : ['drops', 'heart', 'puff']
        }
    }

    // 2. Kembali / Balik / Comeback / Pulang -> panah kembali (↩)
    if (/(\bkembali\b|\bbalik\b|\bpulang\b|\bcomeback\b|\bback\b|\bmuncul\b|\bhadir\b|\bnongol\b|\bbangkit\b|\bundo\b|🔄|↩)/i.test(low)) {
        return {
            rightPool: ['returnArrow'],
            leftPool: style === 'badas' ? ['chevrons', 'glitchbars', 'slashes'] : ['twinstar', 'sparkles', 'puff']
        }
    }

    // 3. Pagi / Matahari / Cerah -> matahari (atau flame/bolt untuk badas)
    if (/(\bpagi\b|\bmorn\w*\b|\bmowning\b|\bsiang\b|\bcerah\b|\bmatahari\b|\bsun\b|☀️|🌞)/i.test(low)) {
        return {
            rightPool: style === 'badas' ? ['flame', 'bolt'] : ['sun'],
            leftPool: style === 'badas' ? ['slashes', 'chevrons'] : ['sparkles', 'twinstar']
        }
    }

    // 4. Halo / Hai / Sapaan / Dadah -> tangan melambai (👋)
    if (/(\bhalo+\b|\bhallo+\b|\bhai+\b|\bhey+\b|\bhei+\b|\bassalam\w*\b|\basalam\w*\b|\bdadah\b|\bbye+\b|\bbai+\b|\bsampai\s*jumpa\b|\bwelcome\b|\bselamat\s*datang\b|👋)/i.test(low)) {
        return {
            rightPool: ['wave'],
            leftPool: style === 'badas' ? ['slashes', 'chevrons', 'bang'] : ['sparkles', 'twinstar', 'heart']
        }
    }

    // 5. Malam / Tidur / Bobo -> bulan
    if (/(\bmalam\b|\bmalem\b|\btidur\b|\bbobo\b|\bbubu\b|\bngantuk\b|\bmimpi\b|\bnight\b|\bgoodnight\b|\bgn\b|\bgelap\b|\bsepi\b|\bsunyi\b|🌙|😴)/i.test(low)) {
        return {
            rightPool: style === 'badas' ? ['darkmoon'] : ['moon'],
            leftPool: style === 'badas' ? ['reticle', 'slashes'] : ['twinstar', 'sparkles']
        }
    }

    // 6. Makan / Minum / Laper / Boba -> sendok garpu / boba / ceri
    if (/(\bmakan\w*\b|\blaper\b|\blapar\b|\bnomnom\b|\bmamam\b|\bjajan\b|\bboba\b|\bkopi\b|\bngopi\b|\bminum\b|\bhaus\b|\bnyam\b|\bcemilan\b|\bseblak\b|\bbakso\b|🍜|🧋|🍽️)/i.test(low)) {
        return {
            rightPool: style === 'badas' ? ['flame', 'bolt'] : ['cutlery', 'boba', 'cherry'],
            leftPool: style === 'badas' ? ['slashes', 'fangs'] : ['puff', 'sparkles', 'clover']
        }
    }

    // 7. Musik / Lagu / Nyanyi -> not balok + ornamen lembut/edgy
    if (/(\blagu\b|\bmusik\b|\bnyanyi\w*\b|\bkaraoke\b|\bvibes\b|\bplaylist\b|\bkonser\b|\bnada\b|🎵|🎶|🎧)/i.test(low)) {
        return {
            rightPool: style === 'badas' ? ['wings', 'blade', 'bolt'] : ['butterfly', 'flower', 'cloud', 'boba'],
            leftPool: style === 'badas' ? ['glitchbars', 'slashes'] : ['musicnote']
        }
    }

    // 8. Boss / Level / Gas / Api / Garang / Bahaya -> mahkota, petir, api, tengkorak, katana, dll
    if (/(\bboss\b|\bbos\b|\blevel\b|\bsultan\b|\braja\b|\bjuara\b|\bmenang\b|\bwin\b|\bpro\b|\bdewa\b|\bkuat\b|\bgas+\b|\bhajar\b|\blawan\b|\bmercy\b|\bgarang\b|\bapi\b|\bbakar\b|\bneraka\b|\bpetir\b|\bkaget\b|\bshock\b|\bwarning\b|\bbahaya\b|\bawas\b|\btengkorak\b|\bmati\b|\bkill\b|🔥|⚡|💀|👑|⚔️)/i.test(low)) {
        return {
            rightPool: style === 'badas'
                ? ['bolt', 'crown', 'flame', 'skull', 'wings', 'shuriken', 'blade', 'horns', 'hazard', 'crosshair', 'katana', 'scythe', 'vortex', 'tigerClaw', 'chainLink', 'phoenix', 'shieldSpike']
                : ['crown', 'bang', 'diamond', 'sparkles'],
            leftPool: style === 'badas'
                ? ['spikes', 'slashes', 'bang', 'chevrons', 'trispikes', 'clawLeft', 'lightningMini', 'crossSwords', 'hazardBars']
                : ['sparkles', 'twinstar', 'sparkleTrio']
        }
    }

    // 9. Cinta / Imut / Cantik / Lucu / Feminim -> pita, bunga, lipstik, parfum, cermin, berlian, kupu-kupu, dll
    if (/(\bsayang\b|\bcinta\b|\blove\b|\blov\b|\bayang\b|\bbucin\b|\bpeluk\b|\bcium\b|\bgemes\b|\bgemoy\b|\bimut\b|\blucu\b|\bcantik\b|\bganteng\b|\bmanis\b|\bprincess\b|\bqueen\b|\bgirl\b|\bpink\b|\bslay\b|\bbestie\b|\bcute\b|🎀|🌸|🦋|💖|💕|💄|💅|💎)/i.test(low)) {
        return {
            rightPool: style === 'badas'
                ? ['crown', 'wings', 'darkmoon', 'phoenix']
                : ['bow', 'flower', 'butterfly', 'cherry', 'crown', 'catpaw', 'lipstick', 'perfume', 'mirror', 'strawberry', 'cupcake', 'diamond', 'ribbonHeart'],
            leftPool: style === 'badas'
                ? ['slashes', 'trispikes', 'fangs']
                : ['heart', 'miniflower', 'sparkles', 'kiss', 'ribbonCurl', 'sparkleTrio', 'butterflyMini']
        }
    }

    return null
}

function resolveDoodleTheme(style, colorVariant, text = '') {
    const cue = detectDoodleSemanticCue(text, style)
    const randScale = (min, span) => Number((min + Math.random() * span).toFixed(2))
    const sizeMeta = {
        heroScale: randScale(1.20, 0.36),
        leftScale: randScale(1.18, 0.34),
        bottomScale: randScale(1.18, 0.30),
        cornerScale: randScale(1.22, 0.43)
    }

    if (style === 'badas') {
        const last = lastDoodlePick.badas
        const paletteKey = BADAS_PALETTES[colorVariant]
            ? colorVariant
            : pickRandomFresh(Object.keys(BADAS_PALETTES), last.paletteKey)
        const palette = BADAS_PALETTES[paletteKey]
        const leftPool = cue?.leftPool?.length ? cue.leftPool : BADAS_LEFT_VARIANTS
        const rightPool = cue?.rightPool?.length ? cue.rightPool : BADAS_RIGHT_VARIANTS
        const leftVariant = pickRandomFresh(leftPool, last.left)
        const rightVariant = pickRandomFresh(rightPool, last.right)
        const bottomVariant = pickRandomFresh(BADAS_BOTTOM_VARIANTS, last.bottom)
        const boxStyle = pickRandomFresh(BADAS_BOX_STYLES, last.box)
        const underlineStyle = pickRandomFresh(BADAS_UNDERLINES)
        if (!BADAS_PALETTES[colorVariant]) last.paletteKey = paletteKey
        last.left = leftVariant
        last.right = rightVariant
        last.bottom = bottomVariant
        last.box = boxStyle
        return {
            style: 'badas',
            palette,
            leftVariant,
            rightVariant,
            bottomVariant,
            boxStyle,
            underlineStyle,
            scatterSeed: Math.floor(Math.random() * 10000),
            ...sizeMeta
        }
    }

    const last = lastDoodlePick.cute
    const paletteKey = CUTE_PALETTES[colorVariant]
        ? colorVariant
        : pickRandomFresh(Object.keys(CUTE_PALETTES), last.paletteKey)
    const palette = CUTE_PALETTES[paletteKey]
    const leftPool = cue?.leftPool?.length ? cue.leftPool : CUTE_LEFT_VARIANTS
    const rightPool = cue?.rightPool?.length ? cue.rightPool : CUTE_RIGHT_VARIANTS
    const leftVariant = pickRandomFresh(leftPool, last.left)
    const rightVariant = pickRandomFresh(rightPool, last.right)
    const bottomVariant = pickRandomFresh(CUTE_BOTTOM_VARIANTS, last.bottom)
    const boxStyle = pickRandomFresh(CUTE_BOX_STYLES, last.box)
    const underlineStyle = pickRandomFresh(CUTE_UNDERLINES)
    if (!CUTE_PALETTES[colorVariant]) last.paletteKey = paletteKey
    last.left = leftVariant
    last.right = rightVariant
    last.bottom = bottomVariant
    last.box = boxStyle
    return {
        style: 'cute',
        palette,
        leftVariant,
        rightVariant,
        bottomVariant,
        boxStyle,
        underlineStyle,
        scatterSeed: Math.floor(Math.random() * 10000),
        ...sizeMeta
    }
}

function estimateDoodleTokenWidth(token, fontSizePx, bold = false) {
    if (token.type === 'emoji') return fontSizePx * 1.08
    const mul = bold ? 1.04 : 1.0
    let units = 0
    for (const ch of token.value) {
        if (ch === ' ') units += 0.30
        else if (/[ilI1.,!':;|`j]/.test(ch)) units += 0.28 * mul
        else if (/[frtJ]/.test(ch)) units += 0.38 * mul
        else if (/[mw]/.test(ch)) units += 0.90 * mul
        else if (/[MW@OQG]/.test(ch)) units += 0.92 * mul
        else if (/[A-Z]/.test(ch)) units += 0.71 * mul
        else if (/[bdghknopq]/.test(ch)) units += 0.62 * mul
        else units += 0.54 * mul
    }
    return units * fontSizePx
}

function measureDoodleWordWidth(word, fontSizePx, bold = false) {
    return tokenizeLineWithEmoji(word).reduce((sum, t) => sum + estimateDoodleTokenWidth(t, fontSizePx, bold), 0)
}

function measureDoodleLineWidth(words, fontSizePx, spaceRatio = 0.32, bold = false) {
    if (!words || !words.length) return 0
    const spaceW = fontSizePx * spaceRatio
    let total = 0
    for (let i = 0; i < words.length; i++) {
        total += measureDoodleWordWidth(words[i], fontSizePx, bold)
        if (i > 0) total += spaceW
    }
    return total
}

function wrapDoodleLines(text, fontSizePx, maxTopW, maxW, bold = false, maxLines = 6) {
    const rawParas = String(text || '').trim().split(/\r?\n/).map(p => p.trim()).filter(Boolean)
    if (!rawParas.length) return []

    const spaceW = fontSizePx * 0.32
    if (rawParas.length > 1) {
        const lines = []
        for (const para of rawParas) {
            const words = para.split(/\s+/).filter(Boolean)
            let cur = []
            let curW = 0
            for (const word of words) {
                const limitW = lines.length === 0 ? maxTopW : maxW
                const ww = measureDoodleWordWidth(word, fontSizePx, bold)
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
    if (allWords.length === 1) return [[allWords[0]]]
    if (allWords.length === 2) return [[allWords[0]], [allWords[1]]]

    const lines = []
    let cur = []
    let curW = 0
    for (let i = 0; i < allWords.length; i++) {
        const word = allWords[i]
        const limitW = lines.length === 0 ? maxTopW : maxW
        const ww = measureDoodleWordWidth(word, fontSizePx, bold)
        if (cur.length === 0) {
            cur.push(word)
            curW = ww
        } else if (curW + spaceW + ww <= limitW) {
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

function computeDoodleLayout(text, { canvasSize = 512, pad = 42, bold = false } = {}) {
    const maxW = canvasSize - pad * 2
    const sideOrnamentReserveW = 128
    const maxTopW = maxW - sideOrnamentReserveW
    const boxMaxTextW = maxW - 46
    const totalWords = String(text || '').trim().split(/\s+/).filter(Boolean).length

    for (let fsSize = 86; fsSize >= 28; fsSize -= 2) {
        const lines = wrapDoodleLines(text, fsSize, maxTopW, boxMaxTextW, bold, 6)
        if (!lines.length) continue
        const renderedWords = lines.reduce((acc, l) => acc + l.length, 0)
        if (renderedWords < totalWords && fsSize > 30) continue

        const boxPadX = Math.max(20, Math.round(fsSize * 0.28))
        const boxPadY = Math.max(10, Math.round(fsSize * 0.14))
        const lineH = Math.round(fsSize * 1.26)
        const extraBoxGap = lines.length > 1 ? Math.round(fsSize * 0.22) : 0
        const topHeadroom = lines.length === 1 ? 96 : Math.round(fsSize * 0.42)
        const totalContentH = topHeadroom + (lines.length * lineH) + extraBoxGap + (boxPadY * 2) + 34
        if (totalContentH > canvasSize - pad * 1.25 && fsSize > 30) continue

        let fits = true
        for (let idx = 0; idx < lines.length; idx++) {
            const w = measureDoodleLineWidth(lines[idx], fsSize, 0.32, bold)
            const limit = (lines.length > 1 && idx === 0)
                ? maxTopW
                : (idx === lines.length - 1 ? boxMaxTextW : maxW)
            if (w > limit) {
                fits = false
                break
            }
        }
        if (!fits && fsSize > 30) continue

        return { fsSize, lineH, lines, pad, maxW, sideOrnamentReserveW, boxPadX, boxPadY, extraBoxGap, canvasSize, bold }
    }

    const fallbackSize = 28
    return {
        fsSize: fallbackSize,
        lineH: Math.round(fallbackSize * 1.26),
        lines: wrapDoodleLines(text, fallbackSize, maxTopW, boxMaxTextW, bold, 8),
        pad,
        maxW,
        sideOrnamentReserveW,
        boxPadX: 18,
        boxPadY: 8,
        extraBoxGap: 10,
        canvasSize,
        bold
    }
}

function buildDoodleOrnamentsSvg({ themeMeta, firstAnchorX, firstAnchorY, ornX, ornY, scale, boxX, boxY, bottomBoxW, boxH, canvasSize }) {
    const {
        style,
        palette,
        leftVariant,
        rightVariant,
        bottomVariant,
        scatterSeed,
        heroScale = 1.32,
        leftScale = 1.28,
        bottomScale = 1.28,
        cornerScale = 1.35
    } = themeMeta
    const effHeroScale = rightVariant === 'sun' ? Math.min(heroScale, 1.24) : heroScale
    const wrapScaled = (arr, cx, cy, sx, sy = sx) =>
        `<g transform="translate(${cx.toFixed(1)}, ${cy.toFixed(1)}) scale(${sx}, ${sy}) translate(${(-cx).toFixed(1)}, ${(-cy).toFixed(1)})">${arr.join('\n        ')}</g>`
    const cs = cornerScale
    const parts = []
    const drawFourStar = (x, y, s, col) => `<path d="M ${x} ${y - s} Q ${x} ${y} ${x + s} ${y} Q ${x} ${y} ${x} ${y + s} Q ${x} ${y} ${x - s} ${y} Q ${x} ${y} ${x} ${y - s} Z" fill="${col}"/>`

    if (style === 'cute') {
        // 0) Taburan sudut latar feminin agar frame terasa penuh, manis & hidup (ukuran ikut acak lebih besar)
        const sMod = scatterSeed % 6
        const drawMiniHeart = (hx, hy, sz, col) => `<path d="M ${hx} ${hy} C ${hx - sz} ${hy - sz * 1.1}, ${hx - sz * 1.6} ${hy + sz * 0.3}, ${hx} ${hy + sz * 1.3} C ${hx + sz * 1.6} ${hy + sz * 0.3}, ${hx + sz} ${hy - sz * 1.1}, ${hx} ${hy} Z" fill="${col}"/>`
        if (sMod === 0) {
            parts.push(drawFourStar(42, 44, 13 * cs, palette.accentSoft))
            parts.push(`<circle cx="70" cy="36" r="${(4.5 * cs).toFixed(1)}" fill="${palette.ornamentMain}"/>`)
            parts.push(drawMiniHeart(canvasSize - 46, 44, 8 * cs, palette.accent))
            parts.push(drawFourStar(canvasSize - 44, canvasSize - 44, 12 * cs, palette.ornamentMain))
            parts.push(drawMiniHeart(46, canvasSize - 46, 7.5 * cs, palette.accentSoft))
        } else if (sMod === 1) {
            parts.push(`<circle cx="42" cy="46" r="${(6.5 * cs).toFixed(1)}" fill="${palette.accentSoft}"/>`)
            parts.push(`<circle cx="58" cy="36" r="${(4.5 * cs).toFixed(1)}" fill="${palette.accent}"/>`)
            parts.push(`<circle cx="36" cy="66" r="${(4 * cs).toFixed(1)}" fill="${palette.ornamentMain}"/>`)
            parts.push(drawFourStar(canvasSize - 46, 44, 11 * cs, palette.ornamentMain))
            parts.push(`<circle cx="${canvasSize - 42}" cy="${canvasSize - 50}" r="${(6.5 * cs).toFixed(1)}" fill="${palette.accentSoft}"/>`)
            parts.push(`<circle cx="${canvasSize - 60}" cy="${canvasSize - 38}" r="${(4.2 * cs).toFixed(1)}" fill="${palette.accent}"/>`)
        } else if (sMod === 2) {
            // kelopak sakura & pita sudut
            parts.push(`<ellipse cx="44" cy="42" rx="${(10 * cs).toFixed(1)}" ry="${(5.5 * cs).toFixed(1)}" transform="rotate(-25 44 42)" fill="${palette.accentSoft}"/>`)
            parts.push(`<ellipse cx="62" cy="56" rx="${(8 * cs).toFixed(1)}" ry="${(4.5 * cs).toFixed(1)}" transform="rotate(18 62 56)" fill="${palette.accent}"/>`)
            parts.push(`<path d="M 28 ${canvasSize - 44} Q 48 ${canvasSize - 62} 68 ${canvasSize - 44}" fill="none" stroke="${palette.accentSoft}" stroke-width="${(4.8 * cs).toFixed(1)}" stroke-linecap="round"/>`)
            parts.push(drawFourStar(canvasSize - 46, canvasSize - 44, 13 * cs, palette.ornamentMain))
            parts.push(`<ellipse cx="${canvasSize - 44}" cy="46" rx="${(9 * cs).toFixed(1)}" ry="${(5 * cs).toFixed(1)}" transform="rotate(30 ${canvasSize - 44} 46)" fill="${palette.accentSoft}"/>`)
        } else if (sMod === 3) {
            // mutiara sudut manis (pearl corners)
            parts.push(`<circle cx="38" cy="38" r="${(5.5 * cs).toFixed(1)}" fill="${palette.accent}"/>`)
            parts.push(`<circle cx="56" cy="34" r="${(4.2 * cs).toFixed(1)}" fill="${palette.accentSoft}"/>`)
            parts.push(`<circle cx="36" cy="56" r="${(4.2 * cs).toFixed(1)}" fill="${palette.ornamentMain}"/>`)
            parts.push(drawMiniHeart(canvasSize - 46, canvasSize - 48, 8.5 * cs, palette.accent))
            parts.push(drawFourStar(44, canvasSize - 44, 11 * cs, palette.ornamentMain))
        } else if (sMod === 4) {
            // kupu-kupu sudut & sparkle pastel
            parts.push(drawMiniHeart(46, 44, 8.5 * cs, palette.accentSoft))
            parts.push(drawFourStar(70, 40, 8 * cs, palette.ornamentMain))
            parts.push(`<ellipse cx="${canvasSize - 46}" cy="${canvasSize - 46}" rx="${(9 * cs).toFixed(1)}" ry="${(6.5 * cs).toFixed(1)}" transform="rotate(-20 ${canvasSize - 46} ${canvasSize - 46})" fill="${palette.accentSoft}"/>`)
            parts.push(`<ellipse cx="${canvasSize - 34}" cy="${canvasSize - 38}" rx="${(7 * cs).toFixed(1)}" ry="${(5 * cs).toFixed(1)}" transform="rotate(15 ${canvasSize - 34} ${canvasSize - 38})" fill="${palette.accent}"/>`)
            parts.push(drawFourStar(42, canvasSize - 44, 10 * cs, palette.accent))
        } else {
            // frame garis renda sudut lembut
            parts.push(`<path d="M 24 66 L 24 28 Q 24 24 28 24 L 66 24" fill="none" stroke="${palette.accentSoft}" stroke-width="${(4.5 * Math.min(cs, 1.35)).toFixed(1)}" stroke-linecap="round"/>`)
            parts.push(`<path d="M ${canvasSize - 66} ${canvasSize - 24} L ${canvasSize - 28} ${canvasSize - 24} Q ${canvasSize - 24} ${canvasSize - 24} ${canvasSize - 24} ${canvasSize - 28} L ${canvasSize - 24} ${canvasSize - 66}" fill="none" stroke="${palette.accentSoft}" stroke-width="${(4.5 * Math.min(cs, 1.35)).toFixed(1)}" stroke-linecap="round"/>`)
            parts.push(drawFourStar(canvasSize - 44, 44, 11 * cs, palette.ornamentMain))
            parts.push(drawMiniHeart(44, canvasSize - 44, 8 * cs, palette.accent))
        }

        // 1) Aksen kiri atas (12 variasi feminin, ukuran random lebih besar!)
        const cuteLeftStart = parts.length
        if (leftVariant === 'sparkles') {
            const strokes = [
                { a: -102, d: 14 * scale, l: 14 * scale },
                { a: -135, d: 16 * scale, l: 17 * scale },
                { a: -168, d: 14 * scale, l: 14 * scale }
            ]
            for (const s of strokes) {
                const rad = (s.a * Math.PI) / 180
                parts.push(`<line x1="${(firstAnchorX + Math.cos(rad) * s.d).toFixed(1)}" y1="${(firstAnchorY + Math.sin(rad) * s.d).toFixed(1)}" x2="${(firstAnchorX + Math.cos(rad) * (s.d + s.l)).toFixed(1)}" y2="${(firstAnchorY + Math.sin(rad) * (s.d + s.l)).toFixed(1)}" stroke="${palette.accentSoft}" stroke-width="${Math.max(5.5, 7 * scale).toFixed(1)}" stroke-linecap="round"/>`)
            }
        } else if (leftVariant === 'heart') {
            const hx = firstAnchorX - 18 * scale
            const hy = firstAnchorY - 12 * scale
            const r = 8.5 * scale
            parts.push(`<path d="M ${hx} ${hy + r * 0.4} C ${hx - r * 1.4} ${hy - r}, ${hx - r * 2.2} ${hy + r * 0.8}, ${hx} ${hy + r * 2.1} C ${hx + r * 2.2} ${hy + r * 0.8}, ${hx + r * 1.4} ${hy - r}, ${hx} ${hy + r * 0.4} Z" fill="${palette.accent}"/>`)
            parts.push(`<circle cx="${hx - 14 * scale}" cy="${hy - 10 * scale}" r="${3.5 * scale}" fill="${palette.ornamentMain}"/>`)
        } else if (leftVariant === 'twinstar') {
            parts.push(drawFourStar(firstAnchorX - 16 * scale, firstAnchorY - 10 * scale, 13 * scale, palette.ornamentMain))
            parts.push(drawFourStar(firstAnchorX - 30 * scale, firstAnchorY + 6 * scale, 7 * scale, palette.accent))
        } else if (leftVariant === 'drops') {
            const dx = firstAnchorX - 15 * scale
            const dy = firstAnchorY - 8 * scale
            parts.push(`<path d="M ${dx} ${dy - 11 * scale} Q ${dx + 8 * scale} ${dy + 4 * scale} ${dx} ${dy + 9 * scale} Q ${dx - 8 * scale} ${dy + 4 * scale} ${dx} ${dy - 11 * scale} Z" fill="${palette.accentSoft}"/>`)
            parts.push(`<circle cx="${dx - 13 * scale}" cy="${dy + 11 * scale}" r="${4.2 * scale}" fill="${palette.accent}"/>`)
        } else if (leftVariant === 'puff') {
            parts.push(`<path d="M ${firstAnchorX - 26 * scale} ${firstAnchorY - 6 * scale} Q ${firstAnchorX - 14 * scale} ${firstAnchorY - 18 * scale} ${firstAnchorX - 4 * scale} ${firstAnchorY - 4 * scale}" fill="none" stroke="${palette.accent}" stroke-width="5" stroke-linecap="round"/>`)
            parts.push(`<circle cx="${firstAnchorX - 22 * scale}" cy="${firstAnchorY + 8 * scale}" r="${4.2 * scale}" fill="${palette.ornamentMain}"/>`)
        } else if (leftVariant === 'clover') {
            const cx = firstAnchorX - 16 * scale
            const cy = firstAnchorY - 8 * scale
            parts.push(`<circle cx="${cx - 5}" cy="${cy - 4}" r="6" fill="${palette.accent}"/>`)
            parts.push(`<circle cx="${cx + 5}" cy="${cy - 4}" r="6" fill="${palette.accent}"/>`)
            parts.push(`<circle cx="${cx}" cy="${cy - 12}" r="6" fill="${palette.accentSoft}"/>`)
            parts.push(`<path d="M ${cx} ${cy} Q ${cx - 4} ${cy + 12} ${cx - 10} ${cy + 14}" fill="none" stroke="${palette.ornamentMain}" stroke-width="3.5" stroke-linecap="round"/>`)
        } else if (leftVariant === 'musicnote') {
            const mx = firstAnchorX - 18 * scale
            const my = firstAnchorY + 2 * scale
            parts.push(`<ellipse cx="${mx}" cy="${my}" rx="7" ry="5" transform="rotate(-20 ${mx} ${my})" fill="${palette.accent}"/>`)
            parts.push(`<line x1="${mx + 5}" y1="${my}" x2="${mx + 5}" y2="${my - 20}" stroke="${palette.accent}" stroke-width="4" stroke-linecap="round"/>`)
            parts.push(`<path d="M ${mx + 5} ${my - 20} Q ${mx + 16} ${my - 16} ${mx + 14} ${my - 8}" fill="none" stroke="${palette.ornamentMain}" stroke-width="4" stroke-linecap="round"/>`)
        } else if (leftVariant === 'kiss') {
            // jejak bibir manis (lip mark pastel)
            const kx = firstAnchorX - 18 * scale
            const ky = firstAnchorY - 6 * scale
            parts.push(`<g transform="translate(${kx}, ${ky}) rotate(-18)">
                <path d="M -13 0 Q -6 -9 0 -4 Q 6 -9 13 0 Q 0 3 -13 0 Z" fill="${palette.accent}"/>
                <path d="M -12 2 Q 0 11 12 2 Q 0 4 -12 2 Z" fill="${palette.accentSoft}"/>
            </g>`)
        } else if (leftVariant === 'ribbonCurl') {
            const rx = firstAnchorX - 24 * scale
            const ry = firstAnchorY - 4 * scale
            parts.push(`<path d="M ${rx} ${ry + 12} Q ${rx - 4} ${ry - 14} ${rx + 12} ${ry - 10} Q ${rx + 4} ${ry + 4} ${rx + 18} ${ry - 2}" fill="none" stroke="${palette.accent}" stroke-width="4.5" stroke-linecap="round"/>`)
            parts.push(`<circle cx="${rx + 16}" cy="${ry - 12}" r="3.5" fill="${palette.ornamentMain}"/>`)
        } else if (leftVariant === 'sparkleTrio') {
            parts.push(drawFourStar(firstAnchorX - 14 * scale, firstAnchorY - 14 * scale, 11 * scale, palette.ornamentMain))
            parts.push(drawFourStar(firstAnchorX - 27 * scale, firstAnchorY - 2 * scale, 7.5 * scale, palette.accent))
            parts.push(drawFourStar(firstAnchorX - 16 * scale, firstAnchorY + 10 * scale, 5.5 * scale, palette.accentSoft))
        } else if (leftVariant === 'butterflyMini') {
            const bx = firstAnchorX - 18 * scale
            const by = firstAnchorY - 8 * scale
            parts.push(`<g transform="translate(${bx}, ${by}) rotate(-20)">
                <ellipse cx="-6" cy="-3" rx="6" ry="5" fill="${palette.accent}"/>
                <ellipse cx="6" cy="-3" rx="6" ry="5" fill="${palette.accent}"/>
                <ellipse cx="-5" cy="4" rx="4.5" ry="3.5" fill="${palette.accentSoft}"/>
                <ellipse cx="5" cy="4" rx="4.5" ry="3.5" fill="${palette.accentSoft}"/>
                <rect x="-1.2" y="-7" width="2.4" height="14" rx="1.2" fill="${palette.fg}"/>
            </g>`)
        } else {
            // miniFlower
            const fx = firstAnchorX - 16 * scale
            const fy = firstAnchorY - 8 * scale
            for (let k = 0; k < 5; k++) {
                const a = (k * 2 * Math.PI) / 5
                parts.push(`<circle cx="${(fx + Math.cos(a) * 8).toFixed(1)}" cy="${(fy + Math.sin(a) * 8).toFixed(1)}" r="5" fill="${palette.accentSoft}"/>`)
            }
            parts.push(`<circle cx="${fx}" cy="${fy}" r="4.5" fill="${palette.ornamentMain}"/>`)
        }
        const cuteLeftSlice = parts.splice(cuteLeftStart)
        parts.push(wrapScaled(cuteLeftSlice, firstAnchorX - 16 * scale, firstAnchorY - 6 * scale, leftScale))

        // 2) Ornamen utama kanan atas (22 variasi feminin, ukuran random lebih besar!)
        const cuteRightStart = parts.length
        const r = Math.max(24, Math.min(40, Math.round(32 * scale)))
        if (rightVariant === 'sun') {
            for (let i = 0; i < 10; i++) {
                const a = (i * 2 * Math.PI) / 10 - Math.PI / 2
                parts.push(`<line x1="${(ornX + Math.cos(a) * (r + 7)).toFixed(1)}" y1="${(ornY + Math.sin(a) * (r + 7)).toFixed(1)}" x2="${(ornX + Math.cos(a) * (r + 16)).toFixed(1)}" y2="${(ornY + Math.sin(a) * (r + 16)).toFixed(1)}" stroke="${palette.ornamentSub}" stroke-width="5.5" stroke-linecap="round"/>`)
            }
            parts.push(`<circle cx="${ornX}" cy="${ornY}" r="${r + 5}" fill="${palette.ornamentSub}" opacity="0.45"/>`)
            parts.push(`<circle cx="${ornX}" cy="${ornY}" r="${r}" fill="${palette.ornamentMain}"/>`)
        } else if (rightVariant === 'moon') {
            parts.push(`<circle cx="${ornX}" cy="${ornY}" r="${r}" fill="${palette.ornamentMain}"/>`)
            parts.push(`<circle cx="${ornX + r * 0.42}" cy="${ornY - r * 0.25}" r="${r * 0.85}" fill="${palette.bg}"/>`)
            parts.push(drawFourStar(ornX + r * 0.65, ornY - r * 0.45, 11, palette.accent))
            parts.push(`<circle cx="${ornX - r * 0.8}" cy="${ornY + r * 0.6}" r="4.5" fill="${palette.ornamentSub}"/>`)
        } else if (rightVariant === 'cutlery') {
            parts.push(`<g transform="translate(${ornX}, ${ornY})">
                <g transform="rotate(-28)">
                    <line x1="0" y1="-26" x2="0" y2="30" stroke="#D1D5DB" stroke-width="5.5" stroke-linecap="round"/>
                    <ellipse cx="0" cy="-22" rx="10" ry="13" fill="#E5E7EB" stroke="#D1D5DB" stroke-width="2"/>
                </g>
                <g transform="rotate(28)">
                    <line x1="0" y1="-24" x2="0" y2="30" stroke="#D1D5DB" stroke-width="5.5" stroke-linecap="round"/>
                    <line x1="-6" y1="-29" x2="-6" y2="-16" stroke="#D1D5DB" stroke-width="3.5" stroke-linecap="round"/>
                    <line x1="0" y1="-30" x2="0" y2="-16" stroke="#D1D5DB" stroke-width="3.5" stroke-linecap="round"/>
                    <line x1="6" y1="-29" x2="6" y2="-16" stroke="#D1D5DB" stroke-width="3.5" stroke-linecap="round"/>
                </g>
                <path d="M 0 3 C -18 -10 -24 12 -4 7 Z" fill="${palette.accent}"/>
                <path d="M 0 3 C 18 -10 24 12 4 7 Z" fill="${palette.accent}"/>
                <line x1="-2" y1="6" x2="-11" y2="23" stroke="${palette.ornamentMain}" stroke-width="4" stroke-linecap="round"/>
                <line x1="2" y1="6" x2="11" y2="23" stroke="${palette.ornamentMain}" stroke-width="4" stroke-linecap="round"/>
                <circle cx="0" cy="4" r="5" fill="${palette.ornamentMain}"/>
            </g>`)
        } else if (rightVariant === 'bow') {
            parts.push(`<g transform="translate(${ornX}, ${ornY}) rotate(-10)">
                <path d="M 0 0 C -26 -22 -34 18 -4 7 Z" fill="${palette.accent}"/>
                <path d="M 0 0 C 26 -22 34 18 4 7 Z" fill="${palette.accent}"/>
                <line x1="-3" y1="5" x2="-16" y2="28" stroke="${palette.accent}" stroke-width="5.5" stroke-linecap="round"/>
                <line x1="3" y1="5" x2="16" y2="28" stroke="${palette.accent}" stroke-width="5.5" stroke-linecap="round"/>
                <circle cx="0" cy="2" r="7" fill="${palette.ornamentMain}"/>
            </g>`)
        } else if (rightVariant === 'cloud') {
            parts.push(`<g transform="translate(${ornX}, ${ornY})">
                <circle cx="-14" cy="4" r="15" fill="${palette.accentSoft}"/>
                <circle cx="4" cy="-6" r="19" fill="${palette.accentSoft}"/>
                <circle cx="20" cy="5" r="14" fill="${palette.accentSoft}"/>
                <rect x="-18" y="3" width="42" height="16" rx="8" fill="${palette.accentSoft}"/>
                ${drawFourStar(-22, -16, 9, palette.ornamentMain)}
            </g>`)
        } else if (rightVariant === 'crown') {
            parts.push(`<g transform="translate(${ornX}, ${ornY}) rotate(8)">
                <path d="M -24 14 L -28 -12 L -10 2 L 0 -18 L 10 2 L 28 -12 L 24 14 Z" fill="${palette.ornamentMain}" stroke="${palette.accent}" stroke-width="3.5" stroke-linejoin="round"/>
                <circle cx="0" cy="-21" r="4" fill="${palette.accent}"/>
                <circle cx="-28" cy="-15" r="3.5" fill="${palette.accent}"/>
                <circle cx="28" cy="-15" r="3.5" fill="${palette.accent}"/>
            </g>`)
        } else if (rightVariant === 'cherry') {
            parts.push(`<g transform="translate(${ornX}, ${ornY})">
                <path d="M -12 8 Q -2 -18 8 -24 Q 4 -6 14 10" fill="none" stroke="#86EFAC" stroke-width="4" stroke-linecap="round"/>
                <ellipse cx="14" cy="-20" rx="10" ry="5" transform="rotate(-24 14 -20)" fill="#86EFAC"/>
                <circle cx="-13" cy="14" r="12" fill="${palette.accent}"/>
                <circle cx="14" cy="16" r="12" fill="${palette.ornamentMain}"/>
                <circle cx="-17" cy="10" r="3" fill="#FFFFFF" opacity="0.7"/>
                <circle cx="10" cy="12" r="3" fill="#FFFFFF" opacity="0.7"/>
            </g>`)
        } else if (rightVariant === 'catpaw') {
            parts.push(`<g transform="translate(${ornX}, ${ornY}) rotate(12)">
                <ellipse cx="0" cy="10" rx="16" ry="13" fill="${palette.accent}"/>
                <circle cx="-16" cy="-7" r="6" fill="${palette.accent}"/>
                <circle cx="-5" cy="-15" r="6" fill="${palette.accent}"/>
                <circle cx="7" cy="-15" r="6" fill="${palette.accent}"/>
                <circle cx="17" cy="-6" r="6" fill="${palette.accent}"/>
                <ellipse cx="0" cy="11" rx="8" ry="6" fill="${palette.ornamentSub}"/>
            </g>`)
        } else if (rightVariant === 'flower') {
            parts.push(`<g transform="translate(${ornX}, ${ornY})">`)
            for (let k = 0; k < 6; k++) {
                const a = (k * 2 * Math.PI) / 6
                parts.push(`<circle cx="${(Math.cos(a) * 16).toFixed(1)}" cy="${(Math.sin(a) * 16).toFixed(1)}" r="11" fill="${palette.accent}"/>`)
            }
            parts.push(`<circle cx="0" cy="0" r="10" fill="${palette.ornamentMain}"/></g>`)
        } else if (rightVariant === 'butterfly') {
            parts.push(`<g transform="translate(${ornX}, ${ornY}) rotate(-12)">
                <ellipse cx="-14" cy="-8" rx="13" ry="11" fill="${palette.accent}"/>
                <ellipse cx="14" cy="-8" rx="13" ry="11" fill="${palette.accent}"/>
                <ellipse cx="-11" cy="10" rx="10" ry="8" fill="${palette.accentSoft}"/>
                <ellipse cx="11" cy="10" rx="10" ry="8" fill="${palette.accentSoft}"/>
                <rect x="-2.5" y="-14" width="5" height="28" rx="2.5" fill="${palette.fg}"/>
                <circle cx="-8" cy="-20" r="2.5" fill="${palette.ornamentMain}"/>
                <circle cx="8" cy="-20" r="2.5" fill="${palette.ornamentMain}"/>
            </g>`)
        } else if (rightVariant === 'boba') {
            parts.push(`<g transform="translate(${ornX}, ${ornY}) rotate(8)">
                <line x1="4" y1="-34" x2="2" y2="-14" stroke="${palette.accent}" stroke-width="5" stroke-linecap="round"/>
                <polygon points="-16,-14 16,-14 12,24 -12,24" fill="${palette.boxBg}" stroke="${palette.accent}" stroke-width="4" stroke-linejoin="round"/>
                <rect x="-18" y="-18" width="36" height="6" rx="3" fill="${palette.accent}"/>
                <circle cx="-5" cy="16" r="3" fill="${palette.fg}"/>
                <circle cx="4" cy="18" r="3" fill="${palette.fg}"/>
                <circle cx="0" cy="10" r="3" fill="${palette.fg}"/>
            </g>`)
        } else if (rightVariant === 'wave') {
            // tangan melambai pastel (halo / hai / dadah)
            parts.push(`<g transform="translate(${ornX}, ${ornY}) rotate(-12)">
                <path d="M -27 -8 Q -34 4 -25 16" fill="none" stroke="${palette.ornamentMain}" stroke-width="4" stroke-linecap="round"/>
                <path d="M 27 -10 Q 34 2 25 14" fill="none" stroke="${palette.accent}" stroke-width="4" stroke-linecap="round"/>
                <rect x="-15" y="-17" width="6.5" height="17" rx="3.2" transform="rotate(-12 -12 -8)" fill="#FFE4C4" stroke="${palette.accent}" stroke-width="2.5"/>
                <rect x="-7.5" y="-24" width="6.8" height="22" rx="3.4" transform="rotate(-4 -4 -12)" fill="#FFE4C4" stroke="${palette.accent}" stroke-width="2.5"/>
                <rect x="0.5" y="-26" width="6.8" height="24" rx="3.4" fill="#FFE4C4" stroke="${palette.accent}" stroke-width="2.5"/>
                <rect x="8" y="-22" width="6.5" height="20" rx="3.2" transform="rotate(8 11 -12)" fill="#FFE4C4" stroke="${palette.accent}" stroke-width="2.5"/>
                <rect x="-22" y="2" width="14" height="7" rx="3.5" transform="rotate(28 -15 5)" fill="#FFE4C4" stroke="${palette.accent}" stroke-width="2.5"/>
                <rect x="-14" y="-4" width="28" height="25" rx="12" fill="#FFE4C4" stroke="${palette.accent}" stroke-width="3"/>
                <ellipse cx="0" cy="8" rx="11" ry="10" fill="#FFE4C4"/>
            </g>`)
        } else if (rightVariant === 'returnArrow') {
            // panah kembali U-turn lembut (kembali / balik / pulang)
            parts.push(`<g transform="translate(${ornX}, ${ornY})">
                <path d="M -16 16 L 6 16 A 14 14 0 0 0 6 -12 L -16 -12" fill="none" stroke="${palette.accent}" stroke-width="8" stroke-linecap="round"/>
                <polyline points="-4,-23 -18,-12 -4,-1" fill="none" stroke="${palette.accent}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>
                ${drawFourStar(20, -18, 9, palette.ornamentMain)}
                <circle cx="-18" cy="16" r="4" fill="${palette.ornamentMain}"/>
            </g>`)
        } else if (rightVariant === 'brokenHeart') {
            // hati retak + air mata pastel (baperan / galau / sedih)
            parts.push(`<g transform="translate(${ornX}, ${ornY})">
                <path d="M -2 -10 C -14 -24 -30 -12 -26 4 C -23 16 -8 24 -2 28 L -5 14 L 1 4 L -5 -4 Z" fill="${palette.accent}"/>
                <path d="M 3 -10 C 15 -24 31 -12 27 4 C 24 16 9 24 3 28 L 0 14 L 6 4 L 0 -4 Z" fill="${palette.accentSoft}"/>
                <path d="M -17 20 Q -11 29 -17 33 Q -23 29 -17 20 Z" fill="#93C5FD"/>
                <path d="M 18 18 Q 23 26 18 29 Q 13 26 18 18 Z" fill="${palette.ornamentMain}"/>
            </g>`)
        } else if (rightVariant === 'lipstick') {
            // lipstik pastel feminin + kilau
            parts.push(`<g transform="translate(${ornX}, ${ornY}) rotate(14)">
                <polygon points="-7,-12 7,-22 7,-4 -7,-4" fill="${palette.accent}"/>
                <rect x="-9" y="-4" width="18" height="9" rx="2" fill="${palette.ornamentMain}"/>
                <rect x="-11" y="5" width="22" height="22" rx="4" fill="${palette.boxBg}" stroke="${palette.accent}" stroke-width="3.5"/>
                ${drawFourStar(16, -20, 7, palette.ornamentMain)}
            </g>`)
        } else if (rightVariant === 'perfume') {
            // botol parfum pita feminin
            parts.push(`<g transform="translate(${ornX}, ${ornY}) rotate(-6)">
                <rect x="-7" y="-26" width="14" height="9" rx="3" fill="${palette.ornamentMain}"/>
                <rect x="-5" y="-17" width="10" height="5" fill="${palette.accentSoft}"/>
                <rect x="-20" y="-12" width="40" height="36" rx="12" fill="${palette.boxBg}" stroke="${palette.accent}" stroke-width="4"/>
                <rect x="-14" y="-4" width="28" height="18" rx="6" fill="${palette.accentSoft}"/>
                ${drawMiniHeart(0, 2, 5.5, palette.accent)}
            </g>`)
        } else if (rightVariant === 'mirror') {
            // cermin genggam princess (princess hand mirror)
            parts.push(`<g transform="translate(${ornX}, ${ornY}) rotate(12)">
                <circle cx="0" cy="-6" r="20" fill="${palette.boxBg}" stroke="${palette.accent}" stroke-width="5"/>
                <circle cx="0" cy="-6" r="14" fill="${palette.accentSoft}"/>
                <line x1="-7" y1="-12" x2="2" y2="-3" stroke="#FFFFFF" stroke-width="3" stroke-linecap="round"/>
                <rect x="-4" y="13" width="8" height="18" rx="4" fill="${palette.accent}"/>
                ${drawFourStar(18, -22, 8, palette.ornamentMain)}
            </g>`)
        } else if (rightVariant === 'strawberry') {
            // stroberi imut pastel
            parts.push(`<g transform="translate(${ornX}, ${ornY}) rotate(-10)">
                <path d="M -18 -8 C -20 12 -6 26 0 28 C 6 26 20 12 18 -8 C 14 -16 -14 -16 -18 -8 Z" fill="${palette.accent}"/>
                <path d="M -12 -14 L 0 -6 L 12 -14 L 4 -22 L -4 -22 Z" fill="#86EFAC"/>
                <circle cx="-6" cy="-2" r="2" fill="${palette.ornamentSub}"/>
                <circle cx="6" cy="0" r="2" fill="${palette.ornamentSub}"/>
                <circle cx="0" cy="8" r="2" fill="${palette.ornamentSub}"/>
                <circle cx="-5" cy="14" r="2" fill="${palette.ornamentSub}"/>
                <circle cx="6" cy="13" r="2" fill="${palette.ornamentSub}"/>
            </g>`)
        } else if (rightVariant === 'cupcake') {
            // cupcake krim ceri manis
            parts.push(`<g transform="translate(${ornX}, ${ornY})">
                <polygon points="-18,4 18,4 13,26 -13,26" fill="${palette.ornamentMain}" stroke="${palette.accent}" stroke-width="3" stroke-linejoin="round"/>
                <path d="M -22 4 C -22 -14 22 -14 22 4 Z" fill="${palette.accentSoft}"/>
                <path d="M -14 -6 C -10 -20 10 -20 14 -6 Z" fill="${palette.accent}"/>
                <circle cx="0" cy="-22" r="6" fill="#FB7185"/>
                <circle cx="-2" cy="-24" r="1.8" fill="#FFFFFF"/>
            </g>`)
        } else if (rightVariant === 'diamond') {
            // berlian berkilau (sparkling gem)
            parts.push(`<g transform="translate(${ornX}, ${ornY}) rotate(8)">
                <polygon points="-16,-16 16,-16 26,-2 0,26 -26,-2" fill="${palette.accentSoft}" stroke="${palette.accent}" stroke-width="3.5" stroke-linejoin="round"/>
                <polyline points="-26,-2 26,-2" stroke="${palette.accent}" stroke-width="2.5"/>
                <polyline points="-12,-16 -6,-2 0,26 6,-2 12,-16" fill="none" stroke="${palette.ornamentMain}" stroke-width="2.5"/>
                ${drawFourStar(-24, -20, 8, palette.ornamentMain)}
            </g>`)
        } else if (rightVariant === 'ribbonHeart') {
            // hati + ikatan pita satin
            parts.push(`<g transform="translate(${ornX}, ${ornY}) rotate(-6)">
                ${drawMiniHeart(0, -8, 16, palette.accent)}
                <path d="M 0 12 C -18 0 -24 20 -3 16 Z" fill="${palette.ornamentMain}"/>
                <path d="M 0 12 C 18 0 24 20 3 16 Z" fill="${palette.ornamentMain}"/>
                <circle cx="0" cy="14" r="4.5" fill="${palette.accentSoft}"/>
            </g>`)
        } else {
            // bang !!
            parts.push(`<g transform="translate(${ornX}, ${ornY}) rotate(14)">
                <rect x="-12" y="-26" width="10" height="32" rx="5" fill="${palette.accent}"/>
                <circle cx="-7" cy="15" r="5.5" fill="${palette.accent}"/>
                <rect x="6" y="-18" width="9" height="24" rx="4.5" fill="${palette.accentSoft}"/>
                <circle cx="10.5" cy="15" r="4.5" fill="${palette.accentSoft}"/>
            </g>`)
        }
        const cuteRightSlice = parts.splice(cuteRightStart)
        parts.push(wrapScaled(cuteRightSlice, ornX, ornY, effHeroScale))

        // 3) Ornamen bawah box (12 variasi feminin, ukuran random lebih besar!)
        const cuteBottomStart = parts.length
        const dy = boxY + boxH + 18
        if (bottomVariant === 'dash') {
            const dashW = Math.min(115, Math.max(58, bottomBoxW * 0.28))
            const dashX2 = boxX + bottomBoxW - 6
            parts.push(`<line x1="${(dashX2 - dashW).toFixed(1)}" y1="${dy}" x2="${dashX2.toFixed(1)}" y2="${dy}" stroke="${palette.accent}" stroke-width="8.5" stroke-linecap="round"/>`)
        } else if (bottomVariant === 'dots3') {
            parts.push(`<circle cx="${boxX + 18}" cy="${dy}" r="4.5" fill="${palette.accent}"/>`)
            parts.push(`<circle cx="${boxX + 36}" cy="${dy}" r="4.5" fill="${palette.accentSoft}"/>`)
            parts.push(`<circle cx="${boxX + 54}" cy="${dy}" r="4.5" fill="${palette.ornamentMain}"/>`)
        } else if (bottomVariant === 'sparklePair') {
            parts.push(drawFourStar(boxX + bottomBoxW - 22, dy, 10, palette.ornamentMain))
            parts.push(drawFourStar(boxX + bottomBoxW - 42, dy + 2, 6, palette.accent))
        } else if (bottomVariant === 'miniHearts') {
            const hx = boxX + bottomBoxW - 24
            parts.push(drawMiniHeart(hx, dy - 2, 7.5, palette.accent))
            parts.push(drawMiniHeart(hx - 24, dy, 5, palette.accentSoft))
            parts.push(`<circle cx="${boxX + 20}" cy="${dy}" r="4" fill="${palette.ornamentMain}"/>`)
        } else if (bottomVariant === 'pawTiny') {
            const px = boxX + 24
            parts.push(`<ellipse cx="${px}" cy="${dy + 2}" rx="7" ry="5.5" fill="${palette.accent}"/>`)
            parts.push(`<circle cx="${px - 7}" cy="${dy - 5}" r="2.6" fill="${palette.accentSoft}"/>`)
            parts.push(`<circle cx="${px}" cy="${dy - 7}" r="2.6" fill="${palette.accentSoft}"/>`)
            parts.push(`<circle cx="${px + 7}" cy="${dy - 5}" r="2.6" fill="${palette.accentSoft}"/>`)
        } else if (bottomVariant === 'doubleWave') {
            const wx = boxX + bottomBoxW - 88
            parts.push(`<path d="M ${wx} ${dy} Q ${wx + 18} ${dy - 8} ${wx + 36} ${dy} Q ${wx + 54} ${dy + 8} ${wx + 72} ${dy}" fill="none" stroke="${palette.accent}" stroke-width="5.5" stroke-linecap="round"/>`)
        } else if (bottomVariant === 'starDots') {
            parts.push(drawFourStar(boxX + 20, dy, 8.5, palette.accent))
            parts.push(`<circle cx="${boxX + 40}" cy="${dy}" r="3.8" fill="${palette.ornamentMain}"/>`)
            parts.push(drawFourStar(boxX + bottomBoxW - 22, dy, 7.5, palette.accentSoft))
        } else if (bottomVariant === 'pearlChain') {
            // deretan mutiara pastel manis
            const px = boxX + bottomBoxW - 84
            for (let k = 0; k < 5; k++) {
                parts.push(`<circle cx="${px + k * 16}" cy="${dy}" r="${k % 2 === 0 ? 4.8 : 3.4}" fill="${k % 2 === 0 ? palette.accent : palette.ornamentMain}"/>`)
            }
        } else if (bottomVariant === 'laceScallop') {
            // renda scallop di bawah kotak
            const lx = boxX + 16
            const arcs = []
            const count = Math.max(4, Math.min(8, Math.floor((bottomBoxW - 32) / 26)))
            for (let k = 0; k < count; k++) {
                const ax = lx + k * 24
                arcs.push(`M ${ax} ${dy - 3} Q ${ax + 12} ${dy + 11} ${ax + 24} ${dy - 3}`)
            }
            parts.push(`<path d="${arcs.join(' ')}" fill="none" stroke="${palette.accentSoft}" stroke-width="4" stroke-linecap="round"/>`)
        } else if (bottomVariant === 'twinCherries') {
            const cx = boxX + 24
            parts.push(`<path d="M ${cx - 5} ${dy} Q ${cx} ${dy - 10} ${cx + 6} ${dy - 11} Q ${cx + 4} ${dy - 4} ${cx + 8} ${dy}" fill="none" stroke="#86EFAC" stroke-width="2.5"/>`)
            parts.push(`<circle cx="${cx - 6}" cy="${dy + 2}" r="5" fill="${palette.accent}"/>`)
            parts.push(`<circle cx="${cx + 7}" cy="${dy + 3}" r="5" fill="${palette.ornamentMain}"/>`)
        } else if (bottomVariant === 'ribbonTie') {
            const bx = boxX + bottomBoxW - 32
            parts.push(`<path d="M ${bx} ${dy} C ${bx - 16} ${dy - 10} ${bx - 20} ${dy + 10} ${bx - 3} ${dy + 3} Z" fill="${palette.accent}"/>`)
            parts.push(`<path d="M ${bx} ${dy} C ${bx + 16} ${dy - 10} ${bx + 20} ${dy + 10} ${bx + 3} ${dy + 3} Z" fill="${palette.accent}"/>`)
            parts.push(`<line x1="${bx - 2}" y1="${dy + 2}" x2="${bx - 10}" y2="${dy + 13}" stroke="${palette.accent}" stroke-width="3.5" stroke-linecap="round"/>`)
            parts.push(`<line x1="${bx + 2}" y1="${dy + 2}" x2="${bx + 10}" y2="${dy + 13}" stroke="${palette.accent}" stroke-width="3.5" stroke-linecap="round"/>`)
            parts.push(`<circle cx="${bx}" cy="${dy + 1}" r="4" fill="${palette.ornamentMain}"/>`)
        } else {
            // miniBow
            const bx = boxX + bottomBoxW - 28
            parts.push(`<path d="M ${bx} ${dy} C ${bx - 13} ${dy - 10} ${bx - 16} ${dy + 9} ${bx - 2} ${dy + 3} Z" fill="${palette.accent}"/>`)
            parts.push(`<path d="M ${bx} ${dy} C ${bx + 13} ${dy - 10} ${bx + 16} ${dy + 9} ${bx + 2} ${dy + 3} Z" fill="${palette.accent}"/>`)
            parts.push(`<circle cx="${bx}" cy="${dy + 1}" r="3.5" fill="${palette.ornamentMain}"/>`)
        }
        const cuteBottomSlice = parts.splice(cuteBottomStart)
        parts.push(wrapScaled(cuteBottomSlice, boxX + bottomBoxW * 0.5, dy, Math.min(bottomScale, 1.22), bottomScale))
    } else {
        // ===== BADAS STYLE =====
        // 0) Latar sudut agresif random (6 gaya taktis / garang, ukuran ikut acak lebih besar)
        const sMod = scatterSeed % 6
        if (sMod === 0) {
            parts.push(`<polygon points="24,24 ${(24 + 40 * cs).toFixed(1)},24 ${(24 + 30 * cs).toFixed(1)},${(24 + 9 * cs).toFixed(1)} 24,${(24 + 9 * cs).toFixed(1)}" fill="${palette.accent}"/>`)
            parts.push(`<polygon points="${(canvasSize - 24 - 40 * cs).toFixed(1)},${(canvasSize - 24 - 9 * cs).toFixed(1)} ${canvasSize - 24},${(canvasSize - 24 - 9 * cs).toFixed(1)} ${canvasSize - 24},${canvasSize - 24} ${(canvasSize - 24 - 30 * cs).toFixed(1)},${canvasSize - 24}" fill="${palette.ornamentMain}"/>`)
            parts.push(`<line x1="${(canvasSize - 24 - 22 * cs).toFixed(1)}" y1="24" x2="${canvasSize - 24}" y2="${(24 + 22 * cs).toFixed(1)}" stroke="${palette.accentSoft}" stroke-width="${(4.5 * Math.min(cs, 1.3)).toFixed(1)}"/>`)
        } else if (sMod === 1) {
            // tactical corner brackets di 4 sudut
            const bl = 32 * cs
            parts.push(`<polyline points="22,${(22 + bl).toFixed(1)} 22,22 ${(22 + bl).toFixed(1)},22" fill="none" stroke="${palette.accent}" stroke-width="4.5"/>`)
            parts.push(`<polyline points="${(canvasSize - 22 - bl).toFixed(1)},${canvasSize - 22} ${canvasSize - 22},${canvasSize - 22} ${canvasSize - 22},${(canvasSize - 22 - bl).toFixed(1)}" fill="none" stroke="${palette.ornamentMain}" stroke-width="4.5"/>`)
            parts.push(`<line x1="24" y1="${(canvasSize - 24 - 20 * cs).toFixed(1)}" x2="${(24 + 20 * cs).toFixed(1)}" y2="${canvasSize - 24}" stroke="${palette.accentSoft}" stroke-width="5"/>`)
        } else if (sMod === 2) {
            // hazard warning stripes + bars
            for (let k = 0; k < 3; k++) {
                const ox = 24 + k * 14 * cs
                parts.push(`<polygon points="${ox.toFixed(1)},24 ${(ox + 9 * cs).toFixed(1)},24 ${ox.toFixed(1)},${(24 + 15 * cs).toFixed(1)} ${(ox - 8 * cs).toFixed(1)},${(24 + 15 * cs).toFixed(1)}" fill="${k === 1 ? palette.ornamentMain : palette.accent}"/>`)
            }
            parts.push(`<rect x="${(canvasSize - 24 - 20 * cs).toFixed(1)}" y="${canvasSize - 34}" width="${(20 * cs).toFixed(1)}" height="7" fill="${palette.accent}"/>`)
            parts.push(`<rect x="${(canvasSize - 24 - 36 * cs).toFixed(1)}" y="${canvasSize - 34}" width="${(10 * cs).toFixed(1)}" height="7" fill="${palette.ornamentMain}"/>`)
        } else if (sMod === 3) {
            // diagonal claw slashes di sudut kanan atas & kiri bawah
            parts.push(`<line x1="${(canvasSize - 26 - 28 * cs).toFixed(1)}" y1="24" x2="${(canvasSize - 26 - 10 * cs).toFixed(1)}" y2="${(24 + 24 * cs).toFixed(1)}" stroke="${palette.accent}" stroke-width="4.5"/>`)
            parts.push(`<line x1="${(canvasSize - 26 - 14 * cs).toFixed(1)}" y1="22" x2="${canvasSize - 24}" y2="${(22 + 24 * cs).toFixed(1)}" stroke="${palette.ornamentMain}" stroke-width="4.5"/>`)
            parts.push(`<line x1="24" y1="${(canvasSize - 24 - 22 * cs).toFixed(1)}" x2="${(24 + 22 * cs).toFixed(1)}" y2="${canvasSize - 24}" stroke="${palette.accent}" stroke-width="4.5"/>`)
            parts.push(`<rect x="24" y="24" width="${(8 * Math.min(cs, 1.3)).toFixed(1)}" height="${(26 * cs).toFixed(1)}" fill="${palette.accent}"/>`)
        } else if (sMod === 4) {
            // crosshair corner radar
            const cr = 12 * cs
            parts.push(`<circle cx="42" cy="42" r="${cr.toFixed(1)}" fill="none" stroke="${palette.accent}" stroke-width="3"/>`)
            parts.push(`<line x1="${(42 - cr - 6).toFixed(1)}" y1="42" x2="${(42 + cr + 6).toFixed(1)}" y2="42" stroke="${palette.ornamentMain}" stroke-width="2.5"/>`)
            parts.push(`<line x1="42" y1="${(42 - cr - 6).toFixed(1)}" x2="42" y2="${(42 + cr + 6).toFixed(1)}" stroke="${palette.ornamentMain}" stroke-width="2.5"/>`)
            const bw = 28 * cs
            parts.push(`<polygon points="${(canvasSize - 24 - bw).toFixed(1)},${canvasSize - 24} ${canvasSize - 24},${canvasSize - 24} ${canvasSize - 24},${(canvasSize - 24 - bw).toFixed(1)} ${canvasSize - 33},${(canvasSize - 24 - bw).toFixed(1)} ${canvasSize - 33},${canvasSize - 33} ${(canvasSize - 24 - bw).toFixed(1)},${canvasSize - 33}" fill="${palette.accentSoft}"/>`)
        } else {
            parts.push(`<rect x="24" y="24" width="${(9 * Math.min(cs, 1.3)).toFixed(1)}" height="${(24 * cs).toFixed(1)}" fill="${palette.accent}"/>`)
            parts.push(`<rect x="38" y="24" width="5" height="${(15 * cs).toFixed(1)}" fill="${palette.ornamentMain}"/>`)
            parts.push(`<polygon points="${(canvasSize - 24 - 14 * cs).toFixed(1)},24 ${canvasSize - 24},24 ${(canvasSize - 24 - 7 * cs).toFixed(1)},${(24 + 16 * cs).toFixed(1)}" fill="${palette.ornamentMain}"/>`)
            parts.push(`<rect x="24" y="${canvasSize - 32}" width="${(34 * cs).toFixed(1)}" height="6" fill="${palette.accent}"/>`)
        }

        // 1) Aksen kiri atas (12 variasi badas, ukuran random lebih besar!)
        const badasLeftStart = parts.length
        if (leftVariant === 'slashes') {
            for (let k = 0; k < 3; k++) {
                const ox = firstAnchorX - 26 * scale + k * 11 * scale
                const oy = firstAnchorY - 4 * scale
                parts.push(`<line x1="${ox.toFixed(1)}" y1="${(oy + 10 * scale).toFixed(1)}" x2="${(ox + 10 * scale).toFixed(1)}" y2="${(oy - 14 * scale).toFixed(1)}" stroke="${palette.accent}" stroke-width="${Math.max(4, 5.5 * scale).toFixed(1)}" stroke-linecap="square"/>`)
            }
        } else if (leftVariant === 'spikes') {
            parts.push(`<polygon points="${firstAnchorX - 26},${firstAnchorY + 6} ${firstAnchorX - 18},${firstAnchorY - 14} ${firstAnchorX - 10},${firstAnchorY + 4} ${firstAnchorX - 2},${firstAnchorY - 12} ${firstAnchorX + 4},${firstAnchorY + 6}" fill="none" stroke="${palette.ornamentMain}" stroke-width="4" stroke-linejoin="miter"/>`)
        } else if (leftVariant === 'bang') {
            parts.push(`<polygon points="${firstAnchorX - 20},${firstAnchorY - 18} ${firstAnchorX - 11},${firstAnchorY - 18} ${firstAnchorX - 14},${firstAnchorY + 4} ${firstAnchorX - 19},${firstAnchorY + 4}" fill="${palette.accent}"/>`)
            parts.push(`<rect x="${firstAnchorX - 20}" y="${firstAnchorY + 9}" width="6" height="6" fill="${palette.ornamentMain}"/>`)
        } else if (leftVariant === 'reticle') {
            const rx = firstAnchorX - 16
            const ry = firstAnchorY - 6
            parts.push(`<line x1="${rx - 9}" y1="${ry - 9}" x2="${rx + 9}" y2="${ry + 9}" stroke="${palette.accent}" stroke-width="4.5"/>`)
            parts.push(`<line x1="${rx + 9}" y1="${ry - 9}" x2="${rx - 9}" y2="${ry + 9}" stroke="${palette.ornamentMain}" stroke-width="4.5"/>`)
        } else if (leftVariant === 'chevrons') {
            const cx = firstAnchorX - 24
            const cy = firstAnchorY - 4
            parts.push(`<polyline points="${cx},${cy - 10} ${cx + 9},${cy} ${cx},${cy + 10}" fill="none" stroke="${palette.accent}" stroke-width="4.5"/>`)
            parts.push(`<polyline points="${cx + 10},${cy - 10} ${cx + 19},${cy} ${cx + 10},${cy + 10}" fill="none" stroke="${palette.ornamentMain}" stroke-width="4.5"/>`)
        } else if (leftVariant === 'trispikes') {
            const tx = firstAnchorX - 20
            const ty = firstAnchorY - 6
            parts.push(`<polygon points="${tx},${ty - 16} ${tx + 6},${ty} ${tx - 6},${ty}" fill="${palette.accent}"/>`)
            parts.push(`<polygon points="${tx - 12},${ty + 2} ${tx - 6},${ty + 14} ${tx - 18},${ty + 14}" fill="${palette.ornamentMain}"/>`)
        } else if (leftVariant === 'glitchbars') {
            const gx = firstAnchorX - 28
            const gy = firstAnchorY - 12
            parts.push(`<rect x="${gx}" y="${gy}" width="22" height="5" fill="${palette.accent}"/>`)
            parts.push(`<rect x="${gx + 6}" y="${gy + 8}" width="16" height="4" fill="${palette.ornamentMain}"/>`)
            parts.push(`<rect x="${gx - 4}" y="${gy + 15}" width="14" height="4" fill="${palette.accentSoft}"/>`)
        } else if (leftVariant === 'clawLeft') {
            const cx = firstAnchorX - 24
            const cy = firstAnchorY - 10
            parts.push(`<polygon points="${cx},${cy - 8} ${cx + 16},${cy + 10} ${cx + 11},${cy + 12}" fill="${palette.accent}"/>`)
            parts.push(`<polygon points="${cx + 8},${cy - 12} ${cx + 22},${cy + 6} ${cx + 17},${cy + 8}" fill="${palette.ornamentMain}"/>`)
        } else if (leftVariant === 'lightningMini') {
            const lx = firstAnchorX - 18
            const ly = firstAnchorY - 6
            parts.push(`<polygon points="${lx + 4},${ly - 14} ${lx - 6},${ly + 1} ${lx + 1},${ly + 1} ${lx - 4},${ly + 16} ${lx + 9},${ly - 1} ${lx + 2},${ly - 1}" fill="${palette.ornamentMain}"/>`)
        } else if (leftVariant === 'crossSwords') {
            const sx = firstAnchorX - 18
            const sy = firstAnchorY - 6
            parts.push(`<line x1="${sx - 10}" y1="${sy + 10}" x2="${sx + 10}" y2="${sy - 10}" stroke="${palette.fg}" stroke-width="3.5"/>`)
            parts.push(`<line x1="${sx - 10}" y1="${sy - 10}" x2="${sx + 10}" y2="${sy + 10}" stroke="${palette.accent}" stroke-width="3.5"/>`)
        } else if (leftVariant === 'hazardBars') {
            const hx = firstAnchorX - 26
            const hy = firstAnchorY - 12
            for (let k = 0; k < 3; k++) {
                parts.push(`<polygon points="${hx + k * 9},${hy} ${hx + 5 + k * 9},${hy} ${hx + k * 9},${hy + 14} ${hx - 5 + k * 9},${hy + 14}" fill="${k === 1 ? palette.ornamentMain : palette.accent}"/>`)
            }
        } else {
            // fangs
            const fx = firstAnchorX - 18
            const fy = firstAnchorY - 12
            parts.push(`<polygon points="${fx - 10},${fy} ${fx - 4},${fy} ${fx - 7},${fy + 16}" fill="${palette.fg}"/>`)
            parts.push(`<polygon points="${fx + 2},${fy} ${fx + 8},${fy} ${fx + 5},${fy + 16}" fill="${palette.accent}"/>`)
        }
        const badasLeftSlice = parts.splice(badasLeftStart)
        parts.push(wrapScaled(badasLeftSlice, firstAnchorX - 16 * scale, firstAnchorY - 6 * scale, leftScale))

        // 2) Ornamen hero badas kanan atas (22 variasi, ukuran random lebih besar!)
        const badasRightStart = parts.length
        if (rightVariant === 'bolt') {
            parts.push(`<polygon points="${ornX + 6},${ornY - 34} ${ornX - 16},${ornY + 2} ${ornX - 2},${ornY + 2} ${ornX - 10},${ornY + 34} ${ornX + 18},${ornY - 4} ${ornX + 3},${ornY - 4}" fill="${palette.ornamentMain}" stroke="${palette.accent}" stroke-width="3" stroke-linejoin="miter"/>`)
        } else if (rightVariant === 'crown') {
            parts.push(`<g transform="translate(${ornX}, ${ornY}) rotate(8)">
                <polygon points="-28,16 -32,-16 -12,0 0,-26 12,0 32,-16 28,16" fill="${palette.ornamentMain}" stroke="${palette.fg}" stroke-width="3" stroke-linejoin="miter"/>
                <rect x="-28" y="20" width="56" height="5" fill="${palette.accent}"/>
            </g>`)
        } else if (rightVariant === 'darkmoon') {
            parts.push(`<circle cx="${ornX}" cy="${ornY}" r="28" fill="${palette.accent}"/>`)
            parts.push(`<circle cx="${ornX + 12}" cy="${ornY - 8}" r="24" fill="${palette.bg}"/>`)
            parts.push(`<polygon points="${ornX + 16},${ornY - 24} ${ornX + 20},${ornY - 14} ${ornX + 30},${ornY - 10} ${ornX + 20},${ornY - 6} ${ornX + 16},${ornY + 4} ${ornX + 12},${ornY - 6} ${ornX + 2},${ornY - 10} ${ornX + 12},${ornY - 14}" fill="${palette.ornamentMain}"/>`)
        } else if (rightVariant === 'thorns') {
            parts.push(`<path d="M ${ornX} ${ornY - 6} L ${ornX - 22} ${ornY - 22} L ${ornX - 30} ${ornY + 2} L ${ornX} ${ornY + 28} L ${ornX + 30} ${ornY + 2} L ${ornX + 22} ${ornY - 22} Z" fill="${palette.boxBg}" stroke="${palette.accent}" stroke-width="4.5" stroke-linejoin="miter"/>`)
            parts.push(`<line x1="${ornX - 28}" y1="${ornY + 18}" x2="${ornX + 28}" y2="${ornY - 18}" stroke="${palette.fg}" stroke-width="4"/>`)
        } else if (rightVariant === 'blade') {
            parts.push(`<g transform="translate(${ornX}, ${ornY})">
                <line x1="-26" y1="22" x2="26" y2="-22" stroke="${palette.accent}" stroke-width="6"/>
                <line x1="-18" y1="28" x2="28" y2="-10" stroke="${palette.ornamentMain}" stroke-width="3.5"/>
                <circle cx="0" cy="0" r="20" fill="none" stroke="${palette.fg}" stroke-width="2.5" stroke-dasharray="10 6"/>
            </g>`)
        } else if (rightVariant === 'horns') {
            parts.push(`<g transform="translate(${ornX}, ${ornY})">
                <path d="M -24 14 Q -32 -14 -10 -24 Q -18 -2 -6 10 Z" fill="${palette.accent}"/>
                <path d="M 24 14 Q 32 -14 10 -24 Q 18 -2 6 10 Z" fill="${palette.accent}"/>
                <polygon points="0,-10 8,4 0,18 -8,4" fill="${palette.ornamentMain}"/>
            </g>`)
        } else if (rightVariant === 'crosshair') {
            parts.push(`<circle cx="${ornX}" cy="${ornY}" r="22" fill="none" stroke="${palette.accent}" stroke-width="4"/>`)
            parts.push(`<line x1="${ornX - 30}" y1="${ornY}" x2="${ornX + 30}" y2="${ornY}" stroke="${palette.ornamentMain}" stroke-width="3"/>`)
            parts.push(`<line x1="${ornX}" y1="${ornY - 30}" x2="${ornX}" y2="${ornY + 30}" stroke="${palette.ornamentMain}" stroke-width="3"/>`)
        } else if (rightVariant === 'flame') {
            parts.push(`<g transform="translate(${ornX}, ${ornY})">
                <path d="M 0 -32 C 14 -14 26 -4 20 14 C 16 26 -16 26 -20 14 C -26 -2 -10 -12 -6 -22 C -2 -14 2 -16 0 -32 Z" fill="${palette.accent}"/>
                <path d="M 0 -10 C 8 0 12 8 8 18 C 4 22 -4 22 -8 18 C -12 8 -6 0 0 -10 Z" fill="${palette.ornamentMain}"/>
            </g>`)
        } else if (rightVariant === 'skull') {
            parts.push(`<g transform="translate(${ornX}, ${ornY})">
                <polygon points="-20,-16 20,-16 24,6 14,16 14,24 -14,24 -14,16 -24,6" fill="${palette.fg}" stroke="${palette.accent}" stroke-width="3"/>
                <polygon points="-14,-4 -3,-4 -6,5 -13,5" fill="${palette.bg}"/>
                <polygon points="14,-4 3,-4 6,5 13,5" fill="${palette.bg}"/>
                <line x1="-6" y1="16" x2="-6" y2="24" stroke="${palette.bg}" stroke-width="3"/>
                <line x1="0" y1="16" x2="0" y2="24" stroke="${palette.bg}" stroke-width="3"/>
                <line x1="6" y1="16" x2="6" y2="24" stroke="${palette.bg}" stroke-width="3"/>
            </g>`)
        } else if (rightVariant === 'wings') {
            parts.push(`<g transform="translate(${ornX}, ${ornY})">
                <polygon points="-4,4 -32,-20 -24,0 -30,8 -16,12 -20,22 -4,14" fill="${palette.accent}"/>
                <polygon points="4,4 32,-20 24,0 30,8 16,12 20,22 4,14" fill="${palette.ornamentMain}"/>
                <polygon points="0,-10 7,6 0,18 -7,6" fill="${palette.fg}"/>
            </g>`)
        } else if (rightVariant === 'shuriken') {
            parts.push(`<g transform="translate(${ornX}, ${ornY}) rotate(15)">
                <polygon points="0,-32 8,-8 32,0 8,8 0,32 -8,8 -32,0 -8,-8" fill="${palette.accent}" stroke="${palette.fg}" stroke-width="2.5"/>
                <circle cx="0" cy="0" r="6" fill="${palette.bg}" stroke="${palette.ornamentMain}" stroke-width="3"/>
            </g>`)
        } else if (rightVariant === 'wave') {
            // tangan melambai neon gelap (halo / hai / dadah)
            parts.push(`<g transform="translate(${ornX}, ${ornY}) rotate(-12)">
                <path d="M -27 -8 Q -34 4 -25 16" fill="none" stroke="${palette.ornamentMain}" stroke-width="4" stroke-linecap="square"/>
                <path d="M 27 -10 Q 34 2 25 14" fill="none" stroke="${palette.accent}" stroke-width="4" stroke-linecap="square"/>
                <rect x="-15" y="-17" width="6.5" height="17" rx="3" transform="rotate(-12 -12 -8)" fill="${palette.boxBg}" stroke="${palette.accent}" stroke-width="2.5"/>
                <rect x="-7.5" y="-24" width="6.8" height="22" rx="3" transform="rotate(-4 -4 -12)" fill="${palette.boxBg}" stroke="${palette.accent}" stroke-width="2.5"/>
                <rect x="0.5" y="-26" width="6.8" height="24" rx="3" fill="${palette.boxBg}" stroke="${palette.accent}" stroke-width="2.5"/>
                <rect x="8" y="-22" width="6.5" height="20" rx="3" transform="rotate(8 11 -12)" fill="${palette.boxBg}" stroke="${palette.accent}" stroke-width="2.5"/>
                <rect x="-22" y="2" width="14" height="7" rx="3" transform="rotate(28 -15 5)" fill="${palette.boxBg}" stroke="${palette.accent}" stroke-width="2.5"/>
                <rect x="-14" y="-4" width="28" height="25" rx="10" fill="${palette.boxBg}" stroke="${palette.accent}" stroke-width="3"/>
                <ellipse cx="0" cy="8" rx="11" ry="10" fill="${palette.boxBg}"/>
                <polygon points="0,0 5,8 0,15 -5,8" fill="${palette.ornamentMain}"/>
            </g>`)
        } else if (rightVariant === 'returnArrow') {
            // panah kembali tegas (kembali / balik / comeback)
            parts.push(`<g transform="translate(${ornX}, ${ornY})">
                <path d="M -16 16 L 6 16 A 14 14 0 0 0 6 -12 L -16 -12" fill="none" stroke="${palette.accent}" stroke-width="8" stroke-linecap="square"/>
                <polyline points="-4,-23 -18,-12 -4,-1" fill="none" stroke="${palette.ornamentMain}" stroke-width="7.5" stroke-linecap="square" stroke-linejoin="miter"/>
                <polygon points="18,-22 28,-22 24,-14 14,-14" fill="${palette.ornamentMain}"/>
            </g>`)
        } else if (rightVariant === 'brokenHeart') {
            // hati retak neon (baperan / galau / sakit hati)
            parts.push(`<g transform="translate(${ornX}, ${ornY})">
                <path d="M -2 -10 C -14 -24 -30 -12 -26 4 C -23 16 -8 24 -2 28 L -5 14 L 1 4 L -5 -4 Z" fill="${palette.boxBg}" stroke="${palette.accent}" stroke-width="3.5"/>
                <path d="M 3 -10 C 15 -24 31 -12 27 4 C 24 16 9 24 3 28 L 0 14 L 6 4 L 0 -4 Z" fill="${palette.boxBg}" stroke="${palette.ornamentMain}" stroke-width="3.5"/>
                <path d="M -17 20 Q -11 29 -17 33 Q -23 29 -17 20 Z" fill="${palette.accent}"/>
            </g>`)
        } else if (rightVariant === 'katana') {
            // katana silang tajam
            parts.push(`<g transform="translate(${ornX}, ${ornY})">
                <line x1="-26" y1="24" x2="26" y2="-24" stroke="${palette.fg}" stroke-width="5"/>
                <line x1="-18" y1="8" x2="-6" y2="20" stroke="${palette.ornamentMain}" stroke-width="4.5"/>
                <line x1="26" y1="24" x2="-26" y2="-24" stroke="${palette.accent}" stroke-width="5"/>
                <line x1="18" y1="8" x2="6" y2="20" stroke="${palette.ornamentMain}" stroke-width="4.5"/>
            </g>`)
        } else if (rightVariant === 'scythe') {
            // sabit reaper melengkung tajam
            parts.push(`<g transform="translate(${ornX}, ${ornY}) rotate(10)">
                <line x1="8" y1="-26" x2="0" y2="30" stroke="${palette.fg}" stroke-width="5"/>
                <path d="M 10 -24 C -24 -28 -32 0 -16 12 C -20 -6 -8 -14 10 -14 Z" fill="${palette.accent}" stroke="${palette.ornamentMain}" stroke-width="2"/>
            </g>`)
        } else if (rightVariant === 'vortex') {
            // bintang gergaji / chaos star
            parts.push(`<g transform="translate(${ornX}, ${ornY})">
                <polygon points="0,-32 6,-12 24,-22 12,-6 32,0 12,6 24,22 6,12 0,32 -6,12 -24,22 -12,6 -32,0 -12,-6 -24,-22 -6,-12" fill="${palette.accent}" stroke="${palette.ornamentMain}" stroke-width="2"/>
                <circle cx="0" cy="0" r="6" fill="${palette.bg}"/>
            </g>`)
        } else if (rightVariant === 'tigerClaw') {
            // cakaran buas 3 jalur miring
            parts.push(`<g transform="translate(${ornX}, ${ornY}) rotate(-15)">
                <polygon points="-18,-26 -6,28 -12,28 -22,-22" fill="${palette.accent}"/>
                <polygon points="0,-32 10,30 3,30 -5,-26" fill="${palette.ornamentMain}"/>
                <polygon points="18,-24 24,24 18,24 13,-18" fill="${palette.accent}"/>
            </g>`)
        } else if (rightVariant === 'chainLink') {
            // rantai baja + taring
            parts.push(`<g transform="translate(${ornX}, ${ornY}) rotate(-28)">
                <rect x="-24" y="-9" width="24" height="16" rx="8" fill="none" stroke="${palette.accent}" stroke-width="5"/>
                <rect x="0" y="-9" width="24" height="16" rx="8" fill="none" stroke="${palette.ornamentMain}" stroke-width="5"/>
                <line x1="-10" y1="-1" x2="10" y2="-1" stroke="${palette.fg}" stroke-width="4.5"/>
            </g>`)
        } else if (rightVariant === 'phoenix') {
            // lambang api sayap phoenix tajam
            parts.push(`<g transform="translate(${ornX}, ${ornY})">
                <polygon points="0,-30 9,-6 32,-18 14,4 24,20 0,12 -24,20 -14,4 -32,-18 -9,-6" fill="${palette.accent}" stroke="${palette.ornamentMain}" stroke-width="2.5"/>
                <polygon points="0,-16 6,4 0,16 -6,4" fill="${palette.fg}"/>
            </g>`)
        } else if (rightVariant === 'shieldSpike') {
            // perisai berduri garang
            parts.push(`<g transform="translate(${ornX}, ${ornY})">
                <polygon points="-22,-22 0,-28 22,-22 24,4 0,28 -24,4" fill="${palette.boxBg}" stroke="${palette.accent}" stroke-width="4.5"/>
                <polygon points="0,-14 10,0 0,14 -10,0" fill="${palette.ornamentMain}"/>
            </g>`)
        } else {
            // hazard warning triangle
            parts.push(`<g transform="translate(${ornX}, ${ornY})">
                <polygon points="0,-28 28,22 -28,22" fill="${palette.boxBg}" stroke="${palette.ornamentMain}" stroke-width="4.5" stroke-linejoin="miter"/>
                <rect x="-3" y="-10" width="6" height="16" fill="${palette.accent}"/>
                <rect x="-3" y="11" width="6" height="6" fill="${palette.accent}"/>
            </g>`)
        }
        const badasRightSlice = parts.splice(badasRightStart)
        parts.push(wrapScaled(badasRightSlice, ornX, ornY, effHeroScale))

        // 3) Aksen bawah box badas (12 variasi taktis & garang, ukuran random lebih besar!)
        const badasBottomStart = parts.length
        const barY = boxY + boxH + 17
        if (bottomVariant === 'hazardSlant') {
            const barW = Math.min(145, Math.max(70, bottomBoxW * 0.34))
            const barX2 = boxX + bottomBoxW
            const barX1 = barX2 - barW
            parts.push(`<polygon points="${barX1},${barY} ${barX2},${barY} ${barX2 - 8},${barY + 8} ${barX1 - 8},${barY + 8}" fill="${palette.accent}"/>`)
            parts.push(`<rect x="${boxX}" y="${barY + 2}" width="26" height="4" fill="${palette.ornamentMain}"/>`)
        } else if (bottomVariant === 'clawScratches') {
            const sx = boxX + bottomBoxW - 56
            parts.push(`<line x1="${sx}" y1="${barY - 2}" x2="${sx + 14}" y2="${barY + 12}" stroke="${palette.accent}" stroke-width="4.5"/>`)
            parts.push(`<line x1="${sx + 14}" y1="${barY - 2}" x2="${sx + 28}" y2="${barY + 12}" stroke="${palette.ornamentMain}" stroke-width="4.5"/>`)
            parts.push(`<line x1="${sx + 28}" y1="${barY - 2}" x2="${sx + 42}" y2="${barY + 12}" stroke="${palette.accent}" stroke-width="4.5"/>`)
        } else if (bottomVariant === 'chevronsBottom') {
            const cx = boxX + bottomBoxW - 60
            for (let k = 0; k < 3; k++) {
                parts.push(`<polyline points="${cx + k * 15},${barY - 2} ${cx + 9 + k * 15},${barY + 5} ${cx + k * 15},${barY + 12}" fill="none" stroke="${k === 1 ? palette.ornamentMain : palette.accent}" stroke-width="4"/>`)
            }
        } else if (bottomVariant === 'barcodeTicks') {
            const widths = [6, 3, 10, 4, 8, 3, 12]
            let bx = boxX + 8
            widths.forEach((w, idx) => {
                parts.push(`<rect x="${bx}" y="${barY}" width="${w}" height="9" fill="${idx % 2 === 0 ? palette.accent : palette.ornamentMain}"/>`)
                bx += w + 5
            })
        } else if (bottomVariant === 'doubleBoltTiny') {
            const lx = boxX + bottomBoxW - 36
            parts.push(`<polygon points="${lx + 4},${barY - 4} ${lx - 6},${barY + 5} ${lx + 2},${barY + 5} ${lx - 3},${barY + 14} ${lx + 10},${barY + 3} ${lx + 2},${barY + 3}" fill="${palette.ornamentMain}"/>`)
            parts.push(`<rect x="${boxX}" y="${barY + 2}" width="64" height="4" fill="${palette.accent}"/>`)
        } else if (bottomVariant === 'hudCorner') {
            parts.push(`<polyline points="${boxX + bottomBoxW - 72},${barY + 8} ${boxX + bottomBoxW - 8},${barY + 8} ${boxX + bottomBoxW},${barY}" fill="none" stroke="${palette.accent}" stroke-width="4"/>`)
            parts.push(`<rect x="${boxX + 4}" y="${barY + 2}" width="18" height="6" fill="${palette.ornamentMain}"/>`)
        } else if (bottomVariant === 'cautionDots') {
            for (let k = 0; k < 4; k++) {
                parts.push(`<polygon points="${boxX + 10 + k * 20},${barY + 4} ${boxX + 16 + k * 20},${barY} ${boxX + 22 + k * 20},${barY + 4} ${boxX + 16 + k * 20},${barY + 8}" fill="${k % 2 === 0 ? palette.accent : palette.ornamentMain}"/>`)
            }
        } else if (bottomVariant === 'chainBar') {
            const cx = boxX + 12
            for (let k = 0; k < 4; k++) {
                parts.push(`<rect x="${cx + k * 24}" y="${barY}" width="18" height="8" rx="4" fill="none" stroke="${k % 2 === 0 ? palette.accent : palette.ornamentMain}" stroke-width="3"/>`)
            }
        } else if (bottomVariant === 'spikeRow') {
            const sx = boxX + bottomBoxW - 84
            for (let k = 0; k < 5; k++) {
                parts.push(`<polygon points="${sx + k * 16},${barY + 10} ${sx + 7 + k * 16},${barY - 2} ${sx + 14 + k * 16},${barY + 10}" fill="${k % 2 === 0 ? palette.accent : palette.ornamentMain}"/>`)
            }
        } else if (bottomVariant === 'radarSweep') {
            parts.push(`<line x1="${boxX + 8}" y1="${barY + 4}" x2="${boxX + 76}" y2="${barY + 4}" stroke="${palette.accentSoft}" stroke-width="3"/>`)
            parts.push(`<rect x="${boxX + 18}" y="${barY}" width="18" height="8" fill="${palette.ornamentMain}"/>`)
            parts.push(`<rect x="${boxX + 46}" y="${barY + 1}" width="10" height="6" fill="${palette.accent}"/>`)
        } else if (bottomVariant === 'doubleSlashGlow') {
            const gx = boxX + bottomBoxW - 76
            parts.push(`<polygon points="${gx},${barY + 10} ${gx + 16},${barY - 2} ${gx + 26},${barY - 2} ${gx + 10},${barY + 10}" fill="${palette.accent}"/>`)
            parts.push(`<polygon points="${gx + 22},${barY + 10} ${gx + 38},${barY - 2} ${gx + 48},${barY - 2} ${gx + 32},${barY + 10}" fill="${palette.ornamentMain}"/>`)
        } else {
            // angledShard
            parts.push(`<polygon points="${boxX + bottomBoxW - 90},${barY + 2} ${boxX + bottomBoxW},${barY + 2} ${boxX + bottomBoxW - 14},${barY + 10}" fill="${palette.ornamentMain}"/>`)
        }
        const badasBottomSlice = parts.splice(badasBottomStart)
        parts.push(wrapScaled(badasBottomSlice, boxX + bottomBoxW * 0.5, barY + 4, Math.min(bottomScale, 1.22), bottomScale))
    }

    return parts.join('\n        ')
}

async function renderDoodleFramePng(visibleWordCount = null, layout, themeMeta, emojiCache = new Map()) {
    const { fsSize, lineH, lines, pad, sideOrnamentReserveW, boxPadX, boxPadY, extraBoxGap, canvasSize, bold } = layout
    const { style, palette, boxStyle, underlineStyle } = themeMeta
    const lastIdx = lines.length - 1
    const hasTopLines = lines.length > 1

    const totalTextH = lines.length * lineH + extraBoxGap + (boxPadY * 2)
    const singleHeadroom = hasTopLines ? 0 : 40
    const topVisualPad = Math.max(pad + 16 + singleHeadroom, Math.round((canvasSize - totalTextH - 18) / 2) + singleHeadroom)
    const fontFamily = "'Noto Sans', 'Liberation Sans', 'DejaVu Sans', sans-serif"
    const fontWeight = bold ? '800' : '500'
    const emojiPx = Math.max(18, Math.round(fsSize * 0.94))
    const normalSpace = fsSize * 0.32

    const lineWidths = lines.map(words => measureDoodleLineWidth(words, fsSize, 0.32, bold))
    const bottomBoxW = Math.min(
        canvasSize - pad * 1.1,
        Math.max(lineWidths[lastIdx] + boxPadX * 2, hasTopLines ? Math.min(canvasSize - pad * 1.4, lineWidths[0] + sideOrnamentReserveW * 0.90) : 210)
    )
    const blockLeft = Math.max(pad - 6, Math.round((canvasSize - bottomBoxW) / 2))
    const topShiftX = hasTopLines
        ? Math.max(blockLeft + 10, Math.round((canvasSize - (lineWidths[0] + sideOrnamentReserveW * 0.82)) / 2))
        : blockLeft + boxPadX

    const boxY = topVisualPad + (lastIdx * lineH) + extraBoxGap
    const boxH = Math.round(fsSize * 1.12) + boxPadY * 2
    const boxX = Math.max(20, Math.round((canvasSize - bottomBoxW) / 2))

    let wordsBeforeLastLine = 0
    for (let i = 0; i < lastIdx; i++) wordsBeforeLastLine += lines[i].length
    const showBottomBox = visibleWordCount === null || visibleWordCount > wordsBeforeLastLine

    const scale = Math.max(0.75, Math.min(1.15, fsSize / 76))
    const firstAnchorX = hasTopLines ? topShiftX + 2 : boxX + 8
    const firstAnchorY = hasTopLines ? topVisualPad + Math.round(fsSize * 0.14) : boxY + 6
    const effHeroScale = themeMeta.rightVariant === 'sun' ? Math.min(themeMeta.heroScale || 1.24, 1.24) : (themeMeta.heroScale || 1.32)
    const ornRadius = Math.max(26, Math.min(42, Math.round(fsSize * 0.54)))
    const heroExtent = Math.round(Math.max(ornRadius, 36) * effHeroScale)
    const ornX = hasTopLines
        ? Math.min(canvasSize - 22 - heroExtent * 0.82, Math.max(topShiftX + lineWidths[0] + heroExtent * 0.90 + 10, boxX + bottomBoxW - heroExtent * 0.58))
        : Math.min(canvasSize - 22 - heroExtent * 0.82, boxX + bottomBoxW - heroExtent * 0.44)
    const ornY = hasTopLines
        ? Math.max(26 + heroExtent * 0.72, topVisualPad + Math.round(fsSize * 0.48))
        : Math.max(24 + heroExtent * 0.78, boxY - heroExtent * 0.72 - 14)

    const bgLayers = []
    if (style === 'badas') {
        bgLayers.push(`<rect x="0" y="0" width="${canvasSize}" height="${canvasSize}" fill="${palette.bg}"/>`)
        bgLayers.push(`<rect x="14" y="14" width="${canvasSize - 28}" height="${canvasSize - 28}" fill="none" stroke="${palette.grid}" stroke-width="2"/>`)
    } else {
        bgLayers.push(`<rect x="0" y="0" width="${canvasSize}" height="${canvasSize}" fill="${palette.bg}"/>`)
    }

    const bgDoodles = []
    if (showBottomBox) {
        if (style === 'badas') {
            const c = 12
            const x1 = boxX, y1 = boxY, x2 = boxX + bottomBoxW, y2 = boxY + boxH
            if (boxStyle === 'brackets') {
                bgDoodles.push(`<rect x="${x1}" y="${y1}" width="${bottomBoxW.toFixed(1)}" height="${boxH}" fill="${palette.boxBg}" stroke="${palette.accentSoft}" stroke-width="3"/>`)
                bgDoodles.push(`<polyline points="${x1 - 6},${y1 + 22} ${x1 - 6},${y1 - 6} ${x1 + 24},${y1 - 6}" fill="none" stroke="${palette.accent}" stroke-width="5"/>`)
                bgDoodles.push(`<polyline points="${x2 - 24},${y2 + 6} ${x2 + 6},${y2 + 6} ${x2 + 6},${y2 - 22}" fill="none" stroke="${palette.accent}" stroke-width="5"/>`)
                bgDoodles.push(`<polyline points="${x2 - 20},${y1 - 6} ${x2 + 6},${y1 - 6} ${x2 + 6},${y1 + 18}" fill="none" stroke="${palette.ornamentMain}" stroke-width="4"/>`)
                bgDoodles.push(`<polyline points="${x1 - 6},${y2 - 18} ${x1 - 6},${y2 + 6} ${x1 + 20},${y2 + 6}" fill="none" stroke="${palette.ornamentMain}" stroke-width="4"/>`)
            } else if (boxStyle === 'hazardFrame') {
                bgDoodles.push(`<rect x="${x1}" y="${y1}" width="${bottomBoxW.toFixed(1)}" height="${boxH}" fill="${palette.boxBg}" stroke="${palette.accent}" stroke-width="5"/>`)
                bgDoodles.push(`<rect x="${x1}" y="${y1 - 5}" width="44" height="8" fill="${palette.ornamentMain}"/>`)
                bgDoodles.push(`<rect x="${x2 - 44}" y="${y2 - 3}" width="44" height="8" fill="${palette.ornamentMain}"/>`)
            } else if (boxStyle === 'splitCut') {
                bgDoodles.push(`<polygon points="${x1 + 16},${y1} ${x2},${y1} ${x2 - 16},${y2} ${x1},${y2}" fill="${palette.boxBg}" stroke="${palette.accent}" stroke-width="5"/>`)
            } else if (boxStyle === 'spikedArmor') {
                bgDoodles.push(`<polygon points="${x1 + c},${y1} ${x2 - c},${y1} ${x2},${y1 + c} ${x2},${y2 - c} ${x2 - c},${y2} ${x1 + c},${y2} ${x1},${y2 - c} ${x1},${y1 + c}" fill="${palette.boxBg}" stroke="${palette.accent}" stroke-width="5"/>`)
                bgDoodles.push(`<polygon points="${x1 - 12},${y1 + 12} ${x1},${y1 + 5} ${x1},${y1 + 19}" fill="${palette.ornamentMain}"/>`)
                bgDoodles.push(`<polygon points="${x2 + 12},${y2 - 12} ${x2},${y2 - 19} ${x2},${y2 - 5}" fill="${palette.ornamentMain}"/>`)
            } else if (boxStyle === 'cyberHud') {
                bgDoodles.push(`<rect x="${x1}" y="${y1}" width="${bottomBoxW.toFixed(1)}" height="${boxH}" fill="${palette.boxBg}" stroke="${palette.accentSoft}" stroke-width="3"/>`)
                bgDoodles.push(`<line x1="${x1}" y1="${y1}" x2="${x1 + 58}" y2="${y1}" stroke="${palette.accent}" stroke-width="6"/>`)
                bgDoodles.push(`<line x1="${x2 - 58}" y1="${y2}" x2="${x2}" y2="${y2}" stroke="${palette.ornamentMain}" stroke-width="6"/>`)
                bgDoodles.push(`<rect x="${x2 - 14}" y="${y1 - 4}" width="14" height="7" fill="${palette.ornamentMain}"/>`)
            } else {
                // bevel / tech
                bgDoodles.push(`<polygon points="${x1 + c},${y1} ${x2},${y1} ${x2},${y2 - c} ${x2 - c},${y2} ${x1},${y2} ${x1},${y1 + c}" fill="${palette.boxBg}" stroke="${palette.accent}" stroke-width="5"/>`)
                bgDoodles.push(`<polyline points="${x1 - 7},${y1 + 18} ${x1 - 7},${y1 - 7} ${x1 + 18},${y1 - 7}" fill="none" stroke="${palette.ornamentMain}" stroke-width="4"/>`)
                bgDoodles.push(`<polyline points="${x2 - 18},${y2 + 7} ${x2 + 7},${y2 + 7} ${x2 + 7},${y2 - 18}" fill="none" stroke="${palette.ornamentMain}" stroke-width="4"/>`)
            }
        } else {
            const dashAttr = boxStyle === 'dashed' ? ' stroke-dasharray="14 8"' : ''
            const rx = boxStyle === 'pill' ? Math.round(boxH / 2) : (boxStyle === 'scallop' ? 20 : 12)
            bgDoodles.push(
                `<rect x="${boxX}" y="${boxY}" width="${bottomBoxW.toFixed(1)}" height="${boxH}" rx="${rx}" fill="${palette.boxBg}" stroke="${palette.accent}" stroke-width="5.5"${dashAttr}/>`
            )
            if (boxStyle === 'double' || boxStyle === 'scallop') {
                bgDoodles.push(
                    `<rect x="${boxX + 4}" y="${boxY + 4}" width="${(bottomBoxW - 8).toFixed(1)}" height="${boxH - 8}" rx="${Math.max(4, rx - 3)}" fill="none" stroke="${palette.accentSoft}" stroke-width="2.5"/>`
                )
            } else if (boxStyle === 'pearlBox') {
                const px2 = boxX + bottomBoxW
                bgDoodles.push(`<circle cx="${boxX + 6}" cy="${boxY + 6}" r="5" fill="${palette.ornamentMain}"/>`)
                bgDoodles.push(`<circle cx="${px2 - 6}" cy="${boxY + 6}" r="5" fill="${palette.accentSoft}"/>`)
                bgDoodles.push(`<circle cx="${boxX + 6}" cy="${boxY + boxH - 6}" r="5" fill="${palette.accentSoft}"/>`)
                bgDoodles.push(`<circle cx="${px2 - 6}" cy="${boxY + boxH - 6}" r="5" fill="${palette.ornamentMain}"/>`)
            } else if (boxStyle === 'ribbonBox') {
                const rxBox = boxX + bottomBoxW - 14
                const ryBox = boxY - 2
                bgDoodles.push(`<path d="M ${rxBox} ${ryBox} C ${rxBox - 16} ${ryBox - 12} ${rxBox - 20} ${ryBox + 10} ${rxBox - 3} ${ryBox + 3} Z" fill="${palette.accent}"/>`)
                bgDoodles.push(`<path d="M ${rxBox} ${ryBox} C ${rxBox + 16} ${ryBox - 12} ${rxBox + 20} ${ryBox + 10} ${rxBox + 3} ${ryBox + 3} Z" fill="${palette.accent}"/>`)
                bgDoodles.push(`<circle cx="${rxBox}" cy="${ryBox + 1}" r="4.5" fill="${palette.ornamentMain}"/>`)
            }
        }
    }

    if (visibleWordCount === null || visibleWordCount >= 1) {
        bgDoodles.push(buildDoodleOrnamentsSvg({
            themeMeta,
            firstAnchorX,
            firstAnchorY,
            ornX,
            ornY,
            scale,
            boxX,
            boxY,
            bottomBoxW,
            boxH,
            canvasSize
        }))
    }

    const fgNodes = []
    const emojiOverlays = []
    let wordsLeft = visibleWordCount === null ? Infinity : Math.max(0, visibleWordCount)

    for (let i = 0; i < lines.length; i++) {
        if (wordsLeft <= 0) break
        const words = lines[i]
        const isLast = i === lastIdx
        const lineW = lineWidths[i]
        const baselineY = isLast
            ? boxY + boxPadY + Math.round(fsSize * 0.88)
            : topVisualPad + (i * lineH) + Math.round(fsSize * 0.86)

        const visibleWords = []
        for (let wIdx = 0; wIdx < words.length; wIdx++) {
            if (wordsLeft <= 0) break
            wordsLeft -= 1
            visibleWords.push(words[wIdx])
        }
        if (!visibleWords.length) break

        const joinedVisible = visibleWords.join(' ')
        const lineTokens = tokenizeLineWithEmoji(joinedVisible)
        const hasEmoji = lineTokens.some(t => t.type === 'emoji')
        const lineColor = (isLast && style === 'badas') ? (palette.boxFg || palette.fg) : palette.fg

        let startLineX
        if (isLast) startLineX = boxX + (bottomBoxW - lineW) / 2
        else if (i === 0) startLineX = topShiftX
        else startLineX = Math.max(blockLeft, (canvasSize - lineW) / 2)

        let renderedWidthOnThisLine = 0
        if (!hasEmoji) {
            if (isLast) {
                fgNodes.push(`<text x="${(boxX + bottomBoxW / 2).toFixed(1)}" y="${baselineY}" text-anchor="middle" fill="${lineColor}" xml:space="preserve" font-family="${fontFamily}" font-size="${fsSize}" font-weight="${fontWeight}" letter-spacing="-0.015em">${escapeXml(joinedVisible)}</text>`)
            } else if (i === 0) {
                fgNodes.push(`<text x="${startLineX.toFixed(1)}" y="${baselineY}" text-anchor="start" fill="${lineColor}" xml:space="preserve" font-family="${fontFamily}" font-size="${fsSize}" font-weight="${fontWeight}" letter-spacing="-0.015em">${escapeXml(joinedVisible)}</text>`)
            } else {
                fgNodes.push(`<text x="${(canvasSize / 2).toFixed(1)}" y="${baselineY}" text-anchor="middle" fill="${lineColor}" xml:space="preserve" font-family="${fontFamily}" font-size="${fsSize}" font-weight="${fontWeight}" letter-spacing="-0.015em">${escapeXml(joinedVisible)}</text>`)
            }
            renderedWidthOnThisLine = measureDoodleLineWidth(visibleWords, fsSize, 0.32, bold)
        } else {
            let cursorX = startLineX
            for (let wIdx = 0; wIdx < visibleWords.length; wIdx++) {
                const tokens = tokenizeLineWithEmoji(visibleWords[wIdx])
                for (const tok of tokens) {
                    const tw = estimateDoodleTokenWidth(tok, fsSize, bold)
                    if (tok.type === 'text') {
                        if (tok.value.trim()) {
                            fgNodes.push(`<text x="${cursorX.toFixed(1)}" y="${baselineY}" text-anchor="start" fill="${lineColor}" xml:space="preserve" font-family="${fontFamily}" font-size="${fsSize}" font-weight="${fontWeight}" letter-spacing="-0.015em">${escapeXml(tok.value)}</text>`)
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

        // Garis bawah baris pertama (bervariasi acak!)
        if (hasTopLines && i === 0 && renderedWidthOnThisLine > 8) {
            const ulY = baselineY + Math.max(13, Math.round(fsSize * 0.19))
            const ulStart = startLineX + 2
            const ulEnd = startLineX + Math.max(24, renderedWidthOnThisLine - 2)
            if (style === 'badas') {
                if (underlineStyle === 'doubleSlash') {
                    bgDoodles.push(`<line x1="${ulStart.toFixed(1)}" y1="${ulY}" x2="${ulEnd.toFixed(1)}" y2="${ulY}" stroke="${palette.accent}" stroke-width="5"/>`)
                    bgDoodles.push(`<line x1="${(ulStart + 10).toFixed(1)}" y1="${ulY + 8}" x2="${(ulEnd - 6).toFixed(1)}" y2="${ulY + 8}" stroke="${palette.ornamentMain}" stroke-width="3"/>`)
                } else if (underlineStyle === 'jagged') {
                    const pts = []
                    for (let x = ulStart, idx = 0; x <= ulEnd; x += 14, idx++) {
                        pts.push(`${x.toFixed(1)},${(ulY + (idx % 2 === 0 ? 0 : 6)).toFixed(1)}`)
                    }
                    bgDoodles.push(`<polyline points="${pts.join(' ')}" fill="none" stroke="${palette.accent}" stroke-width="4.5"/>`)
                } else if (underlineStyle === 'segmented') {
                    bgDoodles.push(`<line x1="${ulStart.toFixed(1)}" y1="${ulY}" x2="${ulEnd.toFixed(1)}" y2="${ulY}" stroke="${palette.accent}" stroke-width="6" stroke-dasharray="22 8"/>`)
                } else {
                    bgDoodles.push(`<polygon points="${ulStart.toFixed(1)},${ulY} ${ulEnd.toFixed(1)},${ulY} ${(ulEnd - 8).toFixed(1)},${ulY + 6} ${(ulStart - 4).toFixed(1)},${ulY + 6}" fill="${palette.accent}"/>`)
                }
            } else {
                if (underlineStyle === 'wavy') {
                    const segs = []
                    const step = 18
                    for (let x = ulStart; x < ulEnd; x += step) {
                        const nx = Math.min(ulEnd, x + step)
                        const mx = (x + nx) / 2
                        const dir = (Math.floor((x - ulStart) / step) % 2 === 0) ? -5 : 5
                        segs.push(`Q ${mx.toFixed(1)} ${(ulY + dir).toFixed(1)} ${nx.toFixed(1)} ${ulY}`)
                    }
                    bgDoodles.push(`<path d="M ${ulStart.toFixed(1)} ${ulY} ${segs.join(' ')}" fill="none" stroke="${palette.accent}" stroke-width="${Math.max(5, Math.round(fsSize * 0.08))}" stroke-linecap="round"/>`)
                } else if (underlineStyle === 'dotted') {
                    bgDoodles.push(`<line x1="${ulStart.toFixed(1)}" y1="${ulY}" x2="${ulEnd.toFixed(1)}" y2="${ulY}" stroke="${palette.accent}" stroke-width="${Math.max(5.5, Math.round(fsSize * 0.085))}" stroke-linecap="round" stroke-dasharray="2 14"/>`)
                } else if (underlineStyle === 'double') {
                    bgDoodles.push(`<line x1="${ulStart.toFixed(1)}" y1="${ulY}" x2="${ulEnd.toFixed(1)}" y2="${ulY}" stroke="${palette.accent}" stroke-width="5" stroke-linecap="round"/>`)
                    bgDoodles.push(`<line x1="${(ulStart + 12).toFixed(1)}" y1="${ulY + 8}" x2="${(ulEnd - 8).toFixed(1)}" y2="${ulY + 8}" stroke="${palette.accentSoft}" stroke-width="4" stroke-linecap="round"/>`)
                } else {
                    bgDoodles.push(`<line x1="${ulStart.toFixed(1)}" y1="${ulY}" x2="${ulEnd.toFixed(1)}" y2="${ulY}" stroke="${palette.accent}" stroke-width="${Math.max(5.5, Math.round(fsSize * 0.085))}" stroke-linecap="round"/>`)
                }
            }
        }
    }

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasSize}" height="${canvasSize}" viewBox="0 0 ${canvasSize} ${canvasSize}">
        ${bgLayers.join('\n        ')}
        ${bgDoodles.join('\n        ')}
        ${fgNodes.join('\n        ')}
    </svg>`

    const basePng = await sharp(Buffer.from(svg)).png().toBuffer()
    const composited = emojiOverlays.length > 0
        ? await sharp(basePng).composite(emojiOverlays).png().toBuffer()
        : basePng

    if (style === 'badas') {
        return await sharp(composited).png().toBuffer()
    }
    return await sharp(composited)
        .resize(350, 350, { kernel: sharp.kernel.cubic })
        .resize(canvasSize, canvasSize, { kernel: sharp.kernel.cubic })
        .blur(0.42)
        .png()
        .toBuffer()
}

export async function buildDoodleStickerBuffer({ text = '', style = 'cute', colorVariant = 'auto', animated = false } = {}) {
    const cleanText = String(text || '').trim()
    if (!cleanText) throw new Error('Teks stiker kosong.')
    const themeMeta = resolveDoodleTheme(style, colorVariant, cleanText)
    const bold = themeMeta.style === 'badas'
    const layout = computeDoodleLayout(cleanText, { canvasSize: 512, pad: 42, bold })
    const emojiCache = new Map()
    const totalRenderedWords = layout.lines.reduce((acc, l) => acc + l.length, 0)

    if (!animated || totalRenderedWords <= 1) {
        const pngBuf = await renderDoodleFramePng(null, layout, themeMeta, emojiCache)
        const sticker = new Sticker(pngBuf, {
            pack: 'Stevia',
            author: themeMeta.style === 'badas' ? 'Strss Badas' : 'Strss Cute',
            type: 'full',
            quality: 88
        })
        return { buffer: await sticker.toBuffer(), animated: false, theme: themeMeta.palette.label }
    }

    const stepTargets = []
    if (totalRenderedWords <= 13) {
        for (let w = 1; w <= totalRenderedWords; w++) stepTargets.push(w)
    } else {
        for (let i = 1; i <= 13; i++) {
            const count = Math.max(1, Math.min(totalRenderedWords, Math.round((i / 13) * totalRenderedWords)))
            if (!stepTargets.includes(count)) stepTargets.push(count)
        }
        if (stepTargets[stepTargets.length - 1] !== totalRenderedWords) stepTargets.push(totalRenderedWords)
    }

    const frames = []
    for (const wc of stepTargets) {
        frames.push(await renderDoodleFramePng(wc, layout, themeMeta, emojiCache))
    }

    const webpStickerBuf = await encodeAnimatedFramesToSticker(frames, {
        author: themeMeta.style === 'badas' ? 'Strss Badas Anim' : 'Strss Cute Anim',
        fps: 2.6,
        holdCount: 10
    })
    return { buffer: webpStickerBuf, animated: true, theme: themeMeta.palette.label }
}

/**
 * ✨ Stiker Teks Hias (.strsscute / .strssbadas) — ornamen menyesuaikan kata teks + warna & bingkai random
 */
export async function doodleStickerFromText({ sock, msg, from, text, defaultStyle = 'cute', defaultAnimated = false }) {
    const quotedText = extractQuotedTextFromMsg(msg)
    const parsed = parseDoodleStickerOptions(text, quotedText, { defaultStyle, defaultAnimated })

    if (!parsed.text) {
        const cmdLabel = parsed.style === 'badas' ? '.strssbadas' : '.strsscute'
        return await sock.sendMessage(from, {
            text: [
                parsed.style === 'badas'
                    ? '🔥 *Stiker Teks Badas (Gelap & Tegas)*'
                    : '🎀 *Stiker Teks Cute (Pastel & Lucu)*',
                `> \`${cmdLabel} ${parsed.style === 'badas' ? 'beda level boss 🔥' : 'halo aku kembali'}\``,
                `> \`${cmdLabel}vid kata demi kata\` (versi animasi)`,
                parsed.style === 'badas'
                    ? '> Ornamen mengikuti konteks teks (halo/kembali/baperan/boss/dll) dengan warna & frame acak (opsional: `--merah`, `--gold`, `--cyber`, `--ungu`, `--hijau`, `--orange`, `--chrome`)'
                    : '> Ornamen mengikuti konteks teks (halo→melambai, kembali→panah balik, baperan→hati retak, pagi→matahari, dll.) dengan warna pastel acak',
                '> Bisa juga reply pesan lalu ketik perintah ini.'
            ].join('\n')
        }, { quoted: msg })
    }

    await sock.sendMessage(from, {
        react: { text: '⏳', key: msg.key }
    }).catch(() => {})

    try {
        const res = await buildDoodleStickerBuffer(parsed)
        await sock.sendMessage(from, { sticker: res.buffer }, { quoted: msg })

        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        }).catch(() => {})
    } catch (e) {
        console.error('❌ Error doodleStickerFromText:', e)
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

const MEME_SEARCH_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

function normalizeMemeSearchText(str = '') {
    return decodeHtmlEntities(String(str || ''))
        .toLowerCase()
        .replace(/[^a-z0-9\s]/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim()
}

const MEME_HELPER_TOKENS = new Set(['sound', 'meme', 'sfx', 'suara', 'efek', 'effect', 'audio', 'soundboard', 'indonesia', 'indo', 'viral', 'clip'])

function scoreMemeSoundCandidate(query, candidate) {
    const qNorm = normalizeMemeSearchText(query)
    const tNorm = normalizeMemeSearchText(candidate?.title || '')
    if (!qNorm || !tNorm) return -1

    const allQTokens = qNorm.split(' ').filter(Boolean)
    const coreTokens = allQTokens.filter(t => !MEME_HELPER_TOKENS.has(t))
    const qTokens = coreTokens.length ? coreTokens : allQTokens
    const tTokens = tNorm.split(' ').filter(Boolean)
    const tSet = new Set(tTokens)

    const corePhrase = qTokens.join(' ')
    const exactPhrase = tNorm === qNorm || tNorm === corePhrase
    const startsWithPhrase = tNorm.startsWith(qNorm) || tNorm.startsWith(corePhrase)
    const containsPhrase = tNorm.includes(qNorm) || tNorm.includes(corePhrase)

    let exactTokenHits = 0
    let partialTokenHits = 0
    for (const qt of qTokens) {
        if (tSet.has(qt)) {
            exactTokenHits++
            partialTokenHits++
        } else if (qt.length >= 3 && tTokens.some(tt => tt.includes(qt) || (tt.length >= 3 && qt.includes(tt)))) {
            partialTokenHits++
        }
    }

    // Strict relevance gate: require majority meaningful-token match so multi-word songs don't falsely hit 1-word SFX
    if (qTokens.length >= 2) {
        const minRequired = Math.ceil(qTokens.length * 0.6)
        if (!containsPhrase && exactTokenHits < minRequired) return -1
    } else if (qTokens.length === 1) {
        const qt = qTokens[0]
        const prefixHit = qt.length >= 3 && tTokens.some(tt => tt.startsWith(qt))
        if (!containsPhrase && exactTokenHits === 0 && !prefixHit) return -1
    }

    let score = 0
    if (exactPhrase) score += 1000
    else if (startsWithPhrase) score += 450
    else if (containsPhrase) score += 300

    score += (exactTokenHits / Math.max(1, qTokens.length)) * 280
    score += (partialTokenHits / Math.max(1, qTokens.length)) * 60
    if (exactTokenHits === qTokens.length) score += 140

    // Prefer tighter title match over super long spammy titles
    score -= Math.min(50, Math.abs(tNorm.length - qNorm.length) * 1.2)

    // Prioritize Indonesian meme catalog & soundboards when scores are close
    if (candidate.source === 'MyInstants ID') score += 30
    else if (candidate.source === 'Tuna Voicemod') score += 18
    else if (candidate.source === 'SoundButtons') score += 14

    // Prefer crisp short meme SFX (<= 30s) when duration metadata exists
    if (Number.isFinite(candidate.duration) && candidate.duration > 0) {
        if (candidate.duration <= 18) score += 24
        else if (candidate.duration <= 35) score += 10
        else if (candidate.duration > 60) score -= 50
    }

    return score
}

async function searchMyInstantsRegion(query, region = 'id', limit = 8) {
    const clean = String(query || '').trim()
    if (!clean) return []

    const langPath = region === 'id' ? 'id' : 'en'
    const searchUrl = `https://www.myinstants.com/${langPath}/search/?name=${encodeURIComponent(clean)}`
    const res = await axios.get(searchUrl, {
        timeout: 10_000,
        headers: {
            'User-Agent': MEME_SEARCH_UA,
            'Accept-Language': region === 'id' ? 'id-ID,id;q=0.9,en-US;q=0.8' : 'en-US,en;q=0.9'
        },
        responseType: 'text'
    })

    const html = typeof res.data === 'string' ? res.data : ''
    const blocks = html.split(/<div[^>]+class="instant"[^>]*>/i).slice(1)
    const results = []

    for (const block of blocks) {
        const playMatch = block.match(/play\('([^']+\.(?:mp3|ogg|wav))'/i)
        if (!playMatch) continue
        const relPath = playMatch[1]
        if (!relPath.startsWith('/media/sounds/')) continue

        const mp3Url = new URL(relPath, 'https://www.myinstants.com').toString()
        if (!mp3Url.startsWith('https://www.myinstants.com/media/sounds/')) continue

        const titleMatch = block.match(/class="instant-link[^"]*"[^>]*>([^<]+)</i)
        const title = decodeHtmlEntities(titleMatch ? titleMatch[1] : clean) || clean

        results.push({
            title,
            url: mp3Url,
            source: region === 'id' ? 'MyInstants ID' : 'MyInstants EN',
            referer: 'https://www.myinstants.com/'
        })
        if (results.length >= limit) break
    }

    return results
}

export async function searchMyInstantsSounds(query, limit = 8) {
    const [idRes, enRes] = await Promise.allSettled([
        searchMyInstantsRegion(query, 'id', limit),
        searchMyInstantsRegion(query, 'en', limit)
    ])
    const seen = new Set()
    const merged = []
    for (const item of [
        ...(idRes.status === 'fulfilled' ? idRes.value : []),
        ...(enRes.status === 'fulfilled' ? enRes.value : [])
    ]) {
        if (seen.has(item.url)) continue
        seen.add(item.url)
        merged.push(item)
        if (merged.length >= limit) break
    }
    return merged
}

async function searchTunaVoicemodSounds(query, limit = 10) {
    const clean = String(query || '').trim()
    if (!clean) return []

    const url = `https://tuna-api.voicemod.net/v1/sounds/search?search=${encodeURIComponent(clean)}&page=1&size=${limit}`
    const res = await axios.get(url, {
        timeout: 10_000,
        headers: {
            'User-Agent': MEME_SEARCH_UA,
            'Accept': 'application/json'
        }
    })

    const items = Array.isArray(res.data?.items) ? res.data.items : []
    const results = []
    for (const item of items) {
        const audioUrl = item?.path || item?.oggPath
        if (!audioUrl || !/^https?:\/\//i.test(audioUrl)) continue
        const title = decodeHtmlEntities(item?.title || clean) || clean
        results.push({
            title,
            url: audioUrl,
            duration: Number(item?.duration) || 0,
            source: 'Tuna Voicemod',
            referer: 'https://tuna.voicemod.net/'
        })
        if (results.length >= limit) break
    }
    return results
}

async function searchSoundButtonsSounds(query, limit = 10) {
    const clean = String(query || '').trim()
    if (!clean) return []

    const url = `https://soundbuttons.com/search/${encodeURIComponent(clean)}`
    const res = await axios.get(url, {
        timeout: 10_000,
        headers: {
            'User-Agent': MEME_SEARCH_UA,
            'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8'
        },
        responseType: 'text'
    })

    const html = typeof res.data === 'string' ? res.data : ''
    const results = []
    const tags = html.match(/<div[^>]+class="sb-root[^"]*"[^>]*>/gi) || []

    for (const tag of tags) {
        const srcMatch = tag.match(/data-src="([^"]+\.(?:mp3|ogg|wav|m4a))"/i)
        const nameMatch = tag.match(/data-name="([^"]+)"/i)
        if (!srcMatch) continue
        const rawSrc = srcMatch[1].trim()
        const audioUrl = /^https?:\/\//i.test(rawSrc)
            ? rawSrc
            : `https://api-v6.soundbuttons.com/media/${rawSrc.replace(/^\/+/, '')}`
        const title = decodeHtmlEntities(nameMatch ? nameMatch[1] : clean) || clean
        results.push({
            title,
            url: audioUrl,
            source: 'SoundButtons',
            referer: 'https://soundbuttons.com/'
        })
        if (results.length >= limit) break
    }
    return results
}

async function searchSoundboardGuySounds(query, limit = 8) {
    const clean = String(query || '').trim()
    if (!clean) return []

    const url = `https://soundboardguy.com/?s=${encodeURIComponent(clean)}`
    const res = await axios.get(url, {
        timeout: 10_000,
        headers: {
            'User-Agent': MEME_SEARCH_UA,
            'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8'
        },
        responseType: 'text'
    })

    const html = typeof res.data === 'string' ? res.data : ''
    const results = []
    const buttons = html.match(/<button[^>]+data-source="[^"]+"[^>]*>/gi) || []

    for (const btn of buttons) {
        const srcMatch = btn.match(/data-source="([^"]+\.(?:mp3|ogg|wav|m4a))"/i)
        const nameMatch = btn.match(/data-name="([^"]+)"/i)
        if (!srcMatch) continue
        const audioUrl = srcMatch[1].trim()
        if (!/^https?:\/\//i.test(audioUrl)) continue
        const rawName = (nameMatch ? nameMatch[1] : clean).replace(/[-_]+/g, ' ')
        const title = decodeHtmlEntities(rawName) || clean
        results.push({
            title,
            url: audioUrl,
            source: 'SoundboardGuy',
            referer: 'https://soundboardguy.com/'
        })
        if (results.length >= limit) break
    }
    return results
}

async function searchFreesoundMemeSounds(query, limit = 8) {
    const clean = String(query || '').trim()
    if (!clean) return []

    const url = `https://freesound.org/search/?q=${encodeURIComponent(clean)}`
    const res = await axios.get(url, {
        timeout: 10_000,
        headers: {
            'User-Agent': MEME_SEARCH_UA,
            'Accept-Language': 'en-US,en;q=0.9'
        },
        responseType: 'text'
    })

    const html = typeof res.data === 'string' ? res.data : ''
    const results = []
    const blocks = html.split(/data-mp3="/i).slice(1)

    for (const chunk of blocks) {
        const mp3End = chunk.indexOf('"')
        if (mp3End <= 0) continue
        const mp3Url = chunk.slice(0, mp3End).trim()
        if (!/^https:\/\/cdn\.freesound\.org\/previews\//i.test(mp3Url)) continue

        const windowSlice = chunk.slice(0, 600)
        const titleMatch = windowSlice.match(/data-title="([^"]+)"/i)
        const durMatch = windowSlice.match(/data-duration="([^"]+)"/i)
        const title = decodeHtmlEntities(titleMatch ? titleMatch[1] : clean) || clean
        const duration = durMatch ? Number(durMatch[1]) : 0

        results.push({
            title,
            url: mp3Url,
            duration: Number.isFinite(duration) ? duration : 0,
            source: 'Freesound',
            referer: 'https://freesound.org/'
        })
        if (results.length >= limit) break
    }
    return results
}

export async function searchMultiMemeSounds(query, limit = 12) {
    const clean = String(query || '').trim()
    if (!clean) return []

    const normWords = normalizeMemeSearchText(clean).split(' ').filter(Boolean)
    const coreWords = normWords.filter(w => !MEME_HELPER_TOKENS.has(w))
    const searchQuery = coreWords.length ? coreWords.join(' ') : clean

    const settled = await Promise.allSettled([
        searchMyInstantsRegion(searchQuery, 'id', 8),
        searchTunaVoicemodSounds(searchQuery, 10),
        searchSoundButtonsSounds(searchQuery, 10),
        searchMyInstantsRegion(searchQuery, 'en', 8),
        searchSoundboardGuySounds(searchQuery, 8),
        searchFreesoundMemeSounds(searchQuery, 8)
    ])

    const allCandidates = []
    const seenUrls = new Set()
    for (const res of settled) {
        if (res.status !== 'fulfilled' || !Array.isArray(res.value)) continue
        for (const item of res.value) {
            if (!item?.url || seenUrls.has(item.url)) continue
            seenUrls.add(item.url)
            const score = scoreMemeSoundCandidate(clean, item)
            if (score < 0) continue
            allCandidates.push({ ...item, score })
        }
    }

    allCandidates.sort((a, b) => b.score - a.score)
    return allCandidates.slice(0, limit)
}

async function downloadMemeSoundOpus(query, outOggPath, tempFiles = []) {
    const candidates = await searchMultiMemeSounds(query, 8)
    if (!candidates.length) {
        throw new Error(`Sound meme "${query}" tidak ditemukan di database soundboard.`)
    }

    let lastErr = null
    for (const chosen of candidates.slice(0, 4)) {
        try {
            const dlRes = await axios.get(chosen.url, {
                responseType: 'arraybuffer',
                timeout: 15_000,
                maxContentLength: 10 * 1024 * 1024,
                headers: {
                    'User-Agent': MEME_SEARCH_UA,
                    'Referer': chosen.referer || 'https://www.myinstants.com/'
                }
            })

            const buf = Buffer.from(dlRes.data)
            if (!buf.length || buf.length < 400) {
                throw new Error(`File audio ${chosen.source} kosong/korup.`)
            }

            const ext = /\.ogg(\?|$)/i.test(chosen.url)
                ? 'ogg'
                : (/\.wav(\?|$)/i.test(chosen.url) ? 'wav' : 'mp3')
            const rawPath = path.join(tmpDir, `memesfx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${ext}`)
            tempFiles.push(rawPath)
            await fs.writeFile(rawPath, buf)

            const soundBuffer = await encodeStickerSoundOpus(rawPath, outOggPath, 28)
            return { soundBuffer, title: chosen.title, source: chosen.source, url: chosen.url }
        } catch (err) {
            lastErr = err
        }
    }

    throw lastErr || new Error(`Gagal mengunduh sound meme "${query}".`)
}

async function downloadYouTubeMemeSfxOpus(query, outOggPath, tempFiles = []) {
    const sfxQuery = /\b(meme|sound|sfx|suara|efek|effect)\b/i.test(query)
        ? query
        : `${query} meme sound effect indonesia`
    const tracks = await searchYouTubeTracks(sfxQuery, 4)
    if (!tracks.length) throw new Error('SFX YouTube tidak ketemu.')

    const qNorm = normalizeMemeSearchText(query)
    const qTokens = qNorm.split(' ').filter(Boolean)
    const sfxTrack = tracks.find(t => {
        const titleNorm = normalizeMemeSearchText(t.title || '')
        const hasQueryToken = qTokens.some(qt => titleNorm.includes(qt))
        const isShortMemeClip = t.duration > 0 && t.duration <= 45
        const looksLikeMemeSfx = /\b(meme|sound|sfx|suara|efek|effect|viral|clip|shorts?)\b/i.test(t.title || '')
        return hasQueryToken && isShortMemeClip && looksLikeMemeSfx
    })
    if (!sfxTrack) throw new Error('Tidak ada klip SFX pendek yang cocok di YouTube.')

    const dl = await downloadAudioSmart({ url: sfxTrack.url, title: sfxTrack.title || query })
    tempFiles.push(dl.filePath)
    const soundBuffer = await encodeStickerSoundOpus(dl.filePath, outOggPath, 28)
    return { soundBuffer, title: sfxTrack.title || query, source: 'YouTube SFX' }
}

async function resolveRstAudioSound(cleanText, audioOutPath, tempFiles = []) {
    if (/^tts\s+/i.test(cleanText)) {
        const soundBuffer = await synthesizeIndonesianTts(cleanText.replace(/^tts\s+/i, ''), audioOutPath, tempFiles)
        return { soundBuffer, author: 'Stiker Suara' }
    }

    // 1. Prioritize multi-website Indonesian & global meme soundboards
    try {
        const meme = await downloadMemeSoundOpus(cleanText, audioOutPath, tempFiles)
        if (meme.soundBuffer?.length) {
            return { soundBuffer: meme.soundBuffer, author: meme.title.slice(0, 32) || 'Meme Sound' }
        }
    } catch (memeErr) {
        console.warn('⚠️ Soundboard multi-web tidak ketemu untuk .rstaudio, cek YouTube SFX / musik:', memeErr.message)
    }

    // 2. Fallback to short YouTube Indonesian meme SFX clip before general music
    try {
        const ytSfx = await downloadYouTubeMemeSfxOpus(cleanText, audioOutPath, tempFiles)
        if (ytSfx.soundBuffer?.length) {
            return { soundBuffer: ytSfx.soundBuffer, author: ytSfx.title.slice(0, 32) || 'Meme SFX' }
        }
    } catch (sfxErr) {
        console.warn('⚠️ YouTube SFX pendek tidak ketemu untuk .rstaudio, lanjut ke musik:', sfxErr.message)
    }

    // 3. Fallback to music search (SoundCloud / YouTube)
    try {
        const music = await downloadMusicSnippetOpus(cleanText, audioOutPath, tempFiles)
        if (music.soundBuffer?.length) {
            return { soundBuffer: music.soundBuffer, author: 'Stiker Musik' }
        }
    } catch (musicErr) {
        console.warn('⚠️ Lagu tidak ketemu untuk .rstaudio, fallback ke TTS:', musicErr.message)
    }

    // 4. Final fallback to Indonesian TTS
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
> \`.rstaudio <sound meme / lagu>\` reply stiker/gambar/video (cari dari banyak website meme Indo & global)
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




