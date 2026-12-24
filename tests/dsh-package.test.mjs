import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TOOLKIT_ROOT } from './helpers.mjs';

function read(relative) {
  return fs.readFileSync(path.join(TOOLKIT_ROOT, ...relative.split('/')), 'utf8');
}

test('DSH bundle manifest, patch, locales and icon reference real files', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, 'agentlink-mvp');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.main, './dsh/index.js');
  assert.equal(pkg.exports['.'], './dsh/index.js');
  assert.equal(pkg.exports['./icon'], './icon.svg');
  assert.equal(pkg.dsh.bundle.patch, './dsh/cordis.patch.yml');
  assert.match(pkg.engines.dsh, /0\.3\.0-rc\.3/);

  for (const relative of [
    'dsh/index.js', 'dsh/skill.md', 'dsh/cordis.patch.yml', 'locale/en.json',
    'locale/zh.json', 'icon.svg', 'bin/agentlink.mjs', 'README.md', 'LICENSE',
  ]) {
    assert.ok(fs.existsSync(path.join(TOOLKIT_ROOT, ...relative.split('/'))), `${relative} must exist for the bundle`);
  }

  const patch = read('dsh/cordis.patch.yml');
  assert.match(patch, /id:\s*agentlink\b/);
  assert.match(patch, /name:\s*agentlink-mvp\b/);

  for (const localeName of ['en', 'zh']) {
    const locale = JSON.parse(read(`locale/${localeName}.json`));
    assert.equal(locale.meta.title, 'AgentLink');
    assert.ok(locale.meta.description.length > 30, `${localeName} description should explain the plugin`);
    assert.equal(Object.hasOwn(locale.meta, 'detail'), false, 'omit detail when there is no feature image');
  }

  const icon = read('icon.svg');
  assert.match(icon, /<svg[^>]*width="36"[^>]*height="36"[^>]*viewBox="0 0 36 36"/);
  assert.equal(/<script/i.test(icon), false);
  assert.match(icon, /<\/svg>/);
  assert.ok(Buffer.byteLength(icon) < 256 * 1024);
});

test('DSH bundle publishes only the runtime files by default and keeps package metadata readable', () => {
  const pkg = JSON.parse(read('package.json'));
  for (const required of ['bin', 'src', 'dsh', 'locale', 'docs', 'icon.svg', 'README.md', 'package.json']) {
    assert.ok(pkg.files.includes(required), `files should include ${required}`);
  }
  const en = JSON.parse(read('locale/en.json'));
  assert.match(en.meta.description, /agentlink\.json/);
  assert.match(en.meta.description, /agentlink/);
});
