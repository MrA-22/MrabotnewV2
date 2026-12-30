import fs from 'fs/promises';
import fsSync from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import yts from 'yt-search';
import { searchLyricsKeyless } from './localAI.js';
import { downloadAudioSmart } from './audioDownloader.js';
import {
    decodeToPcm48kMono,
    encodePcm48kToOggOpus,
    computeWaveformFromPcm16,
    findF5TtsRefAudio
} from './tts.js';

const execFileAsync = promisify(execFile);

const SING_SAMPLE_RATE = 48000;
const KARAOKE_CACHE_DIR = path.resolve('./database/sing_karaoke_cache');
const KARAOKE_CACHE_MAX_FILES = 30;
const SVC_CACHE_DIR = path.resolve('./database/sing_svc_cache');
const SVC_CACHE_MAX_FILES = 40;
const SVC_SCRIPT_PATH = path.resolve('./moduls/sing_svc.py');
const SVC_TIMEOUT_MS = Number(process.env.SVC_TIMEOUT_MS || 900_000);
const GUITAR_INTRO_SEC = 1.8;
const GUITAR_OUTRO_SEC = 2.6;
const MAX_FINAL_SING_SEC = 36;

let svcActiveRun = false;

export const MAX_SINGING_WORDS = 62;
export const MAX_SINGING_CHARS = 420;

export const TRENDING_INDO_SONGS = [
    {
        id: 'satu_bulan',
        title: 'Satu Bulan',
        artist: 'Bernadya',
        reff: [
            'Sudah adakah yang gantikanku,',
            'yang khawatirkanmu setiap waktu.',
            'Yang cerita tentang apa pun,',
            'sampai hal-hal tak perlu.',
            'Kalau bisa, jangan buru-buru,',
            'kalau bisa, jangan ada dulu.'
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
            id: picked.id,
            title: picked.title,
            artist: picked.artist,
            reff: picked.reff,
            syncedLyrics: '',
            source: 'curated',
            fallbackUsed: false,
            requestedQuery: ''
        };
    }

    const curated = findCuratedSong(trimmedQuery);
    if (curated) {
        return {
            id: curated.id,
            title: curated.title,
            artist: curated.artist,
            reff: curated.reff,
            syncedLyrics: '',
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
                    id: slugifySongKey(`${found.trackName || trimmedQuery}_${found.artistName || ''}`),
                    title: found.trackName || trimmedQuery,
                    artist: found.artistName || 'Indonesia',
                    reff: snippet,
                    syncedLyrics: found.syncedLyrics || '',
                    duration: Number(found.duration || 0),
                    source: 'lrclib',
                    fallbackUsed: false,
                    requestedQuery: trimmedQuery
                };
            }
        }
    } catch {}

    const fallback = pickNonRepeatingSong(chatId);
    return {
        id: fallback.id,
        title: fallback.title,
        artist: fallback.artist,
        reff: fallback.reff,
        syncedLyrics: '',
        source: 'curated_fallback',
        fallbackUsed: true,
        requestedQuery: trimmedQuery
    };
}

function slugifySongKey(raw = '') {
    const clean = normalizeMatchStr(raw).replace(/\s+/g, '_').slice(0, 48);
    if (clean) return clean;
    return crypto.createHash('sha1').update(String(raw || 'song')).digest('hex').slice(0, 16);
}

function parseLrcLines(syncedLyrics = '') {
    const lines = [];
    for (const rawLine of String(syncedLyrics || '').split(/\r?\n/)) {
        const m = rawLine.match(/^\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.+)$/);
        if (!m) continue;
        const mins = Number(m[1]);
        const secs = Number(m[2]);
        const frac = m[3] ? Number(`0.${m[3]}`) : 0;
        const text = normalizeMatchStr(m[4]);
        if (!text) continue;
        lines.push({ timeSec: mins * 60 + secs + frac, text });
    }
    return lines;
}

function findRepeatedChorusStartSec(lrcLines = [], trackDurationSec = 0) {
    if (lrcLines.length < 6) return null;
    const dur = trackDurationSec > 0 ? trackDurationSec : (lrcLines[lrcLines.length - 1]?.timeSec || 0) + 15;
    const minChorusSec = dur > 90 ? Math.max(35, dur * 0.22) : Math.max(15, dur * 0.18);
    const maxChorusSec = dur > 90 ? dur * 0.68 : dur * 0.78;

    const tokenize = (txt) => new Set(String(txt || '').split(' ').filter(w => w.length >= 3));
    const lineOverlap = (aSet, bSet) => {
        if (!aSet.size || !bSet.size) return 0;
        let hits = 0;
        for (const t of aSet) if (bSet.has(t)) hits += 1;
        return hits / Math.min(aSet.size, bSet.size);
    };

    const tokenSets = lrcLines.map(l => tokenize(l.text));

    // Find the earliest line in the chorus window whose 2-line phrase repeats >= 25s later
    let bestTime = null;
    let bestRepeats = 0;

    for (let i = 0; i < lrcLines.length - 1; i++) {
        const t = lrcLines[i].timeSec;
        if (t < minChorusSec || t > maxChorusSec) continue;
        if (tokenSets[i].size < 2) continue;

        let repeats = 0;
        let lastMatchTime = t;
        for (let j = i + 2; j < lrcLines.length; j++) {
            const tj = lrcLines[j].timeSec;
            if (tj - lastMatchTime < 22) continue;
            const sim1 = lineOverlap(tokenSets[i], tokenSets[j]);
            const sim2 = (lrcLines[j + 1] && tokenSets[i + 1].size >= 2)
                ? lineOverlap(tokenSets[i + 1], tokenSets[j + 1])
                : 0;
            if (sim1 >= 0.72 && (tokenSets[i + 1].size < 2 || sim2 >= 0.55)) {
                repeats += 1;
                lastMatchTime = tj;
            }
        }
        if (repeats >= 1 && repeats > bestRepeats) {
            bestRepeats = repeats;
            bestTime = t;
            // First strong repeated block (usually the main chorus entry) wins immediately if repeated 2+ times
            if (repeats >= 2) break;
        }
    }

    if (bestTime === null) return null;
    const maxStart = trackDurationSec > 40 ? Math.max(0, trackDurationSec - 28) : bestTime;
    return Math.max(0, Math.min(maxStart, bestTime));
}

