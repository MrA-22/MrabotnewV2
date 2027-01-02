// ==================== SISTEM MANCING, TAS IKAN & AKUARIUM ====================

export const MAX_BAG_SLOTS = 50;
export const MAX_AQUARIUM_SLOTS = 15;
export const FISH_COOLDOWN_MS = 10_000;
const UNLIMITED_LIMIT = 999999;

export const RARITY_META = Object.freeze({
    sampah: { id: 'sampah', label: 'Sampah', badge: '🗑️ Sampah', rank: 0, chance: 12 },
    umum: { id: 'umum', label: 'Umum', badge: '⚪ Umum', rank: 1, chance: 46 },
    langka: { id: 'langka', label: 'Langka', badge: '🔵 Langka', rank: 2, chance: 25 },
    epik: { id: 'epik', label: 'Epik', badge: '🟣 Epik', rank: 3, chance: 11 },
    legendaris: { id: 'legendaris', label: 'Legendaris', badge: '🟡 Legendaris', rank: 4, chance: 4.8 },
    mitik: { id: 'mitik', label: 'Mitik', badge: '🔥 Mitik', rank: 5, chance: 1.2 }
});

export const FISHING_RODS = Object.freeze([
    { level: 0, id: 'bambu', emoji: '🎋', name: 'Joran Bambu', price: 0, cooldownMs: 10_000, luckMult: 1.0, trashMult: 1.0, desc: 'Joran standar pemula.' },
    { level: 1, id: 'fiber', emoji: '🎣', name: 'Joran Fiber', price: 150_000, cooldownMs: 8_500, luckMult: 1.2, trashMult: 0.8, desc: '+20% peluang langka+, jeda 8.5 dtk.' },
    { level: 2, id: 'karbon', emoji: '⚡', name: 'Joran Karbon', price: 400_000, cooldownMs: 7_000, luckMult: 1.45, trashMult: 0.6, desc: '+45% peluang langka+, jeda 7 dtk.' },
    { level: 3, id: 'titanium', emoji: '🔷', name: 'Joran Titanium', price: 900_000, cooldownMs: 5_500, luckMult: 1.75, trashMult: 0.4, desc: '+75% peluang langka+, jeda 5.5 dtk.' },
    { level: 4, id: 'mitik', emoji: '🔱', name: 'Joran Mitik Samudra', price: 2_000_000, cooldownMs: 4_000, luckMult: 2.15, trashMult: 0.15, desc: '+115% peluang langka+, jeda 4 dtk.' }
]);

export const FISHING_BAITS = Object.freeze([
    { id: 'cacing', emoji: '🪱', name: 'Umpan Cacing', packQty: 5, price: 50_000, luckMult: 1.15, highMult: 1.1, trashMult: 0.5, desc: 'Isi 5× · Sampah -50%, langka +15%.' },
    { id: 'udang', emoji: '🦐', name: 'Umpan Udang', packQty: 5, price: 120_000, luckMult: 1.3, highMult: 1.4, trashMult: 0, desc: 'Isi 5× · Tanpa sampah, epik+ naik 40%.' },
    { id: 'emas', emoji: '✨', name: 'Umpan Emas', packQty: 3, price: 250_000, luckMult: 1.5, highMult: 2.0, trashMult: 0, desc: 'Isi 3× · Tanpa sampah, legend/mitik ×2!' }
]);

export const BAIT_PRIORITY = ['emas', 'udang', 'cacing'];

