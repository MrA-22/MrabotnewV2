import fs from 'fs/promises';
import fsSync from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import yts from 'yt-search';
import axios from 'axios';
import * as cheerio from 'cheerio';
import { searchLyricsKeyless } from './localAI.js';
import { downloadAudioSmart, downloadFromSoundCloudNode } from './audioDownloader.js';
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
const CHORDTELA_CACHE_FILE = path.resolve('./database/chordtela_reff_cache.json');
const CHORDTELA_CACHE_MAX_ENTRIES = 200;
const CHORDTELA_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CHORDTELA_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const SVC_SCRIPT_PATH = path.resolve('./moduls/sing_svc.py');
const SVC_TIMEOUT_MS = Number(process.env.SVC_TIMEOUT_MS || 1_800_000);
const DEFAULT_REFF_DURATION_SEC = 60;
const GUITAR_INTRO_SEC = 1.6;
const GUITAR_OUTRO_SEC = 2.4;
const MAX_FINAL_SING_SEC = 64;

let svcActiveRun = false;
const svcQueue = [];
const SVC_QUEUE_MAX_SIZE = Math.max(2, Math.min(25, Number.parseInt(process.env.SVC_QUEUE_MAX_SIZE || '10', 10) || 10));
let svcWorkerProc = null;
let svcWorkerLineBuf = '';
let svcWorkerSeq = 0;
const svcWorkerPending = new Map();

function stopSvcWorker() {
    if (!svcWorkerProc) return;
    const proc = svcWorkerProc;
    svcWorkerProc = null;
    svcWorkerLineBuf = '';
    for (const [, p] of svcWorkerPending) {
        clearTimeout(p.timer);
        p.reject(new Error('Worker SVC berhenti sebelum selesai.'));
    }
    svcWorkerPending.clear();
    try { proc.kill('SIGTERM'); } catch {}
}

process.once('exit', stopSvcWorker);

function ensureSvcWorker(pyBin) {
    if (svcWorkerProc && !svcWorkerProc.killed && svcWorkerProc.exitCode === null && svcWorkerProc.stdin?.writable) {
        return svcWorkerProc;
    }
    const proc = spawn(pyBin, [SVC_SCRIPT_PATH, '--worker'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONUNBUFFERED: '1' }
    });
    svcWorkerProc = proc;
    svcWorkerLineBuf = '';

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
        svcWorkerLineBuf += chunk;
        let nlIdx;
        while ((nlIdx = svcWorkerLineBuf.indexOf('\n')) >= 0) {
            const line = svcWorkerLineBuf.slice(0, nlIdx).trim();
            svcWorkerLineBuf = svcWorkerLineBuf.slice(nlIdx + 1);
            if (!line) continue;
            try {
                const parsed = JSON.parse(line);
                const pending = svcWorkerPending.get(parsed.id);
                if (pending) {
                    clearTimeout(pending.timer);
                    svcWorkerPending.delete(parsed.id);
                    pending.resolve(parsed);
                }
            } catch {}
        }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
        const text = String(chunk || '').trim();
        if (text) console.log(text);
    });

    const onClose = (code) => {
        if (svcWorkerProc === proc) {
            svcWorkerProc = null;
            svcWorkerLineBuf = '';
        }
        for (const [id, p] of svcWorkerPending) {
            clearTimeout(p.timer);
            p.reject(new Error(`Worker SVC keluar (kode ${code ?? 'unknown'}).`));
            svcWorkerPending.delete(id);
        }
    };
    proc.once('error', () => onClose('error'));
    proc.once('close', onClose);
    return proc;
}

function runSvcWorkerJob(pyBin, payload, timeoutMs = SVC_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
        const proc = ensureSvcWorker(pyBin);
        const id = ++svcWorkerSeq;
        const timer = setTimeout(() => {
            svcWorkerPending.delete(id);
            stopSvcWorker();
            reject(new Error(`Seed-VC timeout setelah ${Math.round(timeoutMs / 1000)} detik (proses CPU terlalu lama).`));
        }, timeoutMs);
        svcWorkerPending.set(id, { resolve, reject, timer });
        try {
            proc.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
        } catch (err) {
            clearTimeout(timer);
            svcWorkerPending.delete(id);
            stopSvcWorker();
            reject(err);
        }
    });
}

export const MAX_SINGING_WORDS = 115;
export const MAX_SINGING_CHARS = 820;

export const TRENDING_INDO_SONGS = [
    {
        id: 'satu_bulan',
        title: 'Satu Bulan',
        artist: 'Bernadya',
        reff: [
            'Sudah adakah yang gantikanku,',
            'yang khawatirkanmu setiap waktu.',
            'Bercerita tentang apa pun,',
            'sampai hal-hal tak perlu.',
            'Kalau bisa jangan buru-buru,',
            'kalau bisa jangan ada dulu.'
        ].join('\n')
    },
    {
        id: 'untungnya_bernadya',
        title: 'Untungnya, Hidup Harus Tetap Berjalan',
        artist: 'Bernadya',
        reff: [
            'Untungnya bumi masih berputar,',
            'untungnya ku tak pilih menyerah.',
            'Untungnya ku bisa rasa hal-hal baik,',
            'yang datangnya belakangan.'
        ].join('\n')
    },
    {
        id: 'penjaga_hati',
        title: 'penjaga hati',
        artist: 'Nadhif Basalamah',
        reff: [
            'Kan ku arungi tujuh laut samudra,',
            'kan ku daki pegunungan himalaya.',
            'Apapun kan ku lakukan tuk dirimu sayang,',
            'oh penjaga hati.'
        ].join('\n')
    },
    {
        id: 'gala_bunga_matahari',
        title: 'Gala Bunga Matahari',
        artist: 'Sal Priadi',
        reff: [
            'Mungkinkah, mungkinkah, mungkinkah,',
            'kau mampir hari ini.',
            'Bila tidak mirip kau,',
            'jadilah bunga matahari.',
            'Mungkinkah, mungkinkah, mungkinkah,',
            'kau mampir hari ini.',
            'Bila tidak sekarang,',
            'janji kita pasti kan bertemu lagi.'
        ].join('\n')
    },
    {
        id: 'dari_planet_lain',
        title: 'Dari Planet Lain',
        artist: 'Sal Priadi',
        reff: [
            'Kau memang dari planet-planet yang lain,',
            'ku yakin dikirim ke bumi,',
            'untuk orang-orang sepertiku.'
        ].join('\n')
    },
    {
        id: 'komang',
        title: 'Komang',
        artist: 'Raim Laode',
        reff: [
            'Dan apabila tak bersamamu,',
            'kupastikan kujalani dunia,',
            'tak seindah kemarin.',
            'Sederhana tertawamu sudah cukup,',
            'lengkapi sempurnanya,',
            'hidup bersamamu.'
        ].join('\n')
    },
    {
        id: 'sial',
        title: 'Sial',
        artist: 'Mahalini',
        reff: [
            'Bagaimana dengan aku terlanjur mencintaimu,',
            'yang datang beri harapan lalu pergi dan menghilang.',
            'Tak terpikirkan olehmu hatiku hancur karnamu,',
            'tanpa sedikit alasan pergi tanpa berpamitan.',
            'Takkan kutrima cinta sesaatmu.'
        ].join('\n')
    },
    {
        id: 'mati_matian',
        title: 'Mati-Matian',
        artist: 'Mahalini',
        reff: [
            'Mati-matian ku membelamu di depan mereka,',
            'walau sakit tetap kupercaya kau beda dari lainnya.',
            'Habis-habisan ku dibohongi sayang ini tetap sama,',
            'Tuhan ini cinta atau bodoh.'
        ].join('\n')
    },
    {
        id: 'rumah_singgah',
        title: 'Rumah Singgah',
        artist: 'Fabio Asher',
        reff: [
            'Mengapa sulit untuk ku bisa miliki hatimu,',
            'bahkan selama ini hadirku tak berharga untukmu.',
            'Yang terjadi kini,',
            'ku hanya rumah persinggahanmu,',
            'di saat kau terluka,',
            'dan di saat semuanya reda kau menghilang begitu saja.'
        ].join('\n')
    },
    {
        id: 'lantas',
        title: 'Lantas',
        artist: 'Juicy Luicy',
        reff: [
            'Lantas mengapa ku masih menaruh hati,',
            'padahal ku tau kau tlah terikat janji.',
            'Keliru ataukah bukan tak tau,',
            'lupakanmu tapi aku tak mau.'
        ].join('\n')
    },
    {
        id: 'sialan',
        title: 'Sialan',
        artist: 'Adrian Khalif & Juicy Luicy',
        reff: [
            'Sepertinya sama,',
            'tatapan khas matanya masih yang lama.',
            'Kau ajak bicara,',
            'seketika kembali ku jatuh cinta.',
            'Sialan dia,',
            'sakit dan air mata sia-sia.'
        ].join('\n')
    },
    {
        id: 'hati_hati_di_jalan',
        title: 'Hati-Hati di Jalan',
        artist: 'Tulus',
        reff: [
            'Kukira kita akan bersama,',
            'begitu banyak yang sama,',
            'latarmu dan latarku.',
            'Kukira takkan ada kendala,',
            'kukira ini kan mudah,',
            'kau aku jadi kita.'
        ].join('\n')
    },
    {
        id: 'serana',
        title: 'Serana',
        artist: 'For Revenge',
        reff: [
            'Beritahu aku cara melupakanmu,',
            'seperti kau ajarkanku dewasa.',
            'Beritahu aku cara merelakanmu,',
            'seperti kau ajarkanku bahagia.'
        ].join('\n')
    },
    {
        id: 'evaluasi',
        title: 'Evaluasi',
        artist: 'Hindia',
        reff: [
            'Masalah yang mengeruh,',
            'perasaan yang rapuh.',
            'Ini belum separuhnya,',
            'biasa saja kamu tak apa.',
            'Perjalanan yang jauh,',
            'kau bangkit untuk bertaruh.',
            'Hari belum selesai,',
            'biasa saja kamu tak apa.'
        ].join('\n')
    },
    {
        id: 'mangu',
        title: 'Mangu',
        artist: 'Fourtwnty',
        reff: [
            'Gila tak masuk logika,',
            'termangu hatiku,',
            'kau menggenggam kumenadahnya.',
            'Berdamai dengan apa yang terjadi,',
            'kunci dari semua masalah ini,',
            'jujur tak mudah untuk melangkah pergi,',
            'ini soal hati bukan yang diyakini.'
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

export function damerauLevenshtein(a = '', b = '') {
    const s = String(a || '');
    const t = String(b || '');
    const m = s.length;
    const n = t.length;
    if (!m) return n;
    if (!n) return m;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
            const cost = s[i - 1] === t[j - 1] ? 0 : 1;
            dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
            if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) {
                dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
            }
        }
    }
    return dp[m][n];
}

export function fuzzyWordSetHit(token = '', wordSet = new Set()) {
    const tok = String(token || '');
    if (!tok) return false;
    if (wordSet.has(tok)) return true;
    // Keep short words (<=4 chars) exact-only so "sial" never hijacks "sialan" or "sisa"
    if (tok.length <= 4) return false;
    const maxDist = tok.length >= 7 ? 2 : 1;
    for (const w of wordSet) {
        if (Math.min(tok.length, w.length) <= 4) continue;
        if (Math.abs(tok.length - w.length) > maxDist) continue;
        if (damerauLevenshtein(tok, w) <= maxDist) return true;
    }
    return false;
}

export function normalizeSingInstrument(raw = '') {
    const low = String(raw || '').toLowerCase();
    if (/\b(?:piano|tuts|grand\s*piano|upright\s*piano)\b/.test(low)) return 'piano';
    return 'guitar';
}