export function findChorusStartSecFromSyncedLyrics(syncedLyrics = '', reffText = '', trackDurationSec = 0) {
    const lrcLines = parseLrcLines(syncedLyrics);
    if (!lrcLines.length) return null;

    const dur = trackDurationSec > 0 ? trackDurationSec : (lrcLines[lrcLines.length - 1]?.timeSec || 0) + 15;
    const minChorusSec = dur > 90 ? Math.max(35, dur * 0.22) : Math.max(15, dur * 0.18);
    const maxChorusSec = dur > 90 ? dur * 0.72 : dur * 0.80;

    // 1. Prefer direct matching of reffText strictly inside the chorus zone (never intro/verse 1!)
    const reffLines = String(reffText || '')
        .split(/\n+/)
        .map(l => normalizeMatchStr(l))
        .filter(l => l.length >= 6);

    let bestTime = null;
    let bestScore = 0;

    if (reffLines.length) {
        const firstTargetTokens = reffLines[0].split(' ').filter(w => w.length >= 3);
        if (firstTargetTokens.length) {
            for (let i = 0; i < lrcLines.length; i++) {
                const t = lrcLines[i].timeSec;
                // Strictly skip intro & early verse 1 lines
                if (t < minChorusSec) continue;

                const lineTokens = new Set(lrcLines[i].text.split(' ').filter(w => w.length >= 3));
                const hits = firstTargetTokens.filter(tok => lineTokens.has(tok)).length;
                let score = hits / firstTargetTokens.length;

                if (reffLines[1] && lrcLines[i + 1]) {
                    const nextTokens = reffLines[1].split(' ').filter(w => w.length >= 3);
                    if (nextTokens.length) {
                        const nextSet = new Set(lrcLines[i + 1].text.split(' ').filter(w => w.length >= 3));
                        const nextHits = nextTokens.filter(tok => nextSet.has(tok)).length;
                        score += (nextHits / nextTokens.length) * 0.55;
                    }
                }

                // Prefer main first chorus before outro repeat
                if (t > maxChorusSec) score -= 0.35;
                if (score > bestScore && score >= 0.65) {
                    bestScore = score;
                    bestTime = t;
                }
            }
        }
    }

    // 2. Fallback: detect the repeated chorus stanza directly from syncedLyrics timestamps
    if (bestTime === null) {
        bestTime = findRepeatedChorusStartSec(lrcLines, dur);
    }

    if (bestTime === null) return null;
    const maxStart = trackDurationSec > 40 ? Math.max(0, trackDurationSec - 28) : bestTime;
    return Math.max(0, Math.min(maxStart, bestTime));
}

async function probeFileDurationSec(filePath) {
    try {
        const { stdout } = await execFileAsync('ffprobe', [
            '-v', 'error',
            '-show_entries', 'format=duration',
            '-of', 'default=noprint_wrappers=1:nokey=1',
            filePath
        ], { timeout: 8_000 });
        const sec = Number.parseFloat(String(stdout || '').trim());
        return Number.isFinite(sec) && sec > 0 ? sec : 0;
    } catch {
        return 0;
    }
}

export async function findChorusStartSecByEnergy(filePath, trackDurationSec = 0, clipDurationSec = 26) {
    const dur = trackDurationSec || await probeFileDurationSec(filePath);
    if (dur <= clipDurationSec + 12) return 0;

    const fallbackStart = Math.round(Math.min(Math.max(42, dur * 0.33), Math.max(0, dur - clipDurationSec - 2)));
    const pcmPath = path.join(os.tmpdir(), `stevia_energy_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.s16le`);
    try {
        await execFileAsync('ffmpeg', [
            '-y', '-i', filePath,
            '-vn', '-ac', '1', '-ar', '8000',
            '-f', 's16le', '-acodec', 'pcm_s16le',
            pcmPath
        ], { timeout: 30_000 });
        const buf = await fs.readFile(pcmPath);
        const totalSamples = Math.floor(buf.length / 2);
        const winSamples = 8000 * 2; // 2s RMS windows
        const numWins = Math.floor(totalSamples / winSamples);
        if (numWins < 20) return fallbackStart;

        const energies = [];
        for (let w = 0; w < numWins; w++) {
            let sumSq = 0;
            const start = w * winSamples;
            for (let s = 0; s < winSamples; s += 8) {
                const v = buf.readInt16LE((start + s) * 2) / 32768;
                sumSq += v * v;
            }
            energies.push(Math.sqrt(sumSq / (winSamples / 8)));
        }

        // Skip intro & verse 1: search strictly from max(42s, 28%) to 68% of the song
        const spanWins = Math.max(4, Math.floor(clipDurationSec / 2));
        const minStartWin = Math.max(21, Math.floor(numWins * 0.28));
        const maxStartWin = Math.min(numWins - spanWins - 1, Math.floor(numWins * 0.68));
        if (maxStartWin <= minStartWin) return fallbackStart;

        let bestWin = minStartWin;
        let bestAvg = -1;
        for (let w = minStartWin; w <= maxStartWin; w++) {
            let sum = 0;
            for (let k = 0; k < spanWins; k++) sum += energies[w + k];
            const avg = sum / spanWins;
            if (avg > bestAvg) {
                bestAvg = avg;
                bestWin = w;
            }
        }
        return bestWin * 2;
    } catch {
        return fallbackStart;
    } finally {
        await fs.unlink(pcmPath).catch(() => {});
    }
}

async function pruneKaraokeCacheIfNeeded() {
    try {
        const files = (await fs.readdir(KARAOKE_CACHE_DIR)).filter(f => /\.(ogg|wav|mp3)$/i.test(f));
        if (files.length <= KARAOKE_CACHE_MAX_FILES) return;
        const stats = await Promise.all(files.map(async name => {
            const p = path.join(KARAOKE_CACHE_DIR, name);
            try {
                const st = await fs.stat(p);
                return { p, mtimeMs: st.mtimeMs };
            } catch {
                return null;
            }
        }));
        const sorted = stats.filter(Boolean).sort((a, b) => a.mtimeMs - b.mtimeMs);
        for (let i = 0; i < sorted.length - KARAOKE_CACHE_MAX_FILES; i++) {
            await fs.unlink(sorted[i].p).catch(() => {});
        }
    } catch {}
}

function scoreAcousticKaraokeVideo(video, songTitle = '', songArtist = '') {
    const title = String(video?.title || '').toLowerCase();
    const secs = Number(video?.seconds || 0);
    if (!video?.url || video?.live) return -999;
    if (secs > 0 && (secs < 90 || secs > 480)) return -100;

    let score = 0;
    const tNorm = normalizeMatchStr(songTitle);
    const aNorm = normalizeMatchStr(songArtist);
    const vNorm = normalizeMatchStr(title);

    for (const tok of tNorm.split(' ').filter(w => w.length >= 2)) {
        if (vNorm.includes(tok)) score += 6;
    }
    for (const tok of aNorm.split(' ').filter(w => w.length >= 3)) {
        if (vNorm.includes(tok)) score += 3;
    }

    if (/\b(?:akustik|acoustic|gitar|guitar)\b/.test(title)) score += 14;
    if (/\b(?:karaoke|minus\s*one|no\s*vocal|instrumental|instrumen|backing\s*track)\b/.test(title)) score += 12;
    if (/\b(?:nada\s*cewek|female\s*key|cewek|perempuan|key\s*female)\b/.test(title)) score += 8;
    if (/\b(?:tutorial|chord|kunci\s*gitar|lesson|belajar|reaction|reaksi|lirik\s*terjemahan|remix|koplo|dj\s+|jedag|slowed|8d|sped\s*up)\b/.test(title)) {
        score -= 22;
    }
    if (/\b(?:official\s*music\s*video|official\s*video|mv)\b/.test(title) && !/\b(?:karaoke|instrumental|akustik|acoustic)\b/.test(title)) {
        score -= 18;
    }
    return score;
}

