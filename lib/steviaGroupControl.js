// Parser perintah kontrol grup berbahasa natural untuk Stevia
// Contoh:
//   "stevia nyalakan notif"     -> { cmd: 'notif', args: ['on'] }
//   "stevia tutup grup"         -> { cmd: 'clg', args: [] }
//   "stevia matikan antibot"    -> { cmd: 'antibot', args: ['off'] }
//   "stevia kick @user"         -> { cmd: 'kick', args: ['@user'] }
//   "stevia jadwal tutup 22:00" -> { cmd: 'autoclose', args: ['22:00'] }

const STEVIA_LEAD_RE = /^(?:[!./#@])?stevia?[\s,:\-!]+([\s\S]+)$/i;

function escapeRegExp(str = '') {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildLeadRegex(botName = '') {
    const cleanName = String(botName || '').trim();
    if (!cleanName || /^stevia?$/i.test(cleanName)) return STEVIA_LEAD_RE;
    return new RegExp(`^(?:[!./#@])?(?:${escapeRegExp(cleanName)}|stevia?)[\\s,:\\-!]+([\\s\\S]+)$`, 'i');
}

const ON_WORDS = '(?:nyalakan|nyalain|hidupkan|hidupin|aktifkan|aktifin|enable|pasang|on(?:kan|in)?)';
const OFF_WORDS = '(?:matikan|matiin|nonaktifkan|nonaktifin|matin|tutupin|disable|lepas|off(?:kan|in)?)';
const STATUS_WORDS = '(?:(?:cek|lihat|liat|info|apa|gimana)\\s+status|cek|status|lihat|liat|info)';

const POLITE_PREFIX_RE = /^(?:(?:tolong|coba|dong|bisa|mohon|please|pls|bantuin|bantu|yuk|ya|kak|bot|stevia?|stevi|sekarang|dulu|langsung)\s+)+/i;
const POLITE_SUFFIX_RE = /(?:\s+(?:ya|yah|dong|deh|aja|saja|sekarang|dulu|nih|kan|please|pls|plis|kak|bro|sis|bg|bang|min))+$/i;

function stripFillers(raw = '') {
    let s = String(raw || '').trim().replace(/\s+/g, ' ');
    // Jangan buang isi argumen pada command yang butuh teks bebas
    s = s.replace(POLITE_PREFIX_RE, '').trim();
    return s;
}

function stripTrailingFillers(raw = '') {
    return String(raw || '').trim().replace(POLITE_SUFFIX_RE, '').trim();
}

function normalizeTimeToken(token = '') {
    const m = String(token || '').trim().match(/^(\d{1,2})[:.](\d{2})$/);
    if (!m) return '';
    const hh = String(m[1]).padStart(2, '0');
    const mm = m[2];
    return `${hh}:${mm}`;
}

function parseDurationSeconds(valRaw = '', unitRaw = '') {
    const val = Number(String(valRaw || '').replace(',', '.'));
    if (!Number.isFinite(val) || val <= 0) return 0;
    const unit = String(unitRaw || '').toLowerCase();
    const mult = (unit.startsWith('det') || unit === 'dtk' || unit === 's') ? 1
        : (unit.startsWith('men') || unit === 'mnt' || unit === 'm') ? 60
        : (unit.startsWith('jam') || unit === 'j' || unit === 'h') ? 3600
        : (unit.startsWith('har') || unit === 'd') ? 86400
        : 0;
    const secs = Math.round(val * mult);
    if (secs < 5 || secs > 7 * 86400) return 0;
    return secs;
}

function parseToggle(cleanText, { cmd, aliases, allowBareStatus = false }) {
    const aliasGroup = `(?:${aliases.join('|')})`;
    // "nyalakan antibot" / "nyalakan fitur antibot di grup ini"
    const reOn = new RegExp(`^${ON_WORDS}\\s+(?:fitur\\s+|mode\\s+)?${aliasGroup}(?:\\s+(?:di\\s+)?(?:grup|gc)(?:\\s+ini)?)?$`, 'i');
    const reOnTail = new RegExp(`^(?:fitur\\s+|mode\\s+)?${aliasGroup}\\s+(?:on|aktif|nyala|hidup)$`, 'i');
    const reOff = new RegExp(`^${OFF_WORDS}\\s+(?:fitur\\s+|mode\\s+)?${aliasGroup}(?:\\s+(?:di\\s+)?(?:grup|gc)(?:\\s+ini)?)?$`, 'i');
    const reOffTail = new RegExp(`^(?:fitur\\s+|mode\\s+)?${aliasGroup}\\s+(?:off|nonaktif|mati)$`, 'i');
    const reStatus = new RegExp(`^${STATUS_WORDS}\\s+(?:fitur\\s+|mode\\s+)?${aliasGroup}(?:\\s+(?:di\\s+)?(?:grup|gc)(?:\\s+ini)?)?$`, 'i');
    const reStatusTail = new RegExp(`^(?:fitur\\s+|mode\\s+)?${aliasGroup}\\s+(?:status|cek)$`, 'i');

    if (reOn.test(cleanText) || reOnTail.test(cleanText)) return { cmd, args: ['on'] };
    if (reOff.test(cleanText) || reOffTail.test(cleanText)) return { cmd, args: ['off'] };
    if (reStatus.test(cleanText) || reStatusTail.test(cleanText)) return { cmd, args: ['status'] };
    if (allowBareStatus && new RegExp(`^(?:fitur\\s+|mode\\s+)?${aliasGroup}$`, 'i').test(cleanText)) {
        return { cmd, args: [] };
    }
    return null;
}

const TOGGLE_SPECS = [
    {
        cmd: 'notif',
        aliases: ['notif(?:ikasi)?', 'welcome(?:\\s*(?:&|dan|/)\\s*goodbye)?', 'goodbye', 'intro(?:card)?\\s*notif', 'pesan\\s+selamat\\s+datang', 'kartu\\s+welcome', 'sambutan(?:\\s+member)?']
    },
    {
        cmd: 'antibot',
        aliases: ['anti\\s*bot']
    },
    {
        cmd: 'antistatus',
        aliases: ['anti\\s*status', 'anti\\s*sw']
    },
    {
        cmd: 'antilink',
        aliases: ['anti\\s*link', 'anti\\s*tautan']
    },
    {
        cmd: 'ceklink',
        aliases: ['(?:auto\\s*)?cek\\s*link', 'proteksi\\s*link', 'scan\\s*link']
    },
    {
        cmd: 'badword',
        aliases: ['(?:anti\\s*)?bad\\s*word', 'filter\\s+kata(?:\\s+kasar)?', 'anti\\s*kata\\s+kasar', 'anti\\s*toxic']
    },
    {
        cmd: 'antispam',
        aliases: ['anti\\s*spam']
    },
    {
        cmd: 'antiforward',
        aliases: ['anti\\s*forward', 'anti\\s*terusan', 'anti\\s*promo(?:si)?', 'anti\\s*iklan']
    },
    {
        cmd: 'autoschedule',
        aliases: ['auto\\s*schedule', 'jadwal(?:\\s+tutup\\s*/?\\s*buka)?(?:\\s+otomatis)?', 'jadwal\\s+(?:grup|gc)']
    },
    {
        cmd: 'shield',
        aliases: ['shield', 'perisai', 'mode\\s+perisai']
    },
    {
        cmd: 'gruppic',
        aliases: ['gambar(?:\\s+bot)?', 'allow\\s*image', 'kirim\\s+gambar', 'gruppic']
    },
    {
        cmd: 'adzan',
        aliases: ['(?:pengingat\\s+|notif(?:ikasi)?\\s+)?adzan', 'jadwal\\s+(?:sholat|azan|adzan)']
    },
    {
        cmd: 'antidelete',
        aliases: ['anti\\s*delete', 'anti\\s*hapus', 'anti\\s*tarik']
    },
    {
        cmd: 'verifikasi',
        aliases: ['verif(?:ikasi)?(?:\\s+member)?']
    }
];

const CORE_PROTECTION_CMDS = ['antilink', 'badword', 'antispam', 'antibot', 'antistatus', 'antiforward', 'ceklink'];
const MULTI_FILLER_PART_RE = /^(?:dll|dsb|dst|dan\s+lain-?lain|dan\s+sebagainya|semuanya|semua|juga|ya|yah|dong|deh|aja|saja|sekarang|dulu|nih|kan|please|pls|plis|kak|bro|sis|bg|bang|min)$/i;
const MULTI_SEPARATOR_RE = /\s*(?:[,;\n]+|&|\+|\b(?:dan|sama|serta|lalu|terus|trus|abis\s+itu|habis\s+itu)\b)\s*/i;
const ACTION_ON_LEAD_RE = new RegExp(`^(${ON_WORDS})\\s+([\\s\\S]+)$`, 'i');
const ACTION_OFF_LEAD_RE = new RegExp(`^(${OFF_WORDS})\\s+([\\s\\S]+)$`, 'i');
const ACTION_STATUS_LEAD_RE = new RegExp(`^(${STATUS_WORDS})\\s+([\\s\\S]+)$`, 'i');
const ALL_PROTECTION_ALIAS_RE = /^(?:fitur\s+|mode\s+)?(?:semua|all)\s+(?:proteksi|keamanan|anti|pengaman|filter|fitur(?:\s+proteksi|\s+keamanan)?)(?:\s+(?:di\s+)?(?:grup|gc)(?:\s+ini)?)?$/i;
const MAX_MULTI_COMMANDS = 12;

function parseBareToggleAlias(cleanText = '') {
    const cleaned = String(cleanText || '')
        .trim()
        .replace(/^(?:fitur\s+|mode\s+|juga\s+|sama\s+)+/i, '')
        .replace(/\s+(?:di\s+)?(?:grup|gc)(?:\s+ini)?$/i, '')
        .replace(/\s+(?:dll|dsb|dst|dan\s+lain-?lain|dan\s+sebagainya)$/i, '')
        .trim();
    if (!cleaned) return null;

    if (/^verif(?:ikasi)?\s+strict$/i.test(cleaned)) {
        return { cmd: 'verifikasi', strict: true };
    }
    for (const spec of TOGGLE_SPECS) {
        const aliasGroup = `(?:${spec.aliases.join('|')})`;
        if (new RegExp(`^${aliasGroup}$`, 'i').test(cleaned)) {
            return { cmd: spec.cmd, strict: false };
        }
    }
    return null;
}

function buildToggleEntry(hit, action = 'on') {
    if (!hit) return null;
    if (hit.strict) return { cmd: 'verifikasi', args: ['strict', action] };
    return { cmd: hit.cmd, args: [action] };
}

function dedupeGroupControls(list = []) {
    const seen = new Set();
    const out = [];
    for (const item of list) {
        if (!item?.cmd) continue;
        const key = `${item.cmd}:${(item.args || []).join('|')}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
        if (out.length >= MAX_MULTI_COMMANDS) break;
    }
    return out;
}

function parseSingleGroupControl(bodyRaw = '') {
    const isQuestion = /\?$/.test(bodyRaw);
    const bodyNoPrefix = stripFillers(bodyRaw);
    const clean = stripTrailingFillers(bodyNoPrefix.replace(/[?.!]+$/g, '').trim());
    const low = clean.toLowerCase();

    if (!clean) return null;

    // Jangan bentrok dengan fitur AI Stevia lain (ingetin, memori, todo, cariin, vn, mode, gaya, dll)
    if (/^(?:vn|mode|gaya|speaker|suara|speed|tempo|status$|reset|help|bantuan|inget(?:in)?|memori|reminder|todo|catat\s+todo|cariin?|bikin\s+vn)\b/i.test(low)) {
        return null;
    }

    // Jangan salah tangkap pertanyaan penjelasan: "stevia jelasin apa itu antibot"
    if (/^(?:apa\s+itu|jelasin|jelaskan|kenapa|mengapa|gimana\s+cara|bagaimana\s+cara|maksud(?:nya)?|arti(?:nya)?)\b/i.test(low)) {
        return null;
    }

    // 1. MENU ADMIN / KONTROL GRUP / STATUS PROTEKSI GRUP
    if (/^(?:admin\s*menu|menu\s+admin|kontrol\s+(?:grup|gc)|panel\s+(?:admin|grup)|perintah\s+(?:admin|grup)|daftar\s+perintah\s+(?:admin|grup)|fitur\s+(?:admin|grup))$/i.test(low)) {
        return { cmd: 'adminmenu', args: [] };
    }
    if (/^(?:(?:cek|lihat|liat|info|apa|gimana)\s+)?(?:status\s+)?(?:proteksi(?:\s+grup)?|keamanan\s+grup|pengaturan\s+grup|setting\s+grup|fitur\s+grup|grup\s*&?\s*proteksi)$/i.test(low)
        || /^(?:cek|lihat|liat|info)\s+status\s+(?:grup|gc|proteksi)$/i.test(low)
        || /^status\s+(?:grup|gc|proteksi)$/i.test(low)) {
        return { cmd: 'statusgrup', args: [] };
    }

    // 2b. BADWORD CUSTOM PER GRUP (tambahin / hapus / list / reset badword)
    const addBadwordMatch = bodyNoPrefix.match(/^(?:tambah(?:kan|in)?|masukin|masukkan|add|set)\s+(?:daftar\s+)?(?:bad\s*word|kata\s+kasar)\s+([\s\S]+)$/i)
        || bodyNoPrefix.match(/^addbadword\s+([\s\S]+)$/i);
    if (addBadwordMatch && !isQuestion) {
        return { cmd: 'addbadword', args: addBadwordMatch[1].trim().split(/\s+/) };
    }
    const delBadwordMatch = bodyNoPrefix.match(/^(?:hapus|del(?:ete)?|buang|remove|hilangkan|hilangin)\s+(?:daftar\s+)?(?:bad\s*word|kata\s+kasar)\s+([\s\S]+)$/i)
        || bodyNoPrefix.match(/^delbadword\s+([\s\S]+)$/i);
    if (delBadwordMatch && !isQuestion) {
        return { cmd: 'delbadword', args: delBadwordMatch[1].trim().split(/\s+/) };
    }
    if (/^(?:(?:cek|lihat|liat|list|daftar|tampilkan)\s+)+(?:bad\s*word|kata\s+kasar)(?:\s+(?:custom|grup|gc))?$/i.test(low)
        || /^listbadword$/i.test(low)) {
        return { cmd: 'listbadword', args: [] };
    }
    if (/^reset\s+(?:bad\s*word|kata\s+kasar)(?:\s+(?:grup|gc))?$/i.test(low)) {
        return { cmd: 'resetbadword', args: [] };
    }

    // 2. TOGGLE UTAMA (notif, antibot, antistatus, antilink, badword, antispam, antiforward, autoschedule, verifikasi, shield, antidelete)
    for (const spec of TOGGLE_SPECS) {
        if (spec.cmd === 'verifikasi') continue;
        const hit = parseToggle(low, spec);
        if (hit) return hit;
    }

    // Verifikasi strict & normal
    if (new RegExp(`^${ON_WORDS}\\s+(?:mode\\s+)?verif(?:ikasi)?\\s+strict$`, 'i').test(low) || /^verif(?:ikasi)?\s+strict\s+on$/i.test(low)) {
        return { cmd: 'verifikasi', args: ['strict', 'on'] };
    }
    if (new RegExp(`^${OFF_WORDS}\\s+(?:mode\\s+)?verif(?:ikasi)?\\s+strict$`, 'i').test(low) || /^verif(?:ikasi)?\s+strict\s+off$/i.test(low)) {
        return { cmd: 'verifikasi', args: ['strict', 'off'] };
    }
    const verifHit = parseToggle(low, { cmd: 'verifikasi', aliases: ['verif(?:ikasi)?(?:\\s+member)?'] });
    if (verifHit) return verifHit;

    // Set waktu verifikasi (menit)
    const setVerifMatch = bodyNoPrefix.match(/^(?:set|atur|ubah|ganti)\s+(?:waktu|durasi|timeout)\s+verif(?:ikasi)?\s+(\d{1,3})\b/i)
        || bodyNoPrefix.match(/^setverif\s+(\d{1,3})\b/i);
    if (setVerifMatch) {
        return { cmd: 'setverif', args: [setVerifMatch[1]] };
    }

    // Lolos verifikasi manual
    const lolosMatch = bodyNoPrefix.match(/^(?:lolos(?:kan|in)?|verif(?:ikasi)?(?:\s+manual)?|terima)\s+(.+)$/i);
    if (lolosMatch && (/^@|^\+?\d{8,}/.test(lolosMatch[1].trim()) || /^lolos(?:kan|in)?$/i.test(bodyNoPrefix.trim().split(/\s+/)[0]))) {
        return { cmd: 'lolos', args: lolosMatch[1].trim().split(/\s+/) };
    }
    if (/^lolos(?:kan|in)?$/i.test(low)) {
        return { cmd: 'lolos', args: [] };
    }

    // 3. TUTUP / BUKA GRUP (termasuk sementara: "tutup grup dan buka lagi 5 menit", "tutup grup 5 menit")
    const tempCloseMatch = low.match(/^(?:tutup|kunci|lock|close|clg)\s+(?:grup|gc|group)(?:\s+(?:sebentar|sementara|dulu))?(?:\s+(?:selama|untuk|buat|dan\s+buka(?:\s+lagi|\s+kembali)?(?:\s+(?:dalam|setelah|habis))?|lalu\s+buka(?:\s+lagi)?(?:\s+(?:dalam|setelah))?|terus\s+buka(?:\s+lagi)?(?:\s+(?:dalam|setelah))?))?\s+(\d+(?:[.,]\d+)?)\s*(detik|dtk|menit|mnt|jam|hari)(?:\s+(?:lagi|ke\s*depan|nanti))?(?:\s+buka(?:\s+lagi)?)?$/i);
    if (tempCloseMatch && !isQuestion) {
        const secs = parseDurationSeconds(tempCloseMatch[1], tempCloseMatch[2]);
        if (secs > 0) return { cmd: 'clg', args: ['temp', String(secs)] };
    }
    const tempOpenMatch = low.match(/^(?:buka|unlock|open|opg)\s+(?:grup|gc|group)(?:\s+(?:sebentar|sementara|dulu))?(?:\s+(?:selama|untuk|buat|dan\s+tutup(?:\s+lagi|\s+kembali)?(?:\s+(?:dalam|setelah|habis))?|lalu\s+tutup(?:\s+lagi)?(?:\s+(?:dalam|setelah))?|terus\s+tutup(?:\s+lagi)?(?:\s+(?:dalam|setelah))?))?\s+(\d+(?:[.,]\d+)?)\s*(detik|dtk|menit|mnt|jam|hari)(?:\s+(?:lagi|ke\s*depan|nanti))?(?:\s+tutup(?:\s+lagi)?)?$/i);
    if (tempOpenMatch && !isQuestion) {
        const secs = parseDurationSeconds(tempOpenMatch[1], tempOpenMatch[2]);
        if (secs > 0) return { cmd: 'opg', args: ['temp', String(secs)] };
    }
    if (/^(?:tutup|kunci|lock|close|clg)\s*(?:grup|gc|group)?$/i.test(low) && !isQuestion) {
        if (/^(?:tutup|kunci|lock|close)$/i.test(low)) return null; // hindari kalimat ambigu tanpa kata grup/gc
        return { cmd: 'clg', args: [] };
    }
    if (/^(?:buka|unlock|open|opg)\s*(?:grup|gc|group)?$/i.test(low) && !isQuestion) {
        if (/^(?:buka|unlock|open)$/i.test(low)) return null;
        return { cmd: 'opg', args: [] };
    }

    // 4. JADWAL TUTUP / BUKA OTOMATIS (autoclose / autoopen)
    if (new RegExp(`^(?:${OFF_WORDS}|hapus)\\s+(?:auto\\s*close|jadwal\\s+tutup|tutup\\s+otomatis)(?:\\s+(?:grup|gc))?$`, 'i').test(low)
        || /^(?:auto\s*close|jadwal\s+tutup)\s+(?:off|mati|hapus|nonaktif)$/i.test(low)) {
        return { cmd: 'autoclose', args: ['off'] };
    }
    if (new RegExp(`^(?:${OFF_WORDS}|hapus)\\s+(?:auto\\s*open|jadwal\\s+buka|buka\\s+otomatis)(?:\\s+(?:grup|gc))?$`, 'i').test(low)
        || /^(?:auto\s*open|jadwal\s+buka)\s+(?:off|mati|hapus|nonaktif)$/i.test(low)) {
        return { cmd: 'autoopen', args: ['off'] };
    }
    const autoCloseMatch = bodyNoPrefix.match(/^(?:(?:set|atur|pasang|ubah|ganti)\s+)?(?:auto\s*close|jadwal\s+tutup|tutup\s+(?:grup|gc)\s+otomatis|tutup\s+otomatis)(?:\s+(?:jam|pukul))?\s+(\d{1,2}[:.]\d{2})\b/i);
    if (autoCloseMatch) {
        const t = normalizeTimeToken(autoCloseMatch[1]);
        if (t) return { cmd: 'autoclose', args: [t] };
    }
    const autoOpenMatch = bodyNoPrefix.match(/^(?:(?:set|atur|pasang|ubah|ganti)\s+)?(?:auto\s*open|jadwal\s+buka|buka\s+(?:grup|gc)\s+otomatis|buka\s+otomatis)(?:\s+(?:jam|pukul))?\s+(\d{1,2}[:.]\d{2})\b/i);
    if (autoOpenMatch) {
        const t = normalizeTimeToken(autoOpenMatch[1]);
        if (t) return { cmd: 'autoopen', args: [t] };
    }

    // 5. KICK / ADMIN / UNADMIN
    const kickMatch = bodyNoPrefix.match(/^(?:kick|keluarkan|keluarin|tendang|depak|remove)\b(?:\s+(.*))?$/i);
    if (kickMatch && !isQuestion) {
        const tail = (kickMatch[1] || '').replace(/^(?:si|member|user|orang|ini|itu)\s+/i, '').replace(/\s+(?:dari\s+(?:grup|gc)|ya|dong|sekarang)$/i, '').trim();
        // Izinkan reply tanpa argumen atau dengan @mention / nomor
        if (!tail || /@|\+?\d{7,}/.test(tail) || /^dia$/i.test(tail)) {
            return { cmd: 'kick', args: tail && !/^dia$/i.test(tail) ? tail.split(/\s+/) : [] };
        }
    }

    const promoteMatch = bodyNoPrefix.match(/^(?:jadikan|jadiin|angkat|naikkan|naikin|promote|admin(?:kan)?)\s+(?:si\s+)?(?:admin\s+)?(.+)$/i);
    if (promoteMatch && /^(?:admin|promote|jadikan|jadiin|angkat|naikkan|naikin)\b/i.test(bodyNoPrefix) && !isQuestion) {
        const rawRest = promoteMatch[1].trim();
        if (/(?:jadi\s+)?admin$/i.test(rawRest) || /^(?:jadikan|jadiin|angkat|naikkan|naikin)\s+admin\b/i.test(bodyNoPrefix) || /^promote\b/i.test(bodyNoPrefix) || /^admin(?:kan)?\s+@/i.test(bodyNoPrefix)) {
            const target = rawRest.replace(/\s+(?:jadi|sebagai)\s+admin$/i, '').replace(/\s+admin$/i, '').trim();
            return { cmd: 'admin', args: target && !/^(?:dia|ini|itu)$/i.test(target) ? target.split(/\s+/) : [] };
        }
    }

    const demoteMatch = bodyNoPrefix.match(/^(?:lepas(?:kan)?|copot|turunkan|turunin|hapus|cabut|demote|unadmin)\s+(?:(?:status|jabatan)\s+)?(?:admin\s+)?(.+)$/i);
    if (demoteMatch && !isQuestion) {
        const rawRest = demoteMatch[1].trim();
        const mentionsAdmin = /admin|demote|unadmin/i.test(bodyNoPrefix);
        if (mentionsAdmin && !/catatan|pesan|qc|rules|aturan|warn/i.test(rawRest)) {
            const target = rawRest.replace(/\s+(?:dari\s+)?admin$/i, '').trim();
            return { cmd: 'unadmin', args: target && !/^(?:dia|ini|itu)$/i.test(target) ? target.split(/\s+/) : [] };
        }
    }

    // 6. WARN / UNWARN / CEK WARN
    const warnMatch = bodyNoPrefix.match(/^(?:warn|peringatkan|beri\s+(?:warn|peringatan)|kasih\s+(?:warn|peringatan))\b(?:\s+(.*))?$/i);
    if (warnMatch && !isQuestion) {
        const rest = (warnMatch[1] || '').trim();
        return { cmd: 'warn', args: rest ? rest.split(/\s+/) : [] };
    }
    const unwarnMatch = bodyNoPrefix.match(/^(?:unwarn|hapus\s+(?:warn|peringatan)|reset\s+(?:warn|peringatan)|kurangi\s+warn)\b(?:\s+(.*))?$/i);
    if (unwarnMatch && !isQuestion) {
        const rest = (unwarnMatch[1] || '').trim();
        return { cmd: 'unwarn', args: rest ? rest.split(/\s+/) : [] };
    }
    const cekWarnMatch = low.match(/^(?:cek\s*warn|status\s+warn|lihat\s+warn|daftar\s+warn|cekwarn)(?:\s+(.*))?$/i);
    if (cekWarnMatch) {
        const rest = (cekWarnMatch[1] || '').trim();
        return { cmd: 'cekwarn', args: rest ? rest.split(/\s+/) : [] };
    }

    // 7. HAPUS PESAN (DELETE)
    if (/^(?:hapus|delete|del)\s+(?:pesan|chat)(?:\s+(?:ini|itu|tersebut))?$/i.test(low) || /^(?:del|delete)$/i.test(low)) {
        return { cmd: 'del', args: [] };
    }

    // 8. TAGALL / HIDETAG / TAGADMIN / LAPOR
    const tagAllMatch = bodyNoPrefix.match(/^(?:tag\s*all|tagall|tag\s+semua(?:nya)?|sebut\s+semua(?:nya)?|panggil\s+semua(?:nya)?)\b(?:\s+([\s\S]*))?$/i);
    if (tagAllMatch && !isQuestion) {
        const msgText = (tagAllMatch[1] || '').trim();
        return { cmd: 'tagall', args: msgText ? msgText.split(/\s+/) : [] };
    }
    const hideTagMatch = bodyNoPrefix.match(/^(?:hide\s*tag|hidetag|tag\s+diam(?:-diam)?|tag\s+tersembunyi|pengumuman)\b(?:\s+([\s\S]*))?$/i);
    if (hideTagMatch && !isQuestion) {
        const msgText = (hideTagMatch[1] || '').trim();
        return { cmd: 'hidetag', args: msgText ? msgText.split(/\s+/) : [] };
    }
    const tagAdminMatch = bodyNoPrefix.match(/^(?:tag\s*admin|tagadmin|panggil\s+admin|sebut\s+admin)\b(?:\s+([\s\S]*))?$/i);
    if (tagAdminMatch && !isQuestion) {
        const msgText = (tagAdminMatch[1] || '').trim();
        return { cmd: 'tagadmin', args: msgText ? msgText.split(/\s+/) : [] };
    }
    const laporMatch = bodyNoPrefix.match(/^(?:lapor(?:kan)?|report)\b(?:\s+([\s\S]*))?$/i);
    if (laporMatch && !isQuestion) {
        const reason = (laporMatch[1] || '').trim();
        return { cmd: 'lapor', args: reason ? reason.split(/\s+/) : [] };
    }

    // 9. INFO GRUP / LINK GRUP / FOTO GRUP / INVITE
    if (/^(?:(?:cek|lihat|liat|tampilkan|kasih|minta)\s+)?(?:info|detail|profil)\s+(?:grup|gc|group)(?:\s+ini)?$/i.test(low)
        || /^(?:infogrup|infogroup|groupinfo|grupinfo)$/i.test(low)) {
        return { cmd: 'infogrup', args: [] };
    }
    if (/^(?:(?:cek|lihat|liat|tampilkan|kasih|minta|bagi(?:in)?|kirim(?:kan|in)?|ambil(?:in)?)\s+)?(?:link|tautan)\s+(?:grup|gc|group)(?:\s+ini)?$/i.test(low)
        || /^(?:linkgrup|linkgroup)$/i.test(low)) {
        return { cmd: 'linkgrup', args: [] };
    }
    if (/^(?:ganti|ubah|set|atur|update)\s+(?:foto|pp|gambar|profil)\s+(?:grup|gc|group)$/i.test(low)
        || /^gruppic$/i.test(low)) {
        return { cmd: 'gruppic', args: [] };
    }
    const inviteMatch = bodyNoPrefix.match(/^(?:invite|invt|undang|masukkan|masukin)\s+(\+?[0-9][0-9\s\-]{7,18})\b/i);
    if (inviteMatch) {
        return { cmd: 'invt', args: [inviteMatch[1].replace(/[^0-9]/g, '')] };
    }

    // 10. RULES / ATURAN GRUP
    const setRulesMatch = bodyNoPrefix.match(/^(?:set|atur|ubah|ganti|simpan)\s+(?:rules|aturan(?:\s+(?:grup|gc))?)\s+([\s\S]+)$/i)
        || bodyNoPrefix.match(/^setrules\s+([\s\S]+)$/i);
    if (setRulesMatch) {
        return { cmd: 'setrules', args: setRulesMatch[1].trim().split(/\s+/) };
    }
    if (/^(?:(?:cek|lihat|liat|tampilkan|kasih|minta|baca)\s+)?(?:rules|aturan)(?:\s+(?:grup|gc|group)(?:\s+ini)?)?$/i.test(low)) {
        return { cmd: 'rules', args: [] };
    }

    // 11. CATATAN GRUP
    const setCatatanMatch = bodyNoPrefix.match(/^(?:set|atur|simpan|tambah|buat|ubah|ganti)\s+catatan(?:\s+(?:grup|gc))?\s+([\s\S]+)$/i)
        || bodyNoPrefix.match(/^setcatatan\s+([\s\S]+)$/i);
    if (setCatatanMatch) {
        return { cmd: 'setcatatan', args: setCatatanMatch[1].trim().split(/\s+/) };
    }
    const delCatatanMatch = bodyNoPrefix.match(/^(?:hapus|del(?:ete)?|buang)\s+catatan(?:\s+(?:grup|gc))?\s+([\s\S]+)$/i)
        || bodyNoPrefix.match(/^(?:del|hapus)catatan\s+([\s\S]+)$/i);
    if (delCatatanMatch) {
        return { cmd: 'delcatatan', args: delCatatanMatch[1].trim().split(/\s+/) };
    }
    const viewCatatanMatch = bodyNoPrefix.match(/^(?:(?:cek|lihat|liat|tampilkan|daftar|buka)\s+)?catatan(?:\s+(?:grup|gc))?(?:\s+(.+))?$/i);
    if (viewCatatanMatch && !/^(?:todo|pribadi|saya|ku)\b/i.test(viewCatatanMatch[1] || '')) {
        const key = (viewCatatanMatch[1] || '').trim();
        return { cmd: 'catatan', args: key ? key.split(/\s+/) : [] };
    }

    // 12. INTROCARD / OUTROCARD / OUTCARD (WELCOME / GOODBYE)
    const rawTrimmed = bodyRaw.replace(/^(?:(?:tolong|coba|dong|bisa|mohon|please|pls|bantuin|bantu|yuk|ya|kak|bot|stevia?|stevi|sekarang|dulu|langsung)\s+)+/i, '').trim();
    if (/^(?:(?:cek|lihat|liat|tampilkan|info|status|apa|gimana)\s+)+(?:intro\s*card|pesan\s+welcome|teks\s+welcome|welcome\s+card|kartu\s+welcome)(?:\s+(?:yang\s+akti[fd]|yg\s+akti[fd]|akti[fd]|sekarang|grup(?:\s+ini)?|gc(?:\s+ini)?))?$/i.test(low)
        || /^cek\s*intro\s*card(?:\s+(?:yang\s+)?akti[fd])?$/i.test(low)
        || /^(?:intro\s*card|welcome\s+card)(?:\s+(?:akti[fd]|yang\s+akti[fd]))?$/i.test(low)) {
        return { cmd: 'cekintrocard', args: [] };
    }
    if (/^(?:(?:cek|lihat|liat|tampilkan|info|status|apa|gimana)\s+)+(?:out(?:ro)?\s*card|pesan\s+goodbye|teks\s+goodbye|goodbye\s+card|kartu\s+goodbye)(?:\s+(?:yang\s+akti[fd]|yg\s+akti[fd]|akti[fd]|sekarang|grup(?:\s+ini)?|gc(?:\s+ini)?))?$/i.test(low)
        || /^cek\s*out(?:ro)?\s*card(?:\s+(?:yang\s+)?akti[fd])?$/i.test(low)
        || /^(?:out(?:ro)?\s*card|goodbye\s+card)(?:\s+(?:akti[fd]|yang\s+akti[fd]))?$/i.test(low)) {
        return { cmd: 'cekoutrocard', args: [] };
    }
    const setIntroMatch = rawTrimmed.match(/^(?:set|atur|ubah|ganti|pasang)\s+(?:intro\s*card|pesan\s+welcome|teks\s+welcome|welcome(?:\s+card)?)\s+([\s\S]+)$/i)
        || rawTrimmed.match(/^set\s*intro\s*card\s+([\s\S]+)$/i);
    if (setIntroMatch) {
        return { cmd: 'setintrocard', args: [setIntroMatch[1].trim()] };
    }
    if (/^(?:(?:set|atur|ubah|ganti|pasang)\s+(?:intro\s*card|pesan\s+welcome|teks\s+welcome|welcome\s+card)|set\s*intro\s*card)$/i.test(low)) {
        return { cmd: 'setintrocard', args: [] };
    }
    const setOutMatch = rawTrimmed.match(/^(?:set|atur|ubah|ganti|pasang)\s+(?:out(?:ro)?\s*card|pesan\s+goodbye|teks\s+goodbye|goodbye(?:\s+card)?)\s+([\s\S]+)$/i)
        || rawTrimmed.match(/^set\s*out(?:ro)?\s*card\s+([\s\S]+)$/i);
    if (setOutMatch) {
        return { cmd: 'setoutrocard', args: [setOutMatch[1].trim()] };
    }
    if (/^(?:(?:set|atur|ubah|ganti|pasang)\s+(?:out(?:ro)?\s*card|pesan\s+goodbye|teks\s+goodbye|goodbye\s+card)|set\s*out(?:ro)?\s*card)$/i.test(low)) {
        return { cmd: 'setoutrocard', args: [] };
    }

    // 13. STATISTIK PESAN / AFK / QUICK CHAT (QC)
    if (/^(?:list\s*pesan|rekap\s+pesan|statistik\s+pesan|cek\s+list\s+pesan|siapa\s+paling\s+aktif)$/i.test(low)) {
        return { cmd: 'listpesan', args: [] };
    }
    if (/^(?:total\s*pesan|jumlah\s+pesan|cek\s+total\s+pesan)$/i.test(low)) {
        return { cmd: 'totalpesan', args: [] };
    }
    const afkMatch = bodyNoPrefix.match(/^(?:(?:izin|mode|set)\s+)?afk\b(?:\s+([\s\S]*))?$/i);
    if (afkMatch && !isQuestion) {
        const reason = (afkMatch[1] || '').trim();
        return { cmd: 'afk', args: reason ? reason.split(/\s+/) : [] };
    }
    const setQcMatch = bodyNoPrefix.match(/^(?:set|atur|pasang)\s*qc\s+([\s\S]+)$/i)
        || bodyNoPrefix.match(/^setqc\s+([\s\S]+)$/i);
    if (setQcMatch) {
        return { cmd: 'setqc', args: setQcMatch[1].trim().split(/\s+/) };
    }
    if (/^(?:hapus|del(?:ete)?|matikan)\s*qc$/i.test(low) || /^delqc$/i.test(low)) {
        return { cmd: 'delqc', args: [] };
    }

    return null;
}

/**
 * Mengurai satu atau beberapa perintah kontrol grup natural yang diawali nama bot / "stevia ...".
 * Contoh:
 *   "stevia nyalain badword, antilink, antispam"
 *   "stevia aktifin antilink & antibot dan matiin antispam"
 *   "stevia nyalain semua proteksi"
 *   "stevia antilink on, badword off, tutup grup 5 menit"
 */
export function parseSteviaGroupControls(rawText = '', botName = '') {
    const text = String(rawText || '').trim();
    if (!text) return [];

    const lead = text.match(buildLeadRegex(botName));
    if (!lead) return [];

    const bodyRaw = lead[1].trim();
    if (!bodyRaw) return [];

    // 1. Coba perintah tunggal lebih dulu agar argumen bebas (setrules, setcatatan, dll.) & temp close tidak terpecah
    const singleHit = parseSingleGroupControl(bodyRaw);
    if (singleHit) return [singleHit];

    // Hindari menangkap kalimat pertanyaan umum atau perintah AI non-moderasi
    const isQuestion = /\?$/.test(bodyRaw);
    const bodyNoPrefix = stripFillers(bodyRaw);
    const clean = stripTrailingFillers(bodyNoPrefix.replace(/[?.!]+$/g, '').trim());
    const low = clean.toLowerCase();
    if (!clean || isQuestion) return [];
    if (/^(?:vn|mode|gaya|speaker|suara|speed|tempo|status$|reset|help|bantuan|inget(?:in)?|memori|reminder|todo|catat\s+todo|cariin?|bikin\s+vn)\b/i.test(low)) {
        return [];
    }
    if (/^(?:apa\s+itu|jelasin|jelaskan|kenapa|mengapa|gimana\s+cara|bagaimana\s+cara|maksud(?:nya)?|arti(?:nya)?)\b/i.test(low)) {
        return [];
    }

    // 2. Preset "nyalain/matiin/cek semua proteksi"
    const allOnMatch = low.match(ACTION_ON_LEAD_RE);
    if (allOnMatch && ALL_PROTECTION_ALIAS_RE.test(allOnMatch[2].trim())) {
        return CORE_PROTECTION_CMDS.map(cmd => ({ cmd, args: ['on'] }));
    }
    const allOffMatch = low.match(ACTION_OFF_LEAD_RE);
    if (allOffMatch && ALL_PROTECTION_ALIAS_RE.test(allOffMatch[2].trim())) {
        return CORE_PROTECTION_CMDS.map(cmd => ({ cmd, args: ['off'] }));
    }
    const allStatusMatch = low.match(ACTION_STATUS_LEAD_RE);
    if (allStatusMatch && ALL_PROTECTION_ALIAS_RE.test(allStatusMatch[2].trim())) {
        return [{ cmd: 'statusgrup', args: [] }];
    }

    // 3. Pecah multi-command berdasarkan koma, titik koma, newline, &, +, dan, sama, serta, lalu, terus
    if (MULTI_SEPARATOR_RE.test(clean)) {
        const rawParts = clean.split(MULTI_SEPARATOR_RE).map(p => stripFillers(stripTrailingFillers(p))).filter(Boolean);
        const results = [];
        let activeAction = null;
        let sawUnparsed = false;

        for (let i = 0; i < rawParts.length; i++) {
            const part = rawParts[i].trim();
            if (!part) continue;

            // Abaikan filler seperti "dll", "dsb", "juga" (terutama di akhir daftar)
            if (MULTI_FILLER_PART_RE.test(part)) continue;

            // Cek jika segmen adalah perintah lengkap mandiri (mis. "nyalain antilink", "matiin badword", "tutup grup 5 menit")
            const standalone = parseSingleGroupControl(part);
            if (standalone) {
                results.push(standalone);
                if (standalone.args?.length === 1 && ['on', 'off', 'status'].includes(standalone.args[0])) {
                    activeAction = standalone.args[0];
                } else if (standalone.args?.length === 2 && standalone.args[0] === 'strict' && ['on', 'off'].includes(standalone.args[1])) {
                    activeAction = standalone.args[1];
                } else {
                    // Jangan wariskan kata kerja toggle ke segmen setelah perintah non-toggle (mis. "tutup grup")
                    activeAction = null;
                }
                continue;
            }

            // Cek jika segmen adalah "<aksi> semua proteksi"
            const pAllOn = part.match(ACTION_ON_LEAD_RE);
            if (pAllOn && ALL_PROTECTION_ALIAS_RE.test(pAllOn[2].trim())) {
                activeAction = 'on';
                results.push(...CORE_PROTECTION_CMDS.map(cmd => ({ cmd, args: ['on'] })));
                continue;
            }
            const pAllOff = part.match(ACTION_OFF_LEAD_RE);
            if (pAllOff && ALL_PROTECTION_ALIAS_RE.test(pAllOff[2].trim())) {
                activeAction = 'off';
                results.push(...CORE_PROTECTION_CMDS.map(cmd => ({ cmd, args: ['off'] })));
                continue;
            }

            // Cek jika segmen mewarisi aksi sebelumnya (mis. "nyalain badword, antilink, antispam")
            if (activeAction) {
                const bareHit = parseBareToggleAlias(part);
                if (bareHit) {
                    results.push(buildToggleEntry(bareHit, activeAction));
                    continue;
                }
            }

            // Cek jika segmen berisi daftar fitur dipisah spasi (mis. "nyalain badword antilink antispam")
            const leadActionMatch = part.match(ACTION_ON_LEAD_RE)
                || part.match(ACTION_OFF_LEAD_RE)
                || part.match(ACTION_STATUS_LEAD_RE);
            const segAction = part.match(ACTION_ON_LEAD_RE) ? 'on'
                : (part.match(ACTION_OFF_LEAD_RE) ? 'off'
                    : (part.match(ACTION_STATUS_LEAD_RE) ? 'status' : activeAction));
            if (segAction) {
                const candidateTail = leadActionMatch ? leadActionMatch[2].trim() : part;
                const tokens = candidateTail.split(/\s+/).filter(t => t && !MULTI_FILLER_PART_RE.test(t));
                if (tokens.length >= 2) {
                    const bareList = tokens.map(parseBareToggleAlias);
                    if (bareList.every(Boolean)) {
                        activeAction = segAction;
                        results.push(...bareList.map(h => buildToggleEntry(h, segAction)));
                        continue;
                    }
                }
            }

            sawUnparsed = true;
            break;
        }

        const deduped = dedupeGroupControls(results);
        if (!sawUnparsed && deduped.length >= 2) {
            return deduped;
        }
    }

    // 4. Dukung daftar dipisah spasi murni tanpa koma: "stevia nyalain badword antilink antispam"
    const spaceAction = low.match(ACTION_ON_LEAD_RE) ? { action: 'on', rest: low.match(ACTION_ON_LEAD_RE)[2] }
        : (low.match(ACTION_OFF_LEAD_RE) ? { action: 'off', rest: low.match(ACTION_OFF_LEAD_RE)[2] }
            : (low.match(ACTION_STATUS_LEAD_RE) ? { action: 'status', rest: low.match(ACTION_STATUS_LEAD_RE)[2] } : null));
    if (spaceAction) {
        const tokens = spaceAction.rest.trim().split(/\s+/).filter(t => t && !MULTI_FILLER_PART_RE.test(t));
        if (tokens.length >= 2) {
            const parsedTokens = tokens.map(parseBareToggleAlias);
            if (parsedTokens.every(Boolean)) {
                return dedupeGroupControls(parsedTokens.map(h => buildToggleEntry(h, spaceAction.action)));
            }
        }
    }

    return [];
}

/**
 * Kompatibilitas lama: mengembalikan perintah pertama atau null.
 */
export function parseSteviaGroupControl(rawText = '', botName = '') {
    return parseSteviaGroupControls(rawText, botName)[0] || null;
}

/**
 * Bungkus ulang pesan asli agar handler command yang ada menerima teks `!cmd args`
 * tanpa menghilangkan contextInfo (reply / mention) maupun metadata pengirim.
 */
export function buildSyntheticGroupMsg(origMsg, parsed) {
    const cmdLine = `!${parsed.cmd}${parsed.args?.length ? ` ${parsed.args.join(' ')}` : ''}`;
    const origContent = origMsg?.message || {};
    const origContext = origContent?.extendedTextMessage?.contextInfo
        || origContent?.imageMessage?.contextInfo
        || origContent?.videoMessage?.contextInfo
        || origContent?.documentMessage?.contextInfo
        || undefined;

    const nextMessage = { ...origContent };
    if (origContext) {
        nextMessage.extendedTextMessage = {
            ...(origContent.extendedTextMessage || {}),
            text: cmdLine,
            contextInfo: origContext
        };
        delete nextMessage.conversation;
    } else {
        nextMessage.conversation = cmdLine;
    }

    return {
        ...origMsg,
        message: nextMessage
    };
}