const INSTRUMENT_PHRASE_RE = /\b(?:pake|pakai|pke|pk|pkai|dengan|pakek|iringan|diiringi|versi|cover)\s+(?:musik\s+|suara\s+|alat\s+)?(piano(?:\s+(?:akustik|acoustic|klasik|classic|kamar|santai|lembut|ballad))?|grand\s*piano|upright\s*piano|gitar(?:\s+(?:akustik|acoustic|kamar|santai|lembut|petikan))?|acoustic\s+guitar|akustik\s+gitar|guitar)\b/i;
const INSTRUMENT_TAIL_RE = /(?:^|\s+)(piano(?:\s+(?:akustik|acoustic|klasik|classic))?|grand\s*piano|upright\s*piano|gitar(?:\s+(?:akustik|acoustic))?|acoustic\s+guitar|guitar)(?:\s+(?:dong+|donk+|ya+|yah+|aja+|deh+|nih+|sih+|plis+|please|dulu))*\s*$/i;

function extractSingInstrument(raw = '') {
    const s = String(raw || '').trim();
    if (!s) return { instrument: 'guitar', explicit: false, text: '' };

    const phraseMatch = s.match(INSTRUMENT_PHRASE_RE);
    if (phraseMatch) {
        const instrument = normalizeSingInstrument(phraseMatch[1]);
        const cleaned = s.replace(INSTRUMENT_PHRASE_RE, ' ').replace(/\s+/g, ' ').trim();
        return { instrument, explicit: true, text: cleaned };
    }

    const tailMatch = s.match(INSTRUMENT_TAIL_RE);
    if (tailMatch) {
        const instrument = normalizeSingInstrument(tailMatch[1]);
        const cleaned = s.replace(INSTRUMENT_TAIL_RE, ' ').replace(/\s+/g, ' ').trim();
        return { instrument, explicit: true, text: cleaned };
    }

    return { instrument: 'guitar', explicit: false, text: s };
}

