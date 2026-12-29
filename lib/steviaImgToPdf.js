import sharp from 'sharp';
import { downloadMediaMessage, extractMessageContent } from '@whiskeysockets/baileys';

const RECENT_BUFFER_TTL_MS = 15 * 60 * 1000; // 15 menit
const MAX_RECENT_PHOTOS = 20;
const SESSION_TTL_MS = 15 * 60 * 1000;

// Simpan metadata ringan imageMessage (hampir 0 RAM, diunduh hanya saat user minta jadi PDF)
const recentPhotosMap = new Map();
// Sesi kumpul foto eksplisit: user bilang "stevia kumpulin foto jadi pdf" lalu kirim foto 1..N lalu "selesai"
const activePdfSessionMap = new Map();

function makeKey(chatId = '', senderJid = '') {
    const cleanSender = String(senderJid || '')
        .replace(/:.*/g, '')
        .replace(/@s\.whatsapp\.net$/i, '')
        .replace(/@lid$/i, '')
        .trim() || 'anon';
    return `${String(chatId || 'global')}:${cleanSender}`;
}

function pruneMap(map, ttlMs) {
    if (map.size <= 150) return;
    const now = Date.now();
    for (const [k, entry] of map.entries()) {
        const ts = Array.isArray(entry)
            ? (entry[entry.length - 1]?.ts || 0)
            : (entry?.updatedAt || 0);
        if (now - ts > ttlMs) map.delete(k);
    }
}

export function isPdfSessionActive(chatId, senderJid) {
    const key = makeKey(chatId, senderJid);
    const session = activePdfSessionMap.get(key);
    if (!session) return false;
    if (Date.now() - session.updatedAt > SESSION_TTL_MS) {
        activePdfSessionMap.delete(key);
        return false;
    }
    return true;
}

export function startPdfSession(chatId, senderJid, customTitle = '') {
    const key = makeKey(chatId, senderJid);
    // Sertakan foto terbaru yang baru saja dikirim dalam 2 menit terakhir kalau ada
    const now = Date.now();
    const recent = (recentPhotosMap.get(key) || [])
        .filter(item => now - item.ts <= 2 * 60 * 1000)
        .map(item => ({ ...item }));

    activePdfSessionMap.set(key, {
        items: recent,
        customTitle: String(customTitle || '').trim(),
        updatedAt: now
    });
    pruneMap(activePdfSessionMap, SESSION_TTL_MS);
    return recent.length;
}

export function cancelPdfSession(chatId, senderJid) {
    const key = makeKey(chatId, senderJid);
    const had = activePdfSessionMap.has(key);
    activePdfSessionMap.delete(key);
    return had;
}

export function recordIncomingUserPhoto({ chatId, senderJid, msg, unwrappedMsg }) {
    const imgMsg = unwrappedMsg?.imageMessage;
    if (!imgMsg || !msg?.key?.id) return { inSession: false, sessionCount: 0 };

    const key = makeKey(chatId, senderJid);
    const now = Date.now();
    const entry = {
        id: msg.key.id,
        ts: now,
        downloadable: {
            key: msg.key,
            message: { imageMessage: imgMsg }
        }
    };

    const existing = (recentPhotosMap.get(key) || [])
        .filter(it => now - it.ts <= RECENT_BUFFER_TTL_MS && it.id !== entry.id);
    existing.push(entry);
    recentPhotosMap.set(key, existing.slice(-MAX_RECENT_PHOTOS));
    pruneMap(recentPhotosMap, RECENT_BUFFER_TTL_MS);

    const session = activePdfSessionMap.get(key);
    if (session && now - session.updatedAt <= SESSION_TTL_MS) {
        if (!session.items.some(it => it.id === entry.id)) {
            session.items.push(entry);
        }
        session.items = session.items.slice(-MAX_RECENT_PHOTOS);
        session.updatedAt = now;
        return { inSession: true, sessionCount: session.items.length };
    }

    return { inSession: false, sessionCount: 0 };
}

