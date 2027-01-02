// ==================== SISTEM MISI HARIAN (DAILY QUESTS) ====================
import { getWibDateKey, formatRupiah } from './economyShop.js';

const UNLIMITED_LIMIT = 999999;

export const DAILY_QUEST_DEFS = Object.freeze([
    {
        id: 'mancing',
        title: 'Mancing Santai',
        description: 'Lempar kail 3× dengan !mancing',
        target: 3,
        saldoReward: 35_000,
        xpReward: 20,
        limitReward: 0
    },
    {
        id: 'game',
        title: 'Pemain Aktif',
        description: 'Main 2× game (!slot/!bom/!kocok/!sk/!gacha/!duel)',
        target: 2,
        saldoReward: 40_000,
        xpReward: 25,
        limitReward: 0
    },
    {
        id: 'daily',
        title: 'Absen Harian',
        description: 'Klaim hadiah harian lewat !daily',
        target: 1,
        saldoReward: 25_000,
        xpReward: 15,
        limitReward: 1
    }
]);

export const ALL_QUESTS_BONUS = Object.freeze({
    saldo: 60_000,
    xp: 30,
    limit: 2
});

export function ensureQuestState(userObj, now = new Date()) {
    const todayKey = getWibDateKey(now);
    if (!userObj.dailyQuests || userObj.dailyQuests.date !== todayKey) {
        userObj.dailyQuests = {
            date: todayKey,
            progress: { mancing: 0, game: 0, daily: 0 },
            claimed: {},
            allBonusClaimed: false
        };
    }
    if (!userObj.dailyQuests.progress || typeof userObj.dailyQuests.progress !== 'object') {
        userObj.dailyQuests.progress = { mancing: 0, game: 0, daily: 0 };
    }
    if (!userObj.dailyQuests.claimed || typeof userObj.dailyQuests.claimed !== 'object') {
        userObj.dailyQuests.claimed = {};
    }
    return userObj.dailyQuests;
}

export function recordQuestProgress(userDB, userKey, questId, amount = 1, now = new Date()) {
    if (!userDB || !userKey || !userDB[userKey]) return null;
    const def = DAILY_QUEST_DEFS.find((q) => q.id === questId);
    if (!def) return null;

    const state = ensureQuestState(userDB[userKey], now);
    const prev = Math.max(0, Number(state.progress[questId]) || 0);
    if (prev >= def.target) return { completedNow: false, alreadyDone: true, progress: prev, target: def.target };

    const next = Math.min(def.target, prev + Math.max(1, Number(amount) || 1));
    state.progress[questId] = next;
    return {
        completedNow: next >= def.target && prev < def.target,
        alreadyDone: false,
        progress: next,
        target: def.target,
        title: def.title
    };
}

export function getQuestOverview(userObj, now = new Date()) {
    const state = ensureQuestState(userObj, now);
    const items = DAILY_QUEST_DEFS.map((def) => {
        const progress = Math.min(def.target, Math.max(0, Number(state.progress[def.id]) || 0));
        const completed = progress >= def.target;
        const claimed = Boolean(state.claimed[def.id]);
        return {
            ...def,
            progress,
            completed,
            claimed,
            claimable: completed && !claimed
        };
    });
    const allCompleted = items.every((i) => i.completed);
    const allClaimed = Boolean(state.allBonusClaimed);
    return {
        date: state.date,
        items,
        completedCount: items.filter((i) => i.completed).length,
        claimableCount: items.filter((i) => i.claimable).length,
        allCompleted,
        allBonusClaimed: allClaimed,
        allBonusClaimable: allCompleted && !allClaimed
    };
}

export function claimAllReadyQuests(userDB, userKey, now = new Date()) {
    if (!userDB || !userKey || !userDB[userKey]) {
        return { ok: false, reason: 'not_registered' };
    }
    const user = userDB[userKey];
    const state = ensureQuestState(user, now);
    const overview = getQuestOverview(user, now);

    const claimable = overview.items.filter((i) => i.claimable);
    const bonusReady = overview.allBonusClaimable;

    if (!claimable.length && !bonusReady) {
        return {
            ok: false,
            reason: overview.items.every((i) => i.claimed) && overview.allBonusClaimed ? 'all_claimed' : 'none_ready',
            overview
        };
    }

    let totalSaldo = 0;
    let totalXp = 0;
    let totalLimit = 0;
    const claimedTitles = [];

    for (const q of claimable) {
        state.claimed[q.id] = true;
        totalSaldo += q.saldoReward;
        totalXp += q.xpReward;
        totalLimit += q.limitReward;
        claimedTitles.push(q.title);
    }

    let gotAllBonus = false;
    if (bonusReady) {
        state.allBonusClaimed = true;
        totalSaldo += ALL_QUESTS_BONUS.saldo;
        totalXp += ALL_QUESTS_BONUS.xp;
        totalLimit += ALL_QUESTS_BONUS.limit;
        gotAllBonus = true;
    }

    user.saldo = (Number(user.saldo) || 0) + totalSaldo;
    user.xp = (Number(user.xp) || 0) + totalXp;

    const currentLimit = Number(user.Vidlimit) || 0;
    let limitApplied = 0;
    if (totalLimit > 0 && currentLimit < UNLIMITED_LIMIT) {
        user.Vidlimit = currentLimit + totalLimit;
        limitApplied = totalLimit;
    }

    return {
        ok: true,
        claimedTitles,
        gotAllBonus,
        totalSaldo,
        totalXp,
        totalLimit,
        limitApplied,
        newSaldo: user.saldo,
        newXp: user.xp,
        newLimit: user.Vidlimit
    };
}

export function buildProgressBar(current, target, width = 8) {
    const ratio = target > 0 ? Math.max(0, Math.min(1, current / target)) : 0;
    const filled = Math.round(ratio * width);
    return '▰'.repeat(filled) + '▱'.repeat(Math.max(0, width - filled));
}

export function formatQuestCard(overview) {
    const lines = overview.items.map((q) => {
        const icon = q.claimed ? '✅' : (q.completed ? '🎁' : '⬜');
        const bar = buildProgressBar(q.progress, q.target, 6);
        const lm = q.limitReward > 0 ? ` · +${q.limitReward}L` : '';
        const status = q.claimed ? '_Diklaim_' : (q.completed ? '*Siap klaim!*' : `${q.progress}/${q.target}`);
        return `${icon} *${q.title}* — ${status}\n>    ${bar} · ${formatRupiah(q.saldoReward)} · +${q.xpReward} XP${lm}\n>    _${q.description}_`;
    });

    const bonusStatus = overview.allBonusClaimed
        ? '✅ Bonus sudah diklaim'
        : (overview.allCompleted ? '🎁 *Siap diklaim!*' : `${overview.completedCount}/3 misi selesai`);

    return [
        `📋 *MISI HARIAN (${overview.date})*`,
        ...lines.map((l) => `> ${l}`),
        `>`,
        `> 🏆 *Bonus Lengkap (3/3):* ${bonusStatus}`,
        `>    +${formatRupiah(ALL_QUESTS_BONUS.saldo)} · +${ALL_QUESTS_BONUS.xp} XP · +${ALL_QUESTS_BONUS.limit} Limit`,
        `>`,
        overview.claimableCount > 0 || overview.allBonusClaimable
            ? `> Klaim hadiah sekarang: \`!misi klaim\``
            : `> Selesaikan misi lalu ketik \`!misi klaim\` · Reset 00.00 WIB.`
    ].join('\n');
}
