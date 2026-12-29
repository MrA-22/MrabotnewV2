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
        <text x="50%" y="50%" dy="0.34em" text-anchor="middle" fill="#E2E8F0" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="${Math.round(avatarSize * 0.38)}" font-weight="800">${escapeXml(fallbackInitial.toUpperCase())}</text>
    </svg>`;
    return await sharp(Buffer.from(fallbackAvatarSvg)).png().toBuffer();
}

function buildOwnerCastleBackground(width, height, avatarCx, avatarCy) {
    // Low-opacity masonry rows for gothic castle stone texture
    const bricks = [];
    const brickH = 22;
    const brickW = 54;
    for (let row = 0; row < Math.ceil(height / brickH); row++) {
        const y = row * brickH;
        const offset = (row % 2) * (brickW / 2);
        for (let col = -1; col < Math.ceil(width / brickW) + 1; col++) {
            const x = col * brickW + offset;
            const tone = (row * 7 + col * 13) % 5;
            if (tone === 0) continue;
            const op = tone === 1 ? '0.18' : tone === 2 ? '0.12' : '0.07';
            bricks.push(`<rect x="${x + 1}" y="${y + 1}" width="${brickW - 2}" height="${brickH - 2}" rx="1" fill="#1E293B" fill-opacity="${op}" stroke="#020617" stroke-opacity="0.35" stroke-width="1"/>`);
        }
    }

    // Subtle floating golden dust motes / candle embers
    const embers = [
        [82, 88, 1.5, 0.7], [218, 76, 1.8, 0.8], [62, 165, 1.2, 0.55],
        [244, 152, 1.4, 0.65], [276, 98, 2.0, 0.75], [608, 92, 1.6, 0.6],
        [846, 118, 1.8, 0.7], [790, 74, 1.2, 0.5], [340, 68, 1.3, 0.45],
        [520, 82, 1.1, 0.45], [872, 212, 1.4, 0.6], [194, 58, 1.1, 0.55]
    ].map(([cx, cy, r, op]) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#FDE68A" fill-opacity="${op}"/>`).join('');

    return `
        <!-- Castle Stone Wall Base -->
        <rect width="${width}" height="${height}" rx="28" fill="url(#castleWall)"/>
        <g clip-path="url(#cardClip)">
            ${bricks.join('')}

            <!-- Vaulted Ceiling Shadow -->
            <path d="M0,0 L${width},0 L${width},90 Q${width / 2},28 0,90 Z" fill="#05070D" fill-opacity="0.72"/>

            <!-- Distant Recessed Gothic Arches -->
            <path d="M276,460 L276,162 Q276,58 446,24 Q616,58 616,162 L616,460 Z" fill="url(#archDepth)" opacity="0.82"/>
            <path d="M276,460 L276,162 Q276,58 446,24 Q616,58 616,162 L616,460" fill="none" stroke="#334155" stroke-opacity="0.38" stroke-width="6"/>
            <path d="M294,460 L294,168 Q294,76 446,44 Q598,76 598,168 L598,460" fill="none" stroke="#92400E" stroke-opacity="0.22" stroke-width="1.5"/>

            <!-- Right Side Arch & Stained Glass Window -->
            <path d="M642,460 L642,174 Q642,84 764,46 Q886,84 886,174 L886,460 Z" fill="url(#archDepth)" opacity="0.82"/>
            <path d="M642,460 L642,174 Q642,84 764,46 Q886,84 886,174 L886,460" fill="none" stroke="#475569" stroke-opacity="0.4" stroke-width="5"/>
            <path d="M658,460 L658,180 Q658,98 764,62 Q870,98 870,180 L870,460" fill="none" stroke="#92400E" stroke-opacity="0.24" stroke-width="1.4"/>
            <path d="M736,216 L736,120 Q736,84 764,68 Q792,84 792,120 L792,216 Z" fill="url(#moonGlass)" opacity="0.62"/>
            <line x1="764" y1="70" x2="764" y2="216" stroke="#0F172A" stroke-width="2.2" stroke-opacity="0.7"/>
            <line x1="736" y1="146" x2="792" y2="146" stroke="#0F172A" stroke-width="2.2" stroke-opacity="0.7"/>

            <!-- Left Throne Alcove Arch & Glowing Royal Window behind Avatar -->
            <path d="M28,460 L28,160 Q28,60 148,30 Q268,60 268,160 L268,460 Z" fill="url(#throneAlcove)"/>
            <path d="M28,460 L28,160 Q28,60 148,30 Q268,60 268,160 L268,460" fill="none" stroke="#475569" stroke-opacity="0.48" stroke-width="7"/>
            <path d="M44,460 L44,166 Q44,76 148,48 Q252,76 252,166 L252,460" fill="none" stroke="#D97706" stroke-opacity="0.38" stroke-width="1.8"/>

            <!-- Tall Gothic Window behind Avatar (illuminating crown & cape silhouette) -->
            <path d="M76,340 L76,154 Q76,92 148,66 Q220,92 220,154 L220,340 Z" fill="url(#stainedWindow)" opacity="0.88"/>
            <path d="M76,340 L76,154 Q76,92 148,66 Q220,92 220,154 L220,340" fill="none" stroke="#0F172A" stroke-opacity="0.7" stroke-width="4"/>
            <line x1="148" y1="68" x2="148" y2="340" stroke="#0F172A" stroke-opacity="0.5" stroke-width="2.5"/>
            <line x1="108" y1="88" x2="108" y2="340" stroke="#0F172A" stroke-opacity="0.38" stroke-width="1.8"/>
            <line x1="188" y1="88" x2="188" y2="340" stroke="#0F172A" stroke-opacity="0.38" stroke-width="1.8"/>
            <circle cx="${avatarCx}" cy="${avatarCy - 22}" r="138" fill="url(#royalAura)"/>

            <!-- Hanging Royal Crimson Banners -->
            <g opacity="0.86">
                <!-- Left inner banner -->
                <path d="M22,74 L58,74 L58,284 L40,266 L22,284 Z" fill="url(#bannerRed)" stroke="#B45309" stroke-width="1.4"/>
                <path d="M28,74 L28,274 M52,74 L52,274" stroke="#F59E0B" stroke-opacity="0.45" stroke-width="1"/>
                <path d="M40,126 L46,142 L40,158 L34,142 Z" fill="#FCD34D" fill-opacity="0.55"/>
                <!-- Far right banner -->
                <path d="M852,78 L892,78 L892,302 L872,282 L852,302 Z" fill="url(#bannerRed)" stroke="#B45309" stroke-width="1.4"/>
                <path d="M859,78 L859,291 M885,78 L885,291" stroke="#F59E0B" stroke-opacity="0.45" stroke-width="1"/>
                <path d="M872,134 L879,152 L872,170 L865,152 Z" fill="#FCD34D" fill-opacity="0.55"/>
            </g>

            <!-- Stone Pillars / Pilasters -->
            <g>
                <rect x="0" y="0" width="22" height="460" fill="url(#pillarGrad)"/>
                <rect x="256" y="0" width="24" height="460" fill="url(#pillarGrad)" opacity="0.9"/>
                <line x1="262" y1="0" x2="262" y2="460" stroke="#FDE68A" stroke-opacity="0.12" stroke-width="1.2"/>
                <line x1="274" y1="0" x2="274" y2="460" stroke="#020617" stroke-opacity="0.45" stroke-width="1.5"/>
                <rect x="614" y="0" width="24" height="460" fill="url(#pillarGrad)" opacity="0.72"/>
                <line x1="620" y1="0" x2="620" y2="460" stroke="#FDE68A" stroke-opacity="0.1" stroke-width="1"/>
                <rect x="898" y="0" width="22" height="460" fill="url(#pillarGrad)"/>
                <!-- Pillar Capitals -->
                <rect x="249" y="54" width="38" height="10" rx="2" fill="#2A3346" stroke="#475569" stroke-opacity="0.45" stroke-width="1"/>
                <rect x="607" y="54" width="38" height="10" rx="2" fill="#2A3346" stroke="#475569" stroke-opacity="0.4" stroke-width="1"/>
            </g>

            <!-- Warm Wall Torch Sconces & Ambient Glow -->
            <g>
                <!-- Left-center pillar torch -->
                <circle cx="268" cy="112" r="96" fill="url(#torchGlow)"/>
                <path d="M262,130 L274,130 L271,148 L265,148 Z" fill="#475569"/>
                <path d="M268,94 Q276,108 273,124 Q268,131 263,124 Q260,108 268,94 Z" fill="#F97316"/>
                <path d="M268,103 Q272,113 270,122 Q268,125 266,122 Q264,113 268,103 Z" fill="#FEF08A"/>
                <!-- Right-center pillar torch -->
                <circle cx="626" cy="112" r="88" fill="url(#torchGlow)" opacity="0.7"/>
                <path d="M620,130 L632,130 L629,148 L623,148 Z" fill="#475569"/>
                <path d="M626,95 Q633,108 630,123 Q626,129 622,123 Q619,108 626,95 Z" fill="#F97316" opacity="0.9"/>
                <path d="M626,104 Q629,113 628,121 Q626,124 624,121 Q623,113 626,104 Z" fill="#FEF08A" opacity="0.9"/>
            </g>

            <!-- Subtle Castle Stone Floor & Crimson Runner Hint -->
            <rect x="0" y="394" width="${width}" height="66" fill="#07090F" fill-opacity="0.72"/>
            <line x1="0" y1="394" x2="${width}" y2="394" stroke="#78350F" stroke-opacity="0.35" stroke-width="1.2"/>
            <path d="M40,460 L78,394 L218,394 L256,460 Z" fill="#450A0A" fill-opacity="0.34"/>
            <line x1="48" y1="460" x2="84" y2="394" stroke="#D97706" stroke-opacity="0.22" stroke-width="1.4"/>
            <line x1="248" y1="460" x2="212" y2="394" stroke="#D97706" stroke-opacity="0.22" stroke-width="1.4"/>

            <!-- Floating Gold Dust Motes -->
            ${embers}

            <!-- Readability Vignette (keeps text & stat cards sharp over castle detail) -->
            <rect width="${width}" height="${height}" fill="url(#castleVignette)"/>
        </g>

        <!-- Double Royal Gold Border -->
        <rect x="1.5" y="1.5" width="${width - 3}" height="${height - 3}" rx="26.5" fill="none" stroke="url(#borderGold)" stroke-width="2.2"/>
        <rect x="7" y="7" width="${width - 14}" height="${height - 14}" rx="22" fill="none" stroke="#F59E0B" stroke-opacity="0.22" stroke-width="1"/>
    `;
}

