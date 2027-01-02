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
import messageHandler, { extractCleanMessageText } from '../handlers/messageHandler.js';
import { normalizeVoiceProfile } from './tts.js';

const REGISTRY_FILE = path.resolve('./database/multibots.json');
const SESSIONS_BASE_DIR = path.resolve('./sessions');
const BOT_ID_PATTERN = /^bot_[0-9]{8,15}$/;
const PAIRING_COOLDOWN_MS = 20_000;

export const MULTIBOT_FEATURE_CATALOG = [
    { key: 'localAI', label: 'AI Lokal (Ollama)', desc: 'Ngobrol, auto-balas, dan nimbrung Stevia AI lokal' },
    { key: 'voiceNote', label: 'Voice Note (TTS)', desc: 'Balasan suara natural & sapaan VN Stevia' },
    { key: 'stt', label: 'Pendengar VN (STT)', desc: 'Transkripsi pesan suara masuk' },
    { key: 'sing', label: 'Nyanyi (Seed-VC)', desc: 'Cover nyanyi akustik/piano (berat di CPU VPS)' },
    { key: 'downloader', label: 'Downloader & Musik', desc: 'Perintah .media, .play, .vid, .apk, !lirik' },
    { key: 'stickers', label: 'Stiker & Audio Stiker', desc: 'Perintah .stkr, .strss, .strsscute, .strssbadas, .stmm, .stnim, .stkaudio' },
    { key: 'games', label: 'Game & Hiburan', desc: 'Tebak lagu, tebak gambar, slot, mancing, fam100, bucin' },
    { key: 'groupModeration', label: 'Moderasi Grup', desc: 'Antilink, antibot, badword, antistatus, welcome, verifikasi' },
    { key: 'callReject', label: 'Auto-Tolak Call/VC', desc: 'Tolak panggilan masuk otomatis + peringatan VN' },
    { key: 'searchTools', label: 'Tools & Pencarian', desc: 'Gambar, cuaca, ceklink, shortlink, foto ke PDF' },
    { key: 'allowUserDashboard', label: 'Izin Dashboard User', desc: 'Izinkan pemilik nomor login ke dashboard user' }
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
    localAI: false,
    voiceNote: false,
    stt: false,
    sing: false,
    downloader: false,
    stickers: false,
    games: false,
    groupModeration: false,
    callReject: false,
    searchTools: false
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
    allowUserFeatureToggle: false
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

export function normalizeBotName(raw = '') {
    const cleaned = String(raw || '')
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 32);
    return cleaned || 'Stevia';
}

function resolveSessionDirSafe(botId) {
    if (!BOT_ID_PATTERN.test(String(botId || ''))) {
        throw new Error('ID bot tidak valid.');
    }
    ensureDir(SESSIONS_BASE_DIR);
    const resolved = path.resolve(SESSIONS_BASE_DIR, botId);
    if (!resolved.startsWith(SESSIONS_BASE_DIR + path.sep)) {
        throw new Error('Lokasi sesi bot tidak diizinkan.');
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
            if (ownerFeatures[key] !== false && userEditable[key] && userDisabled[key]) {
                effective[key] = false;
            }
        }
    }
    return effective;
}

export function isSteviaPanelEnabledForBot(botOrFeatures) {
    const f = botOrFeatures?.effectiveFeatures || botOrFeatures?.features || botOrFeatures || {};
    const steviaOn = f.localAI !== false;
    const voiceOrSingOn = (f.voiceNote !== false) || (f.sing === true);
    return Boolean(steviaOn && voiceOrSingOn);
}

function sanitizeGroupList(list = []) {
    if (!Array.isArray(list)) return [];
    const byId = new Map();
    for (const item of list) {
        const id = String(item?.id || '').trim();
        if (!id || !id.endsWith('@g.us')) continue;
        byId.set(id, {
            id,
            name: String(item?.name || item?.subject || id).trim() || id,
            size: Math.max(0, Number(item?.size ?? (Array.isArray(item?.participants) ? item.participants.length : 0)) || 0)
        });
    }
    return Array.from(byId.values()).sort((a, b) => String(a.name).localeCompare(String(b.name), 'id'));
}

function formatPairingError(err) {
    const rawMsg = String(err?.message || '').trim();
    const statusCode = Number(err?.output?.statusCode || err?.data || 0);
    if (/rate[-_\s]?overlimit/i.test(rawMsg) || statusCode === 429) {
        return 'WhatsApp membatasi sementara permintaan kode pairing untuk nomor ini (rate-overlimit / 429). Tunggu beberapa menit sebelum coba lagi, atau tautkan pakai QR (.jadibotqr / Dashboard User).';
    }
    if (/bad[-_\s]?request/i.test(rawMsg) || statusCode === 400) {
        return 'Permintaan kode pairing ditolak WhatsApp (bad-request). Pastikan nomor benar dan aktif di WhatsApp.';
    }
    return rawMsg || 'Gagal meminta kode pairing WhatsApp.';
}