export async function fetchAcousticKaraokeReffClip({ song, targetDurationSec = 34 } = {}) {
    const safeTitle = String(song?.title || '').trim();
    const safeArtist = String(song?.artist || '').trim();
    if (!safeTitle) return null;

    const slug = slugifySongKey(song?.id || `${safeTitle}_${safeArtist}`);
    const cacheClipPath = path.join(KARAOKE_CACHE_DIR, `${slug}.ogg`);
    if (fsSync.existsSync(cacheClipPath)) {
        try {
            const st = await fs.stat(cacheClipPath);
            if (st.size >= 15_000) {
                const now = new Date();
                fs.utimes(cacheClipPath, now, now).catch(() => {});
                const pcm = await decodeToPcm48kMono(cacheClipPath);
                if (pcm.length >= SING_SAMPLE_RATE * 2 * 10) {
                    return { pcm, title: `${safeTitle} (Karaoke Akustik)`, fromCache: true };
                }
            }
        } catch {}
    }

    const queries = [
        `${safeTitle} ${safeArtist} karaoke akustik gitar`.trim(),
        `${safeTitle} ${safeArtist} acoustic karaoke`.trim(),
        `${safeTitle} ${safeArtist} karaoke instrumental`.trim()
    ];

    let bestVideo = null;
    let bestScore = -999;

    for (const q of queries) {
        try {
            const res = await yts(q);
            const list = Array.isArray(res?.videos) ? res.videos.slice(0, 8) : [];
            for (const v of list) {
                const sc = scoreAcousticKaraokeVideo(v, safeTitle, safeArtist);
                if (sc > bestScore) {
                    bestScore = sc;
                    bestVideo = v;
                }
            }
            if (bestVideo && bestScore >= 20) break;
        } catch {}
    }

    let downloaded = null;
    const tmpOutDir = path.join(os.tmpdir(), 'stevia_karaoke_dl');
    try {
        await fs.mkdir(tmpOutDir, { recursive: true });
        if (bestVideo && bestScore >= 6) {
            downloaded = await downloadAudioSmart({
                url: bestVideo.url,
                title: `${safeTitle} ${safeArtist} karaoke akustik`,
                expectedDuration: Number(bestVideo.seconds || 0),
                outDir: tmpOutDir
            });
        } else {
            downloaded = await downloadAudioSmart({
                title: `${safeTitle} ${safeArtist} karaoke akustik`,
                expectedDuration: 0,
                outDir: tmpOutDir
            });
        }
    } catch (err) {
        console.warn('⚠️ Karaoke akustik gagal diunduh, pakai iringan gitar akustik cadangan:', err.message);
        return null;
    }

    if (!downloaded?.filePath || !fsSync.existsSync(downloaded.filePath)) {
        return null;
    }

    const dlPath = downloaded.filePath;
    const clipSec = Math.max(24, Math.min(40, Math.round(targetDurationSec)));
    try {
        const trackDur = await probeFileDurationSec(dlPath);
        let syncedLyrics = song?.syncedLyrics || '';
        if (!syncedLyrics) {
            try {
                const lyr = await searchLyricsKeyless(`${safeTitle} ${safeArtist}`.trim());
                if (lyr?.syncedLyrics) syncedLyrics = lyr.syncedLyrics;
            } catch {}
        }

        let startSec = findChorusStartSecFromSyncedLyrics(syncedLyrics, song?.reff || '', trackDur);
        if (startSec === null) {
            startSec = await findChorusStartSecByEnergy(dlPath, trackDur, clipSec);
        } else {
            startSec = Math.max(0, startSec - GUITAR_INTRO_SEC);
        }
        if (trackDur > clipSec + 4) {
            startSec = Math.max(0, Math.min(trackDur - clipSec - 1, startSec));
        }

        await fs.mkdir(KARAOKE_CACHE_DIR, { recursive: true });
        await execFileAsync('ffmpeg', [
            '-y',
            '-ss', startSec.toFixed(2),
            '-i', dlPath,
            '-t', String(clipSec),
            '-vn', '-ac', '1', '-ar', String(SING_SAMPLE_RATE),
            '-c:a', 'libopus', '-application', 'audio', '-b:a', '64k',
            '-f', 'ogg',
            cacheClipPath
        ], { timeout: 45_000 });

        const pcm = await decodeToPcm48kMono(cacheClipPath);
        if (pcm.length < SING_SAMPLE_RATE * 2 * 10) {
            await fs.unlink(cacheClipPath).catch(() => {});
            return null;
        }
        pruneKaraokeCacheIfNeeded().catch(() => {});
        console.log(`🎸 Karaoke akustik tersimpan [${downloaded.source} · start=${startSec.toFixed(1)}s · ${clipSec}s] "${downloaded.title || safeTitle}"`);
        return {
            pcm,
            title: downloaded.title || `${safeTitle} (Karaoke Akustik)`,
            fromCache: false,
            startSec
        };
    } catch (err) {
        console.warn('⚠️ Gagal memotong reff karaoke akustik:', err.message);
        return null;
    } finally {
        await fs.unlink(dlPath).catch(() => {});
    }
}

// Karplus-Strong plucked acoustic guitar fallback so singing VNs always have warm guitar backing
function addKarplusStrongNote(target, startIdx, freq, durationSec, gain, sampleRate = SING_SAMPLE_RATE) {
    const nSamples = Math.min(Math.floor(durationSec * sampleRate), target.length - startIdx);
    if (nSamples <= 0 || startIdx < 0) return;

    const period = Math.max(2, Math.round(sampleRate / freq));
    const ring = new Float32Array(period);
    let seed = Math.round(freq * 131 + startIdx * 17) & 0x7fffffff;
    for (let i = 0; i < period; i++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        ring[i] = ((seed / 0x7fffffff) * 2 - 1);
    }
    // Slight warm body low-pass on initial pluck burst
    for (let i = 1; i < period; i++) {
        ring[i] = 0.55 * ring[i] + 0.45 * ring[i - 1];
    }

    const damping = freq > 300 ? 0.9942 : 0.9964;
    let idx = 0;
    const attackSamples = Math.round(sampleRate * 0.008);
    const releaseStart = Math.max(attackSamples, nSamples - Math.round(sampleRate * 0.18));

    for (let i = 0; i < nSamples; i++) {
        const nextIdx = (idx + 1) % period;
        const sample = ring[idx];
        ring[idx] = damping * 0.5 * (sample + ring[nextIdx]);
        idx = nextIdx;

        let env = 1.0;
        if (i < attackSamples) env = i / attackSamples;
        else if (i > releaseStart) env = Math.max(0, (nSamples - i) / Math.max(1, nSamples - releaseStart));

        target[startIdx + i] += sample * gain * env;
    }
}

