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

async function buildCircularAvatar(ppBuffer, avatarSize, fallbackInitial = 'U', ringColor = '#1E293B') {
    const circleMask = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${avatarSize}" height="${avatarSize}">
            <circle cx="${avatarSize / 2}" cy="${avatarSize / 2}" r="${avatarSize / 2}" fill="#ffffff"/>
        </svg>`
    );

    if (ppBuffer && ppBuffer.length > 0) {
        try {
            return await sharp(ppBuffer)
                .resize(avatarSize, avatarSize, { fit: 'cover' })
                .ensureAlpha()
                .composite([{ input: circleMask, blend: 'dest-in' }])
                .png()
                .toBuffer();
        } catch {}
    }

    const fallbackAvatarSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${avatarSize}" height="${avatarSize}">
        <circle cx="${avatarSize / 2}" cy="${avatarSize / 2}" r="${avatarSize / 2}" fill="${ringColor}"/>
        <text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="#E2E8F0" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="${Math.round(avatarSize * 0.38)}" font-weight="800">${escapeXml(fallbackInitial.toUpperCase())}</text>
    </svg>`;
    return await sharp(Buffer.from(fallbackAvatarSvg)).png().toBuffer();
}

export async function generateProfileCard({ data, ppBuffer, isOwner = false }) {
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
    const isUnlimited = isOwner || limitVal >= 999999;
    const limitText = isUnlimited ? '∞ Unlimited' : `${limitVal.toLocaleString('id-ID')} Limit`;

    const levelInfo = getLevelInfo(data?.xp || 0);
    const level = isOwner ? 'MAX' : levelInfo.level;
    const percent = isOwner ? 100 : levelInfo.percent;
    const rank = isOwner ? 'Owner' : levelInfo.rank;

    const badgeLabel = isOwner ? '👑 Owner · MAX' : `${rank} · Lv. ${level}`;
    const badgeWidth = Math.max(160, badgeLabel.length * 10.2 + 38);
    const badgeFill = isOwner ? '#422006' : '#0F2A3F';
    const badgeStroke = isOwner ? '#F59E0B' : '#1E5F8A';
    const badgeTextColor = isOwner ? '#FCD34D' : '#38BDF8';

    const xpLabel = isOwner
        ? 'MAX XP (100%)'
        : `${levelInfo.xpInLevel} / ${levelInfo.maxXp} XP (${percent}%)`;

    const barWidth = 566;
    const fillWidth = isOwner ? barWidth : Math.max(percent > 0 ? 18 : 0, Math.round((barWidth * percent) / 100));

    const circularAvatar = await buildCircularAvatar(ppBuffer, avatarSize, name.charAt(0) || 'U');

    const ringStops = isOwner
        ? `<stop offset="0%" stop-color="#F59E0B"/><stop offset="50%" stop-color="#FDE047"/><stop offset="100%" stop-color="#FB923C"/>`
        : `<stop offset="0%" stop-color="#22D3EE"/><stop offset="50%" stop-color="#38BDF8"/><stop offset="100%" stop-color="#6366F1"/>`;

    const xpStops = isOwner
        ? `<stop offset="0%" stop-color="#F59E0B"/><stop offset="100%" stop-color="#FDE047"/>`
        : `<stop offset="0%" stop-color="#22D3EE"/><stop offset="100%" stop-color="#6366F1"/>`;

    const footerHint = isOwner
        ? 'Owner Resmi MR.A Bot · Status Akses Penuh'
        : 'Aktif chat, pakai command, !mancing & !lmclaim untuk naik XP';

    const cardSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
        <defs>
            <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#0B1220"/>
                <stop offset="55%" stop-color="#0D1426"/>
                <stop offset="100%" stop-color="${isOwner ? '#1E1B16' : '#13192E'}"/>
            </linearGradient>
            <radialGradient id="glowLeft" cx="18%" cy="40%" r="45%">
                <stop offset="0%" stop-color="${isOwner ? '#F59E0B' : '#06B6D4'}" stop-opacity="0.16"/>
                <stop offset="100%" stop-color="${isOwner ? '#F59E0B' : '#06B6D4'}" stop-opacity="0"/>
            </radialGradient>
            <radialGradient id="glowRight" cx="85%" cy="20%" r="45%">
                <stop offset="0%" stop-color="${isOwner ? '#FDE047' : '#6366F1'}" stop-opacity="0.14"/>
                <stop offset="100%" stop-color="${isOwner ? '#FDE047' : '#6366F1'}" stop-opacity="0"/>
            </radialGradient>
            <linearGradient id="ringGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                ${ringStops}
            </linearGradient>
            <linearGradient id="xpGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                ${xpStops}
            </linearGradient>
        </defs>

        <!-- Card Base -->
        <rect width="${width}" height="${height}" rx="28" fill="url(#bgGrad)"/>
        <rect width="${width}" height="${height}" rx="28" fill="url(#glowLeft)"/>
        <rect width="${width}" height="${height}" rx="28" fill="url(#glowRight)"/>
        <rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="27" fill="none" stroke="${isOwner ? '#78350F' : '#1E293B'}" stroke-width="1.5"/>

        <!-- Top Header -->
        <text x="58" y="56" fill="${isOwner ? '#FCD34D' : '#94A3B8'}" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="14" font-weight="700" letter-spacing="2.8">${isOwner ? 'PROFIL OWNER' : 'PROFIL PENGGUNA'}</text>
        <text x="862" y="56" text-anchor="end" fill="#38BDF8" font-family="JetBrains Mono, monospace" font-size="14" font-weight="700" letter-spacing="1.4">MR.A BOT</text>

        <!-- Avatar Ring -->
        <circle cx="${avatarCx}" cy="${avatarCy}" r="94" fill="#0B1220" stroke="url(#ringGrad)" stroke-width="5"/>

        <!-- User Name -->
        <text x="294" y="144" fill="#F8FAFC" font-family="Noto Sans, DejaVu Sans, Noto Color Emoji, sans-serif" font-size="44" font-weight="700">${escapeXml(name)}</text>

        <!-- Level / Owner Badge & Meta -->
        <rect x="294" y="162" width="${badgeWidth}" height="32" rx="16" fill="${badgeFill}" stroke="${badgeStroke}" stroke-width="1.2"/>
        <text x="${294 + badgeWidth / 2}" y="183" text-anchor="middle" fill="${badgeTextColor}" font-family="Noto Sans, DejaVu Sans, Noto Color Emoji, sans-serif" font-size="14" font-weight="700">${escapeXml(badgeLabel)}</text>
        <text x="${294 + badgeWidth + 18}" y="183" fill="#94A3B8" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="16" font-weight="500">${escapeXml(umur)} · ${escapeXml(status)}</text>

        <!-- Stat Card 1: SALDO -->
        <rect x="294" y="224" width="272" height="86" rx="14" fill="#141C2E" stroke="#243045" stroke-width="1.2"/>
        <text x="318" y="253" fill="#94A3B8" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="12" font-weight="700" letter-spacing="1.8">SALDO</text>
        <text x="318" y="289" fill="#F8FAFC" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="24" font-weight="700">${escapeXml(saldoText)}</text>

        <!-- Stat Card 2: LIMIT MEDIA -->
        <rect x="588" y="224" width="272" height="86" rx="14" fill="#141C2E" stroke="#243045" stroke-width="1.2"/>
        <text x="612" y="253" fill="#94A3B8" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="12" font-weight="700" letter-spacing="1.8">LIMIT MEDIA</text>
        <text x="612" y="289" fill="${isOwner ? '#FCD34D' : '#34D399'}" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="24" font-weight="700">${escapeXml(limitText)}</text>

        <!-- XP Progress Section -->
        <text x="294" y="358" fill="#94A3B8" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="12" font-weight="700" letter-spacing="1.8">PROGRESS XP</text>
        <text x="860" y="358" text-anchor="end" fill="${isOwner ? '#FCD34D' : '#CBD5E1'}" font-family="JetBrains Mono, monospace" font-size="13" font-weight="700">${escapeXml(xpLabel)}</text>

        <!-- Progress Track & Fill -->
        <rect x="294" y="372" width="${barWidth}" height="12" rx="6" fill="#1E293B"/>
        ${fillWidth > 0 ? `<rect x="294" y="372" width="${fillWidth}" height="12" rx="6" fill="url(#xpGrad)"/>` : ''}

        <!-- Footer Hint -->
        <text x="58" y="424" fill="#64748B" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="14" font-weight="500">${escapeXml(footerHint)}</text>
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

export async function generateGroupEventCard({
    action = 'add',
    userName = 'Member',
    groupName = 'Grup WhatsApp',
    memberCount = 0,
    ppBuffer = null
}) {
    const isJoin = action === 'add';
    const width = 920;
    const height = 420;
    const avatarSize = 186;
    const avatarCx = 160;
    const avatarCy = 210;

    const safeUser = String(userName || 'Member').replace(/[\p{Extended_Pictographic}\uFE0F\u200D]+/gu, '').trim().slice(0, 22) || 'Member';
    const safeGroup = String(groupName || 'Grup WhatsApp').replace(/[\p{Extended_Pictographic}\uFE0F\u200D]+/gu, '').trim().slice(0, 30) || 'Grup WhatsApp';
    const accentStart = isJoin ? '#10B981' : '#F43F5E';
    const accentEnd = isJoin ? '#06B6D4' : '#F59E0B';
    const badgeFill = isJoin ? '#064E3B' : '#4C0519';
    const badgeText = isJoin ? 'WELCOME MEMBER' : 'MEMBER KELUAR';
    const badgeColor = isJoin ? '#6EE7B7' : '#FDA4AF';
    const headingText = isJoin ? 'Selamat Datang!' : 'Sampai Jumpa!';
    const subLine = isJoin
        ? `Bergabung di ${safeGroup}`
        : `Keluar dari ${safeGroup}`;
    const footerLine = isJoin
        ? `Sekarang ada ${memberCount || 0} anggota di grup`
        : `Tersisa ${memberCount || 0} anggota di grup`;

    const alphaMatch = safeUser.match(/[a-zA-Z]/);
    const initial = (alphaMatch ? alphaMatch[0] : (safeUser.replace(/[^a-zA-Z0-9]/g, '').charAt(0) || 'M')).toUpperCase();
    const circularAvatar = await buildCircularAvatar(
        ppBuffer,
        avatarSize,
        initial,
        isJoin ? '#1E3A5F' : '#3F1D2E'
    );

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
        <defs>
            <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#0B1120"/>
                <stop offset="100%" stop-color="${isJoin ? '#0F1F2E' : '#1E1420'}"/>
            </linearGradient>
            <radialGradient id="glow" cx="18%" cy="50%" r="48%">
                <stop offset="0%" stop-color="${accentStart}" stop-opacity="0.22"/>
                <stop offset="100%" stop-color="${accentStart}" stop-opacity="0"/>
            </radialGradient>
            <linearGradient id="ring" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="${accentStart}"/>
                <stop offset="100%" stop-color="${accentEnd}"/>
            </linearGradient>
        </defs>

        <rect width="${width}" height="${height}" rx="28" fill="url(#bg)"/>
        <rect width="${width}" height="${height}" rx="28" fill="url(#glow)"/>
        <rect x="1.5" y="1.5" width="${width - 3}" height="${height - 3}" rx="26.5" fill="none" stroke="${isJoin ? '#1E3A4A' : '#3F1D2E'}" stroke-width="2"/>

        <!-- Avatar Ring -->
        <circle cx="${avatarCx}" cy="${avatarCy}" r="99" fill="#0B1120" stroke="url(#ring)" stroke-width="6"/>

        <!-- Top Badge -->
        <rect x="306" y="76" width="212" height="34" rx="17" fill="${badgeFill}" stroke="${accentStart}" stroke-width="1.2"/>
        <text x="412" y="98" text-anchor="middle" fill="${badgeColor}" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="13" font-weight="800" letter-spacing="1.6">${badgeText}</text>

        <!-- Heading & Member Name -->
        <text x="306" y="168" fill="#F8FAFC" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="44" font-weight="800">${headingText}</text>
        <text x="306" y="222" fill="${accentEnd}" font-family="Noto Sans, DejaVu Sans, Noto Color Emoji, sans-serif" font-size="32" font-weight="700">${escapeXml(safeUser)}</text>

        <!-- Group Name & Count -->
        <text x="306" y="274" fill="#CBD5E1" font-family="Noto Sans, DejaVu Sans, Noto Color Emoji, sans-serif" font-size="21" font-weight="500">${escapeXml(subLine)}</text>
        <line x1="306" y1="304" x2="862" y2="304" stroke="#1E293B" stroke-width="1.5"/>
        <text x="306" y="340" fill="#94A3B8" font-family="JetBrains Mono, monospace" font-size="16" font-weight="600">${escapeXml(footerLine)}</text>
        <text x="862" y="340" text-anchor="end" fill="#64748B" font-family="JetBrains Mono, monospace" font-size="14" font-weight="700">MR.A BOT</text>
    </svg>`;

    return await sharp(Buffer.from(svg))
        .composite([
            {
                input: circularAvatar,
                left: Math.round(avatarCx - avatarSize / 2),
                top: Math.round(avatarCy - avatarSize / 2)
            }
        ])
        .png()
        .toBuffer();
}

