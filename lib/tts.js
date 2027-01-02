import fs from 'fs/promises';
import fsSync from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import readline from 'readline';
import axios from 'axios';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import { ANGRY_CALL_VN_POOL, ANGRY_CMD_VN_POOL, ANGRY_VOICE_SPEEDS } from './steviaTemper.js';

const execFileAsync = promisify(execFile);

const DEFAULT_FEMALE_VOICE = 'id-ID-GadisNeural';
const DEFAULT_MALE_VOICE = 'id-ID-ArdiNeural';
const DEFAULT_SUPERTONIC_SID = 4;
const DEFAULT_MALE_SUPERTONIC_SID = 5;
const DEFAULT_SUPERTONIC_SPEED = 1.0;

export const VOICE_PROFILE_PRESETS = {
    stevia: {
        id: 'stevia',
        label: 'Stevia (Cewek)',
        edgeVoice: DEFAULT_FEMALE_VOICE,
        supertonicSid: DEFAULT_SUPERTONIC_SID
    },
    male: {
        id: 'male',
        label: 'Steve (Cowo)',
        edgeVoice: DEFAULT_MALE_VOICE,
        supertonicSid: DEFAULT_MALE_SUPERTONIC_SID
    }
};

export function normalizeVoiceProfile(raw = 'stevia') {
    const val = String(raw || '').trim().toLowerCase();
    if (['male', 'steve', 'cowo', 'cowok', 'pria', 'laki', 'boy', 'man'].includes(val)) return 'male';
    return 'stevia';
}

export function getVoiceProfileLabel(profile = 'stevia') {
    const key = normalizeVoiceProfile(profile);
    return VOICE_PROFILE_PRESETS[key]?.label || VOICE_PROFILE_PRESETS.stevia.label;
}
const DEFAULT_F5TTS_SPEED = 1.0;
const DEFAULT_F5TTS_NFE_STEP = 16;
const DEFAULT_F5TTS_CFG_STRENGTH = 2.0;
const DEFAULT_SUPERTONIC_LANG = 'id';
const DEFAULT_MAX_CHARS = 700;
const EDGE_TIMEOUT_MS = 20_000;
const SUPERTONIC_TIMEOUT_MS = 60_000;
const F5TTS_TIMEOUT_MS = Number(process.env.F5TTS_TIMEOUT_MS || 120_000);
const F5TTS_STARTUP_TIMEOUT_MS = Number(process.env.F5TTS_STARTUP_TIMEOUT_MS || 150_000);
const GOOGLE_CHUNK_MAX = 180;

const F5TTS_MODEL_CANDIDATES = [
    process.env.F5TTS_MODEL_DIR,
    './models/f5tts',
    './models/F5-TTS-INDO-FINETUNE-V2'
].filter(Boolean);

const SUPERTONIC_MODEL_CANDIDATES = [
    process.env.SUPERTONIC_MODEL_DIR,
    './models/sherpa-onnx-supertonic-3-tts-int8-2026-05-11',
    './models/sherpa-onnx-supertonic-3-tts-int8',
    './models/supertonic-3',
    './models/supertonic'
].filter(Boolean);

let f5Worker = null;
let f5WorkerKey = '';
let f5ReadyPromise = null;
let f5ReqSeq = 0;
let f5QueueActive = false;
let f5ActivePriority = null;
const f5HighQueue = [];
const f5LowQueue = [];
const f5Pending = new Map();

function drainF5Queue() {
    if (f5QueueActive) return;
    const nextItem = f5HighQueue.shift() || f5LowQueue.shift();
    if (!nextItem) {
        f5ActivePriority = null;
        return;
    }
    f5QueueActive = true;
    f5ActivePriority = nextItem.priority;
    Promise.resolve()
        .then(nextItem.task)
        .then(nextItem.resolve, nextItem.reject)
        .finally(() => {
            f5QueueActive = false;
            f5ActivePriority = null;
            drainF5Queue();
        });
}

function enqueueF5(task, priority = 'high') {
    const safePriority = priority === 'low' ? 'low' : 'high';
    return new Promise((resolve, reject) => {
        const entry = { task, resolve, reject, priority: safePriority };
        if (safePriority === 'high') f5HighQueue.push(entry);
        else f5LowQueue.push(entry);
        drainF5Queue();
    });
}

function hasLiveF5Demand() {
    return f5HighQueue.length > 0 || (f5QueueActive && f5ActivePriority === 'high');
}

let supertonicWorker = null;
let supertonicWorkerModelDir = '';
let supertonicReadyPromise = null;
let supertonicReqSeq = 0;
const supertonicPending = new Map();

function findF5TtsCheckpoint(modelDir) {
    if (!modelDir || !fsSync.existsSync(modelDir)) return '';
    if (process.env.F5TTS_CKPT_FILE && fsSync.existsSync(path.resolve(process.env.F5TTS_CKPT_FILE))) {
        return path.resolve(process.env.F5TTS_CKPT_FILE);
    }
    try {
        const files = fsSync.readdirSync(modelDir);
        const ckpt = files.find((f) => /\.(safetensors|pt|pth|ckpt)$/i.test(f));
        return ckpt ? path.join(modelDir, ckpt) : '';
    } catch {
        return '';
    }
}

export function findF5TtsModelDir() {
    for (const candidate of F5TTS_MODEL_CANDIDATES) {
        const resolved = path.resolve(candidate);
        if (findF5TtsCheckpoint(resolved)) return resolved;
    }
    return '';
}

export function findF5TtsRefAudio(modelDir = '') {
    if (process.env.F5TTS_REF_AUDIO) {
        const explicit = path.resolve(process.env.F5TTS_REF_AUDIO);
        if (fsSync.existsSync(explicit)) return explicit;
    }
    const dir = modelDir || findF5TtsModelDir() || path.resolve('./models/f5tts');
    if (!fsSync.existsSync(dir)) return '';
    for (const name of ['ref.wav', 'reference.wav', 'voice.wav', 'stevia.wav']) {
        const p = path.join(dir, name);
        if (fsSync.existsSync(p)) return p;
    }
    try {
        const wavs = fsSync.readdirSync(dir)
            .filter((f) => /\.wav$/i.test(f) && !f.startsWith('tmp_'))
            .sort();
        if (wavs.length) return path.join(dir, wavs[0]);
    } catch {}
    return '';
}

function findF5TtsRefText(modelDir = '', refAudioPath = '') {
    if (process.env.F5TTS_REF_TEXT && process.env.F5TTS_REF_TEXT.trim()) {
        return process.env.F5TTS_REF_TEXT.trim();
    }
    if (refAudioPath) {
        const sidecar = refAudioPath.replace(/\.[^.]+$/, '.txt');
        if (fsSync.existsSync(sidecar)) {
            try {
                const txt = fsSync.readFileSync(sidecar, 'utf8').trim();
                if (txt) return txt;
            } catch {}
        }
    }
    const dir = modelDir || findF5TtsModelDir();
    if (dir) {
        for (const name of ['ref.txt', 'reference.txt', 'voice.txt']) {
            const p = path.join(dir, name);
            if (fsSync.existsSync(p)) {
                try {
                    const txt = fsSync.readFileSync(p, 'utf8').trim();
                    if (txt) return txt;
                } catch {}
            }
        }
    }
    return '';
}

function findF5TtsPython() {
    const candidates = [
        process.env.F5TTS_PYTHON,
        path.resolve('./models/f5tts_venv/bin/python'),
        path.resolve('./models/f5tts_venv/Scripts/python.exe'),
        path.resolve('./.venv_f5/bin/python')
    ].filter(Boolean);
    for (const c of candidates) {
        if (fsSync.existsSync(c)) return c;
    }
    return '';
}

export function isF5TtsReady() {
    if (String(process.env.F5TTS_ENABLED ?? 'true').toLowerCase() === 'false') return false;
    const modelDir = findF5TtsModelDir();
    if (!modelDir) return false;
    const refAudio = findF5TtsRefAudio(modelDir);
    if (!refAudio) return false;
    const pythonBin = findF5TtsPython();
    if (!pythonBin) return false;
    return fsSync.existsSync(path.resolve('./moduls/tts_f5.py'));
}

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

export const SUPERTONIC_SPEAKER_PRESETS = {
    0: 'Netral / Lembut (F1)',
    1: 'Kalem / Tenang (F2)',
    2: 'Ceria / Cerah (F3)',
    3: 'Dewasa / Hangat (F4)',
    4: 'Manis / Natural (F5)',
    5: 'Pria Santai (M1)',
    6: 'Pria Tegas (M2)',
    7: 'Pria Berat (M3)',
    8: 'Pria Ramah (M4)',
    9: 'Pria Narator (M5)'
};

export function getSpeakerPresetLabel(sid) {
    const n = Number(sid);
    const clamped = Number.isFinite(n) ? Math.max(0, Math.min(9, Math.round(n))) : DEFAULT_SUPERTONIC_SID;
    return SUPERTONIC_SPEAKER_PRESETS[clamped] || `Speaker ${clamped}`;
}

export function formatSpeakerPresetList(activeSid = null) {
    const current = activeSid !== null && activeSid !== undefined ? Number(activeSid) : getDefaultSupertonicSid();
    const lines = Object.entries(SUPERTONIC_SPEAKER_PRESETS).map(([id, label]) => {
        const mark = Number(id) === current ? ' _(aktif)_' : '';
        return `> \`${id}\` ${label}${mark}`;
    });
    return `🔊 *Preset Suara Stevia*\n${lines.join('\n')}\n\n> Ganti: \`stevia speaker 0-9\` · Speed: \`stevia speed 1.0\``;
}

export function getPreferredTtsEngine() {
    const raw = String(process.env.TTS_ENGINE || 'f5').trim().toLowerCase();
    return ['auto', 'f5', 'supertonic', 'edge', 'elevenlabs'].includes(raw) ? raw : 'f5';
}

export function getTtsStatusLabel(sidOverride = null, voiceProfile = 'stevia') {
    const safeProfile = normalizeVoiceProfile(voiceProfile);
    if (safeProfile === 'male') {
        const supertonicEnabled = String(process.env.SUPERTONIC_ENABLED ?? 'true').toLowerCase() !== 'false';
        const modelDir = supertonicEnabled ? findSupertonicModelDir() : '';
        if (modelDir) {
            const sid = sidOverride !== null && sidOverride !== undefined ? sidOverride : DEFAULT_MALE_SUPERTONIC_SID;
            return `Supertonic 3 · #${sid} ${getSpeakerPresetLabel(sid)} (Steve · Cowo)`;
        }
        return `Edge Neural (${DEFAULT_MALE_VOICE} · Steve)`;
    }
    const preferred = getPreferredTtsEngine();
    if (preferred === 'edge') return `Edge Neural (${getTtsVoice()})`;
    if (preferred === 'elevenlabs' && process.env.ELEVENLABS_API_KEY) return 'ElevenLabs (Natural)';

    if ((preferred === 'auto' || preferred === 'f5') && isF5TtsReady()) {
        const refName = path.basename(findF5TtsRefAudio());
        return `F5-TTS Indo (${refName})`;
    }
    if (preferred === 'f5') {
        const f5Dir = findF5TtsModelDir();
        const reason = !f5Dir ? 'model belum ada' : (!findF5TtsRefAudio(f5Dir) ? 'tunggu ref.wav' : 'venv belum siap');
        return `F5-TTS Indo (${reason})`;
    }
    const f5Dir = findF5TtsModelDir();
    const f5Note = f5Dir && !findF5TtsRefAudio(f5Dir) ? ' · F5 tunggu ref.wav' : '';
    const supertonicEnabled = String(process.env.SUPERTONIC_ENABLED ?? 'true').toLowerCase() !== 'false';
    const modelDir = supertonicEnabled ? findSupertonicModelDir() : '';
    if (modelDir) {
        const sid = sidOverride !== null && sidOverride !== undefined ? sidOverride : getDefaultSupertonicSid();
        return `Supertonic 3 · #${sid} ${getSpeakerPresetLabel(sid)}${f5Note}`;
    }
    if (process.env.ELEVENLABS_API_KEY) return `ElevenLabs (Natural)${f5Note}`;
    return `Edge Neural (${getTtsVoice()})${f5Note}`;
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
    text = text.replace(/[,;:]+\s*\n+/g, ', ');
    text = text.replace(/([.!?])\s*\n+/g, '$1 ');
    text = text.replace(/\n+/g, '. ');
    text = text.replace(/,\s*\./g, '.');
    text = text.replace(/\.\s*,/g, '.');
    text = text.replace(/\s*\.\s*\./g, '.');
    text = text.replace(/\s+/g, ' ').trim();

    for (const [pattern, replacement] of ID_ABBREV_MAP) {
        text = text.replace(pattern, replacement);
    }

    // Collapse exaggerated elongated letters (e.g. "haloooo" -> "halo", "malammm" -> "malam")
    text = text.replace(/([aiueo])\1{2,}/gi, '$1');
    text = text.replace(/([bcdfghjklmnpqrstvwxyz])\1{2,}/gi, '$1');
    text = text.replace(/\s+([,.;!?])/g, '$1').replace(/\s+/g, ' ').trim();
    text = text.replace(/,\s*\./g, '.').replace(/\.\s*,/g, '.');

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

function splitTextIntoChunks(text, maxChunk = 300) {
    const clean = String(text || '').trim();
    if (!clean) return [];
    if (clean.length <= maxChunk) return [clean];

    const chunks = [];
    const sentences = clean.match(/[^.!?]+[.!?]*/g) || [clean];
    let current = '';

    for (const rawSentence of sentences) {
        const s = rawSentence.trim();
        if (!s) continue;
        if (!current) {
            if (s.length <= maxChunk) {
                current = s;
            } else {
                // Split very long sentence by comma or space
                let rest = s;
                while (rest.length > maxChunk) {
                    let idx = rest.lastIndexOf(', ', maxChunk);
                    if (idx < maxChunk * 0.4) idx = rest.lastIndexOf(' ', maxChunk);
                    if (idx <= 0) idx = maxChunk;
                    chunks.push(rest.slice(0, idx + 1).trim());
                    rest = rest.slice(idx + 1).trim();
                }
                current = rest;
            }
        } else if ((current + ' ' + s).length <= maxChunk) {
            current += ' ' + s;
        } else {
            chunks.push(current);
            current = s;
        }
    }
    if (current) chunks.push(current);
    return chunks.filter(Boolean);
}

function resetF5TtsWorker(reason = '') {
    if (f5Worker) {
        try {
            f5Worker.kill('SIGKILL');
        } catch {}
    }
    f5Worker = null;
    f5WorkerKey = '';
    f5ReadyPromise = null;
    for (const [, entry] of f5Pending) {
        if (entry.timer) clearTimeout(entry.timer);
        entry.reject(new Error(reason || 'Worker F5-TTS berhenti.'));
    }
    f5Pending.clear();
}

function ensureF5TtsWorker({ modelDir, pythonBin }) {
    const key = `${pythonBin}::${modelDir}`;
    if (f5Worker && f5WorkerKey === key && f5ReadyPromise) {
        return f5ReadyPromise;
    }

    resetF5TtsWorker('Memulai ulang worker F5-TTS.');
    const scriptPath = path.resolve('./moduls/tts_f5.py');
    if (!fsSync.existsSync(scriptPath)) {
        return Promise.reject(new Error('Script moduls/tts_f5.py tidak ditemukan.'));
    }

    const cpuCount = os.cpus()?.length || 2;
    const autoThreads = Math.max(1, cpuCount <= 2 ? 1 : Math.min(cpuCount - 1, Math.max(2, Math.floor(cpuCount * 0.65))));
    const threads = String(process.env.F5TTS_THREADS || autoThreads);
    const nfeStep = String(process.env.F5TTS_NFE_STEP || DEFAULT_F5TTS_NFE_STEP);
    const refAudio = findF5TtsRefAudio(modelDir);
    const refText = findF5TtsRefText(modelDir, refAudio);
    if (!refText) {
        console.warn(`⚠️ F5-TTS ref.txt kosong untuk ${path.basename(refAudio || 'ref.wav')} — akurasi kemiripan suara bisa turun! Isi ./models/f5tts/ref.txt persis sesuai isi rekaman.`);
    }
    const args = [scriptPath, '--model-dir', modelDir, '--threads', threads, '--nfe-step', nfeStep, '--server'];
    if (refAudio) args.push('--ref-audio', refAudio);
    if (refText) args.push('--ref-text', refText);
    const child = spawn(pythonBin, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
            ...process.env,
            OMP_NUM_THREADS: threads,
            MKL_NUM_THREADS: threads,
            OPENBLAS_NUM_THREADS: threads,
            TORCH_NUM_THREADS: threads
        }
    });
    // Turunkan prioritas OS worker TTS agar perintah bot lain (.strss, .play, !tflimit, downloader) tidak pernah terhenti/ngadat
    try {
        if (child.pid) os.setPriority(child.pid, 10);
    } catch {}
    f5Worker = child;
    f5WorkerKey = key;

    f5ReadyPromise = new Promise((resolve, reject) => {
        let settled = false;
        let stderrBuf = '';

        const startupTimer = setTimeout(() => {
            if (!settled) {
                settled = true;
                resetF5TtsWorker('F5-TTS timeout saat memuat model.');
                reject(new Error('F5-TTS timeout saat memuat model.'));
            }
        }, F5TTS_STARTUP_TIMEOUT_MS);

        child.stderr.on('data', (chunk) => {
            stderrBuf = (stderrBuf + String(chunk)).slice(-800);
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
                    console.log(`✅ F5-TTS Indo worker siap (${payload.backend || 'ok'})`);
                    resolve();
                }
                return;
            }
            const reqId = payload.id;
            const pending = f5Pending.get(reqId);
            if (!pending) return;
            f5Pending.delete(reqId);
            if (pending.timer) clearTimeout(pending.timer);
            if (payload.ok) pending.resolve(payload);
            else pending.reject(new Error(payload.error || 'F5-TTS gagal membuat suara.'));
        });

        child.on('exit', (code) => {
            clearTimeout(startupTimer);
            const errMsg = stderrBuf.trim() || `F5-TTS worker keluar (kode ${code})`;
            if (!settled) {
                settled = true;
                reject(new Error(errMsg));
            }
            resetF5TtsWorker(errMsg);
        });

        child.on('error', (err) => {
            clearTimeout(startupTimer);
            if (!settled) {
                settled = true;
                reject(err);
            }
            resetF5TtsWorker(err.message);
        });
    });

    return f5ReadyPromise;
}