function getOrCreateRuntime(botId) {
    let rt = runtimeMap.get(botId);
    if (!rt) {
        const savedRecord = getBotRecord(botId);
        const savedGroups = sanitizeGroupList(savedRecord?.groups);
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
            pendingPairingCallback: null,
            pendingPairingCallbackAt: 0,
            lastDeliveredPairingCode: '',
            pairingRetryCount: 0,
            lastError: '',
            accountName: '',
            lastConnectedAt: null,
            connectedAtMs: 0,
            groups: savedGroups,
            groupMetaCache: {},
            groupsLastFetchedAt: 0,
            groupsLastAttemptAt: 0,
            groupsLastError: '',
            groupsFetchPromise: null,
            seenMissingGroupIds: new Set()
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
    const rtGroups = sanitizeGroupList(rt.groups);
    const diskGroups = sanitizeGroupList(record.groups);
    const groups = rtGroups.length ? rtGroups : diskGroups;
    const usersCount = groups.reduce((sum, g) => sum + (Number(g.size) || 0), 0);
    const hasSession = (() => {
        try {
            const credsPath = path.join(resolveSessionDirSafe(record.id), 'creds.json');
            return fs.existsSync(credsPath);
        } catch {
            return false;
        }
    })();
    const uptimeSec = (isConnected && rt.connectedAtMs)
        ? Math.max(0, Math.floor((Date.now() - rt.connectedAtMs) / 1000))
        : 0;
    const pairingCooldownRemainingSec = (!isConnected && rt.pairingRequestedAt)
        ? Math.max(0, Math.ceil((PAIRING_COOLDOWN_MS - (Date.now() - rt.pairingRequestedAt)) / 1000))
        : 0;
    return {
        id: record.id,
        phone: record.phone,
        displayName: record.displayName || record.phone,
        botName: normalizeBotName(record.botName),
        voiceProfile: normalizeVoiceProfile(record.voiceProfile),
        ownerJid: record.ownerJid || '',
        active: Boolean(record.active),
        status: isConnected ? 'connected' : (rt.status || (record.active ? 'starting' : 'offline')),
        connected: isConnected,
        whatsappConnected: isConnected,
        hasSession,
        uptimeSec,
        accountName: rt.accountName || rt.sock?.user?.name || '',
        pairingCode: isConnected ? '' : (rt.pairingCode || ''),
        pairingCodeRaw: isConnected ? '' : (rt.pairingCodeRaw || ''),
        pairingCodeAt: rt.pairingRequestedAt || null,
        pairingCooldownRemainingSec,
        hasQr: Boolean(!isConnected && rt.qrRaw),
        lastError: isConnected ? '' : (rt.lastError || ''),
        createdAt: record.createdAt || null,
        lastConnectedAt: rt.lastConnectedAt || record.lastConnectedAt || null,
        groupsCount: groups.length || Number(record.groupsCount) || 0,
        usersCount: usersCount || Number(record.usersCount) || 0,
        groupsLastError: rt.groupsLastError || '',
        features: ownerFeatures,
        userEditableFeatures,
        userDisabled,
        effectiveFeatures,
        steviaPanelEnabled: isSteviaPanelEnabledForBot(effectiveFeatures),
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
    const rt = getOrCreateRuntime(botId);
    const staleMs = rt.groups.length > 0 ? 60_000 : 15_000;
    if (includeGroups && rt?.sock?.user && (!rt.groupsLastAttemptAt || (Date.now() - rt.groupsLastAttemptAt) > staleMs)) {
        await Promise.race([
            refreshSubBotGroups(botId, rt.sock).catch(() => {}),
            new Promise(r => setTimeout(r, 4500))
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
        return { ok: false, error: 'Nomor ini sedang dipakai sebagai Bot Utama. Gunakan nomor WhatsApp lain untuk mendaftarkan bot baru.' };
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
            botName: 'Stevia',
            voiceProfile: 'stevia',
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
    if (!record) return { ok: false, error: 'Bot tidak ditemukan.' };
    const newPin = generateAccessPin();
    const { salt, hash } = hashSecret(newPin);
    record.accessSalt = salt;
    record.accessHash = hash;
    saveRegistry(reg);
    revokeUserSessionsForBot(botId);
    return { ok: true, botId, phone: record.phone, pin: newPin };
}

export function updateSubBotProfile(botId, { botName, voiceProfile, displayName } = {}) {
    const reg = loadRegistry();
    const record = reg.bots.find(b => b.id === botId);
    if (!record) return { ok: false, error: 'Bot tidak ditemukan.' };
    if (botName !== undefined) {
        record.botName = normalizeBotName(botName);
    }
    if (voiceProfile !== undefined) {
        record.voiceProfile = normalizeVoiceProfile(voiceProfile);
    }
    if (displayName !== undefined) {
        const cleanDisplay = String(displayName || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60);
        if (cleanDisplay) record.displayName = cleanDisplay;
    }
    saveRegistry(reg);
    return { ok: true, bot: serializeBot(record, false) };
}

export function updateSubBotFeaturesByOwner(botId, featurePatch = {}, userEditablePatch = {}) {
    const reg = loadRegistry();
    const record = reg.bots.find(b => b.id === botId);
    if (!record) return { ok: false, error: 'Bot tidak ditemukan.' };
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

export function updateSubBotFeaturesByUser(botId, featurePatch = {}) {
    const reg = loadRegistry();
    const record = reg.bots.find(b => b.id === botId);
    if (!record) return { ok: false, error: 'Bot tidak ditemukan.' };
    const ownerFeatures = normalizeFeatures(record.features);
    if (!ownerFeatures.allowUserFeatureToggle) {
        return { ok: false, error: 'Owner belum mengizinkan perubahan fitur mandiri untuk nomor ini.' };
    }
    const userEditable = normalizeUserEditable(record.userEditableFeatures);
    const nextDisabled = normalizeUserDisabled(record.userDisabled);
    let updatedCount = 0;
    const lockedKeys = [];
    for (const [k, v] of Object.entries(featurePatch || {})) {
        if (!TOGGLEABLE_USER_FEATURE_KEYS.includes(k) || typeof v !== 'boolean') continue;
        if (ownerFeatures[k] === false || !userEditable[k]) {
            lockedKeys.push(k);
            continue;
        }
        nextDisabled[k] = !v;
        updatedCount += 1;
    }
    if (!updatedCount) {
        const msg = lockedKeys.length
            ? 'Fitur tersebut dikunci oleh Owner dan tidak dapat diubah sendiri.'
            : 'Tidak ada perubahan fitur yang valid.';
        return { ok: false, error: msg };
    }
    record.userDisabled = nextDisabled;
    saveRegistry(reg);
    const rt = runtimeMap.get(botId);
    if (rt?.sock) {
        rt.sock._botFeatures = getEffectiveFeatures(record);
    }
    return { ok: true, bot: serializeBot(record, false), lockedKeys };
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
    rt.pendingPairingCallback = null;
    rt.pendingPairingCallbackAt = 0;
    rt.pairingRetryCount = 0;
    rt.lastError = '';
    rt.connectedAtMs = 0;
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
    if (!record) return { ok: false, error: 'Bot tidak ditemukan.' };
    stopSubBot(botId, { keepActiveFlag: restart });
    const sessionDir = resolveSessionDirSafe(botId);
    try {
        fs.rmSync(sessionDir, { recursive: true, force: true });
        fs.mkdirSync(sessionDir, { recursive: true });
    } catch {}
    const rt = getOrCreateRuntime(botId);
    rt.accountName = '';
    rt.connectedAtMs = 0;
    rt.lastError = '';
    rt.groups = [];
    rt.groupMetaCache = {};
    rt.groupsLastFetchedAt = 0;
    rt.groupsLastAttemptAt = 0;
    rt.groupsLastError = '';
    rt.seenMissingGroupIds?.clear();
    setRecordActiveState(botId, Boolean(restart), { groups: [], groupsCount: 0, usersCount: 0 });
    if (restart) {
        return startSubBot(botId, { mode, onPairingCode });
    }
    return { ok: true, botId };
}

export function deleteSubBot(botId) {
    const reg = loadRegistry();
    const idx = reg.bots.findIndex(b => b.id === botId);
    if (idx === -1) return { ok: false, error: 'Bot tidak ditemukan.' };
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

function persistSubBotGroupsToRecord(botId, list) {
    const clean = sanitizeGroupList(list);
    const usersCount = clean.reduce((sum, g) => sum + (Number(g.size) || 0), 0);
    const reg = loadRegistry();
    const record = reg.bots.find(b => b.id === botId);
    if (!record) return;
    record.groups = clean;
    record.groupsCount = clean.length;
    record.usersCount = usersCount;
    saveRegistry(reg);
}

function upsertSubBotGroupsFromEvents(botId, items = []) {
    const rt = getOrCreateRuntime(botId);
    const listInput = Array.isArray(items) ? items : [items];
    if (!listInput.length) return false;
    const byId = new Map(sanitizeGroupList(rt.groups).map(g => [g.id, g]));
    let changed = false;

    for (const item of listInput) {
        const id = String(item?.id || '').trim();
        if (!id || !id.endsWith('@g.us')) continue;
        if (item && typeof item === 'object' && (item.subject || Array.isArray(item.participants))) {
            rt.groupMetaCache[id] = { ...(rt.groupMetaCache[id] || {}), ...item };
        }
        const prev = byId.get(id);
        const nextName = String(item?.subject || item?.name || prev?.name || id).trim() || id;
        const nextSize = Array.isArray(item?.participants)
            ? item.participants.length
            : (Number(item?.size) || prev?.size || 0);
        if (!prev || prev.name !== nextName || prev.size !== nextSize) {
            byId.set(id, { id, name: nextName, size: nextSize });
            changed = true;
        }
    }

    if (changed) {
        rt.groups = Array.from(byId.values()).sort((a, b) => String(a.name).localeCompare(String(b.name), 'id'));
        persistSubBotGroupsToRecord(botId, rt.groups);
    }
    return changed;
}

function removeSubBotGroupFromCache(botId, groupId) {
    const gid = String(groupId || '').trim();
    if (!gid) return;
    const rt = getOrCreateRuntime(botId);
    const next = (rt.groups || []).filter(g => g.id !== gid);
    if (next.length !== (rt.groups || []).length) {
        rt.groups = next;
        delete rt.groupMetaCache[gid];
        persistSubBotGroupsToRecord(botId, next);
    }
}

async function fetchSingleGroupMetadataForSubBot(botId, sock, groupId) {
    const rt = runtimeMap.get(botId);
    if (!rt || !sock?.user || rt.sock !== sock) return;
    if (!groupId || !String(groupId).endsWith('@g.us')) return;
    if (!rt.seenMissingGroupIds) rt.seenMissingGroupIds = new Set();
    if (rt.seenMissingGroupIds.has(groupId)) return;
    rt.seenMissingGroupIds.add(groupId);

    // Ensure group appears immediately even before metadata resolves
    upsertSubBotGroupsFromEvents(botId, [{ id: groupId }]);
    try {
        const meta = await Promise.race([
            sock.groupMetadata(groupId),
            new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 8000))
        ]);
        if (meta?.id) {
            upsertSubBotGroupsFromEvents(botId, [meta]);
        }
    } catch {
        // Allow future retry later
        setTimeout(() => rt.seenMissingGroupIds?.delete(groupId), 60_000);
    }
}

async function refreshSubBotGroups(botId, sock, { replaceAll = true } = {}) {
    const rt = getOrCreateRuntime(botId);
    if (!sock?.user || rt.sock !== sock) {
        return { ok: false, groups: rt.groups || [], error: 'Bot belum terhubung ke WhatsApp.' };
    }
    if (rt.groupsFetchPromise) {
        return rt.groupsFetchPromise;
    }

    rt.groupsLastAttemptAt = Date.now();
    rt.groupsFetchPromise = (async () => {
        try {
            const all = await Promise.race([
                sock.groupFetchAllParticipating(),
                new Promise((_, reject) => setTimeout(() => reject(new Error('Waktu tunggu pengambilan grup habis (15d).')), 15000))
            ]);
            const fetchedList = sanitizeGroupList(
                Object.entries(all || {})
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
            );

            // Preserve discovered groups if initial auto-fetch returns 0 before full sync; on manual refresh allow replace
            if (fetchedList.length > 0 || replaceAll) {
                rt.groups = fetchedList;
            }
            rt.groupsLastFetchedAt = Date.now();
            rt.groupsLastAttemptAt = rt.groupsLastFetchedAt;
            rt.groupsLastError = '';
            persistSubBotGroupsToRecord(botId, rt.groups);
            console.log(`👥 [MultiBot:${botId}] Sinkron grup selesai: ${rt.groups.length} grup ditemukan.`);
            return { ok: true, groups: rt.groups };
        } catch (err) {
            const errMsg = err?.message || 'Gagal mengambil daftar grup dari WhatsApp.';
            rt.groupsLastError = errMsg;
            rt.groupsLastAttemptAt = Date.now();
            console.warn(`⚠️ [MultiBot:${botId}] Gagal mengambil daftar grup:`, errMsg);
            return { ok: false, groups: rt.groups || [], error: errMsg };
        } finally {
            rt.groupsFetchPromise = null;
        }
    })();

    return rt.groupsFetchPromise;
}

export async function refreshSubBotGroupsById(botId) {
    const record = getBotRecord(botId);
    if (!record) return { ok: false, error: 'Bot tidak ditemukan.' };
    const rt = runtimeMap.get(botId);
    if (!rt?.sock?.user) {
        return { ok: false, error: 'Bot belum terhubung ke WhatsApp.' };
    }
    const res = await refreshSubBotGroups(botId, rt.sock, { replaceAll: true });
    if (!res.ok && !(rt.groups && rt.groups.length)) {
        return { ok: false, error: res.error || 'Gagal menyegarkan grup bot.' };
    }
    return {
        ok: true,
        warning: res.ok ? undefined : res.error,
        bot: serializeBot(getBotRecord(botId) || record, true)
    };
}

export async function startSubBot(botId, { mode = 'qr', onPairingCode = null, isRetry = false } = {}) {
    const record = getBotRecord(botId);
    if (!record) return { ok: false, error: 'Bot tidak ditemukan.' };
    const rt = getOrCreateRuntime(botId);

    if (mode === 'pairing' && typeof onPairingCode === 'function') {
        rt.pendingPairingCallback = onPairingCode;
        rt.pendingPairingCallbackAt = Date.now();
    }

    const deliverPairingCallback = async (code, rawCode) => {
        const cb = rt.pendingPairingCallback;
        const freshCb = cb && (Date.now() - (rt.pendingPairingCallbackAt || 0) < 120_000);
        if (!freshCb || !code || rt.lastDeliveredPairingCode === code) return false;
        rt.lastDeliveredPairingCode = code;
        rt.pendingPairingCallback = null;
        await Promise.resolve(cb({
            botId,
            phone: record.phone,
            code,
            rawCode: rawCode || rt.pairingCodeRaw || ''
        })).catch(() => {});
        return true;
    };

    if (mode === 'pairing' && rt.sock?.user) {
        return { ok: true, alreadyConnected: true, bot: serializeBot(record, false) };
    }
    if (mode === 'pairing' && rt.pairingRequestedAt && (Date.now() - rt.pairingRequestedAt) < PAIRING_COOLDOWN_MS && rt.pairingCode) {
        await deliverPairingCallback(rt.pairingCode, rt.pairingCodeRaw);
        return {
            ok: true,
            pairingCode: rt.pairingCode,
            pairingCodeRaw: rt.pairingCodeRaw,
            bot: serializeBot(record, false)
        };
    }

    if (rt.starting) {
        if (mode === 'pairing') {
            const waitStart = Date.now();
            while (Date.now() - waitStart < 14000) {
                if (rt.pairingCode || rt.sock?.user || (rt.status === 'error' && rt.lastError)) break;
                await new Promise(r => setTimeout(r, 250));
            }
            if (rt.pairingCode) {
                await deliverPairingCallback(rt.pairingCode, rt.pairingCodeRaw);
            }
            if (rt.status === 'error' && rt.lastError && !rt.pairingCode) {
                return { ok: false, error: rt.lastError, bot: serializeBot(getBotRecord(botId) || record, false) };
            }
            return {
                ok: true,
                starting: !rt.pairingCode && !rt.sock?.user,
                pairingCode: rt.pairingCode || '',
                pairingCodeRaw: rt.pairingCodeRaw || '',
                bot: serializeBot(getBotRecord(botId) || record, false)
            };
        }
        return { ok: true, starting: true, bot: serializeBot(record, false) };
    }

    // If switching to pairing mode while an unpaired socket exists, restart cleanly to issue pairing code
    if (mode === 'pairing' && rt.sock && !rt.sock.user) {
        const savedCb = rt.pendingPairingCallback;
        const savedCbAt = rt.pendingPairingCallbackAt;
        stopSubBot(botId, { keepActiveFlag: true });
        rt.pendingPairingCallback = savedCb;
        rt.pendingPairingCallbackAt = savedCbAt;
    } else if (rt.sock?.user && mode !== 'pairing') {
        return { ok: true, alreadyConnected: true, bot: serializeBot(record, false) };
    }

    rt.manualStop = false;
    rt.starting = true;
    rt.lastError = '';
    rt.status = mode === 'pairing' ? 'pairing' : 'starting';
    rt.pairingCode = '';
    rt.pairingCodeRaw = '';
    rt.lastDeliveredPairingCode = '';
    if (!isRetry) rt.pairingRetryCount = 0;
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
                    if (existingCreds?.registered) {
                        rt.starting = false;
                        return {
                            ok: false,
                            error: 'Nomor ini sudah memiliki sesi WhatsApp tertaut. Klik "Reset Sesi" terlebih dahulu jika ingin meminta kode pairing ulang.',
                            bot: serializeBot(getBotRecord(botId) || record, false)
                        };
                    }
                    fs.rmSync(sessionDir, { recursive: true, force: true });
                    ensureDir(sessionDir);
                }
            } catch {}
        }
        const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
        const version = await getBaileysVersionCached();

        if (rt.manualStop) {
            rt.starting = false;
            return { ok: false, error: 'Bot dihentikan sebelum selesai mulai.' };
        }

        const sentMessageCache = new Map();
        const botSentIds = new Set();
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
            getMessage: async (key) => (key?.id ? sentMessageCache.get(key.id) : undefined),
            generateHighQualityLinkPreview: false
        });
        currentSock._botSentIds = botSentIds;
        const rawSubSendMessage = currentSock.sendMessage.bind(currentSock);
        currentSock.sendMessage = async (...args) => {
            const res = await rawSubSendMessage(...args);
            try {
                const msgId = res?.key?.id;
                if (msgId) {
                    botSentIds.add(msgId);
                    if (botSentIds.size > 1000) {
                        const oldest = botSentIds.values().next().value;
                        if (oldest !== undefined) botSentIds.delete(oldest);
                    }
                    if (res?.message) {
                        sentMessageCache.set(msgId, res.message);
                        if (sentMessageCache.size > 500) {
                            const oldestKey = sentMessageCache.keys().next().value;
                            if (oldestKey !== undefined) sentMessageCache.delete(oldestKey);
                        }
                    }
                }
            } catch {}
            return res;
        };

        const botContext = {
            isSubBot: true,
            botId,
            phone: record.phone,
            getBotName: () => {
                const live = getBotRecord(botId);
                return normalizeBotName(live?.botName ?? record.botName);
            },
            getVoiceProfile: () => {
                const live = getBotRecord(botId);
                return normalizeVoiceProfile(live?.voiceProfile ?? record.voiceProfile);
            },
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
        let qrReceived = false;
        const issuePairingCodeIfNeeded = async () => {
            if (mode !== 'pairing' || pairingIssued || state.creds?.registered || currentSock.user) return;
            pairingIssued = true;
            try {
                await new Promise(r => setTimeout(r, 400));
                if (rt.sock !== currentSock || rt.manualStop || currentSock.user) return;
                console.log(`🔑 [MultiBot:${botId}] Meminta kode pairing untuk +${record.phone}`);
                const rawCode = await currentSock.requestPairingCode(record.phone);
                const formatted = formatPairingCode(rawCode);
                rt.pairingCodeRaw = String(rawCode || '').trim().toUpperCase();
                rt.pairingCode = formatted;
                rt.pairingRequestedAt = Date.now();
                rt.lastError = '';
                rt.status = 'pairing';
                console.log(`✅ [MultiBot:${botId}] Kode pairing siap untuk +${record.phone}: ${formatted}`);
                await deliverPairingCallback(formatted, rt.pairingCodeRaw);
            } catch (err) {
                pairingIssued = false;
                rt.lastError = formatPairingError(err);
                rt.status = 'error';
                console.warn(`⚠️ [MultiBot:${botId}] Gagal minta kode pairing:`, err?.message || err);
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
                qrReceived = true;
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
                rt.pendingPairingCallback = null;
                rt.pairingRetryCount = 0;
                rt.lastError = '';
                rt.status = 'connected';
                rt.accountName = currentSock.user?.name || record.phone;
                rt.connectedAtMs = Date.now();
                rt.lastConnectedAt = new Date().toISOString();
                setRecordActiveState(botId, true, { lastConnectedAt: rt.lastConnectedAt });
                console.log(`✅ [MultiBot:${botId}] Terhubung sebagai ${rt.accountName}`);
                const gTimer1 = setTimeout(() => refreshSubBotGroups(botId, currentSock, { replaceAll: false }).catch(() => {}), 2500);
                if (typeof gTimer1.unref === 'function') gTimer1.unref();
                const gTimer2 = setTimeout(() => {
                    if (rt.sock === currentSock && (!rt.groups || rt.groups.length === 0)) {
                        refreshSubBotGroups(botId, currentSock, { replaceAll: false }).catch(() => {});
                    }
                }, 12000);
                if (typeof gTimer2.unref === 'function') gTimer2.unref();
            }

            if (connection === 'close') {
                rt.sock = null;
                rt.connectedAtMs = 0;
                const statusCode = Number(lastDisconnect?.error?.output?.statusCode || 0);
                if (rt.manualStop) {
                    rt.status = 'offline';
                    return;
                }
                if (statusCode === DisconnectReason.loggedOut || statusCode === 401) {
                    rt.status = 'logged_out';
                    rt.accountName = '';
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
                // During unregistered pairing mode, do not infinitely hammer requestPairingCode (causes 429 rate-overlimit)
                if (!state.creds?.registered && mode === 'pairing') {
                    if (rt.status === 'error' && rt.lastError) {
                        setRecordActiveState(botId, false);
                        return;
                    }
                    if (rt.pairingRetryCount >= 1 && statusCode !== DisconnectReason.restartRequired && statusCode !== 515) {
                        rt.status = 'error';
                        rt.lastError = `Koneksi WhatsApp terputus saat pairing (${statusCode || 'closed'}). Silakan coba lagi atau gunakan mode QR.`;
                        setRecordActiveState(botId, false);
                        return;
                    }
                    rt.pairingRetryCount += 1;
                    rt.status = 'pairing';
                    rt.lastError = `Menghubungkan ulang sesi pairing (${statusCode || 'closed'})`;
                    rt.reconnectTimer = setTimeout(() => {
                        rt.reconnectTimer = null;
                        startSubBot(botId, {
                            mode: 'pairing',
                            onPairingCode: rt.pendingPairingCallback,
                            isRetry: true
                        }).catch(() => {});
                    }, 1800);
                    if (typeof rt.reconnectTimer.unref === 'function') rt.reconnectTimer.unref();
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

        // Fallback only if QR event hasn't arrived within 6s and WebSocket is actually open
        if (mode === 'pairing' && !state.creds?.registered) {
            const pTimer = setTimeout(() => {
                if (!qrReceived && rt.sock === currentSock && currentSock.ws?.isOpen) {
                    issuePairingCodeIfNeeded().catch(() => {});
                }
            }, 6000);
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
        // IMPORTANT: Baileys' groupFetchAllParticipating() itself emits 'groups.update'!
        // Never call groupFetchAllParticipating() inside 'groups.update' (that creates an infinite loop).
        currentSock.ev.on('groups.upsert', (groups) => {
            try {
                upsertSubBotGroupsFromEvents(botId, groups);
                for (const g of Array.isArray(groups) ? groups : []) {
                    if (g?.id && g.id.endsWith('@g.us') && !g.subject) {
                        fetchSingleGroupMetadataForSubBot(botId, currentSock, g.id).catch(() => {});
                    }
                }
            } catch {}
        });
        currentSock.ev.on('groups.update', (groups) => {
            try {
                upsertSubBotGroupsFromEvents(botId, groups);
            } catch {}
        });
        currentSock.ev.on('chats.upsert', (chats) => {
            try {
                const groupChats = (Array.isArray(chats) ? chats : []).filter(c => String(c?.id || '').endsWith('@g.us'));
                if (groupChats.length) {
                    upsertSubBotGroupsFromEvents(botId, groupChats.map(c => ({ id: c.id, subject: c.name || c.subject })));
                    for (const c of groupChats) {
                        const exists = (rt.groups || []).find(g => g.id === c.id);
                        if (!exists || exists.name === c.id) {
                            fetchSingleGroupMetadataForSubBot(botId, currentSock, c.id).catch(() => {});
                        }
                    }
                }
            } catch {}
        });
        currentSock.ev.on('messaging-history.set', ({ chats }) => {
            try {
                const groupChats = (Array.isArray(chats) ? chats : []).filter(c => String(c?.id || '').endsWith('@g.us'));
                if (groupChats.length) {
                    upsertSubBotGroupsFromEvents(botId, groupChats.map(c => ({ id: c.id, subject: c.name || c.subject })));
                }
            } catch {}
        });
        currentSock.ev.on('group-participants.update', async (update) => {
            try {
                const gid = String(update?.id || '').trim();
                if (!gid.endsWith('@g.us')) return;
                delete rt.groupMetaCache[gid];
                const selfIds = [currentSock?.user?.id, currentSock?.user?.lid]
                    .filter(Boolean)
                    .map(j => String(j).split('@')[0].split(':')[0]);
                const participants = Array.isArray(update?.participants) ? update.participants : [];
                const includesSelf = participants.some(p => {
                    const pStr = typeof p === 'string' ? p : (p?.id || p?.phoneNumber || p?.lid || '');
                    const pUser = String(pStr).split('@')[0].split(':')[0];
                    return pUser && selfIds.includes(pUser);
                });
                if (includesSelf && update.action === 'remove') {
                    removeSubBotGroupFromCache(botId, gid);
                } else {
                    rt.seenMissingGroupIds?.delete(gid);
                    fetchSingleGroupMetadataForSubBot(botId, currentSock, gid).catch(() => {});
                }
            } catch {}
        });

        const MAX_SUB_CONCURRENT = 15;
        let activeSubHandlers = 0;
        const subMsgQueue = [];
        const recentSubMsgIds = new Map();

        const processSubMessage = async ({ msg, isExplicitFromMeCommand }) => {
            try {
                const liveFeatures = botContext.getFeatures();
                currentSock._botFeatures = liveFeatures;

                if (liveFeatures.groupModeration) {
                    await antiStatusMention({
                        sock: currentSock,
                        msg,
                        groupConfig: getGroupConfig()
                    });
                }
                await messageHandler(msg, currentSock, {
                    ...botContext,
                    allowFromMeCommand: Boolean(isExplicitFromMeCommand)
                });
            } catch (err) {
                console.warn(`⚠️ [MultiBot:${botId}] Handler error:`, err?.message || err);
            }
        };

        const drainSubQueue = () => {
            while (activeSubHandlers < MAX_SUB_CONCURRENT && subMsgQueue.length > 0) {
                const item = subMsgQueue.shift();
                activeSubHandlers++;
                processSubMessage(item).finally(() => {
                    activeSubHandlers--;
                    drainSubQueue();
                });
            }
        };

        currentSock.ev.on('messages.upsert', async ({ messages }) => {
            if (!Array.isArray(messages) || !messages.length) return;
            const now = Date.now();
            if (recentSubMsgIds.size > 1500) {
                for (const [k, exp] of recentSubMsgIds.entries()) {
                    if (exp <= now) recentSubMsgIds.delete(k);
                }
            }

            for (const msg of messages) {
                if (!msg?.message) continue;
                const msgId = msg.key?.id;
                if (msgId) {
                    if (botSentIds.has(msgId)) continue;
                    const prevExp = recentSubMsgIds.get(msgId);
                    if (prevExp && prevExp > now) continue;
                    recentSubMsgIds.set(msgId, now + 60_000);
                }

                try { rememberMessagePushName(msg); } catch {}
                try { rememberStatusPermission(msg); } catch {}

                const remoteJid = msg.key?.remoteJid || '';
                if (!remoteJid || remoteJid === 'status@broadcast' || remoteJid.endsWith('@newsletter') || remoteJid.endsWith('@broadcast')) {
                    continue;
                }
                if (remoteJid.endsWith('@g.us')) {
                    const known = (rt.groups || []).find(g => g.id === remoteJid);
                    if (!known || known.name === remoteJid) {
                        fetchSingleGroupMetadataForSubBot(botId, currentSock, remoteJid).catch(() => {});
                    }
                }
                const hasGroupStatus = Boolean(
                    msg.isGroupStatus ||
                    msg.message?.groupStatusMentionMessage ||
                    msg.message?.groupStatusMessageV2 ||
                    msg.message?.groupStatusMessage ||
                    msg.message?.ephemeralMessage?.message?.groupStatusMentionMessage
                );
                const fromMeText = extractCleanMessageText(msg).trim();
                const isExplicitFromMeCommand = /^[.!/#][a-zA-Z0-9_]/.test(fromMeText);
                if (!hasGroupStatus && msg.key?.fromMe && !isExplicitFromMeCommand) continue;

                subMsgQueue.push({ msg, isExplicitFromMeCommand });
            }

            drainSubQueue();
        });

        if (mode === 'pairing' && !state.creds?.registered) {
            // Wait up to 14s so callers (WA command / dashboard API) get the pairing code or real error immediately
            const waitStart = Date.now();
            while (Date.now() - waitStart < 14000) {
                if (rt.pairingCode || rt.sock?.user || (rt.status === 'error' && rt.lastError)) break;
                await new Promise(r => setTimeout(r, 250));
            }
        }

        if (mode === 'pairing' && rt.pairingCode) {
            await deliverPairingCallback(rt.pairingCode, rt.pairingCodeRaw);
        }

        if (mode === 'pairing' && rt.status === 'error' && rt.lastError && !rt.pairingCode) {
            return {
                ok: false,
                error: rt.lastError,
                bot: serializeBot(getBotRecord(botId) || record, false)
            };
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
        rt.lastError = formatPairingError(err);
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
