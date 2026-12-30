import { searchLyricsKeyless } from './localAI.js';

export const MAX_SINGING_WORDS = 62;
export const MAX_SINGING_CHARS = 420;

export const TRENDING_INDO_SONGS = [
    {
        id: 'satu_bulan',
        title: 'Satu Bulan',
        artist: 'Bernadya',
        reff: [
            'Belum ada satu bulan,',
            'ku yakin masih ada sisa waktuku di hatimu.',
            'Namun ku lihat matamu,',
            'seakan tak pernah ada kisah kita berdua.',
            'Jika memang sudah tak lagi sama,',
            'mengapa dulu kau beri harapan yang begitu nyata,',
            'hingga aku percaya.'
        ].join('\n')
    },
    {
        id: 'untungnya_bernadya',
        title: 'Untungnya, Hidup Harus Tetap Berjalan',
        artist: 'Bernadya',
        reff: [
            'Untungnya bumi masih terus berputar,',
            'untungnya ku tak pilih menyerah.',
            'Meski tak mudah, dan air mata sempat jatuh,',
            'pelan-pelan ku belajar melepasmu.',
            'Untungnya hari esok masih datang,',
            'membawa luka ini jadi lebih tenang.'
        ].join('\n')
    },
    {
        id: 'penjaga_hati',
        title: 'penjaga hati',
        artist: 'Nadhif Basalamah',
        reff: [
            'Karena bersamamu semua terasa indah,',
            'gundah gulana hatiku pun sirna.',
            'Kau hadir bagai bintang di malam yang sepi,',
            'menyinari langkahku setiap hari.',
            'Kan ku arungi tujuh laut samudra,',
            'kan ku daki pegunungan himalaya,',
            'asal bersamamu ku sanggup lewati semua.'
        ].join('\n')
    },
    {
        id: 'gala_bunga_matahari',
        title: 'Gala Bunga Matahari',
        artist: 'Sal Priadi',
        reff: [
            'Mungkinkah, mungkinkah, mungkinkah,',
            'kau mampir hari ini, bila tidak mirip kau,',
            'jadilah bunga matahari, yang tiba-tiba mekar di taman.',
            'Meski bicara dengan bahasa tumbuhan,',
            'ceritakan padaku bagaimana tempat tinggalmu yang baru,',
            'adakah sungai-sungai itu benar-benar dilintasi dengan susu.'
        ].join('\n')
    },
    {
        id: 'dari_planet_lain',
        title: 'Dari Planet Lain',
        artist: 'Sal Priadi',
        reff: [
            'Kau memang dari planet yang lain,',
            'dikirim ke bumi untuk bikin aku gila.',
            'Sepertinya memang bukan dari sini,',
            'cara bicaramu, cara tertawamu, semua buatku jatuh hati.',
            'Kalau memang kau datang dari bintang yang jauh,',
            'biar aku ikut terbang bersamamu.'
        ].join('\n')
    },
    {
        id: 'komang',
        title: 'Komang',
        artist: 'Raim Laode',
        reff: [
            'Sebab kau terlalu indah dari sekadar kata,',
            'dunia berhenti sejenak menikmati indahmu.',
            'Dan apabila tak bersamamu,',
            'ku pastikan ku jalani dunia tak seindah kemarin.',
            'Sederhana tertawamu sudah cukup,',
            'lengkapi sempurnanya hidup bersamamu.'
        ].join('\n')
    },
    {
        id: 'sial',
        title: 'Sial',
        artist: 'Mahalini',
        reff: [
            'Bagaimana dengan aku terlanjur mencintaimu,',
            'yang datang beri harapan, lalu pergi dan menghilang.',
            'Tak terpikirkan olehmu, hatiku hancur karenamu,',
            'tanpa sedikit alasan pergi tanpa berpamitan.',
            'Takkan ku terima cinta sesaatmu,',
            'seandainya sejak awal tak pernah ku kenal dirimu.'
        ].join('\n')
    },
    {
        id: 'mati_matian',
        title: 'Mati-Matian',
        artist: 'Mahalini',
        reff: [
            'Mati-matian ku membela dirimu di depan mereka,',
            'walau sakit ku simpan semua sendiri.',
            'Berkali-kali ku maafkan salahmu yang sama,',
            'karena ku terlanjur percaya hanya kamu segalanya.',
            'Tapi mengapa kau balas setia ini dengan luka,',
            'yang sulit untuk ku lupa.'
        ].join('\n')
    },
    {
        id: 'rumah_singgah',
        title: 'Rumah Singgah',
        artist: 'Fabio Asher',
        reff: [
            'Ku hanya menjadi rumah singgahmu,',
            'di saat kau terluka dan butuh tempat berteduh.',
            'Ketika semua kembali baik-baik saja,',
            'kau pun pergi meninggalkan aku tanpa suara.',
            'Jika memang hatimu bukan untukku,',
            'tolong jangan datang lagi membawa rindu palsu.'
        ].join('\n')
    },
    {
        id: 'lantas',
        title: 'Lantas',
        artist: 'Juicy Luicy',
        reff: [
            'Lantas mengapa ku masih menaruh hati,',
            'padahal ku tahu kau telah terikat janji.',
            'Keliru ataukah bukan, tak tahu lagi,',
            'namun mencintaimu tak pernah ku sesali.',
            'Sungguh ku hanya ingin melihatmu tersenyum lagi,',
            'walau bukan aku alasan di balik tawa itu.'
        ].join('\n')
    },
    {
        id: 'sialan',
        title: 'Sialan',
        artist: 'Adrian Khalif & Juicy Luicy',
        reff: [
            'Dari seribu jalan di dunia ini,',
            'mengapa langkahku selalu kembali padamu lagi.',
            'Sialan, kau masih jadi satu-satunya nama,',
            'yang diam-diam selalu ku sebut dalam doa.',
            'Padahal ku sudah mencoba untuk melupa,',
            'tapi kenangan tentangmu masih saja tertinggal di kepala.'
        ].join('\n')
    },
    {
        id: 'hati_hati_di_jalan',
        title: 'Hati-Hati di Jalan',
        artist: 'Tulus',
        reff: [
            'Ku kira kita akan bersama,',
            'begitu banyak yang sama, latarmu dan latarku.',
            'Ku kira takkan ada kendala,',
            'ku kira ini kan mudah, kau aku jadi kita.',
            'Kasih sayangku membekas, reda kini sudah,',
            'perjalanan membawamu bertemu denganku, ku bertemu kamu.'
        ].join('\n')
    },
    {
        id: 'serana',
        title: 'Serana',
        artist: 'For Revenge',
        reff: [
            'Beri tahu aku cara melupakanmu,',
            'seperti kau ajarkanku cara untuk selalu mencintaimu.',
            'Beri tahu aku cara merelakanmu,',
            'sebelum rasa ini membunuhku perlahan dalam sepi.',
            'Aku masih terjebak di ruang kenangan kita,',
            'menunggu hal yang takkan pernah kembali.'
        ].join('\n')
    },
    {
        id: 'evaluasi',
        title: 'Evaluasi',
        artist: 'Hindia',
        reff: [
            'Yang kau butuhkan hanyalah dirimu sendiri,',
            'hapus air matamu, hari ini masih panjang.',
            'Masalah yang datang biarkanlah berlalu,',
            'tak semua hal harus kau paksakan hari ini.',
            'Bilang pada dirimu sendiri,',
            'kau sudah bertahan sejauh ini, dan itu sudah sangat berarti.'
        ].join('\n')
    }
];