async function synthesizeF5TtsWav(cleanText, { modelDir, pythonBin, refAudio, refText, speed, cfgStrength = null, priority = 'high' }) {
    return enqueueF5(async () => {
        await ensureF5TtsWorker({ modelDir, pythonBin });
        const id = `${Date.now()}_${++f5ReqSeq}`;
        const wavPath = path.join(os.tmpdir(), `stevia_f5_${id}.wav`);
        const nfeStep = Number(process.env.F5TTS_NFE_STEP || DEFAULT_F5TTS_NFE_STEP);
        const defaultCfg = Number(process.env.F5TTS_CFG_STRENGTH || DEFAULT_F5TTS_CFG_STRENGTH);
        const useCfgStrength = cfgStrength !== null && cfgStrength !== undefined && Number.isFinite(Number(cfgStrength))
            ? Math.max(0.5, Math.min(4.0, Number(cfgStrength)))
            : (Number.isFinite(defaultCfg) ? Math.max(0.5, Math.min(4.0, defaultCfg)) : DEFAULT_F5TTS_CFG_STRENGTH);
        const defaultF5Speed = Number(process.env.F5TTS_SPEED || DEFAULT_F5TTS_SPEED);
        const useSpeed = speed !== null && speed !== undefined
            ? Math.max(0.5, Math.min(1.8, Number(speed)))
            : (Number.isFinite(defaultF5Speed) ? Math.max(0.5, Math.min(1.8, defaultF5Speed)) : DEFAULT_F5TTS_SPEED);

        try {
            const startedAt = Date.now();
            const preview = cleanText.length > 60 ? `${cleanText.slice(0, 60)}...` : cleanText;
            console.log(`⏳ F5-TTS [${priority}] mulai: "${preview}" (nfe=${nfeStep}, spd=${useSpeed})`);
            await new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    f5Pending.delete(id);
                    const timeoutErr = new Error('F5-TTS timeout saat sintesis.');
                    resetF5TtsWorker(timeoutErr.message);
                    reject(timeoutErr);
                }, F5TTS_TIMEOUT_MS);

                f5Pending.set(id, { resolve, reject, timer });
                f5Worker.stdin.write(
                    JSON.stringify({
                        id,
                        text: cleanText,
                        out: wavPath,
                        ref_audio: refAudio,
                        ref_text: refText,
                        speed: useSpeed,
                        nfe_step: nfeStep,
                        cfg_strength: useCfgStrength
                    }) + '\n',
                    (err) => {
                        if (err) {
                            clearTimeout(timer);
                            f5Pending.delete(id);
                            reject(err);
                        }
                    }
                );
            });

            const wavBuf = await fs.readFile(wavPath);
            if (!wavBuf.length) throw new Error('File WAV F5-TTS kosong.');
            if (cleanText.length >= 20 && wavBuf.length < 16000) {
                throw new Error(`Audio F5-TTS terlalu pendek (${wavBuf.length} bytes).`);
            }
            console.log(`✅ F5-TTS [${priority}] selesai (${((Date.now() - startedAt) / 1000).toFixed(1)}s)`);
            return wavBuf;
        } finally {
            await fs.unlink(wavPath).catch(() => {});
        }
    }, priority);
}

async function synthesizeF5TtsWavChunks(cleanText, opts) {
    const chunks = splitTextIntoChunks(cleanText, 180);
    if (!chunks.length) throw new Error('Teks kosong untuk F5-TTS.');
    const buffers = [];
    for (const part of chunks) {
        const spokenPart = /[.!?]$/.test(part) ? part : `${part}.`;
        buffers.push(await synthesizeF5TtsWav(spokenPart, opts));
    }
    return buffers;
}

