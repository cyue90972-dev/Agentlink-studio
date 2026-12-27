import { SITE_CONFIG } from './site-config.js';

export const THEME_KEY = 'agentlink_site_theme';
export const MOTION_KEY = 'agentlink_site_motion';

export function safeStorageGet(storage, key) {
  if (!storage || typeof storage.getItem !== 'function') return null;
  try { return storage.getItem(key); } catch { return null; }
}

export function safeStorageSet(storage, key, value) {
  if (!storage || typeof storage.setItem !== 'function') return false;
  try { storage.setItem(key, String(value)); return true; } catch { return false; }
}

export function resolveInitialTheme(storage) {
  const saved = safeStorageGet(storage, THEME_KEY);
  return saved === 'dark' || saved === 'light' ? saved : 'light';
}

export function resolveInitialMotion(storage, prefersReduced = false) {
  const saved = safeStorageGet(storage, MOTION_KEY);
  if (saved === 'reduce' || saved === 'full') return saved;
  return prefersReduced ? 'reduce' : 'full';
}

/**
 * Inverse projection from 2D screen pointer delta (dx, dy) into the 3D isometric
 * tray plane transformed by rotateX(tiltDeg) rotateZ(rotDeg).
 * Guarantees mouse drags glide pixel-faithfully along the angled 3D aluminum tray.
 */
export function screenDeltaToIso(dx, dy, tiltDeg = 54, rotDeg = -45) {
  const radX = (tiltDeg * Math.PI) / 180;
  const radZ = (rotDeg * Math.PI) / 180;
  const cosX = Math.cos(radX);
  const cosZ = Math.cos(radZ);
  const sinZ = Math.sin(radZ);
  // Undo rotateX(tiltDeg) foreshortening on Y, then undo rotateZ(rotDeg)
  const ux = dx;
  const uy = dy / Math.max(0.2, cosX);
  const bx = ux * cosZ + uy * sinZ;
  const by = -ux * sinZ + uy * cosZ;
  return { bx, by };
}

// 4x4 Interactive 3D CNC Module Tray layout
export const INITIAL_TRAY_PIECES = Object.freeze([
  { id: 'auth', path: 'src/auth/', owner: 'AGENT A', mat: 'mat-ceramic', x: 0, y: 0, w: 2, h: 1 },
  { id: 'docs', path: 'docs/', owner: 'AGENT C', mat: 'mat-titanium', x: 2, y: 0, w: 1, h: 1 },
  { id: 'api', path: 'src/api/', owner: 'AGENT B', mat: 'mat-glass', x: 3, y: 0, w: 1, h: 2 },
  { id: 'ui', path: 'src/ui/', owner: 'AGENT A', mat: 'mat-glass', x: 0, y: 1, w: 1, h: 2 },
  { id: 'key', path: 'HUB KEY', owner: 'LOCK', mat: 'mat-key', x: 1, y: 1, w: 2, h: 1, isKey: true },
  { id: 'billing', path: 'src/pay/', owner: 'AGENT B', mat: 'mat-titanium', x: 1, y: 2, w: 2, h: 1 },
  { id: 'verify', path: 'verify/', owner: 'READONLY', mat: 'mat-ceramic', x: 3, y: 2, w: 1, h: 1 },
  { id: 'tests', path: 'tests/', owner: 'AGENT C', mat: 'mat-ceramic', x: 0, y: 3, w: 2, h: 1 },
  { id: 'readme', path: 'README', owner: 'FREE', mat: 'mat-glass', x: 2, y: 3, w: 1, h: 1 },
]);

export function canPlacePiece(pieces, movingId, nx, ny, gridSize = 4) {
  const moving = pieces.find((p) => p.id === movingId);
  if (!moving) return false;
  if (nx < 0 || ny < 0 || nx + moving.w > gridSize || ny + moving.h > gridSize) return false;
  for (const other of pieces) {
    if (other.id === movingId) continue;
    const overlapX = nx < other.x + other.w && nx + moving.w > other.x;
    const overlapY = ny < other.y + other.h && ny + moving.h > other.y;
    if (overlapX && overlapY) return false;
  }
  return true;
}

