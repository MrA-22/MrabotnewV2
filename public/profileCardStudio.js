(function () {
  const CARD_W = 920;
  const CARD_H = 460;

  const ELEMENTS_META = [
    { key: 'avatar', label: 'Foto Profil', kind: 'avatar' },
    { key: 'name', label: 'Nama', kind: 'text' },
    { key: 'badge', label: 'Lencana Role', kind: 'badge' },
    { key: 'meta', label: 'Umur & Status', kind: 'text' },
    { key: 'eyebrow', label: 'Label Atas Kiri', kind: 'text' },
    { key: 'brand', label: 'Label Brand Kanan', kind: 'text' },
    { key: 'stat1', label: 'Kotak Saldo', kind: 'stat' },
    { key: 'stat2', label: 'Kotak Limit', kind: 'stat' },
    { key: 'xpBar', label: 'Bar Progress XP', kind: 'xpBar' },
    { key: 'footer', label: 'Teks Footer', kind: 'text' }
  ];

  function esc(str) {
    return String(str ?? '').replace(/[<>&'"]/g, (c) => ({
      '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&#39;', '"': '&quot;'
    }[c]));
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function genUid() {
    return 'st_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  }

  // Ambient SVG builders mirrored for instant live preview (1:1 with server lib/profileCardStickers.js)
  function buildAmbientSakura(width, height) {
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

  function buildAmbientSparkles(width, height, color) {
    const c = color || '#FDE68A';
    const stars = [
      [68, 96, 10, 0.82], [224, 62, 6, 0.72], [352, 54, 5, 0.58],
      [542, 66, 7.5, 0.65], [728, 86, 6, 0.68], [848, 92, 11, 0.85],
      [878, 178, 5, 0.55], [818, 362, 7.5, 0.68], [268, 346, 6.5, 0.6],
      [56, 368, 8, 0.75], [468, 386, 5.5, 0.52], [182, 392, 4.5, 0.55]
    ].filter(([x, y]) => x < width && y < height);
    return stars.map(([cx, cy, s, op]) => {
      const i = s * 0.25;
      return `<path d="M${cx},${cy - s} Q${cx + i},${cy - i} ${cx + s},${cy} Q${cx + i},${cy + i} ${cx},${cy + s} Q${cx - i},${cy + i} ${cx - s},${cy} Q${cx - i},${cy - i} ${cx},${cy - s} Z" fill="${c}" fill-opacity="${op}"/>`;
    }).join('');
  }

  function buildAmbientHearts(width, height) {
    const hearts = [
      [74, 134, 9, -18, 0.34], [242, 86, 7, 15, 0.28], [412, 66, 6, -12, 0.22],
      [692, 72, 8, 22, 0.28], [854, 154, 10, 14, 0.34], [834, 342, 7, -20, 0.25],
      [66, 356, 8, -14, 0.3], [276, 384, 6, 18, 0.22], [588, 388, 7, -10, 0.2]
    ].filter(([x, y]) => x < width && y < height);
    return hearts.map(([x, y, s, rot, op]) =>
      `<path d="M0,${s} C${-s * 0.2},${s * 0.8} ${-s},${s * 0.2} ${-s},${-s * 0.3} C${-s},${-s * 0.85} ${-s * 0.4},${-s} 0,${-s * 0.45} C${s * 0.4},${-s} ${s},${-s * 0.85} ${s},${-s * 0.3} C${s},${s * 0.2} ${s * 0.2},${s * 0.8} 0,${s} Z" transform="translate(${x} ${y}) rotate(${rot})" fill="#F472B6" fill-opacity="${op}"/>`
    ).join('');
  }

  function buildAmbientLaceCorners(width, height, color) {
    const c = color || '#FBCFE8';
    const corner = (tx, ty, sx, sy) => `
      <g transform="translate(${tx} ${ty}) scale(${sx} ${sy})" stroke="${c}" stroke-opacity="0.48" fill="none" stroke-width="1.5">
        <path d="M12,68 Q12,12 68,12"/>
        <path d="M12,50 Q26,50 26,36 Q26,26 36,26 Q50,26 50,12"/>
        <circle cx="24" cy="24" r="3" fill="${c}" fill-opacity="0.5"/>
        <circle cx="14" cy="36" r="2" fill="${c}" fill-opacity="0.45"/>
        <circle cx="36" cy="14" r="2" fill="${c}" fill-opacity="0.45"/>
        <path d="M22,68 Q16,60 22,52 M52,22 Q60,16 68,22"/>
      </g>`;
    return corner(0, 0, 1, 1) + corner(width, 0, -1, 1) + corner(0, height, 1, -1) + corner(width, height, -1, -1);
  }

  function buildAmbientTechCorners(width, height, color) {
    const c = color || '#5EEAD4';
    const corner = (tx, ty, sx, sy) => `
      <g transform="translate(${tx} ${ty}) scale(${sx} ${sy})" fill="none" stroke="${c}" stroke-opacity="0.7">
        <path d="M12,54 V12 H54" stroke-width="2.5"/>
        <path d="M18,38 V18 H38" stroke-width="1.2" stroke-opacity="0.45"/>
        <line x1="60" y1="12" x2="78" y2="12" stroke-width="2"/>
        <line x1="84" y1="12" x2="90" y2="12" stroke-width="2" stroke-opacity="0.5"/>
        <circle cx="12" cy="62" r="2" fill="${c}" stroke="none"/>
      </g>`;
    return corner(0, 0, 1, 1) + corner(width, 0, -1, 1) + corner(0, height, 1, -1) + corner(width, height, -1, -1);
  }

  function buildAmbientSpeedLines(width, height, color) {
    const c = color || '#FFFFFF';
    const lines = [
      [180, 0, 20, height, 1.4, 0.08], [240, 0, 75, height, 0.9, 0.06],
      [510, 0, 340, height, 2.2, 0.05], [640, 0, 465, height, 1.1, 0.08],
      [790, 0, 610, height, 1.8, 0.07], [width + 40, 60, width - 210, height, 2.6, 0.06],
      [width + 20, 180, width - 120, height, 1.2, 0.08]
    ];
    return lines.map(([x1, y1, x2, y2, sw, op]) =>
      `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${c}" stroke-opacity="${op}" stroke-width="${sw}"/>`
    ).join('');
  }

  function buildAmbientStarfield(width, height) {
    const stars = [
      [48, 38, 1.4, 0.7], [118, 86, 0.9, 0.5], [192, 42, 1.6, 0.85], [284, 72, 1.1, 0.6],
      [366, 28, 1.3, 0.75], [442, 92, 0.9, 0.45], [526, 48, 1.8, 0.8], [612, 82, 1.0, 0.5],
      [698, 36, 1.5, 0.75], [776, 68, 1.1, 0.6], [858, 46, 1.7, 0.85], [886, 134, 1.2, 0.55],
      [818, 198, 0.9, 0.45], [872, 268, 1.5, 0.7], [794, 342, 1.2, 0.6], [684, 378, 1.0, 0.5],
      [548, 358, 1.3, 0.6], [392, 382, 0.9, 0.45], [254, 364, 1.4, 0.65], [108, 348, 1.1, 0.55],
      [42, 248, 1.3, 0.65], [76, 184, 0.9, 0.45], [328, 148, 1.0, 0.42], [652, 152, 1.2, 0.48]
    ].filter(([x, y]) => x < width && y < height);
    return stars.map(([x, y, r, op]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#FFFFFF" fill-opacity="${op}"/>`).join('')
      + `<line x1="742" y1="62" x2="824" y2="28" stroke="#E0F2FE" stroke-opacity="0.45" stroke-width="1.6" stroke-linecap="round"/>`
      + `<circle cx="742" cy="62" r="2.2" fill="#FFFFFF" fill-opacity="0.9"/>`;
  }

  function createProfileCardStudio(opts) {
    const container = document.getElementById(opts.containerId);
    if (!container) return null;

    const state = {
      mode: opts.mode === 'owner' ? 'owner' : 'user',
      scope: opts.mode === 'owner' ? 'default_user' : 'bot',
      botName: 'Stevia',
      design: null,
      customBgDataUrl: '',
      presets: [],
      fonts: [],
      stickersCatalog: [],
      stickerCategories: [{ id: 'all', label: 'Semua' }],
      maxStickers: 20,
      bots: [],
      selectedEl: 'avatar',
      selectedStickerUid: '',
      stickerCat: 'all',
      presetFilter: 'all',
      subTab: 'bg',
      dragging: null,
      busy: false,
      confirmReset: false,
      previewModalUrl: '',
      userRegistered: true,
      userSaldo: 0,
      userDailyStreak: 0,
      unlockedShopItems: [],
      pendingBuy: null,
      buyingItem: false
    };

    const apiFetch = opts.apiFetch;
    const toast = opts.toast || (() => {});

    function isOwnerScope() {
      return state.mode === 'owner' && state.scope === 'owner';
    }

    function fmtRp(val) {
      return 'Rp ' + Math.max(0, Math.floor(Number(val) || 0)).toLocaleString('id-ID');
    }

    function isShopUnlocked(shopId) {
      if (!shopId) return true;
      if (state.mode === 'owner') return true;
      return state.unlockedShopItems.includes(shopId);
    }

    function renderPendingBuyBanner() {
      const item = state.pendingBuy;
      if (!item || state.mode === 'owner') return '';
      const enough = state.userRegistered && state.userSaldo >= (Number(item.price) || 0);
      return `<div class="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 space-y-2">
        <div class="text-[11px] text-amber-100">
          <span class="font-semibold">${esc(item.label)}</span> — Item Toko (<span class="font-semibold text-amber-300">${fmtRp(item.price)}</span>)
        </div>
        <p class="text-[10px] text-zinc-300">${
          !state.userRegistered
            ? 'Akun WhatsApp belum terdaftar. Ketik !daftar Nama | Umur dulu di WA.'
            : (enough
                ? `Saldo kamu: ${fmtRp(state.userSaldo)}. Klik beli untuk membuka permanen.`
                : `Saldo kamu kurang (${fmtRp(state.userSaldo)}). Klaim !daily atau main game di WA!`)
        }</p>
        <div class="flex items-center gap-1.5">
          ${enough ? `<button type="button" data-action="confirm-buy" ${state.buyingItem ? 'disabled' : ''} class="px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-400 text-[10px] font-semibold text-zinc-950">${state.buyingItem ? 'Membeli...' : 'Beli Sekarang'}</button>` : ''}
          <button type="button" data-action="cancel-buy" class="px-2.5 py-1 rounded border border-[#2A2E33] bg-[#131517] text-[10px] text-zinc-300 hover:text-white">Tutup</button>
        </div>
      </div>`;
    }

    function stickerMap(type) {
      return state.stickersCatalog.find((s) => s.id === type) || null;
    }

    function renderStickerInner(type, color) {
      const def = stickerMap(type);
      if (!def) return '';
      const safeColor = /^#[0-9a-fA-F]{3,6}$/.test(String(color || '').trim())
        ? String(color).trim().toUpperCase()
        : def.defaultColor;
      return def.svg.replaceAll('__C__', safeColor);
    }

    function getSample() {
      const isOwner = state.mode === 'owner' && state.scope === 'owner';
      if (isOwner) {
        return {
          name: 'Mr. A',
          umur: '24 tahun',
          status: 'Lajang',
          saldo: 'Rp 99 Sekstiliun',
          limit: '∞ Unlimited',
          badge: 'Owner · MAX',
          xpLabel: 'MAX XP (100%)',
          xpPercent: 100,
          eyebrow: 'PROFIL OWNER',
          brand: String(state.botName || 'STEVIA').toUpperCase(),
          footer: `Owner Resmi ${state.botName || 'Stevia'} · Status Akses Penuh`
        };
      }
      return {
        name: `Pengguna ${state.botName || 'Stevia'}`,
        umur: '21 tahun',
        status: 'Lajang',
        saldo: 'Rp 1.250.000',
        limit: '42 Limit',
        badge: 'Petarung · Lv. 4',
        xpLabel: '35 / 50 XP (70%)',
        xpPercent: 70,
        eyebrow: 'PROFIL PENGGUNA',
        brand: String(state.botName || 'STEVIA').toUpperCase(),
        footer: 'Aktif chat, pakai command, !mancing & !lmclaim untuk naik XP'
      };
    }

    function buildUrl(path, withScope) {
      const base = state.mode === 'owner' ? '/api/owner/profile-card' : '/api/user/profile-card';
      if (!withScope || state.mode !== 'owner') return base + path;
      const sep = path.includes('?') ? '&' : '?';
      return `${base}${path}${sep}scope=${encodeURIComponent(state.scope)}`;
    }

    async function load(nextScope) {
      if (nextScope && state.mode === 'owner') state.scope = nextScope;
      state.busy = true;
      state.confirmReset = false;
      state.selectedStickerUid = '';
      renderShell();
      try {
        const res = await apiFetch(buildUrl('', true));
        if (!res?.ok) throw new Error(res?.error || 'Gagal memuat desain profil card.');
        state.design = clone(res.design);
        if (!Array.isArray(state.design.stickers)) state.design.stickers = [];
        state.customBgDataUrl = res.customBgDataUrl || '';
        state.presets = Array.isArray(res.presets) ? res.presets : [];
        state.fonts = Array.isArray(res.fonts) ? res.fonts : [];
        state.stickersCatalog = Array.isArray(res.stickers) ? res.stickers : [];
        state.stickerCategories = Array.isArray(res.stickerCategories) && res.stickerCategories.length
          ? res.stickerCategories
          : [{ id: 'all', label: 'Semua' }, { id: 'cute', label: 'Lucu & Feminin' }, { id: 'cool', label: 'Keren' }];
        state.maxStickers = Number(res.maxStickers) || 20;
        state.bots = Array.isArray(res.bots) ? res.bots : [];
        state.userRegistered = res.userRegistered !== false;
        state.userSaldo = Number(res.userSaldo) || 0;
        state.userDailyStreak = Number(res.userDailyStreak) || 0;
        state.unlockedShopItems = Array.isArray(res.unlockedShopItems) ? res.unlockedShopItems : [];
        state.pendingBuy = null;
        state.botName = res.botName || 'Stevia';
        if (state.mode === 'owner' && state.scope.startsWith('bot:')) {
          const bId = state.scope.slice(4);
          const found = state.bots.find((b) => b.id === bId);
          if (found) state.botName = found.botName || 'Stevia';
        }
        state.busy = false;
        renderShell();
      } catch (err) {
        state.busy = false;
        container.innerHTML = `<div class="rounded-xl border border-rose-500/30 bg-rose-500/10 p-5 text-sm text-rose-200">${esc(err.message || 'Gagal memuat editor.')}</div>`;
      }
    }

    function renderGridLines(step = 36) {
      let out = '';
      for (let x = step; x < CARD_W; x += step) {
        out += `<line x1="${x}" y1="0" x2="${x}" y2="${CARD_H}" stroke="#FFFFFF" stroke-opacity="0.045" stroke-width="1"/>`;
      }
      for (let y = step; y < CARD_H; y += step) {
        out += `<line x1="0" y1="${y}" x2="${CARD_W}" y2="${y}" stroke="#FFFFFF" stroke-opacity="0.045" stroke-width="1"/>`;
      }
      return out;
    }

    function renderPreviewSvg() {
      const cfg = state.design;
      if (!cfg) return '';
      const s = getSample();
      const sel = state.selectedEl;
      const selSt = state.selectedStickerUid;
      const r = cfg.cornerRadius;
      const av = cfg.avatar;
      const avR = av.size / 2;
      const scale = avR / 74;

      const isBgImg = Boolean(state.customBgDataUrl && cfg.customBgFile);
      const isCastle = isOwnerScope() && cfg.bgPreset === 'royal_castle' && !isBgImg;

      let bgLayer = '';
      if (isBgImg) {
        bgLayer += `<image href="${esc(state.customBgDataUrl)}" x="0" y="0" width="${CARD_W}" height="${CARD_H}" preserveAspectRatio="xMidYMid slice"/>`;
      } else {
        bgLayer += `<rect width="${CARD_W}" height="${CARD_H}" rx="${r}" fill="${cfg.bgPreset === 'solid' ? cfg.bgStart : 'url(#pvBg)'}"/>`;
      }

      if (isCastle) {
        bgLayer += `
          <path d="M276,460 L276,162 Q276,58 446,24 Q616,58 616,162 L616,460 Z" fill="#080B12" fill-opacity="0.65"/>
          <path d="M276,460 L276,162 Q276,58 446,24 Q616,58 616,162 L616,460" fill="none" stroke="#334155" stroke-opacity="0.45" stroke-width="5"/>
          <path d="M642,460 L642,174 Q642,84 764,46 Q886,84 886,174 L886,460 Z" fill="#080B12" fill-opacity="0.65"/>
          <path d="M642,460 L642,174 Q642,84 764,46 Q886,84 886,174 L886,460" fill="none" stroke="#475569" stroke-opacity="0.4" stroke-width="4"/>
          <path d="M22,74 L58,74 L58,284 L40,266 L22,284 Z" fill="#6B1020" stroke="#B45309" stroke-width="1.3"/>
          <path d="M852,78 L892,78 L892,302 L872,282 L852,302 Z" fill="#6B1020" stroke="#B45309" stroke-width="1.3"/>
          <rect x="256" y="0" width="24" height="460" fill="#182030" fill-opacity="0.88"/>
          <rect x="614" y="0" width="24" height="460" fill="#182030" fill-opacity="0.72"/>
          <circle cx="268" cy="112" r="78" fill="#F59E0B" fill-opacity="0.16"/>
          <circle cx="626" cy="112" r="68" fill="#F59E0B" fill-opacity="0.14"/>
          <path d="M268,94 Q276,108 273,124 Q268,131 263,124 Q260,108 268,94 Z" fill="#F97316"/>
          <path d="M626,95 Q633,108 630,123 Q626,129 622,123 Q619,108 626,95 Z" fill="#F97316"/>
        `;
      } else if (isOwnerScope() && cfg.showCastleArches) {
        bgLayer += `
          <path d="M276,460 L276,162 Q276,58 446,24 Q616,58 616,162 L616,460" fill="none" stroke="#FFFFFF" stroke-opacity="0.09" stroke-width="5"/>
          <path d="M642,460 L642,174 Q642,84 764,46 Q886,84 886,174 L886,460" fill="none" stroke="#FFFFFF" stroke-opacity="0.08" stroke-width="4"/>
        `;
      }

      if (cfg.showGridLines) bgLayer += renderGridLines(36);
      if (cfg.showGlow) {
        bgLayer += `<circle cx="${av.x}" cy="${av.y}" r="180" fill="url(#pvGlow)"/>`;
        bgLayer += `<circle cx="${CARD_W - 110}" cy="90" r="165" fill="url(#pvGlow2)"/>`;
      }
      if (cfg.showStarfield) bgLayer += buildAmbientStarfield(CARD_W, CARD_H);
      if (cfg.showSpeedLines) bgLayer += buildAmbientSpeedLines(CARD_W, CARD_H, cfg.borderColor);
      if (cfg.showEmbers) {
        bgLayer += [[82,88,1.5],[218,76,1.8],[276,98,2],[608,92,1.6],[846,118,1.8],[520,82,1.2]]
          .map(([x,y,cr]) => `<circle cx="${x}" cy="${y}" r="${cr}" fill="#FDE68A" fill-opacity="0.65"/>`).join('');
      }
      if (cfg.showSakuraPetals) bgLayer += buildAmbientSakura(CARD_W, CARD_H);
      if (cfg.showSoftHearts) bgLayer += buildAmbientHearts(CARD_W, CARD_H);
      if (cfg.showSparkleStars) bgLayer += buildAmbientSparkles(CARD_W, CARD_H, cfg.glowColor || '#FDE68A');
      if (cfg.showLaceBorder) bgLayer += buildAmbientLaceCorners(CARD_W, CARD_H, cfg.borderColor || '#FBCFE8');
      if (cfg.showTechCorners) bgLayer += buildAmbientTechCorners(CARD_W, CARD_H, cfg.borderColor || '#5EEAD4');
      if (isBgImg && cfg.bgOverlayOpacity > 0) {
        bgLayer += `<rect width="${CARD_W}" height="${CARD_H}" fill="#000000" fill-opacity="${cfg.bgOverlayOpacity}"/>`;
      }
      if (cfg.showFooterBar) {
        bgLayer += `<rect x="0" y="${CARD_H - 54}" width="${CARD_W}" height="54" fill="${cfg.footerBarColor}" fill-opacity="0.72"/>`;
        bgLayer += `<line x1="0" y1="${CARD_H - 54}" x2="${CARD_W}" y2="${CARD_H - 54}" stroke="#FFFFFF" stroke-opacity="0.08" stroke-width="1"/>`;
      }

      let borderLayer = '';
      if (cfg.borderStyle !== 'none' && cfg.borderWidth > 0) {
        if (cfg.borderStyle === 'dashed') {
          borderLayer = `<rect x="${cfg.borderWidth/2+1}" y="${cfg.borderWidth/2+1}" width="${CARD_W-cfg.borderWidth-2}" height="${CARD_H-cfg.borderWidth-2}" rx="${Math.max(0,r-1)}" fill="none" stroke="${cfg.borderColor}" stroke-width="${cfg.borderWidth}" stroke-dasharray="10 6"/>`;
        } else if (cfg.borderStyle === 'double-gold') {
          borderLayer = `<rect x="1.5" y="1.5" width="${CARD_W-3}" height="${CARD_H-3}" rx="${Math.max(0,r-1.5)}" fill="none" stroke="${cfg.borderColor}" stroke-width="${Math.max(1.5,cfg.borderWidth)}"/>
                         <rect x="7" y="7" width="${CARD_W-14}" height="${CARD_H-14}" rx="${Math.max(0,r-5)}" fill="none" stroke="${cfg.borderColor}" stroke-opacity="0.3" stroke-width="1"/>`;
        } else {
          borderLayer = `<rect x="${cfg.borderWidth/2+0.5}" y="${cfg.borderWidth/2+0.5}" width="${CARD_W-cfg.borderWidth-1}" height="${CARD_H-cfg.borderWidth-1}" rx="${Math.max(0,r-1)}" fill="none" stroke="${cfg.borderColor}" stroke-width="${cfg.borderWidth}"/>`;
        }
      }

      const selRing = (key, x, y, w, h) => (!selSt && sel === key)
        ? `<rect x="${x-6}" y="${y-6}" width="${w+12}" height="${h+12}" rx="8" fill="none" stroke="#5EEAD4" stroke-width="2" stroke-dasharray="5 4" pointer-events="none"/>`
        : '';

      const isOwner = state.mode === 'owner' && state.scope === 'owner';
      const avShapeEl = av.shape === 'circle'
        ? `<circle cx="${av.x}" cy="${av.y}" r="${avR}" fill="#1E293B" stroke="${av.ringColor}" stroke-width="${av.ringWidth}"/>`
        : `<rect x="${av.x-avR}" y="${av.y-avR}" width="${av.size}" height="${av.size}" rx="${av.shape==='rounded'?Math.round(av.size*0.2):4}" fill="#1E293B" stroke="${av.ringColor}" stroke-width="${av.ringWidth}"/>`;

      const crownPreview = (isOwnerScope() && av.visible && cfg.showCrown) ? `
        <g transform="translate(${av.x} ${av.y - avR - 4 * scale}) scale(${0.9 * scale})" pointer-events="none">
          <path d="M-44,2 Q-48,-24 -56,-42 L-28,-22 L-22,-48 L-11,-24 L0,-56 L11,-24 L22,-48 L28,-22 L56,-42 Q48,-24 44,2 Q0,10 -44,2 Z" fill="#F59E0B" stroke="#78350F" stroke-width="1.6"/>
          <circle cx="0" cy="-14" r="7" fill="#22D3EE"/>
          <circle cx="-28" cy="-16" r="4.5" fill="#22D3EE"/>
          <circle cx="28" cy="-16" r="4.5" fill="#22D3EE"/>
        </g>` : '';

      const capePreview = (isOwnerScope() && av.visible && cfg.showCape) ? `
        <g pointer-events="none">
          <path d="M${av.x - 62*scale},${av.y + 42*scale} Q${av.x - 94*scale},${av.y + 100*scale} ${av.x - 98*scale},${av.y + 186*scale} L${av.x + 98*scale},${av.y + 186*scale} Q${av.x + 94*scale},${av.y + 100*scale} ${av.x + 62*scale},${av.y + 42*scale} Z" fill="#991B1B" stroke="#D97706" stroke-width="1.6"/>
          <path d="M${av.x - 12*scale},${av.y + 92*scale} L${av.x + 12*scale},${av.y + 92*scale} L${av.x + 15*scale},${av.y + 186*scale} L${av.x - 15*scale},${av.y + 186*scale} Z" fill="#F8FAFC"/>
          <circle cx="${av.x}" cy="${av.y + 88*scale}" r="${9*scale}" fill="#EF4444" stroke="#FCD34D" stroke-width="2"/>
        </g>` : '';

      const badgeText = cfg.badge.textOverride || s.badge;
      const badgeW = Math.max(cfg.badge.w, badgeText.length * (cfg.badge.fontSize * 0.62) + (isOwner ? 48 : 34));
      const xpFillW = Math.round((cfg.xpBar.w * s.xpPercent) / 100);
      const nameText = cfg.name.textOverride || s.name;
      const eyebrowText = cfg.eyebrow.textOverride || s.eyebrow;
      const brandText = cfg.brand.textOverride || s.brand;
      const metaText = cfg.meta.textOverride || `${s.umur} · ${s.status}`;
      const footerText = cfg.footer.textOverride || s.footer;
      const s1Val = cfg.stat1.valueOverride || s.saldo;
      const s2Val = cfg.stat2.valueOverride || s.limit;

      const dragCursor = 'style="cursor:grab"';

      const stickersLayer = (cfg.stickers || []).map((st) => {
        const inner = renderStickerInner(st.type, st.color);
        if (!inner) return '';
        const sc = (Number(st.size) || 64) / 100;
        const sx = st.flipX ? -sc : sc;
        const rot = Number(st.rotate) || 0;
        const op = Math.max(0.1, Math.min(1, Number(st.opacity ?? 1)));
        const isSelected = selSt === st.uid;
        const half = (Number(st.size) || 64) / 2;
        return `<g data-drag-sticker="${esc(st.uid)}" ${dragCursor}>
          <g transform="translate(${st.x} ${st.y}) rotate(${rot}) scale(${sx} ${sc})" opacity="${op}">${inner}</g>
          ${isSelected ? `<rect x="${st.x - half - 4}" y="${st.y - half - 4}" width="${half * 2 + 8}" height="${half * 2 + 8}" rx="8" fill="none" stroke="#5EEAD4" stroke-width="2" stroke-dasharray="5 4" pointer-events="none"/>` : ''}
        </g>`;
      }).join('');

      return `<svg id="pcStudioSvg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CARD_W} ${CARD_H}" class="w-full h-auto block select-none touch-none rounded-xl shadow-2xl">
        <defs>
          <clipPath id="pvClip"><rect width="${CARD_W}" height="${CARD_H}" rx="${r}"/></clipPath>
          <linearGradient id="pvBg" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="${cfg.bgStart}"/><stop offset="52%" stop-color="${cfg.bgMid}"/><stop offset="100%" stop-color="${cfg.bgEnd}"/>
          </linearGradient>
          <radialGradient id="pvGlow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stop-color="${cfg.glowColor}" stop-opacity="0.28"/><stop offset="100%" stop-color="${cfg.glowColor}" stop-opacity="0"/>
          </radialGradient>
          <radialGradient id="pvGlow2" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stop-color="${cfg.borderColor}" stop-opacity="0.16"/><stop offset="100%" stop-color="${cfg.borderColor}" stop-opacity="0"/>
          </radialGradient>
          <linearGradient id="pvXp" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stop-color="${cfg.xpBar.fillStart}"/><stop offset="100%" stop-color="${cfg.xpBar.fillEnd}"/>
          </linearGradient>
        </defs>
        <g clip-path="url(#pvClip)">${bgLayer}</g>
        ${borderLayer}

        ${cfg.eyebrow.visible ? `<g data-drag="eyebrow" ${dragCursor}><text x="${cfg.eyebrow.x}" y="${cfg.eyebrow.y}" text-anchor="${cfg.eyebrow.align}" fill="${cfg.eyebrow.color}" font-family="${cfg.eyebrow.font}" font-size="${cfg.eyebrow.size}" font-weight="700" letter-spacing="2.8">${esc(eyebrowText)}</text>${(!selSt && sel==='eyebrow')?`<circle cx="${cfg.eyebrow.x}" cy="${cfg.eyebrow.y-4}" r="6" fill="none" stroke="#5EEAD4" stroke-width="2" pointer-events="none"/>`:''}</g>` : ''}
        ${cfg.brand.visible ? `<g data-drag="brand" ${dragCursor}><text x="${cfg.brand.x}" y="${cfg.brand.y}" text-anchor="${cfg.brand.align}" fill="${cfg.brand.color}" font-family="${cfg.brand.font}" font-size="${cfg.brand.size}" font-weight="700" letter-spacing="1.4">${esc(brandText)}</text>${(!selSt && sel==='brand')?`<circle cx="${cfg.brand.x}" cy="${cfg.brand.y-4}" r="6" fill="none" stroke="#5EEAD4" stroke-width="2" pointer-events="none"/>`:''}</g>` : ''}

        ${capePreview}
        ${av.visible ? `<g data-drag="avatar" ${dragCursor}>${avShapeEl}<text x="${av.x}" y="${av.y}" dy="0.34em" text-anchor="middle" fill="#E2E8F0" font-size="${Math.round(av.size*0.36)}" font-weight="800" pointer-events="none">${esc(nameText.charAt(0).toUpperCase() || 'U')}</text>${selRing('avatar', av.x-avR, av.y-avR, av.size, av.size)}</g>` : ''}
        ${crownPreview}

        ${cfg.name.visible ? `<g data-drag="name" ${dragCursor}><text x="${cfg.name.x}" y="${cfg.name.y}" text-anchor="${cfg.name.align}" fill="${cfg.name.color}" font-family="${cfg.name.font}" font-size="${cfg.name.size}" font-weight="700">${esc(nameText)}</text>${(!selSt && sel==='name')?`<circle cx="${cfg.name.x}" cy="${cfg.name.y-12}" r="7" fill="none" stroke="#5EEAD4" stroke-width="2" pointer-events="none"/>`:''}</g>` : ''}

        ${cfg.badge.visible ? `<g data-drag="badge" ${dragCursor}><rect x="${cfg.badge.x}" y="${cfg.badge.y}" width="${badgeW}" height="${cfg.badge.h}" rx="${Math.round(cfg.badge.h/2)}" fill="${cfg.badge.bg}" stroke="${cfg.badge.stroke}" stroke-width="1.4"/><text x="${cfg.badge.x+badgeW/2}" y="${cfg.badge.y+cfg.badge.h/2+cfg.badge.fontSize*0.34}" text-anchor="middle" fill="${cfg.badge.textColor}" font-size="${cfg.badge.fontSize}" font-weight="700">${esc(badgeText)}</text>${selRing('badge', cfg.badge.x, cfg.badge.y, badgeW, cfg.badge.h)}</g>` : ''}

        ${cfg.meta.visible ? `<g data-drag="meta" ${dragCursor}><text x="${cfg.meta.x}" y="${cfg.meta.y}" text-anchor="${cfg.meta.align}" fill="${cfg.meta.color}" font-family="${cfg.meta.font}" font-size="${cfg.meta.size}" font-weight="500">${esc(metaText)}</text>${(!selSt && sel==='meta')?`<circle cx="${cfg.meta.x}" cy="${cfg.meta.y-5}" r="6" fill="none" stroke="#5EEAD4" stroke-width="2" pointer-events="none"/>`:''}</g>` : ''}

        ${cfg.stat1.visible ? `<g data-drag="stat1" ${dragCursor}><rect x="${cfg.stat1.x}" y="${cfg.stat1.y}" width="${cfg.stat1.w}" height="${cfg.stat1.h}" rx="${cfg.stat1.radius}" fill="${cfg.stat1.bg}" fill-opacity="0.88" stroke="${cfg.stat1.stroke}" stroke-width="1.3"/><text x="${cfg.stat1.x+22}" y="${cfg.stat1.y+28}" fill="${cfg.stat1.labelColor}" font-size="${cfg.stat1.labelSize}" font-weight="700" letter-spacing="1.8">${esc(cfg.stat1.label)}</text><text x="${cfg.stat1.x+22}" y="${cfg.stat1.y+cfg.stat1.h-22}" fill="${cfg.stat1.valueColor}" font-size="${cfg.stat1.valueSize}" font-weight="700">${esc(s1Val)}</text>${selRing('stat1', cfg.stat1.x, cfg.stat1.y, cfg.stat1.w, cfg.stat1.h)}</g>` : ''}

        ${cfg.stat2.visible ? `<g data-drag="stat2" ${dragCursor}><rect x="${cfg.stat2.x}" y="${cfg.stat2.y}" width="${cfg.stat2.w}" height="${cfg.stat2.h}" rx="${cfg.stat2.radius}" fill="${cfg.stat2.bg}" fill-opacity="0.88" stroke="${cfg.stat2.stroke}" stroke-width="1.3"/><text x="${cfg.stat2.x+22}" y="${cfg.stat2.y+28}" fill="${cfg.stat2.labelColor}" font-size="${cfg.stat2.labelSize}" font-weight="700" letter-spacing="1.8">${esc(cfg.stat2.label)}</text><text x="${cfg.stat2.x+22}" y="${cfg.stat2.y+cfg.stat2.h-22}" fill="${cfg.stat2.valueColor}" font-size="${cfg.stat2.valueSize}" font-weight="700">${esc(s2Val)}</text>${selRing('stat2', cfg.stat2.x, cfg.stat2.y, cfg.stat2.w, cfg.stat2.h)}</g>` : ''}

        ${cfg.xpBar.visible ? `<g data-drag="xpBar" ${dragCursor}><text x="${cfg.xpBar.x}" y="${cfg.xpBar.y-14}" fill="${cfg.xpBar.labelColor}" font-size="${cfg.xpBar.labelSize}" font-weight="700" letter-spacing="1.8">${esc(cfg.xpBar.label)}</text><text x="${cfg.xpBar.x+cfg.xpBar.w}" y="${cfg.xpBar.y-14}" text-anchor="end" fill="${cfg.xpBar.valueColor}" font-family="JetBrains Mono, monospace" font-size="${cfg.xpBar.labelSize}" font-weight="700">${esc(s.xpLabel)}</text><rect x="${cfg.xpBar.x}" y="${cfg.xpBar.y}" width="${cfg.xpBar.w}" height="${cfg.xpBar.h}" rx="${Math.round(cfg.xpBar.h/2)}" fill="${cfg.xpBar.trackColor}" fill-opacity="0.9"/><rect x="${cfg.xpBar.x}" y="${cfg.xpBar.y}" width="${xpFillW}" height="${cfg.xpBar.h}" rx="${Math.round(cfg.xpBar.h/2)}" fill="url(#pvXp)"/>${selRing('xpBar', cfg.xpBar.x, cfg.xpBar.y-24, cfg.xpBar.w, cfg.xpBar.h+24)}</g>` : ''}

        ${cfg.footer.visible ? `<g data-drag="footer" ${dragCursor}><text x="${cfg.footer.x}" y="${cfg.footer.y}" text-anchor="${cfg.footer.align}" fill="${cfg.footer.color}" font-family="${cfg.footer.font}" font-size="${cfg.footer.size}" font-weight="500">${esc(footerText)}</text>${(!selSt && sel==='footer')?`<circle cx="${cfg.footer.x}" cy="${cfg.footer.y-4}" r="6" fill="none" stroke="#5EEAD4" stroke-width="2" pointer-events="none"/>`:''}</g>` : ''}

        <g clip-path="url(#pvClip)">${stickersLayer}</g>
      </svg>`;
    }

    function updatePreviewOnly() {
      const wrap = container.querySelector('[data-role="pc-canvas"]');
      if (wrap) {
        wrap.innerHTML = renderPreviewSvg();
        bindDrag();
      }
    }

    function bindDrag() {
      const svg = container.querySelector('#pcStudioSvg');
      if (!svg) return;
      const toSvgCoords = (ev) => {
        const liveSvg = container.querySelector('#pcStudioSvg');
        if (!liveSvg) return { x: 0, y: 0 };
        const rect = liveSvg.getBoundingClientRect();
        const touch = ev.touches ? ev.touches[0] : (ev.changedTouches ? ev.changedTouches[0] : null);
        const clientX = touch ? touch.clientX : ev.clientX;
        const clientY = touch ? touch.clientY : ev.clientY;
        return {
          x: ((clientX - rect.left) / rect.width) * CARD_W,
          y: ((clientY - rect.top) / rect.height) * CARD_H
        };
      };

      const onMove = (ev) => {
        if (!state.dragging) return;
        ev.preventDefault();
        const pt = toSvgCoords(ev);
        const { kind, id, offsetX, offsetY } = state.dragging;
        const t = kind === 'sticker'
          ? (state.design.stickers || []).find((s) => s.uid === id)
          : state.design[id];
        if (!t) return;
        t.x = Math.round(Math.max(0, Math.min(CARD_W, pt.x + offsetX)));
        t.y = Math.round(Math.max(0, Math.min(CARD_H, pt.y + offsetY)));
        updatePreviewOnly();
        const xEl = container.querySelector('[data-xy="x"]');
        const yEl = container.querySelector('[data-xy="y"]');
        if (xEl) {
          xEl.value = t.x;
          const xNum = xEl.closest('label')?.querySelector('.tabular-nums');
          if (xNum) xNum.textContent = String(t.x);
        }
        if (yEl) {
          yEl.value = t.y;
          const yNum = yEl.closest('label')?.querySelector('.tabular-nums');
          if (yNum) yNum.textContent = String(t.y);
        }
      };

      const onEnd = () => {
        if (state._dragMove) window.removeEventListener('mousemove', state._dragMove);
        if (state._dragMove) window.removeEventListener('touchmove', state._dragMove);
        if (state._dragEnd) window.removeEventListener('mouseup', state._dragEnd);
        if (state._dragEnd) window.removeEventListener('touchend', state._dragEnd);
        state._dragMove = null;
        state._dragEnd = null;
        if (!state.dragging) return;
        state.dragging = null;
        renderControlsOnly();
      };

      const startDragTarget = (ev, kind, id) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (state._dragEnd) state._dragEnd();
        const pt = toSvgCoords(ev);
        let target;
        if (kind === 'sticker') {
          state.selectedStickerUid = id;
          state.subTab = 'st';
          target = (state.design.stickers || []).find((s) => s.uid === id);
        } else {
          state.selectedStickerUid = '';
          state.selectedEl = id;
          target = state.design[id];
        }
        if (!target) return;
        state.dragging = { kind, id, offsetX: target.x - pt.x, offsetY: target.y - pt.y };
        state._dragMove = onMove;
        state._dragEnd = onEnd;
        window.addEventListener('mousemove', onMove);
        window.addEventListener('touchmove', onMove, { passive: false });
        window.addEventListener('mouseup', onEnd);
        window.addEventListener('touchend', onEnd);
        syncTabButtons();
        renderControlsOnly();
        updatePreviewOnly();
      };

      svg.querySelectorAll('[data-drag]').forEach((node) => {
        const key = node.getAttribute('data-drag');
        node.addEventListener('mousedown', (ev) => startDragTarget(ev, 'el', key));
        node.addEventListener('touchstart', (ev) => startDragTarget(ev, 'el', key), { passive: false });
      });

      svg.querySelectorAll('[data-drag-sticker]').forEach((node) => {
        const uid = node.getAttribute('data-drag-sticker');
        node.addEventListener('mousedown', (ev) => startDragTarget(ev, 'sticker', uid));
        node.addEventListener('touchstart', (ev) => startDragTarget(ev, 'sticker', uid), { passive: false });
      });
    }

    function syncTabButtons() {
      container.querySelectorAll('[data-subtab]').forEach((b) => {
        const active = b.getAttribute('data-subtab') === state.subTab;
        b.className = `py-2.5 text-xs font-semibold border-b-2 transition-colors ${active ? 'border-teal-400 text-white' : 'border-transparent text-zinc-400 hover:text-zinc-200'}`;
      });
    }

    function renderInputColor(label, pathStr, val, attr = 'data-bind') {
      return `<label class="flex items-center justify-between gap-2 text-xs text-zinc-300">
        <span>${esc(label)}</span>
        <span class="flex items-center gap-1.5">
          <input type="color" ${attr}="${pathStr}" value="${esc(val || '#FFFFFF')}" class="h-7 w-9 rounded border border-[#2A2E33] bg-transparent cursor-pointer p-0.5"/>
          <span class="font-mono text-[11px] text-zinc-400 w-16 text-right">${esc(String(val || '').toUpperCase())}</span>
        </span>
      </label>`;
    }

    function renderInputRange(label, pathStr, val, min, max, step = 1, extra = '', attr = 'data-bind') {
      return `<label class="block space-y-1 text-xs text-zinc-300">
        <span class="flex items-center justify-between"><span>${esc(label)}</span><span class="font-mono text-[11px] text-teal-300 tabular-nums">${val}</span></span>
        <input type="range" ${attr}="${pathStr}" ${extra} min="${min}" max="${max}" step="${step}" value="${val}" class="w-full accent-teal-500 cursor-pointer"/>
      </label>`;
    }

    function renderToggle(label, pathStr, checked, attr = 'data-bind') {
      return `<label class="flex items-center justify-between gap-2 py-1 text-xs text-zinc-300 cursor-pointer">
        <span class="truncate">${esc(label)}</span>
        <input type="checkbox" ${attr}="${pathStr}" ${checked ? 'checked' : ''} class="h-4 w-4 accent-teal-500 rounded cursor-pointer shrink-0"/>
      </label>`;
    }

    function renderBgControls() {
      const cfg = state.design;
      const filters = [
        { id: 'all', label: 'Semua' },
        { id: 'cute', label: 'Lucu & Feminin' },
        { id: 'cool', label: 'Keren' },
        { id: 'classic', label: 'Klasik' }
      ];
      const availablePresets = isOwnerScope()
        ? state.presets
        : state.presets.filter((p) => !p.ownerOnly);
      const shownPresets = state.presetFilter === 'all'
        ? availablePresets
        : availablePresets.filter((p) => (p.group || 'classic') === state.presetFilter);

      const presetCards = shownPresets.map((p) => {
        const active = cfg.bgPreset === p.id;
        const locked = Boolean(p.shopOnly && !isShopUnlocked(p.shopId));
        return `<button type="button" data-preset="${esc(p.id)}" class="text-left p-2 rounded-lg border transition-colors ${active ? 'border-teal-400 bg-teal-500/15 text-white' : (locked ? 'border-amber-500/35 bg-[#131517]/80 text-zinc-300 hover:border-amber-400/70' : 'border-[#2A2E33] bg-[#131517] text-zinc-300 hover:border-zinc-500')}">
          <div class="flex items-center gap-2">
            <span class="h-5 w-5 rounded shrink-0 border border-white/20" style="background:linear-gradient(135deg,${p.bgStart},${p.bgMid || p.bgEnd},${p.borderColor || p.bgEnd})"></span>
            <span class="min-w-0 flex-1">
              <span class="block text-[11px] font-semibold truncate">${esc(p.label)}</span>
              ${locked ? `<span class="block text-[9px] text-amber-300 leading-tight">🔒 ${fmtRp(p.price)}</span>` : (p.shopOnly ? `<span class="block text-[9px] text-teal-300 leading-tight">Eksklusif</span>` : '')}
            </span>
          </div>
        </button>`;
      }).join('');

      return `<div class="space-y-4">
        ${state.pendingBuy && state.pendingBuy.kind === 'theme' ? renderPendingBuyBanner() : ''}
        <div>
          <div class="flex items-center justify-between mb-2">
            <p class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Preset Latar (${shownPresets.length})</p>
          </div>
          <div class="flex flex-wrap gap-1 mb-2.5">
            ${filters.map((f) => `<button type="button" data-preset-filter="${f.id}" class="px-2 py-0.5 rounded text-[10px] font-medium border transition-colors ${state.presetFilter === f.id ? 'border-teal-400 bg-teal-500/20 text-teal-200' : 'border-[#2A2E33] bg-[#131517] text-zinc-400 hover:text-white'}">${f.label}</button>`).join('')}
          </div>
          <div class="grid grid-cols-2 gap-1.5">${presetCards}</div>
        </div>
        <div class="rounded-lg border border-[#2A2E33] bg-[#131517] p-3 space-y-2.5">
          <p class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Gambar Latar Kustom</p>
          <div class="flex flex-wrap items-center gap-2">
            <label class="px-3 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-medium cursor-pointer transition-colors">
              Unggah Gambar
              <input type="file" accept="image/png,image/jpeg,image/webp" data-role="pc-upload-bg" class="hidden"/>
            </label>
            ${cfg.customBgFile ? `<button type="button" data-action="delete-bg" class="px-3 py-1.5 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/10 text-xs font-medium">Hapus Gambar</button>` : `<span class="text-[11px] text-zinc-500">PNG/JPG/WebP maks. 4 MB</span>`}
          </div>
          ${renderInputRange('Gelapkan Latar Gambar', 'bgOverlayOpacity', cfg.bgOverlayOpacity, 0, 0.9, 0.05)}
        </div>
        <div class="space-y-2">
          <p class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Warna Gradasi / Solid</p>
          ${renderInputColor('Warna Awal', 'bgStart', cfg.bgStart)}
          ${renderInputColor('Warna Tengah', 'bgMid', cfg.bgMid)}
          ${renderInputColor('Warna Akhir', 'bgEnd', cfg.bgEnd)}
          ${renderInputColor('Warna Cahaya Glow', 'glowColor', cfg.glowColor)}
        </div>
        <div class="pt-2 border-t border-[#2A2E33] space-y-2">
          <p class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Bingkai</p>
          <label class="flex items-center justify-between gap-2 text-xs text-zinc-300">
            <span>Gaya Bingkai</span>
            <select data-bind="borderStyle" class="px-2 py-1 rounded bg-[#131517] border border-[#2A2E33] text-xs text-zinc-200">
              <option value="double-gold" ${cfg.borderStyle==='double-gold'?'selected':''}>Ganda Elegan</option>
              <option value="single" ${cfg.borderStyle==='single'?'selected':''}>Garis Tunggal</option>
              <option value="dashed" ${cfg.borderStyle==='dashed'?'selected':''}>Putus-putus</option>
              <option value="none" ${cfg.borderStyle==='none'?'selected':''}>Tanpa Bingkai</option>
            </select>
          </label>
          ${renderInputColor('Warna Bingkai', 'borderColor', cfg.borderColor)}
          ${renderInputRange('Tebal Bingkai', 'borderWidth', cfg.borderWidth, 0, 8, 1)}
          ${renderInputRange('Lengkungan Sudut', 'cornerRadius', cfg.cornerRadius, 0, 40, 2)}
        </div>
        <div class="pt-2 border-t border-[#2A2E33] space-y-3">
          <div>
            <p class="text-[11px] font-semibold uppercase tracking-wider text-pink-300 mb-1">Dekorasi Lucu & Feminin</p>
            <div class="grid grid-cols-2 gap-x-3">
              ${renderToggle('Kelopak Sakura', 'showSakuraPetals', cfg.showSakuraPetals)}
              ${renderToggle('Kilau Pastel', 'showSparkleStars', cfg.showSparkleStars)}
              ${renderToggle('Hati Melayang', 'showSoftHearts', cfg.showSoftHearts)}
              ${renderToggle('Renda Sudut', 'showLaceBorder', cfg.showLaceBorder)}
            </div>
          </div>
          <div>
            <p class="text-[11px] font-semibold uppercase tracking-wider text-cyan-300 mb-1">Dekorasi Keren</p>
            <div class="grid grid-cols-2 gap-x-3">
              ${renderToggle('Sudut Cyber', 'showTechCorners', cfg.showTechCorners)}
              ${renderToggle('Garis Aksi', 'showSpeedLines', cfg.showSpeedLines)}
              ${renderToggle('Langit Bintang', 'showStarfield', cfg.showStarfield)}
              ${renderToggle('Garis Grid', 'showGridLines', cfg.showGridLines)}
            </div>
          </div>
          <div>
            <p class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 mb-1">${isOwnerScope() ? 'Dekorasi Eksklusif Owner & Umum' : 'Dekorasi Umum'}</p>
            <div class="grid grid-cols-2 gap-x-3">
              ${isOwnerScope() ? renderToggle('Mahkota Raja', 'showCrown', cfg.showCrown) : ''}
              ${isOwnerScope() ? renderToggle('Jubah Raja', 'showCape', cfg.showCape) : ''}
              ${isOwnerScope() ? renderToggle('Arch Kastil', 'showCastleArches', cfg.showCastleArches) : ''}
              ${renderToggle('Bara Emas', 'showEmbers', cfg.showEmbers)}
              ${renderToggle('Efek Glow', 'showGlow', cfg.showGlow)}
              ${renderToggle('Bar Footer', 'showFooterBar', cfg.showFooterBar)}
            </div>
            ${!isOwnerScope() ? `<p class="text-[10px] text-zinc-500 mt-1.5">Desain khusus pengguna biasa. Mahkota, jubah, & kastil hanya untuk Kartu Owner.</p>` : ''}
          </div>
        </div>
      </div>`;
    }

    function renderElementControls() {
      const cfg = state.design;
      const key = state.selectedEl;
      const meta = ELEMENTS_META.find((e) => e.key === key) || ELEMENTS_META[0];
      const el = cfg[key];
      const fontOpts = state.fonts.map((f) => `<option value="${esc(f.id)}" ${el.font===f.id?'selected':''}>${esc(f.label)}</option>`).join('');

      let specific = '';
      if (meta.kind === 'avatar') {
        specific = `
          ${renderInputRange('Ukuran Foto', `${key}.size`, el.size, 64, 240, 2)}
          <label class="flex items-center justify-between gap-2 text-xs text-zinc-300">
            <span>Bentuk Foto</span>
            <select data-bind="${key}.shape" class="px-2 py-1 rounded bg-[#131517] border border-[#2A2E33] text-xs text-zinc-200">
              <option value="circle" ${el.shape==='circle'?'selected':''}>Lingkaran</option>
              <option value="rounded" ${el.shape==='rounded'?'selected':''}>Kotak Bulat</option>
              <option value="square" ${el.shape==='square'?'selected':''}>Persegi</option>
            </select>
          </label>
          ${renderInputColor('Warna Ring', `${key}.ringColor`, el.ringColor)}
          ${renderInputRange('Tebal Ring', `${key}.ringWidth`, el.ringWidth, 0, 12, 1)}
        `;
      } else if (meta.kind === 'text') {
        specific = `
          <label class="block space-y-1 text-xs text-zinc-300">
            <span>Teks Kustom (kosong = otomatis)</span>
            <input type="text" data-bind="${key}.textOverride" value="${esc(el.textOverride || '')}" placeholder="Otomatis dari data profil" class="w-full px-2.5 py-1.5 rounded bg-[#131517] border border-[#2A2E33] text-xs text-zinc-100"/>
          </label>
          ${renderInputRange('Ukuran Huruf', `${key}.size`, el.size, 10, 68, 1)}
          <label class="flex items-center justify-between gap-2 text-xs text-zinc-300">
            <span>Font</span>
            <select data-bind="${key}.font" class="px-2 py-1 rounded bg-[#131517] border border-[#2A2E33] text-xs text-zinc-200">${fontOpts}</select>
          </label>
          <label class="flex items-center justify-between gap-2 text-xs text-zinc-300">
            <span>Perataan Teks</span>
            <select data-bind="${key}.align" class="px-2 py-1 rounded bg-[#131517] border border-[#2A2E33] text-xs text-zinc-200">
              <option value="start" ${el.align==='start'?'selected':''}>Kiri</option>
              <option value="middle" ${el.align==='middle'?'selected':''}>Tengah</option>
              <option value="end" ${el.align==='end'?'selected':''}>Kanan</option>
            </select>
          </label>
          ${renderInputColor('Warna Teks', `${key}.color`, el.color)}
        `;
      } else if (meta.kind === 'badge') {
        specific = `
          <label class="block space-y-1 text-xs text-zinc-300">
            <span>Teks Lencana (kosong = otomatis)</span>
            <input type="text" data-bind="${key}.textOverride" value="${esc(el.textOverride || '')}" placeholder="Otomatis" class="w-full px-2.5 py-1.5 rounded bg-[#131517] border border-[#2A2E33] text-xs text-zinc-100"/>
          </label>
          ${renderInputRange('Lebar Minimum', `${key}.w`, el.w, 80, 380, 4)}
          ${renderInputRange('Tinggi', `${key}.h`, el.h, 24, 56, 2)}
          ${renderInputRange('Ukuran Teks', `${key}.fontSize`, el.fontSize, 10, 22, 1)}
          ${renderInputColor('Warna Latar', `${key}.bg`, el.bg)}
          ${renderInputColor('Warna Garis', `${key}.stroke`, el.stroke)}
          ${renderInputColor('Warna Teks', `${key}.textColor`, el.textColor)}
        `;
      } else if (meta.kind === 'stat') {
        specific = `
          <label class="block space-y-1 text-xs text-zinc-300">
            <span>Label Judul</span>
            <input type="text" data-bind="${key}.label" value="${esc(el.label || '')}" class="w-full px-2.5 py-1.5 rounded bg-[#131517] border border-[#2A2E33] text-xs text-zinc-100"/>
          </label>
          <label class="block space-y-1 text-xs text-zinc-300">
            <span>Teks Nilai Kustom (kosong = otomatis)</span>
            <input type="text" data-bind="${key}.valueOverride" value="${esc(el.valueOverride || '')}" placeholder="Otomatis" class="w-full px-2.5 py-1.5 rounded bg-[#131517] border border-[#2A2E33] text-xs text-zinc-100"/>
          </label>
          <div class="grid grid-cols-2 gap-2">
            ${renderInputRange('Lebar', `${key}.w`, el.w, 120, 520, 4)}
            ${renderInputRange('Tinggi', `${key}.h`, el.h, 52, 180, 2)}
          </div>
          ${renderInputRange('Ukuran Nilai', `${key}.valueSize`, el.valueSize, 14, 42, 1)}
          ${renderInputRange('Sudut Kotak', `${key}.radius`, el.radius, 0, 32, 2)}
          ${renderInputColor('Warna Latar', `${key}.bg`, el.bg)}
          ${renderInputColor('Warna Bingkai', `${key}.stroke`, el.stroke)}
          ${renderInputColor('Warna Label', `${key}.labelColor`, el.labelColor)}
          ${renderInputColor('Warna Nilai', `${key}.valueColor`, el.valueColor)}
        `;
      } else if (meta.kind === 'xpBar') {
        specific = `
          <label class="block space-y-1 text-xs text-zinc-300">
            <span>Label XP</span>
            <input type="text" data-bind="${key}.label" value="${esc(el.label || '')}" class="w-full px-2.5 py-1.5 rounded bg-[#131517] border border-[#2A2E33] text-xs text-zinc-100"/>
          </label>
          ${renderInputRange('Lebar Bar', `${key}.w`, el.w, 140, 800, 4)}
          ${renderInputRange('Tinggi Bar', `${key}.h`, el.h, 8, 28, 1)}
          ${renderInputColor('Warna Track', `${key}.trackColor`, el.trackColor)}
          ${renderInputColor('Isi Awal', `${key}.fillStart`, el.fillStart)}
          ${renderInputColor('Isi Akhir', `${key}.fillEnd`, el.fillEnd)}
          ${renderInputColor('Warna Label', `${key}.labelColor`, el.labelColor)}
          ${renderInputColor('Warna Persen', `${key}.valueColor`, el.valueColor)}
        `;
      }

      return `<div class="space-y-3">
        <div class="flex flex-wrap gap-1.5">
          ${ELEMENTS_META.map((e) => `<button type="button" data-select-el="${e.key}" class="px-2 py-1 rounded text-[11px] font-medium border transition-colors ${!state.selectedStickerUid && state.selectedEl===e.key?'border-teal-400 bg-teal-500/20 text-teal-200':'border-[#2A2E33] bg-[#131517] text-zinc-400 hover:text-white'}">${esc(e.label)}</button>`).join('')}
        </div>
        <div class="rounded-lg border border-[#2A2E33] bg-[#131517] p-3 space-y-2.5">
          <div class="flex items-center justify-between border-b border-[#2A2E33] pb-2">
            <span class="text-xs font-semibold text-white">${esc(meta.label)}</span>
            ${renderToggle('Tampilkan', `${key}.visible`, el.visible)}
          </div>
          <div class="grid grid-cols-2 gap-2">
            ${renderInputRange('Posisi X', `${key}.x`, el.x, 0, CARD_W, 1, 'data-xy="x"')}
            ${renderInputRange('Posisi Y', `${key}.y`, el.y, 0, CARD_H, 1, 'data-xy="y"')}
          </div>
          ${specific}
        </div>
      </div>`;
    }

    function renderStickerControls() {
      const cfg = state.design;
      const placed = Array.isArray(cfg.stickers) ? cfg.stickers : [];
      const activeSt = placed.find((s) => s.uid === state.selectedStickerUid) || null;
      const activeDef = activeSt ? stickerMap(activeSt.type) : null;

      const filteredCatalog = state.stickerCat === 'all'
        ? state.stickersCatalog
        : state.stickersCatalog.filter((s) => s.category === state.stickerCat);

      const catBtns = state.stickerCategories.map((c) => {
        const active = state.stickerCat === c.id;
        const count = c.id === 'all'
          ? state.stickersCatalog.length
          : state.stickersCatalog.filter((s) => s.category === c.id).length;
        return `<button type="button" data-st-cat="${esc(c.id)}" class="px-2.5 py-1 rounded text-[11px] font-medium border transition-colors ${active ? 'border-teal-400 bg-teal-500/20 text-teal-200' : 'border-[#2A2E33] bg-[#131517] text-zinc-400 hover:text-white'}">${esc(c.label)} (${count})</button>`;
      }).join('');

      const catalogGrid = filteredCatalog.map((def) => {
        const badgeTint = def.category === 'cute' ? 'text-pink-300' : 'text-cyan-300';
        const locked = Boolean(def.shopOnly && !isShopUnlocked(def.shopId));
        return `<button type="button" data-add-sticker="${esc(def.id)}" title="${locked ? `Beli ${esc(def.label)} (${fmtRp(def.price)})` : `Tambah ${esc(def.label)}`}" class="flex flex-col items-center gap-1 p-2 rounded-lg border transition-colors ${locked ? 'border-amber-500/35 bg-[#131517]/80 hover:border-amber-400/70' : 'border-[#2A2E33] bg-[#131517] hover:border-teal-400/70 hover:bg-[#1A1F24]'}">
          <svg viewBox="-52 -52 104 104" class="h-10 w-10 pointer-events-none ${locked ? 'opacity-75' : ''}">${renderStickerInner(def.id, def.defaultColor)}</svg>
          <span class="text-[10px] font-medium text-zinc-200 leading-tight text-center truncate w-full">${esc(def.label)}</span>
          <span class="text-[9px] ${locked ? 'text-amber-300' : badgeTint} leading-none">${locked ? `🔒 ${fmtRp(def.price)}` : (def.shopOnly ? 'Eksklusif' : (def.hint === 'avatar-top' ? 'Aksesori Foto' : (def.hint === 'avatar-center' ? 'Visor Foto' : '+ Tambah')))}</span>
        </button>`;
      }).join('');

      const inspector = activeSt ? `
        <div class="rounded-lg border border-teal-500/40 bg-[#131517] p-3 space-y-2.5">
          <div class="flex items-center justify-between border-b border-[#2A2E33] pb-2">
            <span class="text-xs font-semibold text-white">${esc(activeDef?.label || activeSt.type)}</span>
            <div class="flex items-center gap-1">
              <button type="button" data-st-action="back" title="Mundur Layer" class="px-1.5 py-0.5 rounded border border-[#2A2E33] text-[10px] text-zinc-300 hover:text-white">▼</button>
              <button type="button" data-st-action="front" title="Maju Layer" class="px-1.5 py-0.5 rounded border border-[#2A2E33] text-[10px] text-zinc-300 hover:text-white">▲</button>
              <button type="button" data-st-action="dup" title="Duplikat" class="px-1.5 py-0.5 rounded border border-[#2A2E33] text-[10px] text-teal-300 hover:bg-teal-500/15">Duplikat</button>
              <button type="button" data-st-action="del" title="Hapus" class="px-1.5 py-0.5 rounded border border-rose-500/40 text-[10px] text-rose-300 hover:bg-rose-500/15">Hapus</button>
            </div>
          </div>
          <div class="grid grid-cols-2 gap-2">
            ${renderInputRange('Posisi X', 'x', activeSt.x, 0, CARD_W, 1, 'data-xy="x"', 'data-st-bind')}
            ${renderInputRange('Posisi Y', 'y', activeSt.y, 0, CARD_H, 1, 'data-xy="y"', 'data-st-bind')}
          </div>
          ${renderInputRange('Ukuran', 'size', activeSt.size, 20, 220, 2, '', 'data-st-bind')}
          ${renderInputRange('Putaran (°)', 'rotate', activeSt.rotate, -180, 180, 1, '', 'data-st-bind')}
          ${renderInputRange('Transparansi', 'opacity', activeSt.opacity, 0.1, 1, 0.05, '', 'data-st-bind')}
          ${renderInputColor('Warna Aksen', 'color', activeSt.color, 'data-st-bind')}
          ${renderToggle('Balik Horizontal', 'flipX', activeSt.flipX, 'data-st-bind')}
        </div>
      ` : '';

      const layerList = placed.length > 0 ? `
        <div class="space-y-1.5">
          <div class="flex items-center justify-between">
            <p class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Terpasang (${placed.length}/${state.maxStickers})</p>
            <button type="button" data-st-action="clear-all" class="text-[10px] text-rose-300 hover:underline">Hapus Semua</button>
          </div>
          <div class="flex flex-wrap gap-1">
            ${placed.map((st, idx) => {
              const d = stickerMap(st.type);
              const isSel = st.uid === state.selectedStickerUid;
              return `<button type="button" data-pick-sticker="${esc(st.uid)}" class="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] border transition-colors ${isSel ? 'border-teal-400 bg-teal-500/20 text-teal-200' : 'border-[#2A2E33] bg-[#131517] text-zinc-300 hover:border-zinc-500'}">
                <span class="h-2.5 w-2.5 rounded-full" style="background:${esc(st.color)}"></span>
                <span>${esc(d?.label || st.type)} #${idx + 1}</span>
              </button>`;
            }).join('')}
          </div>
        </div>
      ` : `<p class="text-[11px] text-zinc-500">Klik elemen di bawah untuk menempelkannya ke kartu, lalu geser langsung di pratinjau.</p>`;

      return `<div class="space-y-3">
        ${state.pendingBuy && state.pendingBuy.kind === 'sticker' ? renderPendingBuyBanner() : ''}
        ${layerList}
        ${inspector}
        <div class="pt-2 border-t border-[#2A2E33] space-y-2.5">
          <div class="flex flex-wrap gap-1.5">${catBtns}</div>
          <div class="grid grid-cols-3 gap-1.5">${catalogGrid}</div>
        </div>
      </div>`;
    }

    function renderControlsOnly() {
      const box = container.querySelector('[data-role="pc-controls"]');
      if (!box) return;
      if (state.subTab === 'bg') box.innerHTML = renderBgControls();
      else if (state.subTab === 'el') box.innerHTML = renderElementControls();
      else box.innerHTML = renderStickerControls();
      bindControls();
    }

    function setByPath(obj, pathStr, val) {
      const parts = pathStr.split('.');
      let cur = obj;
      for (let i = 0; i < parts.length - 1; i++) cur = cur[parts[i]];
      cur[parts[parts.length - 1]] = val;
    }

    function addSticker(typeId) {
      if (!Array.isArray(state.design.stickers)) state.design.stickers = [];
      if (state.design.stickers.length >= state.maxStickers) {
        toast(`Maksimal ${state.maxStickers} stiker per kartu.`, true);
        return;
      }
      const def = stickerMap(typeId);
      if (!def) return;
      if (def.shopOnly && !isShopUnlocked(def.shopId)) {
        state.pendingBuy = {
          kind: 'sticker',
          shopId: def.shopId,
          targetId: def.id,
          label: def.label,
          price: def.price
        };
        renderControlsOnly();
        return;
      }
      const av = state.design.avatar || { x: 146, y: 215, size: 152 };
      const avR = av.size / 2;
      const count = state.design.stickers.length;

      let x = Math.min(CARD_W - 60, 760 - (count % 4) * 58);
      let y = Math.min(CARD_H - 70, 96 + Math.floor(count / 4) * 58);
      let size = def.defaultSize || 68;

      if (def.hint === 'avatar-top') {
        x = Math.round(av.x);
        y = Math.round(Math.max(40, av.y - avR - size * 0.08));
        size = Math.round(Math.max(84, av.size * 0.88));
      } else if (def.hint === 'avatar-center') {
        x = Math.round(av.x);
        y = Math.round(av.y - av.size * 0.08);
        size = Math.round(Math.max(76, av.size * 0.78));
      }

      const item = {
        uid: genUid(),
        type: def.id,
        x,
        y,
        size,
        rotate: 0,
        opacity: 1,
        color: def.defaultColor,
        flipX: false
      };
      state.design.stickers.push(item);
      state.selectedStickerUid = item.uid;
      toast(`"${def.label}" ditambahkan. Geser langsung di atas kartu!`);
      renderControlsOnly();
      updatePreviewOnly();
    }

    function bindControls() {
      container.querySelectorAll('[data-bind]').forEach((el) => {
        const evt = (el.type === 'text') ? 'input' : (el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input');
        el.addEventListener(evt, () => {
          const pathStr = el.getAttribute('data-bind');
          let val = el.value;
          if (el.type === 'checkbox') val = el.checked;
          else if (el.type === 'range' || el.type === 'number') val = Number(el.value);
          setByPath(state.design, pathStr, val);
          updatePreviewOnly();
          if (el.type === 'range') {
            const labelNum = el.closest('label')?.querySelector('.tabular-nums');
            if (labelNum) labelNum.textContent = String(val);
          }
          if (el.type === 'color') {
            const hexSpan = el.closest('span')?.querySelector('span');
            if (hexSpan) hexSpan.textContent = String(val).toUpperCase();
          }
        });
      });

      container.querySelectorAll('[data-st-bind]').forEach((el) => {
        const evt = (el.type === 'checkbox') ? 'change' : 'input';
        el.addEventListener(evt, () => {
          const target = (state.design.stickers || []).find((s) => s.uid === state.selectedStickerUid);
          if (!target) return;
          const field = el.getAttribute('data-st-bind');
          let val = el.value;
          if (el.type === 'checkbox') val = el.checked;
          else if (el.type === 'range' || el.type === 'number') val = Number(el.value);
          target[field] = val;
          updatePreviewOnly();
          if (el.type === 'range') {
            const labelNum = el.closest('label')?.querySelector('.tabular-nums');
            if (labelNum) labelNum.textContent = String(val);
          }
          if (el.type === 'color') {
            const hexSpan = el.closest('span')?.querySelector('span');
            if (hexSpan) hexSpan.textContent = String(val).toUpperCase();
          }
        });
      });

      container.querySelectorAll('[data-preset-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.presetFilter = btn.getAttribute('data-preset-filter');
          renderControlsOnly();
        });
      });

      container.querySelectorAll('[data-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const preset = state.presets.find((p) => p.id === btn.getAttribute('data-preset'));
          if (!preset) return;
          if (preset.shopOnly && !isShopUnlocked(preset.shopId)) {
            state.pendingBuy = {
              kind: 'theme',
              shopId: preset.shopId,
              targetId: preset.id,
              label: preset.label,
              price: preset.price
            };
            renderControlsOnly();
            return;
          }
          state.pendingBuy = null;
          Object.assign(state.design, {
            bgPreset: preset.id,
            bgStart: preset.bgStart,
            bgMid: preset.bgMid,
            bgEnd: preset.bgEnd,
            borderStyle: preset.borderStyle,
            borderColor: preset.borderColor,
            borderColor2: preset.borderColor2,
            glowColor: preset.glowColor || state.design.glowColor,
            showCastleArches: Boolean(preset.showCastleArches),
            showBanners: Boolean(preset.showBanners),
            showTorches: Boolean(preset.showTorches),
            showEmbers: Boolean(preset.showEmbers),
            showGlow: Boolean(preset.showGlow),
            showGridLines: Boolean(preset.showGridLines),
            showSakuraPetals: Boolean(preset.showSakuraPetals),
            showSparkleStars: Boolean(preset.showSparkleStars),
            showSoftHearts: Boolean(preset.showSoftHearts),
            showLaceBorder: Boolean(preset.showLaceBorder),
            showTechCorners: Boolean(preset.showTechCorners),
            showSpeedLines: Boolean(preset.showSpeedLines),
            showStarfield: Boolean(preset.showStarfield)
          });
          renderControlsOnly();
          updatePreviewOnly();
        });
      });

      const cancelBuy = container.querySelector('[data-action="cancel-buy"]');
      if (cancelBuy) {
        cancelBuy.addEventListener('click', () => {
          state.pendingBuy = null;
          renderControlsOnly();
        });
      }

      const confirmBuy = container.querySelector('[data-action="confirm-buy"]');
      if (confirmBuy) {
        confirmBuy.addEventListener('click', async () => {
          const item = state.pendingBuy;
          if (!item || state.buyingItem) return;
          state.buyingItem = true;
          renderControlsOnly();
          try {
            const res = await apiFetch(buildUrl('/buy', false), {
              method: 'POST',
              body: JSON.stringify({ itemId: item.shopId })
            });
            if (!res?.ok) throw new Error(res?.error || 'Gagal membeli item.');
            state.userSaldo = Number(res.userSaldo) || 0;
            state.unlockedShopItems = Array.isArray(res.unlockedShopItems) ? res.unlockedShopItems : state.unlockedShopItems;
            state.pendingBuy = null;
            toast(`${item.label} berhasil dibeli & dibuka!`);
            if (item.kind === 'theme') {
              const p = state.presets.find((x) => x.id === item.targetId);
              if (p) {
                Object.assign(state.design, {
                  bgPreset: p.id, bgStart: p.bgStart, bgMid: p.bgMid, bgEnd: p.bgEnd,
                  borderStyle: p.borderStyle, borderColor: p.borderColor, borderColor2: p.borderColor2,
                  glowColor: p.glowColor || state.design.glowColor,
                  showEmbers: Boolean(p.showEmbers), showGlow: Boolean(p.showGlow),
                  showGridLines: Boolean(p.showGridLines), showSakuraPetals: Boolean(p.showSakuraPetals),
                  showSparkleStars: Boolean(p.showSparkleStars), showSoftHearts: Boolean(p.showSoftHearts),
                  showLaceBorder: Boolean(p.showLaceBorder), showTechCorners: Boolean(p.showTechCorners),
                  showSpeedLines: Boolean(p.showSpeedLines), showStarfield: Boolean(p.showStarfield)
                });
              }
            } else if (item.kind === 'sticker') {
              addSticker(item.targetId);
            }
            renderShell();
          } catch (err) {
            toast(err.message || 'Gagal membeli item.', true);
          } finally {
            state.buyingItem = false;
            renderControlsOnly();
          }
        });
      }

      container.querySelectorAll('[data-select-el]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.selectedStickerUid = '';
          state.selectedEl = btn.getAttribute('data-select-el');
          renderControlsOnly();
          updatePreviewOnly();
        });
      });

      container.querySelectorAll('[data-st-cat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.stickerCat = btn.getAttribute('data-st-cat');
          renderControlsOnly();
        });
      });

      container.querySelectorAll('[data-add-sticker]').forEach((btn) => {
        btn.addEventListener('click', () => addSticker(btn.getAttribute('data-add-sticker')));
      });

      container.querySelectorAll('[data-pick-sticker]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.selectedStickerUid = btn.getAttribute('data-pick-sticker');
          renderControlsOnly();
          updatePreviewOnly();
        });
      });

      container.querySelectorAll('[data-st-action]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const action = btn.getAttribute('data-st-action');
          const list = state.design.stickers || (state.design.stickers = []);
          if (action === 'clear-all') {
            state.design.stickers = [];
            state.selectedStickerUid = '';
            renderControlsOnly();
            updatePreviewOnly();
            return;
          }
          const idx = list.findIndex((s) => s.uid === state.selectedStickerUid);
          if (idx < 0) return;
          if (action === 'del') {
            list.splice(idx, 1);
            state.selectedStickerUid = '';
          } else if (action === 'dup') {
            if (list.length >= state.maxStickers) {
              toast(`Maksimal ${state.maxStickers} stiker per kartu.`, true);
              return;
            }
            const copy = clone(list[idx]);
            copy.uid = genUid();
            copy.x = Math.min(CARD_W - 20, copy.x + 24);
            copy.y = Math.min(CARD_H - 20, copy.y + 18);
            list.push(copy);
            state.selectedStickerUid = copy.uid;
          } else if (action === 'front' && idx < list.length - 1) {
            const [item] = list.splice(idx, 1);
            list.splice(idx + 1, 0, item);
          } else if (action === 'back' && idx > 0) {
            const [item] = list.splice(idx, 1);
            list.splice(idx - 1, 0, item);
          }
          renderControlsOnly();
          updatePreviewOnly();
        });
      });

      const upload = container.querySelector('[data-role="pc-upload-bg"]');
      if (upload) {
        upload.addEventListener('change', async () => {
          const file = upload.files?.[0];
          if (!file) return;
          if (file.size > 4 * 1024 * 1024) {
            toast('Ukuran gambar maksimal 4 MB.', true);
            return;
          }
          const reader = new FileReader();
          reader.onload = async () => {
            try {
              const res = await apiFetch(buildUrl('/upload-bg', false), {
                method: 'POST',
                body: JSON.stringify({ scope: state.scope, imageDataUrl: reader.result })
              });
              if (!res?.ok) throw new Error(res?.error || 'Gagal mengunggah gambar.');
              state.design = clone(res.design);
              state.customBgDataUrl = res.dataUrl || reader.result;
              toast('Gambar latar berhasil disimpan.');
              renderControlsOnly();
              updatePreviewOnly();
            } catch (err) {
              toast(err.message || 'Gagal mengunggah gambar.', true);
            }
          };
          reader.readAsDataURL(file);
        });
      }

      const delBg = container.querySelector('[data-action="delete-bg"]');
      if (delBg) {
        delBg.addEventListener('click', async () => {
          try {
            const res = await apiFetch(buildUrl('/bg', true), { method: 'DELETE' });
            if (!res?.ok) throw new Error(res?.error || 'Gagal menghapus latar.');
            state.design = clone(res.design);
            state.customBgDataUrl = '';
            toast('Gambar latar dihapus.');
            renderControlsOnly();
            updatePreviewOnly();
          } catch (err) {
            toast(err.message || 'Gagal menghapus latar.', true);
          }
        });
      }
    }

    function renderShell() {
      if (state.busy || !state.design) {
        container.innerHTML = `<div class="rounded-xl border border-[#2A2E33] bg-[#1C1F22]/90 p-8 text-center text-sm text-zinc-400">Memuat Studio Desain Profil Card...</div>`;
        return;
      }

      const scopeBadge = isOwnerScope()
        ? `<span class="inline-flex items-center px-2 py-0.5 rounded-md border border-amber-500/40 bg-amber-500/15 text-[10px] font-semibold text-amber-300">Owner Eksklusif</span>`
        : `<span class="inline-flex items-center px-2 py-0.5 rounded-md border border-teal-500/40 bg-teal-500/15 text-[10px] font-semibold text-teal-300">User Biasa</span>`;

      const scopeSelector = state.mode === 'owner'
        ? `<select data-role="pc-scope" class="px-3 py-2 rounded-lg bg-[#131517] border border-[#2A2E33] text-xs font-medium text-zinc-100">
            <option value="default_user" ${state.scope==='default_user'?'selected':''}>Kartu User Biasa (Default)</option>
            ${state.bots.map((b) => `<option value="bot:${esc(b.id)}" ${state.scope==='bot:'+b.id?'selected':''}>Bot User: ${esc(b.botName || b.displayName)} (+${esc(b.phone)})</option>`).join('')}
            <option value="owner" ${state.scope==='owner'?'selected':''}>Kartu Owner (Eksklusif)</option>
           </select>`
        : `<div class="flex flex-wrap items-center gap-2">
            <span class="text-xs text-teal-300 font-medium">Kartu User · ${esc(state.botName)}</span>
            <span class="px-2 py-0.5 rounded-md border border-amber-500/35 bg-amber-500/10 text-[11px] font-semibold text-amber-300 tabular-nums">${state.userRegistered ? `${fmtRp(state.userSaldo)} · 🔥 ${state.userDailyStreak}h` : 'Belum !daftar'}</span>
           </div>`;

      container.innerHTML = `
        <div class="rounded-2xl border border-[#2A2E33] bg-[#1C1F22]/90 overflow-hidden">
          <div class="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-[#2A2E33]">
            <div>
              <div class="flex items-center gap-2">
                <h3 class="text-base font-semibold text-white">Studio Desain Profil Card</h3>
                ${scopeBadge}
              </div>
              <p class="text-xs text-zinc-400 mt-0.5">${isOwnerScope() ? 'Mengedit Kartu Owner eksklusif (terpisah dari user biasa).' : 'Mengedit Kartu User Biasa (tidak mengubah Kartu Owner).'} Geser elemen atau stiker langsung di atas kartu.</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              ${scopeSelector}
              <button type="button" data-action="preview" class="px-3 py-2 rounded-lg border border-[#2A2E33] bg-[#131517] hover:border-teal-400/60 text-xs font-medium text-zinc-200 whitespace-nowrap">Pratinjau PNG Asli</button>
              <button type="button" data-action="reset" class="px-3 py-2 rounded-lg border ${state.confirmReset?'border-rose-500 bg-rose-500/20 text-rose-200':'border-[#2A2E33] bg-[#131517] text-zinc-300 hover:border-rose-500/50'} text-xs font-medium whitespace-nowrap">${state.confirmReset?'Klik Lagi untuk Reset':'Reset Default'}</button>
              <button type="button" data-action="save" class="px-4 py-2 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-xs font-semibold text-white whitespace-nowrap">Simpan Desain</button>
            </div>
          </div>

          <div class="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_360px]">
            <div class="p-5 bg-[#121416]/80 flex flex-col justify-center gap-3 border-b xl:border-b-0 xl:border-r border-[#2A2E33]">
              <div data-role="pc-canvas" class="w-full max-w-[920px] mx-auto">${renderPreviewSvg()}</div>
              <p class="text-[11px] text-zinc-500 text-center">Ukuran asli 920 × 460 px · Tarik elemen atau stiker untuk memindah posisi · ${state.stickersCatalog.length} stiker & ${state.presets.length} tema latar tersedia.</p>
            </div>
            <div class="flex flex-col max-h-[700px]">
              <div class="grid grid-cols-3 border-b border-[#2A2E33] bg-[#16181A]">
                <button type="button" data-subtab="bg" class="py-2.5 text-xs font-semibold border-b-2 transition-colors ${state.subTab==='bg'?'border-teal-400 text-white':'border-transparent text-zinc-400 hover:text-zinc-200'}">Latar</button>
                <button type="button" data-subtab="el" class="py-2.5 text-xs font-semibold border-b-2 transition-colors ${state.subTab==='el'?'border-teal-400 text-white':'border-transparent text-zinc-400 hover:text-zinc-200'}">Elemen</button>
                <button type="button" data-subtab="st" class="py-2.5 text-xs font-semibold border-b-2 transition-colors ${state.subTab==='st'?'border-teal-400 text-white':'border-transparent text-zinc-400 hover:text-zinc-200'}">Stiker</button>
              </div>
              <div data-role="pc-controls" class="p-4 overflow-y-auto space-y-4"></div>
            </div>
          </div>
        </div>
        ${state.previewModalUrl ? `
          <div data-role="pc-modal" class="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
            <div class="max-w-4xl w-full rounded-2xl border border-[#2A2E33] bg-[#16181A] overflow-hidden shadow-2xl">
              <div class="flex items-center justify-between px-5 py-3.5 border-b border-[#2A2E33]">
                <span class="text-sm font-semibold text-white">Pratinjau Hasil Render PNG (WhatsApp)</span>
                <div class="flex items-center gap-2">
                  <a href="${state.previewModalUrl}" download="profil-card-${esc(state.scope.replace(/[^a-z0-9_-]/gi,'_'))}.png" class="px-3 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-xs font-semibold text-white">Unduh PNG</a>
                  <button type="button" data-action="close-modal" class="px-3 py-1.5 rounded-lg border border-[#2A2E33] text-xs text-zinc-300 hover:text-white">Tutup</button>
                </div>
              </div>
              <div class="p-5 bg-[#0D0F11]">
                <img src="${state.previewModalUrl}" alt="Pratinjau Profil Card" class="w-full h-auto rounded-xl border border-[#2A2E33]"/>
              </div>
            </div>
          </div>` : ''}
      `;

      const scopeEl = container.querySelector('[data-role="pc-scope"]');
      if (scopeEl) {
        scopeEl.addEventListener('change', () => load(scopeEl.value));
      }
      container.querySelectorAll('[data-subtab]').forEach((b) => {
        b.addEventListener('click', () => {
          state.subTab = b.getAttribute('data-subtab');
          syncTabButtons();
          renderControlsOnly();
        });
      });

      const saveBtn = container.querySelector('[data-action="save"]');
      if (saveBtn) {
        saveBtn.addEventListener('click', async () => {
          try {
            saveBtn.disabled = true;
            const res = await apiFetch(buildUrl('', false), {
              method: 'POST',
              body: JSON.stringify({ scope: state.scope, design: state.design })
            });
            if (!res?.ok) throw new Error(res?.error || 'Gagal menyimpan desain.');
            state.design = clone(res.design);
            toast('Desain profil card berhasil disimpan.');
          } catch (err) {
            toast(err.message || 'Gagal menyimpan desain.', true);
          } finally {
            saveBtn.disabled = false;
          }
        });
      }

      const prevBtn = container.querySelector('[data-action="preview"]');
      if (prevBtn) {
        prevBtn.addEventListener('click', async () => {
          try {
            prevBtn.disabled = true;
            prevBtn.textContent = 'Merender...';
            const res = await apiFetch(buildUrl('/preview', false), {
              method: 'POST',
              body: JSON.stringify({ scope: state.scope, design: state.design })
            });
            if (!res?.ok || !res.imageDataUrl) throw new Error(res?.error || 'Gagal merender PNG.');
            state.previewModalUrl = res.imageDataUrl;
            renderShell();
          } catch (err) {
            toast(err.message || 'Gagal merender pratinjau PNG.', true);
          } finally {
            prevBtn.disabled = false;
          }
        });
      }

      const resetBtn = container.querySelector('[data-action="reset"]');
      if (resetBtn) {
        resetBtn.addEventListener('click', async () => {
          if (!state.confirmReset) {
            state.confirmReset = true;
            renderShell();
            setTimeout(() => {
              if (state.confirmReset) { state.confirmReset = false; renderShell(); }
            }, 4000);
            return;
          }
          try {
            const res = await apiFetch(buildUrl('/reset', false), {
              method: 'POST',
              body: JSON.stringify({ scope: state.scope })
            });
            if (!res?.ok) throw new Error(res?.error || 'Gagal mereset desain.');
            state.design = clone(res.design);
            state.customBgDataUrl = '';
            state.selectedStickerUid = '';
            state.confirmReset = false;
            toast('Desain profil card dikembalikan ke bawaan.');
            renderShell();
          } catch (err) {
            toast(err.message || 'Gagal mereset desain.', true);
          }
        });
      }

      const closeBtn = container.querySelector('[data-action="close-modal"]');
      if (closeBtn) {
        closeBtn.addEventListener('click', () => {
          state.previewModalUrl = '';
          renderShell();
        });
      }
      const modal = container.querySelector('[data-role="pc-modal"]');
      if (modal) {
        modal.addEventListener('click', (e) => {
          if (e.target === modal) {
            state.previewModalUrl = '';
            renderShell();
          }
        });
      }

      bindDrag();
      renderControlsOnly();
    }

    return { load, refresh: () => load(state.scope) };
  }

  window.createProfileCardStudio = createProfileCardStudio;
})();