export const FISH_CATALOG = Object.freeze([
    // Sampah (tidak disimpan di tas)
    { id: 'batu_bata', emoji: '🧱', nama: 'Batu Bata', rarity: 'sampah', basePrice: 0, baseXp: 0, limitBonus: 0, minKg: 0.5, maxKg: 2.0 },
    { id: 'kayu_busuk', emoji: '🪵', nama: 'Kayu Busuk', rarity: 'sampah', basePrice: 0, baseXp: 0, limitBonus: 0, minKg: 0.5, maxKg: 3.0 },
    { id: 'ember_bocor', emoji: '🪣', nama: 'Ember Bocor', rarity: 'sampah', basePrice: 0, baseXp: 0, limitBonus: 0, minKg: 0.4, maxKg: 1.2 },
    { id: 'sandal_sebelah', emoji: '🩴', nama: 'Sandal Sebelah', rarity: 'sampah', basePrice: 0, baseXp: 0, limitBonus: 0, minKg: 0.2, maxKg: 0.5 },
    { id: 'kaleng_penyok', emoji: '🥫', nama: 'Kaleng Penyok', rarity: 'sampah', basePrice: 0, baseXp: 0, limitBonus: 0, minKg: 0.1, maxKg: 0.3 },

    // Umum
    { id: 'ikan_lele', emoji: '🐟', nama: 'Ikan Lele', rarity: 'umum', basePrice: 18000, baseXp: 6, limitBonus: 0, minKg: 0.5, maxKg: 2.8 },
    { id: 'ikan_nila', emoji: '🐠', nama: 'Ikan Nila', rarity: 'umum', basePrice: 16000, baseXp: 5, limitBonus: 0, minKg: 0.3, maxKg: 1.8 },
    { id: 'ikan_mas', emoji: '🐡', nama: 'Ikan Mas', rarity: 'umum', basePrice: 20000, baseXp: 7, limitBonus: 0, minKg: 0.4, maxKg: 2.5 },
    { id: 'udang', emoji: '🦐', nama: 'Udang Laut', rarity: 'umum', basePrice: 15000, baseXp: 4, limitBonus: 0, minKg: 0.2, maxKg: 0.9 },
    { id: 'kepiting', emoji: '🦀', nama: 'Kepiting Bakau', rarity: 'umum', basePrice: 24000, baseXp: 8, limitBonus: 0, minKg: 0.5, maxKg: 2.2 },
    { id: 'gurita', emoji: '🐙', nama: 'Gurita Kecil', rarity: 'umum', basePrice: 22000, baseXp: 7, limitBonus: 0, minKg: 0.6, maxKg: 3.0 },
    { id: 'kerang', emoji: '🐚', nama: 'Kerang Laut', rarity: 'umum', basePrice: 14000, baseXp: 4, limitBonus: 0, minKg: 0.2, maxKg: 0.8 },
    { id: 'siput_laut', emoji: '🐌', nama: 'Siput Laut', rarity: 'umum', basePrice: 12000, baseXp: 3, limitBonus: 0, minKg: 0.1, maxKg: 0.6 },

    // Langka
    { id: 'cumi_raksasa', emoji: '🦑', nama: 'Cumi Raksasa', rarity: 'langka', basePrice: 55000, baseXp: 15, limitBonus: 0, minKg: 2.0, maxKg: 8.5 },
    { id: 'hiu_putih', emoji: '🦈', nama: 'Hiu Putih', rarity: 'langka', basePrice: 85000, baseXp: 20, limitBonus: 0, minKg: 15.0, maxKg: 60.0 },
    { id: 'koi_emas', emoji: '🎏', nama: 'Ikan Koi Emas', rarity: 'langka', basePrice: 70000, baseXp: 18, limitBonus: 0, minKg: 1.2, maxKg: 5.5 },
    { id: 'pari_manta', emoji: '🐋', nama: 'Pari Manta', rarity: 'langka', basePrice: 90000, baseXp: 22, limitBonus: 0, minKg: 10.0, maxKg: 42.0 },
    { id: 'kurakura_emas', emoji: '🐢', nama: 'Kura-Kura Emas', rarity: 'langka', basePrice: 78000, baseXp: 19, limitBonus: 0, minKg: 3.5, maxKg: 14.0 },
    { id: 'lumba_biru', emoji: '🐬', nama: 'Lumba-Lumba Kristal', rarity: 'langka', basePrice: 95000, baseXp: 24, limitBonus: 0, minKg: 12.0, maxKg: 38.0 },

    // Epik
    { id: 'arwana_platinum', emoji: '✨', nama: 'Arwana Platinum', rarity: 'epik', basePrice: 165000, baseXp: 32, limitBonus: 0, minKg: 2.5, maxKg: 9.0 },
    { id: 'putri_duyung', emoji: '🧜‍♀️', nama: 'Mutiara Duyung', rarity: 'epik', basePrice: 195000, baseXp: 36, limitBonus: 0, minKg: 1.0, maxKg: 4.5 },
    { id: 'nautilus_purba', emoji: '🌀', nama: 'Nautilus Purba', rarity: 'epik', basePrice: 175000, baseXp: 34, limitBonus: 0, minKg: 1.8, maxKg: 7.5 },
    { id: 'orca_mini', emoji: '🐳', nama: 'Paus Orca Mini', rarity: 'epik', basePrice: 220000, baseXp: 40, limitBonus: 0, minKg: 25.0, maxKg: 90.0 },

    // Legendaris (bonus Limit Media!)
    { id: 'naga_laut', emoji: '🐉', nama: 'Ikan Naga Laut', rarity: 'legendaris', basePrice: 420000, baseXp: 75, limitBonus: 2, minKg: 18.0, maxKg: 75.0 },
    { id: 'paus_legendaris', emoji: '👑', nama: 'Paus Legendaris', rarity: 'legendaris', basePrice: 520000, baseXp: 90, limitBonus: 2, minKg: 60.0, maxKg: 220.0 },
    { id: 'phoenix_samudra', emoji: '🔥', nama: 'Phoenix Samudra', rarity: 'legendaris', basePrice: 480000, baseXp: 85, limitBonus: 2, minKg: 8.0, maxKg: 35.0 },
    { id: 'kuda_laut_raja', emoji: '🦄', nama: 'Kuda Laut Kerajaan', rarity: 'legendaris', basePrice: 390000, baseXp: 70, limitBonus: 1, minKg: 4.0, maxKg: 18.0 },

    // Mitik (paling langka, bonus Limit Media besar!)
    { id: 'leviathan_abyssal', emoji: '🌌', nama: 'Leviathan Abyssal', rarity: 'mitik', basePrice: 1200000, baseXp: 160, limitBonus: 4, minKg: 120.0, maxKg: 450.0 },
    { id: 'kraken_langit', emoji: '⚡', nama: 'Kraken Langit', rarity: 'mitik', basePrice: 1450000, baseXp: 190, limitBonus: 5, minKg: 95.0, maxKg: 380.0 },
    { id: 'dewa_samudra', emoji: '💎', nama: 'Dewa Samudra Emas', rarity: 'mitik', basePrice: 1800000, baseXp: 220, limitBonus: 5, minKg: 50.0, maxKg: 210.0 }
]);

