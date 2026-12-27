import fs from 'fs/promises';
import fsSync from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline';
import axios from 'axios';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

const DEFAULT_FEMALE_VOICE = 'id-ID-GadisNeural';
const DEFAULT_SUPERTONIC_SID = 4;
const DEFAULT_SUPERTONIC_SPEED = 1.0;
const DEFAULT_SUPERTONIC_LANG = 'id';
const DEFAULT_MAX_CHARS = 700;
const EDGE_TIMEOUT_MS = 20_000;
const SUPERTONIC_TIMEOUT_MS = 60_000;
const GOOGLE_CHUNK_MAX = 180;

const SUPERTONIC_MODEL_CANDIDATES = [
    process.env.SUPERTONIC_MODEL_DIR,
    './models/sherpa-onnx-supertonic-3-tts-int8-2026-05-11',
    './models/sherpa-onnx-supertonic-3-tts-int8',
    './models/supertonic-3',
    './models/supertonic'
].filter(Boolean);

let supertonicWorker = null;
let supertonicWorkerModelDir = '';
let supertonicReadyPromise = null;
let supertonicReqSeq = 0;
const supertonicPending = new Map();

export function findSupertonicModelDir() {
    for (const candidate of SUPERTONIC_MODEL_CANDIDATES) {
        const resolved = path.resolve(candidate);
        if (fsSync.existsSync(path.join(resolved, 'tts.json')) && fsSync.existsSync(path.join(resolved, 'unicode_indexer.bin'))) {
            return resolved;
        }
    }
    // Also auto-detect any folder inside ./models containing "supertonic" and tts.json
    const modelsRoot = path.resolve('./models');
    if (fsSync.existsSync(modelsRoot)) {
        try {
            const dirs = fsSync.readdirSync(modelsRoot, { withFileTypes: true });
            for (const entry of dirs) {
                if (entry.isDirectory() && /supertonic/i.test(entry.name)) {
                    const p = path.join(modelsRoot, entry.name);
                    if (fsSync.existsSync(path.join(p, 'tts.json')) && fsSync.existsSync(path.join(p, 'unicode_indexer.bin'))) {
                        return p;
                    }
                }
            }
        } catch {}
    }
    return '';
}

export function getDefaultSupertonicSid() {
    const n = Number(process.env.SUPERTONIC_SID ?? DEFAULT_SUPERTONIC_SID);
    return Number.isFinite(n) ? Math.max(0, Math.min(9, Math.round(n))) : DEFAULT_SUPERTONIC_SID;
}

export function getDefaultSupertonicSpeed() {
    const n = Number(process.env.SUPERTONIC_SPEED ?? DEFAULT_SUPERTONIC_SPEED);
    return Number.isFinite(n) ? Math.max(0.5, Math.min(2.0, n)) : DEFAULT_SUPERTONIC_SPEED;
}

export function getTtsVoice() {
    return String(process.env.TTS_VOICE || DEFAULT_FEMALE_VOICE).trim() || DEFAULT_FEMALE_VOICE;
}

export function getTtsStatusLabel(sidOverride = null) {
    const modelDir = findSupertonicModelDir();
    if (modelDir) {
        const sid = sidOverride !== null && sidOverride !== undefined ? sidOverride : getDefaultSupertonicSid();
        return `Supertonic 3 (Speaker ${sid})`;
    }
    if (process.env.ELEVENLABS_API_KEY) return 'ElevenLabs (Natural)';
    return `Edge Neural (${getTtsVoice()})`;
}

