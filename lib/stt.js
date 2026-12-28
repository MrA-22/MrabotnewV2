import fs from 'fs/promises';
import fsSync from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline';
import axios from 'axios';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FASTER_WHISPER_WORKER_PATH = path.join(__dirname, 'faster_whisper_worker.py');

let cachedLocalBackend = null; // { type: 'faster_whisper' | 'whisper' | 'speech_recognition' | 'none', pythonBin?: string, checkedAt: number }
let fwWorker = null; // { proc, rl, readyPromise, queue: Promise, pending: Map, nextId: number }

const HALLUCINATION_RE = /^(?:terima\s+kasih(?:\s+(?:telah|sudah)\s+menonton)?|subtitle(?:s)?\s+by.*|subtitles?\s+by.*|thank\s+you\s+for\s+watching|\.+|,+|\[.*\]|\(.*\))$/i;

function cleanTranscript(raw = '') {
    const text = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!text) return '';
    if (HALLUCINATION_RE.test(text)) return '';
    return text;
}

function getFasterWhisperModelName() {
    return String(process.env.WHISPER_MODEL || 'small').trim() || 'small';
}

function getFasterWhisperPythonCandidates() {
    return [
        process.env.FASTER_WHISPER_PYTHON,
        path.resolve('./models/whisper_venv/bin/python'),
        path.resolve('./models/whisper_venv/Scripts/python.exe'),
        path.resolve('./.venv_whisper/bin/python'),
        'python3',
        'python'
    ].filter(Boolean);
}

async function resolveFasterWhisperPython() {
    for (const candidate of getFasterWhisperPythonCandidates()) {
        const isPath = candidate.includes('/') || candidate.includes('\\');
        if (isPath && !fsSync.existsSync(candidate)) continue;
        try {
            await execFileAsync(candidate, ['-c', 'import faster_whisper'], { timeout: 6_000 });
            return candidate;
        } catch {}
    }
    return null;
}

function getSttEnginePreference() {
    const raw = String(process.env.STT_ENGINE || 'auto').trim().toLowerCase();
    if (['faster_whisper', 'faster-whisper', 'local'].includes(raw)) return 'faster_whisper';
    if (['groq', 'openai', 'whisper', 'speech_recognition'].includes(raw)) return raw;
    return 'auto';
}

async function detectLocalSttBackend() {
    if (cachedLocalBackend && Date.now() - cachedLocalBackend.checkedAt < 5 * 60_000) {
        return cachedLocalBackend;
    }

    const fwPython = await resolveFasterWhisperPython();
    if (fwPython) {
        cachedLocalBackend = { type: 'faster_whisper', pythonBin: fwPython, checkedAt: Date.now() };
        return cachedLocalBackend;
    }

    try {
        await execFileAsync('which', ['whisper'], { timeout: 3000 });
        cachedLocalBackend = { type: 'whisper', checkedAt: Date.now() };
        return cachedLocalBackend;
    } catch {}

    try {
        await execFileAsync('python3', ['-c', 'import speech_recognition'], { timeout: 4000 });
        cachedLocalBackend = { type: 'speech_recognition', checkedAt: Date.now() };
        return cachedLocalBackend;
    } catch {}

    cachedLocalBackend = { type: 'none', checkedAt: Date.now() };
    return cachedLocalBackend;
}

export async function getSttStatus() {
    const pref = getSttEnginePreference();
    if (pref === 'faster_whisper') {
        const fwPython = await resolveFasterWhisperPython();
        if (fwPython) {
            return { available: true, engine: `Faster-Whisper Lokal (${getFasterWhisperModelName()})` };
        }
        return { available: false, engine: 'Faster-Whisper belum terpasang' };
    }
    if (process.env.GROQ_API_KEY && (pref === 'auto' || pref === 'groq')) {
        return { available: true, engine: 'Groq Whisper' };
    }
    if (process.env.OPENAI_API_KEY && (pref === 'auto' || pref === 'openai')) {
        return { available: true, engine: 'OpenAI Whisper' };
    }
    const local = await detectLocalSttBackend();
    if (local.type === 'faster_whisper') {
        return { available: true, engine: `Faster-Whisper Lokal (${getFasterWhisperModelName()})` };
    }
    if (local.type === 'whisper') return { available: true, engine: `Whisper Lokal (${getFasterWhisperModelName()})` };
    if (local.type === 'speech_recognition') return { available: true, engine: 'SpeechRecognition (ID)' };
    return { available: false, engine: 'Belum aktif' };
}

