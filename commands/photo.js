import {
    PHOTO_STYLE_DEFINITIONS,
    resolvePhotoStyleKey,
    extractPhotoBufferFromMsg,
    extractMultiPhotoBuffers,
    enhancePhotoHd,
    stylizePhoto,
    createPolaroidPhoto,
    createPhotoCollage,
    cropPhoto,
    rotatePhoto,
    flipPhoto,
    blurPhoto,
    compressPhoto,
    resizePhoto,
    watermarkPhoto,
    removeBackgroundSimple,
    analyzePhotoInfoCard,
    generateLocalSdImage,
    generateLocalAiSticker
} from '../lib/photoStudio.js'

const LANDING_FOOTER = () =>
    String(process.env.LANDING_URL || '').trim().replace(/\/+$/, '') || 'https://mrabot.mrapro.site'

function buildNeedPhotoHint(commandExample, description) {
    return [
        `📸 *${description}*`,
        `> Kirim foto dengan caption \`${commandExample}\`, atau reply foto/stiker dengan \`${commandExample}\`.`
    ].join('\n')
}

async function reactSafe(sock, from, msg, emoji) {
    await sock.sendMessage(from, { react: { text: emoji, key: msg.key } }).catch(() => {})
}

export async function photoStudioMenuCommand({ sock, msg, from }) {
    await reactSafe(sock, from, msg, '📸')
    const styleList = PHOTO_STYLE_DEFINITIONS
        .map(s => `> \`${s.key}\` — ${s.desc}`)
        .join('\n')

    const text = [
        '📸 *Studio Foto & Edit AI (Gratis Tanpa API Key)*',
        'Kirim foto langsung atau reply foto/stiker pakai perintah di bawah:',
        '',
        '*HD & Super-Resolution AI (Real-ESRGAN)*',
        '> `.hd` / `.remini` / `.jernih` — Tingkatkan resolusi & jernihkan foto 2x–4x tanpa burik',
        '> `.hdr` / `.hd ultra` — Naikkan resolusi + warna HDR jernih & tajam',
        '> `.hd 3x` / `.hd --doc` — Paksa perbesar 3x (maks 2560px) atau kirim file asli tanpa kompresi WA',
        '',
        '*Edit Foto Gaya AI (SD 1.5 Lokal + FLUX.1-Kontext)*',
        '> `.toanime` — Anime Jepang 2D jernih & ekspresif',
        '> `.to3d` / `.pixar` — Karakter animasi 3D Pixar / Disney',
        '> `.manhwa` / `.webtoon` — Ilustrasi hand-drawn ala komik Korea',
        '> `.tokartun` / `.komik` — Garis tinta tegas ala komik / pop-art',
        '> `.toghibli` — Anime hangat keemasan ala Studio Ghibli',
        '> `.toshinkai` — Anime senja biru-hangat ala Makoto Shinkai',
        '> `.sketsa` / `.manga` — Sketsa pensil grafit di kertas putih bersih',
        '> `.editfoto <style>` — Pilih dari semua gaya berikut:',
        styleList,
        '',
        '*Buat Gambar & Stiker AI Lokal (Tanpa Limit)*',
        '> `.gambar <prompt>` / `.imagine <prompt>` — Bikin gambar AI langsung dari teks',
        '> `.stikerai <prompt>` / `.stkrai <prompt>` — Bikin stiker AI transparan (SD 1.5 + RMBG-1.4)',
        '> Opsi gaya: `--anime`, `--ghibli`, `--manhwa`, `--shinkai`, `--3d`, `--kartun`, `--sketsa`, `--real`',
        '> Opsi rasio: `--kotak`, `--potret`, `--lanskap` (cth: `.gambar kucing astronot --ghibli --potret`)',
        '',
        '*Alat & Efek Foto Lainnya*',
        '> `.polaroid [caption]` — Bingkai polaroid estetis (`--gelap` untuk tema gelap)',
        '> `.kolase` / `.grid` — Gabung 2–6 foto terbaru jadi kolase rapi (`1x2` / `2x1`)',
        '> `.crop <rasio>` — Potong ke `1:1`, `4:5`, `16:9`, `9:16`, `3:4`, atau `bulat`',
        '> `.bulat` — Potong foto jadi lingkaran transparan (PNG)',
        '> `.rotate <90|180|270|kiri>` — Putar foto',
        '> `.flip [h|v]` / `.mirror` — Balik foto horizontal/vertikal',
        '> `.blur [1-40]` / `.sensor` — Efek blur / sensor foto',
        '> `.kompres [target_kb]` — Perkecil ukuran file (cth: `.kompres 100`)',
        '> `.resize <LxT>` — Ubah ukuran piksel (cth: `.resize 1080x1080`)',
        '> `.wm <teks>` — Tambah watermark di foto',
        '> `.hapusbg` / `.nobg` — Hapus latar belakang AI jadi PNG transparan',
        '> `.infofoto` / `.palette` — Cek resolusi, ukuran & 5 warna dominan',
        '',
        `> 🌐 Website · ${LANDING_FOOTER()}`
    ].join('\n')

    await sock.sendMessage(from, { text }, { quoted: msg })
}

