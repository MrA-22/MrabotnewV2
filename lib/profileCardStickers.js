export const STICKER_CATEGORIES = [
    { id: 'all', label: 'Semua' },
    { id: 'cute', label: 'Lucu & Feminin' },
    { id: 'cool', label: 'Keren' }
];

// Each sticker uses a centered 100x100 viewBox (-50 -50 100 100).
// The token __C__ is replaced with a validated hex color at render time.
export const STICKER_CATALOG = [
    // ==================== LUCU & FEMINIM (14) ====================
    {
        id: 'bow_ribbon',
        label: 'Pita Coquette',
        category: 'cute',
        defaultColor: '#F472B6',
        defaultSize: 78,
        hint: 'canvas',
        svg: `
            <path d="M-2,2 C-14,18 -26,34 -34,42 L-22,40 L-16,46 C-10,32 -5,16 0,6 Z" fill="__C__" opacity="0.88"/>
            <path d="M2,2 C14,18 26,34 34,42 L22,40 L16,46 C10,32 5,16 0,6 Z" fill="__C__" opacity="0.88"/>
            <path d="M-4,-2 C-18,-28 -44,-24 -44,-2 C-44,18 -18,22 -4,4 Z" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.45" stroke-width="2"/>
            <path d="M4,-2 C18,-28 44,-24 44,-2 C44,18 18,22 4,4 Z" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.45" stroke-width="2"/>
            <path d="M-12,0 C-22,-10 -34,-8 -32,0 C-30,6 -18,6 -12,2 Z" fill="#000000" fill-opacity="0.16"/>
            <path d="M12,0 C22,-10 34,-8 32,0 C30,6 18,6 12,2 Z" fill="#000000" fill-opacity="0.16"/>
            <ellipse cx="0" cy="0" rx="10" ry="9" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.7" stroke-width="2"/>
            <ellipse cx="-3" cy="-3" rx="3" ry="2" fill="#FFFFFF" fill-opacity="0.55"/>
        `
    },
    {
        id: 'sakura_flower',
        label: 'Bunga Sakura',
        category: 'cute',
        defaultColor: '#F9A8D4',
        defaultSize: 64,
        hint: 'canvas',
        svg: `
            <g fill="__C__" stroke="#FFFFFF" stroke-opacity="0.45" stroke-width="1.3">
                <path d="M0,-6 C-12,-20 -18,-36 -7,-44 L0,-36 L7,-44 C18,-36 12,-20 0,-6 Z"/>
                <path d="M0,-6 C-12,-20 -18,-36 -7,-44 L0,-36 L7,-44 C18,-36 12,-20 0,-6 Z" transform="rotate(72)"/>
                <path d="M0,-6 C-12,-20 -18,-36 -7,-44 L0,-36 L7,-44 C18,-36 12,-20 0,-6 Z" transform="rotate(144)"/>
                <path d="M0,-6 C-12,-20 -18,-36 -7,-44 L0,-36 L7,-44 C18,-36 12,-20 0,-6 Z" transform="rotate(216)"/>
                <path d="M0,-6 C-12,-20 -18,-36 -7,-44 L0,-36 L7,-44 C18,-36 12,-20 0,-6 Z" transform="rotate(288)"/>
            </g>
            <circle cx="0" cy="0" r="10" fill="#FDE68A" fill-opacity="0.9"/>
            <g stroke="#9D174D" stroke-width="1.4" stroke-opacity="0.65">
                <line x1="0" y1="0" x2="0" y2="-15"/><line x1="0" y1="0" x2="14" y2="-5"/>
                <line x1="0" y1="0" x2="9" y2="12"/><line x1="0" y1="0" x2="-9" y2="12"/><line x1="0" y1="0" x2="-14" y2="-5"/>
            </g>
            <g fill="#FEF08A">
                <circle cx="0" cy="-16" r="2.2"/><circle cx="15" cy="-5" r="2.2"/>
                <circle cx="9.5" cy="13" r="2.2"/><circle cx="-9.5" cy="13" r="2.2"/><circle cx="-15" cy="-5" r="2.2"/>
            </g>
        `
    },
    {
        id: 'cat_ears',
        label: 'Telinga Kucing',
        category: 'cute',
        defaultColor: '#F472B6',
        defaultSize: 138,
        hint: 'avatar-top',
        svg: `
            <path d="M-44,18 L-34,-34 Q-32,-42 -24,-36 L-6,-6 Z" fill="#1F2937" stroke="#FFFFFF" stroke-opacity="0.7" stroke-width="2.5" stroke-linejoin="round"/>
            <path d="M-36,12 L-29,-24 L-12,-4 Z" fill="__C__"/>
            <path d="M44,18 L34,-34 Q32,-42 24,-36 L6,-6 Z" fill="#1F2937" stroke="#FFFFFF" stroke-opacity="0.7" stroke-width="2.5" stroke-linejoin="round"/>
            <path d="M36,12 L29,-24 L12,-4 Z" fill="__C__"/>
            <path d="M-12,-2 C-6,-8 6,-8 12,-2" fill="none" stroke="__C__" stroke-width="2" stroke-opacity="0.5"/>
        `
    },
    {
        id: 'heart_sparkle',
        label: 'Hati Berkilau',
        category: 'cute',
        defaultColor: '#FB7185',
        defaultSize: 64,
        hint: 'canvas',
        svg: `
            <path d="M0,38 C-4,34 -38,14 -38,-12 C-38,-30 -20,-40 -6,-28 C-2,-24 0,-20 0,-18 C0,-20 2,-24 6,-28 C20,-40 38,-30 38,-12 C38,14 4,34 0,38 Z" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.65" stroke-width="2"/>
            <path d="M-24,-14 C-24,-22 -16,-26 -10,-22" fill="none" stroke="#FFFFFF" stroke-width="4.5" stroke-linecap="round" stroke-opacity="0.65"/>
            <path d="M28,-28 L30,-21 L37,-19 L30,-17 L28,-10 L26,-17 L19,-19 L26,-21 Z" fill="#FEF08A"/>
            <path d="M-30,18 L-29,22 L-25,23 L-29,24 L-30,28 L-31,24 L-35,23 L-31,22 Z" fill="#FFFFFF" fill-opacity="0.9"/>
        `
    },
    {
        id: 'butterfly',
        label: 'Kupu-kupu',
        category: 'cute',
        defaultColor: '#C084FC',
        defaultSize: 78,
        hint: 'canvas',
        svg: `
            <path d="M-2,-4 C-16,-36 -48,-38 -44,-6 C-42,10 -18,12 -2,4 Z" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.65" stroke-width="1.8"/>
            <path d="M2,-4 C16,-36 48,-38 44,-6 C42,10 18,12 2,4 Z" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.65" stroke-width="1.8"/>
            <path d="M-2,6 C-26,6 -40,26 -24,38 C-14,44 -4,30 -2,12 Z" fill="__C__" fill-opacity="0.86" stroke="#FFFFFF" stroke-opacity="0.5" stroke-width="1.6"/>
            <path d="M2,6 C26,6 40,26 24,38 C14,44 4,30 2,12 Z" fill="__C__" fill-opacity="0.86" stroke="#FFFFFF" stroke-opacity="0.5" stroke-width="1.6"/>
            <circle cx="-24" cy="-12" r="7" fill="#FFFFFF" fill-opacity="0.35"/>
            <circle cx="24" cy="-12" r="7" fill="#FFFFFF" fill-opacity="0.35"/>
            <circle cx="-18" cy="24" r="4" fill="#FEF08A" fill-opacity="0.65"/>
            <circle cx="18" cy="24" r="4" fill="#FEF08A" fill-opacity="0.65"/>
            <path d="M-2,-12 Q-8,-28 -16,-34 M2,-12 Q8,-28 16,-34" fill="none" stroke="#FFFFFF" stroke-opacity="0.85" stroke-width="2" stroke-linecap="round"/>
            <ellipse cx="0" cy="4" rx="4.2" ry="22" fill="#1F2937" stroke="#FFFFFF" stroke-opacity="0.5" stroke-width="1"/>
        `
    },
    {
        id: 'halo_angel',
        label: 'Halo Malaikat',
        category: 'cute',
        defaultColor: '#FEF08A',
        defaultSize: 118,
        hint: 'avatar-top',
        svg: `
            <ellipse cx="0" cy="0" rx="42" ry="12" fill="none" stroke="__C__" stroke-width="12" stroke-opacity="0.22"/>
            <ellipse cx="0" cy="0" rx="42" ry="12" fill="none" stroke="__C__" stroke-width="6.5"/>
            <ellipse cx="0" cy="0" rx="42" ry="12" fill="none" stroke="#FFFFFF" stroke-width="2" stroke-opacity="0.75"/>
            <path d="M-30,-11 L-28,-6 L-23,-4 L-28,-2 L-30,3 L-32,-2 L-37,-4 L-32,-6 Z" fill="#FFFFFF"/>
            <path d="M32,4 L33,8 L37,9 L33,10 L32,14 L31,10 L27,9 L31,8 Z" fill="#FFFFFF"/>
        `
    },
    {
        id: 'strawberry',
        label: 'Stroberi Manis',
        category: 'cute',
        defaultColor: '#F43F5E',
        defaultSize: 60,
        hint: 'canvas',
        svg: `
            <path d="M0,-18 C24,-22 36,0 24,22 C16,36 6,42 0,44 C-6,42 -16,36 -24,22 C-36,0 -24,-22 0,-18 Z" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.5" stroke-width="1.8"/>
            <path d="M0,-24 L-26,-16 L-10,-8 L-18,-30 L0,-16 L18,-30 L10,-8 L26,-16 Z" fill="#4ADE80" stroke="#166534" stroke-width="1.5" stroke-linejoin="round"/>
            <path d="M0,-22 Q0,-36 8,-42" fill="none" stroke="#16A34A" stroke-width="4" stroke-linecap="round"/>
            <g fill="#FEF08A">
                <ellipse cx="-12" cy="2" rx="2.2" ry="3.4"/><ellipse cx="0" cy="6" rx="2.2" ry="3.4"/><ellipse cx="12" cy="2" rx="2.2" ry="3.4"/>
                <ellipse cx="-8" cy="18" rx="2" ry="3"/><ellipse cx="8" cy="18" rx="2" ry="3"/><ellipse cx="0" cy="30" rx="2" ry="3"/>
            </g>
            <ellipse cx="-14" cy="-6" rx="4" ry="8" transform="rotate(24 -14 -6)" fill="#FFFFFF" fill-opacity="0.35"/>
        `
    },
    {
        id: 'cherry_pair',
        label: 'Ceri Kembar',
        category: 'cute',
        defaultColor: '#E11D48',
        defaultSize: 66,
        hint: 'canvas',
        svg: `
            <path d="M-20,14 Q-12,-20 6,-36 M22,12 Q16,-16 6,-36" fill="none" stroke="#4ADE80" stroke-width="4" stroke-linecap="round"/>
            <path d="M6,-36 C24,-46 40,-34 32,-20 C22,-18 12,-26 6,-36 Z" fill="#22C55E" stroke="#14532D" stroke-width="1.5"/>
            <circle cx="-20" cy="20" r="19" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.45" stroke-width="1.6"/>
            <circle cx="22" cy="16" r="19" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.45" stroke-width="1.6"/>
            <ellipse cx="-27" cy="12" rx="4.5" ry="7" transform="rotate(28 -27 12)" fill="#FFFFFF" fill-opacity="0.5"/>
            <ellipse cx="15" cy="8" rx="4.5" ry="7" transform="rotate(28 15 8)" fill="#FFFFFF" fill-opacity="0.5"/>
        `
    },
    {
        id: 'crescent_moon_cute',
        label: 'Bulan Sabit Imut',
        category: 'cute',
        defaultColor: '#FDE68A',
        defaultSize: 70,
        hint: 'canvas',
        svg: `
            <path d="M12,-40 A40,40 0 1,0 38,24 A30,30 0 1,1 12,-40 Z" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.55" stroke-width="1.6"/>
            <line x1="22" y1="-26" x2="22" y2="2" stroke="#FFFFFF" stroke-width="1.6" stroke-opacity="0.8"/>
            <path d="M22,2 L24.5,9.5 L32,12 L24.5,14.5 L22,22 L19.5,14.5 L12,12 L19.5,9.5 Z" fill="#FFFFFF"/>
            <circle cx="-22" cy="-16" r="3" fill="#FFFFFF" fill-opacity="0.85"/>
        `
    },
    {
        id: 'cloud_pastel',
        label: 'Awan Pastel',
        category: 'cute',
        defaultColor: '#FBCFE8',
        defaultSize: 82,
        hint: 'canvas',
        svg: `
            <path d="M-28,24 H30 A18,18 0 0,0 26,-11 A22,22 0 0,0 -16,-16 A16,16 0 0,0 -28,24 Z" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.7" stroke-width="2"/>
            <ellipse cx="-8" cy="4" rx="4" ry="2.2" fill="#FB7185" fill-opacity="0.55"/>
            <ellipse cx="14" cy="4" rx="4" ry="2.2" fill="#FB7185" fill-opacity="0.55"/>
            <path d="M-2,2 Q3,7 8,2" fill="none" stroke="#831843" stroke-width="2" stroke-linecap="round"/>
            <circle cx="-3" cy="-2" r="2.1" fill="#831843"/><circle cx="9" cy="-2" r="2.1" fill="#831843"/>
        `
    },
    {
        id: 'daisy_flower',
        label: 'Bunga Daisy',
        category: 'cute',
        defaultColor: '#FFFFFF',
        defaultSize: 60,
        hint: 'canvas',
        svg: `
            <g fill="__C__" stroke="#CBD5E1" stroke-width="1">
                <ellipse cx="0" cy="-24" rx="9" ry="18"/>
                <ellipse cx="0" cy="-24" rx="9" ry="18" transform="rotate(45)"/>
                <ellipse cx="0" cy="-24" rx="9" ry="18" transform="rotate(90)"/>
                <ellipse cx="0" cy="-24" rx="9" ry="18" transform="rotate(135)"/>
                <ellipse cx="0" cy="-24" rx="9" ry="18" transform="rotate(180)"/>
                <ellipse cx="0" cy="-24" rx="9" ry="18" transform="rotate(225)"/>
                <ellipse cx="0" cy="-24" rx="9" ry="18" transform="rotate(270)"/>
                <ellipse cx="0" cy="-24" rx="9" ry="18" transform="rotate(315)"/>
            </g>
            <circle cx="0" cy="0" r="14" fill="#FACC15" stroke="#CA8A04" stroke-width="1.5"/>
            <circle cx="-4" cy="-4" r="3" fill="#FEF9C3" fill-opacity="0.8"/>
        `
    },
    {
        id: 'tiara_princess',
        label: 'Tiara Putri',
        category: 'cute',
        defaultColor: '#F9A8D4',
        defaultSize: 120,
        hint: 'avatar-top',
        svg: `
            <path d="M-44,18 Q0,28 44,18 L38,-2 L24,6 L14,-14 L0,2 L0,-26 L-14,-14 L-24,6 L-38,-2 Z" fill="none" stroke="#E2E8F0" stroke-width="4.5" stroke-linejoin="round"/>
            <path d="M-44,18 Q0,28 44,18 L38,-2 L24,6 L14,-14 L0,-28 L-14,-14 L-24,6 L-38,-2 Z" fill="#F8FAFC" fill-opacity="0.92" stroke="#CBD5E1" stroke-width="1.5"/>
            <path d="M0,-28 L6,-12 L0,-2 L-6,-12 Z" fill="__C__"/>
            <circle cx="-22" cy="-2" r="4.5" fill="__C__"/><circle cx="22" cy="-2" r="4.5" fill="__C__"/>
            <circle cx="0" cy="14" r="5" fill="__C__"/>
            <circle cx="0" cy="-32" r="4" fill="#FFFFFF"/>
            <circle cx="-38" cy="-5" r="3" fill="#FFFFFF"/><circle cx="38" cy="-5" r="3" fill="#FFFFFF"/>
        `
    },
    {
        id: 'bunny_ears',
        label: 'Telinga Kelinci',
        category: 'cute',
        defaultColor: '#FBCFE8',
        defaultSize: 128,
        hint: 'avatar-top',
        svg: `
            <ellipse cx="-22" cy="-4" rx="14" ry="42" transform="rotate(-12 -22 -4)" fill="#F8FAFC" stroke="#CBD5E1" stroke-width="2"/>
            <ellipse cx="-22" cy="-2" rx="7" ry="30" transform="rotate(-12 -22 -2)" fill="__C__"/>
            <ellipse cx="22" cy="-4" rx="14" ry="42" transform="rotate(12 22 -4)" fill="#F8FAFC" stroke="#CBD5E1" stroke-width="2"/>
            <ellipse cx="22" cy="-2" rx="7" ry="30" transform="rotate(12 22 -2)" fill="__C__"/>
        `
    },
    {
        id: 'love_wings',
        label: 'Sayap Peri',
        category: 'cute',
        defaultColor: '#F9A8D4',
        defaultSize: 150,
        hint: 'canvas',
        svg: `
            <path d="M-8,-4 C-26,-36 -50,-32 -46,-8 C-44,6 -24,10 -8,4 Z" fill="__C__" fill-opacity="0.55" stroke="#FFFFFF" stroke-width="1.8"/>
            <path d="M-8,8 C-28,6 -42,26 -24,36 C-14,40 -6,26 -8,8 Z" fill="__C__" fill-opacity="0.4" stroke="#FFFFFF" stroke-width="1.5"/>
            <path d="M8,-4 C26,-36 50,-32 46,-8 C44,6 24,10 8,4 Z" fill="__C__" fill-opacity="0.55" stroke="#FFFFFF" stroke-width="1.8"/>
            <path d="M8,8 C28,6 42,26 24,36 C14,40 6,26 8,8 Z" fill="__C__" fill-opacity="0.4" stroke="#FFFFFF" stroke-width="1.5"/>
            <circle cx="-28" cy="-12" r="4" fill="#FFFFFF" fill-opacity="0.65"/>
            <circle cx="28" cy="-12" r="4" fill="#FFFFFF" fill-opacity="0.65"/>
        `
    },
    {
        id: 'tulip_flower',
        label: 'Bunga Tulip',
        category: 'cute',
        defaultColor: '#FB7185',
        defaultSize: 66,
        hint: 'canvas',
        svg: `
            <path d="M0,4 L0,42" stroke="#4ADE80" stroke-width="5" stroke-linecap="round"/>
            <path d="M0,34 Q-20,24 -22,10 Q-8,12 0,26 Z" fill="#22C55E" stroke="#166534" stroke-width="1.2"/>
            <path d="M0,34 Q20,24 22,10 Q8,12 0,26 Z" fill="#4ADE80" stroke="#166534" stroke-width="1.2"/>
            <path d="M-24,-10 C-24,-26 -14,-34 -10,-26 L0,-40 L10,-26 C14,-34 24,-26 24,-10 C24,10 12,16 0,16 C-12,16 -24,10 -24,-10 Z" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.55" stroke-width="1.6"/>
            <path d="M-8,-22 Q0,-34 8,-22 Q8,4 0,14 Q-8,4 -8,-22 Z" fill="#FFFFFF" fill-opacity="0.24"/>
        `
    },
    {
        id: 'rose_bud',
        label: 'Mawar Cantik',
        category: 'cute',
        defaultColor: '#E11D48',
        defaultSize: 66,
        hint: 'canvas',
        svg: `
            <path d="M0,12 Q-2,28 2,42" stroke="#16A34A" stroke-width="4.5" stroke-linecap="round"/>
            <path d="M1,28 Q-18,22 -24,32 Q-10,38 1,30 Z" fill="#22C55E"/>
            <circle cx="0" cy="-8" r="26" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.4" stroke-width="1.4"/>
            <path d="M-18,-8 C-18,-22 -4,-28 8,-22 C20,-16 20,2 6,10 C-8,16 -18,6 -18,-8 Z" fill="#FFFFFF" fill-opacity="0.16"/>
            <path d="M-12,-8 C-12,-17 0,-21 8,-14 C14,-8 10,3 1,4 C-7,5 -12,0 -12,-8 Z" fill="none" stroke="#FFFFFF" stroke-opacity="0.65" stroke-width="2" stroke-linecap="round"/>
            <path d="M-5,-8 C-5,-13 2,-14 5,-9 C7,-5 2,-1 -2,-2" fill="none" stroke="#FFFFFF" stroke-opacity="0.85" stroke-width="2" stroke-linecap="round"/>
            <path d="M-10,14 L0,18 L10,14 L0,10 Z" fill="#16A34A"/>
        `
    },
    {
        id: 'ribbon_heart',
        label: 'Hati Berpita',
        category: 'cute',
        defaultColor: '#F472B6',
        defaultSize: 70,
        hint: 'canvas',
        svg: `
            <path d="M0,38 C-4,34 -36,12 -36,-10 C-36,-28 -18,-36 -5,-24 C-2,-21 0,-17 0,-15 C0,-17 2,-21 5,-24 C18,-36 36,-28 36,-10 C36,12 4,34 0,38 Z" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.6" stroke-width="2"/>
            <path d="M-28,-22 C-42,-36 -48,-16 -28,-12 Z" fill="#FDE68A" stroke="#FFFFFF" stroke-width="1.3"/>
            <path d="M-24,-22 C-12,-36 -6,-16 -24,-12 Z" fill="#FDE68A" stroke="#FFFFFF" stroke-width="1.3"/>
            <circle cx="-26" cy="-16" r="5" fill="#F43F5E" stroke="#FFFFFF" stroke-width="1.3"/>
            <ellipse cx="14" cy="-14" rx="5" ry="8" transform="rotate(28 14 -14)" fill="#FFFFFF" fill-opacity="0.38"/>
        `
    },
    {
        id: 'pearl_shell',
        label: 'Kerang Mutiara',
        category: 'cute',
        defaultColor: '#FBCFE8',
        defaultSize: 72,
        hint: 'canvas',
        svg: `
            <path d="M-40,12 C-44,-22 -22,-38 0,-38 C22,-38 44,-22 40,12 L24,28 H-24 Z" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.7" stroke-width="2"/>
            <g stroke="#FFFFFF" stroke-opacity="0.55" stroke-width="1.6">
                <line x1="0" y1="26" x2="-30" y2="-8"/><line x1="0" y1="26" x2="-16" y2="-28"/>
                <line x1="0" y1="26" x2="0" y2="-36"/><line x1="0" y1="26" x2="16" y2="-28"/>
                <line x1="0" y1="26" x2="30" y2="-8"/>
            </g>
            <circle cx="0" cy="8" r="13" fill="#FFFFFF" stroke="#E2E8F0" stroke-width="1.5"/>
            <circle cx="-4" cy="4" r="4" fill="#FBCFE8" fill-opacity="0.6"/>
        `
    },
    {
        id: 'cupcake_sweet',
        label: 'Cupcake Manis',
        category: 'cute',
        defaultColor: '#F9A8D4',
        defaultSize: 66,
        hint: 'canvas',
        svg: `
            <polygon points="-24,8 24,8 17,40 -17,40" fill="#FDE68A" stroke="#D97706" stroke-width="1.6"/>
            <line x1="-10" y1="8" x2="-7" y2="40" stroke="#D97706" stroke-opacity="0.45" stroke-width="1.5"/>
            <line x1="0" y1="8" x2="0" y2="40" stroke="#D97706" stroke-opacity="0.45" stroke-width="1.5"/>
            <line x1="10" y1="8" x2="7" y2="40" stroke="#D97706" stroke-opacity="0.45" stroke-width="1.5"/>
            <path d="M-28,8 C-32,-10 -18,-12 -18,-18 C-18,-28 -6,-28 0,-30 C6,-28 18,-28 18,-18 C18,-12 32,-10 28,8 Z" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.65" stroke-width="1.8"/>
            <circle cx="0" cy="-34" r="7.5" fill="#E11D48" stroke="#FFFFFF" stroke-width="1.2"/>
            <path d="M2,-40 Q8,-46 14,-44" fill="none" stroke="#16A34A" stroke-width="2" stroke-linecap="round"/>
            <rect x="-14" y="-8" width="5" height="2.2" rx="1" transform="rotate(-20 -14 -8)" fill="#FEF08A"/>
            <rect x="6" y="-12" width="5" height="2.2" rx="1" transform="rotate(24 6 -12)" fill="#7DD3FC"/>
            <rect x="0" y="-2" width="5" height="2.2" rx="1" transform="rotate(10 0 -2)" fill="#FFFFFF"/>
        `
    },
    {
        id: 'boba_tea',
        label: 'Boba Tea',
        category: 'cute',
        defaultColor: '#D6B89C',
        defaultSize: 64,
        hint: 'canvas',
        svg: `
            <rect x="4" y="-44" width="9" height="44" rx="2" transform="rotate(10 8 -22)" fill="#F472B6" stroke="#FFFFFF" stroke-width="1"/>
            <path d="M-24,-10 H24 L18,40 H-18 Z" fill="__C__" stroke="#FFFFFF" stroke-width="2" stroke-linejoin="round"/>
            <path d="M-22,-10 H22 L20,8 Q10,16 0,10 Q-10,4 -21,10 Z" fill="#FFFBEB" fill-opacity="0.65"/>
            <ellipse cx="0" cy="-10" rx="25" ry="6" fill="#FFFFFF" stroke="#E2E8F0" stroke-width="1.5"/>
            <g fill="#291A14">
                <circle cx="-10" cy="31" r="4.5"/><circle cx="0" cy="33" r="4.5"/><circle cx="10" cy="30" r="4.5"/>
                <circle cx="-5" cy="23" r="4.2"/><circle cx="6" cy="22" r="4.2"/>
            </g>
            <circle cx="-7" cy="6" r="2.2" fill="#451A03"/><circle cx="7" cy="6" r="2.2" fill="#451A03"/>
            <path d="M-3,10 Q0,13 3,10" fill="none" stroke="#451A03" stroke-width="1.6" stroke-linecap="round"/>
        `
    },
    {
        id: 'ice_cream_cone',
        label: 'Es Krim',
        category: 'cute',
        defaultColor: '#F472B6',
        defaultSize: 62,
        hint: 'canvas',
        svg: `
            <polygon points="-18,2 18,2 0,44" fill="#FBBF24" stroke="#B45309" stroke-width="1.6" stroke-linejoin="round"/>
            <path d="M-11,16 L8,22 M-6,28 L4,32 M11,16 L-8,22" stroke="#B45309" stroke-opacity="0.4" stroke-width="1.4"/>
            <circle cx="0" cy="-18" r="18" fill="#A5F3FC" stroke="#FFFFFF" stroke-width="1.6"/>
            <circle cx="0" cy="-2" r="21" fill="__C__" stroke="#FFFFFF" stroke-width="1.6"/>
            <circle cx="0" cy="-36" r="6" fill="#E11D48" stroke="#FFFFFF" stroke-width="1.2"/>
            <ellipse cx="-8" cy="-8" rx="4" ry="7" fill="#FFFFFF" fill-opacity="0.35"/>
        `
    },
    {
        id: 'macaron_stack',
        label: 'Macaron Pastel',
        category: 'cute',
        defaultColor: '#F9A8D4',
        defaultSize: 68,
        hint: 'canvas',
        svg: `
            <g transform="translate(0 18)">
                <ellipse cx="0" cy="0" rx="30" ry="11" fill="#C4B5FD" stroke="#FFFFFF" stroke-width="1.5"/>
                <rect x="-28" y="-4" width="56" height="8" rx="4" fill="#FFFFFF" fill-opacity="0.85"/>
                <ellipse cx="0" cy="-7" rx="30" ry="10" fill="#C4B5FD" stroke="#FFFFFF" stroke-width="1.5"/>
            </g>
            <g transform="translate(0 -1)">
                <ellipse cx="0" cy="0" rx="28" ry="10" fill="__C__" stroke="#FFFFFF" stroke-width="1.5"/>
                <rect x="-26" y="-3.5" width="52" height="7" rx="3.5" fill="#FEF9C3"/>
                <ellipse cx="0" cy="-7" rx="28" ry="10" fill="__C__" stroke="#FFFFFF" stroke-width="1.5"/>
            </g>
            <g transform="translate(0 -20)">
                <ellipse cx="0" cy="0" rx="26" ry="9.5" fill="#A7F3D0" stroke="#FFFFFF" stroke-width="1.5"/>
                <rect x="-24" y="-3" width="48" height="6" rx="3" fill="#FFFFFF" fill-opacity="0.85"/>
                <ellipse cx="0" cy="-6" rx="26" ry="9" fill="#A7F3D0" stroke="#FFFFFF" stroke-width="1.5"/>
            </g>
        `
    },
    {
        id: 'kitty_paw',
        label: 'Jejak Kucing',
        category: 'cute',
        defaultColor: '#F9A8D4',
        defaultSize: 62,
        hint: 'canvas',
        svg: `
            <ellipse cx="0" cy="14" rx="22" ry="18" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.7" stroke-width="2"/>
            <ellipse cx="-24" cy="-8" rx="9" ry="11" transform="rotate(-20 -24 -8)" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.7" stroke-width="1.6"/>
            <ellipse cx="-8" cy="-24" rx="8.5" ry="11.5" transform="rotate(-8 -8 -24)" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.7" stroke-width="1.6"/>
            <ellipse cx="8" cy="-24" rx="8.5" ry="11.5" transform="rotate(8 8 -24)" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.7" stroke-width="1.6"/>
            <ellipse cx="24" cy="-8" rx="9" ry="11" transform="rotate(20 24 -8)" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.7" stroke-width="1.6"/>
            <ellipse cx="0" cy="12" rx="11" ry="8" fill="#FFFFFF" fill-opacity="0.32"/>
        `
    },
    {
        id: 'bear_ears',
        label: 'Telinga Beruang',
        category: 'cute',
        defaultColor: '#D6A073',
        defaultSize: 132,
        hint: 'avatar-top',
        svg: `
            <circle cx="-28" cy="-6" r="22" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.6" stroke-width="2.2"/>
            <circle cx="-28" cy="-6" r="12" fill="#FBCFE8"/>
            <circle cx="28" cy="-6" r="22" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.6" stroke-width="2.2"/>
            <circle cx="28" cy="-6" r="12" fill="#FBCFE8"/>
        `
    },
    {
        id: 'fox_ears',
        label: 'Telinga Rubah',
        category: 'cute',
        defaultColor: '#FB923C',
        defaultSize: 140,
        hint: 'avatar-top',
        svg: `
            <path d="M-46,20 L-38,-38 Q-36,-44 -28,-38 L-4,2 Z" fill="__C__" stroke="#1F2937" stroke-width="2" stroke-linejoin="round"/>
            <path d="M-38,10 L-32,-26 L-12,0 Z" fill="#FFFBEB"/>
            <path d="M46,20 L38,-38 Q36,-44 28,-38 L4,2 Z" fill="__C__" stroke="#1F2937" stroke-width="2" stroke-linejoin="round"/>
            <path d="M38,10 L32,-26 L12,0 Z" fill="#FFFBEB"/>
            <path d="M-42,-16 L-36,-38 L-24,-22 Z" fill="#1F2937"/>
            <path d="M42,-16 L36,-38 L24,-22 Z" fill="#1F2937"/>
        `
    },
    {
        id: 'flower_crown',
        label: 'Mahkota Bunga',
        category: 'cute',
        defaultColor: '#F472B6',
        defaultSize: 138,
        hint: 'avatar-top',
        svg: `
            <path d="M-44,10 Q0,-8 44,10" fill="none" stroke="#4ADE80" stroke-width="5" stroke-linecap="round"/>
            <g transform="translate(-32 2)">
                <circle r="10" fill="__C__" stroke="#FFFFFF" stroke-width="1.2"/><circle r="4" fill="#FEF08A"/>
            </g>
            <g transform="translate(-14 -4)">
                <circle r="11" fill="#FBCFE8" stroke="#FFFFFF" stroke-width="1.2"/><circle r="4.2" fill="#FACC15"/>
            </g>
            <g transform="translate(0 -7)">
                <circle r="13" fill="#FFFFFF" stroke="#F9A8D4" stroke-width="1.4"/><circle r="5" fill="#FACC15"/>
            </g>
            <g transform="translate(14 -4)">
                <circle r="11" fill="#C4B5FD" stroke="#FFFFFF" stroke-width="1.2"/><circle r="4.2" fill="#FEF08A"/>
            </g>
            <g transform="translate(32 2)">
                <circle r="10" fill="__C__" stroke="#FFFFFF" stroke-width="1.2"/><circle r="4" fill="#FEF08A"/>
            </g>
        `
    },
    {
        id: 'rainbow_pastel',
        label: 'Pelangi Pastel',
        category: 'cute',
        defaultColor: '#F9A8D4',
        defaultSize: 94,
        hint: 'canvas',
        svg: `
            <path d="M-38,16 A38,38 0 0,1 38,16" fill="none" stroke="__C__" stroke-width="8" stroke-linecap="round"/>
            <path d="M-30,16 A30,30 0 0,1 30,16" fill="none" stroke="#FDE68A" stroke-width="8" stroke-linecap="round"/>
            <path d="M-22,16 A22,22 0 0,1 22,16" fill="none" stroke="#A7F3D0" stroke-width="8" stroke-linecap="round"/>
            <path d="M-14,16 A14,14 0 0,1 14,16" fill="none" stroke="#C4B5FD" stroke-width="8" stroke-linecap="round"/>
            <g fill="#FFFFFF" stroke="#E2E8F0" stroke-width="1.2">
                <circle cx="-36" cy="20" r="9"/><circle cx="-27" cy="22" r="8"/><circle cx="-42" cy="24" r="6"/>
                <circle cx="36" cy="20" r="9"/><circle cx="27" cy="22" r="8"/><circle cx="42" cy="24" r="6"/>
            </g>
        `
    },
    {
        id: 'lip_kiss',
        label: 'Ciuman Manis',
        category: 'cute',
        defaultColor: '#FB7185',
        defaultSize: 66,
        hint: 'canvas',
        svg: `
            <path d="M-38,-2 C-26,-24 -8,-22 0,-12 C8,-22 26,-24 38,-2 C20,4 10,0 0,2 C-10,0 -20,4 -38,-2 Z" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.45" stroke-width="1.4"/>
            <path d="M-36,2 C-18,28 18,28 36,2 C20,6 10,6 0,6 C-10,6 -20,6 -36,2 Z" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.45" stroke-width="1.4"/>
            <ellipse cx="-14" cy="12" rx="7" ry="2.8" transform="rotate(14 -14 12)" fill="#FFFFFF" fill-opacity="0.55"/>
            <ellipse cx="14" cy="-10" rx="5" ry="2" transform="rotate(18 14 -10)" fill="#FFFFFF" fill-opacity="0.45"/>
        `
    },
    {
        id: 'perfume_bottle',
        label: 'Parfum Elegan',
        category: 'cute',
        defaultColor: '#F472B6',
        defaultSize: 68,
        hint: 'canvas',
        svg: `
            <rect x="-10" y="-40" width="20" height="14" rx="4" fill="#FDE68A" stroke="#B45309" stroke-width="1.4"/>
            <rect x="-6" y="-26" width="12" height="10" fill="#CBD5E1"/>
            <path d="M-24,-12 Q0,-18 24,-12 L28,32 Q0,42 -28,32 Z" fill="__C__" fill-opacity="0.72" stroke="#FFFFFF" stroke-width="2"/>
            <rect x="-16" y="4" width="32" height="18" rx="4" fill="#FFFFFF" fill-opacity="0.88"/>
            <path d="M-10,13 H10" stroke="__C__" stroke-width="2" stroke-linecap="round"/>
            <path d="M-6,-22 L-18,-28 L-16,-16 Z M6,-22 L18,-28 L16,-16 Z" fill="#FDE68A" stroke="#B45309" stroke-width="1"/>
        `
    },

    // ==================== KEREN (29) ====================
    {
        id: 'cyber_katana',
        label: 'Pedang Katana',
        category: 'cool',
        defaultColor: '#38BDF8',
        defaultSize: 96,
        hint: 'canvas',
        svg: `
            <g transform="rotate(-40)">
                <path d="M-4,-52 L5,-42 L4,16 L-3,16 Z" fill="#E2E8F0" stroke="#94A3B8" stroke-width="1"/>
                <path d="M1,-48 L4,-40 L3,16 L1,16 Z" fill="__C__" fill-opacity="0.65"/>
                <rect x="-12" y="15" width="24" height="5" rx="2" fill="#F59E0B" stroke="#78350F" stroke-width="1"/>
                <rect x="-4" y="20" width="8" height="26" rx="2" fill="#0F172A" stroke="#334155" stroke-width="1"/>
                <path d="M-4,25 L4,30 M-4,33 L4,38 M4,25 L-4,30 M4,33 L-4,38" stroke="__C__" stroke-width="1.5"/>
                <path d="M-1,-50 L0,-38" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round"/>
            </g>
        `
    },
    {
        id: 'lightning_bolt',
        label: 'Petir Neon',
        category: 'cool',
        defaultColor: '#22D3EE',
        defaultSize: 70,
        hint: 'canvas',
        svg: `
            <polygon points="8,-46 -26,6 -2,6 -12,46 28,-8 2,-8" fill="__C__" fill-opacity="0.28"/>
            <polygon points="8,-44 -22,4 -1,4 -10,42 24,-6 1,-6" fill="__C__" stroke="#FFFFFF" stroke-width="2" stroke-linejoin="round"/>
            <polygon points="4,-28 -10,0 2,0 -4,24 12,-3 1,-3" fill="#FFFFFF" fill-opacity="0.72"/>
        `
    },
    {
        id: 'demon_horns',
        label: 'Tanduk Iblis',
        category: 'cool',
        defaultColor: '#EF4444',
        defaultSize: 136,
        hint: 'avatar-top',
        svg: `
            <path d="M-16,18 C-34,12 -46,-14 -40,-42 C-30,-20 -20,-4 -8,8 Z" fill="#18181B" stroke="__C__" stroke-width="2.4" stroke-linejoin="round"/>
            <path d="M-36,-32 C-32,-18 -24,-6 -16,4" fill="none" stroke="__C__" stroke-width="2.4" stroke-linecap="round"/>
            <path d="M16,18 C34,12 46,-14 40,-42 C30,-20 20,-4 8,8 Z" fill="#18181B" stroke="__C__" stroke-width="2.4" stroke-linejoin="round"/>
            <path d="M36,-32 C32,-18 24,-6 16,4" fill="none" stroke="__C__" stroke-width="2.4" stroke-linecap="round"/>
        `
    },
    {
        id: 'flame_aura',
        label: 'Kobaran Api',
        category: 'cool',
        defaultColor: '#F97316',
        defaultSize: 72,
        hint: 'canvas',
        svg: `
            <path d="M0,-44 C14,-28 28,-16 28,8 C28,28 16,42 0,42 C-16,42 -28,28 -28,8 C-28,-8 -18,-18 -14,-24 C-14,-14 -8,-10 -8,-10 C-10,-26 -4,-36 0,-44 Z" fill="__C__" stroke="#FEF08A" stroke-opacity="0.6" stroke-width="1.5"/>
            <path d="M0,-18 C8,-8 15,0 15,14 C15,26 8,34 0,34 C-8,34 -15,26 -15,14 C-15,2 -8,-6 0,-18 Z" fill="#FDE047"/>
            <path d="M0,4 C4,10 7,15 7,22 C7,27 4,30 0,30 C-4,30 -7,27 -7,22 C-7,15 -4,10 0,4 Z" fill="#FFFBEB"/>
        `
    },
    {
        id: 'cross_shuriken',
        label: 'Shuriken',
        category: 'cool',
        defaultColor: '#94A3B8',
        defaultSize: 64,
        hint: 'canvas',
        svg: `
            <g fill="__C__" stroke="#FFFFFF" stroke-opacity="0.6" stroke-width="1.4">
                <path d="M0,-44 L11,-11 L44,0 L11,11 L0,44 L-11,11 L-44,0 L-11,-11 Z"/>
            </g>
            <path d="M0,-40 L0,40 M-40,0 L40,0" stroke="#0F172A" stroke-opacity="0.5" stroke-width="1.6"/>
            <circle cx="0" cy="0" r="9" fill="#0F172A" stroke="#FFFFFF" stroke-width="2"/>
            <circle cx="0" cy="0" r="4" fill="#38BDF8"/>
        `
    },
    {
        id: 'cyber_visor',
        label: 'Visor Cyber',
        category: 'cool',
        defaultColor: '#14B8A6',
        defaultSize: 120,
        hint: 'avatar-center',
        svg: `
            <path d="M-44,-14 H44 L38,14 H10 L0,2 L-10,14 H-38 Z" fill="#090D14" stroke="__C__" stroke-width="3" stroke-linejoin="round"/>
            <path d="M-36,-8 H36 L33,6 H12 L0,-4 L-12,6 H-33 Z" fill="__C__" fill-opacity="0.45"/>
            <line x1="-30" y1="-4" x2="-10" y2="-4" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round" stroke-opacity="0.8"/>
            <line x1="10" y1="-4" x2="28" y2="-4" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round" stroke-opacity="0.8"/>
        `
    },
    {
        id: 'dragon_wings',
        label: 'Sayap Naga',
        category: 'cool',
        defaultColor: '#6366F1',
        defaultSize: 158,
        hint: 'canvas',
        svg: `
            <path d="M-10,8 L-48,-28 L-40,-4 L-46,16 L-28,8 L-24,28 L-10,16 Z" fill="#0F172A" stroke="__C__" stroke-width="2.4" stroke-linejoin="round"/>
            <path d="M10,8 L48,-28 L40,-4 L46,16 L28,8 L24,28 L10,16 Z" fill="#0F172A" stroke="__C__" stroke-width="2.4" stroke-linejoin="round"/>
            <path d="M-12,10 L-40,-18 M12,10 L40,-18" stroke="__C__" stroke-width="1.6" stroke-opacity="0.7"/>
        `
    },
    {
        id: 'crown_minimal',
        label: 'Mahkota Neo',
        category: 'cool',
        defaultColor: '#FBBF24',
        defaultSize: 82,
        hint: 'avatar-top',
        svg: `
            <path d="M-40,22 L-44,-18 L-18,0 L0,-30 L18,0 L44,-18 L40,22 Z" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.6" stroke-width="2" stroke-linejoin="round"/>
            <rect x="-40" y="24" width="80" height="8" rx="3" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.5" stroke-width="1.5"/>
            <polygon points="0,-10 7,2 0,14 -7,2" fill="#FFFFFF" fill-opacity="0.9"/>
        `
    },
    {
        id: 'diamond_crystal',
        label: 'Berlian Kristal',
        category: 'cool',
        defaultColor: '#38BDF8',
        defaultSize: 66,
        hint: 'canvas',
        svg: `
            <polygon points="-24,-22 24,-22 40,-2 0,38 -40,-2" fill="__C__" stroke="#FFFFFF" stroke-width="2" stroke-linejoin="round"/>
            <polygon points="-24,-22 0,-22 -14,-2 -40,-2" fill="#FFFFFF" fill-opacity="0.28"/>
            <polygon points="0,-22 24,-22 40,-2 14,-2" fill="#000000" fill-opacity="0.16"/>
            <polygon points="-14,-2 14,-2 0,38" fill="#FFFFFF" fill-opacity="0.2"/>
            <line x1="-14" y1="-2" x2="14" y2="-2" stroke="#FFFFFF" stroke-opacity="0.7" stroke-width="1.5"/>
        `
    },
    {
        id: 'wolf_crest',
        label: 'Bintang Kompas',
        category: 'cool',
        defaultColor: '#5EEAD4',
        defaultSize: 70,
        hint: 'canvas',
        svg: `
            <polygon points="0,-46 9,-12 34,-34 12,-9 46,0 12,9 34,34 9,12 0,46 -9,12 -34,34 -12,9 -46,0 -12,-9 -34,-34 -9,-12" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.6" stroke-width="1.3"/>
            <circle cx="0" cy="0" r="9" fill="#0F172A" stroke="#FFFFFF" stroke-width="2"/>
            <circle cx="0" cy="0" r="4" fill="__C__"/>
        `
    },
    {
        id: 'skull_cool',
        label: 'Tengkorak Neo',
        category: 'cool',
        defaultSize: 64,
        defaultColor: '#E2E8F0',
        hint: 'canvas',
        svg: `
            <path d="M-28,6 A28,28 0 1,1 28,6 L22,22 H14 V34 H-14 V22 H-22 Z" fill="__C__" stroke="#0F172A" stroke-width="2" stroke-linejoin="round"/>
            <ellipse cx="-11" cy="2" rx="8" ry="9" fill="#0F172A"/>
            <ellipse cx="11" cy="2" rx="8" ry="9" fill="#0F172A"/>
            <polygon points="0,10 4,18 -4,18" fill="#0F172A"/>
            <line x1="-6" y1="26" x2="-6" y2="34" stroke="#0F172A" stroke-width="2.5"/>
            <line x1="0" y1="26" x2="0" y2="34" stroke="#0F172A" stroke-width="2.5"/>
            <line x1="6" y1="26" x2="6" y2="34" stroke="#0F172A" stroke-width="2.5"/>
        `
    },
    {
        id: 'meteor_comet',
        label: 'Meteor Jatuh',
        category: 'cool',
        defaultColor: '#38BDF8',
        defaultSize: 90,
        hint: 'canvas',
        svg: `
            <path d="M-42,-36 L14,12 L4,22 Z" fill="__C__" fill-opacity="0.35"/>
            <path d="M-36,-32 L18,14 L10,22 Z" fill="__C__" fill-opacity="0.65"/>
            <path d="M-24,-20 L20,16 L14,22 Z" fill="#FFFFFF" fill-opacity="0.8"/>
            <circle cx="18" cy="18" r="10" fill="#FFFFFF" stroke="__C__" stroke-width="3"/>
            <circle cx="-18" cy="-24" r="3" fill="#FFFFFF" fill-opacity="0.9"/>
        `
    },
    {
        id: 'cyber_hex',
        label: 'Perisai Hex',
        category: 'cool',
        defaultColor: '#14B8A6',
        defaultSize: 72,
        hint: 'canvas',
        svg: `
            <polygon points="0,-42 36,-21 36,21 0,42 -36,21 -36,-21" fill="#0B1117" fill-opacity="0.85" stroke="__C__" stroke-width="3.5"/>
            <polygon points="0,-31 26,-16 26,16 0,31 -26,16 -26,-16" fill="none" stroke="__C__" stroke-opacity="0.45" stroke-width="1.6" stroke-dasharray="6 4"/>
            <polygon points="0,-16 14,-8 14,8 0,16 -14,8 -14,-8" fill="__C__" fill-opacity="0.85"/>
        `
    },
    {
        id: 'spark_slash',
        label: 'Sabetan Neon',
        category: 'cool',
        defaultColor: '#A855F7',
        defaultSize: 94,
        hint: 'canvas',
        svg: `
            <path d="M-44,34 Q-6,-28 46,-36 Q2,-6 -34,42 Z" fill="__C__" fill-opacity="0.88"/>
            <path d="M-38,30 Q-4,-20 40,-30 Q2,-4 -30,36 Z" fill="#FFFFFF" fill-opacity="0.7"/>
            <path d="M18,-10 L21,-2 L29,1 L21,4 L18,12 L15,4 L7,1 L15,-2 Z" fill="#FFFFFF"/>
        `
    },
    {
        id: 'samurai_mask',
        label: 'Topeng Samurai',
        category: 'cool',
        defaultColor: '#EF4444',
        defaultSize: 108,
        hint: 'avatar-center',
        svg: `
            <path d="M-38,-6 L-28,-22 L0,-14 L28,-22 L38,-6 L30,22 Q0,38 -30,22 Z" fill="#18181B" stroke="__C__" stroke-width="2.6" stroke-linejoin="round"/>
            <path d="M-24,-6 L-8,0 M24,-6 L8,0" stroke="__C__" stroke-width="3" stroke-linecap="round"/>
            <path d="M-22,10 Q0,26 22,10 L18,2 Q0,14 -18,2 Z" fill="__C__" fill-opacity="0.88"/>
            <path d="M-16,12 L-12,0 L-8,12 M8,12 L12,0 L16,12" fill="#FFFFFF"/>
        `
    },
    {
        id: 'gaming_headset',
        label: 'Headset Gaming',
        category: 'cool',
        defaultColor: '#22D3EE',
        defaultSize: 156,
        hint: 'avatar-top',
        svg: `
            <path d="M-38,14 A38,38 0 0,1 38,14" fill="none" stroke="#1E293B" stroke-width="10" stroke-linecap="round"/>
            <path d="M-38,14 A38,38 0 0,1 38,14" fill="none" stroke="__C__" stroke-width="3" stroke-linecap="round"/>
            <rect x="-46" y="4" width="16" height="32" rx="7" fill="#0F172A" stroke="__C__" stroke-width="2.6"/>
            <rect x="30" y="4" width="16" height="32" rx="7" fill="#0F172A" stroke="__C__" stroke-width="2.6"/>
            <path d="M36,30 Q26,44 6,42" fill="none" stroke="#334155" stroke-width="4" stroke-linecap="round"/>
            <circle cx="4" cy="42" r="4" fill="__C__"/>
        `
    },
    {
        id: 'shield_royal',
        label: 'Perisai Ksatria',
        category: 'cool',
        defaultColor: '#38BDF8',
        defaultSize: 74,
        hint: 'canvas',
        svg: `
            <path d="M0,-42 L34,-28 V4 C34,26 16,38 0,44 C-16,38 -34,26 -34,4 V-28 Z" fill="#0F172A" stroke="__C__" stroke-width="3.2" stroke-linejoin="round"/>
            <path d="M0,-32 L24,-22 V4 C24,20 12,30 0,34 C-12,30 -24,20 -24,4 V-22 Z" fill="__C__" fill-opacity="0.22" stroke="#FFFFFF" stroke-opacity="0.5" stroke-width="1.2"/>
            <path d="M0,-22 L6,-6 L22,0 L6,6 L0,22 L-6,6 L-22,0 L-6,-6 Z" fill="__C__"/>
        `
    },
    {
        id: 'crossed_swords',
        label: 'Pedang Silang',
        category: 'cool',
        defaultColor: '#94A3B8',
        defaultSize: 84,
        hint: 'canvas',
        svg: `
            <g transform="rotate(42)">
                <path d="M-4,-44 L4,-44 L5,14 L-5,14 Z" fill="#E2E8F0" stroke="#475569" stroke-width="1.2"/>
                <rect x="-12" y="14" width="24" height="5" rx="2" fill="__C__"/>
                <rect x="-3.5" y="19" width="7" height="20" rx="2" fill="#0F172A"/>
            </g>
            <g transform="rotate(-42)">
                <path d="M-4,-44 L4,-44 L5,14 L-5,14 Z" fill="#F8FAFC" stroke="#475569" stroke-width="1.2"/>
                <rect x="-12" y="14" width="24" height="5" rx="2" fill="__C__"/>
                <rect x="-3.5" y="19" width="7" height="20" rx="2" fill="#0F172A"/>
            </g>
        `
    },
    {
        id: 'phoenix_crest',
        label: 'Lambang Phoenix',
        category: 'cool',
        defaultColor: '#F97316',
        defaultSize: 90,
        hint: 'canvas',
        svg: `
            <path d="M0,-36 L8,-14 L44,-26 L18,-2 L36,12 L10,8 L0,38 L-10,8 L-36,12 L-18,-2 L-44,-26 L-8,-14 Z" fill="__C__" stroke="#FEF08A" stroke-opacity="0.7" stroke-width="1.8" stroke-linejoin="round"/>
            <path d="M0,-24 L6,-4 L20,-10 L6,4 L0,22 L-6,4 L-20,-10 L-6,-4 Z" fill="#FEF08A"/>
        `
    },
    {
        id: 'eclipse_moon',
        label: 'Gerhana Bulan',
        category: 'cool',
        defaultColor: '#818CF8',
        defaultSize: 78,
        hint: 'canvas',
        svg: `
            <circle cx="0" cy="0" r="32" fill="__C__" fill-opacity="0.28"/>
            <circle cx="0" cy="0" r="24" fill="#FFFFFF" fill-opacity="0.9"/>
            <circle cx="6" cy="-4" r="22" fill="#090D16"/>
            <ellipse cx="0" cy="0" rx="44" ry="9" transform="rotate(-18)" fill="none" stroke="__C__" stroke-width="2.6"/>
        `
    },
    {
        id: 'saturn_planet',
        label: 'Planet Saturnus',
        category: 'cool',
        defaultColor: '#38BDF8',
        defaultSize: 88,
        hint: 'canvas',
        svg: `
            <ellipse cx="0" cy="0" rx="44" ry="12" transform="rotate(-20)" fill="none" stroke="#FFFFFF" stroke-opacity="0.4" stroke-width="5"/>
            <circle cx="0" cy="0" r="23" fill="__C__" stroke="#FFFFFF" stroke-opacity="0.6" stroke-width="1.5"/>
            <path d="M-21,-6 Q0,2 21,-6" fill="none" stroke="#FFFFFF" stroke-opacity="0.35" stroke-width="3"/>
            <path d="M-22,6 Q0,14 22,6" fill="none" stroke="#000000" stroke-opacity="0.22" stroke-width="3"/>
            <path d="M-42,14 A44,12 -20 0,0 42,-14" fill="none" stroke="#FEF08A" stroke-width="3.2" stroke-linecap="round"/>
        `
    },
    {
        id: 'cyber_eye',
        label: 'Mata Cyber',
        category: 'cool',
        defaultColor: '#14B8A6',
        defaultSize: 84,
        hint: 'canvas',
        svg: `
            <path d="M-44,0 Q0,-34 44,0 Q0,34 -44,0 Z" fill="#090D14" stroke="__C__" stroke-width="2.8"/>
            <circle cx="0" cy="0" r="17" fill="__C__" fill-opacity="0.28" stroke="__C__" stroke-width="2"/>
            <circle cx="0" cy="0" r="10" fill="__C__"/>
            <circle cx="0" cy="0" r="4.5" fill="#090D14"/>
            <circle cx="-5" cy="-5" r="2.6" fill="#FFFFFF"/>
            <line x1="-26" y1="0" x2="-18" y2="0" stroke="__C__" stroke-width="2"/>
            <line x1="18" y1="0" x2="26" y2="0" stroke="__C__" stroke-width="2"/>
        `
    },
    {
        id: 'crosshair_hud',
        label: 'Bidikan HUD',
        category: 'cool',
        defaultColor: '#22D3EE',
        defaultSize: 78,
        hint: 'canvas',
        svg: `
            <circle cx="0" cy="0" r="32" fill="none" stroke="__C__" stroke-width="2.4" stroke-dasharray="14 8"/>
            <circle cx="0" cy="0" r="18" fill="none" stroke="__C__" stroke-opacity="0.65" stroke-width="1.6"/>
            <circle cx="0" cy="0" r="4" fill="__C__"/>
            <g stroke="__C__" stroke-width="2.6" stroke-linecap="round">
                <line x1="0" y1="-44" x2="0" y2="-22"/><line x1="0" y1="22" x2="0" y2="44"/>
                <line x1="-44" y1="0" x2="-22" y2="0"/><line x1="22" y1="0" x2="44" y2="0"/>
            </g>
        `
    },
    {
        id: 'kunai_blade',
        label: 'Kunai Ninja',
        category: 'cool',
        defaultColor: '#94A3B8',
        defaultSize: 84,
        hint: 'canvas',
        svg: `
            <g transform="rotate(-38)">
                <polygon points="0,-46 15,2 0,14 -15,2" fill="__C__" stroke="#FFFFFF" stroke-width="1.6" stroke-linejoin="round"/>
                <line x1="0" y1="-44" x2="0" y2="12" stroke="#0F172A" stroke-opacity="0.45" stroke-width="1.6"/>
                <rect x="-4" y="13" width="8" height="20" rx="2" fill="#1E293B" stroke="#FFFFFF" stroke-opacity="0.4" stroke-width="1"/>
                <circle cx="0" cy="39" r="6" fill="none" stroke="__C__" stroke-width="2.6"/>
            </g>
        `
    },
    {
        id: 'bat_silhouette',
        label: 'Kelelawar Malam',
        category: 'cool',
        defaultColor: '#6366F1',
        defaultSize: 94,
        hint: 'canvas',
        svg: `
            <path d="M0,-6 L-8,-20 L-12,-4 Q-28,-22 -46,-12 Q-34,0 -36,16 Q-22,6 -16,18 Q-8,8 0,20 Q8,8 16,18 Q22,6 36,16 Q34,0 46,-12 Q28,-22 12,-4 L8,-20 Z" fill="#0F172A" stroke="__C__" stroke-width="2.2" stroke-linejoin="round"/>
            <circle cx="-4" cy="-2" r="2" fill="__C__"/><circle cx="4" cy="-2" r="2" fill="__C__"/>
        `
    },
    {
        id: 'music_equalizer',
        label: 'Equalizer Musik',
        category: 'cool',
        defaultColor: '#14B8A6',
        defaultSize: 80,
        hint: 'canvas',
        svg: `
            <g fill="__C__" stroke="#FFFFFF" stroke-opacity="0.35" stroke-width="1">
                <rect x="-38" y="-8" width="9" height="44" rx="4.5"/>
                <rect x="-23" y="-26" width="9" height="62" rx="4.5"/>
                <rect x="-8" y="-38" width="9" height="74" rx="4.5"/>
                <rect x="7" y="-18" width="9" height="54" rx="4.5"/>
                <rect x="22" y="-32" width="9" height="68" rx="4.5"/>
            </g>
        `
    },
    {
        id: 'controller_pad',
        label: 'Stik Game',
        category: 'cool',
        defaultColor: '#38BDF8',
        defaultSize: 84,
        hint: 'canvas',
        svg: `
            <path d="M-24,-18 H24 C36,-18 44,4 40,20 C36,30 26,32 18,22 L10,12 H-10 L-18,22 C-26,32 -36,30 -40,20 C-44,4 -36,-18 -24,-18 Z" fill="#0F172A" stroke="__C__" stroke-width="2.6" stroke-linejoin="round"/>
            <path d="M-24,-4 V8 M-30,2 H-18" stroke="#FFFFFF" stroke-width="3.2" stroke-linecap="round"/>
            <circle cx="22" cy="-2" r="3.4" fill="__C__"/>
            <circle cx="29" cy="4" r="3.4" fill="#F472B6"/>
            <circle cx="15" cy="4" r="3.4" fill="#FACC15"/>
            <circle cx="22" cy="10" r="3.4" fill="#4ADE80"/>
        `
    },
    {
        id: 'energy_atom',
        label: 'Orbit Atom',
        category: 'cool',
        defaultColor: '#22D3EE',
        defaultSize: 78,
        hint: 'canvas',
        svg: `
            <ellipse cx="0" cy="0" rx="40" ry="15" fill="none" stroke="__C__" stroke-width="2.6"/>
            <ellipse cx="0" cy="0" rx="40" ry="15" transform="rotate(60)" fill="none" stroke="__C__" stroke-width="2.6"/>
            <ellipse cx="0" cy="0" rx="40" ry="15" transform="rotate(-60)" fill="none" stroke="__C__" stroke-width="2.6"/>
            <circle cx="0" cy="0" r="7.5" fill="#FFFFFF" stroke="__C__" stroke-width="2.4"/>
            <circle cx="38" cy="0" r="3.5" fill="#FFFFFF"/>
        `
    },
    {
        id: 'bolt_wings',
        label: 'Sayap Kilat',
        category: 'cool',
        defaultColor: '#FACC15',
        defaultSize: 102,
        hint: 'canvas',
        svg: `
            <path d="M-12,-4 L-44,-22 L-36,-6 L-44,4 L-26,6 L-30,16 L-12,10 Z" fill="#1E293B" stroke="__C__" stroke-width="2" stroke-linejoin="round"/>
            <path d="M12,-4 L44,-22 L36,-6 L44,4 L26,6 L30,16 L12,10 Z" fill="#1E293B" stroke="__C__" stroke-width="2" stroke-linejoin="round"/>
            <polygon points="4,-28 -14,2 -1,2 -6,28 14,-2 1,-2" fill="__C__" stroke="#FFFFFF" stroke-width="1.6" stroke-linejoin="round"/>
        `
    },
    // ==================== ITEM EKSKLUSIF TOKO ====================
    {
        id: 'couple_rings',
        label: 'Cincin Kembar',
        category: 'cute',
        defaultColor: '#FDE68A',
        defaultSize: 78,
        hint: 'canvas',
        shopOnly: true,
        shopId: 'sticker:couple_rings',
        price: 75000,
        svg: `
            <circle cx="-13" cy="6" r="20" fill="none" stroke="__C__" stroke-width="6.5"/>
            <circle cx="13" cy="6" r="20" fill="none" stroke="#F9A8D4" stroke-width="6.5"/>
            <path d="M0,-24 C-3,-28 -11,-28 -11,-21 C-11,-15 -3,-10 0,-7 C3,-10 11,-15 11,-21 C11,-28 3,-28 0,-24 Z" fill="#FB7185" stroke="#FFF1F2" stroke-width="1.8"/>
            <circle cx="-24" cy="-16" r="2.6" fill="#FFFFFF"/>
            <circle cx="26" cy="-12" r="2.2" fill="#FFFFFF"/>
        `
    },
    {
        id: 'butterfly_aura',
        label: 'Kupu-Kupu Kristal',
        category: 'cute',
        defaultColor: '#C084FC',
        defaultSize: 88,
        hint: 'canvas',
        shopOnly: true,
        shopId: 'sticker:butterfly_aura',
        price: 100000,
        svg: `
            <path d="M-2,0 C-18,-36 -48,-30 -42,-4 C-38,12 -18,12 -2,4 Z" fill="__C__" fill-opacity="0.8" stroke="#FFFFFF" stroke-width="1.8"/>
            <path d="M2,0 C18,-36 48,-30 42,-4 C38,12 18,12 2,4 Z" fill="__C__" fill-opacity="0.8" stroke="#FFFFFF" stroke-width="1.8"/>
            <path d="M-2,6 C-24,10 -34,30 -16,36 C-6,38 -2,24 -2,6 Z" fill="#F9A8D4" fill-opacity="0.85" stroke="#FFFFFF" stroke-width="1.5"/>
            <path d="M2,6 C24,10 34,30 16,36 C6,38 2,24 2,6 Z" fill="#F9A8D4" fill-opacity="0.85" stroke="#FFFFFF" stroke-width="1.5"/>
            <ellipse cx="0" cy="8" rx="3.2" ry="18" fill="#1E1B4B" stroke="#FFFFFF" stroke-width="1"/>
            <path d="M-2,-10 Q-10,-26 -18,-28 M2,-10 Q10,-26 18,-28" fill="none" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round"/>
            <circle cx="-24" cy="-12" r="3" fill="#FFFFFF" fill-opacity="0.7"/>
            <circle cx="24" cy="-12" r="3" fill="#FFFFFF" fill-opacity="0.7"/>
        `
    },
    {
        id: 'angel_wings',
        label: 'Sayap Malaikat',
        category: 'cute',
        defaultColor: '#F8FAFC',
        defaultSize: 112,
        hint: 'canvas',
        shopOnly: true,
        shopId: 'sticker:angel_wings',
        price: 120000,
        svg: `
            <path d="M-10,2 C-24,-24 -44,-26 -46,-10 C-48,2 -36,8 -42,16 C-34,20 -26,16 -30,26 C-20,26 -12,18 -10,12 Z" fill="__C__" stroke="#FBCFE8" stroke-width="2" stroke-linejoin="round"/>
            <path d="M10,2 C24,-24 44,-26 46,-10 C48,2 36,8 42,16 C34,20 26,16 30,26 C20,26 12,18 10,12 Z" fill="__C__" stroke="#FBCFE8" stroke-width="2" stroke-linejoin="round"/>
            <path d="M-16,-6 Q-28,-12 -36,-6 M16,-6 Q28,-12 36,-6" fill="none" stroke="#F472B6" stroke-opacity="0.45" stroke-width="1.6" stroke-linecap="round"/>
            <ellipse cx="0" cy="-24" rx="16" ry="5" fill="none" stroke="#FDE68A" stroke-width="2.6"/>
        `
    },
    {
        id: 'phantom_flame',
        label: 'Api Biru Phantom',
        category: 'cool',
        defaultColor: '#22D3EE',
        defaultSize: 82,
        hint: 'canvas',
        shopOnly: true,
        shopId: 'sticker:phantom_flame',
        price: 110000,
        svg: `
            <path d="M0,-44 C18,-22 34,-6 30,18 C27,34 15,44 0,44 C-15,44 -27,34 -30,18 C-34,-2 -20,-18 -10,-24 C-14,-10 -6,-6 -4,-14 C-4,-28 -2,-36 0,-44 Z" fill="__C__" stroke="#E0F2FE" stroke-width="1.8" stroke-linejoin="round"/>
            <path d="M0,-14 C10,0 18,12 14,24 C11,34 6,38 0,38 C-6,38 -11,34 -14,24 C-18,12 -10,0 0,-14 Z" fill="#0EA5E9"/>
            <path d="M0,4 C6,14 9,22 6,29 C4,34 2,35 0,35 C-2,35 -4,34 -6,29 C-9,22 -6,14 0,4 Z" fill="#F0F9FF"/>
        `
    },
    {
        id: 'samurai_katana',
        label: 'Katana Neon',
        category: 'cool',
        defaultColor: '#5EEAD4',
        defaultSize: 102,
        hint: 'canvas',
        shopOnly: true,
        shopId: 'sticker:samurai_katana',
        price: 150000,
        svg: `
            <g transform="rotate(-42)">
                <path d="M-3,-46 L4,-40 L4,14 L-3,14 Z" fill="#F8FAFC" stroke="__C__" stroke-width="2"/>
                <line x1="1" y1="-38" x2="1" y2="12" stroke="__C__" stroke-width="1.8" stroke-opacity="0.8"/>
                <rect x="-12" y="14" width="24" height="5" rx="2" fill="__C__" stroke="#0F172A" stroke-width="1.2"/>
                <rect x="-4" y="19" width="8" height="25" rx="2" fill="#0F172A" stroke="__C__" stroke-width="1.6"/>
                <path d="M-4,24 L4,28 M-4,31 L4,35 M-4,38 L4,42" stroke="__C__" stroke-width="1.4"/>
            </g>
        `
    },
    {
        id: 'golden_dragon',
        label: 'Emblem Naga Emas',
        category: 'cool',
        defaultColor: '#FACC15',
        defaultSize: 92,
        hint: 'canvas',
        shopOnly: true,
        shopId: 'sticker:golden_dragon',
        price: 220000,
        svg: `
            <circle cx="0" cy="0" r="38" fill="#18120A" stroke="__C__" stroke-width="3.2"/>
            <circle cx="0" cy="0" r="31" fill="none" stroke="#FEF08A" stroke-opacity="0.45" stroke-width="1.4" stroke-dasharray="6 4"/>
            <path d="M-18,16 C-26,0 -18,-22 4,-24 C18,-26 24,-14 14,-8 C6,-4 -2,-10 -6,-2 C-10,6 4,12 16,6 C22,3 24,14 12,22 C0,28 -12,24 -18,16 Z" fill="__C__" stroke="#FEF9C3" stroke-width="1.4" stroke-linejoin="round"/>
            <circle cx="8" cy="-16" r="2.6" fill="#0F172A"/>
            <path d="M18,-20 L26,-28 M12,-24 L18,-32" stroke="__C__" stroke-width="2.4" stroke-linecap="round"/>
        `
    }
];