const recentSongsByChatMap = new Map();

function pickNonRepeatingSong(chatId = 'global') {
    const key = String(chatId || 'global');
    const recent = recentSongsByChatMap.get(key) || [];
    const available = TRENDING_INDO_SONGS.filter(s => !recent.includes(s.id));
    const pool = available.length ? available : TRENDING_INDO_SONGS;
    const picked = pool[Math.floor(Math.random() * pool.length)];
    const updated = [...recent, picked.id].slice(-Math.min(5, Math.max(1, TRENDING_INDO_SONGS.length - 1)));
    recentSongsByChatMap.set(key, updated);
    if (recentSongsByChatMap.size > 300) {
        const oldest = recentSongsByChatMap.keys().next().value;
        if (oldest !== undefined) recentSongsByChatMap.delete(oldest);
    }
    return picked;
}

function normalizeMatchStr(raw = '') {
    return String(raw || '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function cleanSongQueryTail(raw = '') {
    let q = String(raw || '').trim();
    if (!q) return '';

    q = q
        .replace(/\b(?:bagian|part)\s+(?:reff?|chorus|awal|tengah|akhir)\b/gi, ' ')
        .replace(/\b(?:sekitar|kira[\s-]?kira|kurang\s+lebih|durasi)?\s*\d+\s*(?:detik|dtk|s|menit)\b/gi, ' ')
        .replace(/\b(?:pake|pakai|via|lewat|dengan)\s+(?:vn|voice\s*note|suara(?:\s+(?:kamu|stevia|stevi))?|t5|f5(?:\s*-?\s*tts)?|tts)\b/gi, ' ')
        .replace(/\b(?:suara\s+(?:kamu|stevia|stevi)|jadi\s+suara\s+(?:si\s+)?stevia|versi\s+stevia|bukan\s+vn\s+lagu(?:\s+asli)?)\b/gi, ' ')
        .replace(/\b(?:lagu(?:\s+lagu)?\s+)?(?:indo(?:nesia)?\s+)?(?:yang\s+(?:lagi\s+)?)?(?:trending|viral|hits|populer|terbaru|fyp|tiktok)\b/gi, ' ')
        .replace(/^(?:judul(?:nya)?\s+|tentang\s+|lagu(?:\s+indo(?:nesia)?)?|musik|song|reff?|chorus)\b\s*/i, '')
        .replace(/\b(?:dong+|donk+|ya+|yah+|nih+|aja+|deh+|sih+|plis+|please|coba|dulu|sebentar|bentar|gitu|begitu|tapi\s+ga\s+full|ga\s+full|nggak\s+full|tidak\s+full|potongan)\b/gi, ' ')
        .replace(/\s+\b(?:ga|gak|nggak|enggak|kah|kan)\b[\s?!.]*$/i, '')
        .replace(/[?!.,~"'`]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    if (/^(?:apa|mana|apa\s+aja|bebas|terserah|random|acak|satu|1|lagu|lagu\s+indo|indonesia|indo|ga|gak|nggak|enggak|kah)$/i.test(q)) {
        return '';
    }
    return q;
}

export function parseSingIntent(rawBody = '') {
    const clean = String(rawBody || '').trim();
    if (!clean || clean.length > 220) return null;

    const lower = clean.toLowerCase().replace(/\s+/g, ' ').trim();

    // Ignore negative or meta/past-tense questions about singing
    if (/^(?:jangan|gak\s+usah|ga\s+usah|nggak\s+usah|stop|berhenti|udah\s+jangan|ga\s+jadi)\b.*\b(?:nyanyi|nyanyiin|bernyanyi)\b/i.test(lower)) {
        return null;
    }
    if (/\b(?:kenapa|knp|mengapa|kapan|sejak\s+kapan|lagi|sedang|udah|sudah|habis|tadi|pernah|suka|hobi)\s+(?:kamu\s+|stevia\s+)?(?:nyanyi|bernyanyi)\b/i.test(lower)
        && !/\b(?:coba|tolong|dong|yuk|ayo|nyanyiin|nyanyikan)\b/i.test(lower)) {
        return null;
    }

    // Explicit singing requests:
    // "nyanyi", "nyanyi dong", "coba nyanyi lagu indo trending", "nyanyiin aku lagu komang",
    // "nyanyiin satu bulan", "vn nyanyi ...", "kasih vn kamu nyanyi ..."
    const leadMatch = clean.match(
        /^(?:(?:tolong|coba|ayo|yuk|plis|please|minta(?:\s+tolong)?)\s+)*(?:(?:kamu|km|stevia|stevi)\s+)?(?:(?:bisa|mau|coba)\s+)?(?:(?:kirim(?:in|kan)?|kasih|bikin(?:in)?|rekam(?:in)?)\s+(?:vn|voice\s*note|suara)\s+)?(?:(?:vn|voice\s*note)\s+)?(?:nyanyi(?:in|kan)?|bernyanyi|senandung(?:in|kan)?|cover(?:in)?)(?:\s+(?:aku|kami|kita|buat\s+aku|untukku|untuk\s+aku))?(?:\s+([\s\S]+))?$/i
    );

    if (leadMatch) {
        const tail = cleanSongQueryTail(leadMatch[1] || '');
        return {
            intent: 'sing',
            query: tail
        };
    }

    // Pattern like "nyuruh kamu nyanyi ..." / "aku mau denger kamu nyanyi ..." / "kamu nyanyi ..."
    const askSingMatch = clean.match(
        /^(?:aku\s+)?(?:mau\s+(?:denger|dengar)(?:\s+kamu)?|pengen\s+denger(?:\s+kamu)?|suruh\s+(?:kamu)?)\s+(?:nyanyi(?:in|kan)?|bernyanyi)(?:\s+([\s\S]+))?$/i
    );
    if (askSingMatch) {
        return {
            intent: 'sing',
            query: cleanSongQueryTail(askSingMatch[1] || '')
        };
    }

    // "bisa nyanyi dong" / "bisa nyanyi lagu ..."
    const canSingMatch = clean.match(
        /^(?:kamu\s+)?bisa\s+nyanyi(?:\s+([\s\S]+))?$/i
    );
    if (canSingMatch) {
        return {
            intent: 'sing',
            query: cleanSongQueryTail(canSingMatch[1] || '')
        };
    }

    return null;
}

function cleanLyricLine(line = '') {
    return String(line || '')
        .replace(/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/g, '')
        .replace(/\[(?:intro|verse|pre-?chorus|chorus|reff?|bridge|outro|interlude|hook|solo|musik|instrument|break)[^\]]*\]/gi, '')
        .replace(/\(\s*(?:x\d+|\d+x|repeat|ulangi|chorus|reff?|intro|outro)\s*\)/gi, '')
        .replace(/\b(?:x\d+|\d+x)\b/gi, '')
        .replace(/[*_~`#<>|]+/g, ' ')
        .replace(/\p{Extended_Pictographic}/gu, ' ')
        .replace(/([aiueo])\1{2,}/gi, '$1')
        .replace(/\s+/g, ' ')
        .trim();
}

function countWords(str = '') {
    return String(str || '').trim().split(/\s+/).filter(Boolean).length;
}

function trimLinesToSingBudget(lines = [], maxWords = MAX_SINGING_WORDS, maxChars = MAX_SINGING_CHARS) {
    const picked = [];
    let totalWords = 0;
    let totalChars = 0;

    for (const rawLine of lines) {
        const cleaned = cleanLyricLine(rawLine);
        if (!cleaned || cleaned.length < 3) continue;
        // Skip pure vocalizations like "ooo ooo" / "la la la" if already have enough lines
        if (/^(?:[ohaeiu]{2,}\s*)+$/i.test(cleaned) && picked.length >= 2) continue;

        const withComma = /[,.;!?]$/.test(cleaned) ? cleaned : `${cleaned},`;
        const wCount = countWords(withComma);
        const projectedChars = totalChars + withComma.length + 1;

        if (picked.length >= 2 && (totalWords + wCount > maxWords || projectedChars > maxChars)) {
            break;
        }
        picked.push(withComma);
        totalWords += wCount;
        totalChars = projectedChars;
        if (totalWords >= 48) break;
    }

    if (!picked.length) return '';
    const lastIdx = picked.length - 1;
    picked[lastIdx] = picked[lastIdx].replace(/,+$/, '.');
    return picked.join('\n');
}

export function extractChorusSnippet(rawLyrics = '', maxWords = MAX_SINGING_WORDS) {
    const raw = String(rawLyrics || '').replace(/\r\n/g, '\n').trim();
    if (!raw) return '';

    const rawLines = raw.split('\n');

    // 1. Prefer explicit [Chorus] or [Reff] tagged block if present
    const chorusHeaderRe = /^\s*(?:\[(?:chorus|reff?|hook)[^\]]*\]|(?:chorus|reff?|ref)\s*:)\s*$/i;
    const anySectionHeaderRe = /^\s*(?:\[(?:intro|verse|pre-?chorus|chorus|reff?|bridge|outro|interlude|hook|solo)[^\]]*\]|(?:intro|verse|pre-?chorus|chorus|reff?|bridge|outro)\s*:)\s*$/i;

    for (let i = 0; i < rawLines.length; i++) {
        if (chorusHeaderRe.test(rawLines[i])) {
            const block = [];
            for (let j = i + 1; j < rawLines.length; j++) {
                if (anySectionHeaderRe.test(rawLines[j])) break;
                if (!rawLines[j].trim() && block.length >= 4) break;
                if (rawLines[j].trim()) block.push(rawLines[j]);
            }
            const formatted = trimLinesToSingBudget(block, maxWords, MAX_SINGING_CHARS);
            if (countWords(formatted) >= 14) {
                return formatted;
            }
        }
    }

    // 2. Otherwise split into stanzas and detect repeated stanza (most likely Chorus/Reff)
    const stanzas = raw
        .split(/\n{2,}/)
        .map(st => st.split('\n').map(cleanLyricLine).filter(Boolean))
        .filter(lines => lines.length >= 2);

    if (stanzas.length >= 2) {
        const freqMap = new Map();
        for (let idx = 0; idx < stanzas.length; idx++) {
            const lines = stanzas[idx];
            const sig = normalizeMatchStr(lines.slice(0, 4).join(' '));
            if (!sig || countWords(sig) < 8) continue;
            const prev = freqMap.get(sig) || { count: 0, idx, lines };
            prev.count += 1;
            freqMap.set(sig, prev);
        }

        const repeated = [...freqMap.values()]
            .filter(entry => entry.count >= 2)
            .sort((a, b) => b.count - a.count || a.idx - b.idx);

        if (repeated.length) {
            const formatted = trimLinesToSingBudget(repeated[0].lines, maxWords, MAX_SINGING_CHARS);
            if (countWords(formatted) >= 14) {
                return formatted;
            }
        }

        // No exact repeat: pick a rich stanza near the middle (skip short intro verse)
        const midStart = Math.min(stanzas.length - 1, Math.max(1, Math.floor(stanzas.length * 0.3)));
        const midCandidates = stanzas.slice(midStart);
        const bestStanza = midCandidates.find(lines => countWords(lines.join(' ')) >= 18) || stanzas[midStart] || stanzas[0];
        const formatted = trimLinesToSingBudget(bestStanza, maxWords, MAX_SINGING_CHARS);
        if (countWords(formatted) >= 12) {
            return formatted;
        }
    }

    // 3. Single flat block of lines: pick middle chorus window (~35% through song)
    const flatLines = rawLines.map(cleanLyricLine).filter(l => l.length >= 3);
    if (!flatLines.length) return '';
    const startIdx = flatLines.length >= 10 ? Math.floor(flatLines.length * 0.32) : 0;
    return trimLinesToSingBudget(flatLines.slice(startIdx), maxWords, MAX_SINGING_CHARS);
}

function findCuratedSong(query = '') {
    const normQuery = normalizeMatchStr(query);
    if (!normQuery) return null;

    // Exact or substring match against title or artist
    for (const song of TRENDING_INDO_SONGS) {
        const normTitle = normalizeMatchStr(song.title);
        const normArtist = normalizeMatchStr(song.artist);
        const combined = `${normTitle} ${normArtist}`;
        if (normTitle.includes(normQuery) || normQuery.includes(normTitle) || combined.includes(normQuery)) {
            return song;
        }
    }

    // Token overlap match (e.g. "bernadya satu bulan")
    const qTokens = normQuery.split(' ').filter(w => w.length >= 3);
    if (!qTokens.length) return null;
    let bestSong = null;
    let bestScore = 0;
    for (const song of TRENDING_INDO_SONGS) {
        const hay = `${normalizeMatchStr(song.title)} ${normalizeMatchStr(song.artist)}`;
        const hits = qTokens.filter(tok => hay.includes(tok)).length;
        const score = hits / qTokens.length;
        if (hits >= 1 && score > bestScore && (score >= 0.65 || hits >= 2)) {
            bestScore = score;
            bestSong = song;
        }
    }
    return bestSong;
}

export async function resolveSingSongReff({ chatId = 'global', query = '' } = {}) {
    const trimmedQuery = String(query || '').trim();
    if (!trimmedQuery) {
        const picked = pickNonRepeatingSong(chatId);
        return {
            title: picked.title,
            artist: picked.artist,
            reff: picked.reff,
            source: 'curated',
            fallbackUsed: false,
            requestedQuery: ''
        };
    }

    const curated = findCuratedSong(trimmedQuery);
    if (curated) {
        return {
            title: curated.title,
            artist: curated.artist,
            reff: curated.reff,
            source: 'curated',
            fallbackUsed: false,
            requestedQuery: trimmedQuery
        };
    }

    try {
        const found = await searchLyricsKeyless(trimmedQuery);
        if (found?.lyrics) {
            const snippet = extractChorusSnippet(found.lyrics, MAX_SINGING_WORDS);
            if (snippet && countWords(snippet) >= 12) {
                return {
                    title: found.trackName || trimmedQuery,
                    artist: found.artistName || 'Indonesia',
                    reff: snippet,
                    source: 'lrclib',
                    fallbackUsed: false,
                    requestedQuery: trimmedQuery
                };
            }
        }
    } catch {}

    const fallback = pickNonRepeatingSong(chatId);
    return {
        title: fallback.title,
        artist: fallback.artist,
        reff: fallback.reff,
        source: 'curated_fallback',
        fallbackUsed: true,
        requestedQuery: trimmedQuery
    };
}