async function synthesizeSupertonicWavChunks(cleanText, { modelDir, sid, speed, lang }) {
    const chunks = splitTextIntoChunks(cleanText, 300);
    if (!chunks.length) throw new Error('Teks kosong untuk Supertonic.');
    const buffers = [];
    for (const part of chunks) {
        const spokenPart = /[.!?]$/.test(part) ? part : `${part}.`;
        const wav = await synthesizeSupertonicWav(spokenPart, { modelDir, sid, speed, lang });
        buffers.push(wav);
    }
    return buffers;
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

async function synthesizeElevenLabsMp3(cleanText, { emotion = 'neutral' } = {}) {
    const apiKey = process.env.ELEVENLABS_API_KEY;
    if (!apiKey) throw new Error('ELEVENLABS_API_KEY tidak tersedia.');
    const voiceId = String(process.env.ELEVENLABS_VOICE_ID || '21m00Tcm4TlvDq8ikWAM').trim();
    const isAngry = emotion === 'angry';
    const isExcited = emotion === 'excited';
    const isSleepy = emotion === 'sleepy';
    const isPlayful = emotion === 'playful';
    const res = await axios.post(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`,
        {
            text: cleanText,
            model_id: process.env.ELEVENLABS_MODEL || 'eleven_multilingual_v2',
            voice_settings: {
                stability: isAngry ? 0.28 : (isSleepy ? 0.62 : (isPlayful ? 0.40 : 0.48)),
                similarity_boost: 0.78,
                style: isAngry ? 0.72 : (isExcited ? 0.62 : (isPlayful ? 0.55 : (isSleepy ? 0.20 : 0.35))),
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

async function synthesizeEdgeFemaleMp3Once(cleanText, voice, { emotion = 'neutral', voiceProfile = 'stevia' } = {}) {
    const { MsEdgeTTS, OUTPUT_FORMAT } = await import('msedge-tts');
    const tts = new MsEdgeTTS();
    let timer = null;
    const isMale = normalizeVoiceProfile(voiceProfile) === 'male' || /ArdiNeural/i.test(String(voice || ''));
    const timeoutMs = Math.max(EDGE_TIMEOUT_MS, Math.min(120_000, cleanText.length * 45));
    const edgeRate = emotion === 'angry'
        ? '+14%'
        : (emotion === 'excited'
            ? '+12%'
            : (emotion === 'sleepy'
                ? '-10%'
                : (emotion === 'singing'
                    ? '-8%'
                    : (emotion === 'playful' ? (isMale ? '+0%' : '-3%') : (isMale ? '+3%' : (process.env.TTS_RATE || '+8%'))))));
    const edgePitch = isMale
        ? (emotion === 'angry'
            ? '+2Hz'
            : (emotion === 'excited'
                ? '+1Hz'
                : (emotion === 'sleepy' ? '-5Hz' : '-2Hz')))
        : (emotion === 'angry'
            ? '+10Hz'
            : (emotion === 'excited'
                ? '+8Hz'
                : (emotion === 'sleepy'
                    ? '-4Hz'
                    : (emotion === 'singing'
                        ? '+5Hz'
                        : (emotion === 'playful' ? '+6Hz' : (process.env.TTS_PITCH || '+4Hz'))))));
    try {
        const run = async () => {
            await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3, {
                voiceLocale: voice.split('-').slice(0, 2).join('-') || 'id-ID'
            });
            const { audioStream } = tts.toStream(escapeXml(cleanText), {
                rate: edgeRate,
                pitch: edgePitch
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
            timer = setTimeout(() => reject(new Error('Edge TTS timeout.')), timeoutMs);
        });

        return await Promise.race([run(), timeoutPromise]);
    } finally {
        if (timer) clearTimeout(timer);
        try {
            tts.close();
        } catch {}
    }
}

async function synthesizeEdgeFemaleMp3(cleanText, voice = getTtsVoice(), { emotion = 'neutral', voiceProfile = 'stevia' } = {}) {
    let lastErr = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
        try {
            return await synthesizeEdgeFemaleMp3Once(cleanText, voice, { emotion, voiceProfile });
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

const TTS_CACHE_DIR = path.resolve('./database/tts_cache');
const TTS_CACHE_MAX_SEC = Math.max(1, Number(process.env.TTS_CACHE_MAX_SEC || 60));
const TTS_CACHE_MAX_FILES = Math.max(20, Number(process.env.TTS_CACHE_MAX_FILES || 1000));

async function probeAudioDurationSec(filePath) {
    try {
        const { stdout } = await execFileAsync('ffprobe', [
            '-v', 'error',
            '-show_entries', 'format=duration',
            '-of', 'default=noprint_wrappers=1:nokey=1',
            filePath
        ], { timeout: 5_000 });
        const sec = Number.parseFloat(String(stdout || '').trim());
        return Number.isFinite(sec) && sec > 0 ? sec : 0;
    } catch {
        return 0;
    }
}

export function getExpectedPrimaryEngine() {
    const preferred = getPreferredTtsEngine();
    if (preferred === 'f5') return 'f5-tts-indo';
    if (preferred === 'elevenlabs' && process.env.ELEVENLABS_API_KEY) return 'elevenlabs';
    if (preferred === 'edge') return 'edge-tts';
    if (preferred === 'auto' && isF5TtsReady()) return 'f5-tts-indo';
    const supertonicEnabled = String(process.env.SUPERTONIC_ENABLED ?? 'true').toLowerCase() !== 'false';
    if (preferred !== 'edge' && supertonicEnabled && findSupertonicModelDir()) return 'supertonic-3';
    if (preferred !== 'edge' && process.env.ELEVENLABS_API_KEY) return 'elevenlabs';
    return 'edge-tts';
}

function canRunBackgroundPoolWarmup() {
    const preferred = getPreferredTtsEngine();
    const expectedEngine = getExpectedPrimaryEngine();
    if (preferred === 'edge') return true;
    if (preferred === 'f5' && !isF5TtsReady()) return false;
    return expectedEngine === 'f5-tts-indo' || expectedEngine === 'supertonic-3' || (preferred === 'elevenlabs' && expectedEngine === 'elevenlabs');
}

function buildTtsCacheHash(cleanText, { voice, sid, speed, lang, emotion = 'neutral', cfgStrength = null, voiceProfile = 'stevia' }) {
    const safeProfile = normalizeVoiceProfile(voiceProfile);
    const preferred = getPreferredTtsEngine();
    const expectedEngine = getExpectedPrimaryEngine();
    const refAudio = findF5TtsRefAudio();
    let refSig = '';
    if (safeProfile === 'male') {
        const useSid = sid !== null && sid !== undefined ? Math.max(0, Math.min(9, Number(sid))) : DEFAULT_MALE_SUPERTONIC_SID;
        refSig = `male:${useSid}:${voice || DEFAULT_MALE_VOICE}`;
    } else if (expectedEngine === 'f5-tts-indo' && refAudio && fsSync.existsSync(refAudio)) {
        try {
            const st = fsSync.statSync(refAudio);
            const nfe = Number(process.env.F5TTS_NFE_STEP || DEFAULT_F5TTS_NFE_STEP);
            const cfg = cfgStrength !== null && cfgStrength !== undefined
                ? Number(cfgStrength)
                : Number(process.env.F5TTS_CFG_STRENGTH || DEFAULT_F5TTS_CFG_STRENGTH);
            refSig = `f5:${path.basename(refAudio)}:${st.size}:${Math.round(st.mtimeMs)}:nfe=${nfe}:cfg=${cfg}`;
        } catch {}
    } else if (expectedEngine === 'supertonic-3') {
        const useSid = sid !== null && sid !== undefined ? Math.max(0, Math.min(9, Number(sid))) : getDefaultSupertonicSid();
        refSig = `st:${useSid}:${lang || process.env.SUPERTONIC_LANG || DEFAULT_SUPERTONIC_LANG}`;
    } else {
        refSig = `${preferred}:${expectedEngine}:${voice}:${process.env.TTS_RATE || '+8%'}:${process.env.TTS_PITCH || '+4Hz'}`;
    }
    const defaultSpd = (safeProfile !== 'male' && expectedEngine === 'f5-tts-indo') ? DEFAULT_F5TTS_SPEED : 1.0;
    const useSpeed = speed !== null && speed !== undefined ? Number(speed).toFixed(2) : defaultSpd.toFixed(2);
    const emoTag = emotion && emotion !== 'neutral' ? `|emo=${emotion}` : '';
    const normalizedText = String(cleanText || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const cacheVer = emotion === 'singing' ? 'v5' : 'v3';
    return crypto
        .createHash('sha256')
        .update(`${cacheVer}|${refSig}|spd=${useSpeed}${emoTag}|${normalizedText}`)
        .digest('hex')
        .slice(0, 24);
}

async function pruneTtsCacheIfNeeded() {
    try {
        const entries = await fs.readdir(TTS_CACHE_DIR);
        const oggFiles = entries.filter(f => f.endsWith('.ogg'));
        if (oggFiles.length <= TTS_CACHE_MAX_FILES) return;
        const stats = await Promise.all(
            oggFiles.map(async (name) => {
                const p = path.join(TTS_CACHE_DIR, name);
                try {
                    const st = await fs.stat(p);
                    return { path: p, mtimeMs: st.mtimeMs };
                } catch {
                    return null;
                }
            })
        );
        const valid = stats.filter(Boolean).sort((a, b) => a.mtimeMs - b.mtimeMs);
        const removeCount = valid.length - TTS_CACHE_MAX_FILES;
        for (let i = 0; i < removeCount; i++) {
            await fs.unlink(valid[i].path).catch(() => {});
        }
    } catch {}
}

const CLEAN_BASE_FILTER = 'highpass=f=80,lowpass=f=11000,afftdn=nf=-25';
const ANGRY_AUDIO_FILTER = `${CLEAN_BASE_FILTER},volume=1.04,alimiter=limit=0.92`;
const SLEEPY_AUDIO_FILTER = 'highpass=f=70,lowpass=f=7500,afftdn=nf=-25,volume=0.95,alimiter=limit=0.92';
const EXCITED_AUDIO_FILTER = `${CLEAN_BASE_FILTER},volume=1.04,alimiter=limit=0.92`;
const PLAYFUL_AUDIO_FILTER = `${CLEAN_BASE_FILTER},volume=1.01,alimiter=limit=0.92`;
const SINGING_AUDIO_FILTER = `${CLEAN_BASE_FILTER},volume=1.01,alimiter=limit=0.92`;

export const VOICE_EMOTION_PROFILES = {
    neutral: { label: 'Natural', speedFactor: 1.0, cfgStrength: null, filter: `${CLEAN_BASE_FILTER},alimiter=limit=0.92` },
    angry: { label: 'Marah', speedFactor: 1.10, cfgStrength: 2.10, filter: ANGRY_AUDIO_FILTER },
    sleepy: { label: 'Ngantuk', speedFactor: 0.87, cfgStrength: 1.75, filter: SLEEPY_AUDIO_FILTER },
    excited: { label: 'Semangat', speedFactor: 1.09, cfgStrength: 2.08, filter: EXCITED_AUDIO_FILTER },
    playful: { label: 'Manja', speedFactor: 0.94, cfgStrength: 2.02, filter: PLAYFUL_AUDIO_FILTER },
    singing: { label: 'Bernyanyi', speedFactor: 0.90, cfgStrength: 2.04, filter: SINGING_AUDIO_FILTER }
};

export function normalizeVoiceEmotion(emotion = 'neutral') {
    const e = String(emotion || 'neutral').trim().toLowerCase();
    return VOICE_EMOTION_PROFILES[e] ? e : 'neutral';
}

export function detectVoiceEmotionProfile({
    prompt = '',
    replyText = '',
    mood = 'santai',
    wibHour = null,
    baseSpeed = null
} = {}) {
    const hour = Number.isInteger(wibHour)
        ? ((wibHour % 24) + 24) % 24
        : new Date(Date.now() + 7 * 3_600_000).getUTCHours();
    const combined = `${String(prompt || '')} ${String(replyText || '')}`.toLowerCase();
    const isLateNight = hour >= 23 || hour < 5;

    let emotion = 'neutral';
    if (/\b(?:manja+|gemes+|gemas+|imu+t|cantik|manis\s+banget|kangen|sayang|cie+|gombal|peluk|ngambek|malu\s+tau|apaan\s+sih|dasar\s+(?:kamu|deh)|hihi+|awas\s+ya)\b/i.test(combined)) {
        emotion = 'playful';
    } else if (
        /\b(?:yeay+|yay+|selamat|berhasil|sukses|lulus|menang|juara|diterima|gajian|keren\s+banget|mantap\s+banget|hebat\s+banget|makasih\s+banyak|asyik+|asik+|alhamdulillah|ikut\s+seneng|semangat\s+banget|gas\s+terus|kabar\s+bagus)\b/i.test(combined)
        || (mood === 'ceria' && !isLateNight)
    ) {
        emotion = 'excited';
    } else if (
        isLateNight
        || /\b(?:ngantuk|mengantuk|tidur|bobok|begadang|larut\s+malam|dini\s+hari|lemes\s+banget|hoam+|udah\s+malem\s+banget|susah\s+tidur)\b/i.test(combined)
    ) {
        emotion = 'sleepy';
    }

    const profile = VOICE_EMOTION_PROFILES[emotion] || VOICE_EMOTION_PROFILES.neutral;
    const refSpeed = (baseSpeed !== null && baseSpeed !== undefined && Number.isFinite(Number(baseSpeed)))
        ? Number(baseSpeed)
        : 1.0;
    const effectiveSpeed = emotion === 'neutral' && (baseSpeed === null || baseSpeed === undefined)
        ? null
        : Number(Math.max(0.78, Math.min(1.28, refSpeed * profile.speedFactor)).toFixed(2));

    return {
        emotion,
        label: profile.label,
        speed: effectiveSpeed,
        cfgStrength: profile.cfgStrength
    };
}

function getEmotionAudioFilter(emotion = 'neutral') {
    const safe = normalizeVoiceEmotion(emotion);
    return VOICE_EMOTION_PROFILES[safe]?.filter || '';
}

export function computeWaveformFromPcm16(pcmBuf, bars = 64) {
    try {
        const sampleCount = Math.floor(pcmBuf.length / 2);
        if (sampleCount < bars) return undefined;
        const blockSize = Math.floor(sampleCount / bars);
        const peaks = [];
        let maxPeak = 0;
        for (let i = 0; i < bars; i++) {
            const startSample = i * blockSize;
            const endSample = i === bars - 1 ? sampleCount : startSample + blockSize;
            let sum = 0;
            let count = 0;
            const stride = Math.max(1, Math.floor((endSample - startSample) / 512));
            for (let s = startSample; s < endSample; s += stride) {
                sum += Math.abs(pcmBuf.readInt16LE(s * 2));
                count += 1;
            }
            const avg = count ? sum / count : 0;
            peaks.push(avg);
            if (avg > maxPeak) maxPeak = avg;
        }
        if (maxPeak <= 0) return undefined;
        return new Uint8Array(peaks.map(v => Math.max(6, Math.min(100, Math.round((v / maxPeak) * 100)))));
    } catch {
        return undefined;
    }
}

export async function decodeToPcm48kMono(inputPath) {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const pcmPath = path.join(os.tmpdir(), `stevia_pcm_${id}.s16le`);
    try {
        await execFileAsync('ffmpeg', [
            '-y', '-i', inputPath,
            '-vn', '-ac', '1', '-ar', '48000',
            '-f', 's16le', '-acodec', 'pcm_s16le',
            pcmPath
        ], { timeout: 60_000 });
        return await fs.readFile(pcmPath);
    } finally {
        await fs.unlink(pcmPath).catch(() => {});
    }
}

export async function encodePcm48kToOggOpus(pcmPath, oggPath, audioFilter = '', options = {}) {
    const rawApp = String(options?.application || 'voip').trim().toLowerCase();
    const application = ['audio', 'voip', 'lowdelay'].includes(rawApp) ? rawApp : 'voip';
    const rawBitrate = String(options?.bitrate || (application === 'audio' ? '80k' : '48k')).trim();
    const bitrate = /^\d+k$/i.test(rawBitrate) ? rawBitrate : (application === 'audio' ? '80k' : '48k');
    const args = ['-y', '-f', 's16le', '-ar', '48000', '-ac', '1', '-i', pcmPath];
    if (audioFilter) {
        args.push('-af', audioFilter);
    }
    args.push(
        '-vn',
        '-ac', '1',
        '-ar', '48000',
        '-c:a', 'libopus',
        '-application', application,
        '-b:a', bitrate,
        '-vbr', 'on',
        '-compression_level', '10',
        '-frame_duration', '20',
        '-f', 'ogg',
        oggPath
    );
    await execFileAsync('ffmpeg', args, { timeout: 120_000 });
    const oggBuffer = await fs.readFile(oggPath);
    const durationSec = await probeAudioDurationSec(oggPath);
    return { buffer: oggBuffer, durationSec };
}

async function convertAudioToOggOpus(inputBuffer, ext = 'mp3', { emotion = 'neutral' } = {}) {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const inPath = path.join(os.tmpdir(), `stevia_tts_${id}.${ext}`);
    const pcmPath = path.join(os.tmpdir(), `stevia_tts_${id}.s16le`);
    const oggPath = path.join(os.tmpdir(), `stevia_tts_${id}.ogg`);
    const audioFilter = getEmotionAudioFilter(emotion);
    const opusOpts = emotion === 'singing'
        ? { application: 'audio', bitrate: '80k' }
        : { application: 'voip', bitrate: '48k' };

    try {
        await fs.writeFile(inPath, inputBuffer);
        const pcmBuf = await decodeToPcm48kMono(inPath);
        if (!pcmBuf.length) throw new Error('Hasil decode audio PCM kosong.');
        await fs.writeFile(pcmPath, pcmBuf);

        let result = null;
        try {
            result = await encodePcm48kToOggOpus(pcmPath, oggPath, audioFilter, opusOpts);
        } catch {}

        if (!result || result.buffer.length < 600 || result.durationSec < 0.25) {
            result = await encodePcm48kToOggOpus(pcmPath, oggPath, '', opusOpts);
        }
        if (!result.buffer.length) throw new Error('Hasil konversi OGG/Opus kosong.');

        const waveform = computeWaveformFromPcm16(pcmBuf, 64);
        return { buffer: result.buffer, durationSec: result.durationSec, waveform };
    } finally {
        await fs.unlink(inPath).catch(() => {});
        await fs.unlink(pcmPath).catch(() => {});
        await fs.unlink(oggPath).catch(() => {});
    }
}

async function mergeAudioChunksToOggOpus(buffers = [], ext = 'wav', { pauseMs = 0, emotion = 'neutral' } = {}) {
    if (!buffers.length) throw new Error('Buffer audio kosong.');
    if (buffers.length === 1) return convertAudioToOggOpus(buffers[0], ext, { emotion });

    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const partPaths = [];
    const pcmPath = path.join(os.tmpdir(), `stevia_merged_${id}.s16le`);
    const oggPath = path.join(os.tmpdir(), `stevia_tts_${id}.ogg`);
    const audioFilter = getEmotionAudioFilter(emotion);
    const opusOpts = emotion === 'singing'
        ? { application: 'audio', bitrate: '80k' }
        : { application: 'voip', bitrate: '48k' };

    try {
        const safePauseSec = Math.max(0, Math.min(1.5, Number(pauseMs || 0) / 1000));
        const silenceSamples = Math.round(48000 * safePauseSec);
        const silenceBuf = silenceSamples > 0 ? Buffer.alloc(silenceSamples * 2) : null;

        const pcmParts = [];
        for (let i = 0; i < buffers.length; i++) {
            const p = path.join(os.tmpdir(), `stevia_part_${id}_${i}.${ext}`);
            await fs.writeFile(p, buffers[i]);
            partPaths.push(p);
            const pcmChunk = await decodeToPcm48kMono(p);
            if (!pcmChunk.length) continue;
            if (pcmParts.length && silenceBuf) {
                pcmParts.push(silenceBuf);
            }
            pcmParts.push(pcmChunk);
        }

        const mergedPcm = Buffer.concat(pcmParts);
        if (!mergedPcm.length) throw new Error('Hasil penggabungan audio PCM kosong.');
        await fs.writeFile(pcmPath, mergedPcm);

        let result = null;
        try {
            result = await encodePcm48kToOggOpus(pcmPath, oggPath, audioFilter, opusOpts);
        } catch {}

        if (!result || result.buffer.length < 1000 || result.durationSec < 0.35) {
            result = await encodePcm48kToOggOpus(pcmPath, oggPath, '', opusOpts);
        }
        if (!result.buffer.length) throw new Error('Hasil penggabungan OGG/Opus kosong.');

        const waveform = computeWaveformFromPcm16(mergedPcm, 64);
        return { buffer: result.buffer, durationSec: result.durationSec, waveform };
    } finally {
        await Promise.all(partPaths.map(p => fs.unlink(p).catch(() => {})));
        await fs.unlink(pcmPath).catch(() => {});
        await fs.unlink(oggPath).catch(() => {});
    }
}

async function encodePcm48kToMp3(pcmPath, mp3Path, audioFilter = '', bitrate = '128k') {
    const args = ['-y', '-f', 's16le', '-ar', '48000', '-ac', '1', '-i', pcmPath];
    if (audioFilter) {
        args.push('-af', audioFilter);
    }
    args.push(
        '-vn',
        '-ac', '1',
        '-ar', '48000',
        '-codec:a', 'libmp3lame',
        '-b:a', bitrate,
        mp3Path
    );
    await execFileAsync('ffmpeg', args, { timeout: 120_000 });
    return await fs.readFile(mp3Path);
}

async function mergeAudioChunksToMp3(buffers = [], ext = 'wav', { pauseMs = 0, emotion = 'neutral', bitrate = '128k' } = {}) {
    if (!buffers.length) throw new Error('Buffer audio kosong.');

    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const partPaths = [];
    const pcmPath = path.join(os.tmpdir(), `stevia_mp3_merged_${id}.s16le`);
    const mp3Path = path.join(os.tmpdir(), `stevia_mp3_${id}.mp3`);
    const audioFilter = getEmotionAudioFilter(emotion);

    try {
        const safePauseSec = Math.max(0, Math.min(1.5, Number(pauseMs || 0) / 1000));
        const silenceSamples = Math.round(48000 * safePauseSec);
        const silenceBuf = silenceSamples > 0 ? Buffer.alloc(silenceSamples * 2) : null;

        const pcmParts = [];
        for (let i = 0; i < buffers.length; i++) {
            const p = path.join(os.tmpdir(), `stevia_mp3_part_${id}_${i}.${ext}`);
            await fs.writeFile(p, buffers[i]);
            partPaths.push(p);
            const pcmChunk = await decodeToPcm48kMono(p);
            if (!pcmChunk.length) continue;
            if (pcmParts.length && silenceBuf) {
                pcmParts.push(silenceBuf);
            }
            pcmParts.push(pcmChunk);
        }

        const mergedPcm = Buffer.concat(pcmParts);
        if (!mergedPcm.length) throw new Error('Hasil penggabungan audio PCM MP3 kosong.');
        await fs.writeFile(pcmPath, mergedPcm);

        let mp3Buf = null;
        try {
            mp3Buf = await encodePcm48kToMp3(pcmPath, mp3Path, audioFilter, bitrate);
        } catch {}

        if (!mp3Buf || mp3Buf.length < 1000) {
            mp3Buf = await encodePcm48kToMp3(pcmPath, mp3Path, '', bitrate);
        }
        if (!mp3Buf || !mp3Buf.length) throw new Error('Hasil konversi MP3 kosong.');
        return mp3Buf;
    } finally {
        await Promise.all(partPaths.map(p => fs.unlink(p).catch(() => {})));
        await fs.unlink(pcmPath).catch(() => {});
        await fs.unlink(mp3Path).catch(() => {});
    }
}

export async function synthesizeVoiceNoteOpus(text, {
    voice = null,
    voiceProfile = 'stevia',
    sid = null,
    speed = null,
    lang = null,
    emotion = 'neutral',
    cfgStrength = null,
    maxChars = DEFAULT_MAX_CHARS,
    pauseMs = 0,
    isLongForm = false,
    skipCache = false,
    priority = 'high'
} = {}) {
    const cleanText = cleanTextForSpeech(text, maxChars);
    if (!cleanText) throw new Error('Teks kosong setelah dibersihkan untuk TTS.');

    const safeProfile = normalizeVoiceProfile(voiceProfile);
    const isMaleProfile = safeProfile === 'male';
    const resolvedVoice = voice || (isMaleProfile ? DEFAULT_MALE_VOICE : getTtsVoice());
    const resolvedSid = (sid !== null && sid !== undefined)
        ? Math.max(0, Math.min(9, Number(sid)))
        : (isMaleProfile ? DEFAULT_MALE_SUPERTONIC_SID : null);

    const safeEmotion = normalizeVoiceEmotion(emotion);
    const emoProfile = VOICE_EMOTION_PROFILES[safeEmotion];
    const effectiveCfg = (cfgStrength !== null && cfgStrength !== undefined) ? cfgStrength : emoProfile.cfgStrength;
    const effectiveSpeed = (speed !== null && speed !== undefined)
        ? speed
        : (safeEmotion !== 'neutral' ? Number((DEFAULT_F5TTS_SPEED * emoProfile.speedFactor).toFixed(2)) : null);

    const cacheMaxChars = safeEmotion === 'singing' ? 920 : 280;
    const cacheEligible = !skipCache && !isLongForm && cleanText.length <= cacheMaxChars;
    const cacheHash = cacheEligible ? buildTtsCacheHash(cleanText, { voice: resolvedVoice, sid: resolvedSid, speed: effectiveSpeed, lang, emotion: safeEmotion, cfgStrength: effectiveCfg, voiceProfile: safeProfile }) : '';
    const cachePath = cacheHash ? path.join(TTS_CACHE_DIR, `${cacheHash}.ogg`) : '';

    if (cachePath && fsSync.existsSync(cachePath)) {
        try {
            const cachedBuf = await fs.readFile(cachePath);
            const minCacheBytes = safeEmotion === 'singing' ? 4000 : 1200;
            if (cachedBuf.length >= minCacheBytes) {
                const now = new Date();
                fs.utimes(cachePath, now, now).catch(() => {});
                const preview = cleanText.length > 140 ? `${cleanText.slice(0, 140)}...` : cleanText;
                console.log(`🎙️ Bot TTS [cache-hit · ${cacheHash}.ogg] "${preview}" (${cachedBuf.length} bytes)`);
                return {
                    buffer: cachedBuf,
                    mimetype: 'audio/ogg; codecs=opus',
                    engine: 'cache',
                    voice: `${cacheHash}.ogg`,
                    spokenText: cleanText,
                    fromCache: true
                };
            }
        } catch {}
    }

    let audioBuffers = null;
    let inputExt = 'mp3';
    let engine = '';
    let usedVoice = '';

    const preferred = getPreferredTtsEngine();
    const strictF5Only = !isMaleProfile && preferred === 'f5';
    const allowF5Long = strictF5Only || String(process.env.F5TTS_ALLOW_LONGFORM || '').toLowerCase() === 'true';
    const shouldTryF5 = !isMaleProfile && (preferred === 'auto' || strictF5Only) && (!isLongForm || allowF5Long) && isF5TtsReady();

    if (strictF5Only && !isF5TtsReady()) {
        throw new Error('TTS_ENGINE=f5 aktif, tetapi model/ref.wav/venv F5-TTS belum siap.');
    }

    // Optional explicit ElevenLabs first if requested (only for Stevia default female voice)
    if (!isMaleProfile && preferred === 'elevenlabs' && process.env.ELEVENLABS_API_KEY) {
        try {
            const buf = await synthesizeElevenLabsMp3(cleanText, { emotion: safeEmotion });
            audioBuffers = [buf];
            inputExt = 'mp3';
            engine = 'elevenlabs';
            usedVoice = process.env.ELEVENLABS_VOICE_ID || 'rachel';
        } catch (elErr) {
            console.warn('⚠️ ElevenLabs gagal, lanjut ke cadangan TTS:', elErr.message);
        }
    }

    // 1. Primary (for short chat/VN, or all VNs if TTS_ENGINE=f5): F5-TTS Indonesia voice cloning (Stevia female only)
    if (!audioBuffers && shouldTryF5) {
        const f5ModelDir = findF5TtsModelDir();
        const f5Python = findF5TtsPython();
        const refAudio = findF5TtsRefAudio(f5ModelDir);
        const refText = findF5TtsRefText(f5ModelDir, refAudio);
        try {
            audioBuffers = await synthesizeF5TtsWavChunks(cleanText, {
                modelDir: f5ModelDir,
                pythonBin: f5Python,
                refAudio,
                refText,
                speed: effectiveSpeed,
                cfgStrength: effectiveCfg,
                priority
            });
            inputExt = 'wav';
            engine = 'f5-tts-indo';
            usedVoice = path.basename(refAudio);
        } catch (f5Err) {
            if (strictF5Only) {
                throw new Error(`F5-TTS Indo gagal (mode wajib F5 aktif): ${f5Err.message}`);
            }
            console.warn('⚠️ F5-TTS Indo gagal, lanjut ke cadangan TTS:', f5Err.message);
        }
    }

    // 2. Supertonic 3 (sherpa-onnx Next-gen Kaldi — supports both Stevia F1-F5 and Male M1-M5 speakers!)
    const supertonicEnabled = String(process.env.SUPERTONIC_ENABLED ?? 'true').toLowerCase() !== 'false';
    const allowSupertonicForRequest = safeEmotion !== 'singing';
    const modelDir = !strictF5Only && supertonicEnabled && allowSupertonicForRequest ? findSupertonicModelDir() : '';
    if (!audioBuffers && !strictF5Only && allowSupertonicForRequest && (isMaleProfile || preferred !== 'edge') && modelDir) {
        const useSid = resolvedSid !== null ? resolvedSid : getDefaultSupertonicSid();
        const useSpeed = effectiveSpeed !== null && effectiveSpeed !== undefined ? Math.max(0.5, Math.min(2.0, Number(effectiveSpeed))) : getDefaultSupertonicSpeed();
        const useLang = String(lang || process.env.SUPERTONIC_LANG || DEFAULT_SUPERTONIC_LANG).trim() || DEFAULT_SUPERTONIC_LANG;
        try {
            audioBuffers = await synthesizeSupertonicWavChunks(cleanText, {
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

    // 3. Optional ElevenLabs (if ELEVENLABS_API_KEY configured, Stevia default only)
    if (!audioBuffers && !isMaleProfile && !strictF5Only && preferred !== 'edge' && process.env.ELEVENLABS_API_KEY) {
        try {
            const buf = await synthesizeElevenLabsMp3(cleanText, { emotion: safeEmotion });
            audioBuffers = [buf];
            inputExt = 'mp3';
            engine = 'elevenlabs';
            usedVoice = process.env.ELEVENLABS_VOICE_ID || 'rachel';
        } catch (elErr) {
            console.warn('⚠️ ElevenLabs gagal, lanjut ke Edge Neural TTS:', elErr.message);
        }
    }

    // 4. Free natural Indonesian neural voice (Edge TTS: id-ID-GadisNeural / id-ID-ArdiNeural)
    if (!audioBuffers && !strictF5Only) {
        try {
            const chunks = splitTextIntoChunks(cleanText, 900);
            const parts = [];
            for (const part of chunks) {
                parts.push(await synthesizeEdgeFemaleMp3(part, resolvedVoice, { emotion: safeEmotion, voiceProfile: safeProfile }));
            }
            audioBuffers = parts;
            inputExt = 'mp3';
            engine = 'edge-tts';
            usedVoice = resolvedVoice;
        } catch (edgeErr) {
            console.warn('⚠️ Edge Neural TTS gagal (fallback ke Google TTS):', edgeErr.message);
            inputExt = 'mp3';
            engine = 'google-tts';
            usedVoice = 'id-google-female';
            audioBuffers = [await synthesizeGoogleFemaleMp3(cleanText)];
        }
    }

    if (!audioBuffers || !audioBuffers.length) {
        throw new Error('Tidak ada audio TTS yang berhasil dibuat.');
    }

    const { buffer, durationSec, waveform } = await mergeAudioChunksToOggOpus(audioBuffers, inputExt, { pauseMs, emotion: safeEmotion });
    const expectedEngine = getExpectedPrimaryEngine();
    const matchesPrimaryEngine = isMaleProfile ? (engine === 'edge-tts' || engine === 'supertonic-3') : engine === expectedEngine;
    const minCacheSec = safeEmotion === 'singing' ? 2.0 : 0.3;
    let cacheNote = '';
    if (cachePath && durationSec > 0) {
        if (!matchesPrimaryEngine) {
            cacheNote = ` · fallback (${engine}), tidak menimpa cache ${expectedEngine}`;
        } else if (durationSec < minCacheSec) {
            cacheNote = ` · ${durationSec.toFixed(1)}s (<${minCacheSec}s, tidak disimpan)`;
        } else if (durationSec <= TTS_CACHE_MAX_SEC) {
            try {
                await fs.mkdir(TTS_CACHE_DIR, { recursive: true });
                await fs.writeFile(cachePath, buffer);
                cacheNote = ` · ${durationSec.toFixed(1)}s (disimpan)`;
                pruneTtsCacheIfNeeded().catch(() => {});
            } catch {}
        } else {
            cacheNote = ` · ${durationSec.toFixed(1)}s (>${TTS_CACHE_MAX_SEC}s, tidak disimpan)`;
        }
    } else if (durationSec > 0) {
        cacheNote = ` · ${durationSec.toFixed(1)}s`;
    }

    const preview = cleanText.length > 140 ? `${cleanText.slice(0, 140)}...` : cleanText;
    const emoLog = safeEmotion !== 'neutral' ? ` · emo=${safeEmotion}` : '';
    console.log(`🎙️ Stevia TTS [${engine} · ${usedVoice} · ${audioBuffers.length} chunk${pauseMs ? ` · jeda ${pauseMs}ms` : ''}${emoLog}${cacheNote}] "${preview}" (${buffer.length} bytes)`);
    return {
        buffer,
        mimetype: 'audio/ogg; codecs=opus',
        engine,
        voice: usedVoice,
        durationSec,
        waveform,
        spokenText: cleanText,
        fromCache: false
    };
}

const BG_TTS_MAX_QUEUE = 8;
const MAX_CONTEXT_VN_VARIANTS = 5;
const TTS_CONTEXT_POOL_PATH = path.resolve('./database/tts_context_pools.json');
const bgTtsQueue = [];
const bgTtsPendingHashes = new Set();
const recentContextHashMap = new Map();
const recentContextTextMap = new Map();
let bgTtsRunning = false;
let contextPoolCache = null;

export function normalizeTtsContextKey(raw = '') {
    return String(raw || '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}:\s_-]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
}

function loadContextPools() {
    if (contextPoolCache) return contextPoolCache;
    try {
        if (fsSync.existsSync(TTS_CONTEXT_POOL_PATH)) {
            const parsed = JSON.parse(fsSync.readFileSync(TTS_CONTEXT_POOL_PATH, 'utf8'));
            contextPoolCache = parsed && typeof parsed === 'object' ? parsed : {};
            return contextPoolCache;
        }
    } catch {}
    contextPoolCache = {};
    return contextPoolCache;
}

function saveContextPools(pools) {
    try {
        fsSync.mkdirSync(path.dirname(TTS_CONTEXT_POOL_PATH), { recursive: true });
        fsSync.writeFileSync(TTS_CONTEXT_POOL_PATH, JSON.stringify(pools, null, 2), 'utf8');
    } catch {}
}

function normalizePoolRecord(rawEntry) {
    if (Array.isArray(rawEntry)) {
        return { vn: rawEntry, text: [] };
    }
    if (rawEntry && typeof rawEntry === 'object') {
        return {
            vn: Array.isArray(rawEntry.vn) ? rawEntry.vn : [],
            text: Array.isArray(rawEntry.text) ? rawEntry.text : []
        };
    }
    return { vn: [], text: [] };
}

function getValidContextPoolEntries(contextKey = '', maxVariants = MAX_CONTEXT_VN_VARIANTS) {
    const key = normalizeTtsContextKey(contextKey);
    if (!key) return [];
    const cap = Math.max(1, Math.min(8, Number(maxVariants) || MAX_CONTEXT_VN_VARIANTS));
    const pools = loadContextPools();
    const record = normalizePoolRecord(pools[key]);
    const valid = record.vn.filter(entry => {
        if (!entry?.hash) return false;
        const p = path.join(TTS_CACHE_DIR, `${entry.hash}.ogg`);
        try {
            return fsSync.existsSync(p) && fsSync.statSync(p).size >= 1200;
        } catch {
            return false;
        }
    });
    if (Array.isArray(pools[key]) || valid.length !== record.vn.length) {
        const nextRecord = { vn: valid.slice(0, cap), text: record.text };
        if (nextRecord.vn.length || nextRecord.text.length) pools[key] = nextRecord;
        else delete pools[key];
        saveContextPools(pools);
    }
    return valid.slice(0, cap);
}

function registerContextPoolEntry(contextKey = '', hash = '', text = '', maxVariants = MAX_CONTEXT_VN_VARIANTS) {
    const key = normalizeTtsContextKey(contextKey);
    if (!key || !hash) return;
    const cap = Math.max(1, Math.min(8, Number(maxVariants) || MAX_CONTEXT_VN_VARIANTS));
    const pools = loadContextPools();
    const record = normalizePoolRecord(pools[key]);
    const valid = getValidContextPoolEntries(key, cap);
    if (valid.some(e => e.hash === hash)) return;
    if (valid.length >= cap) return;
    valid.push({ hash, text: String(text || '').slice(0, 280) });
    pools[key] = { vn: valid.slice(0, cap), text: record.text };
    saveContextPools(pools);
}

export function registerContextTextReply(contextKey = '', replyText = '', maxVariants = MAX_CONTEXT_VN_VARIANTS) {
    const key = normalizeTtsContextKey(contextKey);
    const clean = String(replyText || '').trim().slice(0, 400);
    if (!key || !clean) return false;
    const cap = Math.max(1, Math.min(8, Number(maxVariants) || MAX_CONTEXT_VN_VARIANTS));
    const pools = loadContextPools();
    const record = normalizePoolRecord(pools[key]);
    const normNew = clean.toLowerCase().replace(/\s+/g, ' ');
    if (record.text.some(t => String(t || '').toLowerCase().replace(/\s+/g, ' ') === normNew)) {
        return false;
    }
    if (record.text.length >= cap) return false;
    record.text.push(clean);
    pools[key] = { vn: record.vn, text: record.text.slice(0, cap) };
    saveContextPools(pools);
    return true;
}

export function pickCachedContextTextReply(contextKey = '', chatId = 'global', maxVariants = MAX_CONTEXT_VN_VARIANTS) {
    const key = normalizeTtsContextKey(contextKey);
    if (!key) return null;
    const cap = Math.max(1, Math.min(8, Number(maxVariants) || MAX_CONTEXT_VN_VARIANTS));
    const pools = loadContextPools();
    const record = normalizePoolRecord(pools[key]);
    if (record.text.length < cap || !record.text.length) return null;
    const mapKey = `${chatId || 'global'}:${key}`;
    const recent = recentContextTextMap.get(mapKey) || [];
    const candidates = record.text.filter(t => !recent.includes(t));
    const source = candidates.length ? candidates : record.text;
    const chosen = source[Math.floor(Math.random() * source.length)];
    const updated = [...recent, chosen].slice(-Math.min(3, Math.max(1, record.text.length - 1)));
    recentContextTextMap.set(mapKey, updated);
    if (recentContextTextMap.size > 300) {
        const oldest = recentContextTextMap.keys().next().value;
        if (oldest !== undefined) recentContextTextMap.delete(oldest);
    }
    return chosen;
}

export function getCachedContextVn(contextKey = '', chatId = 'global', { minPoolSize = MAX_CONTEXT_VN_VARIANTS, maxVariants = MAX_CONTEXT_VN_VARIANTS } = {}) {
    const entries = getValidContextPoolEntries(contextKey, maxVariants);
    if (entries.length < minPoolSize || !entries.length) return null;
    const key = `${chatId || 'global'}:${normalizeTtsContextKey(contextKey)}`;
    const recent = recentContextHashMap.get(key) || [];
    const candidates = entries.filter(e => !recent.includes(e.hash));
    const source = candidates.length ? candidates : entries;
    const chosen = source[Math.floor(Math.random() * source.length)];
    const updated = [...recent, chosen.hash].slice(-Math.min(3, Math.max(1, entries.length - 1)));
    recentContextHashMap.set(key, updated);
    if (recentContextHashMap.size > 300) {
        const oldest = recentContextHashMap.keys().next().value;
        if (oldest !== undefined) recentContextHashMap.delete(oldest);
    }
    try {
        const p = path.join(TTS_CACHE_DIR, `${chosen.hash}.ogg`);
        const buffer = fsSync.readFileSync(p);
        if (buffer.length < 1200) return null;
        return { buffer, mimetype: 'audio/ogg; codecs=opus', text: chosen.text, hash: chosen.hash, poolSize: entries.length };
    } catch {
        return null;
    }
}

export function isVoiceNoteCached(text, {
    voice = null,
    voiceProfile = 'stevia',
    sid = null,
    speed = null,
    lang = null,
    maxChars = DEFAULT_MAX_CHARS,
    isLongForm = false
} = {}) {
    if (isLongForm) return false;
    const cleanText = cleanTextForSpeech(text, maxChars);
    if (!cleanText || cleanText.length > 280) return false;
    try {
        const safeProfile = normalizeVoiceProfile(voiceProfile);
        const resolvedVoice = voice || (safeProfile === 'male' ? DEFAULT_MALE_VOICE : getTtsVoice());
        const resolvedSid = (sid !== null && sid !== undefined) ? sid : (safeProfile === 'male' ? DEFAULT_MALE_SUPERTONIC_SID : null);
        const cacheHash = buildTtsCacheHash(cleanText, { voice: resolvedVoice, sid: resolvedSid, speed, lang, voiceProfile: safeProfile });
        const cachePath = path.join(TTS_CACHE_DIR, `${cacheHash}.ogg`);
        if (!fsSync.existsSync(cachePath)) return false;
        return fsSync.statSync(cachePath).size >= 1200;
    } catch {
        return false;
    }
}

export function queueBackgroundVoiceNote(text, {
    voice = null,
    voiceProfile = 'stevia',
    sid = null,
    speed = null,
    lang = null,
    maxChars = DEFAULT_MAX_CHARS,
    isLongForm = false,
    contextKey = '',
    maxContextVariants = MAX_CONTEXT_VN_VARIANTS
} = {}) {
    if (isLongForm) return false;
    const cleanText = cleanTextForSpeech(text, maxChars);
    if (!cleanText || cleanText.length > 280) return false;

    const safeProfile = normalizeVoiceProfile(voiceProfile);
    const resolvedVoice = voice || (safeProfile === 'male' ? DEFAULT_MALE_VOICE : getTtsVoice());
    const resolvedSid = (sid !== null && sid !== undefined) ? sid : (safeProfile === 'male' ? DEFAULT_MALE_SUPERTONIC_SID : null);
    const cap = Math.max(1, Math.min(8, Number(maxContextVariants) || MAX_CONTEXT_VN_VARIANTS));
    const normCtx = normalizeTtsContextKey(contextKey);
    const cacheHash = buildTtsCacheHash(cleanText, { voice: resolvedVoice, sid: resolvedSid, speed, lang, voiceProfile: safeProfile });
    if (bgTtsPendingHashes.has(cacheHash)) return false;
    const cachePath = path.join(TTS_CACHE_DIR, `${cacheHash}.ogg`);
    try {
        if (fsSync.existsSync(cachePath) && fsSync.statSync(cachePath).size >= 1200) {
            if (normCtx) registerContextPoolEntry(normCtx, cacheHash, cleanText, cap);
            return false;
        }
    } catch {}

    if (normCtx) {
        const existingCount = getValidContextPoolEntries(normCtx, cap).length;
        const pendingCount = bgTtsQueue.filter(j => j.contextKey === normCtx).length;
        if (existingCount + pendingCount >= cap) {
            return false;
        }
    }

    if (bgTtsQueue.length >= BG_TTS_MAX_QUEUE) return false;

    bgTtsPendingHashes.add(cacheHash);
    bgTtsQueue.push({ cleanText, cacheHash, voice: resolvedVoice, voiceProfile: safeProfile, sid: resolvedSid, speed, lang, maxChars, contextKey: normCtx, maxContextVariants: cap });

    if (!bgTtsRunning) {
        bgTtsRunning = true;
        setTimeout(async () => {
            try {
                while (bgTtsQueue.length > 0) {
                    while (angryPoolWarmupRunning) {
                        await new Promise(r => setTimeout(r, 1000));
                    }
                    const job = bgTtsQueue.shift();
                    try {
                        if (!isVoiceNoteCached(job.cleanText, { voice: job.voice, voiceProfile: job.voiceProfile, sid: job.sid, speed: job.speed, lang: job.lang, maxChars: job.maxChars })) {
                            const vn = await synthesizeVoiceNoteOpus(job.cleanText, {
                                voice: job.voice,
                                voiceProfile: job.voiceProfile,
                                sid: job.sid,
                                speed: job.speed,
                                lang: job.lang,
                                maxChars: job.maxChars,
                                pauseMs: 0,
                                isLongForm: false,
                                priority: 'high'
                            });
                            const matchesTargetEngine = job.voiceProfile === 'male'
                                ? (vn.engine === 'edge-tts' || vn.engine === 'supertonic-3')
                                : (vn.engine === getExpectedPrimaryEngine());
                            if (job.contextKey && matchesTargetEngine) {
                                registerContextPoolEntry(job.contextKey, job.cacheHash, job.cleanText, job.maxContextVariants);
                            }
                        } else if (job.contextKey) {
                            registerContextPoolEntry(job.contextKey, job.cacheHash, job.cleanText, job.maxContextVariants);
                        }
                    } catch (err) {
                        console.warn(`⚠️ Background VN cache gagal: ${err.message}`);
                    } finally {
                        bgTtsPendingHashes.delete(job.cacheHash);
                    }
                }
            } finally {
                bgTtsRunning = false;
            }
        }, 100).unref?.();
    }

    return true;
}

const MENU_VN_CACHE_PATH = path.resolve('./bot/menu_greeting.ogg');
const MENU_VN_META_PATH = path.resolve('./bot/menu_greeting.json');
const MENU_VN_TEXT = 'Halo! Menunya udah aku kirim di atas ya. Tinggal pilih aja tombol yang kamu butuhin, atau kalau mau ngobrol santai langsung chat aku aja kok.';
const MENU_VN_SPEED = 1.0;
let menuVnGeneratingPromise = null;

function getMenuVnTargetSignature() {
    const preferred = getPreferredTtsEngine();
    const expectedEngine = getExpectedPrimaryEngine();
    const refAudio = findF5TtsRefAudio();
    let refSig = '';
    if (expectedEngine === 'f5-tts-indo' && refAudio && fsSync.existsSync(refAudio)) {
        try {
            const st = fsSync.statSync(refAudio);
            const nfe = Number(process.env.F5TTS_NFE_STEP || DEFAULT_F5TTS_NFE_STEP);
            const cfg = Number(process.env.F5TTS_CFG_STRENGTH || DEFAULT_F5TTS_CFG_STRENGTH);
            refSig = `${path.basename(refAudio)}:${st.size}:${Math.round(st.mtimeMs)}:nfe=${nfe}:cfg=${cfg}`;
        } catch {}
    }
    return `v5|eng=${expectedEngine}|${MENU_VN_TEXT}|spd=${MENU_VN_SPEED}|${preferred}|${refSig}`;
}

export function isMenuGreetingVnCached() {
    try {
        if (!fsSync.existsSync(MENU_VN_CACHE_PATH)) return false;
        if (!fsSync.existsSync(MENU_VN_META_PATH)) return false;
        const st = fsSync.statSync(MENU_VN_CACHE_PATH);
        if (st.size < 1500) return false;
        const meta = JSON.parse(fsSync.readFileSync(MENU_VN_META_PATH, 'utf8'));
        const expectedEngine = getExpectedPrimaryEngine();
        if (!meta?.sig || meta.sig !== getMenuVnTargetSignature()) return false;
        if (meta?.engine && meta.engine !== expectedEngine) return false;
        return true;
    } catch {
        return false;
    }
}

export async function getOrCreateMenuGreetingVn({ priority = 'high', botName = 'Stevia', voiceProfile = 'stevia' } = {}) {
    const safeProfile = normalizeVoiceProfile(voiceProfile);
    const cleanName = String(botName || 'Stevia').trim() || 'Stevia';
    const isCustom = cleanName.toLowerCase() !== 'stevia' || safeProfile !== 'stevia';
    if (isCustom) {
        const customText = `Halo! Ini menu ${cleanName}. Silakan pilih fitur yang mau kamu pakai ya.`;
        const vn = await synthesizeVoiceNoteOpus(customText, {
            voiceProfile: safeProfile,
            maxChars: 240,
            speed: MENU_VN_SPEED,
            pauseMs: 0,
            priority
        });
        return { buffer: vn.buffer, mimetype: vn.mimetype, cached: Boolean(vn.fromCache) };
    }
    if (isMenuGreetingVnCached()) {
        const buffer = await fs.readFile(MENU_VN_CACHE_PATH);
        return { buffer, mimetype: 'audio/ogg; codecs=opus', cached: true };
    }

    if (menuVnGeneratingPromise) return menuVnGeneratingPromise;

    menuVnGeneratingPromise = (async () => {
        const expectedEngine = getExpectedPrimaryEngine();
        const targetSig = getMenuVnTargetSignature();
        const vn = await synthesizeVoiceNoteOpus(MENU_VN_TEXT, {
            maxChars: 240,
            speed: MENU_VN_SPEED,
            pauseMs: 0,
            skipCache: true,
            priority
        });
        if (vn.engine === expectedEngine) {
            await fs.mkdir(path.dirname(MENU_VN_CACHE_PATH), { recursive: true });
            await fs.writeFile(MENU_VN_CACHE_PATH, vn.buffer);
            await fs.writeFile(
                MENU_VN_META_PATH,
                JSON.stringify({ sig: targetSig, text: MENU_VN_TEXT, engine: vn.engine, voice: vn.voice, updatedAt: new Date().toISOString() }, null, 2),
                'utf8'
            ).catch(() => {});
            console.log(`✅ Cache VN .menu tersimpan di ${MENU_VN_CACHE_PATH} (${vn.engine}, ${vn.buffer.length} bytes)`);
        } else {
            console.warn(`⚠️ Cache VN .menu tidak disimpan karena fallback (${vn.engine} ≠ ${expectedEngine})`);
        }
        return { buffer: vn.buffer, mimetype: vn.mimetype, cached: false };
    })();

    try {
        return await menuVnGeneratingPromise;
    } finally {
        menuVnGeneratingPromise = null;
    }
}

const GREETING_VARIANTS = [
    'Hai, iya kenapa nih?',
    'Iyaa, ada apa nih manggil?',
    'Halo, kenapa nih?',
    'Hai, baru megang HP nih. Kenapa?',
    'Iya, mau ngobrol apa nih?',
    'Halo, lagi santai aja nih di kosan. Ada apa?',
    'Hadir, kenapa manggil-manggil?',
    'Hai, gimana nih kabarnya?'
];
const INITIAL_GREETING_WARM_COUNT = 3;
const GREETING_VN_SPEED = 1.0;
const greetingVnGeneratingMap = new Map();
const recentGreetingIdxMap = new Map();
let greetingPoolWarmupRunning = false;

function getGreetingPaths(index = 0) {
    const idx = Math.max(0, Math.min(GREETING_VARIANTS.length - 1, Number(index) || 0));
    const base = idx === 0 ? 'greeting' : `greeting_${idx}`;
    return {
        index: idx,
        text: GREETING_VARIANTS[idx],
        audioPath: path.resolve(`./bot/${base}.ogg`),
        metaPath: path.resolve(`./bot/${base}.json`)
    };
}

function getGreetingVnTargetSignature(index = 0) {
    const { text } = getGreetingPaths(index);
    const preferred = getPreferredTtsEngine();
    const expectedEngine = getExpectedPrimaryEngine();
    const refAudio = findF5TtsRefAudio();
    let refSig = '';
    if (expectedEngine === 'f5-tts-indo' && refAudio && fsSync.existsSync(refAudio)) {
        try {
            const st = fsSync.statSync(refAudio);
            const nfe = Number(process.env.F5TTS_NFE_STEP || DEFAULT_F5TTS_NFE_STEP);
            const cfg = Number(process.env.F5TTS_CFG_STRENGTH || DEFAULT_F5TTS_CFG_STRENGTH);
            refSig = `${path.basename(refAudio)}:${st.size}:${Math.round(st.mtimeMs)}:nfe=${nfe}:cfg=${cfg}`;
        } catch {}
    }
    return `v3|eng=${expectedEngine}|idx=${index}|${text}|spd=${GREETING_VN_SPEED}|${preferred}|${refSig}`;
}

export function getCachedGreetingIndices() {
    const ready = [];
    for (let i = 0; i < GREETING_VARIANTS.length; i++) {
        if (isGreetingVnCached(i)) ready.push(i);
    }
    return ready;
}

export function isGreetingVnCached(index = null) {
    if (index === null || index === undefined) {
        return getCachedGreetingIndices().length > 0;
    }
    try {
        const { audioPath, metaPath } = getGreetingPaths(index);
        if (!fsSync.existsSync(audioPath)) return false;
        if (!fsSync.existsSync(metaPath)) return false;
        const st = fsSync.statSync(audioPath);
        if (st.size < 1500) return false;
        const meta = JSON.parse(fsSync.readFileSync(metaPath, 'utf8'));
        const expectedEngine = getExpectedPrimaryEngine();
        if (!meta?.sig || meta.sig !== getGreetingVnTargetSignature(index)) return false;
        if (meta?.engine && meta.engine !== expectedEngine) return false;
        return true;
    } catch {
        return false;
    }
}

function pickNonRepeatingGreetingIndex(chatId = 'global', pool = []) {
    if (!pool.length) return 0;
    if (pool.length === 1) return pool[0];
    const key = String(chatId || 'global');
    const recent = recentGreetingIdxMap.get(key) || [];
    const maxRemember = Math.min(pool.length - 1, 3);
    const candidates = pool.filter(i => !recent.includes(i));
    const source = candidates.length ? candidates : pool;
    const chosen = source[Math.floor(Math.random() * source.length)];
    const updated = [...recent, chosen].slice(-maxRemember);
    recentGreetingIdxMap.set(key, updated);
    if (recentGreetingIdxMap.size > 300) {
        const oldest = recentGreetingIdxMap.keys().next().value;
        if (oldest !== undefined) recentGreetingIdxMap.delete(oldest);
    }
    return chosen;
}

export function getGreetingVnText(chatId = '') {
    if (!chatId) return GREETING_VARIANTS[0];
    const allIdx = GREETING_VARIANTS.map((_, i) => i);
    const chosen = pickNonRepeatingGreetingIndex(`txt:${chatId}`, allIdx);
    return GREETING_VARIANTS[chosen] || GREETING_VARIANTS[0];
}

async function generateAndSaveGreetingSlot(index = 0, { priority = 'high' } = {}) {
    const slot = getGreetingPaths(index);
    if (isGreetingVnCached(slot.index)) {
        const buffer = await fs.readFile(slot.audioPath);
        return { buffer, mimetype: 'audio/ogg; codecs=opus', text: slot.text, index: slot.index, cached: true };
    }
    if (greetingVnGeneratingMap.has(slot.index)) {
        return greetingVnGeneratingMap.get(slot.index);
    }

    const promise = (async () => {
        const targetSig = getGreetingVnTargetSignature(slot.index);
        const expectedEngine = getExpectedPrimaryEngine();
        const vn = await synthesizeVoiceNoteOpus(slot.text, {
            maxChars: 240,
            speed: GREETING_VN_SPEED,
            pauseMs: 0,
            skipCache: true,
            priority
        });
        if (vn.engine === expectedEngine) {
            await fs.mkdir(path.dirname(slot.audioPath), { recursive: true });
            await fs.writeFile(slot.audioPath, vn.buffer);
            await fs.writeFile(
                slot.metaPath,
                JSON.stringify({ sig: targetSig, index: slot.index, text: slot.text, engine: vn.engine, voice: vn.voice, updatedAt: new Date().toISOString() }, null, 2),
                'utf8'
            ).catch(() => {});
            console.log(`✅ Cache VN sapaan #${slot.index + 1}/${GREETING_VARIANTS.length} tersimpan di ${slot.audioPath} (${vn.engine}, ${vn.buffer.length} bytes)`);
        } else {
            console.warn(`⚠️ VN sapaan #${slot.index + 1} memakai fallback (${vn.engine}), cache ${expectedEngine} tidak ditimpa.`);
        }
        return { buffer: vn.buffer, mimetype: vn.mimetype, text: slot.text, index: slot.index, cached: false };
    })();

    greetingVnGeneratingMap.set(slot.index, promise);
    try {
        return await promise;
    } finally {
        greetingVnGeneratingMap.delete(slot.index);
    }
}