export const STICKER_MAP = new Map(STICKER_CATALOG.map((s) => [s.id, s]));

export function renderStickerInnerSvg(type, colorOverride = '') {
    const def = STICKER_MAP.get(type);
    if (!def) return '';
    const safeColor = /^#[0-9a-fA-F]{3,6}$/.test(String(colorOverride || '').trim())
        ? String(colorOverride).trim().toUpperCase()
        : def.defaultColor;
    return def.svg.replaceAll('__C__', safeColor);
}

export function buildPlacedStickersSvg(stickers = []) {
    if (!Array.isArray(stickers) || stickers.length === 0) return '';
    return stickers.map((st) => {
        const inner = renderStickerInnerSvg(st.type, st.color);
        if (!inner) return '';
        const scale = (Number(st.size) || 64) / 100;
        const sx = st.flipX ? -scale : scale;
        const rot = Number(st.rotate) || 0;
        const op = Math.max(0.05, Math.min(1, Number(st.opacity ?? 1)));
        const x = Number(st.x) || 0;
        const y = Number(st.y) || 0;
        return `<g transform="translate(${x} ${y}) rotate(${rot}) scale(${sx} ${scale})" opacity="${op}">${inner}</g>`;
    }).join('');
}

// ==================== AMBIENT OVERLAYS ====================