export function synthesizeAcousticGuitarChordPcm({ songId = '', totalSamples, sampleRate = SING_SAMPLE_RATE } = {}) {
    const out = new Float32Array(totalSamples);
    // Warm indie-pop Indonesian acoustic progressions (frequencies in Hz)
    const progressions = [
        // C - G - Am - F (bright warm)
        [
            [130.81, 164.81, 196.00, 261.63, 329.63],
            [98.00, 123.47, 196.00, 246.94, 392.00],
            [110.00, 164.81, 220.00, 261.63, 329.63],
            [87.31, 130.81, 174.61, 220.00, 261.63]
        ],
        // Am - F - C - G (galau soft ballad)
        [
            [110.00, 164.81, 220.00, 261.63, 329.63],
            [87.31, 130.81, 174.61, 220.00, 349.23],
            [130.81, 164.81, 196.00, 261.63, 329.63],
            [98.00, 146.83, 196.00, 246.94, 293.66]
        ],
        // G - D - Em - C (cozy acoustic)
        [
            [98.00, 123.47, 196.00, 246.94, 392.00],
            [146.83, 220.00, 293.66, 369.99],
            [82.41, 123.47, 164.81, 196.00, 246.94, 329.63],
            [130.81, 164.81, 196.00, 261.63, 329.63]
        ]
    ];
    let hash = 0;
    for (const ch of String(songId || '')) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    const chords = progressions[hash % progressions.length];

    const beatSec = 0.72; // ~83 BPM acoustic ballad
    const barSamples = Math.round(beatSec * 4 * sampleRate);
    let barIdx = 0;
    for (let pos = 0; pos < totalSamples; pos += barSamples) {
        const chord = chords[barIdx % chords.length];
        barIdx += 1;
        // Gentle strum pattern: down (0), soft up/pluck (1.5), down (2), arpeggio (3)
        chord.forEach((f, sIdx) => {
            addKarplusStrongNote(out, pos + Math.round(sIdx * 0.022 * sampleRate), f, 2.7, 0.145, sampleRate);
        });
        const midPos = pos + Math.round(beatSec * 1.5 * sampleRate);
        chord.slice(1).forEach((f, sIdx) => {
            addKarplusStrongNote(out, midPos + Math.round(sIdx * 0.018 * sampleRate), f, 1.5, 0.08, sampleRate);
        });
        const beat2Pos = pos + Math.round(beatSec * 2.0 * sampleRate);
        chord.forEach((f, sIdx) => {
            addKarplusStrongNote(out, beat2Pos + Math.round(sIdx * 0.024 * sampleRate), f, 1.8, 0.105, sampleRate);
        });
        const arpPos = pos + Math.round(beatSec * 3.0 * sampleRate);
        if (chord[2]) addKarplusStrongNote(out, arpPos, chord[2], 1.1, 0.085, sampleRate);
        if (chord[3]) addKarplusStrongNote(out, arpPos + Math.round(0.24 * sampleRate), chord[3], 1.0, 0.075, sampleRate);
    }

    const pcm = Buffer.alloc(totalSamples * 2);
    for (let i = 0; i < totalSamples; i++) {
        const s = Math.max(-0.98, Math.min(0.98, out[i]));
        pcm.writeInt16LE(Math.round(s * 32767), i * 2);
    }
    return pcm;
}

function applyIntimateVocalWarmth(voiceFloat, sampleRate = SING_SAMPLE_RATE) {
    // Subtle bedroom acoustic echo (48ms + 96ms taps) so Stevia sounds closer & warmer with guitar
    const out = new Float32Array(voiceFloat.length);
    const tap1 = Math.round(0.048 * sampleRate);
    const tap2 = Math.round(0.096 * sampleRate);
    let lpState = 0;
    for (let i = 0; i < voiceFloat.length; i++) {
        const dry = voiceFloat[i];
        const e1 = i >= tap1 ? voiceFloat[i - tap1] * 0.16 : 0;
        const e2 = i >= tap2 ? voiceFloat[i - tap2] * 0.09 : 0;
        // Soft low-pass damping on echoes for warm room tail
        lpState = lpState * 0.65 + (e1 + e2) * 0.35;
        out[i] = dry + lpState;
    }
    return out;
}