export function collectPhotoSourcesForPdf({ chatId, senderJid, msg, unwrappedMsg }) {
    const key = makeKey(chatId, senderJid);
    const now = Date.now();
    const collected = [];
    const seenIds = new Set();

    const pushItem = (id, downloadable) => {
        if (!downloadable) return;
        const safeId = id || `${Date.now()}_${Math.random()}`;
        if (seenIds.has(safeId)) return;
        seenIds.add(safeId);
        collected.push({ id: safeId, downloadable });
    };

    // 1) Kalau ada sesi kumpul aktif, ambil semua foto di sesi
    const session = activePdfSessionMap.get(key);
    if (session && now - session.updatedAt <= SESSION_TTL_MS) {
        for (const it of session.items) pushItem(it.id, it.downloadable);
    }

    // 2) Ambil foto berurutan terbaru dari user di chat ini (mis. kirim 3 foto dulu baru bilang "stevia jadiin pdf")
    const recent = (recentPhotosMap.get(key) || []).filter(it => now - it.ts <= RECENT_BUFFER_TTL_MS);
    if (collected.length === 0) {
        for (const it of recent) pushItem(it.id, it.downloadable);
    }

    // 3) Cek foto yang sedang di-reply
    const content = extractMessageContent(msg?.message) || msg?.message || {};
    const ctx =
        content?.extendedTextMessage?.contextInfo ||
        content?.imageMessage?.contextInfo ||
        msg?.message?.extendedTextMessage?.contextInfo ||
        null;
    const rawQuoted = ctx?.quotedMessage || null;
    const quoted = rawQuoted ? (extractMessageContent(rawQuoted) || rawQuoted) : null;
    if (quoted?.imageMessage) {
        pushItem(ctx?.stanzaId, {
            key: {
                remoteJid: chatId,
                id: ctx?.stanzaId,
                participant: ctx?.participant
            },
            message: { imageMessage: quoted.imageMessage }
        });
    }

    // 4) Cek foto yang langsung dilampirkan pada pesan perintah sekarang
    if (unwrappedMsg?.imageMessage && msg?.key?.id) {
        pushItem(msg.key.id, {
            key: msg.key,
            message: { imageMessage: unwrappedMsg.imageMessage }
        });
    }

    return {
        items: collected,
        customTitle: session?.customTitle || ''
    };
}

export function clearConsumedPdfPhotos(chatId, senderJid) {
    const key = makeKey(chatId, senderJid);
    activePdfSessionMap.delete(key);
    recentPhotosMap.delete(key);
}

async function downloadBufferFromMessage(sock, downloadable) {
    const stream = await downloadMediaMessage(downloadable, 'stream', {}, { logger: sock?.logger });
    const chunks = [];
    for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
}

/**
 * Gabungkan daftar buffer gambar (JPG/PNG/WebP) menjadi dokumen PDF multi-halaman
 * memakai JPEG /DCTDecode baseline + margin rapi seukuran A4.
 */