async function convertAudioToWav16k(inputBuf) {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const inPath = path.join(os.tmpdir(), `stevia_in_${id}.ogg`);
    const wavPath = path.join(os.tmpdir(), `stevia_in_${id}.wav`);
    await fs.writeFile(inPath, inputBuf);
    try {
        await execFileAsync('ffmpeg', [
            '-y',
            '-i', inPath,
            '-ac', '1',
            '-ar', '16000',
            '-c:a', 'pcm_s16le',
            wavPath
        ], { timeout: 25_000 });
        return { inPath, wavPath };
    } catch (err) {
        await fs.unlink(inPath).catch(() => {});
        await fs.unlink(wavPath).catch(() => {});
        throw err;
    }
}

function stopFasterWhisperWorker() {
    if (!fwWorker) return;
    const worker = fwWorker;
    fwWorker = null;
    for (const [, pending] of worker.pending) {
        clearTimeout(pending.timer);
        pending.reject(new Error('Worker faster-whisper berhenti.'));
    }
    worker.pending.clear();
    try { worker.rl?.close(); } catch {}
    try { worker.proc?.kill('SIGTERM'); } catch {}
}

function ensureFasterWhisperWorker(pythonBin) {
    if (fwWorker && fwWorker.proc && !fwWorker.proc.killed && fwWorker.proc.exitCode === null) {
        return fwWorker;
    }

    const env = {
        ...process.env,
        PYTHONUNBUFFERED: '1',
        WHISPER_MODEL: getFasterWhisperModelName(),
        WHISPER_COMPUTE_TYPE: String(process.env.WHISPER_COMPUTE_TYPE || 'int8').trim() || 'int8',
        WHISPER_THREADS: String(process.env.WHISPER_THREADS || '3').trim() || '3'
    };
    const proc = spawn(pythonBin, [FASTER_WHISPER_WORKER_PATH], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env
    });

    const rl = readline.createInterface({ input: proc.stdout });
    const pending = new Map();
    let readyResolve = null;
    let readyReject = null;
    let isReady = false;

    const readyTimer = setTimeout(() => {
        if (!isReady) {
            readyReject?.(new Error('Timeout memuat model faster-whisper (cek koneksi/disk saat download pertama).'));
            stopFasterWhisperWorker();
        }
    }, 180_000);
    readyTimer.unref?.();

    const readyPromise = new Promise((resolve, reject) => {
        readyResolve = resolve;
        readyReject = reject;
    });

    const worker = {
        proc,
        rl,
        readyPromise,
        pending,
        nextId: 1,
        queue: Promise.resolve()
    };
    fwWorker = worker;

    rl.on('line', (line) => {
        const trimmed = String(line || '').trim();
        if (!trimmed) return;
        let msg;
        try {
            msg = JSON.parse(trimmed);
        } catch {
            return;
        }
        if (!isReady && Object.prototype.hasOwnProperty.call(msg, 'ready')) {
            isReady = true;
            clearTimeout(readyTimer);
            if (msg.ready) {
                console.log(`🎙️ Faster-Whisper siap [model=${msg.model} · ${msg.compute_type} · ${msg.cpu_threads} thread]`);
                readyResolve(msg);
            } else {
                readyReject(new Error(msg.error || 'Gagal menginisialisasi faster-whisper.'));
                stopFasterWhisperWorker();
            }
            return;
        }
        if (msg.id && pending.has(msg.id)) {
            const p = pending.get(msg.id);
            pending.delete(msg.id);
            clearTimeout(p.timer);
            if (msg.ok) p.resolve(String(msg.text || ''));
            else p.reject(new Error(msg.error || 'Transkripsi faster-whisper gagal.'));
        }
    });

    proc.stderr.on('data', (chunk) => {
        const s = String(chunk || '').trim();
        if (s && /error|traceback/i.test(s)) {
            console.warn('⚠️ Faster-Whisper:', s.slice(0, 220));
        }
    });

    proc.on('exit', (code) => {
        clearTimeout(readyTimer);
        if (!isReady) {
            readyReject?.(new Error(`Worker faster-whisper keluar lebih awal (kode ${code}).`));
        }
        if (fwWorker === worker) stopFasterWhisperWorker();
    });

    proc.on('error', (err) => {
        clearTimeout(readyTimer);
        if (!isReady) readyReject?.(err);
        if (fwWorker === worker) stopFasterWhisperWorker();
    });

    return worker;
}

