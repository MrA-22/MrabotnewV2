import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const AUTH_FILE = path.resolve('./database/dashboard_auth.json');
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const sessions = new Map();

function ensureDir(dir) {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
}

function writeJsonAtomic(filePath, data) {
    ensureDir(path.dirname(filePath));
    const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
}

function readAuthStore() {
    try {
        if (fs.existsSync(AUTH_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
            if (parsed && typeof parsed === 'object') return parsed;
        }
    } catch {}
    return {};
}

export function hashSecret(secret) {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(String(secret), salt, 64).toString('hex');
    return { salt, hash: derived };
}

export function verifySecretHash(secret, salt, expectedHashHex) {
    if (!secret || !salt || !expectedHashHex) return false;
    try {
        const derived = crypto.scryptSync(String(secret), String(salt), 64);
        const expected = Buffer.from(String(expectedHashHex), 'hex');
        if (derived.length !== expected.length) return false;
        return crypto.timingSafeEqual(derived, expected);
    } catch {
        return false;
    }
}

function safeEqualText(a, b) {
    const ha = crypto.createHash('sha256').update(String(a || '')).digest();
    const hb = crypto.createHash('sha256').update(String(b || '')).digest();
    return crypto.timingSafeEqual(ha, hb);
}

function getEnvOwnerPassword() {
    return String(process.env.OWNER_DASHBOARD_PASSWORD || '').trim();
}

export function getOwnerAuthStatus() {
    const envPass = getEnvOwnerPassword();
    if (envPass) {
        return { envControlled: true, hasPassword: true, needsSetup: false };
    }
    const store = readAuthStore();
    const hasHash = Boolean(store?.ownerPasswordHash && store?.ownerPasswordSalt);
    return { envControlled: false, hasPassword: hasHash, needsSetup: !hasHash };
}

export function createSessionToken(payload) {
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    sessions.set(token, {
        ...payload,
        createdAt: now,
        expiresAt: now + SESSION_TTL_MS
    });
    return token;
}

export function revokeSessionToken(token) {
    if (token) sessions.delete(token);
}

export function revokeUserSessionsForBot(botId) {
    for (const [tok, sess] of sessions.entries()) {
        if (sess?.role === 'user' && sess?.botId === botId) {
            sessions.delete(tok);
        }
    }
}

export function extractBearerToken(req) {
    const authHeader = String(req?.headers?.authorization || '');
    if (authHeader.toLowerCase().startsWith('bearer ')) {
        return authHeader.slice(7).trim();
    }
    return '';
}

export function verifySessionFromRequest(req) {
    const token = extractBearerToken(req);
    if (!token) return null;
    const sess = sessions.get(token);
    if (!sess) return null;
    if (Date.now() > sess.expiresAt) {
        sessions.delete(token);
        return null;
    }
    // Slide expiration subtly while active
    sess.expiresAt = Date.now() + SESSION_TTL_MS;
    return { ...sess, token };
}

export function setupInitialOwnerPassword(password) {
    const envPass = getEnvOwnerPassword();
    if (envPass) {
        return { ok: false, status: 409, error: 'Password owner sudah dikontrol via OWNER_DASHBOARD_PASSWORD.' };
    }
    const store = readAuthStore();
    if (store?.ownerPasswordHash && store?.ownerPasswordSalt) {
        return { ok: false, status: 409, error: 'Password owner sudah pernah diatur. Silakan login.' };
    }
    const cleanPass = String(password || '');
    if (cleanPass.length < 6 || cleanPass.length > 128) {
        return { ok: false, status: 400, error: 'Password minimal 6 karakter dan maksimal 128 karakter.' };
    }
    const { salt, hash } = hashSecret(cleanPass);
    writeJsonAtomic(AUTH_FILE, {
        ownerPasswordHash: hash,
        ownerPasswordSalt: salt,
        createdAt: new Date().toISOString()
    });
    const token = createSessionToken({ role: 'owner' });
    return { ok: true, token };
}

export function loginOwnerWithPassword(password) {
    const input = String(password || '');
    if (!input) return { ok: false, status: 400, error: 'Password wajib diisi.' };

    const envPass = getEnvOwnerPassword();
    if (envPass) {
        if (!safeEqualText(input, envPass)) {
            return { ok: false, status: 401, error: 'Password owner salah.' };
        }
        return { ok: true, token: createSessionToken({ role: 'owner' }) };
    }

    const store = readAuthStore();
    if (!store?.ownerPasswordHash || !store?.ownerPasswordSalt) {
        return { ok: false, status: 409, error: 'Belum ada password owner. Silakan buat password pertama kali.' };
    }
    if (!verifySecretHash(input, store.ownerPasswordSalt, store.ownerPasswordHash)) {
        return { ok: false, status: 401, error: 'Password owner salah.' };
    }
    return { ok: true, token: createSessionToken({ role: 'owner' }) };
}

export function changeOwnerPassword(currentPassword, newPassword) {
    const envPass = getEnvOwnerPassword();
    if (envPass) {
        return { ok: false, status: 409, error: 'Password owner diatur melalui environment variable server.' };
    }
    const check = loginOwnerWithPassword(currentPassword);
    if (!check.ok) return check;
    const cleanNew = String(newPassword || '');
    if (cleanNew.length < 6 || cleanNew.length > 128) {
        return { ok: false, status: 400, error: 'Password baru minimal 6 karakter.' };
    }
    const { salt, hash } = hashSecret(cleanNew);
    writeJsonAtomic(AUTH_FILE, {
        ownerPasswordHash: hash,
        ownerPasswordSalt: salt,
        updatedAt: new Date().toISOString()
    });
    return { ok: true };
}

const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [tok, sess] of sessions.entries()) {
        if (now > sess.expiresAt) sessions.delete(tok);
    }
}, 15 * 60 * 1000);
if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();
