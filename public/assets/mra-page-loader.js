(function () {
  if (typeof window === 'undefined' || window.__mraLoaderInitialized) return;
  window.__mraLoaderInitialized = true;

  const LOGO_EMBLEM_SRC = '/assets/aistudio/image_0e4d95ec.png';
  const TRANSITION_KEY = 'mra_loader_transition_at';
  const DEFAULT_DURATION_MS = 1080;

  const preloadImg = new Image();
  preloadImg.src = LOGO_EMBLEM_SRC;

  const style = document.createElement('style');
  style.id = 'mra-page-loader-styles';
  style.textContent = `
    #mraPageLoader {
      position: fixed;
      inset: 0;
      z-index: 99999;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      background: rgba(9, 16, 26, 0.96);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      transition: opacity 240ms cubic-bezier(0.16, 1, 0.3, 1), visibility 240ms linear;
    }
    #mraPageLoader.is-active {
      opacity: 1;
      visibility: visible;
      pointer-events: auto;
      transition: opacity 120ms ease-out, visibility 0ms linear;
    }
    #mraPageLoader.is-instant {
      opacity: 1;
      visibility: visible;
      pointer-events: auto;
      transition: none;
    }
    .mra-loader-stage {
      position: relative;
      width: 196px;
      height: 148px;
      display: flex;
      align-items: center;
      justify-content: center;
      perspective: 900px;
    }
    .mra-loader-orbit {
      position: absolute;
      width: 156px;
      height: 156px;
      pointer-events: none;
      opacity: 0.72;
      animation: mraOrbitSpin 1.3s linear infinite;
    }
    .mra-loader-frame {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      opacity: 0;
      will-change: transform, opacity;
      transform-style: preserve-3d;
      backface-visibility: hidden;
    }
    .mra-loader-glyph {
      width: 92px;
      height: 92px;
      display: block;
      filter: drop-shadow(0 0 18px rgba(16, 185, 129, 0.22));
    }
    .mra-loader-emblem {
      width: 164px;
      height: auto;
      max-height: 112px;
      object-fit: contain;
      display: block;
      user-select: none;
      -webkit-user-drag: none;
    }
    .mra-loader-track {
      margin-top: 14px;
      width: 108px;
      height: 2px;
      border-radius: 9999px;
      background: rgba(255, 255, 255, 0.08);
      overflow: hidden;
    }
    .mra-loader-bar {
      width: 100%;
      height: 100%;
      border-radius: 9999px;
      background: linear-gradient(90deg, #1ED796 0%, #00B4D8 100%);
      transform-origin: left center;
      transform: scaleX(0);
    }

    #mraPageLoader.is-animating .mra-step-m {
      animation: mraStepM var(--mra-dur, 1080ms) cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
    #mraPageLoader.is-animating .mra-step-r {
      animation: mraStepR var(--mra-dur, 1080ms) cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
    #mraPageLoader.is-animating .mra-step-a {
      animation: mraStepA var(--mra-dur, 1080ms) cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
    #mraPageLoader.is-animating .mra-step-full {
      animation: mraStepFull var(--mra-dur, 1080ms) cubic-bezier(0.16, 1, 0.3, 1) forwards;
    }
    #mraPageLoader.is-animating .mra-loader-bar {
      animation: mraBarFill var(--mra-dur, 1080ms) cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }

    #mraPageLoader.is-settle .mra-step-m,
    #mraPageLoader.is-settle .mra-step-r,
    #mraPageLoader.is-settle .mra-step-a {
      opacity: 0 !important;
      animation: none !important;
    }
    #mraPageLoader.is-settle .mra-step-full {
      opacity: 1;
      transform: rotateY(0deg) rotate(0deg) scale(1);
      animation: none !important;
    }
    #mraPageLoader.is-settle .mra-loader-bar {
      transform: scaleX(1);
      animation: none !important;
    }

    @keyframes mraOrbitSpin {
      0% { transform: rotate(0deg); }
      100% { transform: rotate(360deg); }
    }
    @keyframes mraBarFill {
      0% { transform: scaleX(0.06); }
      100% { transform: scaleX(1); }
    }
    @keyframes mraStepM {
      0%   { opacity: 0; transform: rotateY(-88deg) rotate(-18deg) scale(0.72); }
      8%   { opacity: 1; transform: rotateY(0deg) rotate(0deg) scale(1.04); }
      19%  { opacity: 1; transform: rotateY(0deg) rotate(0deg) scale(1); }
      26%  { opacity: 0; transform: rotateY(88deg) rotate(18deg) scale(0.74); }
      100% { opacity: 0; transform: rotateY(88deg) rotate(18deg) scale(0.74); }
    }
    @keyframes mraStepR {
      0%, 22% { opacity: 0; transform: rotateY(-88deg) rotate(-18deg) scale(0.72); }
      31%     { opacity: 1; transform: rotateY(0deg) rotate(0deg) scale(1.04); }
      42%     { opacity: 1; transform: rotateY(0deg) rotate(0deg) scale(1); }
      50%     { opacity: 0; transform: rotateY(88deg) rotate(18deg) scale(0.74); }
      100%    { opacity: 0; transform: rotateY(88deg) rotate(18deg) scale(0.74); }
    }
    @keyframes mraStepA {
      0%, 46% { opacity: 0; transform: rotateY(-88deg) rotate(-18deg) scale(0.72); }
      55%     { opacity: 1; transform: rotateY(0deg) rotate(0deg) scale(1.04); }
      66%     { opacity: 1; transform: rotateY(0deg) rotate(0deg) scale(1); }
      74%     { opacity: 0; transform: rotateY(88deg) rotate(18deg) scale(0.74); }
      100%    { opacity: 0; transform: rotateY(88deg) rotate(18deg) scale(0.74); }
    }
    @keyframes mraStepFull {
      0%, 70% { opacity: 0; transform: rotateY(-85deg) rotate(-16deg) scale(0.74); }
      84%     { opacity: 1; transform: rotateY(0deg) rotate(0deg) scale(1.05); }
      92%, 100% { opacity: 1; transform: rotateY(0deg) rotate(0deg) scale(1); }
    }

    @media (prefers-reduced-motion: reduce) {
      .mra-loader-orbit { animation: none !important; }
      #mraPageLoader.is-animating .mra-step-m,
      #mraPageLoader.is-animating .mra-step-r,
      #mraPageLoader.is-animating .mra-step-a {
        display: none !important;
      }
      #mraPageLoader.is-animating .mra-step-full {
        animation: none !important;
        opacity: 1 !important;
        transform: none !important;
      }
    }
  `;
  (document.head || document.documentElement).appendChild(style);

  let overlayEl = null;
  let activeTimer = null;
  let midTimer = null;

  function ensureOverlay() {
    if (overlayEl && document.body && overlayEl.parentNode === document.body) {
      return overlayEl;
    }
    overlayEl = document.getElementById('mraPageLoader');
    if (!overlayEl) {
      overlayEl = document.createElement('div');
      overlayEl.id = 'mraPageLoader';
      overlayEl.setAttribute('aria-hidden', 'true');
      overlayEl.innerHTML = `
        <div class="mra-loader-stage">
          <svg class="mra-loader-orbit" viewBox="0 0 160 160" fill="none" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <linearGradient id="mraOrbitGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#1ED796" stop-opacity="0.9"/>
                <stop offset="100%" stop-color="#00B4D8" stop-opacity="0.1"/>
              </linearGradient>
            </defs>
            <circle cx="80" cy="80" r="72" stroke="rgba(255,255,255,0.06)" stroke-width="1.5"/>
            <path d="M80 8 A72 72 0 0 1 152 80" stroke="url(#mraOrbitGrad)" stroke-width="2.5" stroke-linecap="round"/>
            <path d="M80 152 A72 72 0 0 1 8 80" stroke="url(#mraOrbitGrad)" stroke-width="2" stroke-linecap="round" opacity="0.65"/>
          </svg>

          <!-- Step 1: Letter M -->
          <div class="mra-loader-frame mra-step-m">
            <svg class="mra-loader-glyph" viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg">
              <defs>
                <linearGradient id="mraGradM" x1="10" y1="15" x2="90" y2="85" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stop-color="#1ED796"/>
                  <stop offset="100%" stop-color="#00B4D8"/>
                </linearGradient>
              </defs>
              <path d="M16 82V22L50 57L84 22V82" stroke="url(#mraGradM)" stroke-width="10" stroke-linecap="square" stroke-linejoin="miter"/>
            </svg>
          </div>

          <!-- Step 2: Letter r -->
          <div class="mra-loader-frame mra-step-r">
            <svg class="mra-loader-glyph" viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg">
              <defs>
                <linearGradient id="mraGradR" x1="20" y1="20" x2="80" y2="85" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stop-color="#1ED796"/>
                  <stop offset="100%" stop-color="#00B4D8"/>
                </linearGradient>
              </defs>
              <path d="M35 82V34" stroke="url(#mraGradR)" stroke-width="10" stroke-linecap="square"/>
              <path d="M35 49C38 35 50 28 66 30" stroke="url(#mraGradR)" stroke-width="10" stroke-linecap="square"/>
            </svg>
          </div>

          <!-- Step 3: Letter A -->
          <div class="mra-loader-frame mra-step-a">
            <svg class="mra-loader-glyph" viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg">
              <defs>
                <linearGradient id="mraGradA" x1="15" y1="15" x2="85" y2="85" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stop-color="#1ED796"/>
                  <stop offset="100%" stop-color="#00B4D8"/>
                </linearGradient>
              </defs>
              <path d="M18 84L50 16L82 84" stroke="url(#mraGradA)" stroke-width="10" stroke-linecap="square" stroke-linejoin="miter"/>
              <path d="M32 60H68" stroke="url(#mraGradA)" stroke-width="9" stroke-linecap="square"/>
            </svg>
          </div>

          <!-- Step 4: Full Emblem Logo (Image 2 only, no text) -->
          <div class="mra-loader-frame mra-step-full">
            <img class="mra-loader-emblem" src="${LOGO_EMBLEM_SRC}" alt="Logo Mr. A" />
          </div>
        </div>
        <div class="mra-loader-track" aria-hidden="true">
          <div class="mra-loader-bar"></div>
        </div>
      `;
    }
    if (document.body && overlayEl.parentNode !== document.body) {
      document.body.appendChild(overlayEl);
    }
    return overlayEl;
  }

  function clearTimers() {
    if (activeTimer) {
      clearTimeout(activeTimer);
      activeTimer = null;
    }
    if (midTimer) {
      clearTimeout(midTimer);
      midTimer = null;
    }
  }

  function hideLoader() {
    if (!overlayEl) return;
    clearTimers();
    overlayEl.classList.remove('is-active', 'is-instant', 'is-animating', 'is-settle');
  }

  function playMraPageLoader({ durationMs = DEFAULT_DURATION_MS, keepVisibleAtEnd = false, instant = false, onMidpoint = null, onComplete = null } = {}) {
    const el = ensureOverlay();
    if (!el) {
      if (typeof onMidpoint === 'function') onMidpoint();
      if (typeof onComplete === 'function') onComplete();
      return;
    }

    clearTimers();
    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const effectiveDur = reducedMotion ? 180 : Math.max(500, Number(durationMs) || DEFAULT_DURATION_MS);

    el.style.setProperty('--mra-dur', `${effectiveDur}ms`);
    el.classList.remove('is-animating', 'is-settle', 'is-active', 'is-instant');
    void el.offsetWidth;

    el.classList.add(instant ? 'is-instant' : 'is-active', 'is-animating');

    if (typeof onMidpoint === 'function') {
      midTimer = setTimeout(() => {
        midTimer = null;
        try { onMidpoint(); } catch {}
      }, Math.round(effectiveDur * 0.45));
    }

    activeTimer = setTimeout(() => {
      activeTimer = null;
      if (!keepVisibleAtEnd) {
        el.classList.remove('is-active', 'is-instant');
        setTimeout(() => {
          el.classList.remove('is-animating', 'is-settle');
        }, 260);
      }
      if (typeof onComplete === 'function') {
        try { onComplete(); } catch {}
      }
    }, effectiveDur);
  }

  function settleFromTransition() {
    const el = ensureOverlay();
    if (!el) return;
    clearTimers();
    el.classList.remove('is-animating');
    el.classList.add('is-instant', 'is-settle');
    activeTimer = setTimeout(() => {
      activeTimer = null;
      el.classList.remove('is-instant', 'is-active');
      setTimeout(() => {
        el.classList.remove('is-settle');
      }, 260);
    }, 180);
  }

  function handleInitialLoad() {
    let justNavigated = false;
    try {
      const ts = Number(sessionStorage.getItem(TRANSITION_KEY) || 0);
      if (ts && Date.now() - ts < 4000) {
        justNavigated = true;
      }
      sessionStorage.removeItem(TRANSITION_KEY);
    } catch {}

    if (justNavigated) {
      settleFromTransition();
    } else {
      playMraPageLoader({ durationMs: 1020, instant: true });
    }
  }

  function bindNavigationLinks() {
    document.addEventListener('click', (ev) => {
      if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) {
        return;
      }
      const anchor = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
      if (!anchor) return;
      if (anchor.hasAttribute('download')) return;
      const targetAttr = (anchor.getAttribute('target') || '').trim().toLowerCase();
      if (targetAttr && targetAttr !== '_self') return;

      const rawHref = (anchor.getAttribute('href') || '').trim();
      if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:') || rawHref.startsWith('mailto:') || rawHref.startsWith('tel:')) {
        return;
      }

      let dest;
      try {
        dest = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (dest.origin !== window.location.origin) return;
      if (dest.pathname === window.location.pathname && dest.search === window.location.search && dest.hash) {
        return;
      }

      ev.preventDefault();
      try {
        sessionStorage.setItem(TRANSITION_KEY, String(Date.now()));
      } catch {}

      playMraPageLoader({
        durationMs: 920,
        keepVisibleAtEnd: true,
        onComplete: () => {
          window.location.assign(dest.href);
        }
      });
    }, true);

    window.addEventListener('pageshow', (ev) => {
      if (ev.persisted) {
        hideLoader();
      }
    });
  }

  window.playMraPageLoader = playMraPageLoader;
  window.hideMraPageLoader = hideLoader;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      handleInitialLoad();
      bindNavigationLinks();
    }, { once: true });
  } else {
    handleInitialLoad();
    bindNavigationLinks();
  }
})();