const FISH_BY_RARITY = FISH_CATALOG.reduce((acc, item) => {
    (acc[item.rarity] || (acc[item.rarity] = [])).push(item);
    return acc;
}, {});

const lastFishMap = new Map();

export function ensureFishState(userObj) {
    if (!Array.isArray(userObj.fishBag)) userObj.fishBag = [];
    if (!Array.isArray(userObj.aquarium)) userObj.aquarium = [];
    if (!userObj.fishStats || typeof userObj.fishStats !== 'object') {
        userObj.fishStats = { totalCaught: 0, totalSold: 0, bestWeightKg: 0, totalLimitEarned: 0 };
    }
    if (!Number.isFinite(Number(userObj.fishingRodLevel))) userObj.fishingRodLevel = 0;
    userObj.fishingRodLevel = Math.max(0, Math.min(FISHING_RODS.length - 1, Math.floor(Number(userObj.fishingRodLevel) || 0)));
    if (!userObj.fishingBait || typeof userObj.fishingBait !== 'object') {
        userObj.fishingBait = { cacing: 0, udang: 0, emas: 0 };
    }
    for (const b of FISHING_BAITS) {
        userObj.fishingBait[b.id] = Math.max(0, Math.floor(Number(userObj.fishingBait[b.id]) || 0));
    }
    return userObj;
}