// Expand common Indonesian chat abbreviations so TTS speaks naturally instead of spelling letters
const ID_ABBREV_MAP = [
    [/\b(?:(?:wk)+w*|awkwk+|xixi+|(?:he){3,})\b/gi, 'haha'],
    [/\b(?:yg)\b/gi, 'yang'],
    [/\b(?:ga|gk|g|gak|nga|ngga)\b/gi, 'nggak'],
    [/\b(?:dgn|dg)\b/gi, 'dengan'],
    [/\b(?:bgt|bgtt+)\b/gi, 'banget'],
    [/\b(?:udh|dh)\b/gi, 'udah'],
    [/\b(?:blm)\b/gi, 'belum'],
    [/\b(?:jgn)\b/gi, 'jangan'],
    [/\b(?:tp)\b/gi, 'tapi'],
    [/\b(?:krn|krna)\b/gi, 'karena'],
    [/\b(?:jd|jdi)\b/gi, 'jadi'],
    [/\b(?:kl|klo)\b/gi, 'kalau'],
    [/\b(?:sm|sma)\b/gi, 'sama'],
    [/\b(?:gmn|gmna)\b/gi, 'gimana'],
    [/\b(?:knp|knpa)\b/gi, 'kenapa'],
    [/\b(?:lg|lgi)\b/gi, 'lagi'],
    [/\b(?:km|kmu)\b/gi, 'kamu'],
    [/\b(?:gw|gue)\b/gi, 'aku'],
    [/\b(?:dr|dri)\b/gi, 'dari'],
    [/\b(?:utk)\b/gi, 'untuk'],
    [/\b(?:td|tdi)\b/gi, 'tadi'],
    [/\b(?:bs|bsa)\b/gi, 'bisa'],
    [/\b(?:org)\b/gi, 'orang'],
    [/\b(?:aj)\b/gi, 'aja'],
    [/\b(?:dpt)\b/gi, 'dapat'],
    [/\b(?:skrg)\b/gi, 'sekarang'],
    [/\b(?:emg|emng)\b/gi, 'emang'],
    [/\b(?:ny)\b/gi, 'nya'],
    [/\b(?:tmn|tmen)\b/gi, 'teman'],
    [/\b(?:mlm)\b/gi, 'malam'],
    [/\b(?:bsk)\b/gi, 'besok'],
    [/\b(?:gt|gtu)\b/gi, 'gitu'],
    [/\b(?:kyk|ky)\b/gi, 'kayak'],
    [/\b(?:msh)\b/gi, 'masih'],
    [/\b(?:sbg)\b/gi, 'sebagai'],
    [/\b(?:tsb)\b/gi, 'tersebut'],
    [/\b(?:sdh)\b/gi, 'sudah'],
    [/\b(?:sy)\b/gi, 'saya']
];

