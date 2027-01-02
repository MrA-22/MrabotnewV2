import sharp from 'sharp'
import { downloadMediaMessage, extractMessageContent } from '@whiskeysockets/baileys'
import { collectPhotoSourcesForPdf, clearConsumedPdfPhotos } from './steviaImgToPdf.js'

const MAX_OUTPUT_EDGE = 2400
const STYLE_MAX_EDGE = 1120

export const PHOTO_STYLE_DEFINITIONS = [
    { key: 'anime', aliases: ['toanime', 'animefoto', 'jadianime', '2d', 'manga'], label: 'Anime 2D', desc: 'Cel-shading halus + garis ink anime + warna cerah' },
    { key: 'ghibli', aliases: ['toghibli', 'pastel', 'dreamy'], label: 'Pastel Ghibli', desc: 'Nuansa hangat sunlit pastel lembut + bloom' },
    { key: 'kartun', aliases: ['cartoon', 'comic', 'komik', 'tokartun', 'jadikartun'], label: 'Kartun / Komik', desc: 'Outline hitam tegas + warna pop flat cel' },
    { key: 'sketsa', aliases: ['sketch', 'pensil', 'pencil', 'tosketch'], label: 'Sketsa Pensil', desc: 'Arsiran pensil grafit di atas kertas' },
    { key: 'watercolor', aliases: ['lukisan', 'catair', 'painting', 'oil'], label: 'Lukisan Cat Air', desc: 'Sapuan kuas lembut + kanvas artistik' },
    { key: 'cyberpunk', aliases: ['neon', 'cyber', 'futuristic'], label: 'Cyberpunk Neon', desc: 'Split-tone cyan & magenta + garis neon menyala' },
    { key: 'vintage', aliases: ['retro', 'jadul', 'film', '90s', 'sepia'], label: 'Vintage Film', desc: 'Warna analog klasik + fade hangat + vignette' },
    { key: 'noir', aliases: ['bw', 'hitamputih', 'monochrome', 'grayscale'], label: 'Noir B&W', desc: 'Monokrom kontras dramatis bergaya sinema' },
    { key: 'pixel', aliases: ['8bit', 'pixelart', 'retrogame'], label: 'Pixel Art 8-Bit', desc: 'Piksel retro klasik dengan palet terkuantisasi' },
    { key: 'glitch', aliases: ['vhs', 'rgb', 'rusak'], label: 'RGB Glitch', desc: 'Pergeseran kanal RGB + efek scanline VHS' },
    { key: 'vaporwave', aliases: ['synthwave', 'aesthetic'], label: 'Vaporwave', desc: 'Gradasi ungu-pink-aqua estetis' },
    { key: 'warm', aliases: ['hangat', 'golden', 'sunset'], label: 'Golden Warm', desc: 'Tone hangat keemasan ala golden hour' },
    { key: 'cool', aliases: ['dingin', 'icy', 'cinematic'], label: 'Cool Cinematic', desc: 'Tone dingin kebiruan yang rapi & tajam' }
]

