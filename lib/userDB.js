// lib/userDB.js
import fs from 'fs';
import path from 'path';
const USER_DB_PATH = './database/user.json';

export function getAllUserData() {
    try {
        const data = fs.readFileSync(USER_DB_PATH, 'utf-8');
        return JSON.parse(data || '{}');
    } catch {
        return {};
    }
}

export function setAllUserData(data) {
    try {
        const dir = path.dirname(USER_DB_PATH);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const tmp = `${USER_DB_PATH}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
        fs.renameSync(tmp, USER_DB_PATH);
    } catch (e) {
        console.error('❌ Gagal menyimpan userDB:', e);
    }
}
