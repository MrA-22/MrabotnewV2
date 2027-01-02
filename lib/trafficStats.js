import fs from 'fs';
import path from 'path';

const STATS_FILE = path.resolve('./database/traffic_stats.json');
const WINDOW_MINUTES = 24 * 60;
const MINUTE_MS = 60_000;

let buckets = new Map();
let saveTimer = null;
let loaded = false;

function ensureLoaded() {
    if (loaded) return;
    loaded = true;
    try {
        if (!fs.existsSync(STATS_FILE)) return;
        const parsed = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8'));
        if (parsed && typeof parsed === 'object' && parsed.buckets && typeof parsed.buckets === 'object') {
            for (const [k, v] of Object.entries(parsed.buckets)) {
                const minuteKey = Number(k);
                if (!Number.isFinite(minuteKey)) continue;
                buckets.set(minuteKey, {
                    recv: Math.max(0, Number(v?.recv) || 0),
                    sent: Math.max(0, Number(v?.sent) || 0)
                });
            }
            pruneOldBuckets();
        }
    } catch {}
}

function pruneOldBuckets(now = Date.now()) {
    const cutoffMinute = Math.floor((now - WINDOW_MINUTES * MINUTE_MS) / MINUTE_MS);
    for (const minuteKey of buckets.keys()) {
        if (minuteKey < cutoffMinute) {
            buckets.delete(minuteKey);
        }
    }
}

function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        try {
            pruneOldBuckets();
            const dir = path.dirname(STATS_FILE);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            const serialized = {};
            for (const [k, v] of buckets.entries()) {
                serialized[k] = v;
            }
            const tmp = `${STATS_FILE}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify({ updatedAt: Date.now(), buckets: serialized }), 'utf8');
            fs.renameSync(tmp, STATS_FILE);
        } catch {}
    }, 5000);
    if (typeof saveTimer.unref === 'function') saveTimer.unref();
}

export function recordIncomingMessage(count = 1, now = Date.now()) {
    ensureLoaded();
    const n = Math.max(1, Math.floor(Number(count) || 1));
    const minuteKey = Math.floor(now / MINUTE_MS);
    const cur = buckets.get(minuteKey) || { recv: 0, sent: 0 };
    cur.recv += n;
    buckets.set(minuteKey, cur);
    pruneOldBuckets(now);
    scheduleSave();
}

export function recordOutgoingMessage(count = 1, now = Date.now()) {
    ensureLoaded();
    const n = Math.max(1, Math.floor(Number(count) || 1));
    const minuteKey = Math.floor(now / MINUTE_MS);
    const cur = buckets.get(minuteKey) || { recv: 0, sent: 0 };
    cur.sent += n;
    buckets.set(minuteKey, cur);
    pruneOldBuckets(now);
    scheduleSave();
}

export function getTrafficStats24h(now = Date.now()) {
    ensureLoaded();
    pruneOldBuckets(now);

    let sent24h = 0;
    let recv24h = 0;
    let peakPerMin = 0;
    let earliestMinute = null;

    for (const [minuteKey, v] of buckets.entries()) {
        const s = Math.max(0, Number(v?.sent) || 0);
        const r = Math.max(0, Number(v?.recv) || 0);
        sent24h += s;
        recv24h += r;
        const totalMin = s + r;
        if (totalMin > peakPerMin) peakPerMin = totalMin;
        if (earliestMinute === null || minuteKey < earliestMinute) earliestMinute = minuteKey;
    }

    const total24h = sent24h + recv24h;
    const currentMinute = Math.floor(now / MINUTE_MS);
    const spanMinutes = earliestMinute === null
        ? 1
        : Math.max(1, Math.min(WINDOW_MINUTES, currentMinute - earliestMinute + 1));
    const avgPerMin = total24h > 0 ? Number((total24h / spanMinutes).toFixed(2)) : 0;

    return {
        sent24h,
        recv24h,
        total24h,
        avgPerMin,
        peakPerMin,
        activeMinutes: buckets.size
    };
}