export function resolvePhotoStyleKey(rawStyle = '') {
    const clean = String(rawStyle || '').toLowerCase().trim().replace(/^[.#!/]+/, '')
    if (!clean) return null
    for (const def of PHOTO_STYLE_DEFINITIONS) {
        if (def.key === clean || def.aliases.includes(clean)) {
            return def
        }
    }
    return null
}

function escapeXml(str = '') {
    return String(str || '')
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;')
}

function clampByte(n) {
    return n < 0 ? 0 : n > 255 ? 255 : Math.round(n)
}

function getMessagePartsLocal(msg) {
    const content = extractMessageContent(msg?.message) || msg?.message || {}
    const contextInfo =
        content?.extendedTextMessage?.contextInfo ||
        content?.imageMessage?.contextInfo ||
        content?.videoMessage?.contextInfo ||
        content?.documentMessage?.contextInfo ||
        content?.stickerMessage?.contextInfo ||
        msg?.message?.extendedTextMessage?.contextInfo ||
        null
    const rawQuoted = contextInfo?.quotedMessage || null
    const quoted = rawQuoted ? (extractMessageContent(rawQuoted) || rawQuoted) : null
    return { content, contextInfo, quoted }
}

export async function extractPhotoBufferFromMsg(sock, msg, unwrappedMsg = null) {
    const { content, contextInfo, quoted } = getMessagePartsLocal(msg)
    const active = unwrappedMsg || content
    const from = msg?.key?.remoteJid || ''

    let downloadable = null
    let sourceType = 'image'

    const isQuotedImgDoc = Boolean(quoted?.documentMessage?.mimetype && /^image\//i.test(quoted.documentMessage.mimetype))
    const isDirectImgDoc = Boolean(active?.documentMessage?.mimetype && /^image\//i.test(active.documentMessage.mimetype))

    if (quoted?.imageMessage) {
        downloadable = {
            key: { remoteJid: from, id: contextInfo?.stanzaId, participant: contextInfo?.participant },
            message: { imageMessage: quoted.imageMessage }
        }
        sourceType = 'image'
    } else if (isQuotedImgDoc) {
        downloadable = {
            key: { remoteJid: from, id: contextInfo?.stanzaId, participant: contextInfo?.participant },
            message: { documentMessage: quoted.documentMessage }
        }
        sourceType = 'document'
    } else if (quoted?.stickerMessage) {
        downloadable = {
            key: { remoteJid: from, id: contextInfo?.stanzaId, participant: contextInfo?.participant },
            message: { stickerMessage: quoted.stickerMessage }
        }
        sourceType = 'sticker'
    } else if (active?.imageMessage) {
        downloadable = { key: msg.key, message: { imageMessage: active.imageMessage } }
        sourceType = 'image'
    } else if (isDirectImgDoc) {
        downloadable = { key: msg.key, message: { documentMessage: active.documentMessage } }
        sourceType = 'document'
    } else if (active?.stickerMessage) {
        downloadable = { key: msg.key, message: { stickerMessage: active.stickerMessage } }
        sourceType = 'sticker'
    }

    if (!downloadable) return null

    const rawBuffer = await downloadMediaMessage(downloadable, 'buffer', {}, { logger: sock?.logger })
    if (!rawBuffer || !rawBuffer.length) return null

    // Normalize orientation & flatten transparent stickers over clean white/dark only when needed;
    // keep raw buffer available for alpha operations.
    const meta = await sharp(rawBuffer).metadata()
    const normalized = await sharp(rawBuffer).rotate().toBuffer()
    return {
        buffer: normalized,
        rawBuffer,
        sourceType,
        width: meta.width || 0,
        height: meta.height || 0,
        format: meta.format || 'jpeg',
        hasAlpha: Boolean(meta.hasAlpha)
    }
}

export async function extractMultiPhotoBuffers(sock, msg, from, unwrappedMsg = null, maxCount = 6) {
    const senderJid = msg?.key?.participant || msg?.key?.remoteJid || from
    const { items } = collectPhotoSourcesForPdf({
        chatId: from,
        senderJid,
        msg,
        unwrappedMsg
    })
    if (!items.length) return { buffers: [], senderJid }

    const picked = items.slice(-maxCount)
    const buffers = []
    for (const item of picked) {
        try {
            const buf = await downloadMediaMessage(item.downloadable, 'buffer', {}, { logger: sock?.logger })
            if (buf && buf.length > 0) {
                buffers.push(await sharp(buf).rotate().toBuffer())
            }
        } catch {}
    }
    return { buffers, senderJid, clearQueue: () => clearConsumedPdfPhotos(from, senderJid) }
}

/**
 * 1. HD / Upscale / Jernih Foto (100% lokal dengan sharp)
 */
export async function enhancePhotoHd(inputBuffer, { mode = 'hd', requestedScale = null } = {}) {
    const meta = await sharp(inputBuffer).metadata()
    const origW = Math.max(1, meta.width || 512)
    const origH = Math.max(1, meta.height || 512)
    const longest = Math.max(origW, origH)

    let scale = requestedScale && Number.isFinite(requestedScale) ? Math.max(1, Math.min(4, requestedScale)) : null
    if (!scale) {
        if (longest < 480) scale = 3
        else if (longest < 1200) scale = 2
        else scale = 1.5
    }

    let targetW = Math.round(origW * scale)
    let targetH = Math.round(origH * scale)
    if (Math.max(targetW, targetH) > MAX_OUTPUT_EDGE) {
        const capRatio = MAX_OUTPUT_EDGE / Math.max(targetW, targetH)
        targetW = Math.round(targetW * capRatio)
        targetH = Math.round(targetH * capRatio)
    }

    let pipeline = sharp(inputBuffer).rotate().flatten({ background: '#ffffff' })

    // Kurangi artefak blok JPEG pada gambar kecil sebelum upscale
    if (longest < 900) {
        pipeline = pipeline.median(3)
    }

    pipeline = pipeline.resize(targetW, targetH, {
        kernel: sharp.kernel.lanczos3,
        withoutEnlargement: false
    })

    const isHdr = mode === 'hdr' || mode === 'ultra'
    const isSoft = mode === 'halus' || mode === 'smooth'

    pipeline = pipeline.clahe({
        width: isHdr ? 40 : 56,
        height: isHdr ? 40 : 56,
        maxSlope: isHdr ? 5 : (isSoft ? 2 : 3)
    })

    pipeline = pipeline.modulate({
        brightness: isHdr ? 1.03 : 1.02,
        saturation: isHdr ? 1.24 : 1.11
    })

    pipeline = pipeline.sharpen({
        sigma: isHdr ? 1.35 : (isSoft ? 0.8 : 1.1),
        m1: 0.55,
        m2: isHdr ? 2.6 : 1.95
    })

    const { data, info } = await pipeline
        .jpeg({ quality: 95, chromaSubsampling: '4:4:4', mozjpeg: false })
        .toBuffer({ resolveWithObject: true })

    return {
        buffer: data,
        origW,
        origH,
        newW: info.width,
        newH: info.height,
        modeLabel: isHdr ? 'HDR Ultra Crisp' : 'HD Restorasi Tajam'
    }
}

/**
 * Helper Sobel Edge Detection di atas buffer RGB 3-channel
 */
function computeSobelEdges(rgb, width, height) {
    const gray = new Float32Array(width * height)
    for (let i = 0, p = 0; i < gray.length; i++, p += 3) {
        gray[i] = 0.299 * rgb[p] + 0.587 * rgb[p + 1] + 0.114 * rgb[p + 2]
    }
    const edges = new Uint8Array(width * height)
    for (let y = 1; y < height - 1; y++) {
        const row = y * width
        for (let x = 1; x < width - 1; x++) {
            const idx = row + x
            const tl = gray[idx - width - 1]
            const tc = gray[idx - width]
            const tr = gray[idx - width + 1]
            const ml = gray[idx - 1]
            const mr = gray[idx + 1]
            const bl = gray[idx + width - 1]
            const bc = gray[idx + width]
            const br = gray[idx + width + 1]

            const gx = -tl + tr - 2 * ml + 2 * mr - bl + br
            const gy = -tl - 2 * tc - tr + bl + 2 * bc + br
            const mag = Math.sqrt(gx * gx + gy * gy)
            edges[idx] = mag > 255 ? 255 : mag
        }
    }
    return edges
}

function quantizeChannelSmooth(val, levels, softness = 0.22) {
    const step = 255 / Math.max(1, levels - 1)
    const snapped = Math.round(val / step) * step
    return val * softness + snapped * (1 - softness)
}

/**
 * 2. Edit Foto Style Anime & Berbagai Gaya Artistik (100% lokal)
 */
export async function stylizePhoto(inputBuffer, styleKey = 'anime') {
    const resolved = resolvePhotoStyleKey(styleKey) || PHOTO_STYLE_DEFINITIONS[0]
    const style = resolved.key

    const baseSharp = sharp(inputBuffer)
        .rotate()
        .flatten({ background: '#ffffff' })
        .resize({ width: STYLE_MAX_EDGE, height: STYLE_MAX_EDGE, fit: 'inside', withoutEnlargement: true })

    if (style === 'pixel') {
        const meta = await baseSharp.clone().metadata()
        const w = Math.max(320, meta.width || 640)
        const h = Math.max(320, meta.height || 640)
        const smallW = 84
        const smallH = Math.max(48, Math.round((h / w) * smallW))
        const { data: smallRaw, info } = await baseSharp
            .resize(smallW, smallH, { kernel: sharp.kernel.nearest })
            .removeAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true })

        for (let i = 0; i < smallRaw.length; i++) {
            smallRaw[i] = clampByte(Math.round(smallRaw[i] / 36) * 36)
        }

        const outW = Math.min(1080, w)
        const outH = Math.round((info.height / info.width) * outW)
        const outBuf = await sharp(smallRaw, { raw: { width: info.width, height: info.height, channels: 3 } })
            .resize(outW, outH, { kernel: sharp.kernel.nearest })
            .modulate({ saturation: 1.25 })
            .png()
            .toBuffer()
        return { buffer: outBuf, style: resolved }
    }

    if (style === 'noir') {
        const { data: raw, info } = await baseSharp
            .grayscale()
            .linear(1.25, -24)
            .clahe({ width: 48, height: 48, maxSlope: 3 })
            .removeAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true })
        const ch = info.channels || 3
        const cx = info.width / 2
        const cy = info.height / 2
        const maxDist = Math.sqrt(cx * cx + cy * cy) || 1
        for (let y = 0; y < info.height; y++) {
            for (let x = 0; x < info.width; x++) {
                const idx = (y * info.width + x) * ch
                const dist = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2) / maxDist
                const vig = 1 - Math.max(0, dist - 0.35) * 0.68
                for (let c = 0; c < ch; c++) {
                    raw[idx + c] = clampByte(raw[idx + c] * vig)
                }
            }
        }
        const outBuf = await sharp(raw, { raw: { width: info.width, height: info.height, channels: ch } })
            .sharpen({ sigma: 0.9 })
            .jpeg({ quality: 93 })
            .toBuffer()
        return { buffer: outBuf, style: resolved }
    }

    if (style === 'sketsa') {
        const grayBuf = await baseSharp.clone().grayscale().toBuffer()
        const { data: gRaw, info } = await sharp(grayBuf)
            .removeAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true })
        const { data: blurInvRaw } = await sharp(grayBuf)
            .negate()
            .blur(9.5)
            .removeAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true })

        const ch = info.channels || 3
        const out = Buffer.allocUnsafe(info.width * info.height * 3)
        for (let i = 0, o = 0; i < info.width * info.height; i++, o += 3) {
            const p = i * ch
            const l = gRaw[p]
            const b = blurInvRaw[p]
            let dodged = b >= 254 ? 255 : Math.min(255, (l * 255) / (255 - b))
            // Contrast deepen supaya garis pensil jelas di kertas krem hangat
            dodged = Math.pow(dodged / 255, 1.55) * 255
            const grain = (((i * 1103515245 + 12345) >> 16) & 7) - 3
            out[o] = clampByte(dodged * 0.985 + grain)
            out[o + 1] = clampByte(dodged * 0.97 + grain)
            out[o + 2] = clampByte(dodged * 0.935 + grain)
        }
        const outBuf = await sharp(out, { raw: { width: info.width, height: info.height, channels: 3 } })
            .sharpen({ sigma: 0.6 })
            .jpeg({ quality: 93 })
            .toBuffer()
        return { buffer: outBuf, style: resolved }
    }

    if (style === 'warm' || style === 'cool') {
        const isWarm = style === 'warm'
        const { data: raw, info } = await baseSharp
            .modulate({ saturation: isWarm ? 1.18 : 1.05, brightness: isWarm ? 1.04 : 1.0 })
            .removeAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true })
        for (let i = 0; i < raw.length; i += 3) {
            if (isWarm) {
                raw[i] = clampByte(raw[i] * 1.10 + 6)
                raw[i + 1] = clampByte(raw[i + 1] * 1.03 + 2)
                raw[i + 2] = clampByte(raw[i + 2] * 0.88)
            } else {
                raw[i] = clampByte(raw[i] * 0.88)
                raw[i + 1] = clampByte(raw[i + 1] * 1.01 + 3)
                raw[i + 2] = clampByte(raw[i + 2] * 1.14 + 8)
            }
        }
        const outBuf = await sharp(raw, { raw: { width: info.width, height: info.height, channels: 3 } })
            .sharpen({ sigma: 0.8 })
            .jpeg({ quality: 94 })
            .toBuffer()
        return { buffer: outBuf, style: resolved }
    }

    // Pipeline piksel lanjutan: anime, ghibli, kartun, watercolor, cyberpunk, vintage, glitch, vaporwave
    const smoothRadius = style === 'watercolor' ? 7 : (style === 'anime' || style === 'ghibli' || style === 'kartun' ? 5 : 3)
    const preSmooth = style === 'glitch' || style === 'vintage'
        ? baseSharp.clone()
        : baseSharp.clone().median(smoothRadius).blur(style === 'watercolor' ? 1.0 : 0.45)

    const { data: raw, info } = await preSmooth
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true })
    const { data: origRgb } = await baseSharp.clone().removeAlpha().raw().toBuffer({ resolveWithObject: true })

    const w = info.width
    const h = info.height
    const edges = computeSobelEdges(origRgb, w, h)

    if (style === 'glitch') {
        const shift = Math.max(6, Math.round(w * 0.015))
        const out = Buffer.from(raw)
        for (let y = 0; y < h; y++) {
            const sliceBias = (y % 47 < 5) ? (shift * 2) : (y % 83 < 3 ? -shift * 2 : 0)
            const scanline = (y % 4 === 0) ? 0.86 : 1.02
            for (let x = 0; x < w; x++) {
                const dst = (y * w + x) * 3
                const rx = Math.min(w - 1, Math.max(0, x - shift + sliceBias))
                const gx = Math.min(w - 1, Math.max(0, x + sliceBias))
                const bx = Math.min(w - 1, Math.max(0, x + shift + sliceBias))
                out[dst] = clampByte(raw[(y * w + rx) * 3] * scanline * 1.08)
                out[dst + 1] = clampByte(raw[(y * w + gx) * 3 + 1] * scanline)
                out[dst + 2] = clampByte(raw[(y * w + bx) * 3 + 2] * scanline * 1.12)
            }
        }
        const outBuf = await sharp(out, { raw: { width: w, height: h, channels: 3 } })
            .jpeg({ quality: 93 })
            .toBuffer()
        return { buffer: outBuf, style: resolved }
    }

    const cx = w / 2
    const cy = h / 2
    const maxDist = Math.sqrt(cx * cx + cy * cy) || 1

    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const p = y * w + x
            const i = p * 3
            let r = raw[i]
            let g = raw[i + 1]
            let b = raw[i + 2]
            const edge = edges[p]

            if (style === 'anime') {
                // Cel-shading + vibrancy + airy highlights + fine anime ink line-art
                r = quantizeChannelSmooth(r, 7, 0.34)
                g = quantizeChannelSmooth(g, 7, 0.34)
                b = quantizeChannelSmooth(b, 7, 0.34)
                const luma = 0.299 * r + 0.587 * g + 0.114 * b
                // Boost saturasi khas anime 2D + cerahkan highlight
                const satBoost = 1.32
                r = luma + (r - luma) * satBoost + 10
                g = luma + (g - luma) * satBoost + 6
                b = luma + (b - luma) * satBoost + 12
                // Sedikit warm skin lift di midtones
                if (luma > 95 && r > b) {
                    r += 8
                    g += 3
                }
                if (edge > 52) {
                    const inkAlpha = Math.min(0.84, (edge - 52) / 145)
                    r = r * (1 - inkAlpha) + 26 * inkAlpha
                    g = g * (1 - inkAlpha) + 22 * inkAlpha
                    b = b * (1 - inkAlpha) + 42 * inkAlpha
                }
            } else if (style === 'ghibli') {
                r = quantizeChannelSmooth(r, 8, 0.45)
                g = quantizeChannelSmooth(g, 8, 0.45)
                b = quantizeChannelSmooth(b, 8, 0.45)
                const luma = 0.299 * r + 0.587 * g + 0.114 * b
                r = luma + (r - luma) * 1.24 + 14
                g = luma + (g - luma) * 1.28 + 12
                b = luma + (b - luma) * 1.12 + 4
                if (edge > 62) {
                    const inkAlpha = Math.min(0.62, (edge - 62) / 170)
                    r = r * (1 - inkAlpha) + 56 * inkAlpha
                    g = g * (1 - inkAlpha) + 42 * inkAlpha
                    b = b * (1 - inkAlpha) + 34 * inkAlpha
                }
            } else if (style === 'kartun') {
                r = quantizeChannelSmooth(r, 5, 0.12)
                g = quantizeChannelSmooth(g, 5, 0.12)
                b = quantizeChannelSmooth(b, 5, 0.12)
                const luma = 0.299 * r + 0.587 * g + 0.114 * b
                r = luma + (r - luma) * 1.38
                g = luma + (g - luma) * 1.38
                b = luma + (b - luma) * 1.38
                if (edge > 42) {
                    const inkAlpha = Math.min(0.95, (edge - 42) / 95)
                    r *= (1 - inkAlpha)
                    g *= (1 - inkAlpha)
                    b *= (1 - inkAlpha)
                }
            } else if (style === 'watercolor') {
                r = quantizeChannelSmooth(r, 9, 0.52)
                g = quantizeChannelSmooth(g, 9, 0.52)
                b = quantizeChannelSmooth(b, 9, 0.52)
                const paper = (((p * 1664525 + 1013904223) >> 24) & 7) - 3
                r = r * 0.96 + 14 + paper
                g = g * 0.96 + 12 + paper
                b = b * 0.96 + 10 + paper
                if (edge > 58) {
                    const wash = Math.min(0.45, (edge - 58) / 160)
                    r = r * (1 - wash) + 48 * wash
                    g = g * (1 - wash) + 44 * wash
                    b = b * (1 - wash) + 54 * wash
                }
            } else if (style === 'cyberpunk') {
                const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255
                const cLuma = Math.pow(luma, 1.15)
                // Shadow cyan/deep indigo -> highlight hot neon pink/magenta
                const sr = cLuma < 0.5 ? 14 : 244
                const sg = cLuma < 0.5 ? 165 : 72
                const sb = cLuma < 0.5 ? 233 : 210
                r = r * 0.48 + sr * 0.52 + (cLuma > 0.65 ? 35 : -10)
                g = g * 0.42 + sg * 0.46
                b = b * 0.50 + sb * 0.56 + 18
                if (edge > 55) {
                    const glow = Math.min(0.95, (edge - 55) / 130)
                    const useCyan = ((x + y) % 2 === 0) || cLuma < 0.5
                    r = r * (1 - glow) + (useCyan ? 34 : 244) * glow
                    g = g * (1 - glow) + (useCyan ? 211 : 114) * glow
                    b = b * (1 - glow) + (useCyan ? 238 : 182) * glow
                }
            } else if (style === 'vintage') {
                const dist = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2) / maxDist
                const vig = 1 - Math.max(0, dist - 0.32) * 0.65
                const grain = (((p * 22695477 + 1) >> 24) & 9) - 4
                const nr = 0.393 * r + 0.769 * g + 0.189 * b
                const ng = 0.349 * r + 0.686 * g + 0.168 * b
                const nb = 0.272 * r + 0.534 * g + 0.131 * b
                r = (r * 0.55 + nr * 0.45 + 16 + grain) * vig
                g = (g * 0.55 + ng * 0.45 + 10 + grain) * vig
                b = (b * 0.52 + nb * 0.48 + 4 + grain) * vig
            } else if (style === 'vaporwave') {
                const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255
                r = 95 + luma * 165
                g = 52 + Math.sin(luma * Math.PI) * 125 + luma * 50
                b = 165 + luma * 95
            }

            raw[i] = clampByte(r)
            raw[i + 1] = clampByte(g)
            raw[i + 2] = clampByte(b)
        }
    }

    let finalSharp = sharp(raw, { raw: { width: w, height: h, channels: 3 } })
    if (style === 'ghibli') {
        // Soft dreamy bloom pass
        const bloom = await sharp(raw, { raw: { width: w, height: h, channels: 3 } })
            .blur(12)
            .modulate({ brightness: 1.08 })
            .png()
            .toBuffer()
        finalSharp = finalSharp.composite([{ input: bloom, blend: 'soft-light' }])
    }

    const outBuf = await finalSharp
        .sharpen({ sigma: style === 'watercolor' ? 0.5 : 0.9 })
        .jpeg({ quality: 94, chromaSubsampling: '4:4:4' })
        .toBuffer()

    return { buffer: outBuf, style: resolved }
}