export async function hdPhotoCommand({ sock, msg, from, cmd = 'hd', args = [], unwrappedMsg = null }) {
    const rawArgs = (Array.isArray(args) ? args : []).join(' ').toLowerCase().trim()
    const extracted = await extractPhotoBufferFromMsg(sock, msg, unwrappedMsg).catch(() => null)
    if (!extracted) {
        return sock.sendMessage(from, {
            text: [
                buildNeedPhotoHint('.hd', 'HD-in & Jernihkan Foto AI'),
                '> Opsi tambahan: `.hd`, `.hdr`, `.hd 2x`, `.hd 3x`, `.hd 4x`, `.hd --doc` (kirim dokumen asli)'
            ].join('\n')
        }, { quoted: msg })
    }

    await reactSafe(sock, from, msg, '⏳')
    try {
        const scaleMatch = rawArgs.match(/\b([2-4])x\b/)
        const requestedScale = scaleMatch ? Number(scaleMatch[1]) : null
        const sendAsDoc = /--?(?:doc|file|hdfile)\b/.test(rawArgs)
        const mode = (cmd === 'hdr' || /\b(?:hdr|ultra|tajam)\b/.test(rawArgs))
            ? 'hdr'
            : (/\b(?:halus|smooth)\b/.test(rawArgs) ? 'halus' : 'hd')

        const result = await enhancePhotoHd(extracted.buffer, { mode, requestedScale })
        const caption = [
            `✨ *Foto Berhasil Di-${mode === 'hdr' ? 'HDR' : 'HD'}-kan!*`,
            `> Mode: *${result.modeLabel}*`,
            `> Resolusi: *${result.origW}×${result.origH}* → *${result.newW}×${result.newH}*`
        ].join('\n')

        if (sendAsDoc) {
            await sock.sendMessage(from, {
                document: result.buffer,
                mimetype: 'image/jpeg',
                fileName: `${mode}-hd-${result.newW}x${result.newH}.jpg`,
                caption
            }, { quoted: msg })
        } else {
            await sock.sendMessage(from, {
                image: result.buffer,
                caption
            }, { quoted: msg })
        }
        await reactSafe(sock, from, msg, '✅')
    } catch (err) {
        await reactSafe(sock, from, msg, '❌')
        await sock.sendMessage(from, {
            text: `⚠️ Gagal memproses HD foto: ${err?.message || 'terjadi kesalahan'}`
        }, { quoted: msg })
    }
}