export function cleanTextForSpeech(raw = '', maxLen = DEFAULT_MAX_CHARS) {
    let text = String(raw || '');
    text = text.replace(/https?:\/\/\S+/gi, ' ');
    text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    text = text.replace(/[╭╮╯╰│─═┣┃➜⬣┌┐└┘├┤┬┴┼•▪▸►◆◇●○◎★☆✦✧]+/g, ' ');
    text = text.replace(/[*_~`#<>]+/g, ' ');
    text = text.replace(/\p{Extended_Pictographic}/gu, ' ');
    text = text.replace(/[\uFE0F\u200D]/g, '');
    text = text.replace(/\n+/g, '. ');
    text = text.replace(/\s*\.\s*\./g, '.');
    text = text.replace(/\s+/g, ' ').trim();

    for (const [pattern, replacement] of ID_ABBREV_MAP) {
        text = text.replace(pattern, replacement);
    }

    // Collapse exaggerated elongated letters (e.g. "haloooo" -> "halo", "malammm" -> "malam")
    text = text.replace(/([aiueo])\1{2,}/gi, '$1');
    text = text.replace(/([bcdfghjklmnpqrstvwxyz])\1{2,}/gi, '$1');
    text = text.replace(/\s+([,.;!?])/g, '$1').replace(/\s+/g, ' ').trim();

    if (text.length > maxLen) {
        const cut = text.slice(0, maxLen);
        const lastBoundary = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '), cut.lastIndexOf(', '));
        text = (lastBoundary > maxLen * 0.5 ? cut.slice(0, lastBoundary + 1) : cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : maxLen)).trim();
    }

    // Supertonic 3 produces much cleaner endings when text ends with punctuation
    if (text && !/[.!?]$/.test(text)) {
        text += '.';
    }

    return text;
}

function escapeXml(str = '') {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function resetSupertonicWorker(reason = '') {
    if (supertonicWorker) {
        try {
            supertonicWorker.kill('SIGKILL');
        } catch {}
    }
    supertonicWorker = null;
    supertonicWorkerModelDir = '';
    supertonicReadyPromise = null;
    for (const [, entry] of supertonicPending) {
        if (entry.timer) clearTimeout(entry.timer);
        entry.reject(new Error(reason || 'Worker Supertonic berhenti.'));
    }
    supertonicPending.clear();
}

function ensureSupertonicWorker(modelDir) {
    if (supertonicWorker && supertonicWorkerModelDir === modelDir && supertonicReadyPromise) {
        return supertonicReadyPromise;
    }

    resetSupertonicWorker('Memulai ulang worker Supertonic.');
    const pythonBin = process.platform === 'win32' ? 'python' : 'python3';
    const scriptPath = path.resolve('./moduls/tts_supertonic.py');
    if (!fsSync.existsSync(scriptPath)) {
        return Promise.reject(new Error('Script moduls/tts_supertonic.py tidak ditemukan.'));
    }

    const threads = String(process.env.SUPERTONIC_THREADS || '2');
    const child = spawn(pythonBin, [scriptPath, '--model-dir', modelDir, '--threads', threads, '--server'], {
        stdio: ['pipe', 'pipe', 'pipe']
    });
    supertonicWorker = child;
    supertonicWorkerModelDir = modelDir;

    supertonicReadyPromise = new Promise((resolve, reject) => {
        let settled = false;
        let stderrBuf = '';

        const startupTimer = setTimeout(() => {
            if (!settled) {
                settled = true;
                resetSupertonicWorker('Supertonic timeout saat memuat model.');
                reject(new Error('Supertonic timeout saat memuat model.'));
            }
        }, 45_000);

        child.stderr.on('data', (chunk) => {
            stderrBuf = (stderrBuf + String(chunk)).slice(-500);
        });

        const rl = readline.createInterface({ input: child.stdout });
        rl.on('line', (line) => {
            let payload;
            try {
                payload = JSON.parse(line);
            } catch {
                return;
            }
            if (payload.ready) {
                if (!settled) {
                    settled = true;
                    clearTimeout(startupTimer);
                    resolve();
                }
                return;
            }
            const reqId = payload.id;
            const pending = supertonicPending.get(reqId);
            if (!pending) return;
            supertonicPending.delete(reqId);
            if (pending.timer) clearTimeout(pending.timer);
            if (payload.ok) pending.resolve(payload);
            else pending.reject(new Error(payload.error || 'Supertonic gagal membuat suara.'));
        });

        child.on('exit', (code) => {
            clearTimeout(startupTimer);
            const errMsg = stderrBuf.trim() || `Supertonic worker keluar (kode ${code})`;
            if (!settled) {
                settled = true;
                reject(new Error(errMsg));
            }
            resetSupertonicWorker(errMsg);
        });

        child.on('error', (err) => {
            clearTimeout(startupTimer);
            if (!settled) {
                settled = true;
                reject(err);
            }
            resetSupertonicWorker(err.message);
        });
    });

    return supertonicReadyPromise;
}

async function synthesizeSupertonicWav(cleanText, { modelDir, sid, speed, lang }) {
    await ensureSupertonicWorker(modelDir);
    const id = `${Date.now()}_${++supertonicReqSeq}`;
    const wavPath = path.join(os.tmpdir(), `stevia_st_${id}.wav`);
    const numSteps = Number(process.env.SUPERTONIC_STEPS || 12);

    try {
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                supertonicPending.delete(id);
                reject(new Error('Supertonic TTS timeout.'));
            }, SUPERTONIC_TIMEOUT_MS);

            supertonicPending.set(id, { resolve, reject, timer });
            supertonicWorker.stdin.write(
                JSON.stringify({ id, text: cleanText, out: wavPath, sid, speed, lang, num_steps: numSteps }) + '\n',
                (err) => {
                    if (err) {
                        clearTimeout(timer);
                        supertonicPending.delete(id);
                        reject(err);
                    }
                }
            );
        });

        const wavBuf = await fs.readFile(wavPath);
        if (!wavBuf.length) throw new Error('File WAV Supertonic kosong.');
        return wavBuf;
    } finally {
        await fs.unlink(wavPath).catch(() => {});
    }
}

function splitTextForGoogle(text, maxChunk = GOOGLE_CHUNK_MAX) {
    const chunks = [];
    let remaining = String(text || '').trim();
    while (remaining.length > maxChunk) {
        let idx = remaining.lastIndexOf('. ', maxChunk);
        if (idx < maxChunk * 0.4) idx = remaining.lastIndexOf(', ', maxChunk);
        if (idx < maxChunk * 0.4) idx = remaining.lastIndexOf(' ', maxChunk);
        if (idx <= 0) idx = maxChunk;
        chunks.push(remaining.slice(0, idx + 1).trim());
        remaining = remaining.slice(idx + 1).trim();
    }
    if (remaining) chunks.push(remaining);
    return chunks.filter(Boolean);
}

async function synthesizeElevenLabsMp3(cleanText) {
    const apiKey = process.env.ELEVENLABS_API_KEY;
    if (!apiKey) throw new Error('ELEVENLABS_API_KEY tidak tersedia.');
    const voiceId = String(process.env.ELEVENLABS_VOICE_ID || '21m00Tcm4TlvDq8ikWAM').trim();
    const res = await axios.post(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`,
        {
            text: cleanText,
            model_id: process.env.ELEVENLABS_MODEL || 'eleven_multilingual_v2',
            voice_settings: {
                stability: 0.48,
                similarity_boost: 0.78,
                style: 0.35,
                use_speaker_boost: true
            }
        },
        {
            headers: {
                'xi-api-key': apiKey,
                'Content-Type': 'application/json',
                Accept: 'audio/mpeg'
            },
            responseType: 'arraybuffer',
            timeout: 25_000
        }
    );
    const buf = Buffer.from(res.data);
    if (!buf.length) throw new Error('ElevenLabs menghasilkan audio kosong.');
    return buf;
}

async function synthesizeEdgeFemaleMp3Once(cleanText, voice) {
    const { MsEdgeTTS, OUTPUT_FORMAT } = await import('msedge-tts');
    const tts = new MsEdgeTTS();
    let timer = null;
    try {
        const run = async () => {
            await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3, {
                voiceLocale: voice.split('-').slice(0, 2).join('-') || 'id-ID'
            });
            const { audioStream } = tts.toStream(escapeXml(cleanText), {
                rate: process.env.TTS_RATE || '+4%',
                pitch: process.env.TTS_PITCH || '+2Hz'
            });
            const parts = [];
            for await (const chunk of audioStream) {
                parts.push(chunk);
            }
            const buf = Buffer.concat(parts);
            if (!buf.length) throw new Error('Edge TTS menghasilkan audio kosong.');
            return buf;
        };

        const timeoutPromise = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('Edge TTS timeout.')), EDGE_TIMEOUT_MS);
        });

        return await Promise.race([run(), timeoutPromise]);
    } finally {
        if (timer) clearTimeout(timer);
        try {
            tts.close();
        } catch {}
    }
}

