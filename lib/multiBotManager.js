import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import qrcode from 'qrcode';
import pino from 'pino';
import {
    makeWASocket,
    Browsers,
    DisconnectReason,
    fetchLatestBaileysVersion,
    useMultiFileAuthState
} from '@whiskeysockets/baileys';
import { hashSecret, verifySecretHash, revokeUserSessionsForBot } from './authManager.js';
import { handleIncomingCallReject } from '../commands/ai.js';
import { rememberContactsBatch, rememberMessagePushName } from './contactCache.js';
import { rememberStatusPermission } from './AntiStatus.js';
import antiStatusMention from './AntiStatus.js';
import { getGroupConfig } from '../moduls/config.js';
import messageHandler from '../handlers/messageHandler.js';

const REGISTRY_FILE = path.resolve('./database/multibots.json');
const SESSIONS_BASE_DIR = path.resolve('./sessions');
const BOT_ID_PATTERN = /^bot_[0-9]{8,15}$/;
const PAIRING_COOLDOWN_MS = 20_000;

export const MULTIBOT_FEATURE_CATALOG = [
    { key: 'localAI', label: 'AI Lokal (Ollama)', desc: 'Ngobrol, auto-balas, dan nimbrung Stevia AI lokal', userEditableDefault: true },
    { key: 'voiceNote', label: 'Voice Note (TTS)', desc: 'Balasan suara natural & sapaan VN Stevia', userEditableDefault: true },
    { key: 'stt', label: 'Pendengar VN (STT)', desc: 'Transkripsi pesan suara masuk', userEditableDefault: true },
    { key: 'sing', label: 'Nyanyi (Seed-VC)', desc: 'Cover nyanyi akustik/piano (berat di CPU VPS)', userEditableDefault: false },
    { key: 'downloader', label: 'Downloader & Musik', desc: 'Perintah .media, .play, .vid, .apk, !lirik', userEditableDefault: true },
    { key: 'stickers', label: 'Stiker & Audio Stiker', desc: 'Perintah .stkr, .strss, .stmm, .stnim, .stkaudio, .stkmusik', userEditableDefault: true },
    { key: 'games', label: 'Game & Hiburan', desc: 'Tebak lagu, tebak gambar, slot, mancing, fam100, bucin', userEditableDefault: true },
    { key: 'groupModeration', label: 'Moderasi Grup', desc: 'Antilink, antibot, badword, antistatus, welcome, verifikasi', userEditableDefault: true },
    { key: 'callReject', label: 'Auto-Tolak Call/VC', desc: 'Tolak panggilan masuk otomatis + peringatan VN', userEditableDefault: true },
    { key: 'searchTools', label: 'Tools & Pencarian', desc: 'Gambar, cuaca, ceklink, shortlink, foto ke PDF', userEditableDefault: true },
    { key: 'allowUserDashboard', label: 'Izin Dashboard User', desc: 'Izinkan pemilik nomor login ke dashboard user', userEditableDefault: false },
    { key: 'allowUserFeatureToggle', label: 'Izin User Ubah Fitur Terpilih', desc: 'User boleh nyala/matiin fitur yang ditandai "User Boleh Atur"', userEditableDefault: false }
];

export const TOGGLEABLE_USER_FEATURE_KEYS = [
    'localAI',
    'voiceNote',
    'stt',
    'sing',
    'downloader',
    'stickers',
    'games',
    'groupModeration',
    'callReject',
    'searchTools'
];

export const DEFAULT_USER_EDITABLE_FEATURES = {
    localAI: true,
    voiceNote: true,
    stt: true,
    sing: false,
    downloader: true,
    stickers: true,
    games: true,
    groupModeration: true,
    callReject: true,
    searchTools: true
};

export const DEFAULT_MULTIBOT_FEATURES = {
    localAI: true,
    voiceNote: true,
    stt: true,
    sing: false,
    downloader: true,
    stickers: true,
    games: true,
    groupModeration: true,
    callReject: true,
    searchTools: true,
    allowUserDashboard: true,
    allowUserFeatureToggle: true
};

const subLogger = pino({ level: 'error' });

const runtimeMap = new Map();
let cachedBaileysVer = null;
let mainBotPhoneResolver = null;

export function setMainBotPhoneResolver(fn) {
    mainBotPhoneResolver = typeof fn === 'function' ? fn : null;
}