export async function stylePhotoCommand({ sock, msg, from, cmd = 'editfoto', args = [], unwrappedMsg = null }) {
    const argList = Array.isArray(args) ? args : []
    const isGenericCmd = ['editfoto', 'stylefoto', 'efekfoto', 'filterfoto'].includes(cmd)

    let requestedStyle = isGenericCmd ? (argList[0] || '') : cmd
    let styleDef = resolvePhotoStyleKey(requestedStyle)

    if (isGenericCmd && !argList.length) {
        return photoStudioMenuCommand({ sock, msg, from })
    }

    if (isGenericCmd && !styleDef) {
        // Coba cari kecocokan di seluruh argumen (mis. ".editfoto style anime dong")
        for (const token of argList) {
            const hit = resolvePhotoStyleKey(token)
            if (hit) {
                styleDef = hit
                break
            }
        }
        if (!styleDef) {
            const validList = PHOTO_STYLE_DEFINITIONS.map(s => `\`${s.key}\``).join(', ')
            return sock.sendMessage(from, {
                text: `🎨 Gaya *${argList.join(' ')}* belum tersedia.\n> Pilih gaya berikut: ${validList}\n> Contoh: \`.toanime\` atau \`.editfoto cyberpunk\``
            }, { quoted: msg })
        }
    }

    if (!styleDef) styleDef = PHOTO_STYLE_DEFINITIONS[0]

    const extracted = await extractPhotoBufferFromMsg(sock, msg, unwrappedMsg).catch(() => null)
    if (!extracted) {
        return sock.sendMessage(from, {
            text: buildNeedPhotoHint(isGenericCmd ? `.${cmd} ${styleDef.key}` : `.${cmd}`, `Edit Foto Gaya ${styleDef.label}`)
        }, { quoted: msg })
    }

    await reactSafe(sock, from, msg, '🎨')
    try {
        const result = await stylizePhoto(extracted.buffer, styleDef.key)
        await sock.sendMessage(from, {
            image: result.buffer,
            caption: [
                `🎨 *Edit Foto Selesai!*`,
                `> Gaya: *${result.style.label}*`
            ].join('\n')
        }, { quoted: msg })
        await reactSafe(sock, from, msg, '✅')
    } catch (err) {
        await reactSafe(sock, from, msg, '❌')
        await sock.sendMessage(from, {
            text: `⚠️ Gagal mengedit gaya foto: ${err?.message || 'terjadi kesalahan'}`
        }, { quoted: msg })
    }
}

export async function polaroidPhotoCommand({ sock, msg, from, args = [], unwrappedMsg = null }) {
    const raw = (Array.isArray(args) ? args : []).join(' ').trim()
    const dark = /--?(?:gelap|dark)\b/i.test(raw)
    const caption = raw.replace(/--?(?:gelap|dark)\b/gi, '').trim()

    const extracted = await extractPhotoBufferFromMsg(sock, msg, unwrappedMsg).catch(() => null)
    if (!extracted) {
        return sock.sendMessage(from, {
            text: [
                buildNeedPhotoHint('.polaroid Kenangan Manis', 'Bingkai Polaroid Studio'),
                '> Tambah `--gelap` di belakang untuk frame tema gelap.'
            ].join('\n')
        }, { quoted: msg })
    }

    await reactSafe(sock, from, msg, '⏳')
    try {
        const res = await createPolaroidPhoto(extracted.buffer, { caption, dark })
        await sock.sendMessage(from, {
            image: res.buffer,
            caption: `🖼️ *Polaroid Berhasil Dibuat*\n> Caption: *${res.caption}*${dark ? ' · Tema Gelap' : ''}`
        }, { quoted: msg })
        await reactSafe(sock, from, msg, '✅')
    } catch (err) {
        await reactSafe(sock, from, msg, '❌')
        await sock.sendMessage(from, { text: `⚠️ Gagal membuat polaroid: ${err?.message}` }, { quoted: msg })
    }
}