async function synthesizeEdgeFemaleMp3(cleanText, voice = getTtsVoice()) {
    let lastErr = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
        try {
            return await synthesizeEdgeFemaleMp3Once(cleanText, voice);
        } catch (err) {
            lastErr = err;
            if (attempt < 2) {
                await new Promise(r => setTimeout(r, 400));
            }
        }
    }
    throw lastErr || new Error('Edge TTS gagal.');
}

async function synthesizeGoogleFemaleMp3(cleanText) {
    const chunks = splitTextForGoogle(cleanText, GOOGLE_CHUNK_MAX);
    if (!chunks.length) throw new Error('Teks kosong untuk TTS.');
    const buffers = [];
    for (const part of chunks) {
        const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(part)}&tl=id&client=tw-ob`;
        const res = await fetch(url, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
            }
        });
        if (!res.ok) throw new Error(`Google TTS HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length) buffers.push(buf);
    }
    const merged = Buffer.concat(buffers);
    if (!merged.length) throw new Error('Google TTS menghasilkan audio kosong.');
    return merged;
}

async function convertAudioToOggOpus(inputBuffer, ext = 'mp3') {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const inPath = path.join(os.tmpdir(), `stevia_tts_${id}.${ext}`);
    const oggPath = path.join(os.tmpdir(), `stevia_tts_${id}.ogg`);

    try {
        await fs.writeFile(inPath, inputBuffer);
        await execFileAsync('ffmpeg', [
            '-y',
            '-i', inPath,
            '-vn',
            '-ac', '1',
            '-ar', '48000',
            '-c:a', 'libopus',
            '-b:a', '48k',
            '-application', 'audio',
            '-f', 'ogg',
            oggPath
        ], { timeout: 30_000 });

        const oggBuffer = await fs.readFile(oggPath);
        if (!oggBuffer.length) throw new Error('Hasil konversi OGG/Opus kosong.');
        return oggBuffer;
    } finally {
        await fs.unlink(inPath).catch(() => {});
        await fs.unlink(oggPath).catch(() => {});
    }
}