export function buildAmbientSakuraSvg(width, height) {
    const petals = [
        [72, 62, 11, -24, 0.72], [186, 48, 8, 35, 0.6], [312, 84, 10, -50, 0.52],
        [456, 38, 7, 18, 0.65], [612, 74, 12, -12, 0.58], [768, 52, 9, 44, 0.7],
        [858, 128, 11, -38, 0.68], [824, 294, 8, 28, 0.55], [708, 386, 10, -18, 0.5],
        [248, 372, 9, 42, 0.58], [94, 344, 11, -30, 0.64], [534, 396, 8, 16, 0.48],
        [374, 146, 6, -42, 0.42], [876, 224, 7, 60, 0.52], [44, 198, 9, 22, 0.56]
    ].filter(([x, y]) => x < width && y < height);
    return petals.map(([x, y, s, rot, op]) =>
        `<path d="M0,${-s} C${s * 0.8},${-s * 0.4} ${s * 0.9},${s * 0.6} 0,${s} C${-s * 0.9},${s * 0.6} ${-s * 0.8},${-s * 0.4} 0,${-s * 0.68} L0,${-s * 0.35} Z" transform="translate(${x} ${y}) rotate(${rot})" fill="#FBCFE8" fill-opacity="${op}" stroke="#F472B6" stroke-opacity="${op * 0.5}" stroke-width="0.6"/>`
    ).join('');
}

