/**
 * Playwright UI check for the new harness selector (does not call a model):
 * settings lists all five harnesses, shows login hints, saves a selection and
 * the sidebar switches to the chosen harness.
 */
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHubServer } from '../hub/server.mjs';
import { createStudioWebServer } from '../studio/web-server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlink-harness-ui-'));
let hub; let studio; let browser; let exitCode = 0;
const report = { startedAt: new Date().toISOString(), passed: false };
try {
  hub = await createHubServer({ dataDir: path.join(workRoot, 'hub'), host: '127.0.0.1', port: 0, quiet: true });
  process.env.AGENTLINK_STUDIO_NAME = 'Harness 界面测试';
  process.env.AGENTLINK_STUDIO_HUB_URL = hub.url;
  process.env.AGENTLINK_STUDIO_HARNESS = 'dsh';
  studio = await createStudioWebServer({ dataDir: path.join(workRoot, 'studio'), port: 0, autoHub: false });
  browser = await chromium.launch({ executablePath: edge, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage({ viewport: { width: 1420, height: 900 }, locale: 'zh-CN' });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto(studio.url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.hero-title', { timeout: 20_000 });
  await page.waitForFunction(() => document.querySelector('#agent-status')?.textContent.includes('DSH Agent Bridge'));
  await page.click('#btn-settings');
  await page.waitForSelector('#set-harness');
  const labels = await page.locator('#set-harness option').allTextContents();
  assert.equal(labels.length, 6);
  for (const expected of ['DSH Agent Bridge', 'Antigravity CLI', 'Codex CLI', 'Gemini CLI', 'Qwen Code', 'Kimi Code']) {
    assert.ok(labels.some((label) => label.includes(expected)), `settings should list ${expected}`);
  }
  assert.equal(await page.locator('#set-harness').inputValue(), 'dsh');
  await page.selectOption('#set-harness', 'codex');
  const note = await page.locator('#set-harness-note').innerText();
  assert.match(note, /codex login/i);
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(root, 'docs', 'screenshots', '11-harness-settings.png') });
  await page.click('#set-save');
  await page.waitForFunction(() => document.querySelector('#agent-status')?.textContent.includes('Codex CLI 已检测到'), undefined, { timeout: 20_000 });
  assert.equal(studio.service.store.profile.harness, 'codex');
  assert.equal(pageErrors.length, 0);
  report.optionLabels = labels;
  report.savedHarness = studio.service.store.profile.harness;
  report.sidebarAfterSave = (await page.locator('#agent-status').innerText()).replace(/\s+/g, ' ').slice(0, 300);
  report.passed = true;
  console.log('HARNESS UI CHECK PASSED');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  exitCode = 1;
  console.error('HARNESS UI CHECK FAILED:', error.stack || error);
  report.error = String(error.stack || error);
} finally {
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, 'docs', 'studio-harness-ui.json'), JSON.stringify(report, null, 2));
  if (browser) await browser.close().catch(() => {});
  if (studio) await studio.close().catch(() => {});
  if (hub) await hub.close().catch(() => {});
  try { fs.rmSync(workRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* ignore */ }
  process.exitCode = exitCode;
}
