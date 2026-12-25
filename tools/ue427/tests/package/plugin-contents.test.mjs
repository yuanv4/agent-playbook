import assert from 'node:assert/strict';
import { accessSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildPlugin } from '../../../../scripts/build-plugin.mjs';
import { validateMarketplaceConfig, validateMcpConfig, validatePluginManifest } from '../../../../scripts/plugin-config.mjs';
import { ue427StandaloneFiles } from '../../dev/runtime-files.mjs';
import { allSkills } from '../../../../tests/fixtures/bundled-skills.mjs';
import { runNode } from '../fixtures/subprocess.mjs';

const ueRoot = fileURLToPath(new URL('../../', import.meta.url));
const repoRoot = resolve(ueRoot, '../..');
const configDir = join(repoRoot, 'config', 'plugin');

const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function listAllFiles(dir, prefix = '') {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => compareCodeUnits(a.name, b.name))) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listAllFiles(full, rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

test('buildPlugin outputs deterministic zero-duplication altair-mode release layout', t => {
  const base = mkdtempSync(join(tmpdir(), 'altair-mode-contents-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const out1 = join(base, 'out1');
  const out2 = join(base, 'out2');

  const res1 = buildPlugin({ outputDir: out1 });
  const res2 = buildPlugin({ outputDir: out2 });
  assert.deepEqual(res1.skills, res2.skills);
  assert.deepEqual(res1.skills, allSkills);
  assert.equal(res1.version, res2.version);

  const files1 = listAllFiles(out1);
  const files2 = listAllFiles(out2);
  assert.deepEqual(files1, files2, 'release file trees must be deterministic');
  for (const rel of files1) {
    assert.deepEqual(readFileSync(join(out1, rel)), readFileSync(join(out2, rel)), `byte drift in ${rel}`);
  }

  const pluginRoot = join(out1, 'plugins', 'altair-mode');
  const ueOut = join(pluginRoot, 'tools', 'ue427');
  const expectedConfigPlugin = JSON.parse(readFileSync(join(configDir, 'plugin.json'), 'utf8'));
  const builtPlugin = JSON.parse(readFileSync(join(pluginRoot, 'plugin.json'), 'utf8'));
  const builtMcp = JSON.parse(readFileSync(join(pluginRoot, 'mcp.json'), 'utf8'));
  const builtMarket = JSON.parse(readFileSync(join(out1, '.agents', 'plugins', 'marketplace.json'), 'utf8'));

  assert.equal(builtPlugin.version, expectedConfigPlugin.version);
  assert.equal(validatePluginManifest(builtPlugin, configDir).ok, true);
  assert.equal(validateMcpConfig(builtMcp, configDir).ok, true);
  assert.equal(validateMarketplaceConfig(builtMarket).ok, true);

  for (const rel of [
    'README.md',
    '.agents/plugins/marketplace.json',
    'plugins/altair-mode/plugin.json',
    'plugins/altair-mode/mcp.json',
    'plugins/altair-mode/LICENSE',
    'plugins/altair-mode/THIRD-PARTY-LICENSES.txt',
    'plugins/altair-mode/skills/altair-mode/worker.md',
    'plugins/altair-mode/skills/altair-mode/procedures/ue427.md',
    'plugins/altair-mode/skills/altair-mode/scripts/check-playbooks.mjs',
    'plugins/altair-mode/tools/ue427/bin/server.mjs',
    'plugins/altair-mode/tools/ue427/bin/service.mjs',
    'plugins/altair-mode/tools/ue427/docs/mcp.md',
    'plugins/altair-mode/tools/ue427/native/UE427EditorBridge/UE427EditorBridge.uplugin',
    'plugins/altair-mode/tools/ue427/native/UE427EditorBridge/Config/FilterPlugin.ini',
    ...ue427StandaloneFiles.map(file => `plugins/altair-mode/tools/ue427/${file}`),
  ]) {
    assert.equal(statSync(join(out1, rel)).isFile(), true, `missing ${rel}`);
  }

  assert.ok(readFileSync(join(ueOut, 'bin/server.mjs'), 'utf8').startsWith('#!/usr/bin/env node\n'));
  const filterRel = 'native/UE427EditorBridge/Config/FilterPlugin.ini';
  assert.deepEqual(readFileSync(join(ueOut, filterRel)), readFileSync(join(ueRoot, filterRel)));

  const notices = readFileSync(join(pluginRoot, 'THIRD-PARTY-LICENSES.txt'), 'utf8');
  for (const author of ['Lauren Tan', 'Matt Pocock', 'Anthropic, PBC', 'Evgeny Poberezkin', 'Colin McDonnell']) {
    assert.ok(notices.includes(author), `THIRD-PARTY-LICENSES.txt missing ${author}`);
  }

  for (const forbidden of [
    'package.json',
    'bin',
    'native',
    'scripts',
    'skills',
    'plugins/agent-playbook',
    'plugins/ue427',
    'plugins/altair-mode/skills/ue427',
    'plugins/altair-mode/package.json',
    'plugins/altair-mode/mcp_config.json',
    'plugins/altair-mode/tools/ue427/package.json',
    'plugins/altair-mode/tools/ue427/node_modules',
    'plugins/altair-mode/tools/ue427/dev',
    'plugins/altair-mode/tools/ue427/tests',
    'plugins/altair-mode/node_modules',
    'node_modules',
  ]) {
    assert.equal(existsSync(join(out1, forbidden)), false, `forbidden release path exists: ${forbidden}`);
  }
  for (const rel of files1) {
    assert.doesNotMatch(rel, /(^|\/)(?:evals|node_modules|dev|tests)(\/|$)/, `forbidden file leaked into release: ${rel}`);
    assert.doesNotMatch(rel, /(^|\/)mcp_config\.json$/, `forbidden mcp_config.json leaked: ${rel}`);
    assert.doesNotMatch(rel, /(^|\/)(?:AGENTS|CLAUDE)\.md$/i, `unexpected agent instruction file leaked: ${rel}`);
  }

  const validator = join(pluginRoot, 'skills/altair-mode/scripts/check-playbooks.mjs');
  const result = runNode([validator, base, '--show'], { cwd: base });
  assert.equal(result.status, 0, result.stderr);
  const books = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(books), ['ue427.build-package', 'ue427.develop', 'ue427.diagnose', 'ue427.system-change']);
  assert.ok(books['ue427.develop'].some(step => step.anchor === 'verify' && step.action === 'Builtin'));
});

test('packaged plugin documentation local links resolve to files and headings', t => {
  const base = mkdtempSync(join(tmpdir(), 'altair-mode-links-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const { pluginDir } = buildPlugin({ outputDir: join(base, 'release') });
  const docs = listAllFiles(pluginDir).filter(file => file.endsWith('.md')).map(file => join(pluginDir, file));
  assert.ok(docs.length > 0, 'expected packaged markdown docs');
  for (const document of docs) {
    const text = readFileSync(document, 'utf8').replace(/^```[^\n]*\n[\s\S]*?^```/gm, '');
    const links = [...text.matchAll(/\]\(<?([^)>]+)>?\)/g), ...text.matchAll(/^\[[^\]]+\]:\s*<?([^>\s]+)>?/gm)];
    for (const [, link] of links) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(link)) continue;
      const [path, fragment] = link.split('#');
      const target = path ? resolve(dirname(document), decodeURIComponent(path)) : document;
      accessSync(target);
      if (!fragment || !target.endsWith('.md')) continue;
      const targetText = readFileSync(target, 'utf8');
      const headings = new Set();
      for (const heading of targetText.matchAll(/^#{1,6} +(.+)$/gm)) {
        const baseHeading = heading[1].toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\-\s]/gu, '').replace(/ /g, '-').trim();
        let slug = baseHeading;
        for (let index = 1; headings.has(slug); index++) slug = `${baseHeading}-${index}`;
        headings.add(slug);
      }
      assert.ok(headings.has(decodeURIComponent(fragment)), `${document}: missing heading in ${link}`);
    }
  }
});
