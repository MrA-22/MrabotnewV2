// ==================== SISTEM GACHA / KOTAK KEJUTAN ====================
import { SHOP_ITEMS, formatRupiah } from './economyShop.js';
import { ensureFishState, MAX_BAG_SLOTS, rollFishByRarity, getRarityLabel } from './fishing.js';

const UNLIMITED_LIMIT = 999999;

export const GACHA_TIERS = Object.freeze({
    biasa: {
        id: 'biasa',
        name: 'Kotak Kejutan',
        emoji: '🎁',
        cost: 75_000,
        weights: [
            { type: 'saldo_small', w: 30 },
            { type: 'saldo_mid', w: 18 },
            { type: 'xp', w: 18 },
            { type: 'bait', w: 14 },
            { type: 'limit', w: 8 },
            { type: 'fish_rare', w: 7 },
            { type: 'fish_legend', w: 2.2 },
            { type: 'saldo_jackpot', w: 1.8 },
            { type: 'shop_item', w: 1.0 }
        ]
    },
    sultan: {
        id: 'sultan',
        name: 'Kotak Sultan',
        emoji: '👑',
        cost: 250_000,
        weights: [
            { type: 'saldo_mid', w: 24 },
            { type: 'saldo_big', w: 16 },
            { type: 'xp_big', w: 14 },
            { type: 'bait_gold', w: 12 },
            { type: 'limit_big', w: 10 },
            { type: 'fish_legend', w: 10 },
            { type: 'fish_mythic', w: 4 },
            { type: 'saldo_jackpot', w: 5 },
            { type: 'shop_item', w: 5 }
        ]
    }
});

function pickWeighted(list, randFn = Math.random) {
    const total = list.reduce((sum, item) => sum + item.w, 0);
    let cursor = randFn() * total;
    for (const item of list) {
        cursor -= item.w;
        if (cursor <= 0) return item.type;
    }
    return list[0].type;
}

function grantLimitSafe(user, amount) {
    const cur = Number(user.Vidlimit) || 0;
    if (cur >= UNLIMITED_LIMIT) return { applied: 0, unlimited: true };
    user.Vidlimit = cur + amount;
    return { applied: amount, unlimited: false };
}

function randInt(min, max, randFn = Math.random) {
    return min + Math.floor(randFn() * (max - min + 1));
}