/**
 * 3. Polaroid / Aesthetic Studio Frame
 */
export async function createPolaroidPhoto(inputBuffer, { caption = '', dark = false } = {}) {
    const innerSize = 860
    const { data: photoBuf, info } = await sharp(inputBuffer)
        .rotate()
        .flatten({ background: '#ffffff' })
        .resize(innerSize, innerSize, { fit: 'cover', position: 'centre' })
        .png()
        .toBuffer({ resolveWithObject: true })

    const frameW = 980
    const frameH = 1180
    const padX = Math.round((frameW - info.width) / 2)
    const padTop = 60
    const dateLabel = new Date().toLocaleDateString('id-ID', {
        timeZone: 'Asia/Jakarta',
        day: '2-digit',
        month: 'short',
        year: 'numeric'
    })

    const cleanCaption = String(caption || '').trim().slice(0, 44) || 'Captured Moment'
    const bgOuter = dark ? '#0E1116' : '#E8E4DC'
    const cardFill = dark ? '#181C22' : '#FAF8F3'
    const cardStroke = dark ? '#2B323D' : '#DED9CE'
    const titleColor = dark ? '#F4F4F5' : '#1F242B'
    const subColor = dark ? '#94A3B8' : '#717885'

    const svg = `
<svg width="${frameW}" height="${frameH}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${frameW}" height="${frameH}" fill="${bgOuter}"/>
  <rect x="26" y="24" width="${frameW - 52}" height="${frameH - 48}" rx="20" fill="${cardFill}" stroke="${cardStroke}" stroke-width="2"/>
  <text x="${frameW / 2}" y="${padTop + info.height + 108}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="40" font-weight="700" fill="${titleColor}">${escapeXml(cleanCaption)}</text>
  <text x="${frameW / 2}" y="${padTop + info.height + 158}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" letter-spacing="2" fill="${subColor}">${escapeXml(dateLabel.toUpperCase())}</text>
</svg>`

    const buffer = await sharp(Buffer.from(svg))
        .composite([{ input: photoBuf, top: padTop, left: padX }])
        .jpeg({ quality: 94, chromaSubsampling: '4:4:4' })
        .toBuffer()

    return { buffer, caption: cleanCaption }
}