export function getUserRod(userObj) {
    const lvl = Math.max(0, Math.min(FISHING_RODS.length - 1, Math.floor(Number(userObj?.fishingRodLevel) || 0)));
    return FISHING_RODS[lvl];
}

function consumeBestBait(userObj) {
    const baitInv = userObj?.fishingBait || {};
    for (const id of BAIT_PRIORITY) {
        const count = Math.max(0, Math.floor(Number(baitInv[id]) || 0));
        if (count > 0) {
            baitInv[id] = count - 1;
            return { bait: FISHING_BAITS.find((b) => b.id === id), remaining: count - 1 };
        }
    }
    return { bait: null, remaining: 0 };
}

export function upgradeFishingRod(userDB, userKey) {
    if (!userDB || !userKey || !userDB[userKey]) {
        return { ok: false, reason: 'not_registered' };
    }
    const user = ensureFishState(userDB[userKey]);
    const currentLvl = user.fishingRodLevel;
    const nextLvl = currentLvl + 1;
    if (nextLvl >= FISHING_RODS.length) {
        return { ok: false, reason: 'max_level', rod: FISHING_RODS[currentLvl] };
    }
    const nextRod = FISHING_RODS[nextLvl];
    const saldo = Number(user.saldo) || 0;
    if (saldo < nextRod.price) {
        return {
            ok: false,
            reason: 'insufficient_saldo',
            nextRod,
            saldo,
            shortage: nextRod.price - saldo
        };
    }
    user.saldo = saldo - nextRod.price;
    user.fishingRodLevel = nextLvl;
    return { ok: true, rod: nextRod, newSaldo: user.saldo };
}

export function buyFishingBait(userDB, userKey, rawBait = '', rawPacks = 1) {
    if (!userDB || !userKey || !userDB[userKey]) {
        return { ok: false, reason: 'not_registered' };
    }
    const q = String(rawBait || '').trim().toLowerCase();
    const bait = FISHING_BAITS.find((b) => b.id === q || b.name.toLowerCase().includes(q));
    if (!bait) {
        return { ok: false, reason: 'not_found' };
    }
    const packs = Math.max(1, Math.min(20, Math.floor(Number(rawPacks) || 1)));
    const totalPrice = bait.price * packs;
    const totalQty = bait.packQty * packs;
    const user = ensureFishState(userDB[userKey]);
    const saldo = Number(user.saldo) || 0;
    if (saldo < totalPrice) {
        return {
            ok: false,
            reason: 'insufficient_saldo',
            bait,
            packs,
            totalPrice,
            saldo,
            shortage: totalPrice - saldo
        };
    }
    user.saldo = saldo - totalPrice;
    user.fishingBait[bait.id] = (user.fishingBait[bait.id] || 0) + totalQty;
    return {
        ok: true,
        bait,
        packs,
        totalQty,
        totalPrice,
        newQty: user.fishingBait[bait.id],
        newSaldo: user.saldo
    };
}

export function formatRpFish(val = 0) {
    return `Rp ${Math.max(0, Math.floor(Number(val) || 0)).toLocaleString('id-ID')}`;
}

export function getRarityLabel(rarityId) {
    return RARITY_META[rarityId]?.badge || rarityId;
}