export function buildAmbientSparklesSvg(width, height, color = '#FDE68A') {
    const stars = [
        [68, 96, 10, 0.82], [224, 62, 6, 0.72], [352, 54, 5, 0.58],
        [542, 66, 7.5, 0.65], [728, 86, 6, 0.68], [848, 92, 11, 0.85],
        [878, 178, 5, 0.55], [818, 362, 7.5, 0.68], [268, 346, 6.5, 0.6],
        [56, 368, 8, 0.75], [468, 386, 5.5, 0.52], [182, 392, 4.5, 0.55]
    ].filter(([x, y]) => x < width && y < height);
    return stars.map(([cx, cy, s, op]) => {
        const i = s * 0.25;
        return `<path d="M${cx},${cy - s} Q${cx + i},${cy - i} ${cx + s},${cy} Q${cx + i},${cy + i} ${cx},${cy + s} Q${cx - i},${cy + i} ${cx - s},${cy} Q${cx - i},${cy - i} ${cx},${cy - s} Z" fill="${color}" fill-opacity="${op}"/>`;
    }).join('');
}

export function buildAmbientHeartsSvg(width, height) {
    const hearts = [
        [74, 134, 9, -18, 0.34], [242, 86, 7, 15, 0.28], [412, 66, 6, -12, 0.22],
        [692, 72, 8, 22, 0.28], [854, 154, 10, 14, 0.34], [834, 342, 7, -20, 0.25],
        [66, 356, 8, -14, 0.3], [276, 384, 6, 18, 0.22], [588, 388, 7, -10, 0.2]
    ].filter(([x, y]) => x < width && y < height);
    return hearts.map(([x, y, s, rot, op]) =>
        `<path d="M0,${s} C${-s * 0.2},${s * 0.8} ${-s},${s * 0.2} ${-s},${-s * 0.3} C${-s},${-s * 0.85} ${-s * 0.4},${-s} 0,${-s * 0.45} C${s * 0.4},${-s} ${s},${-s * 0.85} ${s},${-s * 0.3} C${s},${s * 0.2} ${s * 0.2},${s * 0.8} 0,${s} Z" transform="translate(${x} ${y}) rotate(${rot})" fill="#F472B6" fill-opacity="${op}"/>`
    ).join('');
}