function buildRoyalCapeBack(cx, cy) {
    // Crimson velvet cape shoulders flaring gracefully BEHIND the lower rim of the avatar circle
    // Kept cleanly above footer (y <= 398) and left of stat cards (x <= 258)
    const capeTopY = cy + 36;
    const capeBottomY = 398;
    return `
        <g>
            <!-- Soft Drop Shadow Behind Cape -->
            <path d="M${cx - 72},${capeTopY} Q${cx - 104},${cy + 98} ${cx - 110},${capeBottomY} L${cx + 110},${capeBottomY} Q${cx + 104},${cy + 98} ${cx + 72},${capeTopY} Z" fill="#000000" fill-opacity="0.48"/>
            <!-- Outer Gold Trim Lining -->
            <path d="M${cx - 66},${capeTopY} Q${cx - 98},${cy + 96} ${cx - 104},${capeBottomY} L${cx + 104},${capeBottomY} Q${cx + 98},${cy + 96} ${cx + 66},${capeTopY} Z" fill="url(#capeBackGrad)" stroke="#D97706" stroke-width="2"/>
            <!-- Rich Velvet Folds -->
            <path d="M${cx - 48},${capeTopY + 12} Q${cx - 72},${cy + 116} ${cx - 82},${capeBottomY - 2} L${cx - 48},${capeBottomY - 2} Q${cx - 42},${cy + 120} ${cx - 26},${capeTopY + 20} Z" fill="#5B0613" fill-opacity="0.65"/>
            <path d="M${cx + 48},${capeTopY + 12} Q${cx + 72},${cy + 116} ${cx + 82},${capeBottomY - 2} L${cx + 48},${capeBottomY - 2} Q${cx + 42},${cy + 120} ${cx + 26},${capeTopY + 20} Z" fill="#5B0613" fill-opacity="0.65"/>
            <path d="M${cx - 66},${capeTopY + 18} Q${cx - 84},${cy + 110} ${cx - 92},${capeBottomY - 2}" fill="none" stroke="#EF4444" stroke-opacity="0.35" stroke-width="2.5"/>
            <path d="M${cx + 66},${capeTopY + 18} Q${cx + 84},${cy + 110} ${cx + 92},${capeBottomY - 2}" fill="none" stroke="#EF4444" stroke-opacity="0.35" stroke-width="2.5"/>
            <!-- Bottom Gold Hem (continuous line underneath front overlay) -->
            <path d="M${cx - 104},${capeBottomY - 4} Q${cx},${capeBottomY + 4} ${cx + 104},${capeBottomY - 4}" fill="none" stroke="url(#crownGold)" stroke-width="5" stroke-linecap="round"/>
        </g>
    `;
}