function rollRarity(randFn = Math.random, { luckMult = 1, highMult = 1, trashMult = 1 } = {}) {
    const weights = {
        sampah: RARITY_META.sampah.chance * trashMult,
        umum: RARITY_META.umum.chance,
        langka: RARITY_META.langka.chance * luckMult,
        epik: RARITY_META.epik.chance * luckMult * Math.sqrt(highMult),
        legendaris: RARITY_META.legendaris.chance * luckMult * highMult,
        mitik: RARITY_META.mitik.chance * luckMult * highMult
    };
    const total = Object.values(weights).reduce((a, b) => a + b, 0);
    const roll = randFn() * total;
    let cursor = 0;
    const order = ['mitik', 'legendaris', 'epik', 'langka', 'umum', 'sampah'];
    for (const key of order) {
        cursor += weights[key];
        if (roll <= cursor) return key;
    }
    return 'umum';
}

export function rollFishByRarity(rarity = 'umum', randFn = Math.random) {
    const pool = FISH_BY_RARITY[rarity] || FISH_BY_RARITY.umum;
    const tpl = pool[Math.floor(randFn() * pool.length)] || pool[0];

    const span = Math.max(0.1, tpl.maxKg - tpl.minKg);
    const weightRatio = randFn();
    const weightKg = Number((tpl.minKg + span * weightRatio).toFixed(1));
    // Berat di atas rata-rata menambah harga jual & XP hingga +35%
    const bonusMult = 0.9 + weightRatio * 0.45;
    const sellPrice = rarity === 'sampah' ? 0 : Math.round((tpl.basePrice * bonusMult) / 500) * 500;
    const sellXp = rarity === 'sampah' ? 0 : Math.max(1, Math.round(tpl.baseXp * (0.9 + weightRatio * 0.35)));
    const catchXp = rarity === 'sampah' ? 0 : Math.max(2, Math.round(tpl.baseXp * 0.35));

    return {
        uid: `f_${Date.now().toString(36)}_${Math.floor(randFn() * 1e6).toString(36)}`,
        id: tpl.id,
        emoji: tpl.emoji,
        nama: tpl.nama,
        rarity: tpl.rarity,
        weightKg,
        sellPrice,
        sellXp,
        catchXp,
        limitBonus: Number(tpl.limitBonus) || 0,
        caughtAt: new Date().toISOString()
    };
}

export function rollFishCatch(randFn = Math.random, modifiers = {}) {
    const rarity = rollRarity(randFn, modifiers);
    return rollFishByRarity(rarity, randFn);
}

export function checkFishCooldown(userKey, now = Date.now(), { bypass = false, cooldownMs = FISH_COOLDOWN_MS } = {}) {
    if (bypass || !lastFishMap.has(userKey)) return { ok: true, waitSec: 0 };
    const prev = lastFishMap.get(userKey);
    const diff = now - prev;
    if (diff < cooldownMs) {
        return { ok: false, waitSec: Math.ceil((cooldownMs - diff) / 1000) };
    }
    return { ok: true, waitSec: 0 };
}

export function stampFishCooldown(userKey, now = Date.now()) {
    lastFishMap.set(userKey, now);
}