function getMainBotPhonesSet() {
    const out = new Set();
    if (!mainBotPhoneResolver) return out;
    try {
        const vals = mainBotPhoneResolver();
        const list = Array.isArray(vals) ? vals : [vals];
        for (const item of list) {
            const raw = String(item || '').split('@')[0].split(':')[0];
            const norm = normalizePhoneNumber(raw);
            if (norm) out.add(norm);
        }
    } catch {}
    return out;
}

function ensureDir(dir) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function writeJsonAtomic(filePath, data) {
    ensureDir(path.dirname(filePath));
    const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
}

export function getMaxMultiBots() {
    const raw = Number(process.env.MAX_MULTI_BOTS || 10);
    if (!Number.isFinite(raw) || raw < 1) return 10;
    return Math.min(100, Math.floor(raw));
}

export function normalizePhoneNumber(input = '') {
    let digits = String(input || '').replace(/[^\d]/g, '');
    if (!digits) return '';
    if (digits.startsWith('0')) {
        digits = '62' + digits.slice(1);
    }
    if (digits.length < 8 || digits.length > 15) return '';
    return digits;
}

export function buildBotId(phoneDigits) {
    const clean = normalizePhoneNumber(phoneDigits);
    if (!clean) return '';
    return `bot_${clean}`;
}

function resolveSessionDirSafe(botId) {
    if (!BOT_ID_PATTERN.test(String(botId || ''))) {
        throw new Error('ID sub-bot tidak valid.');
    }
    ensureDir(SESSIONS_BASE_DIR);
    const resolved = path.resolve(SESSIONS_BASE_DIR, botId);
    if (!resolved.startsWith(SESSIONS_BASE_DIR + path.sep)) {
        throw new Error('Lokasi sesi sub-bot tidak diizinkan.');
    }
    return resolved;
}

function generateAccessPin() {
    // 6-digit readable numeric PIN from CSPRNG
    return String(crypto.randomInt(100000, 999999));
}

