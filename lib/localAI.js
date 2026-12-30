import axios from 'axios';

const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
const DEFAULT_OLLAMA_MODEL = 'qwen2.5:7b';
const HISTORY_TTL_MS = 30 * 60 * 1000;
const HISTORY_MAX_CHATS = 100;
const HISTORY_MAX_MESSAGES = 6; // 3 user+assistant turns for natural conversational flow

const chatHistory = new Map();
let activeLocalAIRuns = 0;
let aiQueueTail = Promise.resolve();

export function isLocalAIBusy() {
    return activeLocalAIRuns > 0;
}

function enqueueLocalAI(task) {
    const run = aiQueueTail.then(task, task);
    aiQueueTail = run.catch(() => {});
    return run;
}

const BROWSER_UA =
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export function getOllamaConfig() {
    const rawUrl = String(process.env.OLLAMA_URL || DEFAULT_OLLAMA_URL).trim().replace(/\/+$/, '');
    const model = String(process.env.OLLAMA_MODEL || DEFAULT_OLLAMA_MODEL).trim() || DEFAULT_OLLAMA_MODEL;
    return { baseUrl: rawUrl, model };
}

function pruneHistory(now = Date.now()) {
    for (const [k, entry] of chatHistory) {
        if (now - entry.updatedAt > HISTORY_TTL_MS) {
            chatHistory.delete(k);
        }
    }
    while (chatHistory.size > HISTORY_MAX_CHATS) {
        const oldest = chatHistory.keys().next().value;
        if (oldest === undefined) break;
        chatHistory.delete(oldest);
    }
}

export function resetLocalAIChat(chatId) {
    if (!chatId) return;
    if (chatId === '__ALL_PRIVATE__') {
        for (const key of Array.from(chatHistory.keys())) {
            if (!String(key).endsWith('@g.us')) {
                chatHistory.delete(key);
            }
        }
        return;
    }
    chatHistory.delete(chatId);
}

export function recordLocalAIExchange(chatId, userText, assistantText) {
    const cleanUser = String(userText || '').trim();
    const cleanAssistant = String(assistantText || '').trim();
    if (!chatId || !cleanUser || !cleanAssistant) return;
    const now = Date.now();
    pruneHistory(now);
    const prevEntry = chatHistory.get(chatId);
    const prevMessages = prevEntry ? prevEntry.messages.slice(-HISTORY_MAX_MESSAGES) : [];
    const updated = [
        ...prevMessages,
        { role: 'user', content: cleanUser },
        { role: 'assistant', content: cleanAssistant }
    ].slice(-HISTORY_MAX_MESSAGES);
    chatHistory.set(chatId, { messages: updated, updatedAt: now });
}

export function getLastLocalAIReply(chatId) {
    if (!chatId) return '';
    const entry = chatHistory.get(chatId);
    if (!entry || !Array.isArray(entry.messages)) return '';
    for (let i = entry.messages.length - 1; i >= 0; i--) {
        if (entry.messages[i]?.role === 'assistant') {
            return String(entry.messages[i].content || '').trim();
        }
    }
    return '';
}

export async function detectAvailableOllamaModel(timeoutMs = 2500) {
    const { baseUrl, model } = getOllamaConfig();
    const res = await axios.get(`${baseUrl}/api/tags`, { timeout: timeoutMs });
    const installed = Array.isArray(res.data?.models)
        ? res.data.models.map(m => m?.name).filter(Boolean)
        : [];
    if (!installed.length) {
        const err = new Error('Ollama aktif tetapi belum ada model yang diunduh.');
        err.code = 'LOCAL_AI_NO_MODEL';
        throw err;
    }
    const envModel = String(process.env.OLLAMA_MODEL || '').trim();
    if (envModel) {
        const exactEnv = installed.find(n => n === envModel || n === `${envModel}:latest` || n.startsWith(`${envModel}:`));
        if (exactEnv) return { baseUrl, model: exactEnv };
    }
    const preferredOrder = [model, 'qwen2.5:7b', 'qwen2.5:7b-instruct', 'qwen2.5:14b', 'qwen2.5:3b'];
    for (const candidate of preferredOrder) {
        const found = installed.find(n => n === candidate || n === `${candidate}:latest` || n.startsWith(`${candidate}:`));
        if (found) return { baseUrl, model: found };
    }
    return { baseUrl, model: installed[0] };
}

