// ==================== EKONOMI: DAILY STREAK & TOKO ITEM ====================
// Item eksklusif terhubung langsung dengan Studio Desain Profil Card (tema & stiker)

export const DAILY_BASE_SALDO = 50_000;
export const DAILY_STREAK_STEP_SALDO = 20_000;
export const DAILY_SEVEN_DAY_BONUS = 50_000;
export const DAILY_BASE_XP = 15;
export const DAILY_STREAK_STEP_XP = 5;

export const SHOP_ITEMS = Object.freeze([
    // 4 Tema Latar Eksklusif
    {
        code: 1,
        id: 'theme:aurora_pastel',
        kind: 'theme',
        targetId: 'aurora_pastel',
        name: 'Tema Aurora Pastel',
        category: 'cute',
        price: 150_000,
        description: 'Gradasi mint-pink-violet berkilau dengan sparkle & renda.'
    },
    {
        code: 2,
        id: 'theme:sakura_night',
        kind: 'theme',
        targetId: 'sakura_night',
        name: 'Tema Sakura Midnight',
        category: 'cute',
        price: 200_000,
        description: 'Langit malam indigo bertabur kelopak sakura & bintang.'
    },
    {
        code: 3,
        id: 'theme:eclipse_neon',
        kind: 'theme',
        targetId: 'eclipse_neon',
        name: 'Tema Eclipse Neon',
        category: 'cool',
        price: 250_000,
        description: 'Nuansa gerhana cyber dengan sudut HUD & garis kecepatan.'
    },
    {
        code: 4,
        id: 'theme:champagne_luxe',
        kind: 'theme',
        targetId: 'champagne_luxe',
        name: 'Tema Champagne Luxe',
        category: 'cool',
        price: 400_000,
        description: 'Bingkai rose-gold mewah dengan kilau bara & bintang emas.'
    },
    // 6 Stiker Vektor Eksklusif
    {
        code: 5,
        id: 'sticker:couple_rings',
        kind: 'sticker',
        targetId: 'couple_rings',
        name: 'Stiker Cincin Kembar',
        category: 'cute',
        price: 75_000,
        description: 'Sepasang cincin emas bertaut dengan permata hati.'
    },
    {
        code: 6,
        id: 'sticker:butterfly_aura',
        kind: 'sticker',
        targetId: 'butterfly_aura',
        name: 'Stiker Kupu-Kupu Kristal',
        category: 'cute',
        price: 100_000,
        description: 'Kupu-kupu berkilau bening bergaya estetik.'
    },
    {
        code: 7,
        id: 'sticker:angel_wings',
        kind: 'sticker',
        targetId: 'angel_wings',
        name: 'Stiker Sayap Malaikat',
        category: 'cute',
        price: 120_000,
        description: 'Sepasang sayap putih lembut cocok di sekitar foto profil.'
    },
    {
        code: 8,
        id: 'sticker:phantom_flame',
        kind: 'sticker',
        targetId: 'phantom_flame',
        name: 'Stiker Api Biru Phantom',
        category: 'cool',
        price: 110_000,
        description: 'Kobaran api biru-cyan bernuansa mistis & tajam.'
    },
    {
        code: 9,
        id: 'sticker:samurai_katana',
        kind: 'sticker',
        targetId: 'samurai_katana',
        name: 'Stiker Katana Neon',
        category: 'cool',
        price: 150_000,
        description: 'Bilah katana futuristik dengan kilau neon.'
    },
    {
        code: 10,
        id: 'sticker:golden_dragon',
        kind: 'sticker',
        targetId: 'golden_dragon',
        name: 'Stiker Emblem Naga Emas',
        category: 'cool',
        price: 220_000,
        description: 'Lambang naga emas legendaris untuk kartu profil premium.'
    }
]);

const SHOP_BY_ID = new Map(SHOP_ITEMS.map((i) => [i.id, i]));
const SHOP_BY_CODE = new Map(SHOP_ITEMS.map((i) => [String(i.code), i]));
const SHOP_BY_TARGET = new Map(SHOP_ITEMS.map((i) => [i.targetId.toLowerCase(), i]));

export function formatRupiah(value = 0) {
    return `Rp ${Math.max(0, Math.floor(Number(value) || 0)).toLocaleString('id-ID')}`;
}

export function getWibDateKey(date = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Jakarta',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(date);
    const map = {};
    for (const p of parts) map[p.type] = p.value;
    return `${map.year}-${map.month}-${map.day}`;
}

function getPreviousDateKey(dateKey) {
    const [y, m, d] = String(dateKey).split('-').map(Number);
    if (!y || !m || !d) return '';
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() - 1);
    const yy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
}