export function ensureBackgroundGreetingPoolWarmup({ priority = 'low' } = {}) {
    if (greetingPoolWarmupRunning) return;
    if (!canRunBackgroundPoolWarmup()) return;
    const missing = [];
    for (let i = 0; i < GREETING_VARIANTS.length; i++) {
        if (!isGreetingVnCached(i)) missing.push(i);
    }
    if (!missing.length) return;

    const usePriority = priority === 'high' ? 'high' : 'low';
    greetingPoolWarmupRunning = true;
    (async () => {
        try {
            console.log(`🔥 [BACKGROUND] Menyiapkan cache ${missing.length} VN sapaan Stevia...`);
            for (const idx of missing) {
                if (usePriority === 'low') {
                    while (angryPoolWarmupRunning || hasLiveF5Demand()) {
                        await new Promise(r => setTimeout(r, 600));
                    }
                }
                if (isGreetingVnCached(idx)) continue;
                try {
                    await generateAndSaveGreetingSlot(idx, { priority: usePriority });
                } catch (err) {
                    console.warn(`⚠️ Background generate VN sapaan #${idx + 1} gagal: ${err.message}`);
                }
                await new Promise(r => setTimeout(r, 300));
            }
            console.log('✅ Semua cache VN sapaan Stevia selesai disiapkan!');
        } finally {
            greetingPoolWarmupRunning = false;
        }
    })().catch(() => {
        greetingPoolWarmupRunning = false;
    });
}