function formatPairingCode(code = '') {
    const clean = String(code || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (clean.length === 8) return `${clean.slice(0, 4)}-${clean.slice(4)}`;
    return clean;
}

function loadRegistry() {
    try {
        if (fs.existsSync(REGISTRY_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'));
            if (parsed && typeof parsed === 'object' && Array.isArray(parsed.bots)) {
                let migrated = false;
                for (const b of parsed.bots) {
                    if (b && typeof b === 'object' && !b.userEditableFeatures) {
                        b.userEditableFeatures = { ...DEFAULT_USER_EDITABLE_FEATURES };
                        b.features = normalizeFeatures({ ...(b.features || {}), allowUserFeatureToggle: true });
                        migrated = true;
                    }
                }
                if (migrated) {
                    try { saveRegistry(parsed); } catch {}
                }
                return parsed;
            }
        }
    } catch {}
    return { bots: [] };
}

function saveRegistry(reg) {
    writeJsonAtomic(REGISTRY_FILE, reg);
}

function normalizeFeatures(input = {}) {
    const out = { ...DEFAULT_MULTIBOT_FEATURES };
    for (const key of Object.keys(DEFAULT_MULTIBOT_FEATURES)) {
        if (typeof input?.[key] === 'boolean') {
            out[key] = input[key];
        }
    }
    return out;
}

function normalizeUserEditable(input = {}) {
    const out = { ...DEFAULT_USER_EDITABLE_FEATURES };
    for (const key of TOGGLEABLE_USER_FEATURE_KEYS) {
        if (typeof input?.[key] === 'boolean') {
            out[key] = input[key];
        }
    }
    return out;
}

function normalizeUserDisabled(input = {}) {
    const out = {};
    for (const key of TOGGLEABLE_USER_FEATURE_KEYS) {
        if (input?.[key] === true) out[key] = true;
    }
    return out;
}

export function getBotRecord(botId) {
    const reg = loadRegistry();
    return reg.bots.find(b => b.id === botId) || null;
}

export function getBotRecordByPhone(phoneInput) {
    const phone = normalizePhoneNumber(phoneInput);
    if (!phone) return null;
    const id = buildBotId(phone);
    return getBotRecord(id);
}

export function getBotRecordByOwnerJid(jids = []) {
    const list = (Array.isArray(jids) ? jids : [jids])
        .map(j => String(j || '').split(':')[0].trim().toLowerCase())
        .filter(Boolean);
    if (!list.length) return null;
    const reg = loadRegistry();
    return reg.bots.find(b => {
        const ownerNorm = String(b.ownerJid || '').split(':')[0].trim().toLowerCase();
        if (ownerNorm && list.includes(ownerNorm)) return true;
        const phoneNorm = String(b.phone || '').trim();
        return phoneNorm && list.some(j => j.startsWith(phoneNorm + '@'));
    }) || null;
}

export function getEffectiveFeatures(botRecord) {
    const ownerFeatures = normalizeFeatures(botRecord?.features);
    const userEditable = normalizeUserEditable(botRecord?.userEditableFeatures);
    const userDisabled = normalizeUserDisabled(botRecord?.userDisabled);
    const effective = { ...ownerFeatures };
    if (ownerFeatures.allowUserFeatureToggle) {
        for (const key of TOGGLEABLE_USER_FEATURE_KEYS) {
            if (userEditable[key] && userDisabled[key] === true) {
                effective[key] = false;
            }
        }
    }
    return effective;
}

function getOrCreateRuntime(botId) {
    let rt = runtimeMap.get(botId);
    if (!rt) {
        rt = {
            sock: null,
            starting: false,
            manualStop: false,
            reconnectTimer: null,
            status: 'offline',
            qrRaw: '',
            pairingCode: '',
            pairingCodeRaw: '',
            pairingRequestedAt: 0,
            lastError: '',
            accountName: '',
            lastConnectedAt: null,
            groups: [],
            groupMetaCache: {}
        };
        runtimeMap.set(botId, rt);
    }
    return rt;
}

function serializeBot(record, includeGroups = false) {
    const rt = runtimeMap.get(record.id) || {};
    const ownerFeatures = normalizeFeatures(record.features);
    const userEditableFeatures = normalizeUserEditable(record.userEditableFeatures);
    const userDisabled = normalizeUserDisabled(record.userDisabled);
    const effectiveFeatures = getEffectiveFeatures(record);
    const isConnected = Boolean(rt.sock?.user);
    const groups = Array.isArray(rt.groups) ? rt.groups : [];
    const usersCount = groups.reduce((sum, g) => sum + (Number(g.size) || 0), 0);
    return {
        id: record.id,
        phone: record.phone,
        displayName: record.displayName || record.phone,
        ownerJid: record.ownerJid || '',
        active: Boolean(record.active),
        status: isConnected ? 'connected' : (rt.status || (record.active ? 'starting' : 'offline')),
        connected: isConnected,
        whatsappConnected: isConnected,
        accountName: rt.accountName || rt.sock?.user?.name || '',
        pairingCode: isConnected ? '' : (rt.pairingCode || ''),
        pairingCodeRaw: isConnected ? '' : (rt.pairingCodeRaw || ''),
        pairingCodeAt: rt.pairingRequestedAt || null,
        hasQr: Boolean(!isConnected && rt.qrRaw),
        lastError: isConnected ? '' : (rt.lastError || ''),
        createdAt: record.createdAt || null,
        lastConnectedAt: rt.lastConnectedAt || record.lastConnectedAt || null,
        groupsCount: isConnected ? groups.length : (groups.length || Number(record.groupsCount) || 0),
        usersCount: isConnected ? usersCount : (usersCount || Number(record.usersCount) || 0),
        features: ownerFeatures,
        userEditableFeatures,
        userDisabled,
        effectiveFeatures,
        ...(includeGroups ? { groups } : {})
    };
}

export function listSubBots() {
    const reg = loadRegistry();
    return reg.bots.map(b => serializeBot(b, false));
}

export async function getSubBotDetail(botId, { includeQr = true, includeGroups = true } = {}) {
    const record = getBotRecord(botId);
    if (!record) return null;
    const rt = runtimeMap.get(botId);
    if (includeGroups && rt?.sock?.user && (!rt.groupsLastFetchedAt || (Date.now() - rt.groupsLastFetchedAt) > 30000)) {
        await Promise.race([
            refreshSubBotGroups(botId, rt.sock).catch(() => {}),
            new Promise(r => setTimeout(r, 3500))
        ]);
    }
    const freshRecord = getBotRecord(botId) || record;
    const base = serializeBot(freshRecord, includeGroups);
    let qrDataUrl = null;
    if (includeQr && rt?.qrRaw && !rt?.sock?.user) {
        try {
            qrDataUrl = await qrcode.toDataURL(rt.qrRaw);
        } catch {}
    }
    return { ...base, qrDataUrl };
}

export function verifyUserCredentials(phoneInput, pinInput) {
    const phone = normalizePhoneNumber(phoneInput);
    const pin = String(pinInput || '').trim();
    if (!phone || !pin) return null;
    const record = getBotRecordByPhone(phone);
    if (!record) return null;
    const features = normalizeFeatures(record.features);
    if (!features.allowUserDashboard) return null;
    if (!verifySecretHash(pin, record.accessSalt, record.accessHash)) return null;
    return {
        botId: record.id,
        phone: record.phone,
        displayName: record.displayName || record.phone
    };
}

export function ensureSubBotRecord({ phone, ownerJid = '', displayName = '', initialFeatures = null, regeneratePin = false }) {
    const cleanPhone = normalizePhoneNumber(phone);
    if (!cleanPhone) {
        return { ok: false, error: 'Nomor WhatsApp tidak valid (gunakan format 628xxx atau 08xxx).' };
    }
    const botId = buildBotId(cleanPhone);
    const reg = loadRegistry();
    let existing = reg.bots.find(b => b.id === botId);
    if (!existing && getMainBotPhonesSet().has(cleanPhone)) {
        return { ok: false, error: 'Nomor ini sedang dipakai sebagai Bot Utama. Gunakan nomor WhatsApp lain untuk menjadi sub-bot.' };
    }
    let issuedPin = null;
    let isNew = false;

    if (!existing) {
        if (reg.bots.length >= getMaxMultiBots()) {
            return { ok: false, error: `Batas maksimal ${getMaxMultiBots()} bot sudah tercapai.` };
        }
        issuedPin = generateAccessPin();
        const { salt, hash } = hashSecret(issuedPin);
        existing = {
            id: botId,
            phone: cleanPhone,
            displayName: String(displayName || '').trim().slice(0, 60) || cleanPhone,
            ownerJid: String(ownerJid || '').trim(),
            active: true,
            features: normalizeFeatures(initialFeatures || DEFAULT_MULTIBOT_FEATURES),
            userEditableFeatures: { ...DEFAULT_USER_EDITABLE_FEATURES },
            userDisabled: {},
            accessSalt: salt,
            accessHash: hash,
            createdAt: new Date().toISOString(),
            lastConnectedAt: null,
            groupsCount: 0,
            usersCount: 0
        };
        reg.bots.push(existing);
        saveRegistry(reg);
        isNew = true;
    } else {
        let dirty = false;
        if (ownerJid && !existing.ownerJid) {
            existing.ownerJid = String(ownerJid).trim();
            dirty = true;
        }
        if (displayName && displayName.trim()) {
            existing.displayName = String(displayName).trim().slice(0, 60);
            dirty = true;
        }
        if (regeneratePin) {
            issuedPin = generateAccessPin();
            const { salt, hash } = hashSecret(issuedPin);
            existing.accessSalt = salt;
            existing.accessHash = hash;
            dirty = true;
        }
        if (dirty) saveRegistry(reg);
    }

    return { ok: true, bot: existing, isNew, issuedPin };
}

export function resetSubBotPin(botId) {
    const reg = loadRegistry();
    const record = reg.bots.find(b => b.id === botId);
    if (!record) return { ok: false, error: 'Sub-bot tidak ditemukan.' };
    const newPin = generateAccessPin();
    const { salt, hash } = hashSecret(newPin);
    record.accessSalt = salt;
    record.accessHash = hash;
    saveRegistry(reg);
    revokeUserSessionsForBot(botId);
    return { ok: true, botId, phone: record.phone, pin: newPin };
}

export function updateSubBotFeaturesByOwner(botId, featurePatch = {}, userEditablePatch = {}) {
    const reg = loadRegistry();
    const record = reg.bots.find(b => b.id === botId);
    if (!record) return { ok: false, error: 'Sub-bot tidak ditemukan.' };
    const nextFeatures = normalizeFeatures(record.features);
    for (const [k, v] of Object.entries(featurePatch || {})) {
        if (Object.prototype.hasOwnProperty.call(DEFAULT_MULTIBOT_FEATURES, k) && typeof v === 'boolean') {
            nextFeatures[k] = v;
        }
    }
    const nextEditable = normalizeUserEditable(record.userEditableFeatures);
    for (const [k, v] of Object.entries(userEditablePatch || {})) {
        if (TOGGLEABLE_USER_FEATURE_KEYS.includes(k) && typeof v === 'boolean') {
            nextEditable[k] = v;
        }
    }
    record.features = nextFeatures;
    record.userEditableFeatures = nextEditable;
    saveRegistry(reg);
    const rt = runtimeMap.get(botId);
    if (rt?.sock) {
        rt.sock._botFeatures = getEffectiveFeatures(record);
    }
    if (!nextFeatures.allowUserDashboard) {
        revokeUserSessionsForBot(botId);
    }
    return { ok: true, bot: serializeBot(record, false) };
}

export function updateSubBotFeaturesByUser(botId, userPatch = {}) {
    const reg = loadRegistry();
    const record = reg.bots.find(b => b.id === botId);
    if (!record) return { ok: false, error: 'Sub-bot tidak ditemukan.' };
    const ownerFeatures = normalizeFeatures(record.features);
    const userEditable = normalizeUserEditable(record.userEditableFeatures);
    if (!ownerFeatures.allowUserFeatureToggle) {
        return { ok: false, error: 'Owner belum mengizinkan perubahan fitur mandiri dari dashboard user.' };
    }
    const nextDisabled = normalizeUserDisabled(record.userDisabled);
    let updatedCount = 0;
    let blockedLocked = false;
    for (const [k, enabled] of Object.entries(userPatch || {})) {
        if (!TOGGLEABLE_USER_FEATURE_KEYS.includes(k) || typeof enabled !== 'boolean') continue;
        if (!ownerFeatures[k] || !userEditable[k]) {
            blockedLocked = true;
            continue;
        }
        if (enabled) {
            delete nextDisabled[k];
        } else {
            nextDisabled[k] = true;
        }
        updatedCount++;
    }
    if (updatedCount === 0 && blockedLocked) {
        return { ok: false, error: 'Fitur ini dikunci oleh Owner dan tidak dapat diubah dari dashboard user.' };
    }
    record.userDisabled = nextDisabled;
    saveRegistry(reg);
    const rt = runtimeMap.get(botId);
    if (rt?.sock) {
        rt.sock._botFeatures = getEffectiveFeatures(record);
    }
    return { ok: true, bot: serializeBot(record, false) };
}

async function getBaileysVersionCached() {
    if (cachedBaileysVer) return cachedBaileysVer;
    try {
        const latest = await Promise.race([
            fetchLatestBaileysVersion(),
            new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000))
        ]);
        if (latest?.version) cachedBaileysVer = latest.version;
    } catch {}
    return cachedBaileysVer;
}