function buildRoyalOverlaySvg(width, height, cx, cy, innerRadius) {
    // Ermine fur spots generator (crisp classic royal white-fur + black tail flecks)
    const collarSpots = [
        [cx - 46, cy + 92, 18], [cx - 33, cy + 100, -10], [cx - 21, cy + 94, 8],
        [cx + 21, cy + 94, -8], [cx + 33, cy + 100, 10], [cx + 46, cy + 92, -18],
        [cx - 56, cy + 98, 24], [cx + 56, cy + 98, -24]
    ].map(([x, y, rot]) =>
        `<g transform="translate(${x} ${y}) rotate(${rot})">
            <ellipse cx="0" cy="0" rx="2.2" ry="4.2" fill="#111827"/>
            <circle cx="0" cy="-5" r="1.1" fill="#111827"/>
        </g>`
    ).join('');

    const stripSpots = [];
    for (let i = 0; i < 6; i++) {
        const y = cy + 113 + i * 13.5;
        const dx = i % 2 === 0 ? -4 : 4;
        stripSpots.push(
            `<g transform="translate(${cx + dx} ${y})">
                <ellipse cx="0" cy="0" rx="2.3" ry="4.1" fill="#111827"/>
                <circle cx="0" cy="-4.9" r="1.1" fill="#111827"/>
            </g>`
        );
    }

    // Crown rests cleanly on TOP of the gold ring outer rim (cy - innerRadius - 5 = 127)
    // Crown bottom band curve never crosses inside the photo circle (cy - innerRadius = 132)!
    const crownBaseY = cy - innerRadius - 5; // 127
    const crownCenterX = cx;

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
        <defs>
            <linearGradient id="ovGold" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stop-color="#92400E"/>
                <stop offset="22%" stop-color="#F59E0B"/>
                <stop offset="48%" stop-color="#FEF08A"/>
                <stop offset="72%" stop-color="#EAB308"/>
                <stop offset="100%" stop-color="#78350F"/>
            </linearGradient>
            <linearGradient id="ovGoldRim" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stop-color="#FEF9C3"/>
                <stop offset="50%" stop-color="#EAB308"/>
                <stop offset="100%" stop-color="#92400E"/>
            </linearGradient>
            <radialGradient id="ovCyanGem" cx="38%" cy="32%" r="65%">
                <stop offset="0%" stop-color="#FFFFFF"/>
                <stop offset="35%" stop-color="#A5F3FC"/>
                <stop offset="78%" stop-color="#06B6D4"/>
                <stop offset="100%" stop-color="#0E7490"/>
            </radialGradient>
            <radialGradient id="ovRubyGem" cx="38%" cy="32%" r="65%">
                <stop offset="0%" stop-color="#FECACA"/>
                <stop offset="45%" stop-color="#EF4444"/>
                <stop offset="100%" stop-color="#7F1D1D"/>
            </radialGradient>
            <radialGradient id="ovPearl" cx="35%" cy="30%" r="65%">
                <stop offset="0%" stop-color="#FFFBEB"/>
                <stop offset="55%" stop-color="#FDE047"/>
                <stop offset="100%" stop-color="#A16207"/>
            </radialGradient>
            <linearGradient id="ovErmine" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stop-color="#CBD5E1"/>
                <stop offset="28%" stop-color="#F8FAFC"/>
                <stop offset="50%" stop-color="#FFFFFF"/>
                <stop offset="72%" stop-color="#F1F5F9"/>
                <stop offset="100%" stop-color="#CBD5E1"/>
            </linearGradient>
            <linearGradient id="ovVelvet" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stop-color="#DC2626"/>
                <stop offset="55%" stop-color="#991B1B"/>
                <stop offset="100%" stop-color="#580814"/>
            </linearGradient>
            <filter id="crownDrop" x="-30%" y="-30%" width="160%" height="160%">
                <feDropShadow dx="0" dy="3" stdDeviation="3.5" flood-color="#000000" flood-opacity="0.65"/>
            </filter>
        </defs>

        <!-- FRONT ERMINE COLLAR & CENTER ROYAL TRIM (strictly BELOW the avatar ring, never over the face) -->
        <g filter="url(#crownDrop)">
            <!-- Inner deep crimson drape down the center behind the ermine strip -->
            <path d="M${cx - 60},${cy + 88} Q${cx - 72},${cy + 142} ${cx - 76},${cy + 190} L${cx + 76},${cy + 190} Q${cx + 72},${cy + 142} ${cx + 60},${cy + 88} Z" fill="url(#ovVelvet)" stroke="#7F1D1D" stroke-width="1"/>
            <!-- Subtle Velvet Fold Highlights -->
            <path d="M${cx - 34},${cy + 104} Q${cx - 42},${cy + 146} ${cx - 44},${cy + 190}" fill="none" stroke="#EF4444" stroke-opacity="0.32" stroke-width="3"/>
            <path d="M${cx + 34},${cy + 104} Q${cx + 42},${cy + 146} ${cx + 44},${cy + 190}" fill="none" stroke="#EF4444" stroke-opacity="0.32" stroke-width="3"/>

            <!-- Vertical Ermine Fur Strip down the front center -->
            <path d="M${cx - 12},${cy + 94} L${cx + 12},${cy + 94} L${cx + 15},${cy + 192} L${cx - 15},${cy + 192} Z" fill="url(#ovErmine)" stroke="#94A3B8" stroke-width="1"/>
            <line x1="${cx - 12}" y1="${cy + 96}" x2="${cx - 15}" y2="${cy + 192}" stroke="#F59E0B" stroke-opacity="0.55" stroke-width="1.2"/>
            <line x1="${cx + 12}" y1="${cy + 96}" x2="${cx + 15}" y2="${cy + 192}" stroke="#F59E0B" stroke-opacity="0.55" stroke-width="1.2"/>
            ${stripSpots.join('')}

            <!-- Left & Right Fluffy Ermine Fur Collar Flaps hugging ONLY the outer bottom rim -->
            <path d="M${cx - 70},${cy + 88} Q${cx - 44},${cy + 75} ${cx},${cy + 83} Q${cx - 16},${cy + 114} ${cx - 46},${cy + 112} Q${cx - 66},${cy + 109} ${cx - 70},${cy + 88} Z" fill="url(#ovErmine)" stroke="#94A3B8" stroke-width="1.1"/>
            <path d="M${cx + 70},${cy + 88} Q${cx + 44},${cy + 75} ${cx},${cy + 83} Q${cx + 16},${cy + 114} ${cx + 46},${cy + 112} Q${cx + 66},${cy + 109} ${cx + 70},${cy + 88} Z" fill="url(#ovErmine)" stroke="#94A3B8" stroke-width="1.1"/>
            ${collarSpots}

            <!-- Continuous Gold Hem Trim across bottom of front royal drape -->
            <path d="M${cx - 104},${cy + 188} Q${cx},${cy + 196} ${cx + 104},${cy + 188}" fill="none" stroke="url(#ovGold)" stroke-width="5.2" stroke-linecap="round"/>

            <!-- Golden Clasp Brooch at Center of Collar -->
            <circle cx="${cx}" cy="${cy + 89}" r="11" fill="url(#ovGoldRim)" stroke="#78350F" stroke-width="1.4"/>
            <circle cx="${cx}" cy="${cy + 89}" r="6.8" fill="url(#ovRubyGem)" stroke="#FEF08A" stroke-width="1"/>
        </g>

        <!-- GOLDEN ROYAL CROWN (strictly ON TOP of the avatar ring, inspired by reference image) -->
        <g transform="translate(${crownCenterX} ${crownBaseY}) scale(0.92)" filter="url(#crownDrop)">
            <!-- Subtle Back Crown Interior Depth -->
            <path d="M-40,-10 L-36,-32 L-16,-16 L0,-46 L16,-16 L36,-32 L40,-10 Z" fill="#78350F" opacity="0.88"/>

            <!-- Main 5-Point Golden Crown Body -->
            <path d="
                M -44,2
                Q -48,-24 -56,-42
                L -28,-22
                Q -24,-38 -22,-48
                L -11,-24
                L 0,-56
                L 11,-24
                L 22,-48
                Q 24,-38 28,-22
                L 56,-42
                Q 48,-24 44,2
                Q 0,10 -44,2
                Z
            " fill="url(#ovGold)" stroke="#78350F" stroke-width="1.6" stroke-linejoin="round"/>

            <!-- Inner Crown Ridge Shading -->
            <path d="M -26,-20 L -22,-43 L -13,-22" fill="none" stroke="#FEF9C3" stroke-opacity="0.65" stroke-width="1.4"/>
            <path d="M 26,-20 L 22,-43 L 13,-22" fill="none" stroke="#FEF9C3" stroke-opacity="0.55" stroke-width="1.4"/>
            <path d="M -8,-23 L 0,-50 L 8,-23" fill="none" stroke="#FEF9C3" stroke-opacity="0.72" stroke-width="1.5"/>

            <!-- Curved Golden Base Rim Band -->
            <path d="M -45,-8 Q 0,0 45,-8 L 43,3 Q 0,10 -43,3 Z" fill="url(#ovGoldRim)" stroke="#78350F" stroke-width="1.3"/>
            <path d="M -43,-7 Q 0,1 43,-7" fill="none" stroke="#FEF9C3" stroke-opacity="0.82" stroke-width="1.3"/>

            <!-- Glowing Cyan Jewel Medallions (matching user's reference crown) -->
            <!-- Center Large Cyan Gem -->
            <circle cx="0" cy="-14" r="9.5" fill="#92400E" stroke="#FEF08A" stroke-width="1.2"/>
            <circle cx="0" cy="-14" r="7.1" fill="url(#ovCyanGem)"/>
            <!-- Left Cyan Gem -->
            <ellipse cx="-29" cy="-17" rx="6.2" ry="7.4" transform="rotate(-12 -29 -17)" fill="#92400E" stroke="#FEF08A" stroke-width="1"/>
            <ellipse cx="-29" cy="-17" rx="4.4" ry="5.5" transform="rotate(-12 -29 -17)" fill="url(#ovCyanGem)"/>
            <!-- Right Cyan Gem -->
            <ellipse cx="29" cy="-17" rx="6.2" ry="7.4" transform="rotate(12 29 -17)" fill="#92400E" stroke="#FEF08A" stroke-width="1"/>
            <ellipse cx="29" cy="-17" rx="4.4" ry="5.5" transform="rotate(12 29 -17)" fill="url(#ovCyanGem)"/>
            <!-- Tiny Ruby Accent Gems along the bottom band -->
            <circle cx="-16" cy="-2" r="2.2" fill="url(#ovRubyGem)"/>
            <circle cx="16" cy="-2" r="2.2" fill="url(#ovRubyGem)"/>
            <circle cx="0" cy="0" r="2.5" fill="url(#ovCyanGem)"/>

            <!-- Golden Pearl Finials on All 5 Tips -->
            <circle cx="-56" cy="-42" r="5.6" fill="url(#ovPearl)" stroke="#78350F" stroke-width="1"/>
            <circle cx="-22" cy="-48" r="5.2" fill="url(#ovPearl)" stroke="#78350F" stroke-width="1"/>
            <circle cx="0" cy="-57" r="6.8" fill="url(#ovPearl)" stroke="#78350F" stroke-width="1.1"/>
            <circle cx="22" cy="-48" r="5.2" fill="url(#ovPearl)" stroke="#78350F" stroke-width="1"/>
            <circle cx="56" cy="-42" r="5.6" fill="url(#ovPearl)" stroke="#78350F" stroke-width="1"/>

            <!-- Subtle Crown Specular Sparkles -->
            <path d="M 0,-64 L 1.2,-60.5 L 4.5,-59.5 L 1.2,-58.5 L 0,-55 L -1.2,-58.5 L -4.5,-59.5 L -1.2,-60.5 Z" fill="#FFFFFF" opacity="0.88"/>
        </g>
    </svg>`;
}

export async function generateProfileCard({ data, ppBuffer, isOwner = false }) {
    const width = 920;
    const height = 460;
    const avatarSize = isOwner ? 148 : 178;
    const avatarRadius = avatarSize / 2;
    const avatarCx = 148;
    const avatarCy = isOwner ? 206 : 186;
    const ringRadius = isOwner ? avatarRadius + 5 : 94;

    const name = isOwner
        ? 'Mr. A'
        : String(data?.name || data?.pushName || 'Pengguna').slice(0, 24);
    const umur = isOwner
        ? '24 tahun'
        : (data?.umur ? `${data.umur} tahun` : '- tahun');
    const status = data?.pasangan ? `Berpasangan (${String(data.pasangan).slice(0, 14)})` : 'Lajang';
    const saldoText = formatSaldo(data?.saldo || 0);

    const limitVal = Number(data?.Vidlimit || 0);
    const isUnlimited = isOwner || limitVal >= 999999;
    const limitText = isUnlimited ? '∞ Unlimited' : `${limitVal.toLocaleString('id-ID')} Limit`;

    const levelInfo = getLevelInfo(data?.xp || 0);
    const level = isOwner ? 'MAX' : levelInfo.level;
    const percent = isOwner ? 100 : levelInfo.percent;
    const rank = isOwner ? 'Owner' : levelInfo.rank;

    // Avoid Unicode crown emoji in SVG text (VPS fonts render it as [01F451] tofu box).
    const badgeLabel = isOwner ? 'Owner · MAX' : `${rank} · Lv. ${level}`;
    const badgeWidth = isOwner ? 156 : Math.max(160, badgeLabel.length * 10.2 + 38);
    const badgeFill = isOwner ? '#3B1904' : '#0F2A3F';
    const badgeStroke = isOwner ? '#F59E0B' : '#1E5F8A';
    const badgeTextColor = isOwner ? '#FCD34D' : '#38BDF8';

    const xpLabel = isOwner
        ? 'MAX XP (100%)'
        : `${levelInfo.xpInLevel} / ${levelInfo.maxXp} XP (${percent}%)`;

    const barWidth = 566;
    const fillWidth = isOwner ? barWidth : Math.max(percent > 0 ? 18 : 0, Math.round((barWidth * percent) / 100));

    const circularAvatar = await buildCircularAvatar(ppBuffer, avatarSize, name.charAt(0) || 'U');

    const ringStops = isOwner
        ? `<stop offset="0%" stop-color="#D97706"/><stop offset="42%" stop-color="#FEF08A"/><stop offset="72%" stop-color="#F59E0B"/><stop offset="100%" stop-color="#B45309"/>`
        : `<stop offset="0%" stop-color="#22D3EE"/><stop offset="50%" stop-color="#38BDF8"/><stop offset="100%" stop-color="#6366F1"/>`;

    const xpStops = isOwner
        ? `<stop offset="0%" stop-color="#D97706"/><stop offset="55%" stop-color="#F59E0B"/><stop offset="100%" stop-color="#FEF08A"/>`
        : `<stop offset="0%" stop-color="#22D3EE"/><stop offset="100%" stop-color="#6366F1"/>`;

    const footerHint = isOwner
        ? 'Owner Resmi Stevia · Status Akses Penuh'
        : 'Aktif chat, pakai command, !mancing & !lmclaim untuk naik XP';

    const statFill = isOwner ? '#0D1322' : '#141C2E';
    const statFillOpacity = isOwner ? '0.84' : '1';
    const statStroke = isOwner ? '#78511C' : '#243045';

    const headerY = isOwner ? 42 : 56;
    const footerY = isOwner ? 430 : 424;

    const ownerBadgeIcon = isOwner
        ? `<g transform="translate(313 171)">
                <path d="M1,11.5 L0,4 L4.5,7.2 L8,1.8 L11.5,7.2 L16,4 L15,11.5 Z" fill="#FCD34D" stroke="#92400E" stroke-width="0.7" stroke-linejoin="round"/>
                <rect x="1.5" y="11.5" width="13" height="2" rx="0.6" fill="#F59E0B"/>
                <circle cx="8" cy="1.5" r="1.2" fill="#FEF9C3"/>
           </g>`
        : '';

    const badgeTextX = isOwner
        ? 338 + (294 + badgeWidth - 348) / 2
        : 294 + badgeWidth / 2;

    const cardSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
        <defs>
            <clipPath id="cardClip">
                <rect width="${width}" height="${height}" rx="28"/>
            </clipPath>
            <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#0B1220"/>
                <stop offset="55%" stop-color="#0D1426"/>
                <stop offset="100%" stop-color="#13192E"/>
            </linearGradient>
            <linearGradient id="castleWall" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#0E121B"/>
                <stop offset="50%" stop-color="#141824"/>
                <stop offset="100%" stop-color="#0D0E16"/>
            </linearGradient>
            <linearGradient id="archDepth" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stop-color="#080B12"/>
                <stop offset="100%" stop-color="#121826"/>
            </linearGradient>
            <linearGradient id="throneAlcove" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stop-color="#1E1410"/>
                <stop offset="45%" stop-color="#111622"/>
                <stop offset="100%" stop-color="#090B12"/>
            </linearGradient>
            <linearGradient id="stainedWindow" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stop-color="#93C5FD" stop-opacity="0.34"/>
                <stop offset="45%" stop-color="#FDE68A" stop-opacity="0.22"/>
                <stop offset="100%" stop-color="#1E1B4B" stop-opacity="0.1"/>
            </linearGradient>
            <linearGradient id="moonGlass" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stop-color="#60A5FA" stop-opacity="0.5"/>
                <stop offset="100%" stop-color="#1E3A8A" stop-opacity="0.1"/>
            </linearGradient>
            <linearGradient id="bannerRed" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stop-color="#7F1D1D"/>
                <stop offset="60%" stop-color="#4C0519"/>
                <stop offset="100%" stop-color="#2D040D"/>
            </linearGradient>
            <linearGradient id="pillarGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stop-color="#0C1018"/>
                <stop offset="45%" stop-color="#252E3F"/>
                <stop offset="100%" stop-color="#0A0D14"/>
            </linearGradient>
            <radialGradient id="torchGlow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stop-color="#F59E0B" stop-opacity="0.38"/>
                <stop offset="45%" stop-color="#B45309" stop-opacity="0.14"/>
                <stop offset="100%" stop-color="#B45309" stop-opacity="0"/>
            </radialGradient>
            <radialGradient id="royalAura" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stop-color="#FDE68A" stop-opacity="0.26"/>
                <stop offset="55%" stop-color="#F59E0B" stop-opacity="0.09"/>
                <stop offset="100%" stop-color="#F59E0B" stop-opacity="0"/>
            </radialGradient>
            <radialGradient id="castleVignette" cx="46%" cy="42%" r="68%">
                <stop offset="0%" stop-color="#020617" stop-opacity="0.04"/>
                <stop offset="68%" stop-color="#020617" stop-opacity="0.24"/>
                <stop offset="100%" stop-color="#020617" stop-opacity="0.62"/>
            </radialGradient>
            <linearGradient id="borderGold" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#B45309"/>
                <stop offset="45%" stop-color="#FDE047"/>
                <stop offset="100%" stop-color="#78350F"/>
            </linearGradient>
            <linearGradient id="capeBackGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stop-color="#B91C1C"/>
                <stop offset="50%" stop-color="#88131B"/>
                <stop offset="100%" stop-color="#450A0A"/>
            </linearGradient>
            <linearGradient id="crownGold" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stop-color="#92400E"/>
                <stop offset="50%" stop-color="#FEF08A"/>
                <stop offset="100%" stop-color="#92400E"/>
            </linearGradient>
            <radialGradient id="glowLeft" cx="18%" cy="40%" r="45%">
                <stop offset="0%" stop-color="#06B6D4" stop-opacity="0.16"/>
                <stop offset="100%" stop-color="#06B6D4" stop-opacity="0"/>
            </radialGradient>
            <radialGradient id="glowRight" cx="85%" cy="20%" r="45%">
                <stop offset="0%" stop-color="#6366F1" stop-opacity="0.14"/>
                <stop offset="100%" stop-color="#6366F1" stop-opacity="0"/>
            </radialGradient>
            <linearGradient id="ringGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                ${ringStops}
            </linearGradient>
            <linearGradient id="xpGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                ${xpStops}
            </linearGradient>
        </defs>

        <!-- Card Background -->
        ${isOwner
            ? buildOwnerCastleBackground(width, height, avatarCx, avatarCy)
            : `<rect width="${width}" height="${height}" rx="28" fill="url(#bgGrad)"/>
               <rect width="${width}" height="${height}" rx="28" fill="url(#glowLeft)"/>
               <rect width="${width}" height="${height}" rx="28" fill="url(#glowRight)"/>
               <rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="27" fill="none" stroke="#1E293B" stroke-width="1.5"/>`
        }

        <!-- Top Header -->
        <text x="58" y="${headerY}" fill="${isOwner ? '#FDE68A' : '#94A3B8'}" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="14" font-weight="700" letter-spacing="2.8">${isOwner ? 'PROFIL OWNER' : 'PROFIL PENGGUNA'}</text>
        <text x="862" y="${headerY}" text-anchor="end" fill="${isOwner ? '#7DD3FC' : '#38BDF8'}" font-family="JetBrains Mono, monospace" font-size="14" font-weight="700" letter-spacing="1.4">STEVIA</text>

        <!-- Owner Royal Cape (behind lower avatar rim) -->
        ${isOwner ? buildRoyalCapeBack(avatarCx, avatarCy) : ''}

        <!-- Avatar Ring -->
        ${isOwner ? `<circle cx="${avatarCx}" cy="${avatarCy}" r="${ringRadius + 16}" fill="url(#royalAura)"/>` : ''}
        <circle cx="${avatarCx}" cy="${avatarCy}" r="${ringRadius}" fill="#0B1220" stroke="url(#ringGrad)" stroke-width="${isOwner ? 6 : 5}"/>

        <!-- User Name -->
        <text x="294" y="144" fill="#F8FAFC" font-family="Noto Sans, DejaVu Sans, Noto Color Emoji, sans-serif" font-size="44" font-weight="700">${escapeXml(name)}</text>

        <!-- Level / Owner Badge & Meta -->
        <rect x="294" y="162" width="${badgeWidth}" height="32" rx="16" fill="${badgeFill}" stroke="${badgeStroke}" stroke-width="1.3"/>
        ${ownerBadgeIcon}
        <text x="${badgeTextX}" y="183" text-anchor="middle" fill="${badgeTextColor}" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="14" font-weight="700">${escapeXml(badgeLabel)}</text>
        <text x="${294 + badgeWidth + 18}" y="183" fill="${isOwner ? '#CBD5E1' : '#94A3B8'}" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="16" font-weight="500">${escapeXml(umur)} · ${escapeXml(status)}</text>

        <!-- Stat Card 1: SALDO -->
        <rect x="294" y="224" width="272" height="86" rx="14" fill="${statFill}" fill-opacity="${statFillOpacity}" stroke="${statStroke}" stroke-width="1.2"/>
        ${isOwner ? `<line x1="308" y1="225" x2="552" y2="225" stroke="#FDE68A" stroke-opacity="0.22" stroke-width="1"/>` : ''}
        <text x="318" y="253" fill="${isOwner ? '#CBD5E1' : '#94A3B8'}" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="12" font-weight="700" letter-spacing="1.8">SALDO</text>
        <text x="318" y="289" fill="#F8FAFC" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="24" font-weight="700">${escapeXml(saldoText)}</text>

        <!-- Stat Card 2: LIMIT MEDIA -->
        <rect x="588" y="224" width="272" height="86" rx="14" fill="${statFill}" fill-opacity="${statFillOpacity}" stroke="${statStroke}" stroke-width="1.2"/>
        ${isOwner ? `<line x1="602" y1="225" x2="846" y2="225" stroke="#FDE68A" stroke-opacity="0.22" stroke-width="1"/>` : ''}
        <text x="612" y="253" fill="${isOwner ? '#CBD5E1' : '#94A3B8'}" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="12" font-weight="700" letter-spacing="1.8">LIMIT MEDIA</text>
        <text x="612" y="289" fill="${isOwner ? '#FCD34D' : '#34D399'}" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="24" font-weight="700">${escapeXml(limitText)}</text>

        <!-- XP Progress Section -->
        <text x="294" y="358" fill="${isOwner ? '#CBD5E1' : '#94A3B8'}" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="12" font-weight="700" letter-spacing="1.8">PROGRESS XP</text>
        <text x="860" y="358" text-anchor="end" fill="${isOwner ? '#FCD34D' : '#CBD5E1'}" font-family="JetBrains Mono, monospace" font-size="13" font-weight="700">${escapeXml(xpLabel)}</text>

        <!-- Progress Track & Fill -->
        <rect x="294" y="372" width="${barWidth}" height="12" rx="6" fill="#1E293B" fill-opacity="${isOwner ? '0.88' : '1'}"/>
        ${fillWidth > 0 ? `<rect x="294" y="372" width="${fillWidth}" height="12" rx="6" fill="url(#xpGrad)"/>` : ''}

        <!-- Footer Hint -->
        <text x="58" y="${footerY}" fill="${isOwner ? '#CBD5E1' : '#64748B'}" fill-opacity="${isOwner ? '0.78' : '1'}" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="14" font-weight="500">${escapeXml(footerHint)}</text>
    </svg>`;

    const layers = [
        {
            input: circularAvatar,
            left: Math.round(avatarCx - avatarSize / 2),
            top: Math.round(avatarCy - avatarSize / 2),
        }
    ];

    if (isOwner) {
        layers.push({
            input: Buffer.from(buildRoyalOverlaySvg(width, height, avatarCx, avatarCy, avatarRadius)),
            left: 0,
            top: 0,
        });
    }

    return await sharp(Buffer.from(cardSvg))
        .composite(layers)
        .png()
        .toBuffer();
}

function renderSparkleStar(cx, cy, size, fill, opacity = 0.7) {
    const inner = size * 0.28;
    const d = [
        `M${cx},${cy - size}`,
        `Q${cx + inner},${cy - inner} ${cx + size},${cy}`,
        `Q${cx + inner},${cy + inner} ${cx},${cy + size}`,
        `Q${cx - inner},${cy + inner} ${cx - size},${cy}`,
        `Q${cx - inner},${cy - inner} ${cx},${cy - size}`,
        'Z'
    ].join(' ');
    return `<path d="${d}" fill="${fill}" fill-opacity="${opacity}"/>`;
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
    const avatarSize = 182;
    const avatarCx = 166;
    const avatarCy = 210;

    const safeUser = String(userName || 'Member')
        .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]+/gu, '')
        .trim()
        .slice(0, 22) || 'Member';
    const safeGroup = String(groupName || 'Grup WhatsApp')
        .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]+/gu, '')
        .trim()
        .slice(0, 32) || 'Grup WhatsApp';

    const wibDate = new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta',
        day: '2-digit',
        month: 'short',
        year: 'numeric'
    }).format(new Date());

    // Palette: rose-quartz velvet (welcome) vs quiet dusk-lavender (goodbye)
    const bgStart = isJoin ? '#17101E' : '#11121C';
    const bgMid = isJoin ? '#23152A' : '#1A1624';
    const bgEnd = isJoin ? '#161626' : '#15121D';
    const accentStart = isJoin ? '#F472B6' : '#A78BFA';
    const accentEnd = isJoin ? '#FBBF24' : '#FDA4AF';
    const glowColor = isJoin ? '#EC4899' : '#8B5CF6';
    const glowSecondary = isJoin ? '#FDE68A' : '#F472B6';
    const borderStart = isJoin ? '#F9A8D4' : '#C4B5FD';
    const borderEnd = isJoin ? '#FDE68A' : '#94A3B8';
    const nameColor = isJoin ? '#FBCFE8' : '#DDD6FE';
    const eyebrowColor = isJoin ? '#F9A8D4' : '#C4B5FD';
    const avatarFallbackBg = isJoin ? '#3B1F3A' : '#252038';

    const eyebrowText = isJoin ? 'WELCOME MEMBER' : 'GOODBYE MEMBER';
    const headingText = isJoin ? 'Selamat Datang' : 'Sampai Jumpa';
    const subLine = isJoin
        ? `Bergabung di ${safeGroup}`
        : `Berpisah dari ${safeGroup}`;
    const footerLine = isJoin
        ? `Member ke-${memberCount || 0}  ·  ${wibDate}`
        : `Tersisa ${memberCount || 0} member  ·  ${wibDate}`;

    const alphaMatch = safeUser.match(/[a-zA-Z]/);
    const initial = (alphaMatch ? alphaMatch[0] : (safeUser.replace(/[^a-zA-Z0-9]/g, '').charAt(0) || 'M')).toUpperCase();
    const circularAvatar = await buildCircularAvatar(
        ppBuffer,
        avatarSize,
        initial,
        avatarFallbackBg
    );

    const sparkles = isJoin
        ? [
            renderSparkleStar(838, 76, 11, '#FDE68A', 0.85),
            renderSparkleStar(806, 102, 5.5, '#FBCFE8', 0.7),
            renderSparkleStar(862, 118, 4.5, '#F9A8D4', 0.55),
            renderSparkleStar(258, 92, 6.5, '#FDE68A', 0.75),
            renderSparkleStar(72, 318, 6, '#FBCFE8', 0.65),
            renderSparkleStar(618, 68, 4, '#FDE68A', 0.55)
        ].join('')
        : [
            renderSparkleStar(838, 82, 9.5, '#DDD6FE', 0.65),
            renderSparkleStar(808, 108, 4.5, '#FDA4AF', 0.5),
            renderSparkleStar(254, 96, 5.5, '#C4B5FD', 0.55),
            renderSparkleStar(76, 314, 5, '#FDA4AF', 0.45)
        ].join('');

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
        <defs>
            <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="${bgStart}"/>
                <stop offset="55%" stop-color="${bgMid}"/>
                <stop offset="100%" stop-color="${bgEnd}"/>
            </linearGradient>
            <radialGradient id="glowLeft" cx="18%" cy="50%" r="48%">
                <stop offset="0%" stop-color="${glowColor}" stop-opacity="0.28"/>
                <stop offset="65%" stop-color="${glowColor}" stop-opacity="0.06"/>
                <stop offset="100%" stop-color="${glowColor}" stop-opacity="0"/>
            </radialGradient>
            <radialGradient id="glowRight" cx="88%" cy="18%" r="42%">
                <stop offset="0%" stop-color="${glowSecondary}" stop-opacity="0.16"/>
                <stop offset="100%" stop-color="${glowSecondary}" stop-opacity="0"/>
            </radialGradient>
            <linearGradient id="ring" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="${accentStart}"/>
                <stop offset="100%" stop-color="${accentEnd}"/>
            </linearGradient>
            <linearGradient id="frameGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="${borderStart}" stop-opacity="0.45"/>
                <stop offset="50%" stop-color="${borderEnd}" stop-opacity="0.16"/>
                <stop offset="100%" stop-color="${borderStart}" stop-opacity="0.32"/>
            </linearGradient>
            <linearGradient id="dividerGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stop-color="${accentStart}" stop-opacity="0.65"/>
                <stop offset="50%" stop-color="${borderEnd}" stop-opacity="0.28"/>
                <stop offset="100%" stop-color="${borderEnd}" stop-opacity="0"/>
            </linearGradient>
            <clipPath id="cardClip">
                <rect width="${width}" height="${height}" rx="28"/>
            </clipPath>
        </defs>

        <!-- Velvet Background & Soft Dual Glow -->
        <rect width="${width}" height="${height}" rx="28" fill="url(#bg)"/>
        <rect width="${width}" height="${height}" rx="28" fill="url(#glowLeft)"/>
        <rect width="${width}" height="${height}" rx="28" fill="url(#glowRight)"/>

        <!-- Subtle Botanical / Ribbon Arcs -->
        <g clip-path="url(#cardClip)">
            <circle cx="${avatarCx}" cy="${avatarCy}" r="142" fill="none" stroke="${borderStart}" stroke-opacity="0.1" stroke-width="1"/>
            <circle cx="${avatarCx}" cy="${avatarCy}" r="176" fill="none" stroke="${accentEnd}" stroke-opacity="0.06" stroke-width="1"/>
            <path d="M740,420 Q800,300 920,270" fill="none" stroke="${borderStart}" stroke-opacity="0.14" stroke-width="1.2"/>
            <path d="M780,420 Q830,330 920,308" fill="none" stroke="${accentEnd}" stroke-opacity="0.1" stroke-width="1"/>
            <circle cx="848" cy="368" r="110" fill="none" stroke="${borderStart}" stroke-opacity="0.06" stroke-width="1"/>
            ${sparkles}
        </g>

        <!-- Double-Hairline Elegant Frame -->
        <rect x="1.5" y="1.5" width="${width - 3}" height="${height - 3}" rx="26.5" fill="none" stroke="url(#frameGrad)" stroke-width="1.8"/>
        <rect x="14" y="14" width="${width - 28}" height="${height - 28}" rx="18" fill="none" stroke="${borderStart}" stroke-opacity="0.12" stroke-width="1"/>

        <!-- Avatar Halo Ring -->
        <circle cx="${avatarCx}" cy="${avatarCy}" r="106" fill="none" stroke="${accentStart}" stroke-opacity="0.18" stroke-width="1.5"/>
        <circle cx="${avatarCx}" cy="${avatarCy}" r="97" fill="${bgStart}" stroke="url(#ring)" stroke-width="4.5"/>

        <!-- Vertical Editorial Accent Bar -->
        <rect x="312" y="92" width="4" height="176" rx="2" fill="url(#ring)"/>

        <!-- Minimalist Eyebrow (no heavy pill) -->
        <text x="336" y="110" fill="${eyebrowColor}" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="13" font-weight="700" letter-spacing="3.2">${eyebrowText}</text>

        <!-- Heading & Member Name -->
        <text x="336" y="168" fill="#FDF4F8" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="44" font-weight="800" letter-spacing="-0.4">${headingText}</text>
        <text x="336" y="216" fill="${nameColor}" font-family="Noto Sans, DejaVu Sans, Noto Color Emoji, sans-serif" font-size="30" font-weight="700">${escapeXml(safeUser)}</text>

        <!-- Group Name -->
        <text x="336" y="260" fill="#CBD5E1" fill-opacity="0.92" font-family="Noto Sans, DejaVu Sans, Noto Color Emoji, sans-serif" font-size="20" font-weight="500">${escapeXml(subLine)}</text>

        <!-- Hairline Gradient Divider -->
        <rect x="312" y="303" width="550" height="1.5" rx="0.75" fill="url(#dividerGrad)"/>

        <!-- Footer Metadata -->
        <text x="312" y="340" fill="#CBD5E1" fill-opacity="0.78" font-family="JetBrains Mono, DejaVu Sans Mono, monospace" font-size="15" font-weight="500">${escapeXml(footerLine)}</text>
        <text x="862" y="340" text-anchor="end" fill="${eyebrowColor}" fill-opacity="0.72" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="13" font-weight="700" letter-spacing="3">STEVIA</text>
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