export async function imagesToPdfBuffer(imageBuffers = []) {
    if (!Array.isArray(imageBuffers) || imageBuffers.length === 0) {
        throw new Error('Tidak ada gambar untuk digabung menjadi PDF.');
    }

    const preparedPages = [];
    for (const rawBuf of imageBuffers) {
        if (!rawBuf || !rawBuf.length) continue;
        const { data: jpgBuf, info } = await sharp(rawBuf)
            .rotate()
            .flatten({ background: '#ffffff' })
            .resize({ width: 1654, height: 2339, fit: 'inside', withoutEnlargement: true })
            .jpeg({ quality: 88, mozjpeg: false })
            .toBuffer({ resolveWithObject: true });

        if (!info?.width || !info?.height) continue;

        const isLandscape = info.width > info.height * 1.08;
        const pageW = isLandscape ? 841.89 : 595.28;
        const pageH = isLandscape ? 595.28 : 841.89;
        const margin = 18;
        const availW = pageW - margin * 2;
        const availH = pageH - margin * 2;
        const scale = Math.min(availW / info.width, availH / info.height);
        const drawW = +(info.width * scale).toFixed(2);
        const drawH = +(info.height * scale).toFixed(2);
        const posX = +((pageW - drawW) / 2).toFixed(2);
        const posY = +((pageH - drawH) / 2).toFixed(2);

        preparedPages.push({
            jpgBuf,
            imgW: info.width,
            imgH: info.height,
            pageW: +pageW.toFixed(2),
            pageH: +pageH.toFixed(2),
            drawW,
            drawH,
            posX,
            posY
        });
    }

    if (preparedPages.length === 0) {
        throw new Error('Gambar tidak valid atau gagal diproses.');
    }

    // PDF object layout:
    // 1: Catalog, 2: Pages
    // Per page i (0-based):
    //   pageObj = 3 + i * 3
    //   imgObj  = 4 + i * 3
    //   cntObj  = 5 + i * 3
    const parts = [];
    let byteLen = 0;
    const offsets = [0]; // index 0 unused (free entry)

    const pushBuf = (b) => {
        parts.push(b);
        byteLen += b.length;
    };
    const pushStr = (s) => pushBuf(Buffer.from(s, 'latin1'));

    pushStr('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

    const startObj = (objNum) => {
        offsets[objNum] = byteLen;
        pushStr(`${objNum} 0 obj\n`);
    };

    const pageIds = preparedPages.map((_, i) => `${3 + i * 3} 0 R`).join(' ');

    startObj(1);
    pushStr('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

    startObj(2);
    pushStr(`<< /Type /Pages /Kids [${pageIds}] /Count ${preparedPages.length} >>\nendobj\n`);

    preparedPages.forEach((p, i) => {
        const pageObj = 3 + i * 3;
        const imgObj = 4 + i * 3;
        const cntObj = 5 + i * 3;
        const imgName = `/Im${i + 1}`;

        startObj(pageObj);
        pushStr(
            `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.pageW} ${p.pageH}] ` +
            `/Resources << /XObject << ${imgName} ${imgObj} 0 R >> >> ` +
            `/Contents ${cntObj} 0 R >>\nendobj\n`
        );

        startObj(imgObj);
        pushStr(
            `<< /Type /XObject /Subtype /Image /Width ${p.imgW} /Height ${p.imgH} ` +
            `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpgBuf.length} >>\nstream\n`
        );
        pushBuf(p.jpgBuf);
        pushStr('\nendstream\nendobj\n');

        const contentStream = `q\n${p.drawW} 0 0 ${p.drawH} ${p.posX} ${p.posY} cm\n${imgName} Do\nQ\n`;
        startObj(cntObj);
        pushStr(`<< /Length ${Buffer.byteLength(contentStream, 'latin1')} >>\nstream\n${contentStream}endstream\nendobj\n`);
    });

    const totalObjs = 2 + preparedPages.length * 3;
    const xrefOffset = byteLen;
    pushStr(`xref\n0 ${totalObjs + 1}\n0000000000 65535 f \n`);
    for (let id = 1; id <= totalObjs; id++) {
        pushStr(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
    }
    pushStr(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

    return {
        buffer: Buffer.concat(parts),
        pageCount: preparedPages.length
    };
}

export async function buildPdfFromCollectedItems(sock, items = []) {
    const buffers = [];
    for (const item of items) {
        try {
            const buf = await downloadBufferFromMessage(sock, item.downloadable);
            if (buf?.length) buffers.push(buf);
        } catch {}
    }
    if (!buffers.length) {
        throw new Error('Foto tidak bisa diunduh (mungkin sudah kedaluwarsa). Coba kirim ulang fotonya ya.');
    }
    return await imagesToPdfBuffer(buffers);
}
