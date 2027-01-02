import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import sharp from 'sharp'
import * as ort from 'onnxruntime-node'
import { downloadMediaMessage, extractMessageContent } from '@whiskeysockets/baileys'
import { Sticker } from 'wa-sticker-formatter'
import { collectPhotoSourcesForPdf, clearConsumedPdfPhotos } from './steviaImgToPdf.js'
import { askLocalAI } from './localAI.js'

const execFileAsync = promisify(execFile)

const MAX_OUTPUT_EDGE = 2560
const STYLE_MAX_EDGE = 1120
const MODEL_CACHE_DIR = path.resolve('./models/ai')

const ONNX_MODELS = {
    esr4v3: {
        filename: 'realesr-general-x4v3-dynfix.onnx',
        urls: [
            'https://huggingface.co/Samo629/real-esrgan-onnx/resolve/main/realesr-general-x4v3-dynfix.onnx'
        ]
    },
    rmbg14: {
        filename: 'rmbg-1.4-quantized.onnx',
        urls: [
            'https://huggingface.co/briaai/RMBG-1.4/resolve/main/onnx/model_quantized.onnx'
        ]
    }
}

const sessionCache = new Map()
const downloadInFlight = new Map()

export const PHOTO_STYLE_DEFINITIONS = [
    { key: 'anime', aliases: ['toanime', 'animefoto', 'jadianime', 'jp', '2d'], label: 'Anime Jepang AI', desc: 'Ilustrasi wajah, mata & rambut gaya anime Jepang jernih' },
    { key: '3d', aliases: ['to3d', 'pixar', 'disney', 'animasi3d', 'cartoon3d'], label: '3D Pixar / Disney AI', desc: 'Karakter animasi 3D bermata berkilau & shading halus ala Pixar/Disney' },
    { key: 'manhwa', aliases: ['tomanhwa', 'webtoon', 'handdrawn', 'ilustrasi'], label: 'Manhwa / Webtoon AI', desc: 'Ilustrasi wajah hand-drawn halus bergaya komik Korea / Webtoon' },
    { key: 'kartun', aliases: ['tokartun', 'cartoon', 'comic', 'komik', 'popart', 'artstyle', 'jadikartun'], label: 'Komik / Pop-Art AI', desc: 'Garis tinta tebal tegas & warna berani bergaya komik ilustrasi' },
    { key: 'ghibli', aliases: ['toghibli', 'hayao', 'pastel', 'dreamy'], label: 'Anime Ghibli AI', desc: 'Anime hangat keemasan bernuansa lukis klasik Studio Ghibli' },
    { key: 'shinkai', aliases: ['toshinkai', 'makoto', 'anime2'], label: 'Anime Shinkai AI', desc: 'Nuansa senja sinematik biru-hangat kontras ala Makoto Shinkai' },
    { key: 'sketsa', aliases: ['sketch', 'manga', 'pensil', 'pencil', 'tosketch'], label: 'Sketsa Pensil Manga AI', desc: 'Gambar tangan pensil grafit halus di atas kertas putih bersih' },
    { key: 'watercolor', aliases: ['lukisan', 'catair', 'painting', 'oil'], label: 'Lukisan Cat Air', desc: 'Sapuan kuas lembut + tekstur kanvas artistik' },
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

async function ensureOnnxModelPath(modelKey) {
    const spec = ONNX_MODELS[modelKey]
    if (!spec) throw new Error(`Model ONNX tidak dikenal: ${modelKey}`)

    fs.mkdirSync(MODEL_CACHE_DIR, { recursive: true })
    const targetPath = path.join(MODEL_CACHE_DIR, spec.filename)
    if (fs.existsSync(targetPath)) {
        const stat = fs.statSync(targetPath)
        if (stat.size > 100_000) return targetPath
    }

    if (downloadInFlight.has(modelKey)) {
        return downloadInFlight.get(modelKey)
    }

    const promise = (async () => {
        let lastErr = null
        for (const url of spec.urls) {
            try {
                const res = await fetch(url, { signal: AbortSignal.timeout(45_000) })
                if (!res.ok) throw new Error(`HTTP ${res.status}`)
                const buf = Buffer.from(await res.arrayBuffer())
                if (buf.length < 100_000) throw new Error('Ukuran file model tidak valid')
                const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`
                fs.writeFileSync(tmpPath, buf)
                fs.renameSync(tmpPath, targetPath)
                return targetPath
            } catch (err) {
                lastErr = err
            }
        }
        throw lastErr || new Error(`Gagal mengunduh model ${modelKey}`)
    })().finally(() => {
        downloadInFlight.delete(modelKey)
    })

    downloadInFlight.set(modelKey, promise)
    return promise
}

async function getOnnxSession(modelKey) {
    if (sessionCache.has(modelKey)) return sessionCache.get(modelKey)
    const modelPath = await ensureOnnxModelPath(modelKey)
    const session = await ort.InferenceSession.create(modelPath, {
        executionProviders: ['cpu'],
        graphOptimizationLevel: 'all'
    })
    sessionCache.set(modelKey, session)
    return session
}

/**
 * Jalankan Real-ESRGAN x4v3 secara lokal dengan tiled inference agar hemat RAM & bebas noise/burik
 */
async function runRealEsrgan4xRgb(rawRgb, width, height, { tileSize = 320, pad = 16 } = {}) {
    const sess = await getOnnxSession('esr4v3')
    const scale = 4
    const outW = width * scale
    const outH = height * scale
    const out = Buffer.alloc(outW * outH * 3)
    const inName = sess.inputNames[0]
    const outName = sess.outputNames[0]

    for (let y0 = 0; y0 < height; y0 += tileSize) {
        for (let x0 = 0; x0 < width; x0 += tileSize) {
            const x1 = Math.min(width, x0 + tileSize)
            const y1 = Math.min(height, y0 + tileSize)
            const ix0 = Math.max(0, x0 - pad)
            const iy0 = Math.max(0, y0 - pad)
            const ix1 = Math.min(width, x1 + pad)
            const iy1 = Math.min(height, y1 + pad)
            const tw = ix1 - ix0
            const th = iy1 - iy0
            const hw = tw * th

            const inp = new Float32Array(hw * 3)
            for (let ty = 0; ty < th; ty++) {
                const srcRow = (iy0 + ty) * width
                const dstRow = ty * tw
                for (let tx = 0; tx < tw; tx++) {
                    const si = (srcRow + ix0 + tx) * 3
                    const di = dstRow + tx
                    inp[di] = rawRgb[si] / 255
                    inp[hw + di] = rawRgb[si + 1] / 255
                    inp[hw * 2 + di] = rawRgb[si + 2] / 255
                }
            }

            const result = await sess.run({ [inName]: new ort.Tensor('float32', inp, [1, 3, th, tw]) })
            const od = result[outName].data
            const otw = tw * scale
            const oth = th * scale
            const ohw = otw * oth

            const cropX = (x0 - ix0) * scale
            const cropY = (y0 - iy0) * scale
            const validW = (x1 - x0) * scale
            const validH = (y1 - y0) * scale
            const dstX0 = x0 * scale
            const dstY0 = y0 * scale

            for (let vy = 0; vy < validH; vy++) {
                const sRow = (cropY + vy) * otw + cropX
                const dRow = (dstY0 + vy) * outW + dstX0
                for (let vx = 0; vx < validW; vx++) {
                    const si = sRow + vx
                    const di = (dRow + vx) * 3
                    out[di] = clampByte(od[si] * 255)
                    out[di + 1] = clampByte(od[ohw + si] * 255)
                    out[di + 2] = clampByte(od[ohw * 2 + si] * 255)
                }
            }
        }
    }

    return { data: out, width: outW, height: outH }
}

/**
 * Helper panggil Gradio Space (mendukung optional HF_TOKEN gratis untuk kuota ZeroGPU tinggi)
 */
async function callGradioSpace(baseUrl, endpoint, inputBuffer, buildDataArgs, { uploadPrefix = '/gradio_api', timeoutMs = 25_000, outputIndex = 0, headers = {} } = {}) {
    const cleanBase = baseUrl.replace(/\/+$/, '')
    const fd = new FormData()
    fd.append('files', new Blob([inputBuffer], { type: 'image/jpeg' }), 'photo.jpg')

    const upUrl = `${cleanBase}${uploadPrefix}/upload`
    const upRes = await fetch(upUrl, { method: 'POST', headers, body: fd, signal: AbortSignal.timeout(15_000) })
    if (!upRes.ok) throw new Error(`Upload HTTP ${upRes.status}`)
    const uploaded = await upRes.json()
    const filePath = Array.isArray(uploaded) ? uploaded[0] : null
    if (!filePath) throw new Error('Upload path kosong')

    const fileObj = {
        path: filePath,
        url: `${cleanBase}${uploadPrefix}/file=${filePath}`,
        orig_name: 'photo.jpg',
        mime_type: 'image/jpeg',
        meta: { _type: 'gradio.FileData' }
    }

    const callUrl = `${cleanBase}${uploadPrefix}/call/${endpoint.replace(/^\/+/, '')}`
    const callRes = await fetch(callUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ data: buildDataArgs(filePath, cleanBase, fileObj) }),
        signal: AbortSignal.timeout(15_000)
    })
    if (!callRes.ok) throw new Error(`Call HTTP ${callRes.status}`)
    const callJson = await callRes.json()
    if (!callJson?.event_id) throw new Error('Event ID tidak diterima')

    const sseRes = await fetch(`${callUrl}/${callJson.event_id}`, { headers, signal: AbortSignal.timeout(timeoutMs) })
    const sseText = await sseRes.text()
    const completeMatch = sseText.match(/event:\s*complete\s*\ndata:\s*(.+)/)
    if (!completeMatch) {
        const errMatch = sseText.match(/event:\s*error\s*\ndata:\s*(.+)/)
        throw new Error(errMatch ? errMatch[1] : 'Proses AI upstream gagal')
    }

    const payload = JSON.parse(completeMatch[1])
    let imgObj = Array.isArray(payload) ? (payload[outputIndex] ?? payload[0]) : payload
    if (Array.isArray(imgObj)) imgObj = imgObj[0]?.image || imgObj[0]
    const outPath = imgObj?.path || ''
    const candidates = [
        imgObj?.url,
        outPath ? `${cleanBase}/gradio_api/file=${outPath}` : null,
        outPath ? `${cleanBase}/file=${outPath}` : null
    ].filter(Boolean)

    for (const candidateUrl of candidates) {
        try {
            const dl = await fetch(candidateUrl, { headers, signal: AbortSignal.timeout(15_000) })
            const ctype = dl.headers.get('content-type') || ''
            if (dl.ok && /^image\//i.test(ctype)) {
                return Buffer.from(await dl.arrayBuffer())
            }
        } catch {}
    }

    throw new Error('File gambar hasil AI tidak valid')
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
 * 1. HD / HDR / Upscale AI (Real-ESRGAN Neural Super-Resolution - Jernih Tanpa Burik/Noise)
 */
export async function enhancePhotoHd(inputBuffer, { mode = 'hd', requestedScale = null } = {}) {
    const normMeta = await sharp(inputBuffer).rotate().flatten({ background: '#ffffff' }).metadata()
    const origW = Math.max(1, normMeta.width || 512)
    const origH = Math.max(1, normMeta.height || 512)
    const longest = Math.max(origW, origH)

    let scale = requestedScale && Number.isFinite(requestedScale) ? Math.max(1, Math.min(4, requestedScale)) : null
    if (!scale) {
        if (longest < 520) scale = 4
        else if (longest < 1400) scale = 2
        else scale = 1.5
    }

    let targetW = Math.round(origW * scale)
    let targetH = Math.round(origH * scale)
    if (Math.max(targetW, targetH) > MAX_OUTPUT_EDGE) {
        const capRatio = MAX_OUTPUT_EDGE / Math.max(targetW, targetH)
        targetW = Math.round(targetW * capRatio)
        targetH = Math.round(targetH * capRatio)
    }

    const isHdr = mode === 'hdr' || mode === 'ultra'
    const isSoft = mode === 'halus' || mode === 'smooth'

    let srBuffer = null
    let engineUsed = 'Real-ESRGAN AI'

    // A. Coba Real-ESRGAN Face Restoration upstream untuk foto portrait/sedang (< 1400px) jika bukan mode 3x/4x paksa
    if (longest >= 320 && longest <= 1400 && (!requestedScale || requestedScale <= 2)) {
        try {
            const preJpg = await sharp(inputBuffer)
                .rotate()
                .flatten({ background: '#ffffff' })
                .jpeg({ quality: 94, chromaSubsampling: '4:4:4' })
                .toBuffer()
            const remoteBuf = await callGradioSpace(
                'https://anthienlong-face-real-esrgan.hf.space',
                'predict',
                preJpg,
                filePath => [{ path: filePath, meta: { _type: 'gradio.FileData' } }, '2x'],
                { uploadPrefix: '/gradio_api', timeoutMs: 16_000 }
            )
            srBuffer = remoteBuf
            engineUsed = 'Face + Real-ESRGAN AI'
        } catch {}
    }

    // B. Neural Super-Resolution Lokal (Real-ESRGAN x4v3 ONNX — nol kuota, nol burik/noise!)
    if (!srBuffer) {
        try {
            const inferCap = 900
            let inferPrep = sharp(inputBuffer).rotate().flatten({ background: '#ffffff' })
            if (longest > inferCap) {
                inferPrep = inferPrep.resize({ width: inferCap, height: inferCap, fit: 'inside' })
            }
            const { data: rawRgb, info: inInfo } = await inferPrep
                .removeAlpha()
                .raw()
                .toBuffer({ resolveWithObject: true })

            const srRes = await runRealEsrgan4xRgb(rawRgb, inInfo.width, inInfo.height, {
                tileSize: 320,
                pad: 16
            })
            srBuffer = await sharp(srRes.data, { raw: { width: srRes.width, height: srRes.height, channels: 3 } })
                .png()
                .toBuffer()
            engineUsed = 'Real-ESRGAN x4v3 AI'
        } catch {
            srBuffer = null
        }
    }

    // C. Finalisasi resolusi & tone bersih (DILARANG pakai CLAHE agresif / sharpen tinggi agar tidak burik!)
    let pipeline = srBuffer
        ? sharp(srBuffer)
        : sharp(inputBuffer)
            .rotate()
            .flatten({ background: '#ffffff' })
            .median(3)
            .blur(0.4)

    pipeline = pipeline.resize(targetW, targetH, {
        kernel: sharp.kernel.lanczos3,
        withoutEnlargement: false
    })

    if (isHdr) {
        // HDR tone bersih: kontras & vibransi sinematik tanpa mengangkat bintik noise
        pipeline = pipeline
            .linear(1.04, -5)
            .modulate({ brightness: 1.02, saturation: 1.12 })
    } else if (!srBuffer && !isSoft) {
        pipeline = pipeline.sharpen({ sigma: 0.65, m1: 0.25, m2: 0.9 })
    }

    const { data, info } = await pipeline
        .jpeg({ quality: 96, chromaSubsampling: '4:4:4', mozjpeg: false })
        .toBuffer({ resolveWithObject: true })

    return {
        buffer: data,
        origW,
        origH,
        newW: info.width,
        newH: info.height,
        modeLabel: isHdr ? `HDR Jernih (${engineUsed})` : `HD Super-Resolution (${engineUsed})`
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

function quantizeChannelSmooth(val, levels, softness = 0.72) {
    const step = 255 / Math.max(1, levels - 1)
    const snapped = Math.round(val / step) * step
    return val * softness + snapped * (1 - softness)
}

/**
 * Prompt redraw generatif terkalibrasi sesuai contoh referensi Ghibli, Manhwa, dan Anime Jepang
 */
const GENERATIVE_STYLE_PROMPTS = {
    ghibli: 'Redraw this photo completely as an authentic Studio Ghibli hand-drawn 2D anime movie frame. Use crisp clean dark-brown ink outlines, flat soft cel shading, simple expressive rounded anime eyes with clean whites, warm nostalgic sunlit pastel palette, and hand-painted watercolor background. Cleanly redraw glasses, hands, hair, and clothing in flat 2D anime art style. No photographic texture, no blur, no 3D shading.',
    manhwa: 'Redraw this photo completely in sleek modern Korean manhwa / webtoon digital illustration style. Use ultra-crisp fine black ink lineart, smooth fair porcelain skin with delicate soft pink blush and glossy coral-pink lips, slender expressive eyes with neat eyelashes, silky strand-detailed hair with crisp white shine highlights, and soft clean pastel background. Cleanly redraw glasses, hands, phone, and outfit in crisp 2D webtoon art style. No photographic texture, no blur.',
    anime: 'Redraw this photo completely as a cute modern Japanese 2D anime character illustration. Use clean crisp thin dark ink outlines, neat flat cel shading with soft warm shadow edges, large sparkling detailed round anime eyes with bright white catchlights, simplified tidy hair clumps, subtle soft cheek blush, and clean minimalist pastel background. Cleanly redraw glasses, hands, phone, and outfit in pure 2D anime art style. No photographic texture, no oil paint smudge.',
    shinkai: 'Redraw this photo completely in Makoto Shinkai theatrical 2D anime movie style. Clean crisp anime ink lineart, vibrant dramatic golden-hour rim light with cool azure blue shadows, expressive sparkling anime eyes, luminous detailed skies or background lighting, preserving the person, pose, glasses, and outfit cleanly.',
    '3d': 'Redraw this photo completely as a polished 3D Pixar / Disney animated movie character. Big expressive glossy 3D eyes, smooth sculpted facial features, soft studio rim lighting, clean stylized hair strands, preserving exact pose, glasses, and clothing.',
    kartun: 'Redraw this photo completely in vibrant modern 2D comic book / graphic cartoon illustration style. Bold clean black ink outlines, crisp flat cel shading, lively saturated colors, expressive cartoon features, keeping exact pose and outfit cleanly.',
    sketsa: 'Redraw this photo completely as a crisp hand-drawn Japanese manga black-and-white graphite pencil and fine ink illustration on clean white paper, delicate hatching shadows, sharp expressive eyes and hair lineart, preserving exact likeness and outfit.'
}

function getHfTokenList() {
    const rawList = [
        String(process.env.HF_TOKEN || '').trim(),
        ...String(process.env.HF_TOKENS || '').split(/[\s,;]+/).map(s => s.trim())
    ].filter(Boolean)
    return [...new Set(rawList)]
}

async function runFluxKontextRedraw(inputBuffer, style) {
    const prompt = GENERATIVE_STYLE_PROMPTS[style]
    if (!prompt) return null

    const tokens = getHfTokenList()
    const tokenSlots = tokens.length ? tokens : ['']

    const meta = await sharp(inputBuffer).rotate().flatten({ background: '#ffffff' }).metadata()
    const origW = Math.max(1, meta.width || 768)
    const origH = Math.max(1, meta.height || 768)
    const aspect = origW / origH
    const genEdge = 768
    let genW = aspect >= 1 ? genEdge : Math.round(genEdge * aspect)
    let genH = aspect >= 1 ? Math.round(genEdge / aspect) : genEdge
    genW = Math.max(512, Math.min(1024, Math.round(genW / 32) * 32))
    genH = Math.max(512, Math.min(1024, Math.round(genH / 32) * 32))

    const uploadJpg = await sharp(inputBuffer)
        .rotate()
        .flatten({ background: '#ffffff' })
        .resize(genW, genH, { fit: 'inside', withoutEnlargement: false })
        .jpeg({ quality: 92, chromaSubsampling: '4:4:4' })
        .toBuffer()

    const timeoutMs = 75_000
    let lastErr = null

    for (let ti = 0; ti < tokenSlots.length; ti++) {
        const token = tokenSlots[ti]
        const headers = token ? { Authorization: `Bearer ${token}` } : {}
        const attempts = [
            {
                label: 'FLUX.1-Kontext AI',
                run: () => callGradioSpace(
                    'https://black-forest-labs-flux-1-kontext-dev.hf.space',
                    '/infer',
                    uploadJpg,
                    (_p, _b, fileObj) => [
                        fileObj,
                        prompt,
                        0,
                        true,
                        2.5,
                        16
                    ],
                    { uploadPrefix: '/gradio_api', timeoutMs, headers }
                )
            },
            {
                label: 'NAG FLUX.1-Kontext AI',
                delayMs: 800,
                run: () => callGradioSpace(
                    'https://chendy-nag-flux-1-kontext-dev.hf.space',
                    '/sample',
                    uploadJpg,
                    (_p, _b, fileObj) => [
                        fileObj,
                        prompt,
                        'blurry, photographic texture, ugly, deformed, bad anatomy, smudge, watermark',
                        2.5,
                        '',
                        4.0,
                        genW,
                        genH,
                        16,
                        0,
                        true,
                        false
                    ],
                    { uploadPrefix: '/gradio_api', timeoutMs, headers }
                )
            },
            {
                label: 'Qwen-Image-Edit AI (4-step)',
                delayMs: 500,
                run: () => callGradioSpace(
                    'https://multimodalart-qwen-image-edit-fast.hf.space',
                    '/infer',
                    uploadJpg,
                    (_p, _b, fileObj) => [
                        fileObj,
                        prompt,
                        0,
                        true,
                        1.0,
                        4,
                        false
                    ],
                    { uploadPrefix: '/gradio_api', timeoutMs, headers }
                )
            }
        ]

        for (const attempt of attempts) {
            try {
                if (attempt.delayMs) {
                    await new Promise(resolve => setTimeout(resolve, attempt.delayMs))
                }
                const rawOut = await attempt.run()
                const crispBuf = await sharp(rawOut)
                    .jpeg({ quality: 96, chromaSubsampling: '4:4:4', mozjpeg: false })
                    .toBuffer()
                return { buffer: crispBuf, engine: attempt.label }
            } catch (err) {
                lastErr = err
                console.warn(`[PhotoStudio] ${attempt.label} (${style}, hfToken=${Boolean(token)}, slot=${ti + 1}/${tokenSlots.length}) gagal:`, err?.message)
            }
        }
    }

    throw new Error(
        tokens.length
            ? 'Kuota ZeroGPU Hugging Face untuk token saat ini sedang habis atau server sibuk. Tunggu reset kuota atau tambah token cadangan di HF_TOKENS.'
            : 'Server FLUX.1-Kontext AI sedang sibuk atau batas permintaan sementara tercapai. Tunggu beberapa detik lalu coba kirim ulang ya.'
    )
}

const LOCAL_SD_NEGATIVE_DEFAULT = 'lowres, bad anatomy, bad hands, extra fingers, deformed face, ugly, blurry, photographic texture, photo, realistic skin pores, 3d render, watermark, signature, text, cropped, out of frame, jpeg artifacts, muddy colors'

const LOCAL_SD_STYLES = {
    anime: {
        checkpoint: 'meinamix_v11.safetensors',
        clipSkip: 2,
        strength: 0.62,
        cfgScale: 1.8,
        steps: 6,
        prompt: 'masterpiece, best quality, 2d japanese anime illustration, clean crisp thin dark ink lineart, cel shading, expressive sparkling anime eyes, tidy hair strands, soft pastel background, redraw glasses hands and outfit cleanly in pure anime style',
        negative: LOCAL_SD_NEGATIVE_DEFAULT
    },
    manhwa: {
        checkpoint: 'meinamix_v11.safetensors',
        clipSkip: 2,
        strength: 0.60,
        cfgScale: 1.8,
        steps: 6,
        prompt: 'masterpiece, best quality, korean manhwa webtoon digital illustration, ultra crisp fine black lineart, smooth fair porcelain skin, soft pink blush, glossy coral lips, slender expressive eyes with eyelashes, silky hair with white shine highlights, clean pastel background',
        negative: LOCAL_SD_NEGATIVE_DEFAULT
    },
    shinkai: {
        checkpoint: 'meinamix_v11.safetensors',
        clipSkip: 2,
        strength: 0.62,
        cfgScale: 1.8,
        steps: 6,
        prompt: 'masterpiece, best quality, makoto shinkai theatrical anime movie style, crisp anime ink lineart, dramatic golden hour rim light, cool azure blue shadows, sparkling expressive anime eyes, luminous detailed sky lighting, high detail background',
        negative: LOCAL_SD_NEGATIVE_DEFAULT
    },
    sketsa: {
        checkpoint: 'meinamix_v11.safetensors',
        clipSkip: 2,
        strength: 0.64,
        cfgScale: 1.9,
        steps: 6,
        grayscale: true,
        prompt: 'masterpiece, best quality, monochrome japanese manga lineart drawing, crisp black ink and graphite pencil sketch on clean white paper, delicate hatching shadows, expressive anime eyes, detailed hair lineart, no color, clean white background',
        negative: 'color, colorful, painted, photo, photographic, realistic, blurry, dark muddy background, watermark, text, deformed, bad anatomy'
    },
    ghibli: {
        checkpoint: 'ghibli_diffusion_v1.ckpt',
        clipSkip: 1,
        strength: 0.62,
        cfgScale: 1.8,
        steps: 6,
        prompt: 'ghibli style, studio ghibli hand-drawn 2d anime movie frame, crisp clean dark brown ink outlines, flat soft cel shading, simple expressive rounded anime eyes, warm sunlit nostalgic pastel palette, hand-painted watercolor background, redraw glasses and outfit cleanly',
        negative: LOCAL_SD_NEGATIVE_DEFAULT
    },
    '3d': {
        checkpoint: 'dreamshaper_8.safetensors',
        clipSkip: 2,
        strength: 0.60,
        cfgScale: 1.8,
        steps: 6,
        prompt: 'masterpiece, best quality, 3d pixar disney animated movie character, big expressive glossy eyes, smooth sculpted facial features, soft studio rim lighting, clean stylized hair strands, vibrant colors, charming animated portrait',
        negative: '2d, flat sketch, lowres, ugly, deformed, bad anatomy, bad hands, photographic skin pores, blurry, watermark, text'
    },
    kartun: {
        checkpoint: 'dreamshaper_8.safetensors',
        clipSkip: 2,
        strength: 0.62,
        cfgScale: 1.8,
        steps: 6,
        prompt: 'masterpiece, best quality, vibrant 2d comic book cartoon illustration, bold clean black ink outlines, crisp flat cel shading, lively saturated pop-art colors, expressive stylized character portrait, clean graphic art',
        negative: 'photo, realistic, blurry, muddy colors, lowres, deformed, bad anatomy, bad hands, watermark, text, 3d render'
    }
}

const LOCAL_SD_FALLBACK_CKPTS = ['meinamix_v11.safetensors', 'dreamshaper_8.safetensors', 'ghibli_diffusion_v1.ckpt']
let sdQueueTail = Promise.resolve()

function runWithSdQueue(taskFn) {
    const run = sdQueueTail.then(taskFn, taskFn)
    sdQueueTail = run.catch(() => {})
    return run
}

function getLocalSdModelDir() {
    return path.resolve(String(process.env.SD_MODEL_DIR || './models/sd').trim() || './models/sd')
}

function isExecutableFile(filePath) {
    try {
        if (!filePath || !fs.existsSync(filePath)) return false
        const stat = fs.statSync(filePath)
        if (!stat.isFile()) return false
        fs.accessSync(filePath, fs.constants.X_OK)
        return true
    } catch {
        return false
    }
}

function resolveLocalSdBinary() {
    const envBin = String(process.env.SD_BIN || '').trim()
    const candidates = [
        envBin ? path.resolve(envBin) : '',
        path.resolve('./tools/sd-cpp/sd-cli'),
        path.resolve('./tools/sd-cpp-src/build/bin/sd-cli'),
        path.resolve('./tools/sd-cpp/sd')
    ].filter(Boolean)

    for (const candidate of candidates) {
        if (isExecutableFile(candidate)) return candidate
    }

    const pathEnv = String(process.env.PATH || '')
    for (const dir of pathEnv.split(path.delimiter)) {
        if (!dir) continue
        for (const name of ['sd-cli', 'sd']) {
            const p = path.join(dir, name)
            if (isExecutableFile(p)) return p
        }
    }
    return null
}

function isValidModelFile(filePath, minBytes) {
    try {
        if (!fs.existsSync(filePath)) return false
        return fs.statSync(filePath).size >= minBytes
    } catch {
        return false
    }
}

function resolveLocalSdAssets(style) {
    const spec = LOCAL_SD_STYLES[style]
    if (!spec) return null

    const binPath = resolveLocalSdBinary()
    if (!binPath) return null

    const modelDir = getLocalSdModelDir()
    const ckptDir = path.join(modelDir, 'checkpoints')
    const loraDir = path.join(modelDir, 'loras')
    const lcmLoraPath = path.join(loraDir, 'lcm-lora-sdv1-5.safetensors')
    const hasLcmLora = isValidModelFile(lcmLoraPath, 20_000_000)

    const preferredCkpt = path.join(ckptDir, spec.checkpoint)
    let ckptPath = isValidModelFile(preferredCkpt, 500_000_000) ? preferredCkpt : null
    if (!ckptPath) {
        for (const fallbackName of LOCAL_SD_FALLBACK_CKPTS) {
            const candidate = path.join(ckptDir, fallbackName)
            if (isValidModelFile(candidate, 500_000_000)) {
                ckptPath = candidate
                break
            }
        }
    }
    if (!ckptPath) return null

    const usedCheckpoint = path.basename(ckptPath)
    const clipSkip = usedCheckpoint.includes('ghibli') ? 1 : (spec.clipSkip || 2)
    return {
        binPath,
        ckptPath,
        usedCheckpoint,
        loraDir: hasLcmLora ? loraDir : null,
        hasLcmLora,
        clipSkip,
        spec
    }
}

export function getLocalSdStatus() {
    const enabled = String(process.env.LOCAL_SD_ENABLED || '1').trim() !== '0'
    const binPath = resolveLocalSdBinary()
    const modelDir = getLocalSdModelDir()
    const ckptDir = path.join(modelDir, 'checkpoints')
    const loraPath = path.join(modelDir, 'loras', 'lcm-lora-sdv1-5.safetensors')
    const checkpoints = LOCAL_SD_FALLBACK_CKPTS.filter(name => isValidModelFile(path.join(ckptDir, name), 500_000_000))
    const hasLcmLora = isValidModelFile(loraPath, 20_000_000)
    return {
        enabled,
        ready: enabled && Boolean(binPath) && checkpoints.length > 0,
        binPath,
        modelDir,
        checkpoints,
        hasLcmLora
    }
}

function snapDimensionTo64(value, minVal = 384, maxVal = 896) {
    const clamped = Math.max(minVal, Math.min(maxVal, Math.round(value)))
    return Math.max(minVal, Math.min(maxVal, Math.round(clamped / 64) * 64))
}

export function buildLocalSdArgs({
    ckptPath,
    loraDir,
    hasLcmLora,
    prompt,
    negativePrompt,
    inputPath = '',
    outputPath,
    width,
    height,
    steps,
    cfgScale,
    strength = null,
    clipSkip,
    threads,
    seed = -1
}) {
    const finalPrompt = hasLcmLora ? `${prompt} <lora:lcm-lora-sdv1-5:1.0>` : prompt
    const args = [
        '-m', ckptPath,
        '-o', outputPath,
        '-p', finalPrompt,
        '-n', negativePrompt,
        '-W', String(width),
        '-H', String(height),
        '--steps', String(steps),
        '--cfg-scale', String(cfgScale),
        '--clip-skip', String(clipSkip),
        '--sampling-method', hasLcmLora ? 'lcm' : 'euler_a',
        '-t', String(threads),
        '--seed', String(seed)
    ]
    if (inputPath) {
        args.push('-i', inputPath)
        if (strength !== null && strength !== undefined) {
            args.push('--strength', String(strength))
        }
    }
    if (loraDir && hasLcmLora) {
        args.push('--lora-model-dir', loraDir)
    }
    return args
}

async function runLocalSdImg2Img(inputBuffer, style) {
    const assets = resolveLocalSdAssets(style)
    if (!assets) return null

    return runWithSdQueue(async () => {
        const meta = await sharp(inputBuffer).rotate().flatten({ background: '#ffffff' }).metadata()
        const origW = Math.max(1, meta.width || 576)
        const origH = Math.max(1, meta.height || 576)
        const aspect = origW / origH

        const envEdge = parseInt(String(process.env.LOCAL_SD_EDGE || ''), 10)
        const maxEdge = Number.isFinite(envEdge) ? Math.max(384, Math.min(896, envEdge)) : 576
        const targetW = aspect >= 1 ? maxEdge : maxEdge * aspect
        const targetH = aspect >= 1 ? maxEdge / aspect : maxEdge
        const width = snapDimensionTo64(targetW, 384, maxEdge)
        const height = snapDimensionTo64(targetH, 384, maxEdge)

        const envSteps = parseInt(String(process.env.LOCAL_SD_STEPS || ''), 10)
        const defaultSteps = assets.hasLcmLora ? (assets.spec.steps || 6) : 16
        const steps = Number.isFinite(envSteps) ? Math.max(4, Math.min(30, envSteps)) : defaultSteps

        const envStrength = parseFloat(String(process.env.LOCAL_SD_STRENGTH || ''))
        const strength = Number.isFinite(envStrength)
            ? Math.max(0.35, Math.min(0.85, envStrength))
            : assets.spec.strength

        const cfgScale = assets.hasLcmLora ? assets.spec.cfgScale : 6.5
        const envThreads = parseInt(String(process.env.SD_THREADS || ''), 10)
        const cpuCount = Math.max(2, (os.cpus() || []).length || 4)
        const threads = Number.isFinite(envThreads) ? Math.max(1, Math.min(16, envThreads)) : Math.min(cpuCount, 8)
        const envTimeout = parseInt(String(process.env.LOCAL_SD_TIMEOUT_MS || ''), 10)
        const timeoutMs = Number.isFinite(envTimeout) ? Math.max(30_000, envTimeout) : 180_000

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrabot-sd-'))
        const inputPath = path.join(tmpDir, 'in.png')
        const outputPath = path.join(tmpDir, 'out.png')

        const startedAt = Date.now()
        try {
            const initPng = await sharp(inputBuffer)
                .rotate()
                .flatten({ background: '#ffffff' })
                .resize(width, height, { fit: 'cover', position: 'centre' })
                .png()
                .toBuffer()
            fs.writeFileSync(inputPath, initPng)

            const cliArgs = buildLocalSdArgs({
                ckptPath: assets.ckptPath,
                loraDir: assets.loraDir,
                hasLcmLora: assets.hasLcmLora,
                prompt: assets.spec.prompt,
                negativePrompt: assets.spec.negative,
                inputPath,
                outputPath,
                width,
                height,
                steps,
                cfgScale,
                strength,
                clipSkip: assets.clipSkip,
                threads
            })

            const binDir = path.dirname(assets.binPath)
            const prevLd = String(process.env.LD_LIBRARY_PATH || '')
            const execEnv = {
                ...process.env,
                LD_LIBRARY_PATH: prevLd ? `${binDir}:${prevLd}` : binDir
            }

            await execFileAsync(assets.binPath, cliArgs, {
                cwd: binDir,
                env: execEnv,
                timeout: timeoutMs,
                maxBuffer: 10 * 1024 * 1024
            })

            if (!fs.existsSync(outputPath)) {
                throw new Error('sd-cli selesai tetapi file output tidak ditemukan')
            }

            const rawOut = fs.readFileSync(outputPath)
            const displayLongest = Math.max(width, height)
            const targetDisplayEdge = displayLongest < 960 ? 960 : displayLongest
            const outW = aspect >= 1 ? targetDisplayEdge : Math.round(targetDisplayEdge * aspect)
            const outH = aspect >= 1 ? Math.round(targetDisplayEdge / aspect) : targetDisplayEdge

            let post = sharp(rawOut)
                .resize(outW, outH, { kernel: sharp.kernel.lanczos3, withoutEnlargement: false })

            if (assets.spec.grayscale) {
                post = post.grayscale().linear(1.08, -8)
            } else {
                post = post.sharpen({ sigma: 0.55, m1: 0.3, m2: 0.8 })
            }

            const crispBuf = await post
                .jpeg({ quality: 96, chromaSubsampling: '4:4:4', mozjpeg: false })
                .toBuffer()

            const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1)
            console.log(`[PhotoStudio] Local SD (${style}) selesai ${elapsedSec}s · model=${assets.usedCheckpoint} · lcm=${assets.hasLcmLora} · ${width}x${height} · steps=${steps}`)
            return { buffer: crispBuf, engine: `SD 1.5 Local (${assets.usedCheckpoint})` }
        } finally {
            try {
                fs.rmSync(tmpDir, { recursive: true, force: true })
            } catch {}
        }
    })
}

const LOCAL_SD_TXT2IMG_STYLES = {
    anime: {
        label: 'Anime Jepang',
        checkpoint: 'meinamix_v11.safetensors',
        clipSkip: 2,
        cfgScale: 1.8,
        steps: 6,
        prefix: 'masterpiece, best quality, 2d japanese anime illustration, crisp clean ink lineart, cel shading, vibrant detailed colors',
        negative: LOCAL_SD_NEGATIVE_DEFAULT
    },
    ghibli: {
        label: 'Studio Ghibli',
        checkpoint: 'ghibli_diffusion_v1.ckpt',
        clipSkip: 1,
        cfgScale: 1.8,
        steps: 6,
        prefix: 'ghibli style, studio ghibli hand-drawn 2d anime art, warm sunlit nostalgic pastel palette, clean soft ink outlines, hand-painted watercolor scenery',
        negative: LOCAL_SD_NEGATIVE_DEFAULT
    },
    manhwa: {
        label: 'Manhwa / Webtoon',
        checkpoint: 'meinamix_v11.safetensors',
        clipSkip: 2,
        cfgScale: 1.8,
        steps: 6,
        prefix: 'masterpiece, best quality, korean manhwa webtoon digital illustration, ultra crisp fine lineart, smooth soft shading, bright clean aesthetic',
        negative: LOCAL_SD_NEGATIVE_DEFAULT
    },
    shinkai: {
        label: 'Makoto Shinkai',
        checkpoint: 'meinamix_v11.safetensors',
        clipSkip: 2,
        cfgScale: 1.8,
        steps: 6,
        prefix: 'masterpiece, best quality, makoto shinkai theatrical anime movie style, breathtaking luminous sky, dramatic golden hour lighting, high detail',
        negative: LOCAL_SD_NEGATIVE_DEFAULT
    },
    sketsa: {
        label: 'Manga / Sketsa',
        checkpoint: 'meinamix_v11.safetensors',
        clipSkip: 2,
        cfgScale: 1.9,
        steps: 6,
        grayscale: true,
        prefix: 'masterpiece, best quality, monochrome japanese manga lineart drawing, crisp black ink and pencil sketch on clean white paper, delicate hatching, no color',
        negative: 'color, colorful, painted, photo, photographic, realistic, blurry, dark muddy background, watermark, text, deformed, bad anatomy'
    },
    '3d': {
        label: '3D Pixar / Disney',
        checkpoint: 'dreamshaper_8.safetensors',
        clipSkip: 2,
        cfgScale: 1.8,
        steps: 6,
        prefix: 'masterpiece, best quality, 3d pixar disney animated movie render, expressive glossy eyes, smooth sculpted forms, soft studio lighting, vibrant colors',
        negative: '2d, flat sketch, lowres, ugly, deformed, bad anatomy, bad hands, blurry, watermark, text'
    },
    kartun: {
        label: 'Komik / Kartun',
        checkpoint: 'dreamshaper_8.safetensors',
        clipSkip: 2,
        cfgScale: 1.8,
        steps: 6,
        prefix: 'masterpiece, best quality, vibrant 2d comic book cartoon illustration, bold clean black ink outlines, crisp cel shading, expressive lively colors',
        negative: 'photo, realistic, blurry, muddy colors, lowres, deformed, bad anatomy, watermark, text'
    },
    real: {
        label: 'Realistis / Foto',
        checkpoint: 'dreamshaper_8.safetensors',
        clipSkip: 2,
        cfgScale: 1.8,
        steps: 6,
        prefix: 'masterpiece, best quality, highly detailed photography, natural cinematic lighting, sharp focus, 35mm lens, realistic textures',
        negative: 'anime, cartoon, 2d, illustration, drawing, sketch, lowres, blurry, ugly, deformed, bad anatomy, watermark, text'
    }
}

const TXT2IMG_FLAG_STYLE_MAP = {
    anime: 'anime',
    jp: 'anime',
    '2d': 'anime',
    ghibli: 'ghibli',
    hayao: 'ghibli',
    manhwa: 'manhwa',
    webtoon: 'manhwa',
    shinkai: 'shinkai',
    sketsa: 'sketsa',
    sketch: 'sketsa',
    manga: 'sketsa',
    pensil: 'sketsa',
    '3d': '3d',
    pixar: '3d',
    disney: '3d',
    kartun: 'kartun',
    cartoon: 'kartun',
    komik: 'kartun',
    comic: 'kartun',
    real: 'real',
    realistic: 'real',
    realistis: 'real',
    foto: 'real',
    photo: 'real'
}

export function parseImageGenPromptAndOptions(rawInput = '', defaultStyle = 'anime') {
    const raw = String(rawInput || '').trim()
    let explicitStyle = false
    let style = defaultStyle && LOCAL_SD_TXT2IMG_STYLES[defaultStyle] ? defaultStyle : 'anime'
    let ratio = 'square'
    let seed = -1
    const promptParts = []
    const tokens = raw.split(/\s+/).filter(Boolean)

    for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i]
        const low = tok.toLowerCase()
        if (low === '--seed' && i + 1 < tokens.length && /^-?\d+$/.test(tokens[i + 1])) {
            seed = parseInt(tokens[i + 1], 10)
            i++
            continue
        }
        if (/^--?seed=(-?\d+)$/i.test(tok)) {
            seed = parseInt(tok.split('=')[1], 10)
            continue
        }
        const flagMatch = low.match(/^--([a-z0-9:]+)$/)
        if (flagMatch) {
            const name = flagMatch[1]
            if (TXT2IMG_FLAG_STYLE_MAP[name]) {
                style = TXT2IMG_FLAG_STYLE_MAP[name]
                explicitStyle = true
                continue
            }
            if (['potret', 'portrait', 'vertical', '9:16', '3:4', '4:5'].includes(name)) {
                ratio = 'portrait'
                continue
            }
            if (['lanskap', 'landscape', 'wide', 'horizontal', '16:9', '4:3'].includes(name)) {
                ratio = 'landscape'
                continue
            }
            if (['kotak', 'square', '1:1'].includes(name)) {
                ratio = 'square'
                continue
            }
        }
        promptParts.push(tok)
    }

    let prompt = promptParts.join(' ').replace(/\s+/g, ' ').trim()

    // Deteksi otomatis frasa gaya natural Bahasa Indonesia (mis. "kucing dengan gaya anime", "rumah ala ghibli")
    const naturalStyleMatch = prompt.match(/\b(?:dengan\s+)?(?:gaya|style|ala)\s+(studio\s+ghibli|ghibli|hayao|anime(?:\s+jepang)?|manhwa|webtoon|makoto\s+shinkai|shinkai|sketsa|sketch|manga|pensil|3d(?:\s+pixar|\s+disney)?|pixar|disney|kartun|cartoon|komik|comic|realistis|realistic|real|foto|photo)\b/i)
    if (naturalStyleMatch) {
        if (!explicitStyle) {
            const kw = naturalStyleMatch[1].toLowerCase().trim()
            if (kw.includes('ghibli') || kw.includes('hayao')) style = 'ghibli'
            else if (kw.includes('manhwa') || kw.includes('webtoon')) style = 'manhwa'
            else if (kw.includes('shinkai')) style = 'shinkai'
            else if (kw.includes('sketsa') || kw.includes('sketch') || kw.includes('manga') || kw.includes('pensil')) style = 'sketsa'
            else if (kw.includes('3d') || kw.includes('pixar') || kw.includes('disney')) style = '3d'
            else if (kw.includes('kartun') || kw.includes('cartoon') || kw.includes('komik') || kw.includes('comic')) style = 'kartun'
            else if (kw.includes('real') || kw.includes('foto') || kw.includes('photo')) style = 'real'
            else style = 'anime'
        }
        prompt = prompt.replace(naturalStyleMatch[0], ' ').replace(/\s+/g, ' ').trim()
    }

    // Deteksi rasio natural singkat di akhir prompt
    if (/\b(?:potret|portrait|vertikal|vertical)\b/i.test(prompt) && ratio === 'square') {
        ratio = 'portrait'
    } else if (/\b(?:lanskap|landscape|horizontal)\b/i.test(prompt) && ratio === 'square') {
        ratio = 'landscape'
    }

    return { prompt: prompt || raw, style, ratio, seed }
}

const ID_TO_EN_VISUAL_DICT = [
    ['kucing', 'cat'],
    ['anak kucing', 'kitten'],
    ['anjing', 'dog'],
    ['kelinci', 'rabbit'],
    ['burung hantu', 'owl'],
    ['burung', 'bird'],
    ['ikan', 'fish'],
    ['naga', 'dragon'],
    ['rubah', 'fox'],
    ['serigala', 'wolf'],
    ['beruang', 'bear'],
    ['panda', 'panda'],
    ['singa', 'lion'],
    ['harimau', 'tiger'],
    ['kuda', 'horse'],
    ['kupu-kupu', 'butterfly'],
    ['gajah', 'elephant'],
    ['monyet', 'monkey'],
    ['bebek', 'duck'],
    ['ayam', 'chicken'],
    ['paus', 'whale'],
    ['lumba-lumba', 'dolphin'],
    ['astronot', 'astronaut'],
    ['robot', 'robot'],
    ['pemandangan', 'scenic landscape'],
    ['gunung', 'mountain'],
    ['pantai', 'beach'],
    ['laut', 'ocean'],
    ['hutan', 'forest'],
    ['danau', 'lake'],
    ['sungai', 'river'],
    ['air terjun', 'waterfall'],
    ['taman', 'garden'],
    ['desa', 'village'],
    ['kota', 'city'],
    ['jalan', 'street'],
    ['malam', 'night'],
    ['pagi', 'morning'],
    ['siang', 'daytime'],
    ['sore', 'afternoon'],
    ['senja', 'sunset'],
    ['hujan', 'rain'],
    ['salju', 'snow'],
    ['sakura', 'cherry blossoms'],
    ['bunga', 'flowers'],
    ['pohon', 'trees'],
    ['bulan', 'moon'],
    ['matahari', 'sun'],
    ['bintang', 'stars'],
    ['langit', 'sky'],
    ['awan', 'clouds'],
    ['kastil', 'castle'],
    ['rumah', 'house'],
    ['kafe', 'cozy cafe'],
    ['kamar', 'bedroom'],
    ['sekolah', 'school'],
    ['mobil', 'car'],
    ['motor', 'motorcycle'],
    ['kereta', 'train'],
    ['pesawat', 'airplane'],
    ['kapal', 'ship'],
    ['kopi', 'cup of coffee'],
    ['teh', 'tea'],
    ['kue', 'cake'],
    ['roti', 'bread'],
    ['makanan', 'food'],
    ['mie', 'ramen noodles'],
    ['pedang', 'sword'],
    ['buku', 'book'],
    ['gitar', 'guitar'],
    ['kacamata hitam', 'sunglasses'],
    ['kacamata', 'glasses'],
    ['topi', 'hat'],
    ['mahkota', 'crown'],
    ['sayap', 'wings'],
    ['api', 'fire'],
    ['wanita', 'woman'],
    ['cewek', 'girl'],
    ['perempuan', 'girl'],
    ['gadis', 'girl'],
    ['pria', 'man'],
    ['cowok', 'boy'],
    ['laki-laki', 'boy'],
    ['anak', 'child'],
    ['bayi', 'baby'],
    ['nenek', 'old woman'],
    ['kakek', 'old man'],
    ['lucu', 'cute'],
    ['imut', 'adorable cute'],
    ['gemoy', 'chubby cute'],
    ['keren', 'cool'],
    ['estetik', 'aesthetic'],
    ['cantik', 'beautiful'],
    ['ganteng', 'handsome'],
    ['menangis', 'crying'],
    ['nangis', 'crying'],
    ['sedih', 'sad'],
    ['senyum', 'smiling'],
    ['bahagia', 'happy'],
    ['marah', 'angry'],
    ['tidur', 'sleeping'],
    ['makan', 'eating'],
    ['minum', 'drinking'],
    ['terbang', 'flying'],
    ['berlari', 'running'],
    ['duduk', 'sitting'],
    ['berdiri', 'standing'],
    ['bermain', 'playing'],
    ['hitam', 'black'],
    ['putih', 'white'],
    ['merah muda', 'pink'],
    ['merah', 'red'],
    ['biru', 'blue'],
    ['hijau', 'green'],
    ['kuning', 'yellow'],
    ['ungu', 'purple'],
    ['oranye', 'orange'],
    ['oren', 'orange'],
    ['coklat', 'brown'],
    ['abu-abu', 'grey'],
    ['emas', 'golden'],
    ['kecil', 'small'],
    ['besar', 'big'],
    ['raksasa', 'giant'],
    ['ramai', 'crowded'],
    ['sepi', 'peaceful quiet'],
    ['gelap', 'dark'],
    ['terang', 'bright'],
    ['pakai', 'wearing'],
    ['memakai', 'wearing'],
    ['sedang', ''],
    ['lagi', ''],
    ['yang', ''],
    ['dengan', 'with'],
    ['dan', 'and'],
    ['atau', 'or'],
    ['di atas', 'on'],
    ['di dalam', 'inside'],
    ['di bawah', 'under'],
    ['di', 'in'],
    ['ke', 'to'],
    ['dari', 'from']
]

const ID_PROMPT_HINT_RE = /\b(?:kucing|anjing|kelinci|burung|ikan|naga|rubah|beruang|pemandangan|gunung|pantai|hutan|kota|malam|senja|hujan|bunga|pohon|rumah|kastil|mobil|motor|kopi|kue|makanan|cewek|cowok|gadis|wanita|pria|bayi|anak|lucu|imut|gemoy|keren|cantik|ganteng|nangis|tidur|makan|minum|terbang|duduk|berdiri|bermain|hitam|putih|merah|biru|hijau|kuning|ungu|oren|besar|kecil|pakai|memakai|sedang|dengan|yang|dan|di|di\s+atas|di\s+dalam|di\s+bawah)\b/i

const HUMAN_SUBJECT_RE = /\b(?:girl|boy|woman|man|person|human|people|child|baby|lady|gentleman|samurai|ninja|knight|princess|prince|warrior|witch|wizard|student|idol|couple|portrait|selfie|face|cewek|cowok|gadis|wanita|pria|orang|manusia|anak|bayi)\b/i

function dictTranslateIdToEn(text = '') {
    let out = String(text || '').toLowerCase()
    const sorted = [...ID_TO_EN_VISUAL_DICT].sort((a, b) => b[0].length - a[0].length)
    for (const [id, en] of sorted) {
        const re = new RegExp(`\\b${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi')
        out = out.replace(re, en)
    }
    return out.replace(/\s+/g, ' ').trim()
}

async function translatePromptForSd(rawPrompt = '') {
    const clean = String(rawPrompt || '').trim()
    if (!clean) return ''
    if (!ID_PROMPT_HINT_RE.test(clean)) return clean

    try {
        const { reply } = await askLocalAI({
            prompt: `Translate this Indonesian image description into a short, clear English Stable Diffusion prompt (max 30 words, comma-separated descriptive phrases). Keep the EXACT subject (do NOT turn animals or objects into humans/girls!). Output ONLY the English prompt.\n\nInput: ${clean}`,
            system: 'You are a translator for Stable Diffusion image prompts. Output only concise English visual tags/phrases, no quotes, no markdown, no explanations.',
            maxTokens: 55,
            temperature: 0.2,
            keepHistory: false,
            timeoutMs: 9_000,
            skipIfBusy: true
        })
        const tr = String(reply || '')
            .replace(/^["'`“”]+|["'`“”]+$/g, '')
            .replace(/\r?\n/g, ', ')
            .replace(/\s+/g, ' ')
            .trim()
        if (tr.length >= 3 && tr.length <= 240 && !/(?:cannot|sorry|maaf|translate)/i.test(tr)) {
            return tr
        }
    } catch {}

    return dictTranslateIdToEn(clean)
}

function resolveTxt2ImgAssets(styleKey = 'anime') {
    const spec = LOCAL_SD_TXT2IMG_STYLES[styleKey] || LOCAL_SD_TXT2IMG_STYLES.anime
    const binPath = resolveLocalSdBinary()
    if (!binPath) return null

    const modelDir = getLocalSdModelDir()
    const ckptDir = path.join(modelDir, 'checkpoints')
    const loraDir = path.join(modelDir, 'loras')
    const lcmLoraPath = path.join(loraDir, 'lcm-lora-sdv1-5.safetensors')
    const hasLcmLora = isValidModelFile(lcmLoraPath, 20_000_000)

    const preferredCkpt = path.join(ckptDir, spec.checkpoint)
    let ckptPath = isValidModelFile(preferredCkpt, 500_000_000) ? preferredCkpt : null
    if (!ckptPath) {
        for (const fallbackName of LOCAL_SD_FALLBACK_CKPTS) {
            const candidate = path.join(ckptDir, fallbackName)
            if (isValidModelFile(candidate, 500_000_000)) {
                ckptPath = candidate
                break
            }
        }
    }
    if (!ckptPath) return null

    const usedCheckpoint = path.basename(ckptPath)
    const clipSkip = usedCheckpoint.includes('ghibli') ? 1 : (spec.clipSkip || 2)
    return {
        binPath,
        ckptPath,
        usedCheckpoint,
        loraDir: hasLcmLora ? loraDir : null,
        hasLcmLora,
        clipSkip,
        spec
    }
}

/**
 * 2b. Text-to-Image AI Lokal (stable-diffusion.cpp + SD 1.5 + LCM-LoRA — 100% gratis tanpa limit)
 */
export async function generateLocalSdImage(rawInput, { defaultStyle = 'anime', forSticker = false } = {}) {
    const parsed = typeof rawInput === 'string'
        ? parseImageGenPromptAndOptions(rawInput, defaultStyle)
        : {
            prompt: String(rawInput?.prompt || '').trim(),
            style: rawInput?.style || defaultStyle,
            ratio: rawInput?.ratio || 'square',
            seed: Number.isInteger(rawInput?.seed) ? rawInput.seed : -1
        }

    if (!parsed.prompt) {
        throw new Error('Tuliskan deskripsi gambar terlebih dahulu. Contoh: `.gambar kucing astronot --ghibli`')
    }
    if (String(process.env.LOCAL_SD_ENABLED || '1').trim() === '0') {
        throw new Error('Mesin gambar lokal sedang dinonaktifkan (`LOCAL_SD_ENABLED=0`).')
    }

    const assets = resolveTxt2ImgAssets(parsed.style)
    if (!assets) {
        throw new Error('Model SD 1.5 lokal belum terpasang di server. Jalankan `bash scripts/setup_local_sd.sh` lalu restart bot ya.')
    }

    const englishPrompt = await translatePromptForSd(parsed.prompt)
    const wantsHuman = HUMAN_SUBJECT_RE.test(parsed.prompt) || HUMAN_SUBJECT_RE.test(englishPrompt)

    const safeRatio = forSticker ? 'square' : parsed.ratio
    const width = safeRatio === 'landscape' ? 640 : (safeRatio === 'portrait' ? 512 : (forSticker ? 512 : 576))
    const height = safeRatio === 'portrait' ? 640 : (safeRatio === 'landscape' ? 512 : (forSticker ? 512 : 576))

    const subjectEmphasis = !wantsHuman ? `(${englishPrompt}:1.35)` : englishPrompt
    const stickerClause = forSticker
        ? ', isolated single centered subject, solid plain pure white background, clean sticker illustration with crisp bold outline, no scenery, no shadow on background'
        : ''
    const fullPrompt = `${subjectEmphasis}, ${assets.spec.prefix}${stickerClause}`
    const antiHumanClause = !wantsHuman
        ? ', 1girl, 1boy, human, person, woman, man, anime girl, catgirl, kemonomimi, humanoid, anthropomorphism, face'
        : ''
    const fullNegative = forSticker
        ? `${assets.spec.negative}${antiHumanClause}, complex background, scenery, dark background, cropped subject, multiple panels, frame, border`
        : `${assets.spec.negative}${antiHumanClause}`

    return runWithSdQueue(async () => {
        const envSteps = parseInt(String(process.env.LOCAL_SD_STEPS || ''), 10)
        const defaultSteps = assets.hasLcmLora ? Math.max(assets.spec.steps || 6, 8) : 18
        const steps = Number.isFinite(envSteps) ? Math.max(4, Math.min(30, envSteps)) : defaultSteps
        const cfgScale = assets.hasLcmLora ? Math.max(assets.spec.cfgScale || 1.8, 2.0) : 7.0
        const envThreads = parseInt(String(process.env.SD_THREADS || ''), 10)
        const cpuCount = Math.max(2, (os.cpus() || []).length || 4)
        const threads = Number.isFinite(envThreads) ? Math.max(1, Math.min(16, envThreads)) : Math.min(cpuCount, 8)
        const envTimeout = parseInt(String(process.env.LOCAL_SD_TIMEOUT_MS || ''), 10)
        const timeoutMs = Number.isFinite(envTimeout) ? Math.max(30_000, envTimeout) : 180_000

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrabot-sdgen-'))
        const outputPath = path.join(tmpDir, 'out.png')
        const startedAt = Date.now()
        try {
            const cliArgs = buildLocalSdArgs({
                ckptPath: assets.ckptPath,
                loraDir: assets.loraDir,
                hasLcmLora: assets.hasLcmLora,
                prompt: fullPrompt,
                negativePrompt: fullNegative,
                outputPath,
                width,
                height,
                steps,
                cfgScale,
                clipSkip: assets.clipSkip,
                threads,
                seed: parsed.seed
            })

            const binDir = path.dirname(assets.binPath)
            const prevLd = String(process.env.LD_LIBRARY_PATH || '')
            const execEnv = {
                ...process.env,
                LD_LIBRARY_PATH: prevLd ? `${binDir}:${prevLd}` : binDir
            }

            await execFileAsync(assets.binPath, cliArgs, {
                cwd: binDir,
                env: execEnv,
                timeout: timeoutMs,
                maxBuffer: 10 * 1024 * 1024
            })

            if (!fs.existsSync(outputPath)) {
                throw new Error('sd-cli selesai tetapi file gambar tidak ditemukan')
            }

            const rawOut = fs.readFileSync(outputPath)
            let buffer
            if (forSticker) {
                buffer = await sharp(rawOut).png().toBuffer()
            } else {
                const displayEdge = 960
                const outW = safeRatio === 'landscape' ? displayEdge : (safeRatio === 'portrait' ? Math.round(displayEdge * (width / height)) : displayEdge)
                const outH = safeRatio === 'portrait' ? displayEdge : (safeRatio === 'landscape' ? Math.round(displayEdge * (height / width)) : displayEdge)
                let post = sharp(rawOut).resize(outW, outH, { kernel: sharp.kernel.lanczos3, withoutEnlargement: false })
                if (assets.spec.grayscale) {
                    post = post.grayscale().linear(1.08, -8)
                } else {
                    post = post.sharpen({ sigma: 0.5, m1: 0.28, m2: 0.75 })
                }
                buffer = await post
                    .jpeg({ quality: 96, chromaSubsampling: '4:4:4', mozjpeg: false })
                    .toBuffer()
            }

            const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1)
            console.log(`[PhotoStudio] Local SD txt2img (${parsed.style}${forSticker ? '/sticker' : ''}) selesai ${elapsedSec}s · ${width}x${height} · steps=${steps}`)
            return {
                buffer,
                prompt: parsed.prompt,
                styleKey: parsed.style,
                styleLabel: assets.spec.label,
                ratio: safeRatio,
                width,
                height
            }
        } finally {
            try {
                fs.rmSync(tmpDir, { recursive: true, force: true })
            } catch {}
        }
    })
}

/**
 * 2c. Stiker AI Transparan (sd-cli lokal + RMBG-1.4 hapus background -> WebP Sticker WA)
 */
export async function generateLocalAiSticker(rawInput, { defaultStyle = 'anime' } = {}) {
    const generated = await generateLocalSdImage(rawInput, { defaultStyle, forSticker: true })
    const cutout = await removeBackgroundSimple(generated.buffer)

    const webpBuf = await sharp(cutout.buffer)
        .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .webp({ quality: 88, alphaQuality: 92 })
        .toBuffer()

    const sticker = new Sticker(webpBuf, {
        pack: 'Stevia AI',
        author: 'Sticker AI Lokal',
        type: 'full',
        quality: 85
    })

    const stickerBuffer = await sticker.toBuffer()
    return {
        buffer: stickerBuffer,
        prompt: generated.prompt,
        styleLabel: generated.styleLabel,
        removedPercent: cutout.removedPercent
    }
}

/**
 * 2. Edit Foto Style Ghibli / Manhwa / Anime Jepang / 3D / Komik / Shinkai / Sketsa
 * Prioritas: stable-diffusion.cpp SD 1.5 + LCM-LoRA lokal (100% gratis, tanpa limit).
 * Fallback ke FLUX.1-Kontext AI hanya bila SD lokal belum terpasang (atau dinonaktifkan).
 */
export async function stylizePhoto(inputBuffer, styleKey = 'anime') {
    const resolved = resolvePhotoStyleKey(styleKey) || PHOTO_STYLE_DEFINITIONS[0]
    const style = resolved.key

    // A. Semua gaya AI: utamakan SD 1.5 + LCM-LoRA lokal jika terpasang
    if (LOCAL_SD_STYLES[style] || GENERATIVE_STYLE_PROMPTS[style]) {
        const localEnabled = String(process.env.LOCAL_SD_ENABLED || '1').trim() !== '0'
        let localErr = null

        if (localEnabled && LOCAL_SD_STYLES[style]) {
            const assets = resolveLocalSdAssets(style)
            if (assets) {
                try {
                    const localGen = await runLocalSdImg2Img(inputBuffer, style)
                    if (localGen?.buffer) {
                        return {
                            buffer: localGen.buffer,
                            style: resolved
                        }
                    }
                } catch (err) {
                    localErr = err
                    console.warn(`[PhotoStudio] Local SD (${style}) gagal:`, err?.message)
                }
            }
        }

        const allowFluxFallback = String(process.env.LOCAL_SD_FALLBACK_FLUX || '1').trim() !== '0'
        if (allowFluxFallback && GENERATIVE_STYLE_PROMPTS[style]) {
            try {
                const gen = await runFluxKontextRedraw(inputBuffer, style)
                return {
                    buffer: gen.buffer,
                    style: resolved
                }
            } catch (fluxErr) {
                if (localErr) {
                    throw new Error(`Render lokal gagal (${localErr.message}) dan cadangan online juga sedang sibuk. Coba kirim ulang sebentar lagi ya.`)
                }
                throw fluxErr
            }
        }

        if (localErr) {
            throw new Error(`Proses edit foto lokal gagal: ${localErr.message}`)
        }

        throw new Error('Model SD 1.5 lokal belum terpasang di server. Jalankan `bash scripts/setup_local_sd.sh` lalu restart bot ya.')
    }

    // B. Gaya Non-Anime / Fallback Bersih Lokal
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
            .linear(1.22, -20)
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
                const vig = 1 - Math.max(0, dist - 0.35) * 0.65
                for (let c = 0; c < ch; c++) {
                    raw[idx + c] = clampByte(raw[idx + c] * vig)
                }
            }
        }
        const outBuf = await sharp(raw, { raw: { width: info.width, height: info.height, channels: ch } })
            .sharpen({ sigma: 0.7 })
            .jpeg({ quality: 94 })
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
            .sharpen({ sigma: 0.7 })
            .jpeg({ quality: 94 })
            .toBuffer()
        return { buffer: outBuf, style: resolved }
    }

    // Pipeline painterly/efek warna halus (tanpa posterize keras)
    const smoothRadius = style === 'watercolor' ? 7 : 5
    const preSmooth = style === 'glitch' || style === 'vintage'
        ? baseSharp.clone()
        : baseSharp.clone().median(smoothRadius).blur(style === 'watercolor' ? 1.2 : 0.6)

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
            const scanline = (y % 4 === 0) ? 0.88 : 1.02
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
            .jpeg({ quality: 94 })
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

            if (style === 'watercolor') {
                r = quantizeChannelSmooth(r, 12, 0.72)
                g = quantizeChannelSmooth(g, 12, 0.72)
                b = quantizeChannelSmooth(b, 12, 0.72)
                r = r * 0.96 + 12
                g = g * 0.96 + 10
                b = b * 0.96 + 8
                if (edge > 78) {
                    const wash = Math.min(0.32, (edge - 78) / 170)
                    r = r * (1 - wash) + 48 * wash
                    g = g * (1 - wash) + 44 * wash
                    b = b * (1 - wash) + 54 * wash
                }
            } else if (style === 'cyberpunk') {
                const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255
                const cLuma = Math.pow(luma, 1.15)
                const sr = cLuma < 0.5 ? 14 : 244
                const sg = cLuma < 0.5 ? 165 : 72
                const sb = cLuma < 0.5 ? 233 : 210
                r = r * 0.48 + sr * 0.52 + (cLuma > 0.65 ? 35 : -10)
                g = g * 0.42 + sg * 0.46
                b = b * 0.50 + sb * 0.56 + 18
                if (edge > 65) {
                    const glow = Math.min(0.85, (edge - 65) / 140)
                    const useCyan = ((x + y) % 2 === 0) || cLuma < 0.5
                    r = r * (1 - glow) + (useCyan ? 34 : 244) * glow
                    g = g * (1 - glow) + (useCyan ? 211 : 114) * glow
                    b = b * (1 - glow) + (useCyan ? 238 : 182) * glow
                }
            } else if (style === 'vintage') {
                const dist = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2) / maxDist
                const vig = 1 - Math.max(0, dist - 0.32) * 0.62
                const nr = 0.393 * r + 0.769 * g + 0.189 * b
                const ng = 0.349 * r + 0.686 * g + 0.168 * b
                const nb = 0.272 * r + 0.534 * g + 0.131 * b
                r = (r * 0.55 + nr * 0.45 + 14) * vig
                g = (g * 0.55 + ng * 0.45 + 9) * vig
                b = (b * 0.52 + nb * 0.48 + 3) * vig
            } else if (style === 'vaporwave') {
                const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255
                r = 95 + luma * 165
                g = 52 + Math.sin(luma * Math.PI) * 125 + luma * 50
                b = 165 + luma * 95
            } else {
                // Soft fallback jika ONNX gagal
                const luma = 0.299 * r + 0.587 * g + 0.114 * b
                r = luma + (r - luma) * 1.24 + 8
                g = luma + (g - luma) * 1.24 + 5
                b = luma + (b - luma) * 1.24 + 8
            }

            raw[i] = clampByte(r)
            raw[i + 1] = clampByte(g)
            raw[i + 2] = clampByte(b)
        }
    }

    const outBuf = await sharp(raw, { raw: { width: w, height: h, channels: 3 } })
        .jpeg({ quality: 95, chromaSubsampling: '4:4:4' })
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
    const maxDim = Math.max(meta.width || 1280, meta.height || 1280)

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
 * 7. Hapus Background AI (Utama: Neural Segmentation gratis tanpa API key, Fallback: Flood-Fill)
 */
export async function removeBackgroundSimple(inputBuffer) {
    try {
        const sess = await getOnnxSession('rmbg14')
        const { data: fullRgb, info: origInfo } = await sharp(inputBuffer)
            .rotate()
            .flatten({ background: '#ffffff' })
            .resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true })
            .removeAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true })

        const modelSize = 1024
        const { data: modelRgb } = await sharp(fullRgb, {
            raw: { width: origInfo.width, height: origInfo.height, channels: 3 }
        })
            .resize(modelSize, modelSize, { fit: 'fill', kernel: sharp.kernel.lanczos3 })
            .raw()
            .toBuffer({ resolveWithObject: true })

        const hw = modelSize * modelSize
        const inp = new Float32Array(hw * 3)
        for (let i = 0; i < hw; i++) {
            inp[i] = modelRgb[i * 3] / 255 - 0.5
            inp[hw + i] = modelRgb[i * 3 + 1] / 255 - 0.5
            inp[hw * 2 + i] = modelRgb[i * 3 + 2] / 255 - 0.5
        }

        const res = await sess.run({
            [sess.inputNames[0]]: new ort.Tensor('float32', inp, [1, 3, modelSize, modelSize])
        })
        const matte = res[sess.outputNames[0]].data

        let minV = Infinity
        let maxV = -Infinity
        for (let i = 0; i < hw; i++) {
            if (matte[i] < minV) minV = matte[i]
            if (matte[i] > maxV) maxV = matte[i]
        }
        const span = maxV - minV || 1
        const maskRaw = Buffer.allocUnsafe(hw)
        for (let i = 0; i < hw; i++) {
            maskRaw[i] = clampByte(((matte[i] - minV) / span) * 255)
        }

        const { data: fullMask, info: fmInfo } = await sharp(maskRaw, {
            raw: { width: modelSize, height: modelSize, channels: 1 }
        })
            .resize(origInfo.width, origInfo.height, { kernel: sharp.kernel.lanczos3 })
            .raw()
            .toBuffer({ resolveWithObject: true })

        const total = origInfo.width * origInfo.height
        const rgba = Buffer.allocUnsafe(total * 4)
        const mCh = fmInfo.channels || 1
        let transparentPixels = 0
        for (let p = 0; p < total; p++) {
            const a = fullMask[p * mCh]
            rgba[p * 4] = fullRgb[p * 3]
            rgba[p * 4 + 1] = fullRgb[p * 3 + 1]
            rgba[p * 4 + 2] = fullRgb[p * 3 + 2]
            rgba[p * 4 + 3] = a
            if (a < 40) transparentPixels++
        }

        const outBuf = await sharp(rgba, {
            raw: { width: origInfo.width, height: origInfo.height, channels: 4 }
        })
            .png({ compressionLevel: 8 })
            .toBuffer()

        return {
            buffer: outBuf,
            removedPercent: Math.round((transparentPixels / Math.max(1, total)) * 100),
            width: origInfo.width,
            height: origInfo.height,
            engine: 'RMBG-1.4 AI'
        }
    } catch {}

    // Fallback lokal Flood-Fill tepi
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
        height: h,
        engine: 'Lokal'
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

    const cardBuf = await sharp(Buffer.from(cardSvg))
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
