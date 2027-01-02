import sharp from 'sharp';
import { isUserRegistered } from '../moduls/user.js';
import { isOwner } from '../commands/user.js';

const CARD_W = 960;

const CATEGORY_META = Object.freeze({
    saldo: {
        id: 'saldo',
        title: 'TOP SALDO',
        subtitle: 'Peringkat member terkaya berdasarkan Saldo',
        accent: '#F59E0B',
        accentSoft: '#FDE68A',
        glow: '#D97706',
        unitLabel: 'SALDO'
    },
    xp: {
        id: 'xp',
        title: 'TOP LEVEL & XP',
        subtitle: 'Member paling aktif & berpengalaman',
        accent: '#38BDF8',
        accentSoft: '#BAE6FD',
        glow: '#0284C7',
        unitLabel: 'LEVEL / XP'
    },
    streak: {
        id: 'streak',
        title: 'TOP DAILY STREAK',
        subtitle: 'Konsistensi klaim !daily beruntun',
        accent: '#FB7185',
        accentSoft: '#FECDD3',
        glow: '#E11D48',
        unitLabel: 'STREAK'
    },
    ikan: {
        id: 'ikan',
        title: 'TOP PEMANCING',
        subtitle: 'Rekor tangkapan ikan terberat (kg)',
        accent: '#2DD4BF',
        accentSoft: '#99F6E4',
        glow: '#0D9488',
        unitLabel: 'REKOR BERAT'
    },
    pasangan: {
        id: 'pasangan',
        title: 'TOP PASANGAN',
        subtitle: 'Pasangan paling awet & level kemesraan tertinggi',
        accent: '#F472B6',
        accentSoft: '#FBCFE8',
        glow: '#DB2777',
        unitLabel: 'HARI / CINTA'
    }
});

export function normalizeLeaderboardCategory(raw = '') {
    const k = String(raw || '').trim().toLowerCase();
    if (!k || ['saldo', 'uang', 'koin', 'kaya', 'money', 'balance'].includes(k)) return 'saldo';
    if (['xp', 'exp', 'level', 'lv', 'aktif'].includes(k)) return 'xp';
    if (['streak', 'daily', 'absen', 'rajin'].includes(k)) return 'streak';
    if (['ikan', 'mancing', 'fish', 'pancing', 'berat'].includes(k)) return 'ikan';
    if (['pasangan', 'couple', 'cinta', 'jadian', 'love', 'bucin'].includes(k)) return 'pasangan';
    return 'saldo';
}

function escapeXml(str = '') {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function truncateText(str = '', maxLen = 24) {
    const clean = String(str ?? '')
        .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!clean) return 'Member';
    return clean.length > maxLen ? `${clean.slice(0, maxLen - 1).trim()}…` : clean;
}

function cleanDigits(raw = '') {
    return String(raw || '').replace(/:.*/g, '').replace(/\D/g, '');
}

function calcDaysSince(isoOrDate) {
    if (!isoOrDate) return 0;
    const ts = Date.parse(isoOrDate);
    if (!Number.isFinite(ts)) {
        const parts = String(isoOrDate).split(/[\/\-]/).map(Number);
        if (parts.length === 3 && parts[0] <= 31 && parts[1] <= 12 && parts[2] >= 2000) {
            const parsed = new Date(parts[2], parts[1] - 1, parts[0]).getTime();
            if (Number.isFinite(parsed)) return Math.max(0, Math.floor((Date.now() - parsed) / 86400000));
        }
        return 0;
    }
    return Math.max(0, Math.floor((Date.now() - ts) / 86400000));
}

function formatRpCompact(val = 0) {
    return `Rp ${Math.max(0, Math.floor(Number(val) || 0)).toLocaleString('id-ID')}`;
}

