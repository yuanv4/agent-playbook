import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
