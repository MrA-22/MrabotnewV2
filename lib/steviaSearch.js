import axios from 'axios';
import * as cheerio from 'cheerio';

const HTTP_HEADERS = {
    'User-Agent': 'SteviaBot/1.0 (https://github.com/MrA-22/Mrabotnewv2)'
};

const MAX_DOWNLOAD_BYTES = 55 * 1024 * 1024; // 55 MB safety cap for WhatsApp document delivery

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

/* ===================== BUKU (SIBI Kemendikdasmen + Internet Archive + Open Library + Google Books) ===================== */

const SIBI_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 jam cache katalog resmi Kemendikdasmen
let sibiCatalogCache = { loadedAt: 0, items: [] };
let sibiCatalogInFlight = null;

const ROMAN_TO_CLASS = {
    i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6',
    vii: '7', viii: '8', ix: '9', x: '10', xi: '11', xii: '12'
};

const CLASS_TO_ROMAN = {
    '1': 'I', '2': 'II', '3': 'III', '4': 'IV', '5': 'V', '6': 'VI',
    '7': 'VII', '8': 'VIII', '9': 'IX', '10': 'X', '11': 'XI', '12': 'XII'
};

const SCHOOL_STOP_WORDS = new Set([
    'buku', 'paket', 'pelajaran', 'sekolah', 'jenjang', 'kurikulum', 'materi',
    'modul', 'ajar', 'bahan', 'lks', 'soal', 'latihan', 'tentang', 'untuk',
    'dan', 'yang', 'di', 'ke', 'dari', 'kelas', 'kls', 'sd', 'mi', 'smp',
    'mts', 'sma', 'ma', 'smk', 'mak', 'paud', 'tk', 'slb', 'diksus',
    'merdeka', 'kurmer', 'k13', 'kurtilas', '2013', 'revisi', 'terbaru',
    'siswa', 'guru', 'panduan', 'pegangan', 'pdf', 'ebook', 'gratis', 'lengkap'
]);

const SUBJECT_SYNONYMS = [
    [/\bmtk\b/g, 'matematika'],
    [/\bipas\b/g, 'ilmu pengetahuan alam dan sosial ipas'],
    [/\bipa\b/g, 'ilmu pengetahuan alam ipas ipa'],
    [/\bips\b/g, 'ilmu pengetahuan sosial ipas ips'],
    [/\bb\.?\s*indo(?:nesia)?\b|\bbindo\b/g, 'bahasa indonesia'],
    [/\bb\.?\s*ing(?:gris)?\b|\bbing\b/g, 'bahasa inggris'],
    [/\b(?:ppkn|pkn|pancasila)\b/g, 'pendidikan pancasila kewarganegaraan ppkn'],
    [/\bpai\b|\bagama\s+islam\b/g, 'pendidikan agama islam budi pekerti'],
    [/\b(?:pjok|penjas(?:orkes)?|olahraga)\b/g, 'pendidikan jasmani olahraga kesehatan pjok'],
    [/\b(?:tik|komputer|it)\b/g, 'informatika koding kecerdasan artifisial'],
    [/\bpkwu\b/g, 'prakarya kewirausahaan'],
    [/\bsbdp\b/g, 'seni budaya prakarya']
];