/**
 * 4. Kolase / Grid Multi Foto
 */
export async function createPhotoCollage(buffers = [], { layout = 'auto' } = {}) {
    const valid = buffers.slice(0, 6)
    if (valid.length < 2) {
        throw new Error('Butuh minimal 2 foto untuk membuat kolase.')
    }

    const gap = 22
    const outer = 34
    const count = valid.length

    let cols = 2
    let rows = Math.ceil(count / 2)
    if (layout === '1x2' || layout === 'horizontal' || layout === 'samping') {
        cols = count
        rows = 1
    } else if (layout === '2x1' || layout === 'vertical' || layout === 'atasbawah') {
        cols = 1
        rows = count
    } else if (count === 2) {
        cols = 2
        rows = 1
    } else if (count === 3) {
        cols = 3
        rows = 1
    } else if (count >= 5) {
        cols = 3
        rows = 2
    }

    const cellW = cols >= 3 ? 440 : 540
    const cellH = rows === 1 && cols >= 2 ? 640 : 540
    const totalW = outer * 2 + cols * cellW + (cols - 1) * gap
    const totalH = outer * 2 + rows * cellH + (rows - 1) * gap

    const roundedMask = Buffer.from(
        `<svg width="${cellW}" height="${cellH}"><rect width="${cellW}" height="${cellH}" rx="22" fill="#fff"/></svg>`
    )

    const composites = []
    for (let idx = 0; idx < count; idx++) {
        const c = idx % cols
        const r = Math.floor(idx / cols)
        const left = outer + c * (cellW + gap)
        const top = outer + r * (cellH + gap)
        const tileBuf = await sharp(valid[idx])
            .rotate()
            .flatten({ background: '#111827' })
            .resize(cellW, cellH, { fit: 'cover', position: 'centre' })
            .composite([{ input: roundedMask, blend: 'dest-in' }])
            .png()
            .toBuffer()
        composites.push({ input: tileBuf, top, left })
    }

    const bgSvg = `<svg width="${totalW}" height="${totalH}" xmlns="http://www.w3.org/2000/svg"><rect width="${totalW}" height="${totalH}" fill="#14181E"/></svg>`
    const outBuf = await sharp(Buffer.from(bgSvg))
        .composite(composites)
        .jpeg({ quality: 94, chromaSubsampling: '4:4:4' })
        .toBuffer()

    return { buffer: outBuf, count, cols, rows, width: totalW, height: totalH }
}