export function buildLeaderboardRows(userDB = {}, category = 'saldo', { viewerKey = '', limit = 10 } = {}) {
    const cat = normalizeLeaderboardCategory(category);
    const meta = CATEGORY_META[cat];
    const entries = [];

    if (cat === 'pasangan') {
        const seenPairs = new Set();
        for (const [key, user] of Object.entries(userDB || {})) {
            if (!isUserRegistered(user)) continue;
            const partnerRaw = cleanDigits(user.pasangan || '');
            if (!partnerRaw) continue;
            const selfDigits = cleanDigits(key);
            const pairId = [selfDigits, partnerRaw].sort().join('_');
            if (!pairId || seenPairs.has(pairId)) continue;
            seenPairs.add(pairId);

            // Find partner record
            let partnerKey = userDB[partnerRaw] ? partnerRaw : '';
            if (!partnerKey) {
                partnerKey = Object.keys(userDB).find((k) => {
                    const u = userDB[k];
                    if (!u || typeof u !== 'object') return false;
                    return cleanDigits(k) === partnerRaw || (Array.isArray(u.ids) && u.ids.some((id) => cleanDigits(id) === partnerRaw));
                }) || '';
            }
            const partner = partnerKey ? userDB[partnerKey] : null;
            const days = calcDaysSince(user.tanggalJadianIso || user.tanggalJadian || partner?.tanggalJadianIso || partner?.tanggalJadian);
            const lovePoints = Math.max(Number(user.lovePoints) || 0, Number(partner?.lovePoints) || 0);
            const loveLevel = Math.max(1, Math.floor(lovePoints / 100) + 1);
            const name1 = truncateText(user.name || user.pushName || key, 14);
            const name2 = truncateText(partner?.name || partner?.pushName || `+${partnerRaw.slice(-4)}`, 14);

            entries.push({
                key,
                partnerKey,
                isViewer: key === viewerKey || partnerKey === viewerKey,
                score: days * 10000 + lovePoints,
                name: `${name1} & ${name2}`,
                sub: `Jadian ${user.tanggalJadian || partner?.tanggalJadian || '-'}`,
                valueText: `${days} hari`,
                badgeText: `Lv.${loveLevel} (${lovePoints} pts)`
            });
        }
    } else {
        for (const [key, user] of Object.entries(userDB || {})) {
            if (!isUserRegistered(user)) continue;
            if (isOwner(key)) continue;

            const displayName = truncateText(user.name || user.pushName || key, 24);
            const xp = Math.max(0, Number(user.xp) || 0);
            const level = Math.floor(xp / 50) + 1;
            const saldo = Math.max(0, Number(user.saldo) || 0);
            const streak = Math.max(0, Number(user.dailyStreak) || 0);
            const bestKg = Number(user.fishStats?.bestWeightKg) || 0;
            const totalCaught = Math.max(0, Number(user.fishStats?.totalCaught) || 0);

            if (cat === 'saldo') {
                entries.push({
                    key,
                    isViewer: key === viewerKey,
                    score: saldo,
                    name: displayName,
                    sub: `Lv. ${level} · ${xp.toLocaleString('id-ID')} XP`,
                    valueText: formatRpCompact(saldo),
                    badgeText: `Lv.${level}`
                });
            } else if (cat === 'xp') {
                entries.push({
                    key,
                    isViewer: key === viewerKey,
                    score: xp,
                    name: displayName,
                    sub: `${formatRpCompact(saldo)}`,
                    valueText: `Lv. ${level}`,
                    badgeText: `${xp.toLocaleString('id-ID')} XP`
                });
            } else if (cat === 'streak') {
                if (streak <= 0) continue;
                entries.push({
                    key,
                    isViewer: key === viewerKey,
                    score: streak * 100000 + xp,
                    name: displayName,
                    sub: `Klaim terakhir: ${user.lastDailyDate || '-'}`,
                    valueText: `${streak} hari`,
                    badgeText: `🔥 Streak`
                });
            } else if (cat === 'ikan') {
                if (bestKg <= 0 && totalCaught <= 0) continue;
                entries.push({
                    key,
                    isViewer: key === viewerKey,
                    score: bestKg * 1000 + totalCaught,
                    name: displayName,
                    sub: `Total tangkapan: ${totalCaught} ikan`,
                    valueText: `${bestKg.toFixed(1)} kg`,
                    badgeText: `${totalCaught} ikan`
                });
            }
        }
    }

    entries.sort((a, b) => b.score - a.score);
    const viewerIndex = viewerKey ? entries.findIndex((e) => e.isViewer) : -1;
    const rows = entries.slice(0, limit).map((item, idx) => ({ ...item, rank: idx + 1 }));

    return {
        category: cat,
        meta,
        rows,
        totalEntries: entries.length,
        viewerRank: viewerIndex >= 0 ? viewerIndex + 1 : null,
        viewerEntry: viewerIndex >= 0 ? { ...entries[viewerIndex], rank: viewerIndex + 1 } : null
    };
}

