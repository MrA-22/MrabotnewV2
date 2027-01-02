export const WORK_COOLDOWN_MS = 25 * 60 * 1000;
export const PET_FEED_COOLDOWN_MS = 15 * 60 * 1000;
export const PET_PLAY_COOLDOWN_MS = 20 * 60 * 1000;
export const PET_FEED_COST = 5_000;

export const WORK_TIERS = Object.freeze([
    {
        minShift: 0,
        title: 'Magang Kafe & Kurir',
        jobs: ['Barista Shift Pagi', 'Kurir Ekspres Kota', 'Asisten Toko Buku', 'Penjaga Kedai Kopi'],
        minPay: 22_000,
        maxPay: 38_000,
        xp: 12
    },
    {
        minShift: 5,
        title: 'Staf Administrasi & Kasir',
        jobs: ['Kasir Minimarket', 'Admin Gudang', 'Customer Support', 'Staff Event Komunitas'],
        minPay: 38_000,
        maxPay: 62_000,
        xp: 18
    },
    {
        minShift: 15,
        title: 'Kreator Konten & Desainer',
        jobs: ['Desainer UI Freelance', 'Editor Video Shorts', 'Social Media Specialist', 'Fotografer Produk'],
        minPay: 60_000,
        maxPay: 95_000,
        xp: 25
    },
    {
        minShift: 30,
        title: 'Software Engineer',
        jobs: ['Backend Developer Node.js', 'AI Prompt Engineer', 'Cloud Infrastructure Ops', 'Fullstack Builder'],
        minPay: 95_000,
        maxPay: 145_000,
        xp: 35
    },
    {
        minShift: 50,
        title: 'Tech Lead & Founder',
        jobs: ['CTO Startup Lokal', 'Lead AI Architect', 'Principal Product Engineer', 'Venture Tech Advisor'],
        minPay: 140_000,
        maxPay: 215_000,
        xp: 50
    }
]);

export const PET_CATALOG = Object.freeze([
    { id: 'kucing', name: 'Kucing Oren', emoji: '🐱', price: 25_000, baseBonusPct: 10, desc: 'Lincah & hoki naik bonus kerja +10%' },
    { id: 'kelinci', name: 'Kelinci Salju', emoji: '🐰', price: 45_000, baseBonusPct: 15, desc: 'Imut & memberi bonus kerja +15%' },
    { id: 'rubah', name: 'Rubah Kitsune', emoji: '🦊', price: 95_000, baseBonusPct: 22, desc: 'Cerdik & memberi bonus kerja +22%' },
    { id: 'naga', name: 'Naga Mini', emoji: '🐉', price: 240_000, baseBonusPct: 35, desc: 'Mitik & memberi bonus kerja +35%' }
]);

function randInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

export function getWorkTier(workCount = 0) {
    let chosen = WORK_TIERS[0];
    for (const tier of WORK_TIERS) {
        if (workCount >= tier.minShift) chosen = tier;
    }
    return chosen;
}

export function syncPetDecay(pet, now = Date.now()) {
    if (!pet || typeof pet !== 'object') return null;
    const lastSync = Number(pet.lastDecayAt || pet.adoptedAt || now);
    const elapsedHours = Math.max(0, (now - lastSync) / (60 * 60 * 1000));
    if (elapsedHours >= 1) {
        const dropHunger = Math.floor(elapsedHours * 3);
        const dropHappy = Math.floor(elapsedHours * 2);
        pet.hunger = Math.max(10, Math.min(100, Number(pet.hunger ?? 80) - dropHunger));
        pet.happiness = Math.max(10, Math.min(100, Number(pet.happiness ?? 80) - dropHappy));
        pet.lastDecayAt = now;
    }
    pet.level = Math.max(1, Math.floor((Number(pet.xp || 0)) / 100) + 1);
    return pet;
}

export function getPetWorkBonusPct(user) {
    const pet = user?.pet;
    if (!pet || !pet.type) return 0;
    const spec = PET_CATALOG.find((p) => p.id === pet.type) || PET_CATALOG[0];
    const happyFactor = Number(pet.happiness ?? 50) >= 40 ? 1 : 0.4;
    const levelBoost = Math.min(25, (Math.max(1, Number(pet.level || 1)) - 1) * 3);
    return Math.round((spec.baseBonusPct + levelBoost) * happyFactor);
}