export function rollGachaBoxes(userDB, userKey, { tier = 'biasa', count = 1, isOwner = false, randFn = Math.random } = {}) {
    if (!userDB || !userKey || !userDB[userKey]) {
        return { ok: false, reason: 'not_registered' };
    }
    const cfg = GACHA_TIERS[tier] || GACHA_TIERS.biasa;
    const safeCount = Math.max(1, Math.min(10, Math.floor(Number(count) || 1)));
    const totalCost = isOwner ? 0 : cfg.cost * safeCount;
    const user = ensureFishState(userDB[userKey]);
    const saldo = Number(user.saldo) || 0;

    if (!isOwner && saldo < totalCost) {
        return {
            ok: false,
            reason: 'insufficient_saldo',
            tier: cfg,
            count: safeCount,
            totalCost,
            saldo,
            shortage: totalCost - saldo
        };
    }

    if (!isOwner) user.saldo = saldo - totalCost;
    if (!Array.isArray(user.ownedShopItems)) user.ownedShopItems = [];

    const rewards = [];
    for (let i = 0; i < safeCount; i++) {
        const pick = pickWeighted(cfg.weights, randFn);

        if (pick === 'saldo_small') {
            const amt = randInt(25, 65, randFn) * 1000;
            user.saldo = (Number(user.saldo) || 0) + amt;
            rewards.push({ emoji: '🪙', label: `Saldo +${formatRupiah(amt)}`, tier: 'common' });
        } else if (pick === 'saldo_mid') {
            const amt = randInt(80, 180, randFn) * 1000;
            user.saldo = (Number(user.saldo) || 0) + amt;
            rewards.push({ emoji: '💰', label: `Saldo +${formatRupiah(amt)}`, tier: 'rare' });
        } else if (pick === 'saldo_big') {
            const amt = randInt(250, 480, randFn) * 1000;
            user.saldo = (Number(user.saldo) || 0) + amt;
            rewards.push({ emoji: '💎', label: `Saldo +${formatRupiah(amt)}`, tier: 'epic' });
        } else if (pick === 'saldo_jackpot') {
            const amt = cfg.id === 'sultan' ? 1_200_000 : 500_000;
            user.saldo = (Number(user.saldo) || 0) + amt;
            rewards.push({ emoji: '🎊', label: `*JACKPOT!* +${formatRupiah(amt)}`, tier: 'mythic' });
        } else if (pick === 'xp') {
            const xp = randInt(20, 50, randFn);
            user.xp = (Number(user.xp) || 0) + xp;
            rewards.push({ emoji: '✨', label: `+${xp} XP`, tier: 'common' });
        } else if (pick === 'xp_big') {
            const xp = randInt(60, 140, randFn);
            user.xp = (Number(user.xp) || 0) + xp;
            rewards.push({ emoji: '🌟', label: `+${xp} XP`, tier: 'epic' });
        } else if (pick === 'limit') {
            const lm = randInt(2, 4, randFn);
            const r = grantLimitSafe(user, lm);
            rewards.push({ emoji: '🎟️', label: r.unlimited ? 'Limit Media (Owner ∞)' : `+${lm} Limit Media`, tier: 'rare' });
        } else if (pick === 'limit_big') {
            const lm = randInt(5, 8, randFn);
            const r = grantLimitSafe(user, lm);
            rewards.push({ emoji: '🎫', label: r.unlimited ? 'Limit Media (Owner ∞)' : `+${lm} Limit Media`, tier: 'epic' });
        } else if (pick === 'bait') {
            user.fishingBait.cacing = (user.fishingBait.cacing || 0) + 3;
            rewards.push({ emoji: '🪱', label: '3× Umpan Cacing', tier: 'common' });
        } else if (pick === 'bait_gold') {
            user.fishingBait.emas = (user.fishingBait.emas || 0) + 2;
            rewards.push({ emoji: '✨', label: '2× Umpan Emas', tier: 'epic' });
        } else if (pick === 'fish_rare' || pick === 'fish_legend' || pick === 'fish_mythic') {
            const rarity = pick === 'fish_mythic' ? 'mitik' : (pick === 'fish_legend' ? 'legendaris' : (randFn() < 0.4 ? 'epik' : 'langka'));
            const fish = rollFishByRarity(rarity, randFn);
            if (user.fishBag.length < MAX_BAG_SLOTS) {
                user.fishBag.push({
                    uid: fish.uid,
                    id: fish.id,
                    emoji: fish.emoji,
                    nama: fish.nama,
                    rarity: fish.rarity,
                    weightKg: fish.weightKg,
                    sellPrice: fish.sellPrice,
                    xp: fish.sellXp,
                    limitBonus: fish.limitBonus,
                    caughtAt: fish.caughtAt
                });
                rewards.push({ emoji: fish.emoji, label: `${fish.nama} (${getRarityLabel(rarity)}) → Tas`, tier: rarity === 'mitik' ? 'mythic' : (rarity === 'legendaris' ? 'legend' : 'rare') });
            } else {
                const cash = Math.max(50_000, fish.sellPrice);
                user.saldo = (Number(user.saldo) || 0) + cash;
                rewards.push({ emoji: fish.emoji, label: `${fish.nama} (Tas penuh → +${formatRupiah(cash)})`, tier: 'rare' });
            }
        } else if (pick === 'shop_item') {
            const ownedSet = new Set(user.ownedShopItems);
            const unowned = SHOP_ITEMS.filter((it) => !ownedSet.has(it.id));
            if (unowned.length > 0 && !isOwner) {
                const picked = unowned[Math.floor(randFn() * unowned.length)];
                user.ownedShopItems.push(picked.id);
                rewards.push({ emoji: '👑', label: `*ITEM EKSKLUSIF!* ${picked.name}`, tier: 'mythic' });
            } else {
                const comp = cfg.id === 'sultan' ? 350_000 : 200_000;
                user.saldo = (Number(user.saldo) || 0) + comp;
                rewards.push({ emoji: '👑', label: `Hadiah Item (Sudah lengkap → +${formatRupiah(comp)})`, tier: 'legend' });
            }
        }
    }

    return {
        ok: true,
        tier: cfg,
        count: safeCount,
        totalCost,
        rewards,
        newSaldo: user.saldo
    };
}