export async function getOrCreateGreetingVn(chatId = 'global', { voiceProfile = 'stevia' } = {}) {
    const safeProfile = normalizeVoiceProfile(voiceProfile);
    if (safeProfile !== 'stevia') {
        const chosenIdx = pickNonRepeatingGreetingIndex(chatId, GREETING_VARIANTS.map((_, i) => i));
        const text = GREETING_VARIANTS[chosenIdx] || GREETING_VARIANTS[0];
        const vn = await synthesizeVoiceNoteOpus(text, {
            voiceProfile: safeProfile,
            speed: GREETING_VN_SPEED,
            maxChars: 200,
            priority: 'high'
        });
        return { buffer: vn.buffer, mimetype: vn.mimetype, text, index: chosenIdx, poolSize: GREETING_VARIANTS.length, cached: Boolean(vn.fromCache) };
    }
    const cachedIndices = getCachedGreetingIndices();
    if (cachedIndices.length > 0) {
        const chosenIdx = pickNonRepeatingGreetingIndex(chatId, cachedIndices);
        const slot = getGreetingPaths(chosenIdx);
        const buffer = await fs.readFile(slot.audioPath);
        if (cachedIndices.length < GREETING_VARIANTS.length) {
            ensureBackgroundGreetingPoolWarmup();
        }
        return {
            buffer,
            mimetype: 'audio/ogg; codecs=opus',
            text: slot.text,
            index: slot.index,
            poolSize: cachedIndices.length,
            cached: true
        };
    }

    const first = await generateAndSaveGreetingSlot(0);
    ensureBackgroundGreetingPoolWarmup();
    return { ...first, poolSize: 1 };
}

