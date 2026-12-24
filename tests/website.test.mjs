import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const websiteDir = path.join(root, 'website');
const assetsDir = path.join(websiteDir, 'assets');

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(clean.slice(i, i + 2), 16) / 255);
}

function relativeLuminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

test('website/site-config.js exports complete metadata without local secrets or PII', async () => {
  const configPath = path.join(websiteDir, 'site-config.js');
  assert.equal(fs.existsSync(configPath), true);
  const raw = fs.readFileSync(configPath, 'utf8');
  const forbiddenPatterns = [
    ['C:', 'Users', '27949'].join('\\'),
    ['192', '168', '1', '101'].join('.'),
    '127.0.0.1:8791',
  ];
  for (const forbidden of forbiddenPatterns) {
    assert.equal(raw.includes(forbidden), false, `site-config.js must not contain ${forbidden}`);
  }

  const { SITE_CONFIG: cfg } = await import('../website/site-config.js');
  for (const key of ['productName', 'version', 'stageBadge', 'siteUrl', 'hubUrl', 'githubRepoUrl', 'releaseDownloadUrl', 'releaseNotesUrl', 'docsUrl', 'license', 'heroArt', 'scopeArt', 'harnessArt', 'horizonArt']) {
    assert.equal(typeof cfg[key], 'string', `SITE_CONFIG.${key} must be a string`);
    assert.ok(cfg[key].trim().length > 0);
  }
  assert.ok(Array.isArray(cfg.screenshots) && cfg.screenshots.length >= 6);
});

test('website/assets/ bundles icon, all 4 optical artworks, and all screenshots cleanly', async () => {
  const { SITE_CONFIG } = await import('../website/site-config.js');
  for (const name of ['icon.png', SITE_CONFIG.heroArt, SITE_CONFIG.scopeArt, SITE_CONFIG.harnessArt, SITE_CONFIG.horizonArt]) {
    const p = path.join(assetsDir, name);
    assert.equal(fs.existsSync(p), true, `Missing required asset: ${name}`);
    assert.ok(fs.statSync(p).size > 2000);
  }
  for (const shot of SITE_CONFIG.screenshots) {
    const filePath = path.join(assetsDir, shot.file);
    assert.equal(fs.existsSync(filePath), true, `Missing website asset: ${shot.file}`);
    assert.ok(fs.statSync(filePath).size > 5000);
  }
});

