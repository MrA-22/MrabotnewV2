import fs from 'fs';
import path from 'path';

const TODOS_FILE = path.join('./database/stevia_todos.json');
const MAX_TODOS_PER_USER = 30;

function ensureDbDir() {
    if (!fs.existsSync('./database')) {
        fs.mkdirSync('./database', { recursive: true });
    }
}

function loadAllTodos() {
    try {
        if (!fs.existsSync(TODOS_FILE)) return {};
        const parsed = JSON.parse(fs.readFileSync(TODOS_FILE, 'utf8'));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function saveAllTodos(map) {
    try {
        ensureDbDir();
        fs.writeFileSync(TODOS_FILE, JSON.stringify(map, null, 2));
    } catch (err) {
        console.warn('⚠️ Gagal menyimpan stevia_todos.json:', err.message);
    }
}

export function normTodoUserKey(senderJid = '') {
    return String(senderJid || '').split('@')[0].split(':')[0].replace(/[^0-9a-zA-Z_-]/g, '') || 'anon';
}

function cleanTodoText(raw = '') {
    return String(raw || '')
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/^["'“”`]+|["'“”`]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 140);
}

/**
 * Parses natural Indonesian to-do add phrases:
 * - "catat todo beli kopi"
 * - "tambah todo revisi laporan"
 * - "todo kirim email ke klien"
 * - "buat tugas bayar tagihan internet"
 */
export function parseTodoAddRequest(rawBody = '') {
    const body = String(rawBody || '').trim();
    if (!body || body.length > 260) return null;

    const addMatch = body.match(/^(?:tolong\s+)?(?:(?:catat|catet|tambah(?:in|kan)?|masukin|simpan|buat(?:in|kan)?|bikin(?:in)?|isi)\s+(?:ke\s+)?)?(?:daftar\s+)?(?:to[\s-]?do(?:\s+list)?|catatan\s+tugas|tugas)\b[\s,:;\-]*(.+)$/i);
    if (!addMatch) return null;

    const candidate = cleanTodoText(addMatch[1]);
    if (!candidate) return null;

    // Exclude management queries like "todo selesai 1", "todo hapus 1", "todo list", "todo kosong"
    if (/^(?:selesai|beres|kelar|done|centang|ceklis|hapus|delete|del|batal(?:in)?|clear|reset|list|daftar|semua|yang\s+selesai|apa(?:\s+aja)?|\d+)\b/i.test(candidate)) {
        return null;
    }

    const parts = candidate
        .split(/\s*(?:;|,|\bdan\b)\s*/i)
        .map(cleanTodoText)
        .filter(x => x.length >= 2);

    return parts.length ? parts.slice(0, 5) : [candidate];
}

export function getUserTodos(senderJid) {
    const key = normTodoUserKey(senderJid);
    const all = loadAllTodos();
    const list = Array.isArray(all[key]) ? all[key] : [];
    return list.filter(item => item && item.text);
}

export function addTodos(senderJid, items = []) {
    const key = normTodoUserKey(senderJid);
    const all = loadAllTodos();
    const current = Array.isArray(all[key]) ? all[key].filter(x => x && x.text) : [];
    const incoming = (Array.isArray(items) ? items : [items])
        .map(cleanTodoText)
        .filter(Boolean);

    if (!incoming.length) return { added: [], total: current.length };

    const added = [];
    for (const text of incoming) {
        if (current.length >= MAX_TODOS_PER_USER) {
            const err = new Error(`Daftar to-do sudah mencapai batas maksimal (${MAX_TODOS_PER_USER} item). Hapus atau selesaikan beberapa dulu ya.`);
            err.code = 'TODO_LIMIT_REACHED';
            throw err;
        }
        const duplicate = current.some(t => !t.done && t.text.toLowerCase() === text.toLowerCase());
        if (duplicate) continue;
        const entry = {
            id: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
            text,
            done: false,
            createdAt: Date.now(),
            doneAt: null
        };
        current.push(entry);
        added.push(entry);
    }

    all[key] = current;
    saveAllTodos(all);
    return { added, total: current.length, pendingCount: current.filter(t => !t.done).length };
}

export function markTodoDoneByIndex(senderJid, indexOneBased) {
    const key = normTodoUserKey(senderJid);
    const all = loadAllTodos();
    const current = Array.isArray(all[key]) ? all[key] : [];
    const idx = Number(indexOneBased) - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return null;
    current[idx] = {
        ...current[idx],
        done: true,
        doneAt: Date.now()
    };
    all[key] = current;
    saveAllTodos(all);
    return current[idx];
}

export function deleteTodoByIndex(senderJid, indexOneBased) {
    const key = normTodoUserKey(senderJid);
    const all = loadAllTodos();
    const current = Array.isArray(all[key]) ? all[key] : [];
    const idx = Number(indexOneBased) - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return null;
    const [removed] = current.splice(idx, 1);
    all[key] = current;
    saveAllTodos(all);
    return removed;
}

export function clearTodos(senderJid, { doneOnly = false } = {}) {
    const key = normTodoUserKey(senderJid);
    const all = loadAllTodos();
    const current = Array.isArray(all[key]) ? all[key] : [];
    if (!current.length) return 0;

    if (doneOnly) {
        const kept = current.filter(t => !t.done);
        const removedCount = current.length - kept.length;
        all[key] = kept;
        saveAllTodos(all);
        return removedCount;
    }

    const removedCount = current.length;
    delete all[key];
    saveAllTodos(all);
    return removedCount;
}

export function buildTodoPromptHint(senderJid) {
    const pending = getUserTodos(senderJid).filter(t => !t.done);
    if (!pending.length) return '';
    const sample = pending.slice(0, 4).map((t, i) => `${i + 1}. ${t.text}`).join('; ');
    return `Daftar tugas/to-do aktif user (${pending.length} belum selesai): ${sample}.`;
}

export function formatTodoListText(senderJid, ownerName = 'Kamu') {
    const list = getUserTodos(senderJid);
    if (!list.length) {
        return `╭──📋 *TO-DO LIST STEVIA* ──⬣\n│ Belum ada catatan tugas untuk *${ownerName}*.\n│ Tambah: *stevia catat todo beli kopi*\n│ Banyak sekaligus: *stevia todo belajar, kirim email*\n╰⬣`;
    }
    const pendingCount = list.filter(t => !t.done).length;
    const doneCount = list.length - pendingCount;
    const lines = list.map((t, i) => `│ ${i + 1}. ${t.done ? '✅' : '⬜'} ${t.done ? `~${t.text}~` : `*${t.text}*`}`);
    return `╭──📋 *TO-DO LIST (${pendingCount} aktif · ${doneCount} selesai)* ──⬣\n${lines.join('\n')}\n│\n│ Tandai selesai: *stevia selesai todo 1*\n│ Hapus: *stevia hapus todo 1* · *hapus todo selesai*\n╰⬣`;
}