const GROUP_INTRO_VN_CACHE_PATH = path.resolve('./bot/group_join_intro.ogg');
const GROUP_INTRO_VN_META_PATH = path.resolve('./bot/group_join_intro.json');
const GROUP_INTRO_VN_TEXT = 'Halo, salam kenal ya! Aku Stevia Putri Larasati, biasa dipanggil Stevi, umur dua puluh satu tahun. Aku asli Bandung, sekarang ngekos di Jakarta Selatan, kuliah desain komunikasi visual sambil freelance desain. Aku suka es kopi susu gula aren, dan punya kucing oranye bernama Mochi.';
const GROUP_INTRO_VN_SPEED = 1.0;
let groupIntroVnGeneratingPromise = null;

export function getGroupJoinIntroText(botName = 'Stevia', voiceProfile = 'stevia') {
    const cleanName = String(botName || 'Stevia').trim() || 'Stevia';
    const isMale = normalizeVoiceProfile(voiceProfile) === 'male';
    if (cleanName.toLowerCase() === 'stevia' && !isMale) {
        return GROUP_INTRO_VN_TEXT;
    }
    const genderDesc = isMale ? 'asisten cowok santai' : 'asisten santai';
    return `Halo, salam kenal ya! Aku ${cleanName}, ${genderDesc} di WhatsApp yang siap nemenin ngobrol dan bantu kamu kapan aja. Panggil aja ${cleanName} ya!`;
}

function getGroupIntroVnTargetSignature() {
    const preferred = getPreferredTtsEngine();
    const expectedEngine = getExpectedPrimaryEngine();
    const refAudio = findF5TtsRefAudio();
    let refSig = '';
    if (expectedEngine === 'f5-tts-indo' && refAudio && fsSync.existsSync(refAudio)) {
        try {
            const st = fsSync.statSync(refAudio);
            const nfe = Number(process.env.F5TTS_NFE_STEP || DEFAULT_F5TTS_NFE_STEP);
            const cfg = Number(process.env.F5TTS_CFG_STRENGTH || DEFAULT_F5TTS_CFG_STRENGTH);
            refSig = `${path.basename(refAudio)}:${st.size}:${Math.round(st.mtimeMs)}:nfe=${nfe}:cfg=${cfg}`;
        } catch {}
    }
    return `v5|eng=${expectedEngine}|${GROUP_INTRO_VN_TEXT}|spd=${GROUP_INTRO_VN_SPEED}|${preferred}|${refSig}`;
}

export function isGroupJoinIntroVnCached() {
    try {
        if (!fsSync.existsSync(GROUP_INTRO_VN_CACHE_PATH)) return false;
        if (!fsSync.existsSync(GROUP_INTRO_VN_META_PATH)) return false;
        const st = fsSync.statSync(GROUP_INTRO_VN_CACHE_PATH);
        if (st.size < 2000) return false;
        const meta = JSON.parse(fsSync.readFileSync(GROUP_INTRO_VN_META_PATH, 'utf8'));
        const expectedEngine = getExpectedPrimaryEngine();
        if (!meta?.sig || meta.sig !== getGroupIntroVnTargetSignature()) return false;
        if (meta?.engine && meta.engine !== expectedEngine) return false;
        return true;
    } catch {
        return false;
    }
}

export async function getOrCreateGroupJoinIntroVn({ priority = 'high', botName = 'Stevia', voiceProfile = 'stevia' } = {}) {
    const safeProfile = normalizeVoiceProfile(voiceProfile);
    const cleanName = String(botName || 'Stevia').trim() || 'Stevia';
    if (cleanName.toLowerCase() !== 'stevia' || safeProfile !== 'stevia') {
        const customText = getGroupJoinIntroText(cleanName, safeProfile);
        const vn = await synthesizeVoiceNoteOpus(customText, {
            voiceProfile: safeProfile,
            maxChars: 950,
            speed: GROUP_INTRO_VN_SPEED,
            pauseMs: 0,
            priority
        });
        return { buffer: vn.buffer, mimetype: vn.mimetype, text: customText, cached: Boolean(vn.fromCache) };
    }
    if (isGroupJoinIntroVnCached()) {
        const buffer = await fs.readFile(GROUP_INTRO_VN_CACHE_PATH);
        return { buffer, mimetype: 'audio/ogg; codecs=opus', text: GROUP_INTRO_VN_TEXT, cached: true };
    }

    if (groupIntroVnGeneratingPromise) return groupIntroVnGeneratingPromise;

    groupIntroVnGeneratingPromise = (async () => {
        const targetSig = getGroupIntroVnTargetSignature();
        const expectedEngine = getExpectedPrimaryEngine();
        const vn = await synthesizeVoiceNoteOpus(GROUP_INTRO_VN_TEXT, {
            maxChars: 950,
            speed: GROUP_INTRO_VN_SPEED,
            pauseMs: 0,
            skipCache: true,
            priority
        });
        if (vn.engine === expectedEngine) {
            await fs.mkdir(path.dirname(GROUP_INTRO_VN_CACHE_PATH), { recursive: true });
            await fs.writeFile(GROUP_INTRO_VN_CACHE_PATH, vn.buffer);
            await fs.writeFile(
                GROUP_INTRO_VN_META_PATH,
                JSON.stringify({ sig: targetSig, text: GROUP_INTRO_VN_TEXT, engine: vn.engine, voice: vn.voice, updatedAt: new Date().toISOString() }, null, 2),
                'utf8'
            ).catch(() => {});
            console.log(`✅ Cache VN perkenalan grup tersimpan di ${GROUP_INTRO_VN_CACHE_PATH} (${vn.engine}, ${vn.buffer.length} bytes)`);
        } else {
            console.warn(`⚠️ VN perkenalan grup memakai fallback (${vn.engine}), cache ${expectedEngine} tidak ditimpa.`);
        }
        return { buffer: vn.buffer, mimetype: vn.mimetype, text: GROUP_INTRO_VN_TEXT, cached: false };
    })();

    try {
        return await groupIntroVnGeneratingPromise;
    } finally {
        groupIntroVnGeneratingPromise = null;
    }
}

// ==========================================
// CACHE POOL 10 VN MARAH STEVIA (./bot/angry/)
// ==========================================
const ANGRY_VN_CACHE_DIR = path.resolve('./bot/angry');
const angryVnGeneratingMap = new Map();
let angryPoolWarmupRunning = false;
let angryPoolWarmupPromise = null;

export function ensureBackgroundAngryPoolWarmup({ priority = 'low' } = {}) {
    if (angryPoolWarmupPromise) return angryPoolWarmupPromise;
    if (!canRunBackgroundPoolWarmup()) return Promise.resolve();
    const tasks = [];
    for (let i = 0; i < ANGRY_CALL_VN_POOL.length; i++) {
        const text = ANGRY_CALL_VN_POOL[i];
        const speed = ANGRY_VOICE_SPEEDS[i % ANGRY_VOICE_SPEEDS.length];
        if (!isAngryVnCached({ poolType: 'call', index: i, text, speed })) {
            tasks.push({ poolType: 'call', index: i, text, speed });
        }
    }
    for (let i = 0; i < ANGRY_CMD_VN_POOL.length; i++) {
        const text = ANGRY_CMD_VN_POOL[i];
        const speed = ANGRY_VOICE_SPEEDS[i % ANGRY_VOICE_SPEEDS.length];
        if (!isAngryVnCached({ poolType: 'cmd', index: i, text, speed })) {
            tasks.push({ poolType: 'cmd', index: i, text, speed });
        }
    }
    if (!tasks.length) return Promise.resolve();

    angryPoolWarmupRunning = true;
    const usePriority = priority === 'high' ? 'high' : 'low';
    angryPoolWarmupPromise = (async () => {
        try {
            console.log(`🔥 [BACKGROUND #1] Menyiapkan cache ${tasks.length} VN marah Stevia terlebih dahulu...`);
            for (const item of tasks) {
                if (usePriority === 'low') {
                    while (hasLiveF5Demand()) {
                        await new Promise(r => setTimeout(r, 600));
                    }
                }
                if (isAngryVnCached({ poolType: item.poolType, index: item.index, text: item.text, speed: item.speed })) {
                    continue;
                }
                try {
                    await getOrCreateAngryVn({
                        poolType: item.poolType,
                        index: item.index,
                        text: item.text,
                        speed: item.speed,
                        priority: usePriority
                    });
                } catch (err) {
                    console.warn(`⚠️ Background generate VN marah (${item.poolType}) #${item.index + 1}/10 gagal: ${err.message}`);
                }
                await new Promise(r => setTimeout(r, 300));
            }
            console.log('✅ Semua cache VN marah Stevia selesai disiapkan!');
        } finally {
            angryPoolWarmupRunning = false;
            angryPoolWarmupPromise = null;
        }
    })();

    return angryPoolWarmupPromise;
}

function getAngryVnPaths(poolType = 'call', index = 0) {
    const safePool = poolType === 'cmd' ? 'cmd' : 'call';
    const idx = Math.max(0, Math.min(9, Number(index) || 0));
    const base = `angry_${safePool}_${idx}`;
    return {
        poolType: safePool,
        index: idx,
        audioPath: path.join(ANGRY_VN_CACHE_DIR, `${base}.ogg`),
        metaPath: path.join(ANGRY_VN_CACHE_DIR, `${base}.json`)
    };
}

function getAngryVnTargetSignature({ poolType = 'call', index = 0, text = '', speed = 1.0, sid = null } = {}) {
    const preferred = getPreferredTtsEngine();
    const expectedEngine = getExpectedPrimaryEngine();
    const refAudio = findF5TtsRefAudio();
    let refSig = '';
    if (expectedEngine === 'f5-tts-indo' && refAudio && fsSync.existsSync(refAudio)) {
        try {
            const st = fsSync.statSync(refAudio);
            const nfe = Number(process.env.F5TTS_NFE_STEP || DEFAULT_F5TTS_NFE_STEP);
            const cfg = Number(process.env.F5TTS_CFG_STRENGTH || DEFAULT_F5TTS_CFG_STRENGTH);
            refSig = `${path.basename(refAudio)}:${st.size}:${Math.round(st.mtimeMs)}:nfe=${nfe}:cfg=${cfg}`;
        } catch {}
    }
    const sidSig = expectedEngine === 'f5-tts-indo' ? 'f5' : String(sid ?? 'def');
    const spdSig = Number(speed || 1.0).toFixed(2);
    return `v3|eng=${expectedEngine}|pool=${poolType}|idx=${index}|${String(text || '').trim()}|spd=${spdSig}|sid=${sidSig}|${preferred}|${refSig}`;
}

export function isAngryVnCached({ poolType = 'call', index = 0, text = '', speed = 1.0, sid = null } = {}) {
    try {
        const slot = getAngryVnPaths(poolType, index);
        if (!fsSync.existsSync(slot.audioPath) || !fsSync.existsSync(slot.metaPath)) return false;
        const st = fsSync.statSync(slot.audioPath);
        if (st.size < 1500) return false;
        const meta = JSON.parse(fsSync.readFileSync(slot.metaPath, 'utf8'));
        const expectedEngine = getExpectedPrimaryEngine();
        const targetSig = getAngryVnTargetSignature({ poolType: slot.poolType, index: slot.index, text, speed, sid });
        if (!meta?.sig || meta.sig !== targetSig) return false;
        if (meta?.engine && meta.engine !== expectedEngine) return false;
        return true;
    } catch {
        return false;
    }
}

const recentAngryFallbackIdxMap = new Map();

function getCachedAngryIndices(poolType = 'call', sid = null) {
    const safePool = poolType === 'cmd' ? 'cmd' : 'call';
    const poolTexts = safePool === 'cmd' ? ANGRY_CMD_VN_POOL : ANGRY_CALL_VN_POOL;
    const ready = [];
    for (let i = 0; i < poolTexts.length; i++) {
        const text = poolTexts[i];
        const speed = ANGRY_VOICE_SPEEDS[i % ANGRY_VOICE_SPEEDS.length];
        if (isAngryVnCached({ poolType: safePool, index: i, text, speed, sid })) {
            ready.push(i);
        }
    }
    return ready;
}

export async function getOrCreateAngryVn({ poolType = 'call', index = 0, text = '', speed = 1.0, sid = null, voiceProfile = 'stevia', priority = 'high', allowAnyCached = false } = {}) {
    const safeProfile = normalizeVoiceProfile(voiceProfile);
    const cleanText = String(text || '').trim();
    if (safeProfile !== 'stevia') {
        const vn = await synthesizeVoiceNoteOpus(cleanText, {
            voiceProfile: safeProfile,
            sid,
            speed,
            emotion: 'angry',
            maxChars: 550,
            priority
        });
        return { buffer: vn.buffer, mimetype: vn.mimetype, index, poolType, cached: Boolean(vn.fromCache) };
    }
    const slot = getAngryVnPaths(poolType, index);
    const targetSig = getAngryVnTargetSignature({ poolType: slot.poolType, index: slot.index, text: cleanText, speed, sid });
    const lockKey = `${slot.poolType}:${slot.index}:${targetSig}`;

    if (isAngryVnCached({ poolType: slot.poolType, index: slot.index, text: cleanText, speed, sid })) {
        const buffer = await fs.readFile(slot.audioPath);
        console.log(`😡 Stevia Angry VN [cache-hit ${slot.poolType} #${slot.index + 1}/10] (${buffer.length} bytes)`);
        return { buffer, mimetype: 'audio/ogg; codecs=opus', index: slot.index, poolType: slot.poolType, cached: true };
    }

    // For live spam replies: if requested slot isn't cached yet, send an already-cached slot immediately instead of blocking
    if (allowAnyCached) {
        const ready = getCachedAngryIndices(slot.poolType, sid);
        if (ready.length > 0) {
            const lastIdx = recentAngryFallbackIdxMap.get(slot.poolType);
            const candidates = ready.length > 1 ? ready.filter(i => i !== lastIdx) : ready;
            const chosenIdx = candidates[Math.floor(Math.random() * candidates.length)] ?? ready[0];
            recentAngryFallbackIdxMap.set(slot.poolType, chosenIdx);
            const altSlot = getAngryVnPaths(slot.poolType, chosenIdx);
            const buffer = await fs.readFile(altSlot.audioPath);
            console.log(`😡 Stevia Angry VN [instant-cache ${slot.poolType} #${chosenIdx + 1}/10] (${buffer.length} bytes)`);
            ensureBackgroundAngryPoolWarmup();
            return { buffer, mimetype: 'audio/ogg; codecs=opus', index: chosenIdx, poolType: slot.poolType, cached: true };
        }
    }

    if (angryVnGeneratingMap.has(lockKey)) {
        return angryVnGeneratingMap.get(lockKey);
    }

    const promise = (async () => {
        const expectedEngine = getExpectedPrimaryEngine();
        const vn = await synthesizeVoiceNoteOpus(cleanText, {
            sid,
            speed,
            emotion: 'angry',
            cfgStrength: 2.10,
            maxChars: 550,
            skipCache: true,
            priority
        });
        if (vn.engine === expectedEngine) {
            await fs.mkdir(ANGRY_VN_CACHE_DIR, { recursive: true });
            await fs.writeFile(slot.audioPath, vn.buffer);
            await fs.writeFile(
                slot.metaPath,
                JSON.stringify({
                    sig: targetSig,
                    poolType: slot.poolType,
                    index: slot.index,
                    text: cleanText,
                    engine: vn.engine,
                    voice: vn.voice,
                    updatedAt: new Date().toISOString()
                }, null, 2),
                'utf8'
            ).catch(() => {});
            console.log(`✅ Cache VN marah (${slot.poolType}) #${slot.index + 1}/10 tersimpan di ${slot.audioPath} (${vn.engine}, ${vn.buffer.length} bytes)`);
        } else {
            console.warn(`⚠️ VN marah (${slot.poolType}) #${slot.index + 1}/10 memakai fallback (${vn.engine}), cache ${expectedEngine} tidak ditimpa.`);
        }
        return { buffer: vn.buffer, mimetype: vn.mimetype, index: slot.index, poolType: slot.poolType, cached: false };
    })();

    angryVnGeneratingMap.set(lockKey, promise);
    try {
        return await promise;
    } finally {
        angryVnGeneratingMap.delete(lockKey);
    }
}