/**
 * 5. Crop / Rasio / Bulat
 */
export async function cropPhoto(inputBuffer, ratioArg = '1:1') {
    const clean = String(ratioArg || '1:1').toLowerCase().trim()
    const meta = await sharp(inputBuffer).rotate().metadata()
    const w = Math.max(1, meta.width || 800)
    const h = Math.max(1, meta.height || 800)

    if (['bulat', 'circle', 'lingkaran', 'avatar', 'pp'].includes(clean)) {
        const size = Math.min(1024, Math.max(320, Math.min(w, h)))
        const mask = Buffer.from(`<svg width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#fff"/></svg>`)
        const outBuf = await sharp(inputBuffer)
            .rotate()
            .resize(size, size, { fit: 'cover', position: 'centre' })
            .ensureAlpha()
            .composite([{ input: mask, blend: 'dest-in' }])
            .png()
            .toBuffer()
        return { buffer: outBuf, isPng: true, label: 'Bulat Transparan (PNG)', width: size, height: size }
    }

    const ratioMap = {
        '1:1': [1, 1], square: [1, 1], kotak: [1, 1],
        '4:5': [4, 5], ig: [4, 5], portrait: [4, 5],
        '3:4': [3, 4],
        '4:3': [4, 3],
        '16:9': [16, 9], wide: [16, 9], landscape: [16, 9], yt: [16, 9],
        '9:16': [9, 16], story: [9, 16], reels: [9, 16], tiktok: [9, 16]
    }

    let rw = 1
    let rh = 1
    if (ratioMap[clean]) {
        [rw, rh] = ratioMap[clean]
    } else {
        const m = clean.match(/^(\d{1,2})\s*[:x/]\s*(\d{1,2})$/)
        if (m) {
            rw = Math.max(1, Number(m[1]))
            rh = Math.max(1, Number(m[2]))
        }
    }

    const targetRatio = rw / rh
    const currRatio = w / h
    let outW = w
    let outH = h
    if (currRatio > targetRatio) {
        outW = Math.max(1, Math.round(h * targetRatio))
    } else {
        outH = Math.max(1, Math.round(w / targetRatio))
    }

    const { data, info } = await sharp(inputBuffer)
        .rotate()
        .flatten({ background: '#ffffff' })
        .resize(outW, outH, { fit: 'cover', position: 'centre' })
        .jpeg({ quality: 94 })
        .toBuffer({ resolveWithObject: true })

    return { buffer: data, isPng: false, label: `Rasio ${rw}:${rh}`, width: info.width, height: info.height }
}