function clearBotReconnect(rt) {
    if (rt.reconnectTimer) {
        clearTimeout(rt.reconnectTimer);
        rt.reconnectTimer = null;
    }
}

function setRecordActiveState(botId, active, patch = {}) {
    const reg = loadRegistry();
    const record = reg.bots.find(b => b.id === botId);
    if (!record) return;
    record.active = Boolean(active);
    Object.assign(record, patch);
    saveRegistry(reg);
}

export function stopSubBot(botId, { keepActiveFlag = false } = {}) {
    const rt = getOrCreateRuntime(botId);
    rt.manualStop = true;
    rt.qrRaw = '';
    rt.pairingCode = '';
    rt.pairingCodeRaw = '';
    clearBotReconnect(rt);
    if (!keepActiveFlag) setRecordActiveState(botId, false);
    if (rt.sock) {
        const old = rt.sock;
        rt.sock = null;
        try { old.ev.removeAllListeners(); } catch {}
        try { old.end(new Error('Stopped via manager')); } catch {}
    }
    rt.status = 'offline';
    return { ok: true, botId };
}

export async function resetSubBotSession(botId, { restart = false, mode = 'qr', onPairingCode = null } = {}) {
    const record = getBotRecord(botId);
    if (!record) return { ok: false, error: 'Sub-bot tidak ditemukan.' };
    stopSubBot(botId, { keepActiveFlag: restart });
    const sessionDir = resolveSessionDirSafe(botId);
    try {
        fs.rmSync(sessionDir, { recursive: true, force: true });
        fs.mkdirSync(sessionDir, { recursive: true });
    } catch {}
    const rt = getOrCreateRuntime(botId);
    rt.groups = [];
    rt.lastError = '';
    if (restart) {
        return startSubBot(botId, { mode, onPairingCode });
    }
    return { ok: true, botId };
}