async function transcribeWithFasterWhisper(wavPath, pythonBin) {
    const worker = ensureFasterWhisperWorker(pythonBin);
    await worker.readyPromise;

    const run = async () => {
        const id = worker.nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                worker.pending.delete(id);
                reject(new Error('Timeout transkripsi faster-whisper.'));
            }, 60_000);
            timer.unref?.();
            worker.pending.set(id, { resolve, reject, timer });
            try {
                worker.proc.stdin.write(`${JSON.stringify({
                    id,
                    path: wavPath,
                    language: 'id'
                })}\n`);
            } catch (err) {
                clearTimeout(timer);
                worker.pending.delete(id);
                reject(err);
            }
        });
    };

    const resultPromise = worker.queue.then(run, run);
    worker.queue = resultPromise.catch(() => {});
    return cleanTranscript(await resultPromise);
}

async function transcribeWithGroqOrOpenAI(audioBuf, provider) {
    const isGroq = provider === 'groq';
    const apiKey = isGroq ? process.env.GROQ_API_KEY : process.env.OPENAI_API_KEY;
    const url = isGroq
        ? 'https://api.groq.com/openai/v1/audio/transcriptions'
        : 'https://api.openai.com/v1/audio/transcriptions';
    const model = isGroq ? 'whisper-large-v3-turbo' : 'whisper-1';

    const form = new FormData();
    form.append('file', new Blob([audioBuf], { type: 'audio/ogg' }), 'voice.ogg');
    form.append('model', model);
    form.append('language', 'id');

    const res = await axios.post(url, form, {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 30_000
    });
    return cleanTranscript(res.data?.text || '');
}

async function transcribeWithLocalWhisper(wavPath) {
    const outDir = path.dirname(wavPath);
    const baseName = path.basename(wavPath, path.extname(wavPath));
    const txtPath = path.join(outDir, `${baseName}.txt`);
    try {
        await execFileAsync('whisper', [
            wavPath,
            '--language', 'Indonesian',
            '--model', getFasterWhisperModelName(),
            '--output_format', 'txt',
            '--output_dir', outDir
        ], { timeout: 90_000 });
        const text = await fs.readFile(txtPath, 'utf8');
        return cleanTranscript(text);
    } finally {
        await fs.unlink(txtPath).catch(() => {});
    }
}

async function transcribeWithPythonSR(wavPath) {
    const script = [
        'import sys, speech_recognition as sr',
        'r = sr.Recognizer()',
        'with sr.AudioFile(sys.argv[1]) as src:',
        '    audio = r.record(src)',
        'print(r.recognize_google(audio, language="id-ID"))'
    ].join('\n');
    const { stdout } = await execFileAsync('python3', ['-c', script, wavPath], { timeout: 25_000 });
    return cleanTranscript(stdout);
}

/**
 * Transcribe incoming WhatsApp voice note (OGG/Opus buffer) to Indonesian text.
 * Supports faster-whisper (persistent CPU int8 worker), Groq Whisper, OpenAI Whisper,
 * Whisper CLI, and Python SpeechRecognition as fallbacks.
 */
export async function transcribeVoiceNote(audioBuf) {
    if (!audioBuf || !audioBuf.length) return null;

    const pref = getSttEnginePreference();
    const tryCloud = async () => {
        if (process.env.GROQ_API_KEY && (pref === 'auto' || pref === 'groq')) {
            try {
                return await transcribeWithGroqOrOpenAI(audioBuf, 'groq');
            } catch (err) {
                console.warn('⚠️ Groq STT gagal:', err.message);
            }
        }
        if (process.env.OPENAI_API_KEY && (pref === 'auto' || pref === 'openai')) {
            try {
                return await transcribeWithGroqOrOpenAI(audioBuf, 'openai');
            } catch (err) {
                console.warn('⚠️ OpenAI STT gagal:', err.message);
            }
        }
        return null;
    };

    if (pref !== 'faster_whisper') {
        const cloudText = await tryCloud();
        if (cloudText) return cloudText;
    }

    const local = await detectLocalSttBackend();
    if (local.type === 'none') return null;

    let files = null;
    try {
        files = await convertAudioToWav16k(audioBuf);
        if (local.type === 'faster_whisper') {
            return await transcribeWithFasterWhisper(files.wavPath, local.pythonBin);
        }
        if (local.type === 'whisper') {
            return await transcribeWithLocalWhisper(files.wavPath);
        }
        return await transcribeWithPythonSR(files.wavPath);
    } catch (err) {
        console.warn('⚠️ Local STT gagal:', err.message);
        return null;
    } finally {
        if (files) {
            await fs.unlink(files.inPath).catch(() => {});
            await fs.unlink(files.wavPath).catch(() => {});
        }
    }
}