/**
 * 6. Rotate / Flip / Blur / Compress / Resize / Watermark
 */
export async function rotatePhoto(inputBuffer, angleArg = '90') {
    const clean = String(angleArg || '90').toLowerCase().trim()
    let angle = 90
    if (['kiri', 'left', 'ccw'].includes(clean)) angle = 270
    else if (['kanan', 'right', 'cw'].includes(clean)) angle = 90
    else if (['balik', '180'].includes(clean)) angle = 180
    else {
        const parsed = parseInt(clean, 10)
        if (Number.isFinite(parsed)) angle = ((parsed % 360) + 360) % 360
    }
    const { data, info } = await sharp(inputBuffer)
        .rotate()
        .rotate(angle)
        .jpeg({ quality: 94 })
        .toBuffer({ resolveWithObject: true })
    return { buffer: data, angle, width: info.width, height: info.height }
}

export async function flipPhoto(inputBuffer, dirArg = 'h') {
    const clean = String(dirArg || 'h').toLowerCase().trim()
    const vertical = ['v', 'vertikal', 'vertical', 'atas', 'bawah'].includes(clean)
    let p = sharp(inputBuffer).rotate()
    p = vertical ? p.flip() : p.flop()
    const { data, info } = await p.jpeg({ quality: 94 }).toBuffer({ resolveWithObject: true })
    return { buffer: data, direction: vertical ? 'Vertikal' : 'Horizontal (Mirror)', width: info.width, height: info.height }
}

export async function blurPhoto(inputBuffer, levelArg = '12') {
    const parsed = parseFloat(String(levelArg || '12').trim())
    const sigma = Number.isFinite(parsed) ? Math.max(1, Math.min(40, parsed)) : 12
    const { data, info } = await sharp(inputBuffer)
        .rotate()
        .flatten({ background: '#ffffff' })
        .blur(sigma)
        .jpeg({ quality: 92 })
        .toBuffer({ resolveWithObject: true })
    return { buffer: data, sigma, width: info.width, height: info.height }
}

export async function compressPhoto(inputBuffer, targetArg = '') {
    const origKb = Math.max(1, Math.round(inputBuffer.length / 1024))
    const targetKb = parseInt(String(targetArg || '').replace(/[^\d]/g, ''), 10)

    const meta = await sharp(inputBuffer).rotate().metadata()
    let maxDim = Math.max(meta.width || 1280, meta.height || 1280)

    if (Number.isFinite(targetKb) && targetKb >= 15 && targetKb <= 5000) {
        let bestBuf = null
        let bestDiff = Infinity
        for (const scaleLimit of [Math.min(maxDim, 1600), 1200, 900, 640]) {
            for (const q of [88, 76, 64, 52, 40, 28]) {
                const candidate = await sharp(inputBuffer)
                    .rotate()
                    .flatten({ background: '#ffffff' })
                    .resize({ width: scaleLimit, height: scaleLimit, fit: 'inside', withoutEnlargement: true })
                    .jpeg({ quality: q, mozjpeg: false })
                    .toBuffer()
                const kb = candidate.length / 1024
                if (kb <= targetKb) {
                    return { buffer: candidate, origKb, newKb: Math.round(kb), quality: q }
                }
                if (kb - targetKb < bestDiff) {
                    bestDiff = kb - targetKb
                    bestBuf = candidate
                }
            }
        }
        return { buffer: bestBuf, origKb, newKb: Math.round(bestBuf.length / 1024), quality: 28 }
    }

    // Default smart compression (~55–70% hemat)
    const out = await sharp(inputBuffer)
        .rotate()
        .flatten({ background: '#ffffff' })
        .resize({ width: Math.min(maxDim, 1440), height: Math.min(maxDim, 1440), fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 68, mozjpeg: false })
        .toBuffer()
    return { buffer: out, origKb, newKb: Math.round(out.length / 1024), quality: 68 }
}