export function moveOrSwapPiece(pieces, movingId, nx, ny, gridSize = 4) {
  const moving = pieces.find((p) => p.id === movingId);
  if (!moving) return { moved: false, swappedWith: null, pieces };
  if (nx === moving.x && ny === moving.y) return { moved: false, swappedWith: null, pieces };
  if (nx < 0 || ny < 0 || nx + moving.w > gridSize || ny + moving.h > gridSize) {
    return { moved: false, swappedWith: null, pieces };
  }
  if (canPlacePiece(pieces, movingId, nx, ny, gridSize)) {
    const next = pieces.map((p) => (p.id === movingId ? { ...p, x: nx, y: ny } : p));
    return { moved: true, swappedWith: null, pieces: next };
  }
  const blockers = pieces.filter((o) => {
    if (o.id === movingId) return false;
    return nx < o.x + o.w && nx + moving.w > o.x && ny < o.y + o.h && ny + moving.h > o.y;
  });
  if (blockers.length === 1 && !blockers[0].isKey && blockers[0].w === moving.w && blockers[0].h === moving.h) {
    const target = blockers[0];
    const next = pieces.map((p) => {
      if (p.id === movingId) return { ...p, x: target.x, y: target.y };
      if (p.id === target.id) return { ...p, x: moving.x, y: moving.y };
      return p;
    });
    return { moved: true, swappedWith: target.id, pieces: next };
  }
  return { moved: false, swappedWith: null, pieces };
}

function getBrowserStorage() {
  try { return window.localStorage; } catch { return null; }
}