export async function isLocalAIOnline(timeoutMs = 1500) {
    try {
        await detectAvailableOllamaModel(timeoutMs);
        return true;
    } catch {
        return false;
    }
}

function getOllamaKeepAlive() {
    const raw = String(process.env.OLLAMA_KEEP_ALIVE ?? '-1').trim();
    if (!raw) return -1;
    if (/^-?\d+$/.test(raw)) return Number(raw);
    return raw;
}

export async function prewarmLocalAI() {
    if (String(process.env.STEVIA_PREWARM ?? 'true').toLowerCase() === 'false') {
        return { skipped: true };
    }
    return enqueueLocalAI(async () => {
        activeLocalAIRuns++;
        try {
            const conn = await detectAvailableOllamaModel(3000);
            const numCtx = Number(process.env.OLLAMA_NUM_CTX || 2048);
            const keepAlive = getOllamaKeepAlive();
            await axios.post(
                `${conn.baseUrl}/api/chat`,
                {
                    model: conn.model,
                    messages: [{ role: 'user', content: 'hai' }],
                    stream: false,
                    keep_alive: keepAlive,
                    options: {
                        num_predict: 1,
                        num_ctx: Number.isFinite(numCtx) ? numCtx : 2048,
                        temperature: 0
                    }
                },
                { timeout: 60_000 }
            );
            console.log(`✅ Ollama pre-warm siap (${conn.model} · keep_alive=${keepAlive})`);
            return { ok: true, model: conn.model };
        } catch (err) {
            console.warn(`⚠️ Pre-warm Ollama dilewati: ${err.message}`);
            return { ok: false, error: err.message };
        } finally {
            activeLocalAIRuns = Math.max(0, activeLocalAIRuns - 1);
        }
    });
}