export async function resizePhoto(inputBuffer, sizeArg = '') {
    const clean = String(sizeArg || '').toLowerCase().trim()
    const twoDim = clean.match(/^(\d{2,4})\s*[x*×,\s]\s*(\d{2,4})$/)
    const oneDim = clean.match(/^(\d{2,4})$/)
    if (!twoDim && !oneDim) {
        throw new Error('Format ukuran tidak valid. Contoh: `.resize 1080x1080` atau `.resize 800`')
    }
    const w = Math.max(32, Math.min(3000, Number(twoDim ? twoDim[1] : oneDim[1])))
    const h = twoDim ? Math.max(32, Math.min(3000, Number(twoDim[2]))) : null

    const { data, info } = await sharp(inputBuffer)
        .rotate()
        .flatten({ background: '#ffffff' })
        .resize(w, h, { fit: h ? 'cover' : 'inside', withoutEnlargement: false })
        .jpeg({ quality: 94 })
        .toBuffer({ resolveWithObject: true })

    return { buffer: data, width: info.width, height: info.height }
}

export async function watermarkPhoto(inputBuffer, text = 'Stevia') {
    const label = String(text || 'Stevia').trim().slice(0, 36) || 'Stevia'
    const { data: baseBuf, info } = await sharp(inputBuffer)
        .rotate()
        .flatten({ background: '#ffffff' })
        .resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true })
        .png()
        .toBuffer({ resolveWithObject: true })

    const w = info.width
    const h = info.height
    const fontSize = Math.max(20, Math.min(44, Math.round(w * 0.036)))
    const padX = Math.max(20, Math.round(w * 0.03))
    const padY = Math.max(20, Math.round(h * 0.03))
    const boxW = Math.min(w - padX * 2, Math.round(label.length * fontSize * 0.62 + 44))
    const boxH = Math.round(fontSize * 1.85)
    const boxX = w - padX - boxW
    const boxY = h - padY - boxH

    const svg = `
<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
  <g transform="translate(${w / 2}, ${h / 2}) rotate(-26)">
    <text x="0" y="0" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="${Math.round(fontSize * 1.45)}" font-weight="700" fill="#FFFFFF" fill-opacity="0.18">${escapeXml(label)}</text>
  </g>
  <rect x="${boxX}" y="${boxY}" width="${boxW}" height="${boxH}" rx="${Math.round(boxH / 2)}" fill="#0F172A" fill-opacity="0.62"/>
  <text x="${boxX + boxW / 2}" y="${boxY + boxH * 0.64}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="${fontSize}" font-weight="700" fill="#F8FAFC" fill-opacity="0.92">${escapeXml(label)}</text>
</svg>`

    const outBuf = await sharp(baseBuf)
        .composite([{ input: Buffer.from(svg) }])
        .jpeg({ quality: 94 })
        .toBuffer()
    return { buffer: outBuf, label }
}

/**
 * 7. Hapus Background Lokal (Flood-Fill dari tepi foto untuk latar solid/bersih)
 */
export async function removeBackgroundSimple(inputBuffer) {
    const { data: raw, info } = await sharp(inputBuffer)
        .rotate()
        .resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true })

    const w = info.width
    const h = info.height
    const visited = new Uint8Array(w * h)
    const bgMask = new Uint8Array(w * h)

    // Ambil sampel warna tepi (4 sudut & tengah sisi)
    const sampleCoords = [
        [2, 2], [w - 3, 2], [2, h - 3], [w - 3, h - 3],
        [Math.floor(w / 2), 2], [Math.floor(w / 2), h - 3],
        [2, Math.floor(h / 2)], [w - 3, Math.floor(h / 2)]
    ].filter(([x, y]) => x >= 0 && x < w && y >= 0 && y < h)

    const samples = sampleCoords.map(([x, y]) => {
        const idx = (y * w + x) * 4
        return [raw[idx], raw[idx + 1], raw[idx + 2]]
    })

    const colorDistToSamples = (r, g, b) => {
        let minD = 999999
        for (const [sr, sg, sb] of samples) {
            const dr = r - sr
            const dg = g - sg
            const db = b - sb
            const d = Math.sqrt(dr * dr + dg * dg + db * db)
            if (d < minD) minD = d
        }
        return minD
    }

    const THRESHOLD = 52
    const queue = new Int32Array(w * h)
    let head = 0
    let tail = 0

    const pushSeed = (x, y) => {
        const p = y * w + x
        if (visited[p]) return
        const idx = p * 4
        if (colorDistToSamples(raw[idx], raw[idx + 1], raw[idx + 2]) <= THRESHOLD + 10) {
            visited[p] = 1
            queue[tail++] = p
        }
    }

    for (let x = 0; x < w; x++) {
        pushSeed(x, 0)
        pushSeed(x, h - 1)
    }
    for (let y = 1; y < h - 1; y++) {
        pushSeed(0, y)
        pushSeed(w - 1, y)
    }

    while (head < tail) {
        const p = queue[head++]
        bgMask[p] = 1
        const px = p % w
        const py = (p - px) / w
        const neighbors = []
        if (px > 0) neighbors.push(p - 1)
        if (px < w - 1) neighbors.push(p + 1)
        if (py > 0) neighbors.push(p - w)
        if (py < h - 1) neighbors.push(p + w)

        const baseIdx = p * 4
        const br = raw[baseIdx]
        const bg = raw[baseIdx + 1]
        const bb = raw[baseIdx + 2]

        for (const np of neighbors) {
            if (visited[np]) continue
            const ni = np * 4
            const nr = raw[ni]
            const ng = raw[ni + 1]
            const nb = raw[ni + 2]
            const localDiff = Math.abs(nr - br) + Math.abs(ng - bg) + Math.abs(nb - bb)
            const globalDiff = colorDistToSamples(nr, ng, nb)
            if (localDiff <= 38 && globalDiff <= THRESHOLD + 16) {
                visited[np] = 1
                queue[tail++] = np
            }
        }
    }

    let removedCount = 0
    for (let p = 0; p < w * h; p++) {
        if (bgMask[p]) {
            raw[p * 4 + 3] = 0
            removedCount++
        }
    }

    // Soft feathering tepat di perbatasan objek & background
    for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
            const p = y * w + x
            if (bgMask[p]) continue
            const adjBg = bgMask[p - 1] + bgMask[p + 1] + bgMask[p - w] + bgMask[p + w]
            if (adjBg > 0) {
                const idx = p * 4
                const d = colorDistToSamples(raw[idx], raw[idx + 1], raw[idx + 2])
                if (d < THRESHOLD + 28) {
                    raw[idx + 3] = Math.round(raw[idx + 3] * Math.max(0.25, 1 - adjBg * 0.2))
                }
            }
        }
    }

    const outBuf = await sharp(raw, { raw: { width: w, height: h, channels: 4 } })
        .png({ compressionLevel: 8 })
        .toBuffer()

    return {
        buffer: outBuf,
        removedPercent: Math.round((removedCount / (w * h)) * 100),
        width: w,
        height: h
    }
}

