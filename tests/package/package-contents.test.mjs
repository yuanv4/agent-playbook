import test from 'node:test';
import assert from 'node:assert/strict';
import { accessSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { runNode } from '../fixtures/subprocess.mjs';
import { buildRoot } from '../fixtures/build-paths.mjs';
import { ue427StandaloneFiles } from '../../scripts/ue427/ue427-package-files.mjs';

test('MCP archive includes bundled server, bridge sources, and standalone scripts without host adapters or skills', t => {
  const npmCli = process.env.npm_execpath;
  assert.ok(npmCli, 'Run this check with npm run test:pack');
  const root = join(buildRoot, 'dist/mcp');
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.main, 'bin/server.mjs');
  assert.deepEqual(manifest.bin, { [manifest.name]: 'bin/server.mjs' });
  assert.ok(readFileSync(join(root, 'bin/server.mjs'), 'utf8').startsWith('#!/usr/bin/env node\n'));
  assert.equal(manifest.dependencies, undefined);
  assert.equal(manifest.peerDependencies, undefined);
  assert.ok(Array.isArray(manifest.files) && manifest.files.length > 0, 'manifest.files whitelist must be defined');
  assert.ok(!manifest.files.some(entry => /^skills(\/|$)/.test(entry)), 'manifest.files must exclude skills/');
  const output = mkdtempSync(join(tmpdir(), 'ue427-mcp-package-check-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  const child = runNode([npmCli, 'pack', '--json', '--ignore-scripts', '--pack-destination', output, '--cache', join(output, 'cache')], { cwd: root, timeout: 60_000 });
  assert.equal(child.status, 0, child.stderr);
  const [pack] = JSON.parse(child.stdout);
  assert.ok(statSync(join(output, pack.filename)).isFile());
  const files = new Set(pack.files.map(file => file.path));
  const required = [
    'README.md',
    'LICENSE',
    'THIRD-PARTY-LICENSES.txt',
    'bin/server.mjs',
    'bin/service.mjs',
    'docs/mcp.md',
    'native/UE427EditorBridge/UE427EditorBridge.uplugin',
    ...ue427StandaloneFiles,
  ];
  for (const file of required) assert.ok(files.has(file), `missing ${file}`);
  for (const file of files) {
    assert.ok(!['adapters/', 'skills/', 'tests/', '.audit/', 'audit/', '.agents/', '.cursor/', 'node_modules/', 'docs/archive/', 'native/DSHImpactFixture/', 'native/ImpactFixture/'].some(prefix => file.startsWith(prefix)), `unexpected ${file}`);
    assert.doesNotMatch(file, /(^|\/)(?:AGENTS|CLAUDE)\.md$/i);
  }
});

test('MCP archive excludes sibling skills/ directory on the combined release branch layout', t => {
  const npmCli = process.env.npm_execpath;
  assert.ok(npmCli, 'Run this check with npm run test:pack');
  const root = join(buildRoot, 'dist/mcp');
  const output = mkdtempSync(join(tmpdir(), 'ue427-mcp-release-layout-check-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  const staged = join(output, 'release-root');
  cpSync(root, staged, { recursive: true });
  mkdirSync(join(staged, 'skills', 'ue427'), { recursive: true });
  writeFileSync(join(staged, 'skills', 'ue427', 'SKILL.md'), '---\nname: ue427\ndescription: demo\n---\nbody\n');
  writeFileSync(join(staged, 'skills', 'manifest.json'), '{}\n');
  const child = runNode([npmCli, 'pack', '--json', '--ignore-scripts', '--pack-destination', output, '--cache', join(output, 'cache')], { cwd: staged, timeout: 60_000 });
  assert.equal(child.status, 0, child.stderr);
  const [pack] = JSON.parse(child.stdout);
  const files = new Set(pack.files.map(file => file.path));
  for (const file of files) {
    assert.ok(!file.startsWith('skills/'), `release layout leaked ${file} into MCP tarball`);
  }
  for (const required of ['bin/server.mjs', 'bin/service.mjs', 'docs/mcp.md', 'THIRD-PARTY-LICENSES.txt']) {
    assert.ok(files.has(required), `missing ${required}`);
  }
});

test('packaged MCP documentation local links resolve to files and headings', () => {
  const mcpRoot = join(buildRoot, 'dist/mcp');
  const docs = readdirSync(mcpRoot, { recursive: true })
    .map(file => file.replace(/\\/g, '/'))
    .filter(file => file.endsWith('.md') && !file.includes('/evals/') && !file.startsWith('evals/'))
    .map(file => join(mcpRoot, file));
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
        const base = heading[1].toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\-\s]/gu, '').replace(/ /g, '-').trim();
        let slug = base;
        for (let index = 1; headings.has(slug); index++) slug = `${base}-${index}`;
        headings.add(slug);
      }
      assert.ok(headings.has(decodeURIComponent(fragment)), `${document}: missing heading in ${link}`);
    }
  }
});