export function deleteSubBot(botId) {
    const reg = loadRegistry();
    const idx = reg.bots.findIndex(b => b.id === botId);
    if (idx === -1) return { ok: false, error: 'Sub-bot tidak ditemukan.' };
    stopSubBot(botId, { keepActiveFlag: true });
    try {
        const sessionDir = resolveSessionDirSafe(botId);
        fs.rmSync(sessionDir, { recursive: true, force: true });
    } catch {}
    reg.bots.splice(idx, 1);
    saveRegistry(reg);
    runtimeMap.delete(botId);
    revokeUserSessionsForBot(botId);
    return { ok: true, botId };
}

async function refreshSubBotGroups(botId, sock) {
    const rt = runtimeMap.get(botId);
    if (!rt || !sock?.user || rt.sock !== sock) return [];
    try {
        const all = await sock.groupFetchAllParticipating();
        const list = Object.entries(all || {})
            .filter(([id]) => String(id).endsWith('@g.us'))
            .map(([id, meta]) => {
                if (meta && typeof meta === 'object') {
                    rt.groupMetaCache[id] = meta;
                }
                return {
                    id,
                    name: meta?.subject || id,
                    size: Array.isArray(meta?.participants) ? meta.participants.length : (Number(meta?.size) || 0)
                };
            })
            .sort((a, b) => String(a.name).localeCompare(String(b.name), 'id'));
        rt.groups = list;
        rt.groupsLastFetchedAt = Date.now();
        const usersCount = list.reduce((sum, g) => sum + g.size, 0);
        setRecordActiveState(botId, true, { groupsCount: list.length, usersCount });
        return list;
    } catch {
        return rt.groups || [];
    }
}

