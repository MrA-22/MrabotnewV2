// lib/userDB.js
import fs from 'fs';
import path from 'path';
const USER_DB_PATH = './database/user.json';

let cachedUserData = null;
let cachedUserMtimeMs = -2;

function readMtimeMs() {
    try {
        return fs.statSync(USER_DB_PATH).mtimeMs;
    } catch {
        return -1;
    }
}

export function getAllUserData() {
    try {
        const mtime = readMtimeMs();
        if (cachedUserData && mtime === cachedUserMtimeMs) {
            return cachedUserData;
        }
        if (mtime === -1) {
            cachedUserData = {};
            cachedUserMtimeMs = -1;
            return cachedUserData;
        }
        const data = fs.readFileSync(USER_DB_PATH, 'utf-8');
        cachedUserData = JSON.parse(data || '{}');
        cachedUserMtimeMs = mtime;
        return cachedUserData;
    } catch {
        return cachedUserData || {};
    }
}

export function setAllUserData(data) {
    try {
        const dir = path.dirname(USER_DB_PATH);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const tmp = `${USER_DB_PATH}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
        fs.renameSync(tmp, USER_DB_PATH);
        cachedUserData = data && typeof data === 'object' ? data : {};
        cachedUserMtimeMs = readMtimeMs();
    } catch (e) {
        console.error('❌ Gagal menyimpan userDB:', e);
    }
}