export function buildAmbientLaceCornersSvg(width, height, color = '#FBCFE8') {
    const corner = (tx, ty, sx, sy) => `
        <g transform="translate(${tx} ${ty}) scale(${sx} ${sy})" stroke="${color}" stroke-opacity="0.48" fill="none" stroke-width="1.5">
            <path d="M12,68 Q12,12 68,12"/>
            <path d="M12,50 Q26,50 26,36 Q26,26 36,26 Q50,26 50,12"/>
            <circle cx="24" cy="24" r="3" fill="${color}" fill-opacity="0.5"/>
            <circle cx="14" cy="36" r="2" fill="${color}" fill-opacity="0.45"/>
            <circle cx="36" cy="14" r="2" fill="${color}" fill-opacity="0.45"/>
            <path d="M22,68 Q16,60 22,52 M52,22 Q60,16 68,22"/>
        </g>`;
    return [
        corner(0, 0, 1, 1),
        corner(width, 0, -1, 1),
        corner(0, height, 1, -1),
        corner(width, height, -1, -1)
    ].join('');
}

export function buildAmbientTechCornersSvg(width, height, color = '#5EEAD4') {
    const corner = (tx, ty, sx, sy) => `
        <g transform="translate(${tx} ${ty}) scale(${sx} ${sy})" fill="none" stroke="${color}" stroke-opacity="0.7">
            <path d="M12,54 V12 H54" stroke-width="2.5"/>
            <path d="M18,38 V18 H38" stroke-width="1.2" stroke-opacity="0.45"/>
            <line x1="60" y1="12" x2="78" y2="12" stroke-width="2"/>
            <line x1="84" y1="12" x2="90" y2="12" stroke-width="2" stroke-opacity="0.5"/>
            <circle cx="12" cy="62" r="2" fill="${color}" stroke="none"/>
        </g>`;
    return [
        corner(0, 0, 1, 1),
        corner(width, 0, -1, 1),
        corner(0, height, 1, -1),
        corner(width, height, -1, -1)
    ].join('');
}