export async function mixVoiceWithAcousticGuitar({ voiceBuffer, song } = {}) {
    if (!voiceBuffer?.length) throw new Error('Buffer suara Stevia kosong.');

    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const voiceInPath = path.join(os.tmpdir(), `stevia_sing_v_${id}.ogg`);
    const pcmOutPath = path.join(os.tmpdir(), `stevia_sing_mix_${id}.s16le`);
    const oggOutPath = path.join(os.tmpdir(), `stevia_sing_mix_${id}.ogg`);

    try {
        await fs.writeFile(voiceInPath, voiceBuffer);
        const rawVoicePcm = await decodeToPcm48kMono(voiceInPath);
        if (rawVoicePcm.length < SING_SAMPLE_RATE * 2) {
            throw new Error('Audio suara Stevia terlalu pendek untuk di-mix.');
        }

        const introSamples = Math.round(GUITAR_INTRO_SEC * SING_SAMPLE_RATE);
        const outroSamples = Math.round(GUITAR_OUTRO_SEC * SING_SAMPLE_RATE);
        const maxVoiceSamples = Math.round((MAX_FINAL_SING_SEC - GUITAR_INTRO_SEC - GUITAR_OUTRO_SEC) * SING_SAMPLE_RATE);
        const voiceSamples = Math.min(Math.floor(rawVoicePcm.length / 2), maxVoiceSamples);
        const totalSamples = introSamples + voiceSamples + outroSamples;
        const totalDurationSec = totalSamples / SING_SAMPLE_RATE;

        // Normalize vocal PCM & apply soft bedroom reverb warmth
        const voiceFloat = new Float32Array(voiceSamples);
        let maxVoiceAbs = 0;
        for (let i = 0; i < voiceSamples; i++) {
            const v = rawVoicePcm.readInt16LE(i * 2) / 32768;
            voiceFloat[i] = v;
            const a = Math.abs(v);
            if (a > maxVoiceAbs) maxVoiceAbs = a;
        }
        const vNorm = maxVoiceAbs > 0.05 ? Math.min(1.35, 0.85 / maxVoiceAbs) : 1.0;
        for (let i = 0; i < voiceSamples; i++) voiceFloat[i] *= vNorm;
        const warmVoice = applyIntimateVocalWarmth(voiceFloat, SING_SAMPLE_RATE);

        // Fetch real acoustic karaoke reff clip (fallback to Karplus-Strong acoustic chords)
        const karaoke = await fetchAcousticKaraokeReffClip({ song, targetDurationSec: Math.ceil(totalDurationSec + 2) });
        let backingType = 'acoustic_synth';
        let backingTitle = 'Gitar Akustik';
        let guitarPcm = null;

        if (karaoke?.pcm && karaoke.pcm.length >= SING_SAMPLE_RATE * 2 * 6) {
            guitarPcm = karaoke.pcm;
            backingType = 'karaoke';
            backingTitle = karaoke.title || `${song?.title || 'Lagu'} (Karaoke Akustik)`;
        } else {
            guitarPcm = synthesizeAcousticGuitarChordPcm({
                songId: song?.id || song?.title || '',
                totalSamples,
                sampleRate: SING_SAMPLE_RATE
            });
        }

        const gSamplesAvail = Math.floor(guitarPcm.length / 2);
        const guitarFloat = new Float32Array(totalSamples);
        let maxGuitarAbs = 0;
        for (let i = 0; i < totalSamples; i++) {
            // Loop cleanly if karaoke clip was slightly shorter than target
            const gVal = guitarPcm.readInt16LE((i % gSamplesAvail) * 2) / 32768;
            guitarFloat[i] = gVal;
            const a = Math.abs(gVal);
            if (a > maxGuitarAbs) maxGuitarAbs = a;
        }
        const gNorm = maxGuitarAbs > 0.05 ? Math.min(1.6, 0.78 / maxGuitarAbs) : 1.0;

        // Dynamic ducking envelope: louder during intro/outro/pauses, softer while Stevia sings
        const fadeInSamples = Math.round(1.0 * SING_SAMPLE_RATE);
        const fadeOutSamples = Math.round(2.4 * SING_SAMPLE_RATE);
        const mixedPcm = Buffer.alloc(totalSamples * 2);
        let duckGain = 0.56;
        const duckTargetSing = backingType === 'karaoke' ? 0.34 : 0.30;
        const duckTargetSolo = backingType === 'karaoke' ? 0.58 : 0.48;

        for (let i = 0; i < totalSamples; i++) {
            const vIdx = i - introSamples;
            const vSample = (vIdx >= 0 && vIdx < voiceSamples) ? warmVoice[vIdx] : 0;

            const isSinging = vIdx >= 0 && vIdx < voiceSamples && Math.abs(vSample) > 0.035;
            const target = isSinging ? duckTargetSing : duckTargetSolo;
            duckGain += (target - duckGain) * (isSinging ? 0.0008 : 0.00025);

            let env = 1.0;
            if (i < fadeInSamples) env = i / fadeInSamples;
            else if (i > totalSamples - fadeOutSamples) {
                env = Math.max(0, (totalSamples - i) / fadeOutSamples);
            }

            const gSample = guitarFloat[i] * gNorm * duckGain * env;
            const rawSum = vSample * 0.90 + gSample;
            // Smooth tanh soft-limiter prevents clipping on Android speakers
            const limited = Math.tanh(rawSum * 1.05);
            mixedPcm.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(limited * 32767))), i * 2);
        }

        await fs.writeFile(pcmOutPath, mixedPcm);
        const encoded = await encodePcm48kToOggOpus(pcmOutPath, oggOutPath, '');
        if (!encoded?.buffer?.length) {
            throw new Error('Gagal encode hasil mix gitar akustik.');
        }

        const waveform = computeWaveformFromPcm16(mixedPcm, 64);
        return {
            buffer: encoded.buffer,
            mimetype: 'audio/ogg; codecs=opus',
            durationSec: encoded.durationSec || totalDurationSec,
            waveform,
            backingType,
            backingTitle
        };
    } finally {
        await fs.unlink(voiceInPath).catch(() => {});
        await fs.unlink(pcmOutPath).catch(() => {});
        await fs.unlink(oggOutPath).catch(() => {});
    }
}

// ==========================================
// SEED-VC + DEMUCS SINGING VOICE CONVERSION
// ==========================================

function isSvcEnabled() {
    const raw = String(process.env.SVC_ENABLED ?? 'true').trim().toLowerCase();
    return !['false', '0', 'no', 'off'].includes(raw);
}

export function findSvcPython() {
    const candidates = [
        process.env.SVC_PYTHON ? path.resolve(process.env.SVC_PYTHON) : '',
        path.resolve('./models/svc_venv/bin/python'),
        path.resolve('./models/svc_venv/bin/python3'),
        path.resolve('./models/svc_venv/Scripts/python.exe')
    ].filter(Boolean);
    for (const p of candidates) {
        if (fsSync.existsSync(p)) return p;
    }
    return '';
}

export function findSeedVcDir() {
    const candidates = [
        process.env.SVC_SEEDVC_DIR ? path.resolve(process.env.SVC_SEEDVC_DIR) : '',
        path.resolve('./models/seed-vc')
    ].filter(Boolean);
    for (const dir of candidates) {
        if (fsSync.existsSync(path.join(dir, 'inference.py'))) return dir;
    }
    return '';
}

export function findSvcRefAudio() {
    if (process.env.SVC_REF_AUDIO) {
        const explicit = path.resolve(process.env.SVC_REF_AUDIO);
        if (fsSync.existsSync(explicit)) return explicit;
    }
    try {
        const f5Ref = findF5TtsRefAudio();
        if (f5Ref && fsSync.existsSync(f5Ref)) return f5Ref;
    } catch {}
    const fallback = path.resolve('./models/f5tts/ref.wav');
    return fsSync.existsSync(fallback) ? fallback : '';
}

export function isSvcReady() {
    return Boolean(
        isSvcEnabled()
        && findSvcPython()
        && findSeedVcDir()
        && findSvcRefAudio()
        && fsSync.existsSync(SVC_SCRIPT_PATH)
    );
}

export function getSvcStatus() {
    const python = findSvcPython();
    const seedVcDir = findSeedVcDir();
    const refAudio = findSvcRefAudio();
    const scriptExists = fsSync.existsSync(SVC_SCRIPT_PATH);
    return {
        enabled: isSvcEnabled(),
        ready: Boolean(isSvcEnabled() && python && seedVcDir && refAudio && scriptExists),
        python,
        seedVcDir,
        refAudio,
        scriptExists
    };
}

function getSvcRefSignature(refPath = '') {
    try {
        const st = fsSync.statSync(refPath);
        return crypto
            .createHash('sha1')
            .update(`${refPath}:${st.size}:${Math.round(st.mtimeMs)}`)
            .digest('hex')
            .slice(0, 10);
    } catch {
        return 'noref';
    }
}