export async function synthesizeVoiceNoteOpus(text, {
    voice = getTtsVoice(),
    sid = null,
    speed = null,
    lang = null,
    maxChars = DEFAULT_MAX_CHARS
} = {}) {
    const cleanText = cleanTextForSpeech(text, maxChars);
    if (!cleanText) throw new Error('Teks kosong setelah dibersihkan untuk TTS.');

    let audioBuf = null;
    let inputExt = 'mp3';
    let engine = '';
    let usedVoice = '';

    // 1. Primary: Supertonic 3 (sherpa-onnx Next-gen Kaldi, default Speaker ID 4, Speed 1.0)
    const modelDir = findSupertonicModelDir();
    if (modelDir) {
        const useSid = sid !== null && sid !== undefined ? Math.max(0, Math.min(9, Number(sid))) : getDefaultSupertonicSid();
        const useSpeed = speed !== null && speed !== undefined ? Math.max(0.5, Math.min(2.0, Number(speed))) : getDefaultSupertonicSpeed();
        const useLang = String(lang || process.env.SUPERTONIC_LANG || DEFAULT_SUPERTONIC_LANG).trim() || DEFAULT_SUPERTONIC_LANG;
        try {
            audioBuf = await synthesizeSupertonicWav(cleanText, {
                modelDir,
                sid: useSid,
                speed: useSpeed,
                lang: useLang
            });
            inputExt = 'wav';
            engine = 'supertonic-3';
            usedVoice = `speaker-${useSid}`;
        } catch (stErr) {
            console.warn('⚠️ Supertonic 3 gagal, lanjut ke cadangan TTS:', stErr.message);
        }
    }

    // 2. Optional ElevenLabs (if ELEVENLABS_API_KEY configured)
    if (!audioBuf && process.env.ELEVENLABS_API_KEY) {
        try {
            audioBuf = await synthesizeElevenLabsMp3(cleanText);
            inputExt = 'mp3';
            engine = 'elevenlabs';
            usedVoice = process.env.ELEVENLABS_VOICE_ID || 'rachel';
        } catch (elErr) {
            console.warn('⚠️ ElevenLabs gagal, lanjut ke Edge Neural TTS:', elErr.message);
        }
    }

    // 3. Free natural female Indonesian neural voice (Edge TTS id-ID-GadisNeural)
    if (!audioBuf) {
        try {
            audioBuf = await synthesizeEdgeFemaleMp3(cleanText, voice);
            inputExt = 'mp3';
            engine = 'edge-tts';
            usedVoice = voice;
        } catch (edgeErr) {
            console.warn('⚠️ Edge Neural TTS gagal (fallback ke Google TTS):', edgeErr.message);
            // 4. Last-resort fallback only if all better engines fail
            inputExt = 'mp3';
            engine = 'google-tts';
            usedVoice = 'id-google-female';
            audioBuf = await synthesizeGoogleFemaleMp3(cleanText);
        }
    }

    const buffer = await convertAudioToOggOpus(audioBuf, inputExt);
    console.log(`🎙️ Stevia TTS [${engine} · ${usedVoice}] "${cleanText}" (${buffer.length} bytes)`);
    return {
        buffer,
        mimetype: 'audio/ogg; codecs=opus',
        engine,
        voice: usedVoice,
        spokenText: cleanText
    };
}