const VN_CACHE_CATEGORIES = {
    angry: {
        label: 'VN Marah',
        dir: ANGRY_VN_CACHE_DIR,
        oggPattern: /^angry_(call|cmd)_\d+\.ogg$/i,
        allPattern: /^angry_(call|cmd)_\d+\.(ogg|json)$/i,
        hasMeta: true
    },
    greeting: {
        label: 'Sapaan & Intro',
        dir: path.resolve('./bot'),
        oggPattern: /^(?:greeting(?:_\d+)?|menu_greeting|group_join_intro)\.ogg$/i,
        allPattern: /^(?:greeting(?:_\d+)?|menu_greeting|group_join_intro)\.(ogg|json)$/i,
        hasMeta: true
    },
    tts: {
        label: 'TTS Umum',
        dir: TTS_CACHE_DIR,
        oggPattern: /^[a-zA-Z0-9._-]+\.ogg$/i,
        allPattern: /^[a-zA-Z0-9._-]+\.ogg$/i,
        hasMeta: false
    },
    sing_svc: {
        label: 'Cover Seed-VC',
        dir: path.resolve('./database/sing_svc_cache'),
        oggPattern: /^[a-zA-Z0-9._-]+\.ogg$/i,
        allPattern: /^[a-zA-Z0-9._-]+\.ogg$/i,
        hasMeta: false
    },
    sing_karaoke: {
        label: 'Karaoke Akustik',
        dir: path.resolve('./database/sing_karaoke_cache'),
        oggPattern: /^[a-zA-Z0-9._-]+\.ogg$/i,
        allPattern: /^[a-zA-Z0-9._-]+\.ogg$/i,
        hasMeta: false
    }
};

function formatVnCacheTitle(category, filename, metaText = '') {
    const cleanMeta = String(metaText || '').replace(/\s+/g, ' ').trim();
    if (cleanMeta) {
        return cleanMeta.length > 90 ? `${cleanMeta.slice(0, 87)}...` : cleanMeta;
    }
    const base = String(filename || '').replace(/\.ogg$/i, '');
    if (category === 'angry') {
        const m = base.match(/^angry_(call|cmd)_(\d+)$/i);
        if (m) return `VN Marah ${m[1].toLowerCase() === 'call' ? 'Spam Call/Manggil' : 'Spam Perintah'} #${Number(m[2]) + 1}`;
    }
    if (category === 'greeting') {
        if (base === 'menu_greeting') return 'VN Sambutan .menu';
        if (base === 'group_join_intro') return 'VN Perkenalan Grup';
        const m = base.match(/^greeting_(\d+)$/i);
        if (m) return `VN Sapaan #${Number(m[1]) + 1}`;
        return 'VN Sapaan Utama';
    }
    if (category === 'sing_svc') {
        const songPart = base.replace(/_[a-f0-9]{10}_af[01]_s-?\d+$/i, '').replace(/_/g, ' ').trim();
        return songPart ? `Cover ${songPart.replace(/\b\w/g, c => c.toUpperCase())}` : base;
    }
    if (category === 'sing_karaoke') {
        const songPart = base.replace(/_/g, ' ').trim();
        return songPart ? `Karaoke ${songPart.replace(/\b\w/g, c => c.toUpperCase())}` : base;
    }
    return `VN TTS (${base.slice(0, 12)})`;
}

function scanVnCacheCategory(category) {
    const cfg = VN_CACHE_CATEGORIES[category];
    if (!cfg) return { count: 0, totalBytes: 0, callCount: 0, cmdCount: 0, files: [] };

    const files = [];
    let totalBytes = 0;
    let callCount = 0;
    let cmdCount = 0;

    try {
        if (fsSync.existsSync(cfg.dir)) {
            for (const name of fsSync.readdirSync(cfg.dir)) {
                if (!cfg.oggPattern.test(name)) continue;
                const full = path.join(cfg.dir, name);
                let st;
                try {
                    st = fsSync.statSync(full);
                } catch {
                    continue;
                }
                if (!st.isFile()) continue;

                let metaText = '';
                if (cfg.hasMeta) {
                    const metaPath = path.join(cfg.dir, name.replace(/\.ogg$/i, '.json'));
                    try {
                        if (fsSync.existsSync(metaPath)) {
                            const meta = JSON.parse(fsSync.readFileSync(metaPath, 'utf8'));
                            metaText = String(meta?.text || '').trim();
                        }
                    } catch {}
                }

                totalBytes += st.size;
                if (category === 'angry') {
                    if (name.startsWith('angry_call_')) callCount += 1;
                    else if (name.startsWith('angry_cmd_')) cmdCount += 1;
                }

                const id = `${category}:${name}`;
                files.push({
                    id,
                    category,
                    categoryLabel: cfg.label,
                    filename: name,
                    title: formatVnCacheTitle(category, name, metaText),
                    subtitle: metaText ? name : '',
                    size: st.size,
                    mtimeMs: Math.round(st.mtimeMs || 0),
                    url: `/api/stevia-vn-cache/audio?id=${encodeURIComponent(id)}`
                });
            }
        }
    } catch {}

    return { count: files.length, totalBytes, callCount, cmdCount, files };
}

export function getVnCacheStats() {
    const angry = scanVnCacheCategory('angry');
    const greeting = scanVnCacheCategory('greeting');
    const tts = scanVnCacheCategory('tts');
    const singSvc = scanVnCacheCategory('sing_svc');
    const singKaraoke = scanVnCacheCategory('sing_karaoke');

    const totalCount = angry.count + greeting.count + tts.count + singSvc.count + singKaraoke.count;
    const totalBytes = angry.totalBytes + greeting.totalBytes + tts.totalBytes + singSvc.totalBytes + singKaraoke.totalBytes;

    return {
        angry: {
            count: angry.count,
            callCount: angry.callCount,
            cmdCount: angry.cmdCount,
            maxPerPool: 10,
            totalBytes: angry.totalBytes
        },
        greeting: {
            count: greeting.count,
            totalBytes: greeting.totalBytes
        },
        tts: {
            count: tts.count,
            totalBytes: tts.totalBytes
        },
        sing_svc: {
            count: singSvc.count,
            totalBytes: singSvc.totalBytes
        },
        sing_karaoke: {
            count: singKaraoke.count,
            totalBytes: singKaraoke.totalBytes
        },
        totalCount,
        totalBytes
    };
}

export function listVnCacheItems({ category = 'all', limit = 300 } = {}) {
    const safeCat = category in VN_CACHE_CATEGORIES ? category : 'all';
    const categories = safeCat === 'all' ? Object.keys(VN_CACHE_CATEGORIES) : [safeCat];
    const items = [];
    for (const cat of categories) {
        const scanned = scanVnCacheCategory(cat);
        items.push(...scanned.files);
    }
    items.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0));
    const maxItems = Math.max(1, Math.min(1000, Number(limit) || 300));
    return {
        items: items.slice(0, maxItems),
        totalItems: items.length,
        stats: getVnCacheStats()
    };
}

export function resolveVnCacheFilePath(itemId = '') {
    const raw = String(itemId || '').trim();
    const sepIdx = raw.indexOf(':');
    if (sepIdx <= 0) return null;

    const category = raw.slice(0, sepIdx);
    const filename = raw.slice(sepIdx + 1);
    const cfg = VN_CACHE_CATEGORIES[category];
    if (!cfg) return null;
    if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('..')) return null;
    if (!cfg.oggPattern.test(filename)) return null;

    const baseDir = path.resolve(cfg.dir);
    const filePath = path.resolve(baseDir, filename);
    if (!filePath.startsWith(baseDir + path.sep)) return null;
    if (!fsSync.existsSync(filePath)) return null;

    try {
        if (!fsSync.statSync(filePath).isFile()) return null;
    } catch {
        return null;
    }

    const metaPath = cfg.hasMeta ? path.resolve(baseDir, filename.replace(/\.ogg$/i, '.json')) : '';
    return { category, filename, filePath, metaPath };
}

export function deleteVnCacheItem(itemId = '') {
    const resolved = resolveVnCacheFilePath(itemId);
    if (!resolved) {
        const err = new Error('File cache VN tidak ditemukan atau ID tidak valid.');
        err.statusCode = 404;
        throw err;
    }

    fsSync.unlinkSync(resolved.filePath);
    if (resolved.metaPath && fsSync.existsSync(resolved.metaPath)) {
        try {
            fsSync.unlinkSync(resolved.metaPath);
        } catch {}
    }

    return {
        ok: true,
        removed: true,
        id: `${resolved.category}:${resolved.filename}`,
        category: resolved.category,
        filename: resolved.filename,
        stats: getVnCacheStats()
    };
}

export function clearVnCache(scope = 'all') {
    const validScopes = [...Object.keys(VN_CACHE_CATEGORIES), 'all'];
    const safeScope = validScopes.includes(scope) ? scope : 'all';
    const targetCategories = safeScope === 'all' ? Object.keys(VN_CACHE_CATEGORIES) : [safeScope];
    let removedCount = 0;

    for (const cat of targetCategories) {
        const cfg = VN_CACHE_CATEGORIES[cat];
        try {
            if (fsSync.existsSync(cfg.dir)) {
                for (const name of fsSync.readdirSync(cfg.dir)) {
                    if (!cfg.allPattern.test(name)) continue;
                    const full = path.join(cfg.dir, name);
                    try {
                        if (!fsSync.statSync(full).isFile()) continue;
                        fsSync.unlinkSync(full);
                        if (name.toLowerCase().endsWith('.ogg')) removedCount += 1;
                    } catch {}
                }
            }
        } catch {}
    }

    return {
        ok: true,
        scope: safeScope,
        removedCount,
        stats: getVnCacheStats()
    };
}

export async function prewarmTtsEngines() {
    if (String(process.env.STEVIA_PREWARM ?? 'true').toLowerCase() === 'false') {
        return { skipped: true };
    }
    const preferred = getPreferredTtsEngine();
    let result = { ok: false };
    if ((preferred === 'auto' || preferred === 'f5') && isF5TtsReady()) {
        const modelDir = findF5TtsModelDir();
        const pythonBin = findF5TtsPython();
        try {
            await ensureF5TtsWorker({ modelDir, pythonBin });
            result = { ok: true, engine: 'f5-tts-indo' };
        } catch (err) {
            console.warn(`⚠️ Pre-warm F5-TTS Indo gagal: ${err.message}`);
        }
    } else {
        const supertonicEnabled = String(process.env.SUPERTONIC_ENABLED ?? 'true').toLowerCase() !== 'false';
        const supertonicDir = supertonicEnabled ? findSupertonicModelDir() : '';
        if (preferred !== 'f5' && preferred !== 'edge' && preferred !== 'elevenlabs' && supertonicDir) {
            try {
                await ensureSupertonicWorker(supertonicDir);
                console.log('✅ Supertonic 3 worker siap (pre-warm)');
                result = { ok: true, engine: 'supertonic-3' };
            } catch (err) {
                console.warn(`⚠️ Pre-warm Supertonic 3 gagal: ${err.message}`);
            }
        }
    }

    if (!canRunBackgroundPoolWarmup()) {
        return result;
    }

    // Semua cache VN tetap digenerate berurutan (angry #1 -> intro -> menu -> web intro & preview F5 -> sapaan),
    // tapi memakai prioritas 'low' & nice 10 agar permintaan live & perintah bot lain tetap lancar.
    (async () => {
        await ensureBackgroundAngryPoolWarmup({ priority: 'low' });

        if (!isGroupJoinIntroVnCached()) {
            try {
                await getOrCreateGroupJoinIntroVn({ priority: 'low' });
            } catch (err) {
                console.warn(`⚠️ Pre-generate VN perkenalan grup gagal: ${err.message}`);
            }
        }
        if (!isMenuGreetingVnCached()) {
            try {
                await getOrCreateMenuGreetingVn({ priority: 'low' });
            } catch (err) {
                console.warn(`⚠️ Pre-generate VN .menu gagal: ${err.message}`);
            }
        }
        await ensureBackgroundWebAudioWarmup({ priority: 'low' });
        for (let i = 0; i < Math.min(INITIAL_GREETING_WARM_COUNT, GREETING_VARIANTS.length); i++) {
            if (!isGreetingVnCached(i)) {
                try {
                    await generateAndSaveGreetingSlot(i, { priority: 'low' });
                } catch (err) {
                    console.warn(`⚠️ Pre-generate VN sapaan #${i + 1} gagal: ${err.message}`);
                }
            }
        }
        ensureBackgroundGreetingPoolWarmup({ priority: 'low' });
    })().catch(() => {});

    return result;
}

// ==========================================
// AUDIO PERKENALAN WEB & PREVIEW SUARA STEVIA PERMANEN (F5-TTS)
// Disimpan permanen di ./bot/web_intro_f5.mp3 & ./bot/voice_previews/
// ==========================================
const WEB_INTRO_F5_PATH = path.resolve('./bot/web_intro_f5.mp3');
const WEB_INTRO_F5_META_PATH = path.resolve('./bot/web_intro_f5.json');
export const WEB_INTRO_TEXT = 'Halo, selamat datang di website resmi Stevia! Aku Stevia Putri Larasati, asisten WhatsApp AI yang siap nemenin obrolan, kirim voice note natural, bikin stiker bersuara, sampai main game bareng di grup. Yuk cobain langsung fiturnya!';
const WEB_INTRO_F5_SPEED = 1.0;
const WEB_INTRO_F5_CFG = 2.0;
let webIntroGeneratingPromise = null;

function getF5RefSignature({ speed = DEFAULT_F5TTS_SPEED, cfgStrength = DEFAULT_F5TTS_CFG_STRENGTH } = {}) {
    const refAudio = findF5TtsRefAudio();
    const nfe = Number(process.env.F5TTS_NFE_STEP || DEFAULT_F5TTS_NFE_STEP);
    const spd = Number(speed || DEFAULT_F5TTS_SPEED).toFixed(2);
    const cfg = Number(cfgStrength ?? process.env.F5TTS_CFG_STRENGTH ?? DEFAULT_F5TTS_CFG_STRENGTH).toFixed(2);
    if (refAudio && fsSync.existsSync(refAudio)) {
        try {
            const st = fsSync.statSync(refAudio);
            return `${path.basename(refAudio)}:${st.size}:${Math.round(st.mtimeMs)}:nfe=${nfe}:spd=${spd}:cfg=${cfg}`;
        } catch {}
    }
    return `f5:default:nfe=${nfe}:spd=${spd}:cfg=${cfg}`;
}

function getWebIntroTargetSignature() {
    return `v1|eng=f5-tts-indo|${WEB_INTRO_TEXT}|${getF5RefSignature({ speed: WEB_INTRO_F5_SPEED, cfgStrength: WEB_INTRO_F5_CFG })}`;
}

export function isWebIntroAudioCached() {
    try {
        if (!fsSync.existsSync(WEB_INTRO_F5_PATH)) return false;
        if (!fsSync.existsSync(WEB_INTRO_F5_META_PATH)) return false;
        const st = fsSync.statSync(WEB_INTRO_F5_PATH);
        if (st.size < 2000) return false;
        const meta = JSON.parse(fsSync.readFileSync(WEB_INTRO_F5_META_PATH, 'utf8'));
        if (meta?.engine !== 'f5-tts-indo') return false;
        // Jika model/ref F5-TTS ada di host ini, validasi signature ref.wav; jika file permanen dipindah tanpa model, tetap pakai cache permanen.
        if (isF5TtsReady() && meta?.sig !== getWebIntroTargetSignature()) return false;
        return true;
    } catch {
        return false;
    }
}