function buildSibiStaticUrls(rawUrl = '') {
    const clean = String(rawUrl || '').trim();
    if (!/^https?:\/\//i.test(clean)) return [];
    const urls = [];
    if (/^https?:\/\/static\.buku\.kem(?:dikbud|endikdasmen)\.go\.id/i.test(clean)) {
        urls.push(clean.replace(/^https?:\/\/static\.buku\.kem(?:dikbud|endikdasmen)\.go\.id/i, 'https://static-sc.cloudapp.web.id'));
        urls.push(clean.replace(/^https?:\/\/static\.buku\.kem(?:dikbud|endikdasmen)\.go\.id/i, 'https://static.sc.cloudapp.web.id'));
    } else {
        urls.push(clean);
    }
    return [...new Set(urls)];
}

function normalizeSibiLevelBucket(rawLevel = '', rawClass = '') {
    const lvl = String(rawLevel || '').toUpperCase();
    const clsNum = Number(rawClass || 0);
    const buckets = new Set();
    if (/\b(?:SD|MI|SDLB)\b/.test(lvl) || (clsNum >= 1 && clsNum <= 6)) buckets.add('sd');
    if (/\b(?:SMP|MTS|SMPLB)\b/.test(lvl) || (clsNum >= 7 && clsNum <= 9)) buckets.add('smp');
    if (/\b(?:SMA|MA|SMK|MAK|SMALB)\b/.test(lvl) || (clsNum >= 10 && clsNum <= 12)) buckets.add('sma');
    if (/\bSMK\b|\bMAK\b/.test(lvl)) buckets.add('smk');
    if (/\bPAUD\b|\bTK\b/.test(lvl)) buckets.add('paud');
    if (/\bDIKSUS\b|\bSLB\b|\bSDLB\b|\bSMPLB\b|\bSMALB\b/.test(lvl)) buckets.add('diksus');
    return [...buckets];
}

function parseSibiYear(rawYear = '', rawCurriculum = '') {
    const m = String(rawYear || '').match(/\b(19\d{2}|20\d{2})\b/);
    if (m && m[1] !== '0000') return m[1];
    const mc = String(rawCurriculum || '').match(/\b(20\d{2})\b/);
    return mc ? mc[1] : null;
}

function mapSibiRecord(rec, endpointName) {
    const title = String(rec?.title || '').trim();
    if (!title) return null;

    const attachment = String(rec?.attachment || '').trim();
    const isPdfAttachment = /\.pdf(\?|$)/i.test(attachment);
    const directPdfUrls = isPdfAttachment ? buildSibiStaticUrls(attachment) : [];
    const slug = String(rec?.slug || '').trim();
    const catalogUrl = slug
        ? `https://buku.kemendikdasmen.go.id/katalog/${encodeURIComponent(slug)}`
        : 'https://buku.kemendikdasmen.go.id/katalog';

    const classStr = String(rec?.class || '').trim();
    const classNum = /^[1-9]|1[0-2]$/.test(classStr) ? classStr : '';
    const rawLevel = String(rec?.level || '').trim();
    const levelBuckets = normalizeSibiLevelBucket(rawLevel, classNum);

    const rawCurr = String(rec?.curriculum || '').trim();
    const category = String(rec?.category || '').trim().toLowerCase();
    const isMerdeka = endpointName === 'getPenggerakTextBooks'
        || category.includes('penggerak')
        || /202[1-9]/.test(rawCurr);
    const isK13 = rawCurr === '2013';
    const curriculumLabel = isMerdeka
        ? 'Kurikulum Merdeka'
        : (isK13 ? 'Kurikulum 2013' : (endpointName === 'getNonTextBooks' ? 'Buku Bacaan/Pengayaan' : 'Resmi Kemendikdasmen'));

    const rawBookType = String(rec?.book_type || '').toLowerCase();
    const isGuru = /guru|panduan/.test(rawBookType) || /\bpanduan\s+guru\b/i.test(title);
    const bookRole = isGuru
        ? 'Panduan Guru'
        : (/siswa/.test(rawBookType) ? 'Buku Siswa' : (endpointName === 'getNonTextBooks' ? 'Non-Teks' : ''));

    const authors = String(rec?.writer || '')
        .split(/[,;]/)
        .map(s => s.trim())
        .filter(Boolean)
        .slice(0, 2);

    const subjectText = String(rec?.subject || '').replace(/[_-]+/g, ' ').trim();
    const rawDesc = stripHtml(rec?.description || '');
    const levelSummary = [
        rawLevel || (levelBuckets.length ? levelBuckets.map(b => b.toUpperCase()).join('/') : ''),
        classNum ? `Kelas ${classNum} (${CLASS_TO_ROMAN[classNum] || classNum})` : '',
        curriculumLabel,
        bookRole
    ].filter(Boolean).join(' · ');

    const searchBlob = [
        title,
        subjectText,
        rawLevel,
        classNum ? `kelas ${classNum} ${(CLASS_TO_ROMAN[classNum] || '').toLowerCase()}` : '',
        curriculumLabel,
        bookRole,
        authors.join(' '),
        rawDesc
    ].join(' ').toLowerCase();

    return {
        id: String(rec?.id || slug || title),
        title,
        authors,
        year: parseSibiYear(rec?.published_year, rawCurr),
        pages: null,
        rating: null,
        description: rawDesc ? truncate(rawDesc, 160) : levelSummary,
        fullDescription: rawDesc || `${levelSummary}.${rec?.isbn ? ` ISBN: ${rec.isbn.trim()}.` : ''}`,
        isbn: String(rec?.isbn || '').trim(),
        schoolLevel: rawLevel,
        levelBuckets,
        classNum,
        curriculumLabel,
        bookRole,
        isMerdeka,
        isK13,
        isGuru,
        workKey: '',
        iaId: '',
        directPdfUrls,
        publicEbook: directPdfUrls.length > 0,
        subjects: [subjectText, rawLevel, curriculumLabel].filter(Boolean),
        link: catalogUrl,
        readLink: directPdfUrls[0] || (attachment && /^https?:\/\//i.test(attachment) ? attachment : catalogUrl),
        source: 'SIBI Kemendikdasmen',
        _searchBlob: searchBlob,
        _titleLower: title.toLowerCase(),
        _subjectLower: subjectText.toLowerCase()
    };
}

async function getSibiCatalog() {
    const now = Date.now();
    if (sibiCatalogCache.items.length > 0 && now - sibiCatalogCache.loadedAt < SIBI_CACHE_TTL_MS) {
        return sibiCatalogCache.items;
    }
    if (sibiCatalogInFlight) return sibiCatalogInFlight;

    sibiCatalogInFlight = (async () => {
        const endpoints = ['getPenggerakTextBooks', 'getBooks', 'getNonTextBooks'];
        const responses = await Promise.allSettled(
            endpoints.map(ep => axios.get(`https://api.buku.kemendikdasmen.go.id/api/catalogue/${ep}`, {
                params: { limit: 2000 },
                headers: HTTP_HEADERS,
                timeout: 15_000
            }))
        );

        const dedup = new Map();
        responses.forEach((res, idx) => {
            if (res.status !== 'fulfilled') {
                console.warn(`⚠️ SIBI ${endpoints[idx]} error:`, res.reason?.message || 'failed');
                return;
            }
            const list = Array.isArray(res.value?.data?.results) ? res.value.data.results : [];
            for (const rec of list) {
                const mapped = mapSibiRecord(rec, endpoints[idx]);
                if (!mapped) continue;
                const key = String(mapped.id || mapped.link || mapped._titleLower);
                const prev = dedup.get(key);
                if (!prev || (!prev.publicEbook && mapped.publicEbook)) {
                    dedup.set(key, mapped);
                }
            }
        });

        const items = [...dedup.values()];
        if (items.length > 0) {
            sibiCatalogCache = { loadedAt: Date.now(), items };
        }
        return items;
    })();

    try {
        return await sibiCatalogInFlight;
    } finally {
        sibiCatalogInFlight = null;
    }
}

function parseSchoolBookQuery(rawQuery = '') {
    const lower = String(rawQuery || '').toLowerCase().trim();

    let expanded = lower;
    for (const [pattern, replacement] of SUBJECT_SYNONYMS) {
        expanded = expanded.replace(pattern, ` ${replacement} `);
    }

    // Requested school levels
    const reqLevels = new Set();
    if (/\b(?:sd|mi|sdlb|sekolah\s+dasar)\b/.test(lower)) reqLevels.add('sd');
    if (/\b(?:smp|mts|smplb|sekolah\s+menengah\s+pertama)\b/.test(lower)) reqLevels.add('smp');
    if (/\b(?:sma|ma|smalb|sekolah\s+menengah\s+atas)\b/.test(lower)) reqLevels.add('sma');
    if (/\b(?:smk|mak|kejuruan)\b/.test(lower)) {
        reqLevels.add('smk');
        reqLevels.add('sma');
    }
    if (/\b(?:paud|tk)\b/.test(lower)) reqLevels.add('paud');
    if (/\b(?:slb|diksus|inklusi)\b/.test(lower)) reqLevels.add('diksus');

    // Requested class numbers (Arabic 1..12 or Roman I..XII)
    const reqClasses = new Set();
    const classExplicitRe = /\b(?:kelas|kls)\s*(1[0-2]|[1-9]|xii|xi|ix|viii|vii|vi|iv|v|iii|ii|i|x)\b/gi;
    let m;
    while ((m = classExplicitRe.exec(lower)) !== null) {
        const tok = m[1].toLowerCase();
        reqClasses.add(ROMAN_TO_CLASS[tok] || tok);
    }
    if (reqClasses.size === 0) {
        // Check standalone roman numerals (like "fisika xi" or "matematika vii") or 1..12 not attached to 2013/k13
        const rawTokens = lower.replace(/\bk13\b|\b20\d{2}\b/g, ' ').split(/[^a-z0-9]+/).filter(Boolean);
        for (const t of rawTokens) {
            if (ROMAN_TO_CLASS[t]) reqClasses.add(ROMAN_TO_CLASS[t]);
            else if (/^(?:1[0-2]|[1-9])$/.test(t) && (reqLevels.size > 0 || rawTokens.length >= 2)) {
                reqClasses.add(t);
            }
        }
    }

    const wantMerdeka = /\b(?:merdeka|kurmer|penggerak|2021|2022|2023|2024)\b/.test(lower);
    const wantK13 = /\b(?:k13|kurtilas|2013)\b/.test(lower);
    const wantGuru = /\b(?:guru|panduan\s+guru|bg)\b/.test(lower);
    const wantSiswa = /\b(?:siswa|bs|paket)\b/.test(lower);

    const contentTokens = [...new Set(
        expanded
            .split(/[^a-z0-9]+/)
            .filter(t => t.length >= 2 && !SCHOOL_STOP_WORDS.has(t) && !ROMAN_TO_CLASS[t] && !/^(?:1[0-2]|[1-9])$/.test(t))
    )];

    const isSchoolIntent = reqLevels.size > 0
        || reqClasses.size > 0
        || wantMerdeka
        || wantK13
        || /\b(?:pelajaran|paket|sekolah|jenjang|modul\s+ajar|lks|matematika|mtk|ipas?|ips|ppkn|pkn|pjok|penjas|informatika|koding|biologi|fisika|kimia|ekonomi|geografi|sosiologi|sejarah|seni\s+budaya|bahasa\s+indonesia|bahasa\s+inggris|prakarya|pendidikan\s+agama)\b/.test(lower);

    return {
        lower,
        reqLevels,
        reqClasses,
        wantMerdeka,
        wantK13,
        wantGuru,
        wantSiswa,
        contentTokens,
        isSchoolIntent
    };
}

function scoreSibiBook(book, qMeta) {
    let score = 0;

    // 1) Content/Subject token matching
    let matchedTokens = 0;
    for (const tok of qMeta.contentTokens) {
        if (book._titleLower.includes(tok)) {
            score += 24;
            matchedTokens++;
        } else if (book._subjectLower.includes(tok)) {
            score += 20;
            matchedTokens++;
        } else if (book._searchBlob.includes(tok)) {
            score += 12;
            matchedTokens++;
        }
    }

    // Require content match if user provided subject keywords
    if (qMeta.contentTokens.length > 0 && matchedTokens === 0) {
        return -1;
    }
    // If query has no subject keywords at all (e.g. "buku kelas 7 smp"), require level or class match
    if (qMeta.contentTokens.length === 0 && qMeta.reqLevels.size === 0 && qMeta.reqClasses.size === 0) {
        return -1;
    }

    // 2) Class filter & boost
    if (qMeta.reqClasses.size > 0) {
        if (book.classNum && qMeta.reqClasses.has(book.classNum)) {
            score += 35;
        } else if (book.classNum) {
            // Wrong grade explicitly requested -> filter out
            return -1;
        } else {
            score -= 10;
        }
    }

    // 3) School level filter & boost (SD / SMP / SMA / SMK)
    if (qMeta.reqLevels.size > 0) {
        const levelHit = [...qMeta.reqLevels].some(l => book.levelBuckets.includes(l));
        if (levelHit) {
            score += 28;
        } else if (book.levelBuckets.length > 0) {
            // Wrong school level -> filter out
            return -1;
        } else {
            score -= 10;
        }
    }

    // 4) Curriculum & role preference
    if (qMeta.wantMerdeka && book.isMerdeka) score += 16;
    if (qMeta.wantK13 && book.isK13) score += 20;
    if (!qMeta.wantK13 && book.isMerdeka) score += 6;

    if (qMeta.wantGuru) {
        if (book.isGuru) score += 20;
    } else if (book.bookRole === 'Buku Siswa') {
        score += 10;
    } else if (book.isGuru && !qMeta.wantGuru) {
        score -= 6;
    }

    // 5) Real downloadable PDF boost
    if (book.publicEbook) score += 14;
    if (matchedTokens === qMeta.contentTokens.length && matchedTokens > 0) score += 12;

    return score;
}

async function searchSibiBooks(query, maxItems = 6) {
    const qMeta = parseSchoolBookQuery(query);
    if (!qMeta.isSchoolIntent && qMeta.contentTokens.length === 0) {
        return { isSchoolIntent: false, items: [] };
    }

    const catalog = await getSibiCatalog();
    if (!catalog.length) return { isSchoolIntent: qMeta.isSchoolIntent, items: [] };

    const minScore = qMeta.isSchoolIntent ? 24 : 38;
    const scored = [];
    for (const book of catalog) {
        const sc = scoreSibiBook(book, qMeta);
        if (sc >= minScore) {
            scored.push({ book, score: sc });
        }
    }

    scored.sort((a, b) => b.score - a.score);
    return {
        isSchoolIntent: qMeta.isSchoolIntent,
        items: scored.slice(0, maxItems).map(s => s.book)
    };
}

async function searchInternetArchiveBooks(query, maxItems = 5) {
    const q = String(query || '').trim();
    if (!q) return [];
    try {
        const res = await axios.get('https://archive.org/advancedsearch.php', {
            params: {
                q: `(${q}) AND mediatype:(texts)`,
                'fl[]': ['identifier', 'title', 'creator', 'year', 'downloads', 'subject', 'description'],
                rows: Math.max(maxItems * 2, 10),
                page: 1,
                output: 'json'
            },
            headers: HTTP_HEADERS,
            timeout: 10_000
        });
        const docs = Array.isArray(res.data?.response?.docs) ? res.data.response.docs : [];
        const queryTokens = q.toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length >= 2 && !SCHOOL_STOP_WORDS.has(t));

        const out = [];
        for (const d of docs) {
            const iaId = String(d?.identifier || '').trim();
            const title = String(Array.isArray(d?.title) ? d.title[0] : (d?.title || '')).trim();
            if (!iaId || !title || /^https?/i.test(iaId)) continue;

            const titleLower = title.toLowerCase();
            if (queryTokens.length > 0 && !queryTokens.some(t => titleLower.includes(t))) {
                continue;
            }

            const rawCreator = Array.isArray(d?.creator) ? d.creator.slice(0, 2) : (d?.creator ? [String(d.creator)] : []);
            const desc = stripHtml(Array.isArray(d?.description) ? d.description[0] : (d?.description || ''));
            const subjects = Array.isArray(d?.subject) ? d.subject.slice(0, 5) : (d?.subject ? [String(d.subject)] : []);

            out.push({
                title: truncate(title, 110),
                authors: rawCreator,
                year: d?.year ? String(d.year).slice(0, 4) : null,
                pages: null,
                rating: null,
                description: truncate(desc, 160),
                fullDescription: desc,
                workKey: '',
                iaId,
                publicEbook: true,
                subjects,
                link: `https://archive.org/details/${encodeURIComponent(iaId)}`,
                readLink: `https://archive.org/details/${encodeURIComponent(iaId)}`,
                source: 'Internet Archive'
            });
            if (out.length >= maxItems) break;
        }
        return out;
    } catch (err) {
        console.warn('⚠️ Internet Archive book error:', err.response?.status || err.message);
        return [];
    }
}

async function searchOpenLibraryBooks(query, maxItems = 6) {
    try {
        const res = await axios.get('https://openlibrary.org/search.json', {
            params: { q: query, limit: Math.max(maxItems + 3, 6) },
            headers: HTTP_HEADERS,
            timeout: 10_000
        });
        const docs = Array.isArray(res.data?.docs) ? res.data.docs : [];
        const out = [];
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

            out.push({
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
            if (out.length >= maxItems) break;
        }
        return out;
    } catch (err) {
        console.warn('⚠️ Open Library error:', err.response?.status || err.message);
        return [];
    }
}

async function searchGoogleBooks(query, maxItems = 6) {
    try {
        const res = await axios.get('https://www.googleapis.com/books/v1/volumes', {
            params: { q: query, maxResults: Math.max(maxItems, 6) },
            headers: HTTP_HEADERS,
            timeout: 10_000
        });
        const items = Array.isArray(res.data?.items) ? res.data.items : [];
        const out = [];
        for (const it of items) {
            const info = it?.volumeInfo || {};
            const title = String(info.title || '').trim();
            if (!title) continue;
            const fullDesc = stripHtml(info.description || '');
            out.push({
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
            if (out.length >= maxItems) break;
        }
        return out;
    } catch (err) {
        console.warn('⚠️ Google Books error:', err.response?.status || err.message);
        return [];
    }
}

export async function searchBooksKeyless(query, limit = 6) {
    const q = String(query || '').trim();
    if (!q) return [];

    const [sibiRes, iaRes, olRes, gbRes] = await Promise.allSettled([
        searchSibiBooks(q, limit),
        searchInternetArchiveBooks(q, 4),
        searchOpenLibraryBooks(q, limit),
        searchGoogleBooks(q, limit)
    ]);

    const sibiData = sibiRes.status === 'fulfilled' ? sibiRes.value : { isSchoolIntent: false, items: [] };
    const sibiBooks = sibiData.items || [];
    const iaBooks = iaRes.status === 'fulfilled' ? iaRes.value : [];
    const olBooks = olRes.status === 'fulfilled' ? olRes.value : [];
    const gbBooks = gbRes.status === 'fulfilled' ? gbRes.value : [];

    const results = [];
    const seen = new Set();

    const addBook = (item) => {
        if (!item?.title) return false;
        const key = `${item.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}|${String(item.authors?.[0] || '').toLowerCase().trim()}`;
        if (seen.has(key)) return false;
        seen.add(key);
        results.push(item);
        return true;
    };

    if (sibiData.isSchoolIntent && sibiBooks.length > 0) {
        // Prioritaskan buku resmi SD/SMP/SMA Kemendikdasmen, lalu campur sumber web lain sebagai pelengkap
        const sibiCap = Math.min(sibiBooks.length, Math.max(limit - 2, 4));
        for (let i = 0; i < sibiCap && results.length < limit; i++) {
            addBook(sibiBooks[i]);
        }
        const secondaryPools = [iaBooks, gbBooks, olBooks];
        for (let idx = 0; results.length < limit && idx < 4; idx++) {
            for (const pool of secondaryPools) {
                if (pool[idx] && results.length < limit) {
                    addBook(pool[idx]);
                }
            }
        }
    } else {
        // Multi-web interleave untuk buku umum, novel, referensi, & tambahan SIBI jika cocok kuat
        for (let i = 0; i < Math.min(2, sibiBooks.length) && results.length < limit; i++) {
            addBook(sibiBooks[i]);
        }
        const pools = [
            olBooks.filter(b => b.publicEbook),
            iaBooks,
            gbBooks,
            olBooks.filter(b => !b.publicEbook)
        ];
        const maxPoolLen = Math.max(...pools.map(p => p.length), 0);
        for (let idx = 0; idx < maxPoolLen && results.length < limit; idx++) {
            for (const pool of pools) {
                if (pool[idx] && results.length < limit) {
                    addBook(pool[idx]);
                }
            }
        }
    }

    return results.slice(0, limit);
}

export function formatBooksReply(query, books = []) {
    const enc = encodeURIComponent(query);
    if (!books.length) {
        return `📚 *Pencarian Buku*

> Hasil untuk *${query}* belum ketemu di katalog langsung.
> SIBI Kemendikdasmen (SD/SMP/SMA) · https://buku.kemendikdasmen.go.id/katalog
> Internet Archive · https://archive.org/search?query=${enc}
> Open Library · https://openlibrary.org/search?q=${enc}
> Google Books · https://books.google.com/books?q=${enc}`;
    }

    const lines = books.map((b, i) => {
        const schoolMeta = [
            b.schoolLevel || '',
            b.classNum ? `Kelas ${b.classNum}` : '',
            b.curriculumLabel || '',
            b.bookRole || ''
        ].filter(Boolean).join(' · ');

        const generalMeta = [
            b.authors?.length ? b.authors.join(', ') : '',
            b.year ? String(b.year) : '',
            b.pages ? `${b.pages} hlm` : '',
            b.rating ? `⭐ ${b.rating}` : ''
        ].filter(Boolean).join(' · ');

        const meta = schoolMeta
            ? [schoolMeta, b.authors?.length ? b.authors.join(', ') : ''].filter(Boolean).join(' · ')
            : generalMeta;

        const tag = b.publicEbook ? ' `PDF Penuh`' : ' `Ringkasan PDF`';
        const sourceTag = b.source ? ` [${b.source}]` : '';

        const parts = [`> *${i + 1}. ${b.title}*${tag}`];
        if (meta || sourceTag) parts.push(`> ${[meta, b.source].filter(Boolean).join(' · ')}`);
        if (b.description && !schoolMeta) parts.push(`> _${truncate(b.description, 120)}_`);
        if (b.readLink) parts.push(`> ${b.readLink}`);
        else if (b.link) parts.push(`> ${b.link}`);
        return parts.join('\n');
    }).join('\n\n');

    return `📚 *Hasil Pencarian Buku (Multi-Web)*
> Kata kunci: *${query}*

${lines}

> Balas angka \`1\`–\`${books.length}\` untuk mengunduh PDF.`;
}

async function tryDownloadBinaryPdf(url) {
    if (!url || !/^https?:\/\//i.test(url)) return null;
    try {
        const res = await axios.get(url, {
            responseType: 'arraybuffer',
            timeout: 45_000,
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

    // 0) Direct PDF URLs (e.g. SIBI Kemendikdasmen SD/SMP/SMA CDN + mirrors)
    if (Array.isArray(book?.directPdfUrls) && book.directPdfUrls.length) {
        for (const pdfUrl of book.directPdfUrls) {
            const pdfBuf = await tryDownloadBinaryPdf(pdfUrl);
            if (pdfBuf) {
                const infoParts = [
                    book.schoolLevel || '',
                    book.classNum ? `Kelas ${book.classNum}` : '',
                    book.curriculumLabel || '',
                    book.bookRole || ''
                ].filter(Boolean).join(' · ');
                return {
                    buffer: pdfBuf,
                    fileName: `${safeTitle}.pdf`,
                    mimetype: 'application/pdf',
                    isFull: true,
                    caption: `📚 *${book.title}*${infoParts ? `\n🏫 ${infoParts}` : ''}${book.authors?.length ? `\n👤 ${book.authors.join(', ')}` : ''}${book.isbn ? `\n🔖 ISBN: ${book.isbn}` : ''}\n✅ File PDF resmi lengkap (${book.source || 'Kemendikdasmen'})\n🔗 ${book.link || pdfUrl}`
                };
            }
        }
    }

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
                        caption: `📚 *${book.title}*${book.authors?.length ? `\n👤 ${book.authors.join(', ')}` : ''}${book.year ? ` (${book.year})` : ''}\n✅ File PDF penuh (Internet Archive)\n🔗 ${book.readLink || book.link}`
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
        book.schoolLevel ? `Jenjang     : ${book.schoolLevel}${book.classNum ? ` (Kelas ${book.classNum})` : ''}` : '',
        book.curriculumLabel ? `Kurikulum   : ${book.curriculumLabel}` : '',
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
        `- SIBI Kemendikdasmen: https://buku.kemendikdasmen.go.id/katalog`,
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
        return `📰 *Pencarian Artikel*

> Artikel untuk *${query}* belum ketemu langsung.
> Wikipedia · https://id.wikipedia.org/w/index.php?search=${enc}
> Scholar · https://scholar.google.com/scholar?q=${enc}`;
    }

    const lines = articles.map((a, i) => {
        const badge = a.wikiLang ? ' `PDF Penuh`' : (a.pdfUrl ? ' `PDF Jurnal`' : ' `Ringkasan PDF`');
        const parts = [`> *${i + 1}. ${a.title}*${badge}`];
        if (a.snippet) parts.push(`> _${a.snippet}_`);
        parts.push(`> ${a.source} · ${a.url}`);
        return parts.join('\n');
    }).join('\n\n');

    return `📰 *Hasil Pencarian Artikel*
> Topik: *${query}*

${lines}

> Jurnal lain · https://scholar.google.com/scholar?q=${enc}
> Balas angka \`1\`–\`${articles.length}\` untuk mengunduh PDF.`;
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
            const parts = [`> *${i + 1}. ${m.title}*${meta ? `\n> _${meta}_` : ''}`];
            if (m.cast) parts.push(`> ${truncate(m.cast, 90)}`);
            if (m.url) parts.push(`> ${m.url}`);
            return parts.join('\n');
        }).join('\n\n')
        : `> Info judul *${query}* belum ketemu di IMDb/TVMaze.`;

    const synopsisBlock = synopsis ? `\n\n*Ringkasan*\n> _${synopsis}_` : '';
    const streamBlock = streamingLinks
        .map(s => `> *${s.name}* · ${s.url}`)
        .join('\n');

    return `🎬 *Info Film & Streaming Resmi*
> Judul: *${query}*

${itemBlock}${synopsisBlock}

*Tonton Legal*
${streamBlock}`;
}