function cleanSongQueryTail(raw = '') {
    let q = String(raw || '').trim();
    if (!q) return '';

    q = q
        .replace(INSTRUMENT_PHRASE_RE, ' ')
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
    // "nyanyi", "nyanyi dong", "nyanyiin komang pake gitar dong", "nyanyiin komang pake piano dong",
    // "nyanyiin satu bulan", "vn nyanyi ...", "kasih vn kamu nyanyi ..."
    const leadMatch = clean.match(
        /^(?:(?:tolong|coba|ayo|yuk|plis|please|minta(?:\s+tolong)?)\s+)*(?:(?:kamu|km|stevia|stevi)\s+)?(?:(?:bisa|mau|coba)\s+)?(?:(?:kirim(?:in|kan)?|kasih|bikin(?:in)?|rekam(?:in)?)\s+(?:vn|voice\s*note|suara)\s+)?(?:(?:vn|voice\s*note)\s+)?(?:nyanyi(?:in|kan)?|bernyanyi|senandung(?:in|kan)?|cover(?:in)?)(?:\s+(?:aku|kami|kita|buat\s+aku|untukku|untuk\s+aku))?(?:\s+([\s\S]+))?$/i
    );

    if (leadMatch) {
        const inst = extractSingInstrument(leadMatch[1] || '');
        const tail = cleanSongQueryTail(inst.text);
        return {
            intent: 'sing',
            query: tail,
            instrument: inst.instrument
        };
    }

    // Pattern like "nyuruh kamu nyanyi ..." / "aku mau denger kamu nyanyi ..." / "kamu nyanyi ..."
    const askSingMatch = clean.match(
        /^(?:aku\s+)?(?:mau\s+(?:denger|dengar)(?:\s+kamu)?|pengen\s+denger(?:\s+kamu)?|suruh\s+(?:kamu)?)\s+(?:nyanyi(?:in|kan)?|bernyanyi)(?:\s+([\s\S]+))?$/i
    );
    if (askSingMatch) {
        const inst = extractSingInstrument(askSingMatch[1] || '');
        return {
            intent: 'sing',
            query: cleanSongQueryTail(inst.text),
            instrument: inst.instrument
        };
    }

    // "bisa nyanyi dong" / "bisa nyanyi lagu ..."
    const canSingMatch = clean.match(
        /^(?:kamu\s+)?bisa\s+nyanyi(?:\s+([\s\S]+))?$/i
    );
    if (canSingMatch) {
        const inst = extractSingInstrument(canSingMatch[1] || '');
        return {
            intent: 'sing',
            query: cleanSongQueryTail(inst.text),
            instrument: inst.instrument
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
        if (totalWords >= 95) break;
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

    // 1. Prefer explicit [Chorus] or [Reff] tagged block (continue smoothly if short so 1-min singing feels complete)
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
            let formatted = trimLinesToSingBudget(block, maxWords, MAX_SINGING_CHARS);
            if (countWords(formatted) < 55) {
                const extended = rawLines
                    .slice(i + 1)
                    .filter(l => l.trim() && !anySectionHeaderRe.test(l));
                const extFormatted = trimLinesToSingBudget(extended, maxWords, MAX_SINGING_CHARS);
                if (countWords(extFormatted) > countWords(formatted)) {
                    formatted = extFormatted;
                }
            }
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
            const repIdx = repeated[0].idx;
            let formatted = trimLinesToSingBudget(repeated[0].lines, maxWords, MAX_SINGING_CHARS);
            if (countWords(formatted) < 55) {
                const mergedLines = stanzas.slice(repIdx).flat();
                const extFormatted = trimLinesToSingBudget(mergedLines, maxWords, MAX_SINGING_CHARS);
                if (countWords(extFormatted) > countWords(formatted)) {
                    formatted = extFormatted;
                }
            }
            if (countWords(formatted) >= 14) {
                return formatted;
            }
        }

        // No exact repeat: pick a rich stanza near the middle (skip short intro verse)
        const midStart = Math.min(stanzas.length - 1, Math.max(1, Math.floor(stanzas.length * 0.3)));
        const midCandidates = stanzas.slice(midStart);
        const bestIdx = midCandidates.findIndex(lines => countWords(lines.join(' ')) >= 18);
        const chosenIdx = bestIdx >= 0 ? midStart + bestIdx : midStart;
        const mergedMidLines = stanzas.slice(chosenIdx).flat();
        const formatted = trimLinesToSingBudget(mergedMidLines, maxWords, MAX_SINGING_CHARS);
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

export function findCuratedSong(query = '') {
    const normQuery = normalizeMatchStr(query);
    if (!normQuery) return null;

    const qTokens = normQuery.split(' ').filter(w => w.length >= 2);
    if (!qTokens.length) return null;

    // 1. Exact title match (or exact "title artist" / "artist title")
    for (const song of TRENDING_INDO_SONGS) {
        const normTitle = normalizeMatchStr(song.title);
        const normArtist = normalizeMatchStr(song.artist);
        if (
            normQuery === normTitle
            || normQuery === `${normTitle} ${normArtist}`
            || normQuery === `${normArtist} ${normTitle}`
        ) {
            return song;
        }
    }

    // 2. Strict whole-word match: ALL query tokens must exist in title+artist, AND at least 1 MUST be in title
    // This prevents "sialan" matching "sial", or "mahalini sisa rasa" matching "mahalini - sial"!
    let bestSong = null;
    let bestScore = -1;
    for (const song of TRENDING_INDO_SONGS) {
        const normTitle = normalizeMatchStr(song.title);
        const normArtist = normalizeMatchStr(song.artist);
        const titleWords = new Set(normTitle.split(' ').filter(Boolean));
        const allWords = new Set(`${normTitle} ${normArtist}`.split(' ').filter(Boolean));

        const matchedAll = qTokens.filter(tok => fuzzyWordSetHit(tok, allWords)).length;
        const matchedTitle = qTokens.filter(tok => fuzzyWordSetHit(tok, titleWords)).length;
        if (matchedTitle === 0) continue;

        // Every word the user typed must belong to this song's title or artist (no extra unknown song words!)
        if (matchedAll !== qTokens.length) continue;

        const titleCoverage = matchedTitle / Math.max(1, titleWords.size);
        // Reject tiny 1-word partial match on a long multi-word title (e.g. "hati" vs "hati hati di jalan")
        if (qTokens.length === 1 && titleWords.size >= 3) continue;
        if (titleWords.size >= 2 && matchedTitle === 1 && qTokens.length === 1) continue;

        const score = titleCoverage * 100 + matchedAll * 10 - Math.max(0, titleWords.size - matchedTitle) * 5;
        if (score > bestScore) {
            bestScore = score;
            bestSong = song;
        }
    }
    return bestSong;
}

const SINGLE_CHORD_TOKEN_RE = /^(?:[A-G][#b]?(?:maj|min|m|M|aug|dim|sus|add)?\d*(?:[#b]\d+)?(?:\/[A-G][#b]?)?|N\.?C\.?)$/;

function isSingleChordToken(tok = '') {
    const clean = String(tok || '').replace(/^[(*[\-–—~|:]+|[)*\]\-–—~|.,:?!]+$/g, '').trim();
    if (!clean) return false;
    if (/^(?:x\d+|\d+x)$/i.test(clean)) return true;
    const parts = clean.split(/[-–]/).filter(Boolean);
    if (!parts.length) return false;
    return parts.every(p => SINGLE_CHORD_TOKEN_RE.test(p));
}

export function isGuitarChordLine(rawLine = '') {
    const stripped = String(rawLine || '')
        .replace(/^\s*\*\([^)]*\)\*\s*/g, '')
        .replace(/\.\.+/g, ' ')
        .replace(/[|()[\]{}~]/g, ' ')
        .trim();
    if (!stripped) return false;
    // Guitar tab line like "e|---0---2---"
    if (/^[eBGDAE]\s*\|/.test(rawLine.trim()) || /^[-=\s]{5,}$/.test(stripped)) return true;
    const tokens = stripped.split(/\s+/).filter(Boolean);
    if (!tokens.length) return false;
    let chordHits = 0;
    for (const tok of tokens) {
        if (isSingleChordToken(tok)) chordHits += 1;
    }
    return (chordHits / tokens.length) >= 0.72 && chordHits >= 1;
}

export function stripInlineLeadingChords(rawLine = '') {
    let line = String(rawLine || '').trim();
    if (!line) return '';
    // Remove leading ChordTela markers like "Reff :" if stuck on the same line
    line = line.replace(/^(?:\[\s*|\(\s*)?(?:reff?(?:\s*\/\s*chorus|\s*\d+)?|chorus(?:\s*\/\s*reff?|\s*\d+)?)\s*(?:\]|\))?\s*:\s*/i, '');
    // Repeatedly strip leading uppercase guitar chord token only when followed by lyric text
    // e.g. "C mengapa sulit.." -> "mengapa sulit..", "F#m7 dan apabila.." -> "dan apabila.."
    while (/^[-*]?[A-G][#b]?(?:maj|min|m|M|aug|dim|sus|add)?\d*(?:[#b]\d+)?(?:\/[A-G][#b]?)?(?:[-][A-G][#b]?[a-z0-9/]*)*\s+(?=[a-zA-Z"'“‘])/.test(line)) {
        const m = line.match(/^([-*]?[A-G][#b]?(?:maj|min|m|M|aug|dim|sus|add)?\d*(?:[#b]\d+)?(?:\/[A-G][#b]?)?(?:[-][A-G][#b]?[a-z0-9/]*)*)\s+([\s\S]+)$/);
        if (!m) break;
        const firstWord = m[1];
        const rest = m[2].trim();
        // Avoid accidentally stripping English/Indonesian capitalized word "I" (already excluded) or "A " before a lyric unless chord-like
        if (firstWord === 'A' && !/^[a-z]/.test(rest)) break;
        if (!rest) break;
        line = rest;
    }
    // Remove inline parenthetical/italic chord hints like "*(sesaatmu)*" -> "sesaatmu", "*(atau ...)*" -> drop
    line = line
        .replace(/\*\(\s*(?:atau|ulangi|repeat|reff?|chorus|capo|chord)[^)]*\)\*/gi, '')
        .replace(/\*\(([^)]+)\)\*/g, (_, inner) => (isGuitarChordLine(inner) ? '' : inner))
        .replace(/\(\s*(?:x\d+|\d+x|repeat|ulangi|reff?|chorus|intro|outro)\s*\)/gi, '')
        .replace(/([a-zA-Z]{2,})-\s+([a-zA-Z]{1,3})\b/g, '$1$2')
        .replace(/\.{2,}/g, ' ')
        .replace(/[–—]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!line || isGuitarChordLine(line)) return '';
    return line;
}

export function extractChordTelaReffFromPreText(preText = '', maxWords = MAX_SINGING_WORDS) {
    const rawLines = String(preText || '').replace(/\r\n/g, '\n').split('\n');
    const reffHeaderRe = /^\s*(?:\[\s*|\(\s*)?(?:reff?(?:\s*\/\s*chorus|\s*\d+)?|refrain|refferain|chorus(?:\s*\/\s*reff?|\s*\d+)?)\s*(?:\]|\))?\s*(?::\s*(.*))?$/i;
    const stopSectionRe = /^\s*(?:\[\s*|\(\s*)?(?:intro|verse|bait|pre[\s-]?chorus|bridge|interlude|musik|music|solo|melod[iy]|outro|coda|ending|int\.?|kembali\s+ke|catatan|note|keterangan|original\s+chord|chord\s+dasar|nada\s+dasar|capo)\b/i;

    const collectedBlocks = [];

    for (let i = 0; i < rawLines.length; i++) {
        const line = rawLines[i].trim();
        if (!line) continue;
        // Skip pointer lines like "Kembali ke : Reff" or "Musik : ... Reff"
        if (/kembali\s+ke|^\s*musik\b/i.test(line)) continue;

        const m = line.match(reffHeaderRe);
        if (!m) continue;

        const tail = String(m[1] || '').trim();
        // If there is text after "Reff :" make sure it's chords or empty (or a valid first lyric line)
        const blockLyrics = [];
        if (tail && !isGuitarChordLine(tail) && !/^(?:x\d+|\d+x)$/i.test(tail)) {
            const cleanedTail = stripInlineLeadingChords(tail);
            if (cleanedTail && cleanedTail.length >= 4 && !/^(?:capo|original|chord)\b/i.test(cleanedTail)) {
                blockLyrics.push(cleanedTail);
            }
        }

        let blankStreak = 0;
        for (let j = i + 1; j < rawLines.length; j++) {
            const curRaw = rawLines[j];
            const cur = curRaw.trim();
            if (!cur) {
                blankStreak += 1;
                if (blankStreak >= 2 && blockLyrics.length >= 3) break;
                continue;
            }
            blankStreak = 0;

            if (stopSectionRe.test(cur)) break;
            if (/^[-=*_]{4,}$/.test(cur)) break;
            // Next Reff block starts after we already collected lines
            if (reffHeaderRe.test(cur) && blockLyrics.length >= 2) break;
            // Lines like "Reff 2" or "Ending"
            if (/^\s*(?:\[\s*|\(\s*)?(?:end|tamat|==)/i.test(cur)) break;

            // Skip chord-only lines completely
            if (isGuitarChordLine(cur)) continue;
            // Skip metadata/annotation lines
            if (/^(?:capo|transpose|original|chord\s+dasar|nada\s+dasar|note\s*:|catatan\s*:|sumber\s*:)/i.test(cur)) continue;

            const cleaned = stripInlineLeadingChords(cur);
            if (!cleaned || cleaned.length < 3) continue;
            // Skip pure vocalization lines like "houwo oouwo" / "hmm" / "ooo"
            if (/^(?:[hwoaeiuymn\s.,?!]{1,18})$/i.test(cleaned) && !/\b(?:kau|aku|ku|tak|di|ke)\b/i.test(cleaned)) continue;

            blockLyrics.push(cleaned);
            if (blockLyrics.length >= 10) break;
        }

        if (blockLyrics.length >= 2 && countWords(blockLyrics.join(' ')) >= 8) {
            collectedBlocks.push(blockLyrics);
            // First real Reff on ChordTela is the signature chorus — prefer it!
            break;
        }
    }

    if (!collectedBlocks.length) return '';
    return trimLinesToSingBudget(collectedBlocks[0], maxWords, MAX_SINGING_CHARS);
}

function loadChordTelaCache() {
    try {
        if (!fsSync.existsSync(CHORDTELA_CACHE_FILE)) return {};
        const parsed = JSON.parse(fsSync.readFileSync(CHORDTELA_CACHE_FILE, 'utf8'));
        return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch {
        return {};
    }
}

function saveChordTelaCache(cacheObj) {
    try {
        const entries = Object.entries(cacheObj || {})
            .sort((a, b) => Number(b[1]?.savedAt || 0) - Number(a[1]?.savedAt || 0))
            .slice(0, CHORDTELA_CACHE_MAX_ENTRIES);
        fsSync.mkdirSync(path.dirname(CHORDTELA_CACHE_FILE), { recursive: true });
        fsSync.writeFileSync(CHORDTELA_CACHE_FILE, JSON.stringify(Object.fromEntries(entries), null, 2));
    } catch {}
}

export function scoreChordTelaCandidate(candidateTitle = '', candidateUrl = '', query = '') {
    const qNorm = normalizeMatchStr(query);
    const cleanedTitle = String(candidateTitle || '')
        .replace(/^\s*(?:chord\s*(?:gitar|dasar)?|kunci\s*gitar)\s+/i, '')
        .replace(/\s+\b(?:[A-G][#b]?m?)\s+(?:pemula|menengah|mahir)\s*$/i, '')
        .replace(/\s+\bchord\s*$/i, '')
        .trim();
    const tNorm = normalizeMatchStr(cleanedTitle);
    const uNorm = normalizeMatchStr(candidateUrl.replace(/https?:\/\/[^/]+/, '').replace(/\.html$/i, ''));
    if (!qNorm || !tNorm) return -1;

    const qTokens = qNorm.split(' ').filter(w => w.length >= 2);
    if (!qTokens.length) return -1;

    const tWords = new Set(tNorm.split(' ').filter(Boolean));
    const uWords = new Set(uNorm.split(' ').filter(Boolean));
    const mergedWords = new Set([...tWords, ...uWords]);

    let hits = 0;
    for (const tok of qTokens) {
        if (fuzzyWordSetHit(tok, mergedWords)) hits += 1;
    }
    const coverage = hits / qTokens.length;

    // Strict accuracy guard: never accept "Cinta Luar Biasa" when user asked "Cinta Terpendam"
    if (qTokens.length <= 2 && coverage < 1.0) return -1;
    if (qTokens.length >= 3 && coverage < 0.75) return -1;

    let score = coverage * 100 + hits * 6;
    if (tNorm.includes(qNorm) || uNorm.includes(qNorm)) score += 35;

    const extraWords = Math.max(0, tWords.size - qTokens.length);
    score -= Math.min(24, extraWords * 4);

    if (/\b(?:remix|koplo|dangdut|ukulele|fingerstyle|tab|medley|mashup|parodi|cover)\b/i.test(candidateTitle) && !/\b(?:remix|koplo|dangdut|ukulele)\b/i.test(query)) {
        score -= 40;
    }
    return score;
}

function parseTitleArtistFromChordTelaHeading(rawHeading = '', fallbackQuery = '', headingOrder = 'artist_title') {
    let clean = String(rawHeading || '')
        .replace(/^\s*(?:chord\s*(?:gitar|dasar)?|kunci\s*gitar)\s+/i, '')
        .replace(/\s+(?:kunci\s*dasar\s*[-–—]\s*chords\.id|chords\.id|chord)\s*$/i, '')
        .replace(/\s*\(\s*(?:official|original|easy|chord|ver|versi)[^)]*\)/gi, '')
        .replace(/\s+[-–—]\s*\d+(?:\.\d+)?\s*$/i, '')
        .replace(/\s+/g, ' ')
        .trim();
    const parts = clean.split(/\s+[-–—]\s+/);
    if (parts.length >= 2) {
        const left = parts[0].trim();
        const right = parts.slice(1).join(' - ').trim();
        if (left && right) {
            if (headingOrder === 'title_artist') {
                return { title: left, artist: right };
            }
            return { artist: left, title: right };
        }
    }
    return { artist: 'Indonesia', title: clean || fallbackQuery };
}

function extractChordsIdPreText(pageHtml = '') {
    const raw = String(pageHtml || '');
    const lower = raw.toLowerCase();
    const markerIdx = lower.indexOf("class='tt'") >= 0
        ? lower.indexOf("class='tt'")
        : (lower.indexOf('class=\\"tt\\"') >= 0 ? lower.indexOf('class=\\"tt\\"') : lower.indexOf('class="tt"'));
    if (markerIdx < 0) return '';

    const chunkStart = Math.max(0, raw.lastIndexOf('"', markerIdx));
    const chunkEnd = Math.min(raw.length, raw.indexOf('"', markerIdx + 2000) > 0 ? raw.indexOf('"', markerIdx + 2000) : markerIdx + 12000);
    let snippet = raw.slice(Math.max(0, markerIdx - 2000), Math.min(raw.length, Math.max(chunkEnd, markerIdx + 10000)));
    if (chunkStart > 0 && chunkStart < markerIdx && markerIdx - chunkStart < 1500) {
        snippet = raw.slice(chunkStart, Math.min(raw.length, chunkStart + 14000));
    }

    snippet = snippet
        .replace(/\\\\\//g, '/')
        .replace(/\\\//g, '/')
        .replace(/\\"/g, '"')
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '')
        .replace(/\\t/g, ' ')
        .replace(/\\u003c/gi, '<')
        .replace(/\\u003e/gi, '>')
        // Remove inline chord tooltip spans (keep section labels like Reff / Chorus intact)
        .replace(/<b\b[^>]*>(?:\s|<span\b[^>]*class=['"]?tt['"]?[^>]*>[\s\S]*?<\/span>)*<\/b>/gi, '\n')
        .replace(/<span\b[^>]*class=['"]?tt['"]?[^>]*>[\s\S]*?<\/span>/gi, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/p>/gi, '\n')
        .replace(/<p\b[^>]*>/gi, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'");

    return snippet;
}

const CHORD_SITES = [
    {
        name: 'chordtela_cc',
        baseUrl: 'https://chordtela.cc',
        searchUrl: (q) => `https://chordtela.cc/cari/?q=${encodeURIComponent(q)}`,
        hostRe: /^https?:\/\/(?:www\.)?chordtela\.cc\//i,
        skipRe: /\/(?:cari\/|cari-chord\/|chord-trending\/|chord-populer\/|chord-terbaru\/|category\/|tag\/|page\/|about|contact|privacy|disclaimer|dmca|terms)/i,
        mode: 'pre',
        headingOrder: 'title_artist'
    },
    {
        name: 'chordlagu_id',
        baseUrl: 'https://www.chordlagu.id',
        searchUrl: (q) => `https://www.chordlagu.id/search?q=${encodeURIComponent(q)}`,
        hostRe: /^https?:\/\/(?:www\.)?chordlagu\.id\//i,
        skipRe: /\/(?:search|p\/|category\/|tag\/|label\/)/i,
        mode: 'pre',
        headingOrder: 'artist_title'
    },
    {
        name: 'chordtela',
        baseUrl: 'https://www.chordtela.com',
        searchUrl: (q) => `https://www.chordtela.com/?s=${encodeURIComponent(q)}`,
        hostRe: /^https?:\/\/(?:www\.)?chordtela\.com\//i,
        skipRe: /\/(?:\?s=|category\/|tag\/|page\/|chord-gitar-|artist\/|about|contact|privacy|disclaimer|dmca|terms)/i,
        mode: 'pre',
        headingOrder: 'artist_title'
    },
    {
        name: 'chords_id',
        baseUrl: 'https://www.chords.id',
        searchUrl: (q) => `https://chords.id/search?q=${encodeURIComponent(q)}`,
        hostRe: /^https?:\/\/(?:www\.)?chords\.id\//i,
        skipRe: /\/(?:search|genre\/|country\/|lang\/|artist\/|about|contact|privacy|terms)/i,
        mode: 'chords_id',
        headingOrder: 'title_artist'
    },
    {
        name: 'chordindonesia',
        baseUrl: 'https://www.chordindonesia.com',
        searchUrl: (q) => `https://www.chordindonesia.com/?s=${encodeURIComponent(q)}`,
        hostRe: /^https?:\/\/(?:www\.)?chordindonesia\.com\//i,
        skipRe: /\/(?:\?s=|hasil-pencarian|transpose|daftar-isi|category\/|tag\/|page\/|author\/|about|contact|privacy|disclaimer|dmca|terms|kumpulan-chord)/i,
        mode: 'pre',
        headingOrder: 'artist_title'
    }
];

async function searchSingleChordSite(site, cleanQuery = '') {
    const searchUrl = site.searchUrl(cleanQuery);
    let searchHtml = '';
    try {
        const res = await axios.get(searchUrl, {
            timeout: 4_500,
            headers: {
                'User-Agent': CHORDTELA_UA,
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
                'Referer': `${site.baseUrl}/`
            },
            validateStatus: (s) => s >= 200 && s < 400
        });
        searchHtml = String(res?.data || '');
    } catch {
        return null;
    }

    if (!searchHtml || searchHtml.length < 400) return null;
    const $s = cheerio.load(searchHtml);
    const candidates = [];
    const seenUrls = new Set();

    $s('article a[href], h2 a[href], h3 a[href], .post-title a[href], .entry-title a[href], .search-result a[href], main a[href], #content a[href], a[href]').each((_, el) => {
        const rawHref = String($s(el).attr('href') || '').trim();
        const text = String($s(el).text() || '').replace(/\s+/g, ' ').trim();
        if (!rawHref || !text || text.length < 4) return;
        let absUrl = '';
        try {
            absUrl = new URL(rawHref, site.baseUrl).toString();
        } catch {
            return;
        }
        if (seenUrls.has(absUrl)) return;
        if (!site.hostRe.test(absUrl)) return;
        if (site.skipRe.test(absUrl)) return;
        if (/^https?:\/\/[^/]+\/?$/i.test(absUrl)) return;

        seenUrls.add(absUrl);
        const score = scoreChordTelaCandidate(text, absUrl, cleanQuery);
        if (score >= 70) {
            candidates.push({ url: absUrl, title: text, score });
        }
    });

    candidates.sort((a, b) => b.score - a.score);
    const picked = candidates.slice(0, 2);
    if (!picked.length) return null;

    for (const cand of picked) {
        try {
            const pageRes = await axios.get(cand.url, {
                timeout: 4_500,
                headers: {
                    'User-Agent': CHORDTELA_UA,
                    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                    'Accept-Language': 'id-ID,id;q=0.9,en;q=0.7',
                    'Referer': searchUrl
                },
                validateStatus: (s) => s >= 200 && s < 400
            });
            const pageHtml = String(pageRes?.data || '');
            if (!pageHtml || pageHtml.length < 400) continue;

            const $p = cheerio.load(pageHtml);
            let bestReff = '';

            if (site.mode === 'chords_id') {
                const text = extractChordsIdPreText(pageHtml);
                const extracted = extractChordTelaReffFromPreText(text, MAX_SINGING_WORDS);
                if (extracted && countWords(extracted) >= 8) {
                    bestReff = extracted;
                }
            } else {
                $p('br').replaceWith('\n');
                const preNodes = $p('pre').toArray();
                for (const preNode of preNodes) {
                    const preText = $p(preNode).text();
                    const extracted = extractChordTelaReffFromPreText(preText, MAX_SINGING_WORDS);
                    if (extracted && countWords(extracted) >= 8) {
                        bestReff = extracted;
                        break;
                    }
                }
            }
            if (!bestReff) continue;

            const heading = $p('h1.entry-title, h1.post-title, h1').first().text().trim() || cand.title;
            const parsed = parseTitleArtistFromChordTelaHeading(heading, cleanQuery, site.headingOrder);
            return {
                title: parsed.title,
                artist: parsed.artist,
                reff: bestReff,
                url: cand.url,
                source: site.name
            };
        } catch {}
    }

    return null;
}

export async function searchChordTelaReff(query = '') {
    const cleanQuery = String(query || '').replace(/\s+/g, ' ').trim();
    if (!cleanQuery || cleanQuery.length < 2) return null;

    const cacheKey = normalizeMatchStr(cleanQuery);
    const cache = loadChordTelaCache();
    const cached = cache[cacheKey];
    if (cached && cached.reff && (Date.now() - Number(cached.savedAt || 0)) < CHORDTELA_CACHE_TTL_MS) {
        return {
            title: cached.title || cleanQuery,
            artist: cached.artist || 'Indonesia',
            reff: cached.reff,
            url: cached.url || '',
            source: cached.source || 'chordtela_cache'
        };
    }

    try {
        const result = await Promise.any(
            CHORD_SITES.map(async (site) => {
                const res = await searchSingleChordSite(site, cleanQuery);
                if (res?.reff) return { site, res };
                throw new Error('no_reff');
            })
        );
        if (result?.res?.reff) {
            cache[cacheKey] = {
                title: result.res.title,
                artist: result.res.artist,
                reff: result.res.reff,
                url: result.res.url,
                source: `${result.site.name}_cache`,
                savedAt: Date.now()
            };
            saveChordTelaCache(cache);
            console.log(`🎼 Reff ${result.site.name} ditemukan (tanpa chord) untuk "${result.res.title}" — ${result.res.artist}`);
            return result.res;
        }
    } catch {}

    return null;
}

function parseCanonicalSongFromYtTitle(rawTitle = '', fallbackQuery = '') {
    let clean = String(rawTitle || '')
        .replace(/\([^)]*(?:official|lyric|lirik|video|audio|music|mv|visualizer|cover|akustik|acoustic|live|karaoke|ft\.?|feat\.?|prod\.?)[^)]*\)/gi, '')
        .replace(/\[[^\]]*(?:official|lyric|lirik|video|audio|music|mv|visualizer|cover|akustik|acoustic|live|karaoke|ft\.?|feat\.?)[^\]]*\]/gi, '')
        .replace(/\s*\|\s*.*$/, '')
        .replace(/\s+(?:official\s*(?:music\s*)?video|official\s*(?:lyric\s*)?video|official\s*audio|lirik\s*lagu|lyric\s*video|hd|4k)\b.*$/gi, '')
        .replace(/\s+/g, ' ')
        .trim();

    const parts = clean.split(/\s+[-–—]\s+/);
    if (parts.length >= 2) {
        const left = parts[0].trim();
        const right = parts[1].trim();
        const qNorm = normalizeMatchStr(fallbackQuery);
        const lNorm = normalizeMatchStr(left);
        const rNorm = normalizeMatchStr(right);
        // Handle both "Artist - Title" and "Title - Artist" formats
        if (rNorm && qNorm && rNorm.includes(qNorm) && !lNorm.includes(qNorm)) {
            return { artist: left, title: right };
        }
        return { artist: right, title: left };
    }
    return { artist: '', title: clean || fallbackQuery };
}

export async function identifySongFromYouTube(query = '') {
    const cleanQuery = String(query || '').replace(/\s+/g, ' ').trim();
    if (!cleanQuery || cleanQuery.length < 2) return null;

    const qNorm = normalizeMatchStr(cleanQuery);
    const qTokens = qNorm.split(' ').filter(w => w.length >= 2);
    if (!qTokens.length) return null;

    try {
        const res = await yts(`${cleanQuery} lagu indonesia`);
        const videos = Array.isArray(res?.videos) ? res.videos.slice(0, 8) : [];
        let best = null;
        let bestScore = -1;

        for (const v of videos) {
            const rawTitle = String(v?.title || '');
            const secs = Number(v?.seconds || 0);
            if (!rawTitle || v?.live || (secs > 0 && (secs < 90 || secs > 480))) continue;
            if (/\b(?:kompilasi|playlist|full\s*album|1\s*jam|mashup|medley|karaoke|reaction|reaksi|tutorial|chord|koplo|remix|dj\s+|jedag|slowed|sped\s*up)\b/i.test(rawTitle)) continue;

            const vNorm = normalizeMatchStr(rawTitle);
            const vWords = new Set(vNorm.split(' ').filter(Boolean));
            const hits = qTokens.filter(tok => fuzzyWordSetHit(tok, vWords)).length;
            const coverage = hits / qTokens.length;
            if (qTokens.length <= 2 && coverage < 1.0) continue;
            if (qTokens.length >= 3 && coverage < 0.70) continue;

            let score = coverage * 100 + hits * 6;
            if (vNorm.includes(qNorm)) score += 28;
            if (/\b(?:official|audio|music\s*video|lyric|lirik)\b/i.test(rawTitle)) score += 12;
            if (score > bestScore) {
                bestScore = score;
                best = parseCanonicalSongFromYtTitle(rawTitle, cleanQuery);
            }
        }
        return best && best.title ? best : null;
    } catch {
        return null;
    }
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

    // Search ChordTela/ChordIndonesia (explicit Reff label, no chords), LRCLIB (synced timestamps), and YouTube canonical identity in parallel
    let chordTela = null;
    let lrcLib = null;
    let ytMeta = null;
    try {
        const [ctRes, lrcRes, ytRes] = await Promise.race([
            Promise.allSettled([
                searchChordTelaReff(trimmedQuery),
                searchLyricsKeyless(trimmedQuery),
                identifySongFromYouTube(trimmedQuery)
            ]),
            new Promise((resolve) => setTimeout(() => resolve([
                { status: 'rejected' },
                { status: 'rejected' },
                { status: 'rejected' }
            ]), 10_000))
        ]);
        if (ctRes.status === 'fulfilled') chordTela = ctRes.value;
        if (lrcRes.status === 'fulfilled') lrcLib = lrcRes.value;
        if (ytRes.status === 'fulfilled') ytMeta = ytRes.value;
    } catch {}

    // Second-pass disambiguation for short/bare titles using canonical "Title Artist" from YouTube/LRCLIB
    const canonicalTitle = chordTela?.title || lrcLib?.trackName || ytMeta?.title || trimmedQuery;
    const canonicalArtist = (chordTela?.artist && !/^indonesia$/i.test(chordTela.artist))
        ? chordTela.artist
        : (lrcLib?.artistName || ytMeta?.artist || '');
    const refinedQuery = `${canonicalTitle} ${canonicalArtist}`.replace(/\s+/g, ' ').trim();

    if (refinedQuery && normalizeMatchStr(refinedQuery) !== normalizeMatchStr(trimmedQuery)) {
        const retryTasks = [];
        if (!chordTela?.reff) {
            retryTasks.push(searchChordTelaReff(refinedQuery).then(v => { if (v?.reff) chordTela = v; }).catch(() => {}));
        }
        if (!lrcLib?.syncedLyrics) {
            retryTasks.push(searchLyricsKeyless(refinedQuery).then(v => { if (v) lrcLib = v; }).catch(() => {}));
        }
        if (retryTasks.length) {
            await Promise.allSettled(retryTasks);
        }
    }

    if (chordTela?.reff && countWords(chordTela.reff) >= 8) {
        const title = chordTela.title || lrcLib?.trackName || ytMeta?.title || trimmedQuery;
        const artist = (chordTela.artist && !/^indonesia$/i.test(chordTela.artist))
            ? chordTela.artist
            : (lrcLib?.artistName || ytMeta?.artist || 'Indonesia');
        return {
            id: slugifySongKey(`${title}_${artist}`),
            title,
            artist,
            reff: chordTela.reff,
            syncedLyrics: lrcLib?.syncedLyrics || '',
            duration: Number(lrcLib?.duration || 0),
            source: chordTela.source || 'chordtela',
            fallbackUsed: false,
            requestedQuery: trimmedQuery
        };
    }

    if (lrcLib?.lyrics) {
        const snippet = extractChorusSnippet(lrcLib.lyrics, MAX_SINGING_WORDS);
        if (snippet && countWords(snippet) >= 12) {
            return {
                id: slugifySongKey(`${lrcLib.trackName || canonicalTitle}_${lrcLib.artistName || canonicalArtist}`),
                title: lrcLib.trackName || canonicalTitle,
                artist: lrcLib.artistName || canonicalArtist || 'Indonesia',
                reff: snippet,
                syncedLyrics: lrcLib.syncedLyrics || '',
                duration: Number(lrcLib.duration || 0),
                source: 'lrclib',
                fallbackUsed: false,
                requestedQuery: trimmedQuery
            };
        }
    }

    // Never silently replace an explicitly requested song with a random trending song!
    // Seed-VC converts real singing audio from YouTube directly, using the canonical title/artist when identified.
    return {
        id: slugifySongKey(`${canonicalTitle}_${canonicalArtist}`),
        title: canonicalTitle,
        artist: canonicalArtist,
        reff: '',
        syncedLyrics: lrcLib?.syncedLyrics || '',
        duration: Number(lrcLib?.duration || 0),
        source: 'youtube_direct',
        fallbackUsed: false,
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

function findRepeatedChorusStartSec(lrcLines = [], trackDurationSec = 0, clipDurationSec = DEFAULT_REFF_DURATION_SEC) {
    if (lrcLines.length < 6) return null;
    const dur = trackDurationSec > 0 ? trackDurationSec : (lrcLines[lrcLines.length - 1]?.timeSec || 0) + 15;
    const minChorusSec = dur > 90 ? Math.max(30, dur * 0.17) : Math.max(15, dur * 0.16);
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
    const minLeaveSec = Math.max(28, clipDurationSec - 2);
    const maxStart = trackDurationSec > minLeaveSec + 10 ? Math.max(0, trackDurationSec - minLeaveSec) : bestTime;
    return Math.max(0, Math.min(maxStart, bestTime));
}

export function findChorusStartSecFromSyncedLyrics(syncedLyrics = '', reffText = '', trackDurationSec = 0, clipDurationSec = DEFAULT_REFF_DURATION_SEC) {
    const lrcLines = parseLrcLines(syncedLyrics);
    if (!lrcLines.length) return null;

    const dur = trackDurationSec > 0 ? trackDurationSec : (lrcLines[lrcLines.length - 1]?.timeSec || 0) + 15;
    const minChorusSec = dur > 90 ? Math.max(30, dur * 0.17) : Math.max(15, dur * 0.16);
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

                if (reffLines[1]) {
                    const nextTokens = reffLines[1].split(' ').filter(w => w.length >= 3);
                    if (nextTokens.length) {
                        const mergedWindow = `${lrcLines[i].text} ${lrcLines[i + 1]?.text || ''}`;
                        const nextSet = new Set(mergedWindow.split(' ').filter(w => w.length >= 3));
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
        bestTime = findRepeatedChorusStartSec(lrcLines, dur, clipDurationSec);
    }

    if (bestTime === null) return null;
    const minLeaveSec = Math.max(32, clipDurationSec - 2);
    const maxStart = trackDurationSec > minLeaveSec + 10 ? Math.max(0, trackDurationSec - minLeaveSec) : bestTime;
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

export async function findChorusStartSecByEnergy(filePath, trackDurationSec = 0, clipDurationSec = DEFAULT_REFF_DURATION_SEC) {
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

        // Skip intro & verse 1: search strictly within valid window while leaving enough room for clipDurationSec (~60s)
        const spanWins = Math.max(4, Math.floor(clipDurationSec / 2));
        const maxStartWin = Math.min(numWins - spanWins - 1, Math.floor(numWins * 0.72));
        const minStartWin = Math.min(Math.max(16, Math.floor(numWins * 0.25)), Math.max(0, maxStartWin - 2));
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

const HARD_REJECT_COMMON_RE = /\b(?:rock|pop\s*punk|punk|metal|hardcore|post[\s-]*hardcore|emo|grunge|alternative|alt\s*rock|heavy|ska|reggae|full\s*band|versi\s*band|band\s*version|band\s*cover|versi\s*rock|electric|elektrik|distorsi|distortion|drum\s*cover|drums?|cajon|kajon|perkusi|percussion|bass\s*cover|bass|live\s*concert|konser|panggung|festival|orchestral?|orkestra|symphony|jazz|bossa|lofi|lo[\s-]*fi|folk\s*band|violin|biola|cello|saksofon|saxophone|ukulele\s*(?:cover|only|solo)|flute|synth|koplo|dangdut|remix|dj\s+|jedag|phonk|nightcore|sped\s*up|slowed|8d|chipmunk|mashup|medley|parodi|parody)\b/;
const HARD_REJECT_GUITAR_EXTRA_RE = /\b(?:piano|keyboard|organ|tuts)\b/;
const HARD_REJECT_PIANO_EXTRA_RE = /\b(?:gitar|guitar|petikan|genjrengan|fingerpick(?:ing)?|ukulele|organ|electone|orgen\s*tunggal|electric\s*piano)\b/;
const HARD_REJECT_OFFICIAL_RE = /\b(?:official\s*(?:music\s*)?video|official\s*audio|visualizer|music\s*video|mv)\b/;

function isHardRejectedForInstrument(combinedMeta = '', instrument = 'guitar') {
    const low = String(combinedMeta || '').toLowerCase();
    if (HARD_REJECT_COMMON_RE.test(low)) return true;
    const safeInst = normalizeSingInstrument(instrument);
    if (safeInst === 'piano') {
        return HARD_REJECT_PIANO_EXTRA_RE.test(low);
    }
    return HARD_REJECT_GUITAR_EXTRA_RE.test(low);
}

function getInstrumentLabel(instrument = 'guitar') {
    return normalizeSingInstrument(instrument) === 'piano' ? 'Piano' : 'Gitar Akustik';
}

function scoreAcousticKaraokeVideo(video, songTitle = '', songArtist = '', instrument = 'guitar') {
    const safeInst = normalizeSingInstrument(instrument);
    const title = String(video?.title || '').toLowerCase();
    const channel = String(video?.author?.name || video?.channel || '').toLowerCase();
    const combinedMeta = `${title} ${channel}`;
    const secs = Number(video?.seconds || 0);
    if (!video?.url || video?.live) return -999;
    if (secs > 0 && (secs < 90 || secs > 480)) return -100;

    if (isHardRejectedForInstrument(combinedMeta, safeInst)) return -500;
    if (HARD_REJECT_OFFICIAL_RE.test(combinedMeta) && !/\b(?:karaoke|instrumental)\b/.test(combinedMeta)) return -500;

    const hasInst = safeInst === 'piano'
        ? /\b(?:piano|grand\s*piano|upright\s*piano)\b/.test(title)
        : /\b(?:akustik|acoustic|gitar|guitar|petikan|genjrengan)\b/.test(title);
    if (!hasInst) return -300;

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

    if (safeInst === 'piano') {
        if (/\b(?:piano)\b/.test(title)) score += 18;
        if (/\b(?:akustik|acoustic|soft|ballad|calm|lembut)\b/.test(title)) score += 8;
    } else {
        if (/\b(?:akustik|acoustic|gitar|guitar)\b/.test(title)) score += 16;
    }
    if (/\b(?:karaoke|minus\s*one|no\s*vocal|instrumental|instrumen|backing\s*track)\b/.test(title)) score += 12;
    if (/\b(?:nada\s*cewek|female\s*key|cewek|perempuan|key\s*female)\b/.test(title)) score += 8;
    if (/\b(?:tutorial|chord|kunci\s*gitar|lesson|belajar|reaction|reaksi|lirik\s*terjemahan|synthesia)\b/.test(title)) {
        score -= 40;
    }
    return score;
}

export async function fetchAcousticKaraokeReffClip({ song, targetDurationSec = DEFAULT_REFF_DURATION_SEC, instrument = 'guitar' } = {}) {
    const safeInst = normalizeSingInstrument(instrument);
    const instLabel = getInstrumentLabel(safeInst);
    const safeTitle = String(song?.title || '').trim();
    const safeArtist = String(song?.artist || '').trim();
    if (!safeTitle) return null;

    const clipSec = Math.max(48, Math.min(62, Math.round(targetDurationSec)));
    const slug = slugifySongKey(song?.id || `${safeTitle}_${safeArtist}`);
    const instSuffix = safeInst === 'piano' ? '_piano' : '';
    const cacheClipPath = path.join(KARAOKE_CACHE_DIR, `${slug}${instSuffix}_d${clipSec}.ogg`);
    if (fsSync.existsSync(cacheClipPath)) {
        try {
            const st = await fs.stat(cacheClipPath);
            if (st.size >= 25_000) {
                const now = new Date();
                fs.utimes(cacheClipPath, now, now).catch(() => {});
                const pcm = await decodeToPcm48kMono(cacheClipPath);
                if (pcm.length >= SING_SAMPLE_RATE * 2 * 35) {
                    return { pcm, title: `${safeTitle} (Karaoke ${instLabel})`, fromCache: true };
                }
            }
        } catch {}
    }

    const queries = safeInst === 'piano'
        ? [
            `${safeTitle} ${safeArtist} karaoke piano`.trim(),
            `${safeTitle} ${safeArtist} piano karaoke`.trim(),
            `${safeTitle} ${safeArtist} karaoke piano nada cewek`.trim()
        ]
        : [
            `${safeTitle} ${safeArtist} karaoke gitar akustik`.trim(),
            `${safeTitle} ${safeArtist} acoustic guitar karaoke`.trim(),
            `${safeTitle} ${safeArtist} karaoke akustik`.trim()
        ];

    let bestVideo = null;
    let bestScore = -999;

    for (const q of queries) {
        try {
            const res = await yts(q);
            const list = Array.isArray(res?.videos) ? res.videos.slice(0, 8) : [];
            for (const v of list) {
                const sc = scoreAcousticKaraokeVideo(v, safeTitle, safeArtist, safeInst);
                if (sc > bestScore) {
                    bestScore = sc;
                    bestVideo = v;
                }
            }
            if (bestVideo && bestScore >= 24) break;
        } catch {}
    }

    if (!bestVideo || bestScore < 10) {
        return null;
    }

    let downloaded = null;
    const tmpOutDir = path.join(os.tmpdir(), 'stevia_karaoke_dl');
    try {
        await fs.mkdir(tmpOutDir, { recursive: true });
        downloaded = await downloadAudioSmart({
            url: bestVideo.url,
            title: `${safeTitle} ${safeArtist} karaoke ${safeInst === 'piano' ? 'piano' : 'gitar akustik'}`.trim(),
            expectedDuration: Number(bestVideo.seconds || 0),
            outDir: tmpOutDir
        });
    } catch (err) {
        console.warn(`⚠️ Karaoke ${instLabel.toLowerCase()} gagal diunduh, pakai iringan ${instLabel.toLowerCase()} cadangan:`, err.message);
        return null;
    }

    if (!downloaded?.filePath || !fsSync.existsSync(downloaded.filePath)) {
        return null;
    }
    if (isHardRejectedForInstrument(downloaded.title || '', safeInst)) {
        await fs.unlink(downloaded.filePath).catch(() => {});
        return null;
    }

    const dlPath = downloaded.filePath;
    try {
        const trackDur = await probeFileDurationSec(dlPath);
        let syncedLyrics = song?.syncedLyrics || '';
        if (!syncedLyrics) {
            try {
                const lyr = await searchLyricsKeyless(`${safeTitle} ${safeArtist}`.trim());
                if (lyr?.syncedLyrics) syncedLyrics = lyr.syncedLyrics;
            } catch {}
        }

        let startSec = findChorusStartSecFromSyncedLyrics(syncedLyrics, song?.reff || '', trackDur, clipSec);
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
        if (pcm.length < SING_SAMPLE_RATE * 2 * 35) {
            await fs.unlink(cacheClipPath).catch(() => {});
            return null;
        }
        pruneKaraokeCacheIfNeeded().catch(() => {});
        console.log(`${safeInst === 'piano' ? '🎹' : '🎸'} Karaoke ${instLabel.toLowerCase()} tersimpan [${downloaded.source} · start=${startSec.toFixed(1)}s · ${clipSec}s] "${downloaded.title || safeTitle}"`);
        return {
            pcm,
            title: downloaded.title || `${safeTitle} (Karaoke ${instLabel})`,
            fromCache: false,
            startSec
        };
    } catch (err) {
        console.warn(`⚠️ Gagal memotong reff karaoke ${instLabel.toLowerCase()}:`, err.message);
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

function addWarmPianoNote(target, startIdx, freq, durationSec, gain, sampleRate = SING_SAMPLE_RATE) {
    const nSamples = Math.min(Math.floor(durationSec * sampleRate), target.length - startIdx);
    if (nSamples <= 0 || startIdx < 0) return;

    const attackSamples = Math.max(4, Math.round(sampleRate * 0.012));
    const releaseStart = Math.max(attackSamples, nSamples - Math.round(sampleRate * 0.25));
    const omega = (2 * Math.PI * freq) / sampleRate;
    // Slight warm inharmonicity & felt-piano decay
    const decayBase = freq > 350 ? 2.1 : 1.45;
    for (let i = 0; i < nSamples; i++) {
        const t = i / sampleRate;
        const envAtk = i < attackSamples ? i / attackSamples : 1.0;
        const envRel = i > releaseStart ? Math.max(0, (nSamples - i) / Math.max(1, nSamples - releaseStart)) : 1.0;
        const env = envAtk * envRel * Math.exp(-t * decayBase);
        const h1 = Math.sin(omega * i);
        const h2 = Math.sin(omega * 2.001 * i) * 0.34 * Math.exp(-t * 1.4);
        const h3 = Math.sin(omega * 3.003 * i) * 0.14 * Math.exp(-t * 2.6);
        const h4 = Math.sin(omega * 4.006 * i) * 0.05 * Math.exp(-t * 4.0);
        target[startIdx + i] += (h1 + h2 + h3 + h4) * gain * env;
    }
}

export function synthesizeAcousticPianoChordPcm({ songId = '', totalSamples, sampleRate = SING_SAMPLE_RATE } = {}) {
    const out = new Float32Array(totalSamples);
    const progressions = [
        // C - G - Am - F (soft felt ballad)
        [
            [130.81, 196.00, 261.63, 329.63, 392.00],
            [98.00, 146.83, 196.00, 246.94, 392.00],
            [110.00, 164.81, 220.00, 261.63, 329.63],
            [87.31, 130.81, 174.61, 220.00, 261.63]
        ],
        // Am - F - C - G (galau bedroom piano)
        [
            [110.00, 164.81, 220.00, 261.63, 329.63],
            [87.31, 130.81, 174.61, 220.00, 349.23],
            [130.81, 164.81, 196.00, 261.63, 329.63],
            [98.00, 146.83, 196.00, 246.94, 293.66]
        ],
        // G - D - Em - C (warm cozy piano)
        [
            [98.00, 146.83, 196.00, 246.94, 392.00],
            [146.83, 220.00, 293.66, 369.99],
            [82.41, 123.47, 164.81, 196.00, 246.94, 329.63],
            [130.81, 164.81, 196.00, 261.63, 329.63]
        ]
    ];
    let hash = 0;
    for (const ch of String(songId || '')) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    const chords = progressions[hash % progressions.length];

    const beatSec = 0.78;
    const barSamples = Math.round(beatSec * 4 * sampleRate);
    let barIdx = 0;
    for (let pos = 0; pos < totalSamples; pos += barSamples) {
        const chord = chords[barIdx % chords.length];
        barIdx += 1;
        // Soft pedal bass + gentle rolling chord right hand
        addWarmPianoNote(out, pos, chord[0], 3.1, 0.14, sampleRate);
        chord.slice(1).forEach((f, idx) => {
            addWarmPianoNote(out, pos + Math.round(idx * 0.035 * sampleRate), f, 2.5, 0.085, sampleRate);
        });
        const beat2 = pos + Math.round(beatSec * 1.5 * sampleRate);
        if (chord[2]) addWarmPianoNote(out, beat2, chord[2], 1.6, 0.065, sampleRate);
        const beat3 = pos + Math.round(beatSec * 2.0 * sampleRate);
        chord.slice(1, 4).forEach((f, idx) => {
            addWarmPianoNote(out, beat3 + Math.round(idx * 0.03 * sampleRate), f, 1.9, 0.075, sampleRate);
        });
        const beat4 = pos + Math.round(beatSec * 3.0 * sampleRate);
        if (chord[3]) addWarmPianoNote(out, beat4, chord[3], 1.3, 0.065, sampleRate);
        if (chord[4]) addWarmPianoNote(out, beat4 + Math.round(0.28 * sampleRate), chord[4], 1.2, 0.055, sampleRate);
    }

    const pcm = Buffer.alloc(totalSamples * 2);
    for (let i = 0; i < totalSamples; i++) {
        const s = Math.max(-0.98, Math.min(0.98, out[i]));
        pcm.writeInt16LE(Math.round(s * 32767), i * 2);
    }
    return pcm;
}

export async function mixVoiceWithAcousticGuitar({ voiceBuffer, song, targetDurationSec = DEFAULT_REFF_DURATION_SEC, instrument = 'guitar' } = {}) {
    if (!voiceBuffer?.length) throw new Error('Buffer suara Stevia kosong.');
    const safeInst = normalizeSingInstrument(instrument);
    const instLabel = getInstrumentLabel(safeInst);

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
        const maxSingTotal = Math.max(MAX_FINAL_SING_SEC, Math.min(66, Math.round(targetDurationSec) + 4));
        const maxVoiceSamples = Math.round((maxSingTotal - GUITAR_INTRO_SEC - GUITAR_OUTRO_SEC) * SING_SAMPLE_RATE);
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

        // Fetch real acoustic karaoke reff clip (fallback to Karplus-Strong guitar or felt-piano chords)
        const karaoke = await fetchAcousticKaraokeReffClip({
            song,
            targetDurationSec: Math.max(48, Math.ceil(totalDurationSec + 1)),
            instrument: safeInst
        });
        let backingType = safeInst === 'piano' ? 'piano_synth' : 'acoustic_synth';
        let backingTitle = instLabel;
        let guitarPcm = null;

        if (karaoke?.pcm && karaoke.pcm.length >= SING_SAMPLE_RATE * 2 * 6) {
            guitarPcm = karaoke.pcm;
            backingType = 'karaoke';
            backingTitle = karaoke.title || `${song?.title || 'Lagu'} (Karaoke ${instLabel})`;
        } else if (safeInst === 'piano') {
            guitarPcm = synthesizeAcousticPianoChordPcm({
                songId: song?.id || song?.title || '',
                totalSamples,
                sampleRate: SING_SAMPLE_RATE
            });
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
        const encoded = await encodePcm48kToOggOpus(pcmOutPath, oggOutPath, '', { application: 'audio', bitrate: '80k' });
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
    const detectedCores = Math.max(1, Math.min(8, (typeof os.cpus === 'function' ? os.cpus().length : 0) || 4));
    const steps = Math.max(6, Math.min(60, Number.parseInt(process.env.SVC_DIFFUSION_STEPS || '10', 10) || 10));
    const threads = Math.max(1, Math.min(8, Number.parseInt(process.env.SVC_THREADS || String(detectedCores), 10) || detectedCores));
    const semitone = Number.parseInt(process.env.SVC_SEMITONE_SHIFT || '0', 10) || 0;
    const rawAutoF0 = String(process.env.SVC_AUTO_F0_ADJUST ?? 'false').trim().toLowerCase();
    const autoF0 = ['1', 'true', 'yes', 'on', 'ya'].includes(rawAutoF0);
    const rawCfg = process.env.SVC_CFG_RATE;
    const parsedCfg = rawCfg !== undefined && rawCfg !== '' ? Number.parseFloat(rawCfg) : 0.60;
    const cfg = Number.isFinite(parsedCfg) ? Math.max(0.0, Math.min(1.0, parsedCfg)) : 0.60;
    const rawOverlap = process.env.SVC_DEMUCS_OVERLAP;
    const parsedOverlap = rawOverlap !== undefined && rawOverlap !== '' ? Number.parseFloat(rawOverlap) : 0.08;
    const demucsOverlap = Number.isFinite(parsedOverlap) ? Math.max(0.05, Math.min(0.5, parsedOverlap)) : 0.08;
    const demucsModel = String(process.env.SVC_DEMUCS_MODEL || 'htdemucs');
    return { steps, threads, semitone, autoF0, cfg, demucsOverlap, demucsModel };
}

export function getSvcCachePath(song = {}, refAudioPath = '', instrument = 'guitar') {
    const safeInst = normalizeSingInstrument(instrument);
    const slug = slugifySongKey(song?.id || `${song?.title || 'lagu'}_${song?.artist || ''}`);
    const refPath = refAudioPath || findSvcRefAudio();
    const refSig = getSvcRefSignature(refPath);
    const { steps, semitone, autoF0, cfg, demucsOverlap } = getSvcRuntimeOptions();
    const cfgTag = String(Math.round(cfg * 100));
    const ovTag = String(Math.round(demucsOverlap * 100));
    const afTag = autoF0 ? 'af1' : 'af0';
    const tag = safeInst === 'piano' ? 'v9_kamar21_piano_d60' : 'v9_kamar21_d60';
    // v9_kamar21_d60 (guitar) / v9_kamar21_piano_d60 (piano): fast 2-5m CPU tuning (steps=10, cfg=0.60, ov=0.08, autoF0=false, Opus audio 80k)
    return path.join(SVC_CACHE_DIR, `${slug}_${refSig}_${tag}_st${steps}_c${cfgTag}_ov${ovTag}_${afTag}_s${semitone}.ogg`);
}

export function isSvcCoverCached(song = {}, instrument = 'guitar') {
    const cachePath = getSvcCachePath(song, '', instrument);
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

export function scoreCoverForSvc(video, songTitle = '', songArtist = '', instrument = 'guitar') {
    const safeInst = normalizeSingInstrument(instrument);
    const title = String(video?.title || '').toLowerCase();
    const channel = String(video?.author?.name || video?.channel || '').toLowerCase();
    const combinedMeta = `${title} ${channel}`;
    const secs = Number(video?.seconds || 0);
    if (!video?.url || video?.live) return -999;
    if (secs > 0 && (secs < 75 || secs > 480)) return -100;

    let score = 0;
    const tNorm = normalizeMatchStr(songTitle);
    const aNorm = normalizeMatchStr(songArtist === 'Indonesia' ? '' : songArtist);
    const vNorm = normalizeMatchStr(title);
    const vWords = new Set(vNorm.split(' ').filter(Boolean));

    const tTokens = tNorm.split(' ').filter(w => w.length >= 2);
    let titleHits = 0;
    for (const tok of tTokens) {
        if (fuzzyWordSetHit(tok, vWords)) {
            score += 9;
            titleHits += 1;
        }
    }
    const titleRatio = tTokens.length ? (titleHits / tTokens.length) : 0;

    // Strict song-title guard: never download "Cinta Luar Biasa" when user asked "Cinta Terpendam"!
    if (tTokens.length <= 2 && titleHits < tTokens.length) return -250;
    if (tTokens.length >= 3 && titleRatio < 0.70) return -250;

    // Hard reject non-singing tutorials, chord lessons, fingerstyle (no vocals!), and karaoke/no-vocal tracks
    if (/\b(?:tutorial|chord|kunci\s*gitar|cara\s*main|strumming\s*pattern|lesson|belajar|reaction|reaksi|full\s*album|1\s*jam|playlist|tabs?|fingerstyle|synthesia|karaoke|minus\s*one|no\s*vocal|instrumental|instrumen|backing\s*track|tanpa\s*vokal|off\s*vocal)\b/.test(combinedMeta)) {
        return -500;
    }

    // Hard reject ANY rock, punk, pop-punk, band, drums, cajon, bass, electric, orchestral, wrong instrument, remix, etc.
    if (isHardRejectedForInstrument(combinedMeta, safeInst)) {
        return -500;
    }
    if (HARD_REJECT_OFFICIAL_RE.test(combinedMeta) && !/\b(?:cover|akustik|acoustic|piano)\b/.test(combinedMeta)) {
        return -500;
    }

    const hasAcoustic = /\b(?:akustik|acoustic|unplugged|gitar\s*akustik|acoustic\s*guitar|versi\s*akustik|acoustic\s*version|akustikan)\b/.test(combinedMeta);
    const hasGuitar = /\b(?:gitar|guitar|petikan|strumming|genjrengan|fingerpick(?:ing)?)\b/.test(combinedMeta);
    const hasPiano = /\b(?:piano|grand\s*piano|upright\s*piano)\b/.test(combinedMeta);

    if (safeInst === 'piano') {
        // Pure piano cover is mandatory
        if (!hasPiano) return -300;
    } else {
        // Pure acoustic guitar is mandatory (no acapella / non-guitar tracks)
        if (!hasAcoustic && !hasGuitar) return -300;
    }

    if (tNorm && vNorm.includes(tNorm)) score += 28;

    for (const tok of aNorm.split(' ').filter(w => w.length >= 3)) {
        if (fuzzyWordSetHit(tok, vWords)) score += 6;
    }

    // Strongly reward 21yo female bedroom cover aesthetic for the requested instrument
    if (safeInst === 'piano') {
        if (hasPiano) score += 32;
        if (hasAcoustic) score += 16;
    } else {
        if (hasAcoustic) score += 28;
        if (hasGuitar) score += 16;
    }
    if (/\b(?:cover)\b/.test(title)) score += 10;
    if (/\b(?:cewek|female|perempuan|wanita|girl|gadis|suara\s*cewek|versi\s*cewek|nada\s*cewek)\b/.test(combinedMeta)) score += 24;
    if (/\b(?:kamar|bedroom|kosan|intimate|santai|calm|soft|lembut|sendu|galau|one\s*take|nongkrong)\b/.test(combinedMeta)) score += 18;
    if (/\b(?:lirik|lyrics?)\b/.test(title)) score += 2;

    if (/\b(?:cowok|male|pria|laki)\b/.test(combinedMeta)) {
        const { semitone } = getSvcRuntimeOptions();
        if (semitone === 0) return -320;
        score -= 45;
    }
    const songHasFeat = /\b(?:ft|feat|featuring)\b/.test(tNorm);
    if (!songHasFeat && /\b(?:duet|ft\.?|feat\.?|featuring)\b/.test(title)) {
        return -280;
    }

    return score;
}

export async function fetchCoverReffClipForSvc({ song, targetDurationSec = DEFAULT_REFF_DURATION_SEC, instrument = 'guitar' } = {}) {
    const safeInst = normalizeSingInstrument(instrument);
    const instLabel = getInstrumentLabel(safeInst);
    const safeTitle = String(song?.title || '').trim();
    const rawArtist = String(song?.artist || '').trim();
    const safeArtist = /^indonesia$/i.test(rawArtist) ? '' : rawArtist;
    if (!safeTitle) throw new Error('Judul lagu kosong untuk SVC.');

    const queries = safeInst === 'piano'
        ? [
            `${safeTitle} ${safeArtist} cover piano cewek`.replace(/\s+/g, ' ').trim(),
            `${safeTitle} ${safeArtist} cover piano akustik cewek`.replace(/\s+/g, ' ').trim(),
            `${safeTitle} ${safeArtist} female acoustic piano cover`.replace(/\s+/g, ' ').trim(),
            `${safeTitle} ${safeArtist} cover piano`.replace(/\s+/g, ' ').trim()
        ]
        : [
            `${safeTitle} ${safeArtist} cover gitar akustik kamar cewek`.replace(/\s+/g, ' ').trim(),
            `${safeTitle} ${safeArtist} cover akustik gitar cewek`.replace(/\s+/g, ' ').trim(),
            `${safeTitle} ${safeArtist} female bedroom acoustic guitar cover`.replace(/\s+/g, ' ').trim(),
            `${safeTitle} ${safeArtist} cover gitar akustik`.replace(/\s+/g, ' ').trim()
        ];

    const candidateMap = new Map();

    for (const q of queries) {
        try {
            const res = await yts(q);
            const list = Array.isArray(res?.videos) ? res.videos.slice(0, 10) : [];
            for (const v of list) {
                if (!v?.url) continue;
                const sc = scoreCoverForSvc(v, safeTitle, safeArtist, safeInst);
                const prev = candidateMap.get(v.url);
                if (!prev || sc > prev.score) {
                    candidateMap.set(v.url, { video: v, score: sc });
                }
            }
            const topSoFar = [...candidateMap.values()].sort((a, b) => b.score - a.score)[0];
            if (topSoFar && topSoFar.score >= 76) break;
        } catch {}
    }

    const sortedCandidates = [...candidateMap.values()].sort((a, b) => b.score - a.score);
    const strictRanked = sortedCandidates.filter(c => c.score >= 22).slice(0, 4);
    const ranked = strictRanked.length ? strictRanked : sortedCandidates.filter(c => c.score >= 5).slice(0, 3);

    if (!ranked.length) {
        throw new Error(`Belum ketemu cover ${instLabel.toLowerCase()} murni yang cocok untuk "${safeTitle}" (versi rock/punk/band dilewati).`);
    }

    const tmpOutDir = path.join(os.tmpdir(), 'stevia_svc_dl');
    await fs.mkdir(tmpOutDir, { recursive: true });

    let downloaded = null;
    const downloadAttempts = ranked.map(({ video }) => ({
        url: video.url,
        title: `${safeTitle} ${safeArtist} cover ${safeInst === 'piano' ? 'piano' : 'akustik'}`.replace(/\s+/g, ' ').trim(),
        expectedDuration: Number(video.seconds || 0),
        outDir: tmpOutDir,
        skipSoundCloud: true
    }));

    // Only fall back to SoundCloud when explicitly enabled via SVC_ALLOW_SOUNDCLOUD=true
    const allowScFallback = String(process.env.SVC_ALLOW_SOUNDCLOUD || 'false').trim().toLowerCase() === 'true';

    let lastDlErr = null;
    let ytBlockHits = 0;
    for (const attempt of downloadAttempts) {
        try {
            const dl = await downloadAudioSmart(attempt);
            if (dl?.filePath && fsSync.existsSync(dl.filePath)) {
                if (isHardRejectedForInstrument(dl.title || '', safeInst)) {
                    await fs.unlink(dl.filePath).catch(() => {});
                    continue;
                }
                downloaded = dl;
                break;
            }
        } catch (err) {
            lastDlErr = err;
            const errMsg = String(err?.message || '');
            console.warn(`⚠️ Download lagu SVC percobaan "${attempt.title}" gagal: ${errMsg}`);
            if (/not a bot|Requested format is not available|page needs to be reloaded/i.test(errMsg)) {
                ytBlockHits += 1;
                if (ytBlockHits >= 2) {
                    console.warn(
                        allowScFallback
                            ? '⚡ YouTube memblokir/menolak format dari VPS, langsung beralih ke SoundCloud...'
                            : '⚡ YouTube memblokir/menolak format dari VPS, menghentikan percobaan YouTube.'
                    );
                    break;
                }
            }
        }
    }

    if (allowScFallback && (!downloaded?.filePath || !fsSync.existsSync(downloaded.filePath))) {
        const scQueries = safeInst === 'piano'
            ? [`${safeTitle} cover piano`, `${safeTitle} piano`, `${safeTitle} akustik piano`]
            : [`${safeTitle} cover akustik`, `${safeTitle} akustik`, `${safeTitle} cover gitar`];
        for (const scQ of scQueries) {
            try {
                const scDl = await downloadFromSoundCloudNode(scQ, tmpOutDir, 0);
                if (!scDl?.filePath || !fsSync.existsSync(scDl.filePath)) continue;
                const scTitle = String(scDl.title || '').toLowerCase();
                if (isHardRejectedForInstrument(scTitle, safeInst)) {
                    await fs.unlink(scDl.filePath).catch(() => {});
                    continue;
                }
                const titleNorm = normalizeMatchStr(safeTitle);
                const scNorm = normalizeMatchStr(scTitle);
                const titleTokens = titleNorm.split(' ').filter(w => w.length >= 2);
                const hits = titleTokens.filter(tok => scNorm.includes(tok)).length;
                if (titleTokens.length && hits / titleTokens.length < 0.7) {
                    await fs.unlink(scDl.filePath).catch(() => {});
                    continue;
                }
                downloaded = scDl;
                console.log(`☁️ Fallback SoundCloud berhasil [${safeInst}] "${scDl.title}"`);
                break;
            } catch (scErr) {
                lastDlErr = new Error(`${lastDlErr?.message ? `${lastDlErr.message} | ` : ''}sc(${scQ}): ${scErr.message}`);
            }
        }
    }

    if (!downloaded?.filePath || !fsSync.existsSync(downloaded.filePath)) {
        const reason = String(lastDlErr?.message || 'tidak ditemukan').slice(0, 260);
        throw new Error(`yt-dlp gagal mengunduh cover ${instLabel.toLowerCase()} "${safeTitle}" dari YouTube: ${reason}`);
    }

    const dlPath = downloaded.filePath;
    const clipSec = Math.max(50, Math.min(62, Math.round(targetDurationSec)));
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
        let startSec = findChorusStartSecFromSyncedLyrics(syncedLyrics, song?.reff || '', trackDur, clipSec);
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

        console.log(`🎧 Klip reff SVC siap [${safeInst} · ${downloaded.source} · ${startMethod} · start=${startSec.toFixed(1)}s · ${outDur.toFixed(1)}s] "${downloaded.title || safeTitle}"`);
        return {
            wavPath,
            durationSec: outDur,
            startSec,
            title: downloaded.title || `${safeTitle} (Cover ${instLabel})`,
            source: downloaded.source || 'audio',
            instrument: safeInst
        };
    } finally {
        await fs.unlink(dlPath).catch(() => {});
    }
}

function applySoftSingingPolish(voiceFloat, sampleRate = SING_SAMPLE_RATE) {
    // Natural 21yo female bedroom singing polish:
    // 1. Clean 110Hz HPF (removes room/mic thump while keeping sweet young-female vocal body)
    // 2. Gentle 10.8kHz LPF (natural youthful air without harsh metallic hiss)
    // 3. Tight small-bedroom early reflections (22ms + 46ms) for close-mic phone recording vibe
    const n = voiceFloat.length;
    const filtered = new Float32Array(n);

    const hpAlpha = Math.exp((-2 * Math.PI * 110) / sampleRate);
    const lpAlpha = 1 - Math.exp((-2 * Math.PI * 10800) / sampleRate);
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

    const out = new Float32Array(n);
    const tap1 = Math.round(0.022 * sampleRate);
    const tap2 = Math.round(0.046 * sampleRate);
    let revLp = 0;
    for (let i = 0; i < n; i++) {
        const dry = filtered[i];
        const e1 = i >= tap1 ? filtered[i - tap1] * 0.10 : 0;
        const e2 = i >= tap2 ? filtered[i - tap2] * 0.045 : 0;
        revLp = revLp * 0.68 + (e1 + e2) * 0.32;
        out[i] = dry + revLp;
    }
    return out;
}

function applyWarmAcousticGuitarFilter(instFloat, sampleRate = SING_SAMPLE_RATE) {
    // Pure bedroom acoustic guitar tone:
    // - 95Hz HPF removes sub-bass / band bleed
    // - 6.2kHz LPF gives warm wooden acoustic guitar body without brittle HF artifacts
    const n = instFloat.length;
    const out = new Float32Array(n);
    const hpAlpha = Math.exp((-2 * Math.PI * 95) / sampleRate);
    const lpAlpha = 1 - Math.exp((-2 * Math.PI * 6200) / sampleRate);
    let hpPrevIn = 0;
    let hpPrevOut = 0;
    let lpState = 0;

    for (let i = 0; i < n; i++) {
        const x = instFloat[i];
        const hp = hpAlpha * (hpPrevOut + x - hpPrevIn);
        hpPrevIn = x;
        hpPrevOut = hp;
        lpState += lpAlpha * (hp - lpState);
        out[i] = lpState;
    }
    return out;
}

function applyWarmAcousticPianoFilter(instFloat, sampleRate = SING_SAMPLE_RATE) {
    // Warm bedroom acoustic piano tone:
    // - 70Hz HPF keeps warm left-hand piano fundamentals without rumble
    // - 7.8kHz LPF gives smooth felt-piano clarity without brittle Demucs HF artifacts
    const n = instFloat.length;
    const out = new Float32Array(n);
    const hpAlpha = Math.exp((-2 * Math.PI * 70) / sampleRate);
    const lpAlpha = 1 - Math.exp((-2 * Math.PI * 7800) / sampleRate);
    let hpPrevIn = 0;
    let hpPrevOut = 0;
    let lpState = 0;

    for (let i = 0; i < n; i++) {
        const x = instFloat[i];
        const hp = hpAlpha * (hpPrevOut + x - hpPrevIn);
        hpPrevIn = x;
        hpPrevOut = hp;
        lpState += lpAlpha * (hp - lpState);
        out[i] = lpState;
    }
    return out;
}

async function mixSvcStemsToOpus({ vocalsPath, instrumentalPath, oggOutPath, instrument = 'guitar' }) {
    const safeInst = normalizeSingInstrument(instrument);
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
        const vNorm = maxVocAbs > 0.04 ? Math.min(1.45, 0.84 / maxVocAbs) : 1.0;
        for (let i = 0; i < totalSamples; i++) vocFloat[i] *= vNorm;
        const warmVoc = applySoftSingingPolish(vocFloat, SING_SAMPLE_RATE);

        const instRawFloat = new Float32Array(totalSamples);
        for (let i = 0; i < totalSamples; i++) {
            instRawFloat[i] = i < instSamples ? (rawInstPcm.readInt16LE(i * 2) / 32768) : 0;
        }
        const instFloat = safeInst === 'piano'
            ? applyWarmAcousticPianoFilter(instRawFloat, SING_SAMPLE_RATE)
            : applyWarmAcousticGuitarFilter(instRawFloat, SING_SAMPLE_RATE);
        let maxInstAbs = 0;
        for (let i = 0; i < totalSamples; i++) {
            const a = Math.abs(instFloat[i]);
            if (a > maxInstAbs) maxInstAbs = a;
        }
        const gNorm = maxInstAbs > 0.04 ? Math.min(1.5, 0.72 / maxInstAbs) : 1.0;

        // Close-mic smartphone bedroom mix: sweet upfront vocal + gentle acoustic guitar accompaniment
        const fadeInSamples = Math.round(0.7 * SING_SAMPLE_RATE);
        const fadeOutSamples = Math.round(2.0 * SING_SAMPLE_RATE);
        const mixedPcm = Buffer.alloc(totalSamples * 2);
        let duckGain = 0.50;

        for (let i = 0; i < totalSamples; i++) {
            let env = 1.0;
            if (i < fadeInSamples) env = i / fadeInSamples;
            else if (i > totalSamples - fadeOutSamples) {
                env = Math.max(0, (totalSamples - i) / fadeOutSamples);
            }
            const isSinging = Math.abs(warmVoc[i]) > 0.032;
            const targetDuck = isSinging ? 0.38 : 0.55;
            duckGain += (targetDuck - duckGain) * (isSinging ? 0.0009 : 0.00028);

            const rawSum = (warmVoc[i] * 0.94 + instFloat[i] * gNorm * duckGain) * env;
            const limited = Math.tanh(rawSum * 1.02);
            mixedPcm.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(limited * 32767))), i * 2);
        }

        await fs.writeFile(pcmOutPath, mixedPcm);
        const encoded = await encodePcm48kToOggOpus(pcmOutPath, oggOutPath, '', { application: 'audio', bitrate: '80k' });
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

export function getSvcQueueStatus() {
    return {
        active: svcActiveRun,
        waiting: svcQueue.length,
        total: (svcActiveRun ? 1 : 0) + svcQueue.length,
        maxSize: SVC_QUEUE_MAX_SIZE
    };
}

async function readCachedSvcCover(cachePath, song = {}, instrument = 'guitar') {
    if (!cachePath || !fsSync.existsSync(cachePath)) return null;
    const safeInst = normalizeSingInstrument(instrument);
    const instLabel = getInstrumentLabel(safeInst);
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
                    instrument: safeInst,
                    backingType: safeInst === 'piano' ? 'separated_piano' : 'separated_acoustic',
                    backingTitle: instLabel,
                    sourceTitle: song?.title || `Cover ${instLabel}`,
                    fromCache: true
                };
            }
        }
    } catch {}
    return null;
}

function drainSvcQueue() {
    if (svcActiveRun || svcQueue.length === 0) return;
    const item = svcQueue.shift();
    if (!item) return;
    svcActiveRun = true;
    Promise.resolve()
        .then(() => item.onStart?.())
        .then(() => item.task())
        .then(item.resolve, item.reject)
        .finally(() => {
            svcActiveRun = false;
            drainSvcQueue();
        });
}

function enqueueSvcJob(task, { onQueued = null, onStart = null } = {}) {
    return new Promise((resolve, reject) => {
        if (svcActiveRun && svcQueue.length >= SVC_QUEUE_MAX_SIZE) {
            reject(new Error(`Antrean nyanyi lagi penuh (${SVC_QUEUE_MAX_SIZE} lagu). Tunggu beberapa lagu selesai dulu yaa.`));
            return;
        }
        const willQueue = svcActiveRun || svcQueue.length > 0;
        const position = willQueue ? svcQueue.length + 1 : 0;
        svcQueue.push({ task, onStart, resolve, reject });
        if (willQueue) {
            try { onQueued?.(position); } catch {}
        }
        drainSvcQueue();
    });
}

export async function synthesizeSteviaSingingCoverSvc({ song, targetDurationSec = DEFAULT_REFF_DURATION_SEC, instrument = 'guitar', onQueued = null, onStart = null } = {}) {
    if (!isSvcReady()) {
        throw new Error('SVC (Seed-VC + Demucs) belum terpasang di VPS.');
    }

    const safeInst = normalizeSingInstrument(instrument);
    const refAudio = findSvcRefAudio();
    const cachePath = getSvcCachePath(song, refAudio, safeInst);

    // 1. Instant return if already cached (even when another song is currently rendering!)
    const immediateHit = await readCachedSvcCover(cachePath, song, safeInst);
    if (immediateHit) return immediateHit;

    // 2. Otherwise enqueue cleanly (never drops requests with "sedang memproses lagu lain")
    return enqueueSvcJob(
        async () => {
            // Re-check cache in case the same song just finished while waiting in queue
            const queuedHit = await readCachedSvcCover(cachePath, song, safeInst);
            if (queuedHit) return queuedHit;

            return executeSteviaSingingCoverSvc({ song, targetDurationSec, instrument: safeInst, refAudio, cachePath });
        },
        { onQueued, onStart }
    );
}

async function executeSteviaSingingCoverSvc({ song, targetDurationSec = DEFAULT_REFF_DURATION_SEC, instrument = 'guitar', refAudio, cachePath }) {
    const safeInst = normalizeSingInstrument(instrument);
    const instLabel = getInstrumentLabel(safeInst);
    const pyBin = findSvcPython();
    const seedVcDir = findSeedVcDir();
    const tmpWorkDir = path.join(os.tmpdir(), `stevia_svc_work_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
    const tmpOggPath = path.join(tmpWorkDir, 'final_cover.ogg');
    let clip = null;

    try {
        clip = await fetchCoverReffClipForSvc({ song, targetDurationSec, instrument: safeInst });
        await fs.mkdir(tmpWorkDir, { recursive: true });

        const opts = getSvcRuntimeOptions();
        const steps = String(opts.steps);
        const threads = String(opts.threads);
        const semitone = String(opts.semitone);
        const autoF0 = opts.autoF0 ? 'true' : 'false';
        const cfg = String(opts.cfg);
        const demucsModel = opts.demucsModel;
        const demucsOverlap = String(opts.demucsOverlap);

        console.log(`🎙️ Memulai SVC Seed-VC + Demucs untuk "${song?.title || 'Lagu'}" (steps=${steps}, cfg=${cfg}, overlap=${demucsOverlap}, threads=${threads}, autoF0=${autoF0}, semi=${semitone})...`);
        let result = null;
        try {
            const workerRes = await runSvcWorkerJob(pyBin, {
                input: clip.wavPath,
                ref: refAudio,
                outDir: tmpWorkDir,
                seedvcDir: seedVcDir,
                demucsModel,
                demucsOverlap: opts.demucsOverlap,
                steps: opts.steps,
                threads: opts.threads,
                cfg: opts.cfg,
                autoF0: opts.autoF0,
                semitone: opts.semitone
            }, SVC_TIMEOUT_MS);
            if (workerRes && typeof workerRes === 'object' && 'ok' in workerRes) {
                result = workerRes;
            }
        } catch (workerErr) {
            if (/timeout/i.test(String(workerErr?.message || ''))) {
                throw workerErr;
            }
            console.warn('⚠️ Worker persisten SVC fallback ke mode sekali-jalan:', workerErr.message);
        }

        if (!result) {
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
                    '--demucs-overlap', demucsOverlap,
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
        }

        if (!result || !result.ok || !result.vocals || !result.instrumental) {
            throw new Error(result?.error || 'Output SVC tidak valid.');
        }

        const mixed = await mixSvcStemsToOpus({
            vocalsPath: result.vocals,
            instrumentalPath: result.instrumental,
            oggOutPath: tmpOggPath,
            instrument: safeInst
        });

        await fs.mkdir(SVC_CACHE_DIR, { recursive: true });
        await fs.writeFile(cachePath, mixed.buffer).catch(() => {});
        pruneSvcCacheIfNeeded().catch(() => {});

        console.log(`✅ Cover SVC selesai [${safeInst} · ${mixed.durationSec.toFixed(1)}s · ${mixed.buffer.length} bytes] "${song?.title || 'Lagu'}"`);
        return {
            ...mixed,
            engine: 'seed-vc',
            instrument: safeInst,
            backingType: safeInst === 'piano' ? 'separated_piano' : 'separated_acoustic',
            backingTitle: instLabel,
            sourceTitle: clip.title,
            fromCache: false
        };
    } finally {
        svcActiveRun = false;
        if (clip?.wavPath) await fs.unlink(clip.wavPath).catch(() => {});
        await fs.rm(tmpWorkDir, { recursive: true, force: true }).catch(() => {});
    }
}
