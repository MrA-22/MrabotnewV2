import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import axios from 'axios';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

let cachedLocalBackend = null; // { type: 'whisper' | 'speech_recognition' | 'none', checkedAt: number }

async function detectLocalSttBackend() {
    if (cachedLocalBackend && Date.now() - cachedLocalBackend.checkedAt < 5 * 60_000) {
        return cachedLocalBackend.type;
    }

    try {
        await execFileAsync('which', ['whisper'], { timeout: 3000 });
        cachedLocalBackend = { type: 'whisper', checkedAt: Date.now() };
        return 'whisper';
    } catch {}

    try {
        await execFileAsync('python3', ['-c', 'import speech_recognition'], { timeout: 4000 });
        cachedLocalBackend = { type: 'speech_recognition', checkedAt: Date.now() };
        return 'speech_recognition';
    } catch {}

    cachedLocalBackend = { type: 'none', checkedAt: Date.now() };
    return 'none';
}

export async function getSttStatus() {
    if (process.env.GROQ_API_KEY) return { available: true, engine: 'Groq Whisper' };
    if (process.env.OPENAI_API_KEY) return { available: true, engine: 'OpenAI Whisper' };
    const local = await detectLocalSttBackend();
    if (local === 'whisper') return { available: true, engine: 'Whisper Lokal' };
    if (local === 'speech_recognition') return { available: true, engine: 'SpeechRecognition (ID)' };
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
    return String(res.data?.text || '').trim();
}

async function transcribeWithLocalWhisper(wavPath) {
    const outDir = path.dirname(wavPath);
    const baseName = path.basename(wavPath, path.extname(wavPath));
    const txtPath = path.join(outDir, `${baseName}.txt`);
    try {
        await execFileAsync('whisper', [
            wavPath,
            '--language', 'Indonesian',
            '--model', process.env.WHISPER_MODEL || 'tiny',
            '--output_format', 'txt',
            '--output_dir', outDir
        ], { timeout: 90_000 });
        const text = await fs.readFile(txtPath, 'utf8');
        return String(text || '').trim();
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
    return String(stdout || '').trim();
}

/**
 * Transcribe incoming WhatsApp voice note (OGG/Opus buffer) to Indonesian text.
 * Returns transcript string, or null if no STT backend is available.
 */
export async function transcribeVoiceNote(audioBuf) {
    if (!audioBuf || !audioBuf.length) return null;

    if (process.env.GROQ_API_KEY) {
        try {
            return await transcribeWithGroqOrOpenAI(audioBuf, 'groq');
        } catch (err) {
            console.warn('⚠️ Groq STT gagal:', err.message);
        }
    }

    if (process.env.OPENAI_API_KEY) {
        try {
            return await transcribeWithGroqOrOpenAI(audioBuf, 'openai');
        } catch (err) {
            console.warn('⚠️ OpenAI STT gagal:', err.message);
        }
    }

    const local = await detectLocalSttBackend();
    if (local === 'none') return null;

    let files = null;
    try {
        files = await convertAudioToWav16k(audioBuf);
        if (local === 'whisper') {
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
