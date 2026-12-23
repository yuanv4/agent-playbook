import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from '../../scripts/build-paths.mjs';
import {
  validateMarketplaceConfig,
  validateMcpConfig,
  validatePluginManifest,
  validateRepoPluginConfig,
} from '../../scripts/plugin-config.mjs';

const configDir = join(repoRoot, 'config', 'plugin');
const readJson = name => JSON.parse(readFileSync(join(configDir, name), 'utf8'));

test('config/plugin/ passes offline Draft 2020-12 schema and semantic validation', () => {
  const { plugin, mcp, marketplace } = validateRepoPluginConfig(configDir);
  assert.equal(plugin.name, 'altair-mode');
  assert.equal(Object.hasOwn(plugin, 'logo'), false);
  assert.deepEqual(Object.keys(mcp.mcpServers), ['ue427']);
  assert.equal(marketplace.plugins[0].source.path, './plugins/altair-mode');
});

test('plugin.json rejects top-level logo, unknown fields, bad schema/name/version/author', () => {
  const base = readJson('plugin.json');
  const invalid = [
    { ...base, logo: 'assets/logo.svg' },
    { ...base, extraField: true },
    { ...base, $schema: 'https://example.com/plugin.schema.json' },
    { ...base, name: 'Bad_Name' },
    { ...base, name: 'altair--mode' },
    { ...base, version: '1.0.0-rc.1' },
    { ...base, version: '01.0.0' },
    { ...base, version: 'v1.0.0' },
    { ...base, version: '' },
    { ...base, author: { name: 'yuanv4', github: 'yuanv4' } },
  ];
  for (const candidate of invalid) {
    const res = validatePluginManifest(candidate, configDir);
    assert.equal(res.ok, false, `expected plugin.json rejection for ${JSON.stringify(candidate)}`);
  }
});

test('mcp.json rejects env, cwd, missing type, wrong args, and unknown fields', () => {
  const base = readJson('mcp.json');
  const server = base.mcpServers.ue427;
  const invalid = [
    { ...base, mcpServers: { ue427: { ...server, env: { UE427_IPC: '1' } } } },
    { ...base, mcpServers: { ue427: { ...server, env: { PLUGIN_ROOT: '/x' } } } },
    { ...base, mcpServers: { ue427: { ...server, cwd: '${PLUGIN_ROOT}' } } },
    { ...base, mcpServers: { ue427: { command: 'node', args: server.args } } },
    { ...base, mcpServers: { ue427: { ...server, args: ['${PLUGIN_ROOT}/bin/server.mjs'] } } },
    { ...base, extra: true },
    { ...base, mcpServers: { ue427: server, second: server } },
  ];
  for (const candidate of invalid) {
    const res = validateMcpConfig(candidate, configDir);
    assert.equal(res.ok, false, `expected mcp.json rejection for ${JSON.stringify(candidate)}`);
  }
});

test('marketplace.json rejects wrong source.path, plugin name, and extra plugins', () => {
  const base = readJson('marketplace.json');
  const invalid = [
    { ...base, plugins: [{ ...base.plugins[0], source: { source: 'local', path: './plugins/ue427' } }] },
    { ...base, plugins: [{ ...base.plugins[0], name: 'ue427' }] },
    { ...base, plugins: [...base.plugins, { ...base.plugins[0], name: 'second' }] },
  ];
  for (const candidate of invalid) {
    const res = validateMarketplaceConfig(candidate);
    assert.equal(res.ok, false, `expected marketplace.json rejection for ${JSON.stringify(candidate)}`);
  }
});