export function performFishing(userDB, userKey, { now = Date.now(), randFn = Math.random, bypassCooldown = false } = {}) {
    if (!userDB || !userKey || !userDB[userKey]) {
        return { ok: false, reason: 'not_registered' };
    }

    const user = ensureFishState(userDB[userKey]);
    const rod = getUserRod(user);
    const cd = checkFishCooldown(userKey, now, { bypass: bypassCooldown, cooldownMs: rod.cooldownMs });
    if (!cd.ok) {
        return { ok: false, reason: 'cooldown', waitSec: cd.waitSec, rod };
    }

    stampFishCooldown(userKey, now);
    const { bait, remaining: baitRemaining } = consumeBestBait(user);
    const caught = rollFishCatch(randFn, {
        luckMult: rod.luckMult * (bait ? bait.luckMult : 1),
        highMult: bait ? bait.highMult : 1,
        trashMult: bait ? bait.trashMult : rod.trashMult
    });

    if (caught.rarity === 'sampah') {
        return {
            ok: true,
            isTrash: true,
            fish: caught,
            bagCount: user.fishBag.length,
            rod,
            baitUsed: bait,
            baitRemaining
        };
    }

    user.fishStats.totalCaught = (Number(user.fishStats.totalCaught) || 0) + 1;
    if (caught.weightKg > (Number(user.fishStats.bestWeightKg) || 0)) {
        user.fishStats.bestWeightKg = caught.weightKg;
    }
    user.xp = (Number(user.xp) || 0) + caught.catchXp;

    if (user.fishBag.length >= MAX_BAG_SLOTS) {
        return {
            ok: true,
            isTrash: false,
            bagFull: true,
            fish: caught,
            catchXp: caught.catchXp,
            bagCount: user.fishBag.length,
            rod,
            baitUsed: bait,
            baitRemaining
        };
    }

    user.fishBag.push({
        uid: caught.uid,
        id: caught.id,
        emoji: caught.emoji,
        nama: caught.nama,
        rarity: caught.rarity,
        weightKg: caught.weightKg,
        sellPrice: caught.sellPrice,
        xp: caught.sellXp,
        limitBonus: caught.limitBonus,
        caughtAt: caught.caughtAt
    });

    return {
        ok: true,
        isTrash: false,
        bagFull: false,
        fish: caught,
        catchXp: caught.catchXp,
        bagIndex: user.fishBag.length,
        bagCount: user.fishBag.length,
        rod,
        baitUsed: bait,
        baitRemaining
    };
}

function normalizeRarityAlias(raw = '') {
    const k = String(raw || '').trim().toLowerCase();
    if (['umum', 'common'].includes(k)) return 'umum';
    if (['langka', 'rare'].includes(k)) return 'langka';
    if (['epik', 'epic'].includes(k)) return 'epik';
    if (['legend', 'legendaris', 'legendary'].includes(k)) return 'legendaris';
    if (['mitik', 'mythic', 'mitos'].includes(k)) return 'mitik';
    return '';
}

function matchFishIndexes(list = [], rawQuery = '') {
    const q = String(rawQuery || '').trim().toLowerCase();
    if (!q) return [];
    if (['semua', 'all'].includes(q)) return list.map((_, idx) => idx);

    const rarityKey = normalizeRarityAlias(q);
    if (rarityKey) {
        return list
            .map((f, idx) => (f.rarity === rarityKey ? idx : -1))
            .filter((idx) => idx >= 0);
    }

    if (/^\d+$/.test(q)) {
        const idx = Number(q) - 1;
        return idx >= 0 && idx < list.length ? [idx] : [];
    }

    // Exact or partial name match (first match)
    const foundIdx = list.findIndex((f) =>
        String(f.nama || '').toLowerCase().includes(q) || String(f.id || '').toLowerCase() === q
    );
    return foundIdx >= 0 ? [foundIdx] : [];
}

