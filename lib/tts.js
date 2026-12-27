import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import axios from 'axios';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

const DEFAULT_FEMALE_VOICE = 'id-ID-GadisNeural';
const DEFAULT_MAX_CHARS = 700;
const EDGE_TIMEOUT_MS = 20_000;
const GOOGLE_CHUNK_MAX = 180;

export function getTtsVoice() {
    return String(process.env.TTS_VOICE || DEFAULT_FEMALE_VOICE).trim() || DEFAULT_FEMALE_VOICE;
}

export function getTtsStatusLabel() {
    if (process.env.ELEVENLABS_API_KEY) return 'ElevenLabs (Natural)';
    return `Edge Neural (${getTtsVoice()})`;
}

// Expand common Indonesian chat abbreviations so neural TTS speaks naturally instead of spelling letters
const ID_ABBREV_MAP = [
    [/\b(?:wkwk+|wk+w+k*|awkwk+|xixi+|hehehe+)\b/gi, 'haha'],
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
    [/\b(?:dr|dri)\b/gi, 'dari'],
    [/\b(?:utk)\b/gi, 'untuk'],
    [/\b(?:td|tdi)\b/gi, 'tadi'],
    [/\b(?:bs|bsa)\b/gi, 'bisa'],
    [/\b(?:org)\b/gi, 'orang'],
    [/\b(?:aja|aj)\b/gi, 'aja'],
    [/\b(?:dpt)\b/gi, 'dapat'],
    [/\b(?:skrg)\b/gi, 'sekarang'],
    [/\b(?:emg|emng)\b/gi, 'emang'],
    [/\b(?:nih|ny)\b/gi, (m) => (m.toLowerCase() === 'ny' ? 'nya' : 'nih')],
    [/\b(?:tmn|tmen)\b/gi, 'teman'],
    [/\b(?:mlm)\b/gi, 'malam'],
    [/\b(?:bsk)\b/gi, 'besok'],
    [/\b(?:gt|gtu)\b/gi, 'gitu'],
    [/\b(?:kyk|ky)\b/gi, 'kayak'],
    [/\b(?:msh)\b/gi, 'masih'],
    [/\b(?:bisa|bs)\b/gi, 'bisa'],
    [/\b(?:sbg)\b/gi, 'sebagai'],
    [/\b(?:tsb)\b/gi, 'tersebut'],
    [/\b(?:sdh)\b/gi, 'sudah'],
    [/\b(?:sy)\b/gi, 'saya']
];

export function cleanTextForSpeech(raw = '', maxLen = DEFAULT_MAX_CHARS) {
    let text = String(raw || '');
    // Remove URLs so TTS doesn't spell them out
    text = text.replace(/https?:\/\/\S+/gi, ' ');
    // Remove markdown links [label](url) -> label
    text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    // Remove box-drawing characters and decorative borders
    text = text.replace(/[╭╮╯╰│─═┣┃➜⬣┌┐└┘├┤┬┴┼•▪▸►◆◇●○◎★☆✦✧]+/g, ' ');
    // Remove markdown formatting markers
    text = text.replace(/[*_~`#<>]+/g, ' ');
    // Remove emojis and pictographs
    text = text.replace(/\p{Extended_Pictographic}/gu, ' ');
    text = text.replace(/[\uFE0F\u200D]/g, '');
    // Normalize whitespace & line breaks into natural pauses
    text = text.replace(/\n+/g, '. ');
    text = text.replace(/\s*\.\s*\./g, '.');
    text = text.replace(/\s+/g, ' ').trim();

    for (const [pattern, replacement] of ID_ABBREV_MAP) {
        text = text.replace(pattern, replacement);
    }

    if (text.length > maxLen) {
        const cut = text.slice(0, maxLen);
        const lastBoundary = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '), cut.lastIndexOf(', '));
        text = (lastBoundary > maxLen * 0.5 ? cut.slice(0, lastBoundary + 1) : cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : maxLen)).trim();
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

async function convertMp3ToOggOpus(mp3Buffer) {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const mp3Path = path.join(os.tmpdir(), `stevia_tts_${id}.mp3`);
    const oggPath = path.join(os.tmpdir(), `stevia_tts_${id}.ogg`);

    try {
        await fs.writeFile(mp3Path, mp3Buffer);
        await execFileAsync('ffmpeg', [
            '-y',
            '-i', mp3Path,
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
        await fs.unlink(mp3Path).catch(() => {});
        await fs.unlink(oggPath).catch(() => {});
    }
}

export async function synthesizeVoiceNoteOpus(text, { voice = getTtsVoice(), maxChars = DEFAULT_MAX_CHARS } = {}) {
    const cleanText = cleanTextForSpeech(text, maxChars);
    if (!cleanText) throw new Error('Teks kosong setelah dibersihkan untuk TTS.');

    let mp3Buffer = null;
    let engine = '';
    let usedVoice = '';

    // 1. Optional ElevenLabs (ultra-natural studio voice if API key provided)
    if (process.env.ELEVENLABS_API_KEY) {
        try {
            mp3Buffer = await synthesizeElevenLabsMp3(cleanText);
            engine = 'elevenlabs';
            usedVoice = process.env.ELEVENLABS_VOICE_ID || 'rachel';
        } catch (elErr) {
            console.warn('⚠️ ElevenLabs gagal, lanjut ke Edge Neural TTS:', elErr.message);
        }
    }

    // 2. Primary free natural female Indonesian neural voice (Edge TTS id-ID-GadisNeural)
    if (!mp3Buffer) {
        try {
            mp3Buffer = await synthesizeEdgeFemaleMp3(cleanText, voice);
            engine = 'edge-tts';
            usedVoice = voice;
        } catch (edgeErr) {
            console.warn('⚠️ Edge Neural TTS gagal (fallback ke Google TTS):', edgeErr.message);
            // 3. Last-resort fallback only if Edge TTS is unreachable or not installed
            engine = 'google-tts';
            usedVoice = 'id-google-female';
            mp3Buffer = await synthesizeGoogleFemaleMp3(cleanText);
        }
    }

    const buffer = await convertMp3ToOggOpus(mp3Buffer);
    console.log(`🎙️ Stevia TTS [${engine} · ${usedVoice}] ${buffer.length} bytes`);
    return {
        buffer,
        mimetype: 'audio/ogg; codecs=opus',
        engine,
        voice: usedVoice,
        spokenText: cleanText
    };
}