test('website/index.html is self-contained, zero-CDN, bilingual, without jarring hero pill, and exposes CNC module tray', () => {
  const html = fs.readFileSync(path.join(websiteDir, 'index.html'), 'utf8');
  assert.equal(/fonts\.googleapis|fonts\.gstatic|cdn\.jsdelivr|unpkg\.com|cdnjs\.cloudflare/i.test(html), false);
  for (const forbidden of [['C:', 'Users', '27949'].join('\\'), ['192', '168', '1', '101'].join('.'), '127.0.0.1:8791']) {
    assert.equal(html.includes(forbidden), false);
  }
  assert.equal(html.includes('id="btn-hero-burst"'), false, 'Floating hero burst pill must stay removed');
  assert.equal(html.includes('class="nav-en"'), true, 'Top navigation must include bilingual English labels');
  assert.equal(html.includes('class="title-en"') && html.includes('class="title-zh"'), true, 'Hero title must be bilingual');
  assert.equal(html.includes('class="bilingual-h2"'), true, 'Section titles must be bilingual');

  for (const requiredId of ['hero-beams-svg', 'harness-beams-svg', 'horizon-beams-svg', 'cnc-tray', 'cnc-pieces', 'btn-toggle-theme', 'showcase-tabs', 'showcase-panel', 'showcase-img', 'lightbox', 'toast-host']) {
    assert.equal(html.includes(`id="${requiredId}"`), true, `index.html must include #${requiredId}`);
  }
  assert.equal(html.includes('id="hero-pulse-canvas"'), false, 'Old fuzzy canvas pulse overlay must stay removed');
  assert.equal(html.includes('<feGaussianBlur'), false, 'Animated SVG optical traces must not use feGaussianBlur (causes severe mobile FPS drop)');
  assert.equal(html.includes('data-optical-stage'), true, 'Optical SVG stages must support off-screen IntersectionObserver pausing');
  assert.equal(html.includes('class="slab-billet"'), true, '3D seamless extruded CNC slab billet must exist');
  assert.equal(html.includes('role="tabpanel"'), true);
  assert.equal(html.includes('assets/hero-optical-stage.jpg'), true);
  assert.equal(html.includes('assets/harness-optical-router.jpg'), true);
  assert.equal(html.includes('assets/global-optical-horizon.jpg'), true);
  assert.equal(/邀请制/.test(html), true);
  assert.equal(/公开共创大厅/.test(html), true);

  assert.equal(html.includes('href="privacy.html"'), true, 'index.html footer must link to privacy.html');

  const refs = [...html.matchAll(/(?<![-\w])(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  for (const ref of refs) {
    if (/^(?:https?:|mailto:|#)/i.test(ref)) continue;
    assert.equal(ref.includes('..'), false, `Local asset ref must not escape website/: ${ref}`);
    const clean = ref.replace(/^\.\//, '').split(/[?#]/)[0];
    if (!clean) continue;
    assert.equal(fs.existsSync(path.join(websiteDir, clean)), true, `Referenced asset missing inside website/: ${ref}`);
  }
});

test('website/privacy.html is self-contained, zero-CDN, bilingual, accurate, and PII-free', () => {
  const privacyPath = path.join(websiteDir, 'privacy.html');
  assert.equal(fs.existsSync(privacyPath), true, 'website/privacy.html must exist');
  const html = fs.readFileSync(privacyPath, 'utf8');
  assert.equal(/fonts\.googleapis|fonts\.gstatic|cdn\.jsdelivr|unpkg\.com|cdnjs\.cloudflare/i.test(html), false);
  for (const forbidden of [['C:', 'Users', '27949'].join('\\'), ['192', '168', '1', '101'].join('.'), '127.0.0.1:8791']) {
    assert.equal(html.includes(forbidden), false);
  }
  for (const expectedText of ['隐私说明', 'Privacy Notice', 'localStorage', 'scrypt', 'audit.log', 'Minisign', 'index.html']) {
    assert.equal(html.includes(expectedText), true, `privacy.html should document ${expectedText}`);
  }
  const refs = [...html.matchAll(/(?<![-\w])(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  for (const ref of refs) {
    if (/^(?:https?:|mailto:|#)/i.test(ref)) continue;
    assert.equal(ref.includes('..'), false, `privacy.html ref must not escape website/: ${ref}`);
    const clean = ref.replace(/^\.\//, '').split(/[?#]/)[0];
    if (!clean) continue;
    assert.equal(fs.existsSync(path.join(websiteDir, clean)), true, `privacy.html missing asset: ${ref}`);
  }
});

test('website/styles.css meets WCAG AA contrast, dual themes, sticky anchor offset, motion reduction, and mobile rules', () => {
  const css = fs.readFileSync(path.join(websiteDir, 'styles.css'), 'utf8');
  assert.equal(/fonts\.googleapis|cdn\.jsdelivr|unpkg\.com|cdnjs\.cloudflare/i.test(css), false);
  assert.equal(css.includes('html[data-theme="dark"]'), true);
  assert.equal(css.includes('prefers-reduced-motion'), true);
  assert.equal(css.includes('html[data-motion="reduce"]'), true);
  assert.equal(css.includes('rotateX(54deg) rotateZ(-45deg)'), true, '3D isometric CNC tray perspective must be active');
  assert.equal(css.includes('animation-play-state: paused'), true, 'Off-screen optical animations must pause automatically');
  assert.equal(/\.band\[id\][^{]*\{[^}]*scroll-margin-top:/s.test(css), true);
  assert.equal(/@media\s*\(max-width:\s*768px\)/.test(css), true);

  const rootBlock = /:root\s*\{([\s\S]*?)\}/.exec(css)?.[1] || '';
  const bg = /--bg:\s*(#[0-9a-f]{6})/i.exec(rootBlock)?.[1];
  const muted = /--muted:\s*(#[0-9a-f]{6})/i.exec(rootBlock)?.[1];
  const dim = /--dim:\s*(#[0-9a-f]{6})/i.exec(rootBlock)?.[1];
  assert.ok(bg && muted && dim);
  assert.ok(contrastRatio(muted, bg) >= 4.5, `--muted contrast ${contrastRatio(muted, bg).toFixed(2)} < 4.5`);
  assert.ok(contrastRatio(dim, bg) >= 4.5, `--dim contrast ${contrastRatio(dim, bg).toFixed(2)} < 4.5`);
});

test('website/app.js safely handles restricted storage, preferences, 3D isometric drag projection, and 4x4 CNC tray rules', async () => {
  const { safeStorageGet, safeStorageSet, resolveInitialTheme, resolveInitialMotion, screenDeltaToIso, INITIAL_TRAY_PIECES, canPlacePiece, moveOrSwapPiece } = await import('../website/app.js');

  // Verify exact inverse 3D isometric projection for rotateX(54deg) rotateZ(-45deg)
  const cos54 = Math.cos((54 * Math.PI) / 180);
  const s = Math.SQRT1_2;
  // Local (+100, 0) projects to screen (+100*s, -100*s*cos54)
  const invX = screenDeltaToIso(100 * s, -100 * s * cos54, 54, -45);
  assert.ok(Math.abs(invX.bx - 100) < 0.01 && Math.abs(invX.by) < 0.01, `Expected (100,0), got (${invX.bx}, ${invX.by})`);
  // Local (0, +100) projects to screen (+100*s, +100*s*cos54)
  const invY = screenDeltaToIso(100 * s, 100 * s * cos54, 54, -45);
  assert.ok(Math.abs(invY.bx) < 0.01 && Math.abs(invY.by - 100) < 0.01, `Expected (0,100), got (${invY.bx}, ${invY.by})`);

  const throwingStorage = {
    getItem() { throw new DOMException('Blocked', 'SecurityError'); },
    setItem() { throw new DOMException('Blocked', 'SecurityError'); },
  };
  assert.equal(safeStorageGet(throwingStorage, 'k'), null);
  assert.equal(safeStorageSet(throwingStorage, 'k', 'v'), false);

  const mem = new Map();
  const fakeStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
  assert.equal(resolveInitialTheme(fakeStorage), 'light');
  fakeStorage.setItem('agentlink_site_theme', 'dark');
  assert.equal(resolveInitialTheme(fakeStorage), 'dark');
  assert.equal(resolveInitialMotion(fakeStorage, true), 'reduce');

  // CNC tray: readme (2,3) can slide cleanly into empty cavity (3,3)
  assert.equal(canPlacePiece(INITIAL_TRAY_PIECES, 'readme', 3, 3), true);
  const slide = moveOrSwapPiece(INITIAL_TRAY_PIECES, 'readme', 3, 3);
  assert.equal(slide.moved, true);
  assert.equal(slide.swappedWith, null);
  assert.deepEqual({ x: slide.pieces.find((p) => p.id === 'readme').x, y: slide.pieces.find((p) => p.id === 'readme').y }, { x: 3, y: 3 });

  // CNC tray: equal-size 2x1 swap between auth (0,0) and billing (1,2) succeeds without overlap
  const swap = moveOrSwapPiece(INITIAL_TRAY_PIECES, 'auth', 1, 2);
  assert.equal(swap.moved, true);
  assert.equal(swap.swappedWith, 'billing');

  // CNC tray: attempting to overwrite the central yellow Hub key (1,1) is rejected
  const hitKey = moveOrSwapPiece(INITIAL_TRAY_PIECES, 'auth', 1, 1);
  assert.equal(hitKey.moved, false);
});

test('scripts/capture-website-screenshots.mjs captures clean V6 modals instead of reusing localhost test fixture screenshots', () => {
  const src = fs.readFileSync(path.join(root, 'scripts', 'capture-website-screenshots.mjs'), 'utf8');
  assert.equal(src.includes('18-role-members.png'), false);
  assert.equal(src.includes('16-collab-package-editor.png'), false);
  assert.equal(src.includes('11-harness-settings.png'), false);
});
