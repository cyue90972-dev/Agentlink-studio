#!/usr/bin/env node
/**
 * Real Microsoft Edge / Playwright verification for the standalone bilingual Concept C website
 * including the interactive draggable CNC titanium module tray.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const websiteDir = path.join(root, 'website');
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const shotDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-website-verify-'));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

function startStaticServer(dir) {
  const base = path.resolve(dir);
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname;
      try { pathname = decodeURIComponent(reqUrl.pathname); } catch { res.writeHead(400); return res.end('Bad request'); }
      if (pathname === '/') pathname = '/index.html';
      const resolved = path.resolve(base, `.${pathname}`);
      if (resolved !== base && !resolved.startsWith(base + path.sep)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }
      if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
        res.writeHead(404);
        return res.end('Not found');
      }
      const ext = path.extname(resolved).toLowerCase();
      res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(resolved).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

const { server, url } = await startStaticServer(websiteDir);
let browser;

try {
  browser = await chromium.launch({ executablePath: edge, headless: true, args: ['--no-sandbox', '--disable-gpu'] });

  const desktopCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  const page = await desktopCtx.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];
  const externalRequests = [];

  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('response', (res) => {
    const resUrl = res.url();
    if (!resUrl.startsWith(url) && !resUrl.startsWith('data:')) externalRequests.push(resUrl);
    if (res.status() >= 400) failedRequests.push(`${res.status()} ${resUrl}`);
  });

  await page.goto(url, { waitUntil: 'networkidle' });
  // Step-scroll down instantly so all scroll-triggered reveals animate in cleanly
  await page.evaluate(async () => {
    for (let y = 0; y <= document.body.scrollHeight; y += 500) {
      window.scrollTo({ top: y, behavior: 'instant' });
      await new Promise((r) => setTimeout(r, 60));
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
  });
  await page.waitForTimeout(700);

  const desktopCheck = await page.evaluate(() => {
    const imgs = [...document.querySelectorAll('img')];
    const brokenImgs = imgs.filter((img) => !img.complete || img.naturalWidth === 0).map((img) => img.getAttribute('src'));
    return {
      title: document.title,
      theme: document.documentElement.dataset.theme,
      motion: document.body.dataset.motion,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      tabCount: document.querySelectorAll('#showcase-tabs .gallery-tab').length,
      trayPieceCount: document.querySelectorAll('#cnc-pieces .cnc-piece').length,
      hasHeroSvg: Boolean(document.getElementById('hero-beams-svg')),
      hasHarnessSvg: Boolean(document.getElementById('harness-beams-svg')),
      hasHorizonSvg: Boolean(document.getElementById('horizon-beams-svg')),
      heroBeamCount: document.querySelectorAll('#hero-beams-svg .opt-core').length,
      trayTransform: getComputedStyle(document.getElementById('cnc-tray')).transform,
      hasRemovedPill: Boolean(document.getElementById('btn-hero-burst')),
      imgCount: imgs.length,
      brokenImgs,
      bodyBg: getComputedStyle(document.body).backgroundColor,
    };
  });

  assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join('; ')}`);
  assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join('; ')}`);
  assert.equal(failedRequests.length, 0, `Failed requests: ${failedRequests.join('; ')}`);
  assert.equal(externalRequests.length, 0, `Unexpected external network requests: ${externalRequests.join('; ')}`);
  assert.equal(desktopCheck.brokenImgs.length, 0, `Broken images: ${desktopCheck.brokenImgs.join(', ')}`);
  assert.ok(desktopCheck.scrollWidth <= desktopCheck.clientWidth, `Desktop overflow: ${desktopCheck.scrollWidth} > ${desktopCheck.clientWidth}`);
  assert.equal(desktopCheck.hasRemovedPill, false, 'Jarring floating hero pill must stay removed');
  assert.equal(desktopCheck.hasHeroSvg && desktopCheck.hasHarnessSvg && desktopCheck.hasHorizonSvg, true, 'All 3 SVG optical beam overlays must exist');
  assert.equal(desktopCheck.heroBeamCount, 12, `Expected 12 hero SVG core traces, got ${desktopCheck.heroBeamCount}`);
  assert.ok(desktopCheck.trayTransform.startsWith('matrix3d('), `Expected 3D isometric matrix3d on #cnc-tray, got ${desktopCheck.trayTransform}`);
  assert.equal(desktopCheck.trayPieceCount, 9, `Expected 9 CNC tray pieces, got ${desktopCheck.trayPieceCount}`);
  assert.equal(desktopCheck.theme, 'light');
  assert.equal(desktopCheck.bodyBg, 'rgb(245, 244, 240)');

  // Trigger synchronized Hero specular trace surge and capture Hero mid-glow
  await page.mouse.click(220, 620);
  await page.waitForTimeout(320);
  assert.equal(await page.locator('#hero-stage').evaluate((el) => el.classList.contains('is-surging')), true, 'Clicking hero stage must trigger .is-surging');
  const lightHeroShot = path.join(shotDir, 'website-hero-light.png');
  await page.screenshot({ path: lightHeroShot, fullPage: false });
  await page.waitForTimeout(1450);

  const lightShot = path.join(shotDir, 'website-desktop-light.png');
  await page.screenshot({ path: lightShot, fullPage: true });

  // Capture crisp closeups of 3D CNC Tray, Multi-Harness Router, and Global Horizon
  await page.locator('#isolation').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  const trayCloseupShot = path.join(shotDir, 'website-tray-3d.png');
  await page.locator('#module-tray-surface').screenshot({ path: trayCloseupShot });

  // Interactive 3D CNC Module Tray verification:
  // 1) Click README to slide into empty cavity along 3D isometric axis
  const readmePiece = page.locator('[data-piece-id="readme"]');
  const beforeBox = await readmePiece.boundingBox();
  await readmePiece.click();
  await page.waitForTimeout(420);
  const afterBox = await readmePiece.boundingBox();
  const movedDist = Math.hypot(afterBox.x - beforeBox.x, afterBox.y - beforeBox.y);
  assert.ok(movedDist > 25, `Clicking adjacent README tile should slide into empty 3D slot (moved ${movedDist.toFixed(1)}px)`);

  // 2) Real isometric pointer drag back to (2,3) along rotated -X axis (screen down-left)
  const cx = afterBox.x + afterBox.width / 2;
  const cy = afterBox.y + afterBox.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 46, cy + 28, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(420);
  const draggedBox = await readmePiece.boundingBox();
  const returnDist = Math.hypot(draggedBox.x - beforeBox.x, draggedBox.y - beforeBox.y);
  assert.ok(returnDist < 12, `Isometric 3D pointer drag should glide README back to original slot (err=${returnDist.toFixed(1)}px)`);

  // 3) Click yellow central HUB KEY to lock
  await page.locator('[data-piece-id="key"]').click();
  await page.waitForTimeout(200);
  assert.equal(await page.locator('#cnc-tray').getAttribute('data-locked'), 'true');
  await page.locator('[data-piece-id="auth"]').click();
  await page.waitForTimeout(150);
  assert.ok((await page.locator('#tray-readout').textContent()).includes('403'));
  await page.click('#btn-tray-reset');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#cnc-tray').getAttribute('data-locked'), 'false');

  // Interactive Multi-Harness Switchboard + SVG lane & prism activation + closeup screenshot
  await page.locator('#harnesses').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await page.locator('#harness-ledger li').nth(1).click();
  await page.waitForTimeout(260);
  assert.ok((await page.locator('#harness-live-label').textContent()).includes('Codex CLI'));
  assert.equal(await page.locator('#harness-beams-svg .h-core.is-active').getAttribute('data-lane'), '1');
  const harnessCloseupShot = path.join(shotDir, 'website-harness-svg.png');
  await page.locator('#harness-banner').screenshot({ path: harnessCloseupShot });

  // Global Horizon closeup screenshot
  await page.locator('#horizon-stage').scrollIntoViewIfNeeded();
  await page.waitForTimeout(450);
  const horizonCloseupShot = path.join(shotDir, 'website-horizon-svg.png');
  await page.locator('#horizon-stage').screenshot({ path: horizonCloseupShot });

  // Gallery tab switching + Home key + Lightbox focus restoration
  const thirdTab = page.locator('#showcase-tabs .gallery-tab').nth(2);
  await thirdTab.click();
  await page.waitForTimeout(200);
  assert.equal(await page.locator('#showcase-img').getAttribute('src'), 'assets/v6-scopemap-light.png');
  assert.equal(await thirdTab.getAttribute('aria-controls'), 'showcase-panel');
  await page.keyboard.press('Home');
  await page.waitForTimeout(150);
  assert.equal(await page.locator('#showcase-img').getAttribute('src'), 'assets/v6-overview-light.png');

  await page.click('#btn-open-lightbox');
  await page.waitForTimeout(150);
  assert.equal(await page.locator('#lightbox').isVisible(), true);
  assert.equal(await page.evaluate(() => document.body.style.overflow), 'hidden');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  assert.equal(await page.locator('#lightbox').isVisible(), false);
  assert.equal(await page.evaluate(() => document.body.style.overflow), '');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'btn-open-lightbox');

  // Theme toggle to dark mode
  await page.click('#btn-toggle-theme');
  await page.waitForTimeout(420);
  const darkCheck = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    bodyBg: getComputedStyle(document.body).backgroundColor,
  }));
  assert.equal(darkCheck.theme, 'dark');
  assert.equal(darkCheck.bodyBg, 'rgb(12, 14, 14)');

  // Navigate to Privacy Notice via footer link, verify theme persistence + light toggle + zero overflow
  await page.click('#footer-privacy-link');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(250);
  const privacyDarkCheck = await page.evaluate(() => ({
    pathname: location.pathname,
    title: document.title,
    theme: document.documentElement.dataset.theme,
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.equal(privacyDarkCheck.pathname, '/privacy.html');
  assert.equal(privacyDarkCheck.theme, 'dark', 'Privacy page must inherit persisted dark theme');
  assert.ok(privacyDarkCheck.scrollWidth <= privacyDarkCheck.clientWidth, 'Privacy page desktop overflow');
  await page.click('#btn-toggle-theme');
  await page.waitForTimeout(350);
  const privacyShot = path.join(shotDir, 'website-privacy-light.png');
  await page.screenshot({ path: privacyShot, fullPage: true });
  await desktopCtx.close();

  // OS reduced-motion check
  const reducedCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', locale: 'zh-CN' });
  const reducedPage = await reducedCtx.newPage();
  await reducedPage.goto(url, { waitUntil: 'networkidle' });
  await reducedPage.waitForTimeout(200);
  const reducedState = await reducedPage.evaluate(() => ({
    htmlMotion: document.documentElement.dataset.motion,
    bodyMotion: document.body.dataset.motion,
    heroOpacity: getComputedStyle(document.querySelector('.hero-title')).opacity,
  }));
  assert.equal(reducedState.htmlMotion, 'reduce');
  assert.equal(reducedState.bodyMotion, 'reduce');
  assert.equal(reducedState.heroOpacity, '1');
  await reducedCtx.close();

  // Mobile 390x844 overflow check
  const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN' });
  const mobilePage = await mobileCtx.newPage();
  await mobilePage.goto(url, { waitUntil: 'networkidle' });
  await mobilePage.waitForTimeout(300);
  const mobileState = await mobilePage.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(mobileState.scrollWidth <= mobileState.clientWidth, `Mobile overflow: ${mobileState.scrollWidth} > ${mobileState.clientWidth}`);
  const mobileShot = path.join(shotDir, 'website-mobile-light.png');
  await mobilePage.screenshot({ path: mobileShot, fullPage: false });
  await mobilePage.locator('#module-tray-surface').scrollIntoViewIfNeeded();
  await mobilePage.waitForTimeout(250);
  const mobileTrayShot = path.join(shotDir, 'website-mobile-tray.png');
  await mobilePage.locator('#module-tray-surface').screenshot({ path: mobileTrayShot });
  await mobilePage.goto(`${url}/privacy.html`, { waitUntil: 'networkidle' });
  await mobilePage.waitForTimeout(200);
  const mobilePrivacyState = await mobilePage.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(mobilePrivacyState.scrollWidth <= mobilePrivacyState.clientWidth, `Mobile privacy overflow: ${mobilePrivacyState.scrollWidth} > ${mobilePrivacyState.clientWidth}`);
  await mobileCtx.close();

  console.log(JSON.stringify({
    status: 'WEBSITE UI VERIFICATION PASSED',
    desktop: desktopCheck,
    dark: darkCheck,
    privacy: privacyDarkCheck,
    reduced: reducedState,
    mobile: mobileState,
    mobilePrivacy: mobilePrivacyState,
    screenshots: { lightHeroShot, lightShot, trayCloseupShot, harnessCloseupShot, horizonCloseupShot, privacyShot, mobileShot, mobileTrayShot },
  }, null, 2));
} finally {
  if (browser) await browser.close().catch(() => {});
  server.close();
}
