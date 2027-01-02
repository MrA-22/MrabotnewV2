import fs from 'fs';
import path from 'path';

const configPath = path.resolve('./database/groupconfig.json');
const warnsPath = path.resolve('./database/warns.json');

let lastConfigMtimeMs = -1;
let lastWarnsMtimeMs = -1;

function loadJSON(filePath) {
    try {
        if (!fs.existsSync(filePath)) return {};
        const raw = fs.readFileSync(filePath, 'utf8');
        if (!raw || !raw.trim()) return {};
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function getFileMtimeMs(filePath) {
    try {
        return fs.statSync(filePath).mtimeMs;
    } catch {
        return -1;
    }
}

function replaceObjectInPlace(target, nextData) {
    if (!target || typeof target !== 'object') return {};
    const next = nextData && typeof nextData === 'object' && !Array.isArray(nextData) ? nextData : {};
    for (const key of Object.keys(target)) {
        if (!(key in next)) delete target[key];
    }
    for (const [key, val] of Object.entries(next)) {
        target[key] = val;
    }
    return target;
}

function saveJSON(filePath, data) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data || {}, null, 2));
}

// Data utama (single live reference kept in sync with disk)
const groupConfig = loadJSON(configPath);
lastConfigMtimeMs = getFileMtimeMs(configPath);
const warns = loadJSON(warnsPath);
lastWarnsMtimeMs = getFileMtimeMs(warnsPath);

function syncGroupConfigFromDisk(force = false) {
    const mtime = getFileMtimeMs(configPath);
    if (force || mtime !== lastConfigMtimeMs) {
        const latest = loadJSON(configPath);
        replaceObjectInPlace(groupConfig, latest);
        lastConfigMtimeMs = mtime;
    }
    return groupConfig;
}

// Getter terbaru (sinkron dengan disk saat mtime berubah agar tidak parse JSON berulang kali per pesan)
function getGroupConfig() {
    return syncGroupConfigFromDisk(false);
}

function getWarns() {
    const mtime = getFileMtimeMs(warnsPath);
    if (mtime !== lastWarnsMtimeMs) {
        replaceObjectInPlace(warns, loadJSON(warnsPath));
        lastWarnsMtimeMs = mtime;
    }
    return warns;
}

// Save (selalu sinkronkan kembali referensi live groupConfig agar bot & dashboard konsisten)
function saveGroupConfig(data = groupConfig) {
    const targetData = (data && typeof data === 'object' && !Array.isArray(data)) ? data : groupConfig;
    if (targetData !== groupConfig) {
        replaceObjectInPlace(groupConfig, targetData);
    }
    saveJSON(configPath, groupConfig);
    lastConfigMtimeMs = getFileMtimeMs(configPath);
    return groupConfig;
}

// Mutasi aman per-grup: muat ulang data disk terbaru terlebih dahulu agar perubahan dashboard & WA tidak saling menimpa
function updateGroupConfig(groupId, mutator) {
    if (!groupId) return getGroupConfig();
    syncGroupConfigFromDisk(true);
    groupConfig[groupId] = groupConfig[groupId] && typeof groupConfig[groupId] === 'object'
        ? { ...groupConfig[groupId] }
        : {};
    if (typeof mutator === 'function') {
        const res = mutator(groupConfig[groupId], groupConfig);
        if (res && typeof res === 'object' && res !== groupConfig[groupId]) {
            groupConfig[groupId] = res;
        }
    }
    saveGroupConfig(groupConfig);
    return groupConfig[groupId];
}

function saveWarnsConfig(data = warns) {
    const targetData = (data && typeof data === 'object' && !Array.isArray(data)) ? data : warns;
    if (targetData !== warns) {
        replaceObjectInPlace(warns, targetData);
    }
    saveJSON(warnsPath, warns);
    lastWarnsMtimeMs = getFileMtimeMs(warnsPath);
    return warns;
}

export {
    groupConfig,
    warns,
    getGroupConfig,
    getWarns,
    saveGroupConfig,
    updateGroupConfig,
    saveWarnsConfig
};