/**
 * 8. Info Foto & Kartu Palet Warna Dominan (PNG)
 */
function gcd(a, b) {
    return b === 0 ? a : gcd(b, a % b)
}

export async function analyzePhotoInfoCard(inputBuffer) {
    const meta = await sharp(inputBuffer).rotate().metadata()
    const origW = meta.width || 0
    const origH = meta.height || 0
    const sizeKb = Math.round(inputBuffer.length / 1024)
    const sizeLabel = sizeKb >= 1024 ? `${(sizeKb / 1024).toFixed(2)} MB` : `${sizeKb} KB`
    const mp = ((origW * origH) / 1_000_000).toFixed(2)
    const div = origW && origH ? gcd(origW, origH) : 1
    const ratioStr = origW && origH ? `${Math.round(origW / div)}:${Math.round(origH / div)}` : '-'

    // Ekstrak 5 warna dominan dari thumbnail 96x96
    const { data: thumb } = await sharp(inputBuffer)
        .rotate()
        .flatten({ background: '#111827' })
        .resize(96, 96, { fit: 'cover' })
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true })

    const buckets = new Map()
    for (let i = 0; i < thumb.length; i += 3) {
        const r = thumb[i]
        const g = thumb[i + 1]
        const b = thumb[i + 2]
        const qr = Math.floor(r / 32)
        const qg = Math.floor(g / 32)
        const qb = Math.floor(b / 32)
        const key = `${qr}-${qg}-${qb}`
        const entry = buckets.get(key) || { count: 0, r: 0, g: 0, b: 0 }
        entry.count++
        entry.r += r
        entry.g += g
        entry.b += b
        buckets.set(key, entry)
    }

    const sortedBuckets = Array.from(buckets.values())
        .sort((a, b) => b.count - a.count)
        .map(b => ({
            r: Math.round(b.r / b.count),
            g: Math.round(b.g / b.count),
            b: Math.round(b.b / b.count)
        }))

    const palette = []
    for (const c of sortedBuckets) {
        const farEnough = palette.every(p => Math.hypot(p.r - c.r, p.g - c.g, p.b - c.b) > 46)
        if (farEnough || palette.length === 0) {
            const hex = `#${[c.r, c.g, c.b].map(v => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`
            palette.push({ ...c, hex })
        }
        if (palette.length >= 5) break
    }
    while (palette.length < 5) {
        palette.push({ r: 30, g: 41, b: 59, hex: '#1E293B' })
    }

    const previewImg = await sharp(inputBuffer)
        .rotate()
        .flatten({ background: '#111827' })
        .resize(400, 400, { fit: 'cover' })
        .composite([{ input: Buffer.from('<svg width="400" height="400"><rect width="400" height="400" rx="24" fill="#fff"/></svg>'), blend: 'dest-in' }])
        .png()
        .toBuffer()

    const swatchesSvg = palette.map((c, idx) => {
        const x = 480 + idx * 116
        return `
  <rect x="${x}" y="310" width="98" height="110" rx="18" fill="${c.hex}" stroke="#334155" stroke-width="1.5"/>
  <text x="${x + 49}" y="446" text-anchor="middle" font-family="DejaVu Sans Mono, monospace" font-size="16" font-weight="700" fill="#E2E8F0">${c.hex}</text>`
    }).join('')

    const cardSvg = `
<svg width="1100" height="510" xmlns="http://www.w3.org/2000/svg">
  <rect width="1100" height="510" rx="34" fill="#11161C"/>
  <rect x="20" y="20" width="1060" height="470" rx="26" fill="#182028" stroke="#27323F" stroke-width="2"/>
  <text x="480" y="88" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="700" letter-spacing="2" fill="#5EEAD4">INFO FOTO &amp; PALET WARNA</text>
  <text x="480" y="148" font-family="DejaVu Sans, Arial, sans-serif" font-size="40" font-weight="700" fill="#F8FAFC">${origW} × ${origH} px</text>
  <text x="480" y="196" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" fill="#CBD5E1">Format: ${(meta.format || 'jpeg').toUpperCase()}  ·  Ukuran: ${sizeLabel}</text>
  <text x="480" y="234" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" fill="#94A3B8">Rasio: ${ratioStr}  ·  ${mp} Megapiksel</text>
  <text x="480" y="288" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" font-weight="700" letter-spacing="1.5" fill="#94A3B8">WARNA DOMINAN</text>
  ${swatchesSvg}
</svg>`

    const cardBuf = await sharp(Buffer.from(svgFix(cardSvg)))
        .composite([{ input: previewImg, top: 55, left: 48 }])
        .png({ compressionLevel: 8 })
        .toBuffer()

    return {
        buffer: cardBuf,
        width: origW,
        height: origH,
        sizeLabel,
        format: (meta.format || 'jpeg').toUpperCase(),
        ratioStr,
        mp,
        palette: palette.map(p => p.hex)
    }
}

function svgFix(s) {
    return s
}