export async function getOrCreateWebIntroAudio({ priority = 'high' } = {}) {
    if (isWebIntroAudioCached()) {
        const buffer = await fs.readFile(WEB_INTRO_F5_PATH);
        return { buffer, mimetype: 'audio/mpeg', text: WEB_INTRO_TEXT, engine: 'f5-tts-indo', cached: true };
    }

    if (webIntroGeneratingPromise) {
        return await webIntroGeneratingPromise;
    }

    webIntroGeneratingPromise = (async () => {
        if (!isF5TtsReady()) {
            const err = new Error('Suara F5-TTS Stevia sedang disiapkan atau model F5-TTS belum terpasang.');
            err.statusCode = 503;
            throw err;
        }
        const modelDir = findF5TtsModelDir();
        const pythonBin = findF5TtsPython();
        const refAudio = findF5TtsRefAudio(modelDir);
        const refText = findF5TtsRefText(modelDir, refAudio);
        const targetSig = getWebIntroTargetSignature();

        const wavChunks = await synthesizeF5TtsWavChunks(WEB_INTRO_TEXT, {
            modelDir,
            pythonBin,
            refAudio,
            refText,
            speed: WEB_INTRO_F5_SPEED,
            cfgStrength: WEB_INTRO_F5_CFG,
            priority
        });
        const mp3Buffer = await mergeAudioChunksToMp3(wavChunks, 'wav', { pauseMs: 80, emotion: 'neutral', bitrate: '128k' });

        await fs.mkdir(path.dirname(WEB_INTRO_F5_PATH), { recursive: true });
        await fs.writeFile(WEB_INTRO_F5_PATH, mp3Buffer);
        await fs.writeFile(
            WEB_INTRO_F5_META_PATH,
            JSON.stringify({
                sig: targetSig,
                text: WEB_INTRO_TEXT,
                engine: 'f5-tts-indo',
                voice: path.basename(refAudio || 'ref.wav'),
                updatedAt: new Date().toISOString()
            }, null, 2),
            'utf8'
        ).catch(() => {});

        console.log(`✅ Cache permanen intro website F5-TTS tersimpan di ${WEB_INTRO_F5_PATH} (${mp3Buffer.length} bytes)`);
        return { buffer: mp3Buffer, mimetype: 'audio/mpeg', text: WEB_INTRO_TEXT, engine: 'f5-tts-indo', cached: false };
    })();

    try {
        return await webIntroGeneratingPromise;
    } finally {
        webIntroGeneratingPromise = null;
    }
}

export const SPEAKER_PREVIEW_SAMPLES = Object.freeze({
    0: {
        sampleText: 'Halo, aku Stevia dengan suara netral yang lembut dan nyaman didengar.',
        f5Speed: 1.00,
        f5Cfg: 1.85,
        edgeVoice: DEFAULT_FEMALE_VOICE,
        edgeRate: '+0%',
        edgePitch: '+0Hz'
    },
    1: {
        sampleText: 'Selamat malam, aku Stevia mode kalem. Cocok untuk cerita santai sebelum tidur.',
        f5Speed: 0.90,
        f5Cfg: 1.80,
        edgeVoice: DEFAULT_FEMALE_VOICE,
        edgeRate: '-8%',
        edgePitch: '-3Hz'
    },
    2: {
        sampleText: 'Hai hai! Aku Stevia mode ceria, siap nemenin obrolan dan game seru di grup kamu!',
        f5Speed: 1.08,
        f5Cfg: 2.20,
        edgeVoice: DEFAULT_FEMALE_VOICE,
        edgeRate: '+10%',
        edgePitch: '+7Hz'
    },
    3: {
        sampleText: 'Halo, senang bertemu denganmu. Ada pengingat atau pesan yang perlu aku bantu hari ini?',
        f5Speed: 0.95,
        f5Cfg: 2.05,
        edgeVoice: DEFAULT_FEMALE_VOICE,
        edgeRate: '-2%',
        edgePitch: '-2Hz'
    },
    4: {
        sampleText: 'Hai! Ini suara utama Stevia yang manis dan natural untuk balasan voice note sehari-hari.',
        f5Speed: 1.02,
        f5Cfg: 2.00,
        edgeVoice: DEFAULT_FEMALE_VOICE,
        edgeRate: '+5%',
        edgePitch: '+4Hz'
    },
    5: {
        sampleText: 'Yo, halo bro! Ini preset suara pria santai, siap bantu cek info atau ngobrol bareng.',
        edgeVoice: DEFAULT_MALE_VOICE,
        edgeRate: '+3%',
        edgePitch: '+0Hz'
    },
    6: {
        sampleText: 'Selamat datang di konsol Stevia. Semua perintah siap dijalankan dengan cepat.',
        edgeVoice: DEFAULT_MALE_VOICE,
        edgeRate: '+6%',
        edgePitch: '-2Hz'
    },
    7: {
        sampleText: 'Halo semuanya, ini suara pria berat dengan nada rendah yang mantap untuk narasi.',
        edgeVoice: DEFAULT_MALE_VOICE,
        edgeRate: '-6%',
        edgePitch: '-6Hz'
    },
    8: {
        sampleText: 'Hai teman-teman, jangan lupa klaim bonus harian dan ikuti kuis berhadiah di grup ya!',
        edgeVoice: DEFAULT_MALE_VOICE,
        edgeRate: '+4%',
        edgePitch: '+3Hz'
    },
    9: {
        sampleText: 'Di balik setiap sistem yang rapi, ada asisten cerdas yang bekerja tanpa henti untukmu.',
        edgeVoice: DEFAULT_MALE_VOICE,
        edgeRate: '-4%',
        edgePitch: '-4Hz'
    }
});

const WEB_VOICE_PREVIEWS_DIR = path.resolve('./bot/voice_previews');
const previewInFlightMap = new Map();
let webAudioWarmupRunning = false;
let webAudioWarmupPromise = null;

function getSpeakerPreviewPaths(sid = 4) {
    const safeSid = Math.max(0, Math.min(9, Number(sid) || 0));
    return {
        sid: safeSid,
        audioPath: path.join(WEB_VOICE_PREVIEWS_DIR, `speaker_${safeSid}.mp3`),
        metaPath: path.join(WEB_VOICE_PREVIEWS_DIR, `speaker_${safeSid}.json`)
    };
}

function getDesiredPreviewEngine(sid = 4) {
    const safeSid = Math.max(0, Math.min(9, Number(sid) || 0));
    const supertonicEnabled = String(process.env.SUPERTONIC_ENABLED ?? 'true').toLowerCase() !== 'false';
    const hasSupertonic = supertonicEnabled && Boolean(findSupertonicModelDir());
    if (safeSid <= 4) {
        if (isF5TtsReady()) return 'f5-tts-indo';
        if (hasSupertonic) return 'supertonic-3';
        return 'f5-pending';
    }
    if (hasSupertonic) return 'supertonic-3';
    return 'edge-male';
}

function getSpeakerPreviewTargetSignature(sid = 4, engine = 'f5-tts-indo') {
    const safeSid = Math.max(0, Math.min(9, Number(sid) || 0));
    const spec = SPEAKER_PREVIEW_SAMPLES[safeSid] || SPEAKER_PREVIEW_SAMPLES[4];
    if (engine === 'f5-tts-indo') {
        return `v2|eng=f5-tts-indo|sid=${safeSid}|${spec.sampleText}|${getF5RefSignature({ speed: spec.f5Speed ?? 1.0, cfgStrength: spec.f5Cfg ?? 2.0 })}`;
    }
    if (engine === 'supertonic-3') {
        return `v2|eng=supertonic-3|sid=${safeSid}|${spec.sampleText}`;
    }
    return `v2|eng=edge-male|sid=${safeSid}|${spec.edgeVoice}|${spec.edgeRate}|${spec.edgePitch}|${spec.sampleText}`;
}

export function isSpeakerPreviewCached(sidInput = 4) {
    try {
        const num = Number(sidInput);
        const sid = Number.isFinite(num) ? Math.max(0, Math.min(9, Math.round(num))) : DEFAULT_SUPERTONIC_SID;
        const { audioPath, metaPath } = getSpeakerPreviewPaths(sid);
        if (!fsSync.existsSync(audioPath) || !fsSync.existsSync(metaPath)) return false;
        const st = fsSync.statSync(audioPath);
        if (st.size < 1200) return false;
        const meta = JSON.parse(fsSync.readFileSync(metaPath, 'utf8'));
        if (!meta?.engine || meta.engine === 'google-tts') return false;
        const desiredEngine = getDesiredPreviewEngine(sid);
        if (desiredEngine !== 'f5-pending' && meta.engine !== desiredEngine) return false;
        if (meta.engine === 'f5-tts-indo' && isF5TtsReady()) {
            if (meta.sig !== getSpeakerPreviewTargetSignature(sid, 'f5-tts-indo')) return false;
        } else if (desiredEngine !== 'f5-pending' && meta.sig !== getSpeakerPreviewTargetSignature(sid, desiredEngine)) {
            return false;
        }
        return true;
    } catch {
        return false;
    }
}

export async function synthesizeSpeakerPreviewAudio(sidInput = 4, { priority = 'high' } = {}) {
    const num = Number(sidInput);
    const sid = Number.isFinite(num) ? Math.max(0, Math.min(9, Math.round(num))) : DEFAULT_SUPERTONIC_SID;
    const spec = SPEAKER_PREVIEW_SAMPLES[sid] || SPEAKER_PREVIEW_SAMPLES[4];
    const presetName = getSpeakerPresetLabel(sid);
    const { audioPath, metaPath } = getSpeakerPreviewPaths(sid);

    if (isSpeakerPreviewCached(sid)) {
        try {
            const buf = await fs.readFile(audioPath);
            if (buf.length > 1200) {
                let cachedEngine = 'f5-tts-indo';
                try {
                    const meta = JSON.parse(fsSync.readFileSync(metaPath, 'utf8'));
                    cachedEngine = meta?.engine || cachedEngine;
                } catch {}
                return { buffer: buf, mimetype: 'audio/mpeg', sid, presetName, sampleText: spec.sampleText, engine: cachedEngine, cached: true };
            }
        } catch {}
    }

    if (previewInFlightMap.has(sid)) {
        return await previewInFlightMap.get(sid);
    }

    const workPromise = (async () => {
        let finalBuf = null;
        let engine = '';

        const supertonicEnabled = String(process.env.SUPERTONIC_ENABLED ?? 'true').toLowerCase() !== 'false';
        const supertonicDir = supertonicEnabled ? findSupertonicModelDir() : '';

        // 1. Untuk suara Stevia (Speaker 0-4): WAJIB F5-TTS Indo (tanpa Google TTS / Edge TTS!)
        if (sid <= 4) {
            if (isF5TtsReady()) {
                const modelDir = findF5TtsModelDir();
                const pythonBin = findF5TtsPython();
                const refAudio = findF5TtsRefAudio(modelDir);
                const refText = findF5TtsRefText(modelDir, refAudio);
                const wavChunks = await synthesizeF5TtsWavChunks(spec.sampleText, {
                    modelDir,
                    pythonBin,
                    refAudio,
                    refText,
                    speed: spec.f5Speed ?? 1.0,
                    cfgStrength: spec.f5Cfg ?? 2.0,
                    priority
                });
                finalBuf = await mergeAudioChunksToMp3(wavChunks, 'wav', { pauseMs: 40, emotion: 'neutral', bitrate: '128k' });
                engine = 'f5-tts-indo';
            } else if (supertonicDir) {
                const wavChunks = await synthesizeSupertonicWavChunks(spec.sampleText, {
                    modelDir: supertonicDir,
                    sid,
                    speed: 1.0,
                    lang: 'id'
                });
                finalBuf = await mergeAudioChunksToMp3(wavChunks, 'wav', { pauseMs: 40, emotion: 'neutral', bitrate: '128k' });
                engine = 'supertonic-3';
            } else {
                const err = new Error('Preview suara Stevia membutuhkan F5-TTS Indo dan sedang disiapkan oleh bot.');
                err.statusCode = 503;
                throw err;
            }
        } else {
            // 2. Untuk preset Pria (Speaker 5-9): Supertonic 3 atau Neural Male (tidak pernah Google TTS!)
            if (supertonicDir) {
                try {
                    const wavChunks = await synthesizeSupertonicWavChunks(spec.sampleText, {
                        modelDir: supertonicDir,
                        sid,
                        speed: 1.0,
                        lang: 'id'
                    });
                    finalBuf = await mergeAudioChunksToMp3(wavChunks, 'wav', { pauseMs: 40, emotion: 'neutral', bitrate: '128k' });
                    engine = 'supertonic-3';
                } catch (err) {
                    console.warn(`⚠️ Preview Supertonic speaker-${sid} gagal:`, err?.message || err);
                }
            }

            if (!finalBuf) {
                const { MsEdgeTTS, OUTPUT_FORMAT } = await import('msedge-tts');
                const tts = new MsEdgeTTS();
                await tts.setMetadata(spec.edgeVoice, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3, {
                    voiceLocale: 'id-ID'
                });
                const { audioStream } = tts.toStream(escapeXml(spec.sampleText), {
                    rate: spec.edgeRate,
                    pitch: spec.edgePitch
                });
                const chunks = [];
                for await (const ch of audioStream) chunks.push(ch);
                try { tts.close(); } catch {}
                const mp3Buf = Buffer.concat(chunks);
                if (mp3Buf.length <= 800) {
                    throw new Error('Preview suara pria gagal dibuat.');
                }
                finalBuf = mp3Buf;
                engine = 'edge-male';
            }
        }

        if (!finalBuf || finalBuf.length <= 800) {
            throw new Error('Hasil audio preview kosong.');
        }

        await fs.mkdir(WEB_VOICE_PREVIEWS_DIR, { recursive: true });
        await fs.writeFile(audioPath, finalBuf);
        await fs.writeFile(
            metaPath,
            JSON.stringify({
                sig: getSpeakerPreviewTargetSignature(sid, engine),
                sid,
                presetName,
                text: spec.sampleText,
                engine,
                updatedAt: new Date().toISOString()
            }, null, 2),
            'utf8'
        ).catch(() => {});

        console.log(`✅ Cache permanen preview speaker-${sid} tersimpan di ${audioPath} (${engine}, ${finalBuf.length} bytes)`);
        return { buffer: finalBuf, mimetype: 'audio/mpeg', sid, presetName, sampleText: spec.sampleText, engine, cached: false };
    })();

    previewInFlightMap.set(sid, workPromise);
    try {
        return await workPromise;
    } finally {
        previewInFlightMap.delete(sid);
    }
}

export function ensureBackgroundWebAudioWarmup({ priority = 'low' } = {}) {
    if (webAudioWarmupPromise) return webAudioWarmupPromise;
    const f5Ready = isF5TtsReady();
    const supertonicEnabled = String(process.env.SUPERTONIC_ENABLED ?? 'true').toLowerCase() !== 'false';
    const hasSupertonic = supertonicEnabled && Boolean(findSupertonicModelDir());
    if (!f5Ready && !hasSupertonic) return Promise.resolve();

    const usePriority = priority === 'high' ? 'high' : 'low';
    webAudioWarmupRunning = true;
    webAudioWarmupPromise = (async () => {
        try {
            if (f5Ready && !isWebIntroAudioCached()) {
                if (usePriority === 'low') {
                    while (angryPoolWarmupRunning || hasLiveF5Demand()) {
                        await new Promise(r => setTimeout(r, 600));
                    }
                }
                try {
                    await getOrCreateWebIntroAudio({ priority: usePriority });
                } catch (err) {
                    console.warn(`⚠️ Pre-generate audio intro web F5-TTS gagal: ${err.message}`);
                }
            }

            const sidsToWarm = [];
            for (let sid = 0; sid <= 9; sid++) {
                if (sid <= 4 && !f5Ready && !hasSupertonic) continue;
                if (sid >= 5 && !hasSupertonic && f5Ready) {
                    // Preset pria tetap disiapkan bila belum ada
                }
                if (!isSpeakerPreviewCached(sid)) sidsToWarm.push(sid);
            }

            if (sidsToWarm.length > 0) {
                console.log(`🔥 [BACKGROUND] Menyiapkan cache permanen ${sidsToWarm.length} preview suara website (${f5Ready ? 'F5-TTS Stevia' : 'Supertonic'})...`);
                for (const sid of sidsToWarm) {
                    if (usePriority === 'low') {
                        while (angryPoolWarmupRunning || hasLiveF5Demand()) {
                            await new Promise(r => setTimeout(r, 600));
                        }
                    }
                    if (isSpeakerPreviewCached(sid)) continue;
                    try {
                        await synthesizeSpeakerPreviewAudio(sid, { priority: usePriority });
                    } catch (err) {
                        console.warn(`⚠️ Pre-generate preview speaker #${sid} gagal: ${err.message}`);
                    }
                    await new Promise(r => setTimeout(r, 250));
                }
                console.log('✅ Cache permanen audio intro & preview suara website selesai disiapkan!');
            }
        } finally {
            webAudioWarmupRunning = false;
            webAudioWarmupPromise = null;
        }
    })();

    return webAudioWarmupPromise;
}


