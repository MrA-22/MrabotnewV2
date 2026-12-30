import fs from 'fs';
import path from 'path';

const configPath = path.resolve('./database/groupconfig.json');
const warnsPath = path.resolve('./database/warns.json');

function loadJSON(filePath) {
    try {
        if (!fs.existsSync(filePath)) return {};
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = raw ? JSON.parse(raw) : {};
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function createSyncedJsonStore(filePath) {
    const target = loadJSON(filePath);
    let lastMtimeMs = -1;
    let lastSize = -1;

    try {
        if (fs.existsSync(filePath)) {
            const st = fs.statSync(filePath);
            lastMtimeMs = st.mtimeMs;
            lastSize = st.size;
        }
    } catch {}

    const replaceInPlace = (nextData) => {
        const clean = nextData && typeof nextData === 'object' && !Array.isArray(nextData) ? nextData : {};
        for (const existingKey of Object.keys(target)) {
            if (!Object.prototype.hasOwnProperty.call(clean, existingKey)) {
                delete target[existingKey];
            }
        }
        for (const [k, v] of Object.entries(clean)) {
            target[k] = v;
        }
    };

    const syncFromDisk = () => {
        try {
            if (!fs.existsSync(filePath)) {
                if (lastMtimeMs !== -1) {
                    replaceInPlace({});
                    lastMtimeMs = -1;
                    lastSize = -1;
                }
                return target;
            }
            const st = fs.statSync(filePath);
            if (st.mtimeMs !== lastMtimeMs || st.size !== lastSize) {
                replaceInPlace(loadJSON(filePath));
                lastMtimeMs = st.mtimeMs;
                lastSize = st.size;
            }
        } catch {}
        return target;
    };

    const writeToDisk = (data) => {
        const nextObj = (data && typeof data === 'object' && !Array.isArray(data)) ? data : target;
        if (nextObj !== proxy && nextObj !== target) {
            replaceInPlace(nextObj);
        }
        const dir = path.dirname(filePath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmpPath, JSON.stringify(target, null, 2));
        fs.renameSync(tmpPath, filePath);
        try {
            const st = fs.statSync(filePath);
            lastMtimeMs = st.mtimeMs;
            lastSize = st.size;
        } catch {}
    };

    const proxy = new Proxy(target, {
        get(t, prop, receiver) {
            syncFromDisk();
            return Reflect.get(t, prop, receiver);
        },
        set(t, prop, value, receiver) {
            syncFromDisk();
            return Reflect.set(t, prop, value, receiver);
        },
        deleteProperty(t, prop) {
            syncFromDisk();
            return Reflect.deleteProperty(t, prop);
        },
        has(t, prop) {
            syncFromDisk();
            return Reflect.has(t, prop);
        },
        ownKeys(t) {
            syncFromDisk();
            return Reflect.ownKeys(t);
        },
        getOwnPropertyDescriptor(t, prop) {
            syncFromDisk();
            return Reflect.getOwnPropertyDescriptor(t, prop);
        }
    });

    return {
        proxy,
        getSnapshot: () => {
            syncFromDisk();
            return JSON.parse(JSON.stringify(target));
        },
        save: (data = proxy) => writeToDisk(data)
    };
}

const groupStore = createSyncedJsonStore(configPath);
const warnsStore = createSyncedJsonStore(warnsPath);

// Live-synced main references (always stay in sync with ./database/*.json)
const groupConfig = groupStore.proxy;
const warns = warnsStore.proxy;

function getGroupConfig() {
    return groupStore.getSnapshot();
}

function getWarns() {
    return warnsStore.getSnapshot();
}

function saveGroupConfig(data = groupConfig) {
    groupStore.save(data);
}

function saveWarnsConfig(data = warns) {
    warnsStore.save(data);
}

export {
    groupConfig,
    warns,
    getGroupConfig,
    getWarns,
    saveGroupConfig,
    saveWarnsConfig
};