export function formatDurationCompact(ms = 0) {
    const totalSec = Math.max(1, Math.ceil(ms / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    if (m <= 0) return `${s} detik`;
    return s > 0 ? `${m} menit ${s} detik` : `${m} menit`;
}

export function performWorkShift(user, now = Date.now()) {
    const lastWork = Number(user.lastWorkAt || 0);
    const remaining = WORK_COOLDOWN_MS - (now - lastWork);
    if (lastWork > 0 && remaining > 0) {
        return { ok: false, reason: 'cooldown', remainingMs: remaining };
    }

    if (user.pet) syncPetDecay(user.pet, now);
    const workCount = Math.max(0, Number(user.workCount || 0));
    const tier = getWorkTier(workCount);
    const jobTitle = tier.jobs[Math.floor(Math.random() * tier.jobs.length)];
    const basePay = randInt(tier.minPay, tier.maxPay);
    const petBonusPct = getPetWorkBonusPct(user);
    const petBonusSaldo = petBonusPct > 0 ? Math.round(basePay * (petBonusPct / 100)) : 0;
    const totalPay = basePay + petBonusSaldo;

    user.workCount = workCount + 1;
    user.lastWorkAt = now;
    user.saldo = (Number(user.saldo) || 0) + totalPay;
    user.xp = (Number(user.xp) || 0) + tier.xp;

    if (user.pet) {
        user.pet.xp = (Number(user.pet.xp) || 0) + 10;
        user.pet.level = Math.max(1, Math.floor(user.pet.xp / 100) + 1);
    }

    const nextTier = WORK_TIERS.find((t) => t.minShift > workCount && t.minShift <= user.workCount) || null;
    return {
        ok: true,
        tier,
        jobTitle,
        basePay,
        petBonusPct,
        petBonusSaldo,
        totalPay,
        xpGain: tier.xp,
        workCount: user.workCount,
        newSaldo: user.saldo,
        promotedTo: nextTier
    };
}

export function findPetCatalogItem(raw = '') {
    const q = String(raw || '').trim().toLowerCase();
    if (!q) return null;
    return PET_CATALOG.find((p, idx) =>
        String(idx + 1) === q || p.id === q || p.name.toLowerCase().includes(q)
    ) || null;
}

export function adoptPet(user, petIdOrQuery, customName = '', now = Date.now()) {
    if (user.pet?.type) {
        return { ok: false, reason: 'already_has_pet', pet: user.pet };
    }
    const spec = findPetCatalogItem(petIdOrQuery);
    if (!spec) {
        return { ok: false, reason: 'not_found' };
    }
    const saldo = Number(user.saldo) || 0;
    if (saldo < spec.price) {
        return { ok: false, reason: 'insufficient_saldo', spec, saldo, shortage: spec.price - saldo };
    }
    user.saldo = saldo - spec.price;
    const petName = String(customName || spec.name).trim().slice(0, 24) || spec.name;
    user.pet = {
        type: spec.id,
        name: petName,
        emoji: spec.emoji,
        level: 1,
        xp: 0,
        hunger: 85,
        happiness: 85,
        adoptedAt: now,
        lastDecayAt: now,
        lastFeedAt: 0,
        lastPlayAt: 0
    };
    return { ok: true, spec, pet: user.pet, newSaldo: user.saldo };
}

export function feedUserPet(user, now = Date.now()) {
    if (!user.pet?.type) return { ok: false, reason: 'no_pet' };
    syncPetDecay(user.pet, now);
    const remaining = PET_FEED_COOLDOWN_MS - (now - Number(user.pet.lastFeedAt || 0));
    if (user.pet.lastFeedAt > 0 && remaining > 0) {
        return { ok: false, reason: 'cooldown', remainingMs: remaining };
    }
    const saldo = Number(user.saldo) || 0;
    if (saldo < PET_FEED_COST) {
        return { ok: false, reason: 'insufficient_saldo', cost: PET_FEED_COST, saldo };
    }

    user.saldo = saldo - PET_FEED_COST;
    const prevLevel = user.pet.level || 1;
    user.pet.hunger = Math.min(100, Number(user.pet.hunger || 50) + 35);
    user.pet.happiness = Math.min(100, Number(user.pet.happiness || 50) + 12);
    user.pet.xp = (Number(user.pet.xp) || 0) + 25;
    user.pet.level = Math.max(1, Math.floor(user.pet.xp / 100) + 1);
    user.pet.lastFeedAt = now;
    user.pet.lastDecayAt = now;
    user.xp = (Number(user.xp) || 0) + 6;

    return {
        ok: true,
        pet: user.pet,
        cost: PET_FEED_COST,
        newSaldo: user.saldo,
        leveledUp: user.pet.level > prevLevel
    };
}

export function playWithUserPet(user, now = Date.now()) {
    if (!user.pet?.type) return { ok: false, reason: 'no_pet' };
    syncPetDecay(user.pet, now);
    const remaining = PET_PLAY_COOLDOWN_MS - (now - Number(user.pet.lastPlayAt || 0));
    if (user.pet.lastPlayAt > 0 && remaining > 0) {
        return { ok: false, reason: 'cooldown', remainingMs: remaining };
    }

    const prevLevel = user.pet.level || 1;
    const bonusSaldo = randInt(8_000, 22_000) + (prevLevel - 1) * 2_500;
    user.pet.happiness = Math.min(100, Number(user.pet.happiness || 50) + 30);
    user.pet.hunger = Math.max(5, Number(user.pet.hunger || 50) - 10);
    user.pet.xp = (Number(user.pet.xp) || 0) + 30;
    user.pet.level = Math.max(1, Math.floor(user.pet.xp / 100) + 1);
    user.pet.lastPlayAt = now;
    user.pet.lastDecayAt = now;
    user.saldo = (Number(user.saldo) || 0) + bonusSaldo;
    user.xp = (Number(user.xp) || 0) + 10;

    return {
        ok: true,
        pet: user.pet,
        bonusSaldo,
        newSaldo: user.saldo,
        leveledUp: user.pet.level > prevLevel
    };
}

export function renderPetBar(value = 0) {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
    const filled = Math.round(clamped / 20);
    return `${'█'.repeat(filled)}${'░'.repeat(5 - filled)} ${clamped}%`;
}