export async function kolasePhotoCommand({ sock, msg, from, args = [], unwrappedMsg = null }) {
    const layoutArg = (Array.isArray(args) ? args : []).join(' ').toLowerCase().trim() || 'auto'
    await reactSafe(sock, from, msg, '⏳')
    try {
        const { buffers, clearQueue } = await extractMultiPhotoBuffers(sock, msg, from, unwrappedMsg, 6)
        if (buffers.length < 2) {
            await reactSafe(sock, from, msg, '📸')
            return sock.sendMessage(from, {
                text: [
                    '🧩 *Kolase / Grid Foto (.kolase)*',
                    '> Kirim *2 sampai 6 foto* berturut-turut di chat ini, lalu ketik `.kolase` (atau `.kolase 1x2` / `.kolase 2x1`).',
                    `> Saat ini baru terdeteksi *${buffers.length}* foto.`
                ].join('\n')
            }, { quoted: msg })
        }

        const res = await createPhotoCollage(buffers, { layout: layoutArg })
        clearQueue?.()
        await sock.sendMessage(from, {
            image: res.buffer,
            caption: `🧩 *Kolase ${res.count} Foto Selesai!*\n> Grid: *${res.cols}×${res.rows}* · ${res.width}×${res.height}px`
        }, { quoted: msg })
        await reactSafe(sock, from, msg, '✅')
    } catch (err) {
        await reactSafe(sock, from, msg, '❌')
        await sock.sendMessage(from, { text: `⚠️ Gagal membuat kolase: ${err?.message}` }, { quoted: msg })
    }
}

export async function cropPhotoCommand({ sock, msg, from, cmd = 'crop', args = [], unwrappedMsg = null }) {
    const ratioArg = ['bulat', 'circle', 'lingkaran'].includes(cmd)
        ? 'bulat'
        : (cmd === 'square' ? '1:1' : ((Array.isArray(args) ? args[0] : '') || '1:1'))

    const extracted = await extractPhotoBufferFromMsg(sock, msg, unwrappedMsg).catch(() => null)
    if (!extracted) {
        return sock.sendMessage(from, {
            text: [
                buildNeedPhotoHint(`.${cmd} ${cmd === 'crop' ? '1:1' : ''}`.trim(), 'Potong / Crop Foto'),
                '> Pilihan rasio `.crop`: `1:1`, `4:5`, `16:9`, `9:16`, `3:4`, `4:3`, `bulat`'
            ].join('\n')
        }, { quoted: msg })
    }

    await reactSafe(sock, from, msg, '⏳')
    try {
        const res = await cropPhoto(extracted.buffer, ratioArg)
        if (res.isPng) {
            await sock.sendMessage(from, {
                document: res.buffer,
                mimetype: 'image/png',
                fileName: `crop-bulat-${Date.now()}.png`,
                caption: `✂️ *Foto Crop Bulat (PNG Transparan)*\n> Ukuran: *${res.width}×${res.height}px*\n> Tips: Reply hasil ini dengan \`.stkr\` kalau mau jadiin stiker bulat!`
            }, { quoted: msg })
        } else {
            await sock.sendMessage(from, {
                image: res.buffer,
                caption: `✂️ *Crop Foto Selesai*\n> ${res.label} · *${res.width}×${res.height}px*`
            }, { quoted: msg })
        }
        await reactSafe(sock, from, msg, '✅')
    } catch (err) {
        await reactSafe(sock, from, msg, '❌')
        await sock.sendMessage(from, { text: `⚠️ Gagal crop foto: ${err?.message}` }, { quoted: msg })
    }
}

export async function rotatePhotoCommand({ sock, msg, from, args = [], unwrappedMsg = null }) {
    const angleArg = (Array.isArray(args) ? args[0] : '') || '90'
    const extracted = await extractPhotoBufferFromMsg(sock, msg, unwrappedMsg).catch(() => null)
    if (!extracted) {
        return sock.sendMessage(from, {
            text: buildNeedPhotoHint('.rotate 90', 'Putar Foto (90 / 180 / 270 / kiri / kanan)')
        }, { quoted: msg })
    }

    await reactSafe(sock, from, msg, '⏳')
    try {
        const res = await rotatePhoto(extracted.buffer, angleArg)
        await sock.sendMessage(from, {
            image: res.buffer,
            caption: `🔄 *Foto Diputar ${res.angle}°* (${res.width}×${res.height}px)`
        }, { quoted: msg })
        await reactSafe(sock, from, msg, '✅')
    } catch (err) {
        await reactSafe(sock, from, msg, '❌')
        await sock.sendMessage(from, { text: `⚠️ Gagal memutar foto: ${err?.message}` }, { quoted: msg })
    }
}