export function getDailyRewardPreview(streak = 1) {
    const safeStreak = Math.max(1, Math.floor(Number(streak) || 1));
    const cycleDay = ((safeStreak - 1) % 7) + 1;
    const isSevenDayBonus = cycleDay === 7;
    const saldo = DAILY_BASE_SALDO
        + (cycleDay - 1) * DAILY_STREAK_STEP_SALDO
        + (isSevenDayBonus ? DAILY_SEVEN_DAY_BONUS : 0);
    const xp = DAILY_BASE_XP + (cycleDay - 1) * DAILY_STREAK_STEP_XP;
    return { streak: safeStreak, cycleDay, isSevenDayBonus, saldo, xp };
}

export function claimDailyReward(userDB, userKey, now = new Date()) {
    if (!userDB || !userKey || !userDB[userKey]) {
        return { ok: false, reason: 'not_registered' };
    }
    const user = userDB[userKey];
    const todayKey = getWibDateKey(now);
    const yesterdayKey = getPreviousDateKey(todayKey);

    if (user.lastDailyDate === todayKey) {
        return {
            ok: false,
            reason: 'already_claimed',
            streak: Math.max(1, Number(user.dailyStreak) || 1),
            todayKey
        };
    }

    const prevStreak = Math.max(0, Number(user.dailyStreak) || 0);
    const nextStreak = user.lastDailyDate === yesterdayKey ? prevStreak + 1 : 1;
    const reward = getDailyRewardPreview(nextStreak);

    user.dailyStreak = nextStreak;
    user.lastDailyDate = todayKey;
    user.saldo = (Number(user.saldo) || 0) + reward.saldo;
    user.xp = (Number(user.xp) || 0) + reward.xp;

    return {
        ok: true,
        streak: nextStreak,
        cycleDay: reward.cycleDay,
        isSevenDayBonus: reward.isSevenDayBonus,
        saldoAdded: reward.saldo,
        xpAdded: reward.xp,
        newSaldo: user.saldo,
        newXp: user.xp,
        todayKey
    };
}

export function getItemByIdOrCode(raw = '') {
    const clean = String(raw || '').trim();
    if (!clean) return null;
    if (SHOP_BY_ID.has(clean)) return SHOP_BY_ID.get(clean);
    if (SHOP_BY_CODE.has(clean)) return SHOP_BY_CODE.get(clean);
    const lower = clean.toLowerCase().replace(/^(theme|sticker):/, '');
    if (SHOP_BY_TARGET.has(lower)) return SHOP_BY_TARGET.get(lower);
    // Fuzzy exact name match
    const normalized = lower.replace(/[^a-z0-9]/g, '');
    return SHOP_ITEMS.find((i) =>
        i.name.toLowerCase().replace(/[^a-z0-9]/g, '') === normalized
        || i.targetId.toLowerCase().replace(/[^a-z0-9]/g, '') === normalized
    ) || null;
}

export function getUserUnlockedShopItems(userObj = null, { isOwner = false } = {}) {
    if (isOwner) return SHOP_ITEMS.map((i) => i.id);
    if (!userObj || !Array.isArray(userObj.ownedShopItems)) return [];
    return userObj.ownedShopItems.filter((id) => SHOP_BY_ID.has(id));
}

export function hasItemUnlocked(userObj = null, itemId = '', isOwner = false) {
    if (isOwner) return true;
    const item = getItemByIdOrCode(itemId);
    if (!item) return false;
    return getUserUnlockedShopItems(userObj).includes(item.id);
}

export function getShopCatalog(userObj = null, { isOwner = false } = {}) {
    const owned = new Set(getUserUnlockedShopItems(userObj, { isOwner }));
    return SHOP_ITEMS.map((item) => ({
        ...item,
        unlocked: owned.has(item.id)
    }));
}

export function buyShopItem(userDB, userKey, idOrCode) {
    if (!userDB || !userKey || !userDB[userKey]) {
        return { ok: false, reason: 'not_registered' };
    }
    const item = getItemByIdOrCode(idOrCode);
    if (!item) {
        return { ok: false, reason: 'not_found' };
    }
    const user = userDB[userKey];
    const owned = Array.isArray(user.ownedShopItems) ? [...user.ownedShopItems] : [];
    if (owned.includes(item.id)) {
        return { ok: false, reason: 'already_owned', item };
    }
    const saldo = Number(user.saldo) || 0;
    if (saldo < item.price) {
        return {
            ok: false,
            reason: 'insufficient_saldo',
            item,
            saldo,
            shortage: item.price - saldo
        };
    }

    user.saldo = saldo - item.price;
    owned.push(item.id);
    user.ownedShopItems = owned;

    return {
        ok: true,
        item,
        newSaldo: user.saldo,
        ownedItems: owned
    };
}
