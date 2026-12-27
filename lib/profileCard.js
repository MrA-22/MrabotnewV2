import sharp from 'sharp';

function escapeXml(str = '') {
    return String(str).replace(/[<>&'"]/g, (c) => {
        switch (c) {
            case '<': return '&lt;';
            case '>': return '&gt;';
            case '&': return '&amp;';
            case "'": return '&apos;';
            case '"': return '&quot;';
            default: return c;
        }
    });
}

function getLevelInfo(xp = 0) {
    const safeXp = Math.max(0, Number(xp) || 0);
    const level = Math.floor(safeXp / 50) + 1;
    const xpInLevel = safeXp % 50;
    const percent = Math.round((xpInLevel / 50) * 100);

    let rank = 'Pemula';
    if (level >= 16) rank = 'Legenda';
    else if (level >= 11) rank = 'Master';
    else if (level >= 7) rank = 'Elit';
    else if (level >= 4) rank = 'Petarung';
    else if (level >= 2) rank = 'Penjelajah';

    return { level, xpInLevel, maxXp: 50, percent, rank };
}

function formatSaldo(amount = 0) {
    const n = Number(amount) || 0;
    if (n >= 1e21) return `Rp ${Math.floor(n / 1e21)} Sekstiliun`;
    if (n >= 1e18) return `Rp ${Math.floor(n / 1e18)} Kuintiliun`;
    if (n >= 1e15) return `Rp ${Math.floor(n / 1e15)} Kuadriliun`;
    if (n >= 1e12) return `Rp ${(n / 1e12).toFixed(n % 1e12 === 0 ? 0 : 1).replace('.', ',')} Triliun`;
    if (n >= 1e9) return `Rp ${(n / 1e9).toFixed(n % 1e9 === 0 ? 0 : 1).replace('.', ',')} Miliar`;
    if (n >= 1e6 && n >= 10_000_000) return `Rp ${(n / 1e6).toFixed(n % 1e6 === 0 ? 0 : 1).replace('.', ',')} Juta`;
    return `Rp ${n.toLocaleString('id-ID')}`;
}