export async function flipPhotoCommand({ sock, msg, from, args = [], unwrappedMsg = null }) {
    const dirArg = (Array.isArray(args) ? args[0] : '') || 'h'
    const extracted = await extractPhotoBufferFromMsg(sock, msg, unwrappedMsg).catch(() => null)
    if (!extracted) {
        return sock.sendMessage(from, {
            text: buildNeedPhotoHint('.flip h', 'Balik / Mirror Foto (`h` horizontal, `v` vertikal)')
        }, { quoted: msg })
    }

    await reactSafe(sock, from, msg, '⏳')
    try {
        const res = await flipPhoto(extracted.buffer, dirArg)
        await sock.sendMessage(from, {
            image: res.buffer,
            caption: `🪞 *Foto Dibalik (${res.direction})*`
        }, { quoted: msg })
        await reactSafe(sock, from, msg, '✅')
    } catch (err) {
        await reactSafe(sock, from, msg, '❌')
        await sock.sendMessage(from, { text: `⚠️ Gagal membalik foto: ${err?.message}` }, { quoted: msg })
    }
}

export async function blurPhotoCommand({ sock, msg, from, args = [], unwrappedMsg = null }) {
    const levelArg = (Array.isArray(args) ? args[0] : '') || '12'
    const extracted = await extractPhotoBufferFromMsg(sock, msg, unwrappedMsg).catch(() => null)
    if (!extracted) {
        return sock.sendMessage(from, {
            text: buildNeedPhotoHint('.blur 12', 'Blur / Sensor Foto (level 1–40)')
        }, { quoted: msg })
    }

    await reactSafe(sock, from, msg, '⏳')
    try {
        const res = await blurPhoto(extracted.buffer, levelArg)
        await sock.sendMessage(from, {
            image: res.buffer,
            caption: `🌫️ *Efek Blur Diterapkan* (kekuatan: *${res.sigma}*)`
        }, { quoted: msg })
        await reactSafe(sock, from, msg, '✅')
    } catch (err) {
        await reactSafe(sock, from, msg, '❌')
        await sock.sendMessage(from, { text: `⚠️ Gagal blur foto: ${err?.message}` }, { quoted: msg })
    }
}

export async function compressPhotoCommand({ sock, msg, from, args = [], unwrappedMsg = null }) {
    const targetArg = (Array.isArray(args) ? args[0] : '') || ''
    const extracted = await extractPhotoBufferFromMsg(sock, msg, unwrappedMsg).catch(() => null)
    if (!extracted) {
        return sock.sendMessage(from, {
            text: buildNeedPhotoHint('.kompres 120', 'Kompres Ukuran Foto (opsional target KB)')
        }, { quoted: msg })
    }

    await reactSafe(sock, from, msg, '⏳')
    try {
        const res = await compressPhoto(extracted.buffer, targetArg)
        const savedPct = res.origKb > 0 ? Math.max(0, Math.round(((res.origKb - res.newKb) / res.origKb) * 100)) : 0
        await sock.sendMessage(from, {
            document: res.buffer,
            mimetype: 'image/jpeg',
            fileName: `kompres-${res.newKb}kb.jpg`,
            caption: `🗜️ *Kompres Foto Selesai*\n> Ukuran: *${res.origKb} KB* → *${res.newKb} KB* (hemat ${savedPct}% · kualitas ${res.quality}%)`
        }, { quoted: msg })
        await reactSafe(sock, from, msg, '✅')
    } catch (err) {
        await reactSafe(sock, from, msg, '❌')
        await sock.sendMessage(from, { text: `⚠️ Gagal kompres foto: ${err?.message}` }, { quoted: msg })
    }
}

