import axios from 'axios';

const HTTP_HEADERS = {
    'User-Agent': 'SteviaBot/1.0 (https://github.com/MrA-22/Mrabotnewv2)'
};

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
            const link = d?.key
                ? `https://openlibrary.org${d.key}`
                : (d?.ia?.[0] ? `https://archive.org/details/${d.ia[0]}` : '');
            const readLink = d?.ebook_access === 'public' && d?.ia?.[0]
                ? `https://archive.org/details/${d.ia[0]}`
                : '';

            addBook({
                title,
                authors,
                year,
                pages,
                rating,
                description: Array.isArray(d?.first_sentence) ? truncate(d.first_sentence[0], 140) : '',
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
                addBook({
                    title,
                    authors: Array.isArray(info.authors) ? info.authors.slice(0, 2) : [],
                    year: info.publishedDate ? String(info.publishedDate).slice(0, 4) : null,
                    pages: info.pageCount || null,
                    rating: typeof info.averageRating === 'number' ? info.averageRating.toFixed(1) : null,
                    description: truncate(stripHtml(info.description || ''), 150),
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

        const parts = [`│ *${i + 1}. ${b.title}*`];
        if (meta) parts.push(`│    👤 ${meta}`);
        if (b.description) parts.push(`│    📝 ${b.description}`);
        if (b.readLink) parts.push(`│    📖 Baca: ${b.readLink}`);
        else if (b.link) parts.push(`│    🔗 Info: ${b.link}`);
        return parts.join('\n');
    }).join('\n│\n');

    return `╭──📚 *HASIL CARI BUKU* ──⬣
│ 🔎 Kata kunci: *${query}*
│
${lines}
│
│ 🔗 Cari lebih lengkap: https://openlibrary.org/search?q=${encodeURIComponent(query)}
╰⬣`;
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
                ? it.author.slice(0, 2).map(a => [a.given, a.family].filter(Boolean).join(' ')).filter(Boolean)
                : [];
            const year = it?.issued?.['date-parts']?.[0]?.[0]
                || it?.published?.['date-parts']?.[0]?.[0]
                || '';
            const venue = Array.isArray(it?.['container-title']) ? it['container-title'][0] : '';
            const meta = [authors.join(', '), venue, year].filter(Boolean).join(' · ');

            addArticle({
                title: truncate(title, 110),
                snippet: meta ? `Jurnal: ${truncate(meta, 130)}` : truncate(stripHtml(it?.abstract || ''), 140),
                source: 'CrossRef / Jurnal',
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
        const parts = [`│ *${i + 1}. ${a.title}*`];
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
╰⬣`;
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