export function buildAmbientSpeedLinesSvg(width, height, color = '#FFFFFF') {
    const lines = [
        [180, 0, 20, height, 1.4, 0.08],
        [240, 0, 75, height, 0.9, 0.06],
        [510, 0, 340, height, 2.2, 0.05],
        [640, 0, 465, height, 1.1, 0.08],
        [790, 0, 610, height, 1.8, 0.07],
        [width + 40, 60, width - 210, height, 2.6, 0.06],
        [width + 20, 180, width - 120, height, 1.2, 0.08]
    ];
    return lines.map(([x1, y1, x2, y2, sw, op]) =>
        `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-opacity="${op}" stroke-width="${sw}"/>`
    ).join('');
}

export function buildAmbientStarfieldSvg(width, height) {
    const stars = [
        [48, 38, 1.4, 0.7], [118, 86, 0.9, 0.5], [192, 42, 1.6, 0.85], [284, 72, 1.1, 0.6],
        [366, 28, 1.3, 0.75], [442, 92, 0.9, 0.45], [526, 48, 1.8, 0.8], [612, 82, 1.0, 0.5],
        [698, 36, 1.5, 0.75], [776, 68, 1.1, 0.6], [858, 46, 1.7, 0.85], [886, 134, 1.2, 0.55],
        [818, 198, 0.9, 0.45], [872, 268, 1.5, 0.7], [794, 342, 1.2, 0.6], [684, 378, 1.0, 0.5],
        [548, 358, 1.3, 0.6], [392, 382, 0.9, 0.45], [254, 364, 1.4, 0.65], [108, 348, 1.1, 0.55],
        [42, 248, 1.3, 0.65], [76, 184, 0.9, 0.45], [328, 148, 1.0, 0.42], [652, 152, 1.2, 0.48]
    ].filter(([x, y]) => x < width && y < height);
    const shooting = `
        <line x1="742" y1="62" x2="824" y2="28" stroke="#E0F2FE" stroke-opacity="0.45" stroke-width="1.6" stroke-linecap="round"/>
        <circle cx="742" cy="62" r="2.2" fill="#FFFFFF" fill-opacity="0.9"/>
    `;
    return stars.map(([x, y, r, op]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#FFFFFF" fill-opacity="${op}"/>`).join('') + shooting;
}