function rankBadgeColors(rank) {
    if (rank === 1) return { bg: '#F59E0B', text: '#1C1003', border: '#FDE68A' };
    if (rank === 2) return { bg: '#CBD5E1', text: '#0F172A', border: '#F1F5F9' };
    if (rank === 3) return { bg: '#D97706', text: '#FFF7ED', border: '#FDBA74' };
    return { bg: '#1E293B', text: '#94A3B8', border: '#334155' };
}

export async function generateLeaderboardCard({
    leaderboard,
    botName = 'Stevia'
}) {
    const { meta, rows, totalEntries, viewerRank, viewerEntry } = leaderboard;
    const fontFamily = 'Noto Sans, Segoe UI, Arial, sans-serif';
    const safeBot = escapeXml(truncateText(botName, 18));

    const headerH = 128;
    const rowH = 66;
    const gapY = 8;
    const emptyStateH = 140;
    const listCount = rows.length;
    const listH = listCount > 0 ? listCount * rowH + Math.max(0, listCount - 1) * gapY : emptyStateH;
    const hasViewerFooter = Boolean(viewerEntry && viewerRank > rows.length);
    const footerH = hasViewerFooter ? 106 : 64;
    const cardH = headerH + listH + footerH;

    const maxScore = rows.length > 0 ? Math.max(1, rows[0].score) : 1;

    const rowsSvg = listCount > 0
        ? rows.map((row, idx) => {
            const y = headerH + idx * (rowH + gapY);
            const badge = rankBadgeColors(row.rank);
            const pct = Math.max(0.06, Math.min(1, row.score / maxScore));
            const barMaxW = 460;
            const barW = Math.round(barMaxW * pct);
            const rowFill = row.isViewer ? '#1F2937' : '#111827';
            const rowStroke = row.isViewer ? meta.accent : (row.rank <= 3 ? badge.border : '#1F2937');
            const strokeOp = row.isViewer ? 0.9 : (row.rank <= 3 ? 0.52 : 0.8);

            return `
                <g transform="translate(44 ${y})">
                    <rect x="0" y="0" width="872" height="${rowH}" rx="14" ry="14" fill="${rowFill}" fill-opacity="0.9" stroke="${rowStroke}" stroke-opacity="${strokeOp}" stroke-width="${row.isViewer ? 1.8 : 1.1}"/>
                    <rect x="14" y="15" width="38" height="36" rx="10" ry="10" fill="${badge.bg}" stroke="${badge.border}" stroke-width="1"/>
                    <text x="33" y="39" text-anchor="middle" font-family="${fontFamily}" font-size="16" font-weight="800" fill="${badge.text}">${row.rank}</text>

                    <text x="68" y="29" font-family="${fontFamily}" font-size="17" font-weight="700" fill="#F8FAFC">${escapeXml(row.name)}${row.isViewer ? ' (Kamu)' : ''}</text>
                    <text x="68" y="48" font-family="${fontFamily}" font-size="12" fill="#94A3B8">${escapeXml(row.sub)}</text>

                    <rect x="348" y="46" width="${barMaxW}" height="6" rx="3" fill="#1E293B"/>
                    <rect x="348" y="46" width="${Math.min(barMaxW, Math.max(8, barW))}" height="6" rx="3" fill="${row.rank === 1 ? badge.bg : meta.accent}" fill-opacity="0.85"/>

                    <text x="852" y="29" text-anchor="end" font-family="${fontFamily}" font-size="17" font-weight="800" fill="${row.rank <= 3 ? meta.accentSoft : '#F1F5F9'}">${escapeXml(row.valueText)}</text>
                    <text x="852" y="47" text-anchor="end" font-family="${fontFamily}" font-size="11.5" font-weight="600" fill="#94A3B8">${escapeXml(row.badgeText)}</text>
                </g>
            `;
        }).join('\n')
        : `
            <g transform="translate(44 ${headerH})">
                <rect x="0" y="0" width="872" height="${emptyStateH - 12}" rx="16" fill="#111827" stroke="#1F2937" stroke-width="1.2"/>
                <text x="436" y="56" text-anchor="middle" font-family="${fontFamily}" font-size="20" font-weight="700" fill="#E2E8F0">Belum ada data peringkat</text>
                <text x="436" y="86" text-anchor="middle" font-family="${fontFamily}" font-size="13.5" fill="#94A3B8">Jadilah yang pertama masuk papan peringkat kategori ini!</text>
            </g>
        `;

    const viewerY = headerH + listH + 14;
    const viewerSvg = hasViewerFooter
        ? `
            <g transform="translate(44 ${viewerY})">
                <rect x="0" y="0" width="872" height="44" rx="12" fill="${meta.accent}" fill-opacity="0.14" stroke="${meta.accent}" stroke-opacity="0.55" stroke-width="1.2"/>
                <text x="20" y="27" font-family="${fontFamily}" font-size="14" font-weight="700" fill="${meta.accentSoft}">Posisi Kamu: #${viewerRank} dari ${totalEntries} · ${escapeXml(viewerEntry.name)}</text>
                <text x="852" y="27" text-anchor="end" font-family="${fontFamily}" font-size="14" font-weight="800" fill="#FFFFFF">${escapeXml(viewerEntry.valueText)}</text>
            </g>
        `
        : '';

    const footerTextY = cardH - 22;

    const svg = `
    <svg width="${CARD_W}" height="${cardH}" viewBox="0 0 ${CARD_W} ${cardH}" xmlns="http://www.w3.org/2000/svg">
        <defs>
            <linearGradient id="lbBg" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#0B1120"/>
                <stop offset="55%" stop-color="#0F172A"/>
                <stop offset="100%" stop-color="#111827"/>
            </linearGradient>
            <radialGradient id="lbGlow" cx="18%" cy="0%" r="48%">
                <stop offset="0%" stop-color="${meta.glow}" stop-opacity="0.28"/>
                <stop offset="100%" stop-color="#0B1120" stop-opacity="0"/>
            </radialGradient>
            <radialGradient id="lbGlow2" cx="92%" cy="100%" r="42%">
                <stop offset="0%" stop-color="${meta.accent}" stop-opacity="0.16"/>
                <stop offset="100%" stop-color="#0B1120" stop-opacity="0"/>
            </radialGradient>
            <clipPath id="lbClip">
                <rect x="0" y="0" width="${CARD_W}" height="${cardH}" rx="26" ry="26"/>
            </clipPath>
        </defs>

        <g clip-path="url(#lbClip)">
            <rect width="${CARD_W}" height="${cardH}" fill="url(#lbBg)"/>
            <rect width="${CARD_W}" height="${cardH}" fill="url(#lbGlow)"/>
            <rect width="${CARD_W}" height="${cardH}" fill="url(#lbGlow2)"/>
            <rect x="10" y="10" width="${CARD_W - 20}" height="${cardH - 20}" rx="20" ry="20" fill="none" stroke="${meta.accent}" stroke-opacity="0.28" stroke-width="1.4"/>

            <text x="46" y="48" font-family="${fontFamily}" font-size="12" font-weight="700" letter-spacing="2.6" fill="${meta.accentSoft}">PAPAN PERINGKAT · ${safeBot.toUpperCase()}</text>
            <text x="46" y="84" font-family="${fontFamily}" font-size="32" font-weight="800" fill="#F8FAFC">${escapeXml(meta.title)}</text>
            <text x="46" y="108" font-family="${fontFamily}" font-size="13.5" fill="#94A3B8">${escapeXml(meta.subtitle)} · ${totalEntries} peserta</text>

            <text x="914" y="108" text-anchor="end" font-family="${fontFamily}" font-size="11.5" font-weight="700" letter-spacing="1.6" fill="${meta.accent}">${escapeXml(meta.unitLabel)}</text>

            ${rowsSvg}
            ${viewerSvg}

            <text x="${CARD_W / 2}" y="${footerTextY}" text-anchor="middle" font-family="${fontFamily}" font-size="12" fill="#64748B">Kategori lain: !top saldo · !top xp · !top streak · !top ikan · !top pasangan</text>
        </g>
    </svg>
    `;

    return await sharp(Buffer.from(svg)).png({ compressionLevel: 8 }).toBuffer();
}