function getSvcRuntimeOptions() {
    const steps = Math.max(10, Math.min(60, Number.parseInt(process.env.SVC_DIFFUSION_STEPS || '20', 10) || 20));
    const threads = Math.max(1, Math.min(8, Number.parseInt(process.env.SVC_THREADS || '7', 10) || 7));
    const semitone = Number.parseInt(process.env.SVC_SEMITONE_SHIFT || '0', 10) || 0;
    const autoF0 = ['1', 'true', 'yes', 'ya'].includes(String(process.env.SVC_AUTO_F0_ADJUST || 'false').trim().toLowerCase());
    const parsedCfg = Number.parseFloat(process.env.SVC_CFG_RATE || '0.5');
    const cfg = Number.isFinite(parsedCfg) ? Math.max(0.0, Math.min(1.0, parsedCfg)) : 0.5;
    const demucsModel = String(process.env.SVC_DEMUCS_MODEL || 'htdemucs');
    return { steps, threads, semitone, autoF0, cfg, demucsModel };
}

export function getSvcCachePath(song = {}, refAudioPath = '') {
    const slug = slugifySongKey(song?.id || `${song?.title || 'lagu'}_${song?.artist || ''}`);
    const refPath = refAudioPath || findSvcRefAudio();
    const refSig = getSvcRefSignature(refPath);
    const { steps, semitone, autoF0, cfg } = getSvcRuntimeOptions();
    const cfgTag = String(Math.round(cfg * 100));
    const afTag = autoF0 ? 'af1' : 'af0';
    // v3: exact reff/chorus start (skip intro/verse 1) + softer Indonesian singing mix
    return path.join(SVC_CACHE_DIR, `${slug}_${refSig}_v3_st${steps}_c${cfgTag}_${afTag}_s${semitone}.ogg`);
}

export function isSvcCoverCached(song = {}) {
    const cachePath = getSvcCachePath(song);
    try {
        const st = fsSync.statSync(cachePath);
        return st.isFile() && st.size >= 15_000;
    } catch {
        return false;
    }
}

async function pruneSvcCacheIfNeeded() {
    try {
        const files = (await fs.readdir(SVC_CACHE_DIR)).filter(f => /\.ogg$/i.test(f));
        if (files.length <= SVC_CACHE_MAX_FILES) return;
        const stats = await Promise.all(files.map(async name => {
            const p = path.join(SVC_CACHE_DIR, name);
            try {
                const st = await fs.stat(p);
                return { p, mtimeMs: st.mtimeMs };
            } catch {
                return null;
            }
        }));
        const sorted = stats.filter(Boolean).sort((a, b) => a.mtimeMs - b.mtimeMs);
        for (let i = 0; i < sorted.length - SVC_CACHE_MAX_FILES; i++) {
            await fs.unlink(sorted[i].p).catch(() => {});
        }
    } catch {}
}

export function scoreCoverForSvc(video, songTitle = '', songArtist = '') {
    const title = String(video?.title || '').toLowerCase();
    const secs = Number(video?.seconds || 0);
    if (!video?.url || video?.live) return -999;
    if (secs > 0 && (secs < 60 || secs > 480)) return -100;

    let score = 0;
    const tNorm = normalizeMatchStr(songTitle);
    const aNorm = normalizeMatchStr(songArtist);
    const vNorm = normalizeMatchStr(title);

    for (const tok of tNorm.split(' ').filter(w => w.length >= 2)) {
        if (vNorm.includes(tok)) score += 7;
    }
    for (const tok of aNorm.split(' ').filter(w => w.length >= 3)) {
        if (vNorm.includes(tok)) score += 3;
    }

    // Seed-VC needs REAL singing vocals + acoustic guitar backing
    if (/\b(?:cover|unplugged|live\s*session|acoustic\s*version|versi\s*akustik)\b/.test(title)) score += 12;
    if (/\b(?:akustik|acoustic|gitar|guitar)\b/.test(title)) score += 14;
    if (/\b(?:cewek|female|perempuan|wanita|girl|gadis)\b/.test(title)) score += 9;
    if (/\b(?:lirik|lyrics?)\b/.test(title) && !/\b(?:karaoke|instrumental|no\s*vocal)\b/.test(title)) score += 2;

    // Penalize karaoke / no-vocal tracks (no pitch F0 for Seed-VC!)
    if (/\b(?:karaoke|minus\s*one|no\s*vocal|instrumental|instrumen|backing\s*track|tanpa\s*vokal|off\s*vocal)\b/.test(title)) {
        score -= 32;
    }
    if (/\b(?:tutorial|chord|kunci\s*gitar|lesson|belajar|reaction|reaksi|remix|koplo|dj\s+|jedag|slowed|8d|sped\s*up|nightcore|chipmunk|mashup|medley|full\s*album|1\s*jam|playlist)\b/.test(title)) {
        score -= 26;
    }
    return score;
}

export async function fetchCoverReffClipForSvc({ song, targetDurationSec = 30 } = {}) {
    const safeTitle = String(song?.title || '').trim();
    const safeArtist = String(song?.artist || '').trim();
    if (!safeTitle) throw new Error('Judul lagu kosong untuk SVC.');

    const queries = [
        `${safeTitle} ${safeArtist} cover akustik gitar cewek`.trim(),
        `${safeTitle} ${safeArtist} acoustic guitar cover female`.trim(),
        `${safeTitle} ${safeArtist} acoustic cover`.trim(),
        `${safeTitle} ${safeArtist} official audio`.trim()
    ];

    let bestVideo = null;
    let bestScore = -999;

    for (const q of queries) {
        try {
            const res = await yts(q);
            const list = Array.isArray(res?.videos) ? res.videos.slice(0, 8) : [];
            for (const v of list) {
                const sc = scoreCoverForSvc(v, safeTitle, safeArtist);
                if (sc > bestScore) {
                    bestScore = sc;
                    bestVideo = v;
                }
            }
            if (bestVideo && bestScore >= 28) break;
        } catch {}
    }

    const tmpOutDir = path.join(os.tmpdir(), 'stevia_svc_dl');
    await fs.mkdir(tmpOutDir, { recursive: true });

    let downloaded = null;
    const downloadAttempts = [];
    if (bestVideo && bestScore >= 6) {
        downloadAttempts.push({
            url: bestVideo.url,
            title: `${safeTitle} ${safeArtist} cover akustik`.trim(),
            expectedDuration: Number(bestVideo.seconds || 0),
            outDir: tmpOutDir
        });
    }
    downloadAttempts.push({
        title: `${safeTitle} ${safeArtist}`.trim(),
        expectedDuration: 0,
        outDir: tmpOutDir
    });

    let lastDlErr = null;
    for (const attempt of downloadAttempts) {
        try {
            const dl = await downloadAudioSmart(attempt);
            if (dl?.filePath && fsSync.existsSync(dl.filePath)) {
                downloaded = dl;
                break;
            }
        } catch (err) {
            lastDlErr = err;
            console.warn(`⚠️ Download lagu SVC percobaan "${attempt.title}" gagal: ${err.message}`);
        }
    }

    if (!downloaded?.filePath || !fsSync.existsSync(downloaded.filePath)) {
        throw new Error(`Gagal mengunduh audio lagu "${safeTitle}" untuk SVC: ${lastDlErr?.message || 'tidak ditemukan'}`);
    }

    const dlPath = downloaded.filePath;
    const clipSec = Math.max(22, Math.min(36, Math.round(targetDurationSec)));
    const wavPath = path.join(tmpOutDir, `svc_clip_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.wav`);

    try {
        const trackDur = await probeFileDurationSec(dlPath);
        let syncedLyrics = song?.syncedLyrics || '';
        if (!syncedLyrics) {
            try {
                const lyr = await searchLyricsKeyless(`${safeTitle} ${safeArtist}`.trim());
                if (lyr?.syncedLyrics) syncedLyrics = lyr.syncedLyrics;
            } catch {}
        }

        let startMethod = 'lrc';
        let startSec = findChorusStartSecFromSyncedLyrics(syncedLyrics, song?.reff || '', trackDur);
        if (startSec === null) {
            startMethod = 'energy';
            startSec = await findChorusStartSecByEnergy(dlPath, trackDur, clipSec);
        }
        if (trackDur > clipSec + 4) {
            startSec = Math.max(0, Math.min(trackDur - clipSec - 1, startSec));
        }

        // Export clean stereo 44.1kHz WAV (optimal input for Demucs htdemucs)
        await execFileAsync('ffmpeg', [
            '-y',
            '-ss', startSec.toFixed(2),
            '-i', dlPath,
            '-t', String(clipSec),
            '-vn', '-ac', '2', '-ar', '44100',
            '-c:a', 'pcm_s16le',
            wavPath
        ], { timeout: 45_000 });

        const outDur = await probeFileDurationSec(wavPath);
        if (outDur < 8) {
            await fs.unlink(wavPath).catch(() => {});
            throw new Error('Klip audio cover terlalu pendek setelah dipotong.');
        }

        console.log(`🎧 Klip reff SVC siap [${downloaded.source} · ${startMethod} · start=${startSec.toFixed(1)}s · ${outDur.toFixed(1)}s] "${downloaded.title || safeTitle}"`);
        return {
            wavPath,
            durationSec: outDur,
            startSec,
            title: downloaded.title || `${safeTitle} (Cover Akustik)`,
            source: downloaded.source || 'audio'
        };
    } finally {
        await fs.unlink(dlPath).catch(() => {});
    }
}