export async function generateProfileCard({ data, ppBuffer }) {
    const width = 920;
    const height = 460;
    const avatarSize = 178;
    const avatarCx = 148;
    const avatarCy = 186;

    const name = String(data?.name || data?.pushName || 'Pengguna').slice(0, 24);
    const umur = data?.umur ? `${data.umur} tahun` : '- tahun';
    const status = data?.pasangan ? `Berpasangan (${String(data.pasangan).slice(0, 14)})` : 'Lajang';
    const saldoText = formatSaldo(data?.saldo || 0);

    const limitVal = Number(data?.Vidlimit || 0);
    const isUnlimited = limitVal >= 999999;
    const limitText = isUnlimited ? '∞ Unlimited' : `${limitVal.toLocaleString('id-ID')} Limit`;

    const { level, xpInLevel, maxXp, percent, rank } = getLevelInfo(data?.xp || 0);
    const badgeLabel = `${rank} · Lv. ${level}`;
    const badgeWidth = Math.max(150, badgeLabel.length * 10.5 + 36);

    const barWidth = 566;
    const fillWidth = Math.max(percent > 0 ? 18 : 0, Math.round((barWidth * percent) / 100));

    // Create circular avatar PNG
    const circleMask = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${avatarSize}" height="${avatarSize}">
            <circle cx="${avatarSize / 2}" cy="${avatarSize / 2}" r="${avatarSize / 2}" fill="#ffffff"/>
        </svg>`
    );

    let circularAvatar;
    try {
        circularAvatar = await sharp(ppBuffer)
            .resize(avatarSize, avatarSize, { fit: 'cover' })
            .ensureAlpha()
            .composite([{ input: circleMask, blend: 'dest-in' }])
            .png()
            .toBuffer();
    } catch {
        const fallbackAvatarSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${avatarSize}" height="${avatarSize}">
            <circle cx="${avatarSize / 2}" cy="${avatarSize / 2}" r="${avatarSize / 2}" fill="#1E293B"/>
            <text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="#94A3B8" font-family="Noto Sans Display, sans-serif" font-size="64" font-weight="bold">${escapeXml(name.charAt(0).toUpperCase())}</text>
        </svg>`;
        circularAvatar = await sharp(Buffer.from(fallbackAvatarSvg)).png().toBuffer();
    }

    const cardSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
        <defs>
            <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#0B1220"/>
                <stop offset="55%" stop-color="#0D1426"/>
                <stop offset="100%" stop-color="#13192E"/>
            </linearGradient>
            <radialGradient id="glowLeft" cx="18%" cy="40%" r="45%">
                <stop offset="0%" stop-color="#06B6D4" stop-opacity="0.14"/>
                <stop offset="100%" stop-color="#06B6D4" stop-opacity="0"/>
            </radialGradient>
            <radialGradient id="glowRight" cx="85%" cy="20%" r="45%">
                <stop offset="0%" stop-color="#6366F1" stop-opacity="0.16"/>
                <stop offset="100%" stop-color="#6366F1" stop-opacity="0"/>
            </radialGradient>
            <linearGradient id="ringGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#22D3EE"/>
                <stop offset="50%" stop-color="#38BDF8"/>
                <stop offset="100%" stop-color="#6366F1"/>
            </linearGradient>
            <linearGradient id="xpGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stop-color="#22D3EE"/>
                <stop offset="100%" stop-color="#6366F1"/>
            </linearGradient>
        </defs>

        <!-- Card Base -->
        <rect width="${width}" height="${height}" rx="28" fill="url(#bgGrad)"/>
        <rect width="${width}" height="${height}" rx="28" fill="url(#glowLeft)"/>
        <rect width="${width}" height="${height}" rx="28" fill="url(#glowRight)"/>
        <rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="27" fill="none" stroke="#1E293B" stroke-width="1.5"/>

        <!-- Top Header -->
        <text x="58" y="56" fill="#94A3B8" font-family="Noto Sans Display, sans-serif" font-size="14" font-weight="700" letter-spacing="2.8">PROFIL PENGGUNA</text>
        <text x="862" y="56" text-anchor="end" fill="#38BDF8" font-family="JetBrains Mono, monospace" font-size="14" font-weight="700" letter-spacing="1.4">MR.A BOT</text>

        <!-- Avatar Ring -->
        <circle cx="${avatarCx}" cy="${avatarCy}" r="94" fill="#0B1220" stroke="url(#ringGrad)" stroke-width="5"/>

        <!-- User Name -->
        <text x="294" y="144" fill="#F8FAFC" font-family="Noto Sans Display, sans-serif" font-size="44" font-weight="700">${escapeXml(name)}</text>

        <!-- Level Badge Pill & Meta -->
        <rect x="294" y="162" width="${badgeWidth}" height="32" rx="16" fill="#0F2A3F" stroke="#1E5F8A" stroke-width="1.2"/>
        <text x="${294 + badgeWidth / 2}" y="183" text-anchor="middle" fill="#38BDF8" font-family="Noto Sans Display, sans-serif" font-size="14" font-weight="700">${escapeXml(badgeLabel)}</text>
        <text x="${294 + badgeWidth + 18}" y="183" fill="#94A3B8" font-family="Noto Sans Display, sans-serif" font-size="16" font-weight="500">${escapeXml(umur)} · ${escapeXml(status)}</text>

        <!-- Stat Card 1: SALDO -->
        <rect x="294" y="224" width="272" height="86" rx="14" fill="#141C2E" stroke="#243045" stroke-width="1.2"/>
        <text x="318" y="253" fill="#94A3B8" font-family="Noto Sans Display, sans-serif" font-size="12" font-weight="700" letter-spacing="1.8">SALDO</text>
        <text x="318" y="289" fill="#F8FAFC" font-family="Noto Sans Display, sans-serif" font-size="24" font-weight="700">${escapeXml(saldoText)}</text>

        <!-- Stat Card 2: LIMIT MEDIA -->
        <rect x="588" y="224" width="272" height="86" rx="14" fill="#141C2E" stroke="#243045" stroke-width="1.2"/>
        <text x="612" y="253" fill="#94A3B8" font-family="Noto Sans Display, sans-serif" font-size="12" font-weight="700" letter-spacing="1.8">LIMIT MEDIA</text>
        <text x="612" y="289" fill="#34D399" font-family="Noto Sans Display, sans-serif" font-size="24" font-weight="700">${escapeXml(limitText)}</text>

        <!-- XP Progress Section -->
        <text x="294" y="358" fill="#94A3B8" font-family="Noto Sans Display, sans-serif" font-size="12" font-weight="700" letter-spacing="1.8">PROGRESS XP</text>
        <text x="860" y="358" text-anchor="end" fill="#CBD5E1" font-family="JetBrains Mono, monospace" font-size="13" font-weight="600">${xpInLevel} / ${maxXp} XP (${percent}%)</text>

        <!-- Progress Track & Fill -->
        <rect x="294" y="372" width="${barWidth}" height="12" rx="6" fill="#1E293B"/>
        ${fillWidth > 0 ? `<rect x="294" y="372" width="${fillWidth}" height="12" rx="6" fill="url(#xpGrad)"/>` : ''}

        <!-- Footer Hint -->
        <text x="58" y="424" fill="#64748B" font-family="Noto Sans Display, sans-serif" font-size="14" font-weight="500">Ketik .lmclaim untuk bonus +10 limit harian</text>
    </svg>`;

    return await sharp(Buffer.from(cardSvg))
        .composite([
            {
                input: circularAvatar,
                left: Math.round(avatarCx - avatarSize / 2),
                top: Math.round(avatarCy - avatarSize / 2),
            }
        ])
        .png()
        .toBuffer();
}
