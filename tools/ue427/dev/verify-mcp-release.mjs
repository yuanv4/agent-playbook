import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXPECTED_MCP_TOOL_ANNOTATIONS } from './check-invariants.mjs';

const sdk = createRequire(new URL('../package.json', import.meta.url));
const { Client } = sdk('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = sdk('@modelcontextprotocol/sdk/client/stdio.js');

function resolvePluginRoot(target) {
  const abs = resolve(target);
  if (existsSync(join(abs, 'plugin.json'))) return abs;
  const nested = join(abs, 'plugins', 'agent-playbook');
  if (existsSync(join(nested, 'plugin.json'))) return nested;
  throw new Error(`Expected plugin.json in ${abs} or ${nested}`);
}

export async function verifyBuiltPluginRuntime(target, { expectedVersion } = {}) {
  const pluginRoot = resolvePluginRoot(target);
  const pluginJson = JSON.parse(readFileSync(join(pluginRoot, 'plugin.json'), 'utf8'));
  const serverEntry = join(pluginRoot, 'tools', 'ue427', 'bin', 'server.mjs');
  const serviceBundle = join(pluginRoot, 'tools', 'ue427', 'bin', 'service.mjs');
  const filterIni = join(pluginRoot, 'tools', 'ue427', 'native', 'UE427EditorBridge', 'Config', 'FilterPlugin.ini');

  assert.equal(pluginJson.name, 'agent-playbook', 'plugin.json.name must be agent-playbook');
  if (expectedVersion !== undefined) {
    assert.equal(pluginJson.version, expectedVersion, 'plugin.json.version mismatch');
  }
  for (const required of [serverEntry, serviceBundle, filterIni]) {
    assert.ok(existsSync(required), `missing required runtime file: ${required}`);
  }
  assert.equal(existsSync(join(pluginRoot, 'node_modules')), false, 'plugin root must not contain node_modules');
  assert.equal(existsSync(join(pluginRoot, 'tools', 'ue427', 'node_modules')), false, 'tools/ue427 must not contain node_modules');

  const work = mkdtempSync(join(tmpdir(), 'ue427 冒烟-'));
  const csvPath = join(work, 'frames.csv');
  const projectPath = join(work, 'Smoke.uproject');
  writeFileSync(csvPath, 'FrameTime\n10\n30\n');
  writeFileSync(projectPath, '{}');

  const env = {
    PATH: dirname(process.execPath),
    SystemRoot: process.env.SystemRoot,
    PATHEXT: '.EXE;.CMD',
    HOME: work,
    USERPROFILE: work,
    APPDATA: work,
    LOCALAPPDATA: work,
    TEMP: work,
    TMP: work,
    TMPDIR: work,
    NODE_OPTIONS: '--no-global-search-paths',
  };
  delete env.NODE_PATH;
  delete env.UE427_IPC;
  delete env.UE427_ROOT;

  const protocolErrors = [];
  const client = new Client({ name: 'plugin-smoke', version: '1.0.0' });
  client.onerror = error => protocolErrors.push(error);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverEntry],
    cwd: work,
    env,
    stderr: 'inherit',
  });

  let closed = false;
  try {
    await client.connect(transport, { timeout: 30_000 });
    const serverInfo = client.getServerVersion();
    assert.equal(serverInfo?.name, 'ue427', `unexpected serverInfo.name: ${serverInfo?.name}`);
    assert.equal(serverInfo?.version, pluginJson.version, `serverInfo.version (${serverInfo?.version}) must match plugin.json.version (${pluginJson.version})`);

    const { tools } = await client.listTools();
    const expectedNames = Object.keys(EXPECTED_MCP_TOOL_ANNOTATIONS).sort();
    assert.deepEqual(tools.map(t => t.name).sort(), expectedNames, 'tool list mismatch');
    for (const tool of tools) {
      assert.deepEqual(tool.annotations, EXPECTED_MCP_TOOL_ANNOTATIONS[tool.name], `${tool.name} annotations mismatch`);
    }

    const discover = await client.callTool({ name: 'ue427_read', arguments: { action: 'discover' } });
    assert.equal(discover.isError, false, discover.content?.[0]?.text ?? 'discover failed');
    assert.equal(JSON.parse(discover.content[0].text).result.freshness, 'offline_catalog');

    const summarize = await client.callTool({
      name: 'ue427_performance',
      arguments: { action: 'summarize', csv: csvPath, trimEdgeMs: 0 },
    });
    assert.equal(summarize.isError, false, summarize.content?.[0]?.text ?? 'summarize failed');
    const p95Ms = JSON.parse(summarize.content[0].text).result.window.p95Ms;
    assert.equal(Number.isFinite(p95Ms), true, `expected finite p95Ms, got ${p95Ms}`);

    const ipcRefused = await client.callTool({
      name: 'ue427_bridge',
      arguments: { action: 'status', project: projectPath },
    });
    assert.equal(ipcRefused.isError, true, 'ue427_bridge status must fail closed when UE427_IPC is unset');
    assert.match(ipcRefused.content[0].text, /IPC|UE427_IPC/i);

    assert.deepEqual(
      protocolErrors,
      [],
      `Unexpected MCP protocol errors: ${protocolErrors.map(e => e?.message ?? String(e)).join('; ')}`
    );

    await transport.close();
    closed = true;
    return { pluginRoot, version: pluginJson.version, toolCount: tools.length, p95Ms };
  } finally {
    if (!closed) await transport.close().catch(() => {});
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
if (process.argv[1] && samePath(resolve(process.argv[1]), fileURLToPath(import.meta.url))) {
  const target = process.argv[2];
  if (!target || process.argv.length > 3) {
    console.error('Usage: node tools/ue427/dev/verify-mcp-release.mjs <plugin-or-release-root>');
    process.exit(1);
  }
  const result = await verifyBuiltPluginRuntime(target);
  console.log(`PASS: verify-mcp-release (${result.pluginRoot}, v${result.version}, ${result.toolCount} tools)`);
}