export async function resizePhotoCommand({ sock, msg, from, args = [], unwrappedMsg = null }) {
    const sizeArg = (Array.isArray(args) ? args.join(' ') : '') || ''
    const extracted = await extractPhotoBufferFromMsg(sock, msg, unwrappedMsg).catch(() => null)
    if (!extracted || !sizeArg.trim()) {
        return sock.sendMessage(from, {
            text: buildNeedPhotoHint('.resize 1080x1080', 'Ubah Dimensi Piksel Foto (cth: `.resize 1080x1080` atau `.resize 800`)')
        }, { quoted: msg })
    }

    await reactSafe(sock, from, msg, '⏳')
    try {
        const res = await resizePhoto(extracted.buffer, sizeArg)
        await sock.sendMessage(from, {
            image: res.buffer,
            caption: `📐 *Resize Selesai:* *${res.width}×${res.height} px*`
        }, { quoted: msg })
        await reactSafe(sock, from, msg, '✅')
    } catch (err) {
        await reactSafe(sock, from, msg, '❌')
        await sock.sendMessage(from, { text: `⚠️ ${err?.message || 'Gagal resize foto.'}` }, { quoted: msg })
    }
}

export async function watermarkPhotoCommand({ sock, msg, from, args = [], unwrappedMsg = null }) {
    const label = (Array.isArray(args) ? args.join(' ') : '').trim()
    const extracted = await extractPhotoBufferFromMsg(sock, msg, unwrappedMsg).catch(() => null)
    if (!extracted || !label) {
        return sock.sendMessage(from, {
            text: buildNeedPhotoHint('.wm Milik Stevia', 'Tambah Watermark Teks ke Foto')
        }, { quoted: msg })
    }

    await reactSafe(sock, from, msg, '⏳')
    try {
        const res = await watermarkPhoto(extracted.buffer, label)
        await sock.sendMessage(from, {
            image: res.buffer,
            caption: `🏷️ *Watermark Terpasang:* *${res.label}*`
        }, { quoted: msg })
        await reactSafe(sock, from, msg, '✅')
    } catch (err) {
        await reactSafe(sock, from, msg, '❌')
        await sock.sendMessage(from, { text: `⚠️ Gagal memasang watermark: ${err?.message}` }, { quoted: msg })
    }
}

export async function removeBgPhotoCommand({ sock, msg, from, unwrappedMsg = null }) {
    const extracted = await extractPhotoBufferFromMsg(sock, msg, unwrappedMsg).catch(() => null)
    if (!extracted) {
        return sock.sendMessage(from, {
            text: buildNeedPhotoHint('.hapusbg', 'Hapus Background Foto Jadi PNG Transparan')
        }, { quoted: msg })
    }

    await reactSafe(sock, from, msg, '⏳')
    try {
        const res = await removeBackgroundSimple(extracted.buffer)
        await sock.sendMessage(from, {
            document: res.buffer,
            mimetype: 'image/png',
            fileName: `tanpa-bg-${Date.now()}.png`,
            caption: [
                '🪄 *Background Foto Dihapus (PNG Transparan)*',
                `> Mode: *${res.engine || 'AI Segmentation'}* · Area dihapus: *${res.removedPercent}%* (${res.width}×${res.height}px)`,
                '> _Tips: Reply file ini dengan `.stkr` untuk langsung jadi stiker transparan!_'
            ].join('\n')
        }, { quoted: msg })
        await reactSafe(sock, from, msg, '✅')
    } catch (err) {
        await reactSafe(sock, from, msg, '❌')
        await sock.sendMessage(from, { text: `⚠️ Gagal menghapus background: ${err?.message}` }, { quoted: msg })
    }
}