export async function askLocalAI({
    chatId = null,
    prompt,
    historyPrompt = null,
    system = 'Kamu Stevia, cewek 21 tahun yang ngekos di Jakarta sambil kuliah dan freelance. Ngobrolnya santai pakai aku/kamu kayak cewek 21 tahun di WhatsApp (nggak baku, nggak ngelantur), langsung nyambung ke pesan terakhir.',
    maxTokens = 200,
    temperature = 0.38,
    maxSentences = 2,
    keepHistory = true,
    timeoutMs = 90_000,
    skipIfBusy = false,
    postProcessReply = null
}) {
    const cleanPrompt = String(prompt || '').trim();
    const cleanHistoryPrompt = String(historyPrompt || prompt || '').trim();
    if (!cleanPrompt) throw new Error('Pertanyaan kosong.');
    if (skipIfBusy && isLocalAIBusy()) {
        const busyErr = new Error('AI lokal sedang memproses permintaan lain.');
        busyErr.code = 'LOCAL_AI_BUSY';
        throw busyErr;
    }

    return enqueueLocalAI(async () => {
        activeLocalAIRuns++;
        try {
            let conn;
            try {
                conn = await detectAvailableOllamaModel(3000);
            } catch (err) {
                if (err.code === 'LOCAL_AI_NO_MODEL') throw err;
                const offline = new Error(
                    'AI lokal (Ollama) belum aktif di VPS. Install & jalankan dulu dengan:\n' +
                    'curl -fsSL https://ollama.com/install.sh | sh && ollama pull qwen2.5:7b'
                );
                offline.code = 'LOCAL_AI_OFFLINE';
                throw offline;
            }

            const now = Date.now();
            pruneHistory(now);

            const prevEntry = (keepHistory && chatId) ? chatHistory.get(chatId) : null;
            const prevMessages = prevEntry ? prevEntry.messages.slice(-HISTORY_MAX_MESSAGES) : [];

            const messages = [
                ...(system ? [{ role: 'system', content: system }] : []),
                ...prevMessages,
                { role: 'user', content: cleanPrompt }
            ];

            const numCtx = Number(process.env.OLLAMA_NUM_CTX || 2048);
            const response = await axios.post(
                `${conn.baseUrl}/api/chat`,
                {
                    model: conn.model,
                    messages,
                    stream: false,
                    keep_alive: getOllamaKeepAlive(),
                    options: {
                        num_predict: maxTokens,
                        num_ctx: Number.isFinite(numCtx) ? numCtx : 2048,
                        temperature,
                        top_p: 0.82,
                        top_k: 30,
                        repeat_penalty: 1.14
                    }
                },
                { timeout: timeoutMs }
            );

            let reply = String(response.data?.message?.content || '').trim();
            const sourceForIdCheck = `${cleanPrompt}\n${cleanHistoryPrompt}`;
            // Strip accidental role/speaker prefixes, wrapping quotes, elongated typos, and robotic/CS filler
            reply = reply
                .replace(/^(?:\[?\s*(?:dari\s+[^\]]+|stevia|stevi|assistant|ai|bot)\s*\]?\s*:\s*)+/i, '')
                .replace(/^\[?\s*(?:~\s*)?([a-zA-Z][a-zA-Z0-9_.\s]{0,22})\s*\]?\s*:\s+(?=\S)/, (full, prefix) => {
                    const p = String(prefix || '').trim().toLowerCase();
                    if (/^(?:catatan|contoh|tips|info|note|penting|hasil|langkah|jawab|jawaban|artinya|maksudnya|misal|misalnya|alasannya|solusi|saran|opsi|step|poin|bagian|bab|judul|tema|pesan)$/.test(p)) {
                        return full;
                    }
                    return '';
                })
                .replace(/@?\b\d{10,16}\b/g, (digits) => {
                    const rawNum = digits.replace(/^@/, '');
                    return sourceForIdCheck.includes(rawNum) ? digits : '';
                })
                .replace(/^(?:tentu(?:\s+saja)?|baiklah|dengan\s+senang\s+hati|pertanyaan\s+yang\s+bagus|wah,?\s+itu\s+(?:terdengar|kedengarannya))\s*[,!.]+\s*/i, '')
                .replace(/^["“]|["”]$/g, '')
                .replace(/([aiueo])\1{2,}/gi, '$1')
                .replace(/([bcdfghjklmnpqrstvwxyz])\1{2,}/gi, '$1')
                .replace(/\b(?:sebagai\s+(?:ai|model\s+bahasa|asisten(?:\s+virtual)?)|saya\s+(?:adalah|hanyalah)\s+(?:ai|bot|model\s+bahasa)|aku\s+(?:di\s+sini\s+untuk\s+(?:membantu|mendengarkan)|selalu\s+siap\s+membantu))[^.!?]*[.!?]?\s*/gi, '')
                .replace(/(?:maaf\s+(?:jika|kalau|bila)\s+ada\s+(?:yang\s+)?(?:salah\s+paham|kurang\s+berkenan|keliru)|aku\s+coba\s+(?:menjelaskan|jelasin)\s+ulang|kamu\s+juga\s+terlihat\s+sibuk)[^.!?]*[.!?]?\s*/gi, '')
                .replace(/\s*(?:apa ada yang bisa nambahin ngobrolan ini\??|ada yang bisa (?:saya|aku|stevia) bantu(?: hari ini)?\??|ada lagi yang (?:bisa|mau) (?:saya|aku) bantu\??|ada hal lain yang (?:bisa|ingin) (?:dibantu|ditanyakan)\??|ada yang ingin ditanyakan(?: lagi)?\??|kalau ada yang (?:ingin|mau) (?:kamu\s+)?(?:tanyakan|ceritakan|dibantu)[^.!?]*[.!?]?|semoga (?:membantu|harimu menyenangkan)[.!]?|jangan ragu untuk bertanya[.!]?|jangan sungkan[^.!?]*[.!?]?|kalau ada pertanyaan lain[^.!?]*[.!?]?)\s*$/i, '')
                .replace(/\bSaya\b/g, 'Aku')
                .replace(/\bsaya\b/g, 'aku')
                .replace(/\bAnda\b/g, 'kamu')
                .replace(/\banda\b/g, 'kamu')
                .replace(/^[,.\-–—:;\s]+/, '')
                .replace(/\s+/g, ' ')
                .trim();

            // Keep small-model casual replies grounded without splitting on abbreviations (Mr. A, Dr., dll.)
            if (maxSentences && maxSentences > 0) {
                const sentinel = '<<<DOT>>>';
                const safeText = reply.replace(/\b(Mr|Mrs|Ms|Dr|Prof|Hj|H|No|Tgl|Jl|St|dll|dsb)\./gi, `$1${sentinel}`);
                const sentences = safeText.match(/[^.!?]+[.!?]*/g);
                if (sentences && sentences.length > maxSentences) {
                    reply = sentences.slice(0, maxSentences).map(s => s.trim()).filter(Boolean).join(' ').trim();
                }
                reply = reply.replaceAll(sentinel, '.');
            }
            reply = reply.replace(/\s+/g, ' ').replace(/\s+([,!?.;:])/g, '$1').trim();
            if (typeof postProcessReply === 'function') {
                const processed = String(postProcessReply(reply) || '').trim();
                if (processed) reply = processed;
            }
            if (!reply) throw new Error('AI lokal mengembalikan jawaban kosong.');

            if (keepHistory && chatId) {
                const updated = [
                    ...prevMessages,
                    { role: 'user', content: cleanHistoryPrompt },
                    { role: 'assistant', content: reply }
                ].slice(-HISTORY_MAX_MESSAGES);
                chatHistory.set(chatId, { messages: updated, updatedAt: now });
            }

            return { reply, model: conn.model };
        } finally {
            activeLocalAIRuns = Math.max(0, activeLocalAIRuns - 1);
        }
    });
}