export function sellFish(userDB, userKey, rawQuery = '') {
    if (!userDB || !userKey || !userDB[userKey]) {
        return { ok: false, reason: 'not_registered' };
    }
    const user = ensureFishState(userDB[userKey]);
    if (!user.fishBag.length) {
        return { ok: false, reason: 'empty_bag' };
    }

    const idxs = matchFishIndexes(user.fishBag, rawQuery);
    if (!idxs.length) {
        return { ok: false, reason: 'not_found' };
    }

    const idxSet = new Set(idxs);
    const sold = [];
    const remaining = [];
    for (let i = 0; i < user.fishBag.length; i++) {
        if (idxSet.has(i)) sold.push(user.fishBag[i]);
        else remaining.push(user.fishBag[i]);
    }

    let totalSaldo = 0;
    let totalXp = 0;
    let totalLimit = 0;
    for (const f of sold) {
        totalSaldo += Math.max(0, Number(f.sellPrice) || 0);
        totalXp += Math.max(0, Number(f.xp) || 0);
        totalLimit += Math.max(0, Number(f.limitBonus) || 0);
    }

    user.fishBag = remaining;
    user.saldo = (Number(user.saldo) || 0) + totalSaldo;
    user.xp = (Number(user.xp) || 0) + totalXp;

    const currentLimit = Number(user.Vidlimit) || 0;
    let limitApplied = 0;
    if (totalLimit > 0 && currentLimit < UNLIMITED_LIMIT) {
        user.Vidlimit = currentLimit + totalLimit;
        limitApplied = totalLimit;
        user.fishStats.totalLimitEarned = (Number(user.fishStats.totalLimitEarned) || 0) + totalLimit;
    }

    user.fishStats.totalSold = (Number(user.fishStats.totalSold) || 0) + sold.length;

    return {
        ok: true,
        sold,
        soldCount: sold.length,
        totalSaldo,
        totalXp,
        limitBonus: totalLimit,
        limitApplied,
        newSaldo: user.saldo,
        newXp: user.xp,
        newLimit: user.Vidlimit,
        bagLeft: user.fishBag.length
    };
}

export function moveFishToAquarium(userDB, userKey, rawQuery = '') {
    if (!userDB || !userKey || !userDB[userKey]) {
        return { ok: false, reason: 'not_registered' };
    }
    const user = ensureFishState(userDB[userKey]);
    if (!user.fishBag.length) {
        return { ok: false, reason: 'empty_bag' };
    }
    const freeSlots = MAX_AQUARIUM_SLOTS - user.aquarium.length;
    if (freeSlots <= 0) {
        return { ok: false, reason: 'aquarium_full' };
    }

    const idxs = matchFishIndexes(user.fishBag, rawQuery);
    if (!idxs.length) {
        return { ok: false, reason: 'not_found' };
    }

    const moveSet = new Set(idxs.slice(0, freeSlots));
    const moved = [];
    const remaining = [];
    for (let i = 0; i < user.fishBag.length; i++) {
        if (moveSet.has(i)) moved.push(user.fishBag[i]);
        else remaining.push(user.fishBag[i]);
    }

    user.fishBag = remaining;
    user.aquarium = [...user.aquarium, ...moved].sort((a, b) => {
        const rankDiff = (RARITY_META[b.rarity]?.rank || 0) - (RARITY_META[a.rarity]?.rank || 0);
        if (rankDiff !== 0) return rankDiff;
        return (Number(b.weightKg) || 0) - (Number(a.weightKg) || 0);
    });

    return {
        ok: true,
        moved,
        aquariumCount: user.aquarium.length,
        bagCount: user.fishBag.length,
        skippedForSpace: Math.max(0, idxs.length - moved.length)
    };
}

export function takeFishFromAquarium(userDB, userKey, rawQuery = '') {
    if (!userDB || !userKey || !userDB[userKey]) {
        return { ok: false, reason: 'not_registered' };
    }
    const user = ensureFishState(userDB[userKey]);
    if (!user.aquarium.length) {
        return { ok: false, reason: 'empty_aquarium' };
    }
    const freeSlots = MAX_BAG_SLOTS - user.fishBag.length;
    if (freeSlots <= 0) {
        return { ok: false, reason: 'bag_full' };
    }

    const idxs = matchFishIndexes(user.aquarium, rawQuery);
    if (!idxs.length) {
        return { ok: false, reason: 'not_found' };
    }

    const moveSet = new Set(idxs.slice(0, freeSlots));
    const moved = [];
    const remaining = [];
    for (let i = 0; i < user.aquarium.length; i++) {
        if (moveSet.has(i)) moved.push(user.aquarium[i]);
        else remaining.push(user.aquarium[i]);
    }

    user.aquarium = remaining;
    user.fishBag = [...user.fishBag, ...moved];

    return {
        ok: true,
        moved,
        aquariumCount: user.aquarium.length,
        bagCount: user.fishBag.length
    };
}