export async function infoPhotoCommand({ sock, msg, from, unwrappedMsg = null }) {
    const extracted = await extractPhotoBufferFromMsg(sock, msg, unwrappedMsg).catch(() => null)
    if (!extracted) {
        return sock.sendMessage(from, {
            text: buildNeedPhotoHint('.infofoto', 'Cek Resolusi, Ukuran & Palet Warna Dominan Foto')
        }, { quoted: msg })
    }

    await reactSafe(sock, from, msg, '🎨')
    try {
        const res = await analyzePhotoInfoCard(extracted.buffer)
        await sock.sendMessage(from, {
            image: res.buffer,
            caption: [
                '🎨 *Info Foto & Palet Warna Dominan*',
                `> Resolusi: *${res.width}×${res.height} px* (${res.mp} MP · rasio ${res.ratioStr})`,
                `> Format & Ukuran: *${res.format}* · *${res.sizeLabel}*`,
                `> Palet HEX: \`${res.palette.join('` · `')}\``
            ].join('\n')
        }, { quoted: msg })
        await reactSafe(sock, from, msg, '✅')
    } catch (err) {
        await reactSafe(sock, from, msg, '❌')
        await sock.sendMessage(from, { text: `⚠️ Gagal menganalisa foto: ${err?.message}` }, { quoted: msg })
    }
}

export async function generateAiImageCommand({ sock, msg, from, args = [], rawPrompt = '' }) {
    const input = (rawPrompt || (Array.isArray(args) ? args.join(' ') : '')).trim()
    if (!input) {
        return sock.sendMessage(from, {
            text: [
                '🎨 *Generate Gambar AI Lokal (`.gambar` / `.imagine`)*',
                '> Contoh: `.gambar kucing astronot di bulan --ghibli`',
                '> Contoh natural: `stevia buatin gambar gadis anime di taman sakura`',
                '> Gaya: `--anime`, `--ghibli`, `--manhwa`, `--shinkai`, `--3d`, `--kartun`, `--sketsa`, `--real`',
                '> Rasio: `--kotak` (1:1), `--potret` (4:5), `--lanskap` (5:4)'
            ].join('\n')
        }, { quoted: msg })
    }

    await reactSafe(sock, from, msg, '🎨')
    try {
        const result = await generateLocalSdImage(input)
        await sock.sendMessage(from, {
            image: result.buffer,
            caption: [
                '🎨 *Gambar AI Selesai!*',
                `> Prompt: *${result.prompt.slice(0, 140)}*`,
                `> Gaya: *${result.styleLabel}*`
            ].join('\n')
        }, { quoted: msg })
        await reactSafe(sock, from, msg, '✅')
    } catch (err) {
        await reactSafe(sock, from, msg, '❌')
        await sock.sendMessage(from, {
            text: `⚠️ Gagal membuat gambar AI: ${err?.message || 'terjadi kesalahan'}`
        }, { quoted: msg })
    }
}

export async function generateAiStickerCommand({ sock, msg, from, args = [], rawPrompt = '' }) {
    const input = (rawPrompt || (Array.isArray(args) ? args.join(' ') : '')).trim()
    if (!input) {
        return sock.sendMessage(from, {
            text: [
                '🪄 *Stiker AI Transparan (`.stikerai` / `.stkrai`)*',
                '> Contoh: `.stikerai kucing lucu pakai kacamata hitam`',
                '> Contoh gaya: `.stikerai kelinci nangis --ghibli`',
                '> Gaya: `--anime`, `--ghibli`, `--manhwa`, `--3d`, `--kartun`, `--sketsa`'
            ].join('\n')
        }, { quoted: msg })
    }

    await reactSafe(sock, from, msg, '⏳')
    try {
        const result = await generateLocalAiSticker(input)
        await sock.sendMessage(from, {
            sticker: result.buffer
        }, { quoted: msg })
        await reactSafe(sock, from, msg, '✅')
    } catch (err) {
        await reactSafe(sock, from, msg, '❌')
        await sock.sendMessage(from, {
            text: `⚠️ Gagal membuat stiker AI: ${err?.message || 'terjadi kesalahan'}`
        }, { quoted: msg })
    }
}