export async function refreshSubBotGroupsById(botId) {
    const record = getBotRecord(botId);
    if (!record) return { ok: false, error: 'Sub-bot tidak ditemukan.' };
    const rt = runtimeMap.get(botId);
    if (!rt?.sock?.user) {
        return { ok: false, error: 'Sub-bot belum terhubung ke WhatsApp.' };
    }
    await refreshSubBotGroups(botId, rt.sock);
    return { ok: true, bot: serializeBot(getBotRecord(botId) || record, true) };
}

export async function startSubBot(botId, { mode = 'qr', onPairingCode = null } = {}) {
    const record = getBotRecord(botId);
    if (!record) return { ok: false, error: 'Sub-bot tidak ditemukan.' };
    const rt = getOrCreateRuntime(botId);

    if (mode === 'pairing' && rt.sock?.user) {
        return { ok: true, alreadyConnected: true, bot: serializeBot(record, false) };
    }
    if (mode === 'pairing' && rt.pairingRequestedAt && (Date.now() - rt.pairingRequestedAt) < PAIRING_COOLDOWN_MS && rt.pairingCode) {
        return {
            ok: true,
            pairingCode: rt.pairingCode,
            pairingCodeRaw: rt.pairingCodeRaw,
            bot: serializeBot(record, false)
        };
    }

    if (rt.starting) {
        return { ok: true, starting: true, bot: serializeBot(record, false) };
    }

    // If switching to pairing mode while an unpaired socket exists, restart cleanly to issue pairing code
    if (mode === 'pairing' && rt.sock && !rt.sock.user) {
        stopSubBot(botId, { keepActiveFlag: true });
    } else if (rt.sock?.user && mode !== 'pairing') {
        return { ok: true, alreadyConnected: true, bot: serializeBot(record, false) };
    }

    rt.manualStop = false;
    rt.starting = true;
    rt.lastError = '';
    rt.status = mode === 'pairing' ? 'pairing' : 'starting';
    rt.pairingCode = '';
    rt.pairingCodeRaw = '';
    rt.qrRaw = '';
    clearBotReconnect(rt);
    setRecordActiveState(botId, true);

    try {
        const sessionDir = resolveSessionDirSafe(botId);
        ensureDir(sessionDir);
        // Clean leftover unregistered creds before issuing a fresh pairing code so Noise keys match
        if (mode === 'pairing') {
            try {
                const credsFile = path.join(sessionDir, 'creds.json');
                if (fs.existsSync(credsFile)) {
                    const existingCreds = JSON.parse(fs.readFileSync(credsFile, 'utf8'));
                    if (!existingCreds?.registered) {
                        fs.rmSync(sessionDir, { recursive: true, force: true });
                        ensureDir(sessionDir);
                    }
                }
            } catch {}
        }
        const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
        const version = await getBaileysVersionCached();

        if (rt.manualStop) {
            rt.starting = false;
            return { ok: false, error: 'Sub-bot dihentikan sebelum selesai mulai.' };
        }

        const currentSock = makeWASocket({
            ...(version ? { version } : {}),
            logger: subLogger,
            auth: state,
            browser: Browsers.ubuntu('Chrome'),
            connectTimeoutMs: 60000,
            defaultQueryTimeoutMs: 60000,
            keepAliveIntervalMs: 25000,
            retryRequestDelayMs: 500,
            markOnlineOnConnect: false,
            syncFullHistory: false,
            emitOwnEvents: false,
            cachedGroupMetadata: async (jid) => rt.groupMetaCache[jid],
            generateHighQualityLinkPreview: false
        });

        const botContext = {
            isSubBot: true,
            botId,
            phone: record.phone,
            getFeatures: () => {
                const live = getBotRecord(botId);
                return getEffectiveFeatures(live || record);
            }
        };
        currentSock._botContext = botContext;
        currentSock._botFeatures = botContext.getFeatures();

        rt.sock = currentSock;
        rt.starting = false;

        let pairingIssued = false;
        const issuePairingCodeIfNeeded = async () => {
            if (mode !== 'pairing' || pairingIssued || state.creds?.registered || currentSock.user) return;
            pairingIssued = true;
            try {
                await new Promise(r => setTimeout(r, 1500));
                if (rt.sock !== currentSock || rt.manualStop || currentSock.user) return;
                console.log(`🔑 [MultiBot:${botId}] Meminta kode pairing untuk +${record.phone}`);
                const rawCode = await currentSock.requestPairingCode(record.phone);
                const formatted = formatPairingCode(rawCode);
                rt.pairingCodeRaw = String(rawCode || '').trim().toUpperCase();
                rt.pairingCode = formatted;
                rt.pairingRequestedAt = Date.now();
                rt.status = 'pairing';
                console.log(`✅ [MultiBot:${botId}] Kode pairing siap untuk +${record.phone}`);
                if (typeof onPairingCode === 'function') {
                    await Promise.resolve(onPairingCode({
                        botId,
                        phone: record.phone,
                        code: formatted,
                        rawCode: rt.pairingCodeRaw
                    })).catch(() => {});
                }
            } catch (err) {
                pairingIssued = false;
                rt.lastError = err?.message || 'Gagal meminta kode pairing WhatsApp.';
                rt.status = 'error';
            }
        };

        let credsChain = Promise.resolve();
        currentSock.ev.on('creds.update', () => {
            credsChain = credsChain.then(() => saveCreds()).catch(() => {});
        });

        currentSock.ev.on('connection.update', async (update) => {
            if (rt.sock !== currentSock) return;
            const { connection, lastDisconnect, qr } = update;

            if (qr) {
                if (mode === 'pairing' && !state.creds?.registered) {
                    await issuePairingCodeIfNeeded();
                } else {
                    rt.qrRaw = qr;
                    rt.status = 'qr';
                }
            }

            if (connection === 'open') {
                rt.qrRaw = '';
                rt.pairingCode = '';
                rt.pairingCodeRaw = '';
                rt.lastError = '';
                rt.status = 'connected';
                rt.accountName = currentSock.user?.name || record.phone;
                rt.lastConnectedAt = new Date().toISOString();
                setRecordActiveState(botId, true, { lastConnectedAt: rt.lastConnectedAt });
                console.log(`✅ [MultiBot:${botId}] Terhubung sebagai ${rt.accountName}`);
                const gTimer = setTimeout(() => refreshSubBotGroups(botId, currentSock).catch(() => {}), 1500);
                if (typeof gTimer.unref === 'function') gTimer.unref();
            }

            if (connection === 'close') {
                rt.sock = null;
                const statusCode = Number(lastDisconnect?.error?.output?.statusCode || 0);
                if (rt.manualStop) {
                    rt.status = 'offline';
                    return;
                }
                if (statusCode === DisconnectReason.loggedOut || statusCode === 401) {
                    rt.status = 'logged_out';
                    rt.lastError = 'Sesi WhatsApp keluar (401). Silakan tautkan ulang.';
                    try {
                        fs.rmSync(resolveSessionDirSafe(botId), { recursive: true, force: true });
                        fs.mkdirSync(resolveSessionDirSafe(botId), { recursive: true });
                    } catch {}
                    setRecordActiveState(botId, false);
                    return;
                }
                if (statusCode === DisconnectReason.connectionReplaced || statusCode === 440) {
                    rt.status = 'offline';
                    rt.lastError = 'Sesi dipakai perangkat/proses lain (440).';
                    setRecordActiveState(botId, false);
                    return;
                }
                rt.status = 'starting';
                rt.lastError = `Menghubungkan ulang (${statusCode || 'closed'})`;
                rt.reconnectTimer = setTimeout(() => {
                    rt.reconnectTimer = null;
                    startSubBot(botId, { mode: state.creds?.registered ? 'qr' : mode }).catch(() => {});
                }, 5000);
                if (typeof rt.reconnectTimer.unref === 'function') rt.reconnectTimer.unref();
            }
        });

        // Also trigger pairing quickly even if WA emits connecting before qr
        if (mode === 'pairing' && !state.creds?.registered) {
            const pTimer = setTimeout(() => {
                issuePairingCodeIfNeeded().catch(() => {});
            }, 2200);
            if (typeof pTimer.unref === 'function') pTimer.unref();
        }

        currentSock.ev.on('call', async (callEvents) => {
            if (!Array.isArray(callEvents)) return;
            const liveFeatures = botContext.getFeatures();
            if (!liveFeatures.callReject) return;
            for (const call of callEvents) {
                if (!call?.id || !call?.from || call.status !== 'offer') continue;
                try {
                    await currentSock.rejectCall(call.id, call.from);
                } catch {}
                if (liveFeatures.voiceNote || liveFeatures.localAI) {
                    handleIncomingCallReject({ sock: currentSock, call }).catch(() => {});
                }
            }
        });

        currentSock.ev.on('contacts.upsert', (contacts) => {
            try { rememberContactsBatch(contacts); } catch {}
        });
        currentSock.ev.on('contacts.update', (contacts) => {
            try { rememberContactsBatch(contacts); } catch {}
        });
        currentSock.ev.on('groups.upsert', () => {
            refreshSubBotGroups(botId, currentSock).catch(() => {});
        });
        currentSock.ev.on('groups.update', () => {
            refreshSubBotGroups(botId, currentSock).catch(() => {});
        });

        currentSock.ev.on('messages.upsert', async ({ messages }) => {
            if (!Array.isArray(messages) || !messages.length) return;
            for (const msg of messages) {
                if (!msg?.message) continue;
                try { rememberMessagePushName(msg); } catch {}
                try { rememberStatusPermission(msg); } catch {}

                const remoteJid = msg.key?.remoteJid || '';
                if (!remoteJid || remoteJid === 'status@broadcast' || remoteJid.endsWith('@newsletter') || remoteJid.endsWith('@broadcast')) {
                    continue;
                }
                const hasGroupStatus = Boolean(
                    msg.isGroupStatus ||
                    msg.message?.groupStatusMentionMessage ||
                    msg.message?.groupStatusMessageV2 ||
                    msg.message?.groupStatusMessage ||
                    msg.message?.ephemeralMessage?.message?.groupStatusMentionMessage
                );
                if (!hasGroupStatus && msg.key?.fromMe && !msg.message?.conversation) continue;

                const liveFeatures = botContext.getFeatures();
                currentSock._botFeatures = liveFeatures;

                try {
                    if (liveFeatures.groupModeration) {
                        await antiStatusMention({
                            sock: currentSock,
                            msg,
                            groupConfig: getGroupConfig()
                        });
                    }
                    await messageHandler(msg, currentSock, botContext);
                } catch (err) {
                    console.warn(`⚠️ [MultiBot:${botId}] Handler error:`, err?.message || err);
                }
            }
        });

        if (mode === 'pairing' && !state.creds?.registered) {
            // Wait up to 8s so callers (WA command / dashboard API) get the pairing code immediately
            const waitStart = Date.now();
            while (Date.now() - waitStart < 8500) {
                if (rt.pairingCode || rt.sock?.user || (rt.status === 'error' && rt.lastError)) break;
                await new Promise(r => setTimeout(r, 250));
            }
        }

        return {
            ok: true,
            pairingCode: rt.pairingCode || '',
            pairingCodeRaw: rt.pairingCodeRaw || '',
            bot: serializeBot(getBotRecord(botId) || record, false)
        };
    } catch (err) {
        rt.starting = false;
        rt.status = 'error';
        rt.lastError = err?.message || 'Gagal memulai sub-bot.';
        return { ok: false, error: rt.lastError };
    }
}

export async function bootActiveSubBots() {
    const reg = loadRegistry();
    const activeBots = reg.bots.filter(b => b.active);
    for (const bot of activeBots) {
        try {
            const sessionDir = resolveSessionDirSafe(bot.id);
            const hasCreds = fs.existsSync(path.join(sessionDir, 'creds.json'));
            if (!hasCreds) continue;
            await startSubBot(bot.id, { mode: 'qr' });
        } catch (err) {
            console.warn(`⚠️ [MultiBot:${bot.id}] Gagal auto-start:`, err?.message || err);
        }
    }
}

export function shutdownAllSubBots() {
    for (const [botId] of runtimeMap.entries()) {
        stopSubBot(botId, { keepActiveFlag: true });
    }
}

export function getMultiBotSummary() {
    const list = listSubBots();
    const maxBots = getMaxMultiBots();
    return {
        total: list.length,
        max: maxBots,
        maxBots,
        connected: list.filter(b => b.connected || b.whatsappConnected).length,
        aiEnabled: list.filter(b => b.features?.localAI).length,
        pairingCount: list.filter(b => b.status === 'pairing' || b.status === 'qr').length
    };
}
