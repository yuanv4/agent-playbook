import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { repoRoot } from './build-paths.mjs';

const DEFAULT_CONFIG_DIR = join(repoRoot, 'config', 'plugin');
const STRICT_SEMVER_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const isStrictSemver = version => typeof version === 'string' && STRICT_SEMVER_RE.test(version)
  && version.split('.').every(raw => { const n = Number(raw); return Number.isSafeInteger(n) && String(n) === raw; });
const EXPECTED_NAME = 'altair-mode';
const EXPECTED_MCP_ARGS = ['${PLUGIN_ROOT}/tools/ue427/bin/server.mjs'];

function formatAjvErrors(label, errors = []) {
  return errors.map(err => `${label}${err.instancePath || ''}: ${err.message}`);
}

function loadValidators(configDir = DEFAULT_CONFIG_DIR) {
  const schemasDir = join(configDir, 'schemas');
  const pluginSchema = JSON.parse(readFileSync(join(schemasDir, 'plugin.schema.json'), 'utf8'));
  const mcpSchema = JSON.parse(readFileSync(join(schemasDir, 'mcp.schema.json'), 'utf8'));
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  return {
    validatePluginSchema: ajv.compile(pluginSchema),
    validateMcpSchema: ajv.compile(mcpSchema),
  };
}

export function validatePluginManifest(manifest, configDir = DEFAULT_CONFIG_DIR) {
  const { validatePluginSchema } = loadValidators(configDir);
  const errors = [];
  if (!validatePluginSchema(manifest)) {
    errors.push(...formatAjvErrors('plugin.json', validatePluginSchema.errors));
    return { ok: false, errors };
  }
  if (manifest.name !== EXPECTED_NAME) {
    errors.push(`plugin.json: name must be "${EXPECTED_NAME}", got ${JSON.stringify(manifest.name)}`);
  }
  if (!isStrictSemver(manifest.version)) {
    errors.push(`plugin.json: version must be strict X.Y.Z semver, got ${JSON.stringify(manifest.version)}`);
  }
  if (typeof manifest.description !== 'string' || !manifest.description.trim()) {
    errors.push('plugin.json: description must be a non-empty string');
  }
  if (manifest.license !== 'MIT') {
    errors.push(`plugin.json: license must be "MIT", got ${JSON.stringify(manifest.license)}`);
  }
  return { ok: errors.length === 0, errors };
}

export function validateMcpConfig(mcpConfig, configDir = DEFAULT_CONFIG_DIR) {
  const { validateMcpSchema } = loadValidators(configDir);
  const errors = [];
  if (!validateMcpSchema(mcpConfig)) {
    errors.push(...formatAjvErrors('mcp.json', validateMcpSchema.errors));
    return { ok: false, errors };
  }
  const serverNames = Object.keys(mcpConfig.mcpServers ?? {});
  if (serverNames.length !== 1 || serverNames[0] !== 'ue427') {
    errors.push(`mcp.json: mcpServers must contain only "ue427", got ${JSON.stringify(serverNames)}`);
    return { ok: false, errors };
  }
  const ue = mcpConfig.mcpServers.ue427;
  if (ue.type !== 'stdio') {
    errors.push(`mcp.json: ue427.type must be "stdio", got ${JSON.stringify(ue.type)}`);
  }
  if (ue.command !== 'node') {
    errors.push(`mcp.json: ue427.command must be "node", got ${JSON.stringify(ue.command)}`);
  }
  if (!Array.isArray(ue.args) || JSON.stringify(ue.args) !== JSON.stringify(EXPECTED_MCP_ARGS)) {
    errors.push(`mcp.json: ue427.args must be ${JSON.stringify(EXPECTED_MCP_ARGS)}, got ${JSON.stringify(ue.args)}`);
  }
  if (Object.hasOwn(ue, 'env')) {
    errors.push('mcp.json: ue427 must not declare env');
  }
  if (Object.hasOwn(ue, 'cwd')) {
    errors.push('mcp.json: ue427 must not declare cwd');
  }
  return { ok: errors.length === 0, errors };
}

export function validateMarketplaceConfig(marketplace) {
  const errors = [];
  if (!marketplace || typeof marketplace !== 'object' || Array.isArray(marketplace)) {
    return { ok: false, errors: ['marketplace.json: root must be a JSON object'] };
  }
  if (marketplace.name !== EXPECTED_NAME) {
    errors.push(`marketplace.json: name must be "${EXPECTED_NAME}", got ${JSON.stringify(marketplace.name)}`);
  }
  if (!Array.isArray(marketplace.plugins) || marketplace.plugins.length !== 1) {
    errors.push(`marketplace.json: plugins must contain exactly 1 entry, got ${Array.isArray(marketplace.plugins) ? marketplace.plugins.length : typeof marketplace.plugins}`);
    return { ok: false, errors };
  }
  const entry = marketplace.plugins[0];
  if (entry?.name !== EXPECTED_NAME) {
    errors.push(`marketplace.json: plugins[0].name must be "${EXPECTED_NAME}", got ${JSON.stringify(entry?.name)}`);
  }
  if (entry?.source?.source !== 'local' || entry?.source?.path !== './plugins/altair-mode') {
    errors.push(`marketplace.json: plugins[0].source must be {"source":"local","path":"./plugins/altair-mode"}, got ${JSON.stringify(entry?.source)}`);
  }
  return { ok: errors.length === 0, errors };
}

export function validateRepoPluginConfig(configDir = DEFAULT_CONFIG_DIR) {
  const errors = [];
  if (existsSync(join(configDir, 'mcp_config.json'))) {
    errors.push('config/plugin/mcp_config.json is forbidden; use Agent Plugins 1.0.0 mcp.json only');
  }
  const plugin = JSON.parse(readFileSync(join(configDir, 'plugin.json'), 'utf8'));
  const mcp = JSON.parse(readFileSync(join(configDir, 'mcp.json'), 'utf8'));
  const marketplace = JSON.parse(readFileSync(join(configDir, 'marketplace.json'), 'utf8'));

  errors.push(...validatePluginManifest(plugin, configDir).errors);
  errors.push(...validateMcpConfig(mcp, configDir).errors);
  errors.push(...validateMarketplaceConfig(marketplace).errors);

  const readmePath = join(configDir, 'README.md');
  if (!existsSync(readmePath) || !readFileSync(readmePath, 'utf8').trim()) {
    errors.push('config/plugin/README.md must exist and be non-empty');
  }

  const licensesPath = join(configDir, 'THIRD-PARTY-LICENSES.txt');
  if (!existsSync(licensesPath)) {
    errors.push('config/plugin/THIRD-PARTY-LICENSES.txt is missing');
  } else {
    const licenses = readFileSync(licensesPath, 'utf8');
    for (const token of [
      'Lauren Tan',
      '8dc8b6a4d148e04599f0f09ea5043e7a8f87a343',
      'Matt Pocock',
      '6634aff3416b6cd9cc6ac825ab68349096ff35eb',
    ]) {
      if (!licenses.includes(token)) {
        errors.push(`config/plugin/THIRD-PARTY-LICENSES.txt missing required attribution token: ${token}`);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error('Invalid plugin configuration:\n' + errors.map(e => '  - ' + e).join('\n'));
  }
  return { plugin, mcp, marketplace, errors };
}