function applySoftSingingPolish(voiceFloat, sampleRate = SING_SAMPLE_RATE) {
    // Gentle vocal smoothing tailored for Seed-VC singing:
    // 1. Soft DC/rumble high-pass (~90Hz)
    // 2. Gentle warm low-pass (~8.2kHz) to tame harsh metallic diffusion hiss
    // 3. Intimate bedroom acoustic tail so the voice blends softly with guitar
    const n = voiceFloat.length;
    const filtered = new Float32Array(n);

    const hpAlpha = Math.exp((-2 * Math.PI * 90) / sampleRate);
    const lpAlpha = 1 - Math.exp((-2 * Math.PI * 8200) / sampleRate);
    let hpPrevIn = 0;
    let hpPrevOut = 0;
    let lpState = 0;

    for (let i = 0; i < n; i++) {
        const x = voiceFloat[i];
        const hp = hpAlpha * (hpPrevOut + x - hpPrevIn);
        hpPrevIn = x;
        hpPrevOut = hp;
        lpState += lpAlpha * (hp - lpState);
        filtered[i] = lpState;
    }

    // Softer, slightly lusher bedroom reverb taps (52ms, 108ms, 175ms)
    const out = new Float32Array(n);
    const tap1 = Math.round(0.052 * sampleRate);
    const tap2 = Math.round(0.108 * sampleRate);
    const tap3 = Math.round(0.175 * sampleRate);
    let revLp = 0;
    for (let i = 0; i < n; i++) {
        const dry = filtered[i];
        const e1 = i >= tap1 ? filtered[i - tap1] * 0.19 : 0;
        const e2 = i >= tap2 ? filtered[i - tap2] * 0.11 : 0;
        const e3 = i >= tap3 ? filtered[i - tap3] * 0.06 : 0;
        revLp = revLp * 0.72 + (e1 + e2 + e3) * 0.28;
        out[i] = dry + revLp;
    }
    return out;
}

async function mixSvcStemsToOpus({ vocalsPath, instrumentalPath, oggOutPath }) {
    const pcmOutPath = path.join(os.tmpdir(), `stevia_svc_mix_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.s16le`);
    try {
        const [rawVocPcm, rawInstPcm] = await Promise.all([
            decodeToPcm48kMono(vocalsPath),
            decodeToPcm48kMono(instrumentalPath)
        ]);
        const vocSamples = Math.floor(rawVocPcm.length / 2);
        const instSamples = Math.floor(rawInstPcm.length / 2);
        if (vocSamples < SING_SAMPLE_RATE * 4) {
            throw new Error('Output vokal Seed-VC terlalu pendek.');
        }
        const totalSamples = instSamples > SING_SAMPLE_RATE * 4
            ? Math.min(vocSamples, instSamples)
            : vocSamples;

        const vocFloat = new Float32Array(totalSamples);
        let maxVocAbs = 0;
        for (let i = 0; i < totalSamples; i++) {
            const v = rawVocPcm.readInt16LE(i * 2) / 32768;
            vocFloat[i] = v;
            const a = Math.abs(v);
            if (a > maxVocAbs) maxVocAbs = a;
        }
        const vNorm = maxVocAbs > 0.04 ? Math.min(1.4, 0.80 / maxVocAbs) : 1.0;
        for (let i = 0; i < totalSamples; i++) vocFloat[i] *= vNorm;
        const warmVoc = applySoftSingingPolish(vocFloat, SING_SAMPLE_RATE);

        const instFloat = new Float32Array(totalSamples);
        let maxInstAbs = 0;
        for (let i = 0; i < totalSamples; i++) {
            const g = i < instSamples ? (rawInstPcm.readInt16LE(i * 2) / 32768) : 0;
            instFloat[i] = g;
            const a = Math.abs(g);
            if (a > maxInstAbs) maxInstAbs = a;
        }
        const gNorm = maxInstAbs > 0.04 ? Math.min(1.6, 0.82 / maxInstAbs) : 1.0;

        const fadeInSamples = Math.round(1.0 * SING_SAMPLE_RATE);
        const fadeOutSamples = Math.round(2.4 * SING_SAMPLE_RATE);
        const mixedPcm = Buffer.alloc(totalSamples * 2);

        for (let i = 0; i < totalSamples; i++) {
            let env = 1.0;
            if (i < fadeInSamples) env = i / fadeInSamples;
            else if (i > totalSamples - fadeOutSamples) {
                env = Math.max(0, (totalSamples - i) / fadeOutSamples);
            }
            // Sit vocals softly inside the acoustic guitar so it feels natural and gentle
            const rawSum = (warmVoc[i] * 0.84 + instFloat[i] * gNorm * 0.64) * env;
            const limited = Math.tanh(rawSum * 1.02);
            mixedPcm.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(limited * 32767))), i * 2);
        }

        await fs.writeFile(pcmOutPath, mixedPcm);
        const encoded = await encodePcm48kToOggOpus(pcmOutPath, oggOutPath, '');
        if (!encoded?.buffer?.length) {
            throw new Error('Gagal encode hasil cover Seed-VC ke Opus.');
        }

        return {
            buffer: encoded.buffer,
            mimetype: 'audio/ogg; codecs=opus',
            durationSec: encoded.durationSec || (totalSamples / SING_SAMPLE_RATE),
            waveform: computeWaveformFromPcm16(mixedPcm, 64)
        };
    } finally {
        await fs.unlink(pcmOutPath).catch(() => {});
    }
}