function initWebsite() {
  const storage = getBrowserStorage();
  const prefersReduced = typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const state = {
    theme: resolveInitialTheme(storage),
    motion: resolveInitialMotion(storage, prefersReduced),
    activeShotIndex: 0,
    activeHarnessLane: 2,
    trayLocked: false,
    trayPieces: INITIAL_TRAY_PIECES.map((p) => ({ ...p })),
    surgeTimer: 0,
  };

  // 1. Hydrate config values
  document.querySelectorAll('[data-bind]').forEach((el) => {
    const key = el.getAttribute('data-bind');
    if (key && typeof SITE_CONFIG[key] === 'string') el.textContent = SITE_CONFIG[key];
  });
  document.querySelectorAll('[data-bind-href]').forEach((el) => {
    const key = el.getAttribute('data-bind-href');
    if (key && typeof SITE_CONFIG[key] === 'string') el.setAttribute('href', SITE_CONFIG[key]);
  });

  const vpsCmd = document.getElementById('cmd-vps-deploy');
  if (vpsCmd && SITE_CONFIG.siteUrl && SITE_CONFIG.hubUrl) {
    try {
      const siteHost = new URL(SITE_CONFIG.siteUrl).host;
      const hubHost = new URL(SITE_CONFIG.hubUrl).host;
      vpsCmd.textContent =
        `sudo bash deploy/vps-install.sh --site-domain ${siteHost} --hub-domain ${hubHost}\n` +
        `node scripts/verify-public-hub.mjs --site ${SITE_CONFIG.siteUrl} --hub ${SITE_CONFIG.hubUrl} --check-open-registration --check-port-closed`;
    } catch { /* keep fallback */ }
  }

  // 2. Toast helper
  const toastHost = document.getElementById('toast-host');
  function showToast(message) {
    if (!toastHost) return;
    const item = document.createElement('div');
    item.className = 'toast';
    item.textContent = message;
    toastHost.appendChild(item);
    window.setTimeout(() => item.remove(), 2200);
  }

  // 3. Theme & Motion state
  const themeBtn = document.getElementById('btn-toggle-theme');
  function applyTheme(next, persist = true) {
    state.theme = next === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = state.theme;
    if (themeBtn) {
      themeBtn.textContent = state.theme === 'dark' ? '切换浅色画廊' : '切换深色模式';
      themeBtn.setAttribute('aria-pressed', String(state.theme === 'dark'));
    }
    if (persist) safeStorageSet(storage, THEME_KEY, state.theme);
  }
  function applyMotion(next) {
    state.motion = next === 'reduce' ? 'reduce' : 'full';
    document.documentElement.dataset.motion = state.motion;
    document.body.dataset.motion = state.motion;
  }
  themeBtn?.addEventListener('click', () => {
    const next = state.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next, true);
    showToast(next === 'dark' ? '已切换深色模式' : '已切换浅色画廊');
  });

  // 4. Scroll filament + desktop-only hero parallax + rAF scroll throttle + off-screen SVG pause
  const filament = document.getElementById('scroll-filament');
  const heroBackdrop = document.querySelector('.hero-backdrop');
  const revealEls = [...document.querySelectorAll('.reveal-on-scroll')];
  const isCoarseOrCompact = () => window.innerWidth <= 768
    || (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches);

  function checkReveals() {
    const vh = window.innerHeight || 900;
    for (const el of revealEls) {
      if (!el.classList.contains('is-pending')) continue;
      if (el.getBoundingClientRect().top <= vh + 240) {
        el.classList.remove('is-pending');
        el.classList.add('is-visible');
      }
    }
  }
  let scrollRafId = 0;
  function updateScrollEffects() {
    scrollRafId = 0;
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    const progress = Math.max(0, Math.min(1, window.scrollY / maxScroll));
    if (filament) filament.style.transform = `scaleX(${progress})`;
    if (heroBackdrop && state.motion === 'full') {
      if (isCoarseOrCompact()) {
        if (heroBackdrop.style.transform) heroBackdrop.style.transform = '';
      } else {
        const shift = Math.min(44, window.scrollY * 0.075);
        heroBackdrop.style.transform = `translate3d(0, ${shift.toFixed(1)}px, 0)`;
      }
    }
    checkReveals();
  }
  function onScroll() {
    if (!scrollRafId) scrollRafId = window.requestAnimationFrame(updateScrollEffects);
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('hashchange', () => {
    revealEls.forEach((el) => { el.classList.remove('is-pending'); el.classList.add('is-visible'); });
  });

  // Pause off-screen SVG optical animations & background tabs to keep mobile 60-120fps
  const opticalStages = [...document.querySelectorAll('[data-optical-stage]')];
  if (typeof IntersectionObserver !== 'undefined' && opticalStages.length) {
    const stageObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        entry.target.classList.toggle('is-inview', entry.isIntersecting);
      }
    }, { rootMargin: '120px 0px 120px 0px', threshold: 0.01 });
    opticalStages.forEach((el) => stageObserver.observe(el));
  } else {
    opticalStages.forEach((el) => el.classList.add('is-inview'));
  }
  document.addEventListener('visibilitychange', () => {
    document.documentElement.classList.toggle('is-tab-hidden', document.hidden);
  });

  if (state.motion === 'full' && typeof IntersectionObserver !== 'undefined') {
    const vh = window.innerHeight || 900;
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.remove('is-pending');
          entry.target.classList.add('is-visible');
          io.unobserve(entry.target);
        }
      }
    }, { threshold: 0.01, rootMargin: '0px 0px 240px 0px' });
    revealEls.forEach((el) => {
      if (el.getBoundingClientRect().top > vh + 40) {
        el.classList.add('is-pending');
        io.observe(el);
      } else {
        el.classList.add('is-visible');
      }
    });
  } else {
    revealEls.forEach((el) => el.classList.add('is-visible'));
  }
  updateScrollEffects();

  // 5. Click anywhere on Hero stage to trigger synchronized Apple Silicon specular trace surge
  const heroStage = document.getElementById('hero-stage');
  heroStage?.addEventListener('click', (event) => {
    if (state.motion === 'reduce' || event.target.closest('a, button')) return;
    heroStage.classList.remove('is-surging');
    void heroStage.offsetWidth;
    heroStage.classList.add('is-surging');
    window.clearTimeout(state.surgeTimer);
    state.surgeTimer = window.setTimeout(() => heroStage.classList.remove('is-surging'), 1650);
  });

  // 6. Magnetic pill CTAs + 3D tilt gallery frame
  if (state.motion === 'full') {
    document.querySelectorAll('.magnetic').forEach((btn) => {
      btn.addEventListener('pointermove', (e) => {
        const r = btn.getBoundingClientRect();
        const dx = ((e.clientX - r.left) / r.width - 0.5) * 10;
        const dy = ((e.clientY - r.top) / r.height - 0.5) * 8;
        btn.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
      });
      btn.addEventListener('pointerleave', () => { btn.style.transform = ''; });
    });

    document.querySelectorAll('[data-tilt-card]').forEach((card) => {
      card.addEventListener('pointermove', (e) => {
        const r = card.getBoundingClientRect();
        const nx = (e.clientX - r.left) / r.width;
        const ny = (e.clientY - r.top) / r.height;
        const rx = (0.5 - ny) * 4.2;
        const ry = (nx - 0.5) * 4.2;
        card.style.setProperty('--mx', `${(nx * 100).toFixed(1)}%`);
        card.style.setProperty('--my', `${(ny * 100).toFixed(1)}%`);
        card.style.transform = `perspective(1000px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`;
      });
      card.addEventListener('pointerleave', () => { card.style.transform = ''; });
    });
  }

  // 7. True 3D Isometric Interactive CNC Titanium Module Tray
  const cncTray = document.getElementById('cnc-tray');
  const cncPiecesHost = document.getElementById('cnc-pieces');
  const trayReadout = document.getElementById('tray-readout');
  const trayLockBtn = document.getElementById('btn-tray-lock');
  const trayLockLabel = document.getElementById('btn-tray-lock-label');

  function setTrayMessage(text, tone = '') {
    if (!trayReadout) return;
    trayReadout.textContent = text;
    trayReadout.className = `tray-readout mono ${tone ? `is-${tone}` : ''}`.trim();
  }

  function trayMetrics() {
    if (!cncPiecesHost) return { cell: 58, gap: 5 };
    // Use un-transformed layout offsetWidth (250px inside 286px slab) for exact local board units
    const size = cncPiecesHost.offsetWidth || 250;
    const gap = 5;
    const cell = (size - gap * 3) / 4;
    return { cell, gap };
  }

  function layoutTrayPieces() {
    if (!cncPiecesHost) return;
    const { cell, gap } = trayMetrics();
    for (const p of state.trayPieces) {
      const el = cncPiecesHost.querySelector(`[data-piece-id="${p.id}"]`);
      if (!el || el.classList.contains('is-dragging')) continue;
      const wPx = p.w * cell + (p.w - 1) * gap;
      const hPx = p.h * cell + (p.h - 1) * gap;
      const xPx = p.x * (cell + gap);
      const yPx = p.y * (cell + gap);
      const zLift = p.isKey ? 13 : 11;
      el.style.width = `${wPx.toFixed(1)}px`;
      el.style.height = `${hPx.toFixed(1)}px`;
      el.style.transform = `translate3d(${xPx.toFixed(1)}px, ${yPx.toFixed(1)}px, ${zLift}px)`;
    }
  }

  function syncTrayLockUi() {
    if (cncTray) cncTray.dataset.locked = String(state.trayLocked);
    if (trayLockBtn) {
      trayLockBtn.classList.toggle('is-locked', state.trayLocked);
      const useEl = trayLockBtn.querySelector('use');
      if (useEl) useEl.setAttribute('href', state.trayLocked ? '#i-lock' : '#i-unlock');
    }
    if (trayLockLabel) trayLockLabel.textContent = state.trayLocked ? '已锁定' : '未锁定';
    const keyEl = cncPiecesHost?.querySelector('[data-piece-id="key"]');
    if (keyEl) {
      const useEl = keyEl.querySelector('use');
      if (useEl) useEl.setAttribute('href', state.trayLocked ? '#i-lock' : '#i-unlock');
      const label = keyEl.querySelector('.key-text');
      if (label) label.textContent = state.trayLocked ? 'LOCKED' : 'HUB KEY';
      const sub = keyEl.querySelector('.piece-tag');
      if (sub) sub.textContent = state.trayLocked ? '租约已锁' : '点此上锁';
    }
  }

  function toggleTrayLock() {
    state.trayLocked = !state.trayLocked;
    syncTrayLockUi();
    if (state.trayLocked) {
      setTrayMessage('Hub 锁扣已旋紧 — 拖拽任意模块都会触发 403 门禁弹回', 'ok');
    } else {
      setTrayMessage('已解锁 — 拎起任意 3D 模块拖入空位或互换位置');
    }
  }

  function renderTrayPieces() {
    if (!cncPiecesHost) return;
    cncPiecesHost.innerHTML = '';
    for (const piece of state.trayPieces) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `cnc-piece ${piece.mat}`;
      btn.dataset.pieceId = piece.id;
      if (piece.isKey) {
        btn.setAttribute('aria-label', '点击旋转黄色机械锁扣切换锁定状态');
        btn.innerHTML = `
          <span class="key-knob"><svg class="icon"><use href="#i-unlock"/></svg><span class="key-text">HUB KEY</span></span>
          <span class="piece-tag">点此上锁</span>
          <span class="key-lever" aria-hidden="true"></span>
        `;
        btn.addEventListener('click', toggleTrayLock);
      } else {
        btn.setAttribute('aria-label', `可移动 3D 模块 ${piece.path}`);
        btn.innerHTML = `
          <span class="piece-path">${piece.path}</span>
          <span class="piece-tag">${piece.owner}</span>
        `;
        attachPieceDrag(btn, piece.id);
      }
      cncPiecesHost.appendChild(btn);
    }
    syncTrayLockUi();
    layoutTrayPieces();
  }

  function tryNudgePiece(pieceId) {
    const p = state.trayPieces.find((item) => item.id === pieceId);
    if (!p) return false;
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (const [dx, dy] of dirs) {
      const res = moveOrSwapPiece(state.trayPieces, pieceId, p.x + dx, p.y + dy);
      if (res.moved && !res.swappedWith) {
        state.trayPieces = res.pieces;
        layoutTrayPieces();
        setTrayMessage(`已滑入空槽：${p.path} → 列 ${p.x + dx + 1} 行 ${p.y + dy + 1}`, 'ok');
        return true;
      }
    }
    return false;
  }

  function attachPieceDrag(el, pieceId) {
    // Tactile Z-lift on hover
    el.addEventListener('pointerenter', () => {
      if (el.classList.contains('is-dragging') || state.trayLocked) return;
      const p = state.trayPieces.find((item) => item.id === pieceId);
      if (!p) return;
      const { cell, gap } = trayMetrics();
      const xPx = p.x * (cell + gap);
      const yPx = p.y * (cell + gap);
      el.style.transform = `translate3d(${xPx.toFixed(1)}px, ${yPx.toFixed(1)}px, 16px)`;
    });
    el.addEventListener('pointerleave', () => {
      if (!el.classList.contains('is-dragging')) layoutTrayPieces();
    });

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const piece = state.trayPieces.find((item) => item.id === pieceId);
      if (!piece) return;

      if (state.trayLocked) {
        el.classList.remove('is-bouncing');
        void el.offsetWidth;
        el.classList.add('is-bouncing');
        setTrayMessage(`✕ 403 拦截：${piece.path} 已被 ${piece.owner} 锁定，先点中央黄色锁扣解锁`, 'warn');
        return;
      }

      const { cell, gap } = trayMetrics();
      const step = cell + gap;
      const baseX = piece.x * step;
      const baseY = piece.y * step;
      const startClientX = e.clientX;
      const startClientY = e.clientY;
      let movedPixels = 0;

      el.setPointerCapture?.(e.pointerId);
      el.classList.add('is-dragging');
      // Immediately lift up in Z-space like picking up a machined block!
      el.style.transform = `translate3d(${baseX.toFixed(1)}px, ${baseY.toFixed(1)}px, 28px)`;

      const onMove = (ev) => {
        const sdx = ev.clientX - startClientX;
        const sdy = ev.clientY - startClientY;
        movedPixels = Math.hypot(sdx, sdy);
        const { bx, by } = screenDeltaToIso(sdx, sdy, 54, -45);
        const maxW = (4 - piece.w) * step;
        const maxH = (4 - piece.h) * step;
        const clampedX = Math.max(-8, Math.min(maxW + 8, baseX + bx));
        const clampedY = Math.max(-8, Math.min(maxH + 8, baseY + by));
        el.style.transform = `translate3d(${clampedX.toFixed(1)}px, ${clampedY.toFixed(1)}px, 28px)`;
      };

      const finish = (ev) => {
        el.removeEventListener('pointermove', onMove);
        el.removeEventListener('pointerup', finish);
        el.removeEventListener('pointercancel', finish);
        el.classList.remove('is-dragging');

        if (movedPixels < 8) {
          if (!tryNudgePiece(pieceId)) {
            setTrayMessage(`${piece.path}（${piece.owner}）— 按住拎起可拖入空槽或互换同尺寸块`);
            layoutTrayPieces();
          }
          return;
        }

        const { bx, by } = screenDeltaToIso(ev.clientX - startClientX, ev.clientY - startClientY, 54, -45);
        const targetX = Math.max(0, Math.min(4 - piece.w, Math.round((baseX + bx) / step)));
        const targetY = Math.max(0, Math.min(4 - piece.h, Math.round((baseY + by) / step)));
        const result = moveOrSwapPiece(state.trayPieces, pieceId, targetX, targetY);
        if (result.moved) {
          state.trayPieces = result.pieces;
          layoutTrayPieces();
          if (result.swappedWith) {
            const other = state.trayPieces.find((item) => item.id === result.swappedWith);
            setTrayMessage(`已互换区域：${piece.path} ⇄ ${other?.path || result.swappedWith}`, 'ok');
          } else {
            setTrayMessage(`已落位空槽：${piece.path} → 列 ${targetX + 1} 行 ${targetY + 1}`, 'ok');
          }
        } else {
          layoutTrayPieces();
          el.classList.remove('is-bouncing');
          void el.offsetWidth;
          el.classList.add('is-bouncing');
          setTrayMessage('✕ 写范围不可重叠：目标位置已被其他尺寸模块占用', 'warn');
        }
      };

      el.addEventListener('pointermove', onMove);
      el.addEventListener('pointerup', finish);
      el.addEventListener('pointercancel', finish);
    });
  }

  trayLockBtn?.addEventListener('click', toggleTrayLock);
  document.getElementById('btn-tray-shuffle')?.addEventListener('click', () => {
    if (state.trayLocked) {
      setTrayMessage('✕ 已锁定状态无法重排，先点中央黄色锁扣解锁', 'warn');
      return;
    }
    const movable = state.trayPieces.filter((p) => !p.isKey);
    for (let i = 0; i < 16; i += 1) {
      const pick = movable[Math.floor(Math.random() * movable.length)];
      const current = state.trayPieces.find((item) => item.id === pick.id);
      const tx = Math.floor(Math.random() * (5 - current.w));
      const ty = Math.floor(Math.random() * (5 - current.h));
      const res = moveOrSwapPiece(state.trayPieces, current.id, tx, ty);
      if (res.moved) state.trayPieces = res.pieces;
    }
    layoutTrayPieces();
    setTrayMessage('已重新排布 3D 写范围模块 — 互不重叠', 'ok');
  });
  document.getElementById('btn-tray-reset')?.addEventListener('click', () => {
    state.trayLocked = false;
    state.trayPieces = INITIAL_TRAY_PIECES.map((p) => ({ ...p }));
    syncTrayLockUi();
    layoutTrayPieces();
    setTrayMessage('已还原默认 3D 模块排布');
  });

  renderTrayPieces();
  window.addEventListener('resize', layoutTrayPieces);

  // 8. Museum Gallery with Gliding Inkbar + Accessible Lightbox
  const tabsHost = document.getElementById('showcase-tabs');
  const inkbar = document.getElementById('gallery-inkbar');
  const showcasePanel = document.getElementById('showcase-panel');
  const shotImg = document.getElementById('showcase-img');
  const shotTitle = document.getElementById('showcase-title');
  const shotCaption = document.getElementById('showcase-caption');
  const lightbox = document.getElementById('lightbox');
  const lightboxImg = document.getElementById('lightbox-img');
  const lightboxCaption = document.getElementById('lightbox-caption');
  const shots = Array.isArray(SITE_CONFIG.screenshots) ? SITE_CONFIG.screenshots : [];
  let lastFocusedBeforeLightbox = null;

  function syncInkbar() {
    if (!tabsHost || !inkbar) return;
    const active = tabsHost.querySelector('.gallery-tab.is-active');
    if (!active) return;
    inkbar.style.width = `${active.offsetWidth - 20}px`;
    inkbar.style.transform = `translateX(${active.offsetLeft + 10}px)`;
  }

  function selectShot(index) {
    if (!shots.length) return;
    const bounded = ((index % shots.length) + shots.length) % shots.length;
    state.activeShotIndex = bounded;
    const shot = shots[bounded];
    if (shotImg) {
      shotImg.classList.add('is-swapping');
      shotImg.src = `assets/${shot.file}`;
      shotImg.alt = shot.title;
      window.setTimeout(() => shotImg.classList.remove('is-swapping'), 160);
    }
    if (shotTitle) shotTitle.textContent = shot.title;
    if (shotCaption) shotCaption.textContent = shot.caption;
    if (showcasePanel) showcasePanel.setAttribute('aria-labelledby', `showcase-tab-${shot.id}`);
    if (tabsHost) {
      tabsHost.querySelectorAll('.gallery-tab').forEach((btn, idx) => {
        const active = idx === bounded;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', String(active));
        btn.tabIndex = active ? 0 : -1;
      });
      syncInkbar();
    }
  }

  if (tabsHost && shots.length) {
    tabsHost.innerHTML = '';
    shots.forEach((shot, index) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = `showcase-tab-${shot.id}`;
      btn.className = 'gallery-tab';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-controls', 'showcase-panel');
      btn.textContent = shot.tabLabel;
      btn.addEventListener('click', () => selectShot(index));
      btn.addEventListener('keydown', (event) => {
        let nextIndex = null;
        if (event.key === 'ArrowRight') nextIndex = index + 1;
        else if (event.key === 'ArrowLeft') nextIndex = index - 1;
        else if (event.key === 'Home') nextIndex = 0;
        else if (event.key === 'End') nextIndex = shots.length - 1;
        if (nextIndex !== null) {
          event.preventDefault();
          selectShot(nextIndex);
          tabsHost.querySelectorAll('.gallery-tab')[state.activeShotIndex]?.focus();
        }
      });
      tabsHost.appendChild(btn);
    });
    selectShot(0);
    window.addEventListener('resize', syncInkbar);
  }

  function openLightbox() {
    const shot = shots[state.activeShotIndex];
    if (!lightbox || !shot) return;
    lastFocusedBeforeLightbox = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (lightboxImg) { lightboxImg.src = `assets/${shot.file}`; lightboxImg.alt = shot.title; }
    if (lightboxCaption) lightboxCaption.textContent = `${shot.tabLabel} · ${shot.title}`;
    lightbox.hidden = false;
    document.body.style.overflow = 'hidden';
    document.getElementById('lightbox-close')?.focus();
  }
  function closeLightbox() {
    if (!lightbox || lightbox.hidden) return;
    lightbox.hidden = true;
    document.body.style.overflow = '';
    if (lastFocusedBeforeLightbox && typeof lastFocusedBeforeLightbox.focus === 'function') lastFocusedBeforeLightbox.focus();
    lastFocusedBeforeLightbox = null;
  }
  document.getElementById('btn-open-lightbox')?.addEventListener('click', openLightbox);
  document.getElementById('showcase-frame-btn')?.addEventListener('click', openLightbox);
  document.getElementById('lightbox-close')?.addEventListener('click', closeLightbox);
  lightbox?.querySelector('[data-close-lightbox]')?.addEventListener('click', closeLightbox);
  document.addEventListener('keydown', (event) => {
    if (!lightbox || lightbox.hidden) return;
    if (event.key === 'Escape') { closeLightbox(); return; }
    if (event.key === 'Tab') {
      const focusables = [...lightbox.querySelectorAll('button, [href], [tabindex]:not([tabindex="-1"])')].filter((el) => !el.disabled);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  });

  // 9. Interactive Multi-Harness SVG Conduit Switchboard
  const harnessNames = [
    'LANE 01 · Gemini CLI — ACP over stdio',
    'LANE 02 · Codex CLI — codex exec --json',
    'LANE 03 · DSH Agent Bridge — ACP over stdio',
    'LANE 04 · Qwen Code — ACP over stdio',
    'LANE 05 · Kimi Code — ACP over stdio',
  ];
  const harnessLabel = document.getElementById('harness-live-label');
  const harnessItems = [...document.querySelectorAll('#harness-ledger li')];
  const harnessSvgNodes = [...document.querySelectorAll('#harness-beams-svg .h-lane, #harness-beams-svg .h-prism')];

  function selectHarness(lane) {
    state.activeHarnessLane = lane;
    harnessItems.forEach((li) => li.classList.toggle('is-active', Number(li.dataset.lane) === lane));
    harnessSvgNodes.forEach((n) => n.classList.toggle('is-active', Number(n.dataset.lane) === lane));
    if (harnessLabel) harnessLabel.textContent = harnessNames[lane] || harnessNames[2];
  }
  harnessItems.forEach((li) => {
    const lane = Number(li.dataset.lane || 0);
    li.addEventListener('mouseenter', () => selectHarness(lane));
    li.addEventListener('click', () => selectHarness(lane));
    li.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectHarness(lane); } });
  });

  // 10. Copy buttons with safe fallback
  async function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try { await navigator.clipboard.writeText(text); return true; } catch { /* fallback */ }
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
      document.body.appendChild(ta);
      ta.focus({ preventScroll: true });
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return Boolean(ok);
    } catch { return false; }
  }
  document.querySelectorAll('[data-copy-target]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-copy-target');
      const text = id ? document.getElementById(id)?.textContent?.trim() || '' : '';
      if (!text) return;
      const ok = await copyText(text);
      showToast(ok ? '已复制命令' : '请手动选择并复制命令');
    });
  });

  applyTheme(state.theme, false);
  applyMotion(state.motion);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initWebsite, { once: true });
  else initWebsite();
}
