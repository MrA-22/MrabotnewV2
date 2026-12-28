import axios from 'axios';
import * as cheerio from 'cheerio';

const HTTP_HEADERS = {
    'User-Agent': 'SteviaBot/1.0 (https://github.com/MrA-22/Mrabotnewv2)'
};

const MAX_DOWNLOAD_BYTES = 35 * 1024 * 1024; // 35 MB safety cap for WhatsApp

function stripHtml(text = '') {
    return String(text || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/\s+/g, ' ')
        .trim();
}

function truncate(text = '', max = 180) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    return clean.length > max ? `${clean.slice(0, max - 3).trim()}...` : clean;
}

function sanitizeFileName(name = 'dokumen') {
    return String(name || 'dokumen')
        .replace(/[\p{Extended_Pictographic}\u200d\ufe0f]+/gu, '')
        .replace(/[\\/:*?"<>|]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 70) || 'dokumen';
}

/* ===================== PURE-JS MULTI-PAGE PDF GENERATOR ===================== */

function toPdfAscii(text = '') {
    return String(text || '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .replace(/[\u2018\u2019\u2032]/g, "'")
        .replace(/[\u201C\u201D\u2033]/g, '"')
        .replace(/[\u2013\u2014]/g, '-')
        .replace(/\u2026/g, '...')
        .replace(/\u2022/g, '-')
        .replace(/\u00A0/g, ' ')
        .replace(/[^\x20-\x7E\n]/g, '');
}

function pdfEscape(str = '') {
    return String(str || '')
        .replace(/\\/g, '\\\\')
        .replace(/\(/g, '\\(')
        .replace(/\)/g, '\\)');
}

function wrapTextToLines(text = '', maxChars = 84) {
    const rawLines = toPdfAscii(text).split('\n');
    const out = [];
    for (const raw of rawLines) {
        const line = raw.trimEnd();
        if (!line.trim()) {
            out.push('');
            continue;
        }
        const words = line.split(/\s+/);
        let current = '';
        for (const w of words) {
            if (!current) {
                current = w.length > maxChars ? w.slice(0, maxChars) : w;
                let rest = w.length > maxChars ? w.slice(maxChars) : '';
                while (rest.length > 0) {
                    out.push(current);
                    current = rest.slice(0, maxChars);
                    rest = rest.slice(maxChars);
                }
            } else if (current.length + 1 + w.length <= maxChars) {
                current += ' ' + w;
            } else {
                out.push(current);
                current = w.length > maxChars ? w.slice(0, maxChars) : w;
                let rest = w.length > maxChars ? w.slice(maxChars) : '';
                while (rest.length > 0) {
                    out.push(current);
                    current = rest.slice(0, maxChars);
                    rest = rest.slice(maxChars);
                }
            }
        }
        if (current) out.push(current);
    }
    return out;
}

export function generateSimplePdfBuffer({
    title = 'Dokumen',
    subtitle = '',
    metaLines = [],
    bodyText = '',
    footerUrl = '',
    maxPages = 20
} = {}) {
    const pageW = 595; // A4 pt
    const pageH = 842;
    const marginX = 50;
    const topY = 792;
    const bottomY = 55;
    const bodyLineH = 14;

    // Build styled line queue: { text, font: 'F1'|'F2', size, step }
    const entries = [];
    for (const l of wrapTextToLines(title, 54)) {
        entries.push({ text: l, font: 'F2', size: 15, step: 20 });
    }
    if (subtitle) {
        for (const l of wrapTextToLines(subtitle, 78)) {
            entries.push({ text: l, font: 'F1', size: 10, step: 14 });
        }
    }
    if (metaLines.length) {
        entries.push({ text: '', font: 'F1', size: 10, step: 8 });
        for (const m of metaLines) {
            for (const l of wrapTextToLines(m, 82)) {
                entries.push({ text: l, font: 'F1', size: 9.5, step: 13 });
            }
        }
    }
    entries.push({ text: '------------------------------------------------------------------------------------', font: 'F1', size: 9, step: 14 });

    for (const l of wrapTextToLines(bodyText, 84)) {
        if (!l) {
            entries.push({ text: '', font: 'F1', size: 10.5, step: 9 });
        } else if (/^==.*==$/.test(l.trim())) {
            entries.push({ text: '', font: 'F1', size: 10, step: 6 });
            entries.push({ text: l.replace(/=+/g, '').trim(), font: 'F2', size: 11.5, step: 16 });
        } else {
            entries.push({ text: l, font: 'F1', size: 10.5, step: bodyLineH });
        }
    }

    if (footerUrl) {
        entries.push({ text: '', font: 'F1', size: 10, step: 12 });
        entries.push({ text: '------------------------------------------------------------------------------------', font: 'F1', size: 9, step: 13 });
        for (const l of wrapTextToLines(`Sumber: ${footerUrl}`, 86)) {
            entries.push({ text: l, font: 'F1', size: 9, step: 12 });
        }
    }

    // Paginate
    const pages = [];
    let page = [];
    let y = topY;
    for (const e of entries) {
        if (y - e.step < bottomY) {
            pages.push(page);
            if (pages.length >= maxPages) {
                page = null;
                break;
            }
            page = [];
            y = topY;
        }
        page.push({ ...e, y });
        y -= e.step;
    }
    if (page && page.length) pages.push(page);
    if (!pages.length) pages.push([{ text: toPdfAscii(title), font: 'F2', size: 14, y: topY }]);

    // Assemble PDF objects
    // 1: Catalog, 2: Pages, 3: Font F1 (Helvetica), 4: Font F2 (Helvetica-Bold)
    // Per page i: pageObj (5 + 2*i), contentObj (6 + 2*i)
    const objects = [];
    const pageRefs = pages.map((_, i) => `${5 + 2 * i} 0 R`).join(' ');
    objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
    objects.push(`2 0 obj\n<< /Type /Pages /Kids [ ${pageRefs} ] /Count ${pages.length} >>\nendobj\n`);
    objects.push(`3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n`);
    objects.push(`4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n`);

    pages.forEach((p, idx) => {
        const pageObjNum = 5 + 2 * idx;
        const contentObjNum = 6 + 2 * idx;
        const cmds = [];
        for (const item of p) {
            if (!item.text) continue;
            cmds.push(`BT /${item.font} ${item.size} Tf 1 0 0 1 ${marginX} ${item.y} Tm (${pdfEscape(item.text)}) Tj ET`);
        }
        cmds.push(`BT /F1 8 Tf 1 0 0 1 ${marginX} 32 Tm (Halaman ${idx + 1} / ${pages.length}) Tj ET`);
        const stream = cmds.join('\n');
        const streamBytes = Buffer.byteLength(stream, 'latin1');

        objects.push(
            `${pageObjNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjNum} 0 R >>\nendobj\n`
        );
        objects.push(
            `${contentObjNum} 0 obj\n<< /Length ${streamBytes} >>\nstream\n${stream}\nendstream\nendobj\n`
        );
    });

    const header = '%PDF-1.4\n';
    const chunks = [Buffer.from(header, 'latin1')];
    const offsets = [0];
    let pos = Buffer.byteLength(header, 'latin1');

    for (const obj of objects) {
        offsets.push(pos);
        const buf = Buffer.from(obj, 'latin1');
        chunks.push(buf);
        pos += buf.length;
    }

    const xrefPos = pos;
    let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= objects.length; i++) {
        xref += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
    }
    const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
    chunks.push(Buffer.from(xref + trailer, 'latin1'));
    return Buffer.concat(chunks);
}

/* ===================== BUKU (Open Library + Google Books) ===================== */

export async function searchBooksKeyless(query, limit = 5) {
    const q = String(query || '').trim();
    if (!q) return [];

    const results = [];
    const seen = new Set();

    const addBook = (item) => {
        if (!item?.title) return;
        const key = `${item.title.toLowerCase().trim()}|${String(item.authors?.[0] || '').toLowerCase().trim()}`;
        if (seen.has(key)) return;
        seen.add(key);
        results.push(item);
    };

    // 1) Open Library Search API (keyless, fast, reliable)
    try {
        const res = await axios.get('https://openlibrary.org/search.json', {
            params: { q, limit: Math.max(limit + 3, 6) },
            headers: HTTP_HEADERS,
            timeout: 10_000
        });
        const docs = Array.isArray(res.data?.docs) ? res.data.docs : [];
        for (const d of docs) {
            const title = String(d?.title || '').trim();
            if (!title) continue;
            const authors = Array.isArray(d?.author_name) ? d.author_name.slice(0, 2) : [];
            const year = d?.first_publish_year || null;
            const pages = d?.number_of_pages_median || null;
            const rating = typeof d?.ratings_average === 'number' ? d.ratings_average.toFixed(1) : null;
            const workKey = d?.key || '';
            const iaId = Array.isArray(d?.ia) && d.ia.length ? d.ia[0] : '';
            const isPublic = d?.ebook_access === 'public' && Boolean(iaId);
            const link = workKey
                ? `https://openlibrary.org${workKey}`
                : (iaId ? `https://archive.org/details/${iaId}` : '');
            const readLink = isPublic ? `https://archive.org/details/${iaId}` : '';

            addBook({
                title,
                authors,
                year,
                pages,
                rating,
                description: Array.isArray(d?.first_sentence) ? truncate(d.first_sentence[0], 180) : '',
                workKey,
                iaId,
                publicEbook: isPublic,
                subjects: Array.isArray(d?.subject) ? d.subject.slice(0, 6) : [],
                link,
                readLink,
                source: 'Open Library'
            });
            if (results.length >= limit) break;
        }
    } catch (err) {
        console.warn('⚠️ Open Library error:', err.response?.status || err.message);
    }

    // 2) Google Books fallback / enrichment (keyless public endpoint)
    if (results.length < limit) {
        try {
            const res = await axios.get('https://www.googleapis.com/books/v1/volumes', {
                params: { q, maxResults: limit },
                headers: HTTP_HEADERS,
                timeout: 10_000
            });
            const items = Array.isArray(res.data?.items) ? res.data.items : [];
            for (const it of items) {
                const info = it?.volumeInfo || {};
                const title = String(info.title || '').trim();
                if (!title) continue;
                const fullDesc = stripHtml(info.description || '');
                addBook({
                    title,
                    authors: Array.isArray(info.authors) ? info.authors.slice(0, 2) : [],
                    year: info.publishedDate ? String(info.publishedDate).slice(0, 4) : null,
                    pages: info.pageCount || null,
                    rating: typeof info.averageRating === 'number' ? info.averageRating.toFixed(1) : null,
                    description: truncate(fullDesc, 160),
                    fullDescription: fullDesc,
                    workKey: '',
                    iaId: '',
                    publicEbook: false,
                    pdfDownloadUrl: it?.accessInfo?.pdf?.isAvailable && it?.accessInfo?.pdf?.downloadLink
                        ? it.accessInfo.pdf.downloadLink
                        : '',
                    subjects: Array.isArray(info.categories) ? info.categories.slice(0, 5) : [],
                    link: info.previewLink || info.infoLink || '',
                    readLink: info.accessInfo?.webReaderLink || '',
                    source: 'Google Books'
                });
                if (results.length >= limit) break;
            }
        } catch (err) {
            console.warn('⚠️ Google Books error:', err.response?.status || err.message);
        }
    }

    return results.slice(0, limit);
}

export function formatBooksReply(query, books = []) {
    if (!books.length) {
        const enc = encodeURIComponent(query);
        return `╭──📚 *PENCARIAN BUKU* ──⬣
│ 🔍 Hasil untuk *${query}* belum ketemu di katalog langsung.
│ 🌐 Coba cek manual di:
│ • Open Library: https://openlibrary.org/search?q=${enc}
│ • Google Books: https://books.google.com/books?q=${enc}
╰⬣`;
    }

    const lines = books.map((b, i) => {
        const meta = [
            b.authors?.length ? b.authors.join(', ') : '',
            b.year ? String(b.year) : '',
            b.pages ? `${b.pages} hlm` : '',
            b.rating ? `⭐ ${b.rating}` : ''
        ].filter(Boolean).join(' · ');
        const tag = b.publicEbook ? ' 📄[PDF Penuh]' : ' 📝[Ringkasan PDF]';

        const parts = [`│ *${i + 1}. ${b.title}*${tag}`];
        if (meta) parts.push(`│    👤 ${meta}`);
        if (b.description) parts.push(`│    📝 ${truncate(b.description, 130)}`);
        if (b.readLink) parts.push(`│    📖 Baca: ${b.readLink}`);
        else if (b.link) parts.push(`│    🔗 Info: ${b.link}`);
        return parts.join('\n');
    }).join('\n│\n');

    return `╭──📚 *HASIL CARI BUKU* ──⬣
│ 🔎 Kata kunci: *${query}*
│
${lines}
╰⬣

💡 *Reply pesan ini dengan angka 1 - ${books.length}* untuk mendownload buku/ringkasan PDF!`;
}

async function tryDownloadBinaryPdf(url) {
    if (!url || !/^https?:\/\//i.test(url)) return null;
    try {
        const res = await axios.get(url, {
            responseType: 'arraybuffer',
            timeout: 25_000,
            maxRedirects: 5,
            maxContentLength: MAX_DOWNLOAD_BYTES,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
                Accept: 'application/pdf,application/octet-stream,*/*'
            }
        });
        const buf = Buffer.from(res.data);
        if (buf.length < 1500) return null;
        if (buf.slice(0, 5).toString('latin1') === '%PDF-') {
            return buf;
        }
    } catch {}
    return null;
}

export async function downloadBookDocument(book) {
    const safeTitle = sanitizeFileName(book?.title || 'buku');

    // 1) If public-domain Internet Archive ebook exists, try downloading the REAL PDF
    if (book?.publicEbook && book?.iaId) {
        try {
            const metaRes = await axios.get(`https://archive.org/metadata/${encodeURIComponent(book.iaId)}`, {
                headers: HTTP_HEADERS,
                timeout: 12_000
            });
            const files = Array.isArray(metaRes.data?.files) ? metaRes.data.files : [];
            const pdfFile = files
                .filter(f => f?.name && /\.pdf$/i.test(f.name) && Number(f.size || 0) > 10_000 && Number(f.size || 0) <= MAX_DOWNLOAD_BYTES)
                .sort((a, b) => Number(a.size || 0) - Number(b.size || 0))[0];

            if (pdfFile?.name) {
                const dlUrl = `https://archive.org/download/${encodeURIComponent(book.iaId)}/${encodeURIComponent(pdfFile.name)}`;
                const pdfBuf = await tryDownloadBinaryPdf(dlUrl);
                if (pdfBuf) {
                    return {
                        buffer: pdfBuf,
                        fileName: `${safeTitle}.pdf`,
                        mimetype: 'application/pdf',
                        isFull: true,
                        caption: `📚 *${book.title}*${book.authors?.length ? `\n👤 ${book.authors.join(', ')}` : ''}${book.year ? ` (${book.year})` : ''}\n✅ File PDF penuh (Domain Publik · Internet Archive)\n🔗 ${book.readLink || book.link}`
                    };
                }
            }
        } catch (err) {
            console.warn('⚠️ Internet Archive PDF error:', err.message);
        }
    }

    // 2) Google Books public PDF download link (if available)
    if (book?.pdfDownloadUrl) {
        const pdfBuf = await tryDownloadBinaryPdf(book.pdfDownloadUrl);
        if (pdfBuf) {
            return {
                buffer: pdfBuf,
                fileName: `${safeTitle}.pdf`,
                mimetype: 'application/pdf',
                isFull: true,
                caption: `📚 *${book.title}*\n✅ File PDF tersedia dari Google Books\n🔗 ${book.link}`
            };
        }
    }

    // 3) Otherwise fetch full Open Library work description & build clean summary/info PDF
    let fullDesc = book?.fullDescription || book?.description || '';
    let subjects = Array.isArray(book?.subjects) ? [...book.subjects] : [];
    if (book?.workKey) {
        try {
            const wRes = await axios.get(`https://openlibrary.org${book.workKey}.json`, {
                headers: HTTP_HEADERS,
                timeout: 10_000
            });
            const rawDesc = wRes.data?.description;
            const parsedDesc = typeof rawDesc === 'string' ? rawDesc : (rawDesc?.value || '');
            if (parsedDesc && parsedDesc.trim().length > fullDesc.length) {
                fullDesc = stripHtml(parsedDesc);
            }
            if (!subjects.length && Array.isArray(wRes.data?.subjects)) {
                subjects = wRes.data.subjects.slice(0, 8);
            }
        } catch {}
    }

    const metaLines = [
        book.authors?.length ? `Penulis     : ${book.authors.join(', ')}` : '',
        book.year ? `Tahun Terbit: ${book.year}` : '',
        book.pages ? `Jumlah Hlm  : ${book.pages}` : '',
        book.rating ? `Rating      : ${book.rating} / 5` : '',
        subjects.length ? `Topik       : ${subjects.slice(0, 6).join(', ')}` : '',
        `Sumber Data : ${book.source || 'Open Library'}`
    ].filter(Boolean);

    const enc = encodeURIComponent(book.title || '');
    const bodyLines = [
        '== Ringkasan & Informasi Buku ==',
        fullDesc || 'Sinopsis lengkap belum tersedia di katalog terbuka. Kamu bisa melihat pratinjau, ulasan pembaca, atau ketersediaan pinjam/beli melalui tautan resmi di bawah ini.',
        '',
        '== Akses Baca / Pinjam / Beli Resmi ==',
        book.readLink ? `- Baca Online (Gratis/Terbuka): ${book.readLink}` : '',
        book.link ? `- Halaman Katalog: ${book.link}` : '',
        `- Google Books: https://books.google.com/books?q=${enc}`,
        `- Gramedia: https://www.gramedia.com/search?q=${enc}`,
        '',
        'Catatan: Buku berhak cipta tidak dapat didownload penuh secara gratis; dokumen ini berisi informasi & ringkasan resmi lengkap.'
    ].filter(Boolean).join('\n');

    const buffer = generateSimplePdfBuffer({
        title: book.title || 'Buku',
        subtitle: 'Lembar Informasi & Ringkasan Buku - Stevia',
        metaLines,
        bodyText: bodyLines,
        footerUrl: book.readLink || book.link || `https://openlibrary.org/search?q=${enc}`
    });

    return {
        buffer,
        fileName: `${safeTitle} - Ringkasan.pdf`,
        mimetype: 'application/pdf',
        isFull: false,
        caption: `📚 *${book.title}*${book.authors?.length ? `\n👤 ${book.authors.join(', ')}` : ''}${book.year ? ` (${book.year})` : ''}\n📝 PDF ringkasan & info resmi terkirim${book.publicEbook ? '' : ' (ebook penuhnya berhak cipta, cek link resmi di dalam PDF)'}.`
    };
}

/* ===================== ARTIKEL (Wikipedia ID + CrossRef + EN Wiki) ===================== */

export async function searchArticlesKeyless(query, limit = 5) {
    const q = String(query || '').trim();
    if (!q) return [];

    const results = [];
    const seen = new Set();

    const addArticle = (item) => {
        if (!item?.title || !item?.url) return;
        const key = item.url.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        results.push(item);
    };

    // 1) Wikipedia Bahasa Indonesia
    try {
        const res = await axios.get('https://id.wikipedia.org/w/api.php', {
            params: {
                action: 'query',
                list: 'search',
                srsearch: q,
                format: 'json',
                srlimit: 3
            },
            headers: HTTP_HEADERS,
            timeout: 10_000
        });
        const items = Array.isArray(res.data?.query?.search) ? res.data.query.search : [];
        for (const it of items) {
            const title = String(it?.title || '').trim();
            if (!title) continue;
            addArticle({
                title,
                snippet: truncate(stripHtml(it?.snippet || ''), 160),
                source: 'Wikipedia ID',
                wikiLang: 'id',
                wikiTitle: title,
                url: `https://id.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`,
                year: ''
            });
        }
    } catch (err) {
        console.warn('⚠️ Wikipedia ID error:', err.response?.status || err.message);
    }

    // 2) CrossRef API (artikel ilmiah / jurnal resmi, keyless)
    try {
        const res = await axios.get('https://api.crossref.org/works', {
            params: { query: q, rows: 3 },
            headers: HTTP_HEADERS,
            timeout: 10_000
        });
        const items = Array.isArray(res.data?.message?.items) ? res.data.message.items : [];
        for (const it of items) {
            const title = String(Array.isArray(it?.title) ? it.title[0] : (it?.title || '')).trim();
            if (!title) continue;
            const url = it?.URL || (it?.DOI ? `https://doi.org/${it.DOI}` : '');
            if (!url) continue;
            const authors = Array.isArray(it?.author)
                ? it.author.slice(0, 3).map(a => [a.given, a.family].filter(Boolean).join(' ')).filter(Boolean)
                : [];
            const year = it?.issued?.['date-parts']?.[0]?.[0]
                || it?.published?.['date-parts']?.[0]?.[0]
                || '';
            const venue = Array.isArray(it?.['container-title']) ? it['container-title'][0] : '';
            const meta = [authors.slice(0, 2).join(', '), venue, year].filter(Boolean).join(' · ');
            const pdfEntry = Array.isArray(it?.link)
                ? it.link.find(l => String(l?.['content-type'] || '').includes('pdf') && l?.URL)
                : null;

            addArticle({
                title: truncate(title, 110),
                snippet: meta ? `Jurnal: ${truncate(meta, 130)}` : truncate(stripHtml(it?.abstract || ''), 140),
                source: 'CrossRef / Jurnal',
                doi: it?.DOI || '',
                authors,
                venue,
                rawAbstract: stripHtml(it?.abstract || ''),
                pdfUrl: pdfEntry?.URL || '',
                url,
                year: year ? String(year) : ''
            });
            if (results.length >= limit) break;
        }
    } catch (err) {
        console.warn('⚠️ CrossRef error:', err.response?.status || err.message);
    }

    // 3) Fallback Wikipedia EN jika masih sedikit
    if (results.length < 3) {
        try {
            const res = await axios.get('https://en.wikipedia.org/w/api.php', {
                params: {
                    action: 'query',
                    list: 'search',
                    srsearch: q,
                    format: 'json',
                    srlimit: 2
                },
                headers: HTTP_HEADERS,
                timeout: 10_000
            });
            const items = Array.isArray(res.data?.query?.search) ? res.data.query.search : [];
            for (const it of items) {
                const title = String(it?.title || '').trim();
                if (!title) continue;
                addArticle({
                    title,
                    snippet: truncate(stripHtml(it?.snippet || ''), 160),
                    source: 'Wikipedia EN',
                    wikiLang: 'en',
                    wikiTitle: title,
                    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`,
                    year: ''
                });
            }
        } catch (err) {
            console.warn('⚠️ Wikipedia EN error:', err.response?.status || err.message);
        }
    }

    return results.slice(0, limit);
}

export function formatArticlesReply(query, articles = []) {
    const enc = encodeURIComponent(query);
    if (!articles.length) {
        return `╭──📰 *PENCARIAN ARTIKEL* ──⬣
│ 🔍 Artikel untuk *${query}* belum ketemu langsung.
│ 🌐 Coba cek di:
│ • Wikipedia: https://id.wikipedia.org/w/index.php?search=${enc}
│ • Google Scholar: https://scholar.google.com/scholar?q=${enc}
╰⬣`;
    }

    const lines = articles.map((a, i) => {
        const badge = a.wikiLang ? ' 📄[PDF Penuh]' : (a.pdfUrl ? ' 📄[PDF Jurnal]' : ' 📝[Ringkasan PDF]');
        const parts = [`│ *${i + 1}. ${a.title}*${badge}`];
        if (a.snippet) parts.push(`│    📝 ${a.snippet}`);
        parts.push(`│    🏷️ ${a.source}`);
        parts.push(`│    🔗 ${a.url}`);
        return parts.join('\n');
    }).join('\n│\n');

    return `╭──📰 *HASIL CARI ARTIKEL* ──⬣
│ 🔎 Topik: *${query}*
│
${lines}
│
│ 🎓 Jurnal lain: https://scholar.google.com/scholar?q=${enc}
╰⬣

💡 *Reply pesan ini dengan angka 1 - ${articles.length}* untuk mendownload artikel dalam bentuk PDF!`;
}

export async function downloadArticleDocument(article) {
    const safeTitle = sanitizeFileName(article?.title || 'artikel');

    // 1) Wikipedia ID/EN -> fetch FULL clean article text and build nicely formatted multi-page PDF
    if (article?.wikiLang && article?.wikiTitle) {
        try {
            const res = await axios.get(`https://${article.wikiLang}.wikipedia.org/w/api.php`, {
                params: {
                    action: 'query',
                    prop: 'extracts',
                    explaintext: 1,
                    redirects: 1,
                    titles: article.wikiTitle,
                    format: 'json'
                },
                headers: HTTP_HEADERS,
                timeout: 15_000
            });
            const pagesObj = res.data?.query?.pages || {};
            const firstPage = Object.values(pagesObj)[0];
            const extract = String(firstPage?.extract || '').trim();
            if (extract.length > 80) {
                const buffer = generateSimplePdfBuffer({
                    title: firstPage?.title || article.title,
                    subtitle: `Artikel lengkap dari ${article.source}`,
                    metaLines: [
                        `Sumber : ${article.source}`,
                        `URL    : ${article.url}`
                    ],
                    bodyText: extract.slice(0, 35_000),
                    footerUrl: article.url,
                    maxPages: 25
                });
                return {
                    buffer,
                    fileName: `${safeTitle}.pdf`,
                    mimetype: 'application/pdf',
                    isFull: true,
                    caption: `📰 *${article.title}*\n✅ Artikel lengkap (${article.source}) siap dibaca dalam PDF!\n🔗 ${article.url}`
                };
            }
        } catch (err) {
            console.warn('⚠️ Wikipedia extract error:', err.message);
        }
    }

    // 2) CrossRef journal -> try downloading original open-access PDF directly
    if (article?.pdfUrl) {
        const pdfBuf = await tryDownloadBinaryPdf(article.pdfUrl);
        if (pdfBuf) {
            return {
                buffer: pdfBuf,
                fileName: `${safeTitle}.pdf`,
                mimetype: 'application/pdf',
                isFull: true,
                caption: `📰 *${article.title}*\n✅ PDF jurnal asli berhasil diunduh!\n🔗 ${article.url}`
            };
        }
    }

    // 3) Fallback: scrape metadata/abstract from article/DOI page & generate readable summary PDF
    let abstractText = article?.rawAbstract || '';
    if (!abstractText && article?.url) {
        try {
            const pageRes = await axios.get(article.url, {
                timeout: 12_000,
                maxRedirects: 4,
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'
                }
            });
            if (typeof pageRes.data === 'string') {
                const $ = cheerio.load(pageRes.data);
                const metaAbs =
                    $('meta[name="citation_abstract"]').attr('content') ||
                    $('meta[name="dc.description"]').attr('content') ||
                    $('meta[name="description"]').attr('content') ||
                    $('meta[property="og:description"]').attr('content') ||
                    '';
                if (metaAbs) abstractText = stripHtml(metaAbs);
            }
        } catch {}
    }

    const metaLines = [
        article.authors?.length ? `Penulis : ${article.authors.join(', ')}` : '',
        article.venue ? `Jurnal  : ${article.venue}` : '',
        article.year ? `Tahun   : ${article.year}` : '',
        article.doi ? `DOI     : ${article.doi}` : '',
        `Sumber  : ${article.source || 'Web / Jurnal'}`
    ].filter(Boolean);

    const bodyText = [
        '== Ringkasan / Abstrak ==',
        abstractText || article.snippet || 'Abstrak lengkap hanya tersedia pada halaman penerbit resmi.',
        '',
        '== Tautan Resmi ==',
        `- Baca / Download di penerbit: ${article.url}`,
        article.pdfUrl ? `- Tautan PDF penerbit: ${article.pdfUrl}` : '',
        `- Google Scholar: https://scholar.google.com/scholar?q=${encodeURIComponent(article.title || '')}`
    ].filter(Boolean).join('\n');

    const buffer = generateSimplePdfBuffer({
        title: article.title || 'Artikel',
        subtitle: `Ringkasan & Metadata Artikel - ${article.source || 'Jurnal'}`,
        metaLines,
        bodyText,
        footerUrl: article.url
    });

    return {
        buffer,
        fileName: `${safeTitle}.pdf`,
        mimetype: 'application/pdf',
        isFull: false,
        caption: `📰 *${article.title}*\n📝 PDF ringkasan & metadata terkirim (PDF penuh penerbit mungkin berbayar/butuh akses kampus, cek link di dalam dokumen).\n🔗 ${article.url}`
    };
}

/* ===================== FILM & LINK STREAMING LEGAL ===================== */

export async function searchMoviesKeyless(query, limit = 4) {
    const q = String(query || '').trim();
    if (!q) return { items: [], streamingLinks: [], synopsis: '' };

    const items = [];
    const seen = new Set();

    const addItem = (item) => {
        if (!item?.title) return;
        const key = `${item.title.toLowerCase().trim()}|${item.year || ''}`;
        if (seen.has(key)) return;
        seen.add(key);
        items.push(item);
    };

    // 1) IMDb public suggestion JSON (super cepat, akurat untuk film Indo & Barat)
    try {
        const normalizedSlug = q.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
        const firstChar = (normalizedSlug[0] || 'a').replace(/[^a-z0-9]/, 'a');
        if (normalizedSlug) {
            const imdbUrl = `https://v3.sg.media-imdb.com/suggestion/${firstChar}/${encodeURIComponent(normalizedSlug)}.json`;
            const res = await axios.get(imdbUrl, { headers: HTTP_HEADERS, timeout: 10_000 });
            const list = Array.isArray(res.data?.d) ? res.data.d : [];
            for (const d of list) {
                if (!d?.l || !String(d?.id || '').startsWith('tt')) continue;
                addItem({
                    title: d.l,
                    year: d.y || '',
                    kind: d.q || 'Film / Series',
                    cast: d.s || '',
                    rating: '',
                    url: `https://www.imdb.com/title/${d.id}/`,
                    poster: d.i?.imageUrl || '',
                    source: 'IMDb'
                });
                if (items.length >= limit) break;
            }
        }
    } catch (err) {
        console.warn('⚠️ IMDb suggestion error:', err.response?.status || err.message);
    }

    // 2) TVMaze API (bagus untuk series, drakor, anime, TV show)
    if (items.length < limit) {
        try {
            const res = await axios.get('https://api.tvmaze.com/search/shows', {
                params: { q },
                headers: HTTP_HEADERS,
                timeout: 10_000
            });
            const list = Array.isArray(res.data) ? res.data : [];
            for (const entry of list) {
                const s = entry?.show;
                if (!s?.name) continue;
                addItem({
                    title: s.name,
                    year: s.premiered ? String(s.premiered).slice(0, 4) : '',
                    kind: Array.isArray(s.genres) && s.genres.length ? s.genres.slice(0, 2).join(', ') : (s.type || 'Series'),
                    cast: '',
                    rating: s.rating?.average ? String(s.rating.average) : '',
                    url: s.officialSite || s.url || '',
                    poster: s.image?.medium || '',
                    source: 'TVMaze',
                    summary: truncate(stripHtml(s.summary || ''), 160)
                });
                if (items.length >= limit) break;
            }
        } catch (err) {
            console.warn('⚠️ TVMaze error:', err.response?.status || err.message);
        }
    }

    // 3) Wikipedia ID untuk sinopsis singkat film (jika ada)
    let synopsis = '';
    try {
        const res = await axios.get('https://id.wikipedia.org/w/api.php', {
            params: {
                action: 'query',
                list: 'search',
                srsearch: `${q} film`,
                format: 'json',
                srlimit: 1
            },
            headers: HTTP_HEADERS,
            timeout: 8_000
        });
        const first = res.data?.query?.search?.[0];
        if (first?.snippet) {
            synopsis = truncate(stripHtml(first.snippet), 170);
        }
    } catch {}

    // 4) Link platform streaming resmi / legal
    const enc = encodeURIComponent(q);
    const streamingLinks = [
        { name: 'JustWatch (cek tersedia di platform mana)', url: `https://www.justwatch.com/id/pencarian?q=${enc}` },
        { name: 'Netflix', url: `https://www.netflix.com/search?q=${enc}` },
        { name: 'Vidio', url: `https://www.vidio.com/search?q=${enc}` },
        { name: 'Disney+ Hotstar', url: `https://www.hotstar.com/id/explore?search_query=${enc}` },
        { name: 'Prime Video', url: `https://www.primevideo.com/search/ref=atv_nb_sr?phrase=${enc}` },
        { name: 'Apple TV / iTunes', url: `https://tv.apple.com/id/search?term=${enc}` }
    ];

    return { items: items.slice(0, limit), streamingLinks, synopsis };
}

export function formatMoviesReply(query, data = { items: [], streamingLinks: [], synopsis: '' }) {
    const items = Array.isArray(data?.items) ? data.items : [];
    const streamingLinks = Array.isArray(data?.streamingLinks) ? data.streamingLinks : [];
    const synopsis = data?.synopsis || items.find(i => i.summary)?.summary || '';

    const itemBlock = items.length
        ? items.map((m, i) => {
            const meta = [m.year, m.kind, m.rating ? `⭐ ${m.rating}` : ''].filter(Boolean).join(' · ');
            const parts = [`│ *${i + 1}. ${m.title}*${meta ? ` (${meta})` : ''}`];
            if (m.cast) parts.push(`│    🎭 ${truncate(m.cast, 90)}`);
            if (m.url) parts.push(`│    🔗 Info: ${m.url}`);
            return parts.join('\n');
        }).join('\n│\n')
        : `│ 🔍 Info judul *${query}* belum ketemu di IMDb/TVMaze.`;

    const synopsisBlock = synopsis ? `│\n│ 📝 *Ringkasan:* ${synopsis}\n` : '';
    const streamBlock = streamingLinks
        .map(s => `│ • ${s.name}:\n│   ${s.url}`)
        .join('\n');

    return `╭──🎬 *INFO FILM & STREAMING LEGAL* ──⬣
│ 🔎 Judul: *${query}*
│
${itemBlock}
${synopsisBlock}│
│ 📺 *Cek Link Streaming Resmi:*
${streamBlock}
╰⬣`;
}