/**
 * Pencarian gambar tanpa API key (DuckDuckGo Safe Search -> fallback Wikimedia Commons).
 */
export async function searchImagesKeyless(query, limit = 15) {
    const clean = String(query || '').trim();
    if (!clean) return [];

    // 1. DuckDuckGo Images (p=1 safe search ON)
    try {
        const home = await axios.get(`https://duckduckgo.com/?q=${encodeURIComponent(clean)}`, {
            timeout: 12_000,
            headers: { 'User-Agent': BROWSER_UA }
        });
        const html = typeof home.data === 'string' ? home.data : '';
        const vqd = html.match(/vqd=(["']?)([\w-]+)\1/)?.[2];

        if (vqd) {
            const imgRes = await axios.get('https://duckduckgo.com/i.js', {
                timeout: 12_000,
                params: {
                    l: 'id-id',
                    o: 'json',
                    q: clean,
                    vqd,
                    f: ',,,',
                    p: '1'
                },
                headers: {
                    'User-Agent': BROWSER_UA,
                    'Referer': 'https://duckduckgo.com/'
                }
            });

            const list = Array.isArray(imgRes.data?.results) ? imgRes.data.results : [];
            const mapped = list
                .filter(item => item?.image && /^https?:\/\//i.test(item.image))
                .slice(0, limit)
                .map(item => ({
                    imageUrl: item.image,
                    title: item.title || clean,
                    source: item.url || item.source || 'DuckDuckGo'
                }));

            if (mapped.length) return mapped;
        }
    } catch (err) {
        console.warn('⚠️ DDG Images gagal, fallback ke Wikimedia Commons:', err.message);
    }

    // 2. Fallback Openverse API (free, keyless, safe)
    try {
        const ovRes = await axios.get('https://api.openverse.org/v1/images/', {
            timeout: 12_000,
            params: { q: clean, page_size: Math.min(limit, 20), mature: false },
            headers: { 'User-Agent': 'Stevia/1.0 (https://github.com/MrA-22/Mrabotnewv2)' }
        });
        const list = Array.isArray(ovRes.data?.results) ? ovRes.data.results : [];
        const mapped = list
            .filter(item => item?.url && /^https?:\/\//i.test(item.url))
            .slice(0, limit)
            .map(item => ({
                imageUrl: item.url,
                title: item.title || clean,
                source: item.foreign_landing_url || item.source || 'Openverse'
            }));
        if (mapped.length) return mapped;
    } catch (err) {
        console.warn('⚠️ Openverse gagal, fallback ke Wikimedia Commons:', err.message);
    }

    // 3. Fallback Wikimedia Commons API
    try {
        const wmRes = await axios.get('https://commons.wikimedia.org/w/api.php', {
            timeout: 12_000,
            params: {
                action: 'query',
                generator: 'search',
                gsrnamespace: 6,
                gsrsearch: `${clean} filetype:bitmap`,
                gsrlimit: limit,
                prop: 'imageinfo',
                iiprop: 'url|mime|size',
                format: 'json'
            },
            headers: { 'User-Agent': 'Stevia/1.0 (https://github.com/MrA-22/Mrabotnewv2)' }
        });

        const pages = Object.values(wmRes.data?.query?.pages || {});
        return pages
            .map(p => {
                const info = p?.imageinfo?.[0];
                if (!info?.url || !/^image\/(jpeg|png|webp)$/i.test(info.mime || '')) return null;
                return {
                    imageUrl: info.url,
                    title: String(p.title || clean).replace(/^File:/i, ''),
                    source: 'Wikimedia Commons'
                };
            })
            .filter(Boolean)
            .slice(0, limit);
    } catch (err) {
        console.warn('⚠️ Wikimedia Commons gagal:', err.message);
        return [];
    }
}

const WMO_ID_MAP = {
    0: 'Cerah',
    1: 'Cerah berawan',
    2: 'Berawan sebagian',
    3: 'Berawan / mendung',
    45: 'Berkabut',
    48: 'Kabut tebal',
    51: 'Gerimis ringan',
    53: 'Gerimis sedang',
    55: 'Gerimis lebat',
    61: 'Hujan ringan',
    63: 'Hujan sedang',
    65: 'Hujan lebat',
    66: 'Hujan dingin ringan',
    67: 'Hujan dingin lebat',
    71: 'Salju ringan',
    73: 'Salju sedang',
    75: 'Salju lebat',
    80: 'Hujan lokal ringan',
    81: 'Hujan lokal sedang',
    82: 'Hujan deras',
    95: 'Hujan badai petir',
    96: 'Badai petir disertai es',
    99: 'Badai petir hebat'
};

/**
 * Prakiraan cuaca real-time tanpa API key (Open-Meteo).
 */
export async function fetchWeatherKeyless(city) {
    const clean = String(city || '').trim();
    if (!clean) throw new Error('Nama kota kosong.');

    const geoRes = await axios.get('https://geocoding-api.open-meteo.com/v1/search', {
        timeout: 12_000,
        params: { name: clean, count: 1, language: 'id', format: 'json' }
    });
    const loc = geoRes.data?.results?.[0];
    if (!loc) {
        const notFound = new Error(`Kota "${clean}" tidak ditemukan.`);
        notFound.code = 'CITY_NOT_FOUND';
        throw notFound;
    }

    const wxRes = await axios.get('https://api.open-meteo.com/v1/forecast', {
        timeout: 12_000,
        params: {
            latitude: loc.latitude,
            longitude: loc.longitude,
            current: 'temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m',
            timezone: 'auto'
        }
    });

    const cur = wxRes.data?.current;
    if (!cur) throw new Error('Data cuaca tidak tersedia.');

    return {
        location: [loc.name, loc.admin1, loc.country].filter(Boolean).join(', '),
        temperature: cur.temperature_2m,
        humidity: cur.relative_humidity_2m,
        windSpeed: cur.wind_speed_10m,
        description: WMO_ID_MAP[cur.weather_code] || 'Cuaca berubah-ubah'
    };
}

/**
 * Pencarian lirik lagu tanpa API key (LRCLIB API).
 */
export async function searchLyricsKeyless(query) {
    const clean = String(query || '').trim();
    if (!clean) return null;

    const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, ' ').replace(/\s+/g, ' ').trim();
    const editDist = (a, b) => {
        const m = a.length;
        const n = b.length;
        if (!m) return n;
        if (!n) return m;
        const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
        for (let i = 0; i <= m; i++) dp[i][0] = i;
        for (let j = 0; j <= n; j++) dp[0][j] = j;
        for (let i = 1; i <= m; i++) {
            for (let j = 1; j <= n; j++) {
                const cost = a[i - 1] === b[j - 1] ? 0 : 1;
                dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
                if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
                    dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
                }
            }
        }
        return dp[m][n];
    };
    const fuzzyHas = (tok, wordSet) => {
        if (wordSet.has(tok)) return true;
        if (tok.length <= 4) return false;
        const maxDist = tok.length >= 7 ? 2 : 1;
        for (const w of wordSet) {
            if (Math.min(tok.length, w.length) <= 4) continue;
            if (Math.abs(tok.length - w.length) > maxDist) continue;
            if (editDist(tok, w) <= maxDist) return true;
        }
        return false;
    };
    const qNorm = norm(clean);
    const qTokens = qNorm.split(' ').filter(w => w.length >= 2);
    if (!qTokens.length) return null;

    const res = await axios.get('https://lrclib.net/api/search', {
        timeout: 12_000,
        params: { q: clean },
        headers: { 'User-Agent': 'Stevia/1.0' }
    });

    const list = Array.isArray(res.data) ? res.data : [];
    const withLyrics = list.filter(item => item?.plainLyrics && item.plainLyrics.trim().length > 20);
    if (!withLyrics.length) return null;

    let best = null;
    let bestScore = -1;

    for (const item of withLyrics) {
        const trackNorm = norm(item.trackName || '');
        const artistNorm = norm(item.artistName || '');
        const combinedNorm = `${trackNorm} ${artistNorm}`.trim();
        const combinedWords = new Set(combinedNorm.split(' ').filter(Boolean));
        const trackWords = new Set(trackNorm.split(' ').filter(Boolean));

        const hits = qTokens.filter(tok => fuzzyHas(tok, combinedWords)).length;
        const trackHits = qTokens.filter(tok => fuzzyHas(tok, trackWords)).length;
        const coverage = hits / qTokens.length;

        // Reject unrelated songs returned by LRCLIB fuzzy search
        if (qTokens.length === 1 && trackHits === 0) continue;
        if (qTokens.length <= 2 && coverage < 1.0) continue;
        if (qTokens.length >= 3 && coverage < 0.65) continue;

        let score = coverage * 100 + trackHits * 8;
        if (trackNorm === qNorm) score += 45;
        else if (trackNorm.includes(qNorm) || combinedNorm.includes(qNorm)) score += 22;
        if (item.syncedLyrics && item.syncedLyrics.trim().length > 20) score += 12;

        // Mild penalty for wildly longer titles (e.g. mashups/medleys)
        const extraWords = Math.max(0, trackWords.size - qTokens.length);
        score -= Math.min(18, extraWords * 3);

        if (score > bestScore) {
            bestScore = score;
            best = item;
        }
    }

    if (!best) return null;

    return {
        trackName: best.trackName || clean,
        artistName: best.artistName || '',
        lyrics: best.plainLyrics.trim(),
        syncedLyrics: String(best.syncedLyrics || '').trim(),
        duration: Number(best.duration || 0)
    };
}