export async function synthesizeSteviaSingingCoverSvc({ song, targetDurationSec = 30 } = {}) {
    if (!isSvcReady()) {
        throw new Error('SVC (Seed-VC + Demucs) belum terpasang di VPS.');
    }

    const refAudio = findSvcRefAudio();
    const cachePath = getSvcCachePath(song, refAudio);
    if (fsSync.existsSync(cachePath)) {
        try {
            const st = await fs.stat(cachePath);
            if (st.size >= 15_000) {
                const now = new Date();
                fs.utimes(cachePath, now, now).catch(() => {});
                const [buffer, pcm] = await Promise.all([
                    fs.readFile(cachePath),
                    decodeToPcm48kMono(cachePath)
                ]);
                const durationSec = pcm.length >= 2 ? (pcm.length / 2) / SING_SAMPLE_RATE : 0;
                if (buffer.length >= 15_000 && durationSec >= 6) {
                    return {
                        buffer,
                        mimetype: 'audio/ogg; codecs=opus',
                        durationSec,
                        waveform: computeWaveformFromPcm16(pcm, 64),
                        engine: 'seed-vc',
                        backingType: 'separated_acoustic',
                        backingTitle: 'Gitar Akustik',
                        sourceTitle: song?.title || 'Cover Akustik',
                        fromCache: true
                    };
                }
            }
        } catch {}
    }

    if (svcActiveRun) {
        throw new Error('Engine nyanyi SVC sedang memproses lagu lain, coba sebentar lagi.');
    }

    svcActiveRun = true;
    const pyBin = findSvcPython();
    const seedVcDir = findSeedVcDir();
    const tmpWorkDir = path.join(os.tmpdir(), `stevia_svc_work_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
    const tmpOggPath = path.join(tmpWorkDir, 'final_cover.ogg');
    let clip = null;

    try {
        clip = await fetchCoverReffClipForSvc({ song, targetDurationSec });
        await fs.mkdir(tmpWorkDir, { recursive: true });

        const opts = getSvcRuntimeOptions();
        const steps = String(opts.steps);
        const threads = String(opts.threads);
        const semitone = String(opts.semitone);
        const autoF0 = opts.autoF0 ? 'true' : 'false';
        const cfg = String(opts.cfg);
        const demucsModel = opts.demucsModel;

        console.log(`🎙️ Memulai SVC Seed-VC + Demucs untuk "${song?.title || 'Lagu'}" (steps=${steps}, cfg=${cfg}, threads=${threads}, autoF0=${autoF0}, semi=${semitone})...`);
        let stdout = '';
        let stderr = '';
        try {
            const execRes = await execFileAsync(pyBin, [
                SVC_SCRIPT_PATH,
                '--input', clip.wavPath,
                '--ref', refAudio,
                '--out-dir', tmpWorkDir,
                '--seedvc-dir', seedVcDir,
                '--demucs-model', demucsModel,
                '--steps', steps,
                '--threads', threads,
                '--cfg', cfg,
                '--auto-f0-adjust', autoF0,
                '--semitone', semitone
            ], {
                timeout: SVC_TIMEOUT_MS,
                maxBuffer: 12 * 1024 * 1024
            });
            stdout = execRes.stdout || '';
            stderr = execRes.stderr || '';
        } catch (runErr) {
            if (runErr?.killed || runErr?.signal === 'SIGTERM' || /timed? ?out/i.test(String(runErr?.message || ''))) {
                throw new Error(`Seed-VC timeout setelah ${Math.round(SVC_TIMEOUT_MS / 1000)} detik (proses CPU terlalu lama).`);
            }
            const outLines = String(runErr?.stdout || '').trim().split(/\r?\n/).filter(Boolean);
            for (let i = outLines.length - 1; i >= 0; i--) {
                try {
                    const parsed = JSON.parse(outLines[i]);
                    if (parsed && parsed.ok === false && parsed.error) {
                        throw new Error(String(parsed.error));
                    }
                } catch (jsonErr) {
                    if (jsonErr?.message && !/JSON|Unexpected/i.test(jsonErr.message)) throw jsonErr;
                }
            }
            const cleanErrLines = String(runErr?.stderr || runErr?.message || '')
                .replace(/\r/g, '\n')
                .split('\n')
                .map(l => l.trim())
                .filter(l => l && !/^\d+%\|/.test(l));
            const lastErr = cleanErrLines.slice(-4).join(' | ');
            throw new Error(lastErr || runErr.message || 'Proses Seed-VC gagal.');
        }

        const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
        let result = null;
        for (let i = lines.length - 1; i >= 0; i--) {
            try {
                const parsed = JSON.parse(lines[i]);
                if (parsed && typeof parsed === 'object' && 'ok' in parsed) {
                    result = parsed;
                    break;
                }
            } catch {}
        }

        if (!result || !result.ok || !result.vocals || !result.instrumental) {
            const cleanErrLines = String(stderr || '')
                .replace(/\r/g, '\n')
                .split('\n')
                .map(l => l.trim())
                .filter(l => l && !/^\d+%\|/.test(l));
            const tailErr = cleanErrLines.slice(-4).join(' | ');
            throw new Error(result?.error || tailErr || 'Output SVC tidak valid.');
        }

        const mixed = await mixSvcStemsToOpus({
            vocalsPath: result.vocals,
            instrumentalPath: result.instrumental,
            oggOutPath: tmpOggPath
        });

        await fs.mkdir(SVC_CACHE_DIR, { recursive: true });
        await fs.writeFile(cachePath, mixed.buffer).catch(() => {});
        pruneSvcCacheIfNeeded().catch(() => {});

        console.log(`✅ Cover SVC selesai [${mixed.durationSec.toFixed(1)}s · ${mixed.buffer.length} bytes] "${song?.title || 'Lagu'}"`);
        return {
            ...mixed,
            engine: 'seed-vc',
            backingType: 'separated_acoustic',
            backingTitle: 'Gitar Akustik',
            sourceTitle: clip.title,
            fromCache: false
        };
    } finally {
        svcActiveRun = false;
        if (clip?.wavPath) await fs.unlink(clip.wavPath).catch(() => {});
        await fs.rm(tmpWorkDir, { recursive: true, force: true }).catch(() => {});
    }
}
