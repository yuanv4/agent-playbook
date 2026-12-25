import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { prepareQuery } from '../../dev/prepare-query.mjs';
import { BASE_CAPABILITIES, BUILD_ID } from '../../src/contract/wire.mjs';
import { createBuiltPlugin } from '../fixtures/plugin-build.mjs';
import { queryEnvelope } from '../fixtures/query-envelope.mjs';
import { domainReport } from '../fixtures/support.mjs';
import { installTransport } from '../fixtures/support-v2-transport.mjs';

const sdk = createRequire(new URL('../../package.json', import.meta.url));
const { Client } = sdk('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = sdk('@modelcontextprotocol/sdk/client/stdio.js');
const digest = data => createHash('sha256').update(data).digest('hex');

test('packaged plugin stdio service stages once via ue427_native without elicitation and reuses Editor trust from a second host', async t => {
  const { ue427Root, serverEntry } = createBuiltPlugin(t);
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'ue427-stdio-')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const engine = join(cwd, 'UE');
  const project = join(cwd, 'Project/Demo.uproject');
  const session = randomUUID().toUpperCase();
  function put(file, value) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  }
  put(project, {});
  put(join(engine, 'Engine/Build/Build.version'), { MajorVersion: 4, MinorVersion: 27, PatchVersion: 2 });
  for (const file of ['Binaries/Win64/UE4Editor.exe', 'Binaries/Win64/UE4Editor-Core.dll', 'Build/BatchFiles/RunUAT.bat']) {
    put(join(engine, 'Engine', file), 'fixture');
  }
  put(join(engine, 'Engine/Binaries/Win64/UE4Editor.modules'), { BuildId: 'engine' });
  const plugin = join(engine, 'Engine/Plugins/UE427EditorBridge');
  cpSync(join(ue427Root, 'native/UE427EditorBridge'), plugin, { recursive: true });
  cpSync(join(ue427Root, 'native/Shared'), join(plugin, 'Source/UE427EditorBridge/Shared'), { recursive: true });
  const dll = 'UE4Editor-UE427EditorBridge.dll';
  put(join(plugin, 'Binaries/Win64/UE4Editor.modules'), { BuildId: 'engine', Modules: { UE427EditorBridge: dll } });
  put(join(plugin, 'Binaries/Win64', dll), 'fixture');
  const root = join(dirname(project), 'Saved/UE427EditorBridge/Queries', session);
  const approvals = join(cwd, 'UE427EditorBridge/QueryApprovals', session);
  const trust = { version: 'ue427-session-query-v2', root, epoch: 'c'.repeat(32), pins: {},
    engine: '4.27.2-0+Branch|Build', engineBuildId: 'engine' };
  const candidate = join(cwd, 'query-candidate.json');
  const path = join(cwd, 'fixture.dll');
  const plan = await prepareQuery({ recipe: 'widget.tree' });
  put(path, 'fixture image');
  put(candidate, { ...plan, status: 'compiled', engineVersion: '4.27.2', engineBuildId: 'engine',
    toolchain: 'tests', machine: 'x64', delayImports: false, entry: 'UE427QueryRun', imports: ['UE4Editor-Core.dll'],
    path, sourceSha256: digest('source'), sha256: digest('fixture image') });
  const requests = [];
  await installTransport(t, project, session, req => {
    if (req.operation === 'status') return { status: 'ready', build_id: BUILD_ID,
      capabilities: [...BASE_CAPABILITIES, 'cpp_query_v1', 'ops_pack_v1'], query_trust: trust,
      ops_pack: { epoch: 'd'.repeat(32), activeManifestSha256: '', modules: {}, builtinDomains: [] } };
    const grantFile = join(approvals, req.request_id + '.json');
    const grant = existsSync(grantFile) ? JSON.parse(readFileSync(grantFile, 'utf8')) : undefined;
    requests.push({ req, grant });
    if (grant) trust.pins[plan.queryHash] = grant.manifestSha256;
    const result = domainReport({ ...req, ...req.parameters });
    return queryEnvelope(req, { ...result, request_id: req.request_id });
  });
  async function read(name, withCandidate) {
    const client = new Client({ name, version: '1' }, { capabilities: {} });
    const fixture = new URL('../fixtures/mock-editor-process.mjs', import.meta.url);
    const env = { UE427_ROOT: engine, UE427_IPC: '1', LOCALAPPDATA: cwd, SystemRoot: process.env.SystemRoot, NODE_OPTIONS: '--no-global-search-paths' };
    delete env.NODE_PATH;
    const transport = new StdioClientTransport({
      command: process.execPath,
      cwd,
      args: ['--import', fixture.href, serverEntry],
      env,
    });
    try {
      await client.connect(transport);
      if (withCandidate) {
        const check = await client.callTool({ name: 'ue427_bridge', arguments: { action: 'check', project, cacheRoot: join(cwd, 'cache') } });
        assert.equal(check.isError, false, check.content[0].text);
        assert.deepEqual(JSON.parse(check.content[0].text).result.ops.domains, ['ActorOps', 'DataOps', 'MaterialOps', 'BlueprintOps']);
      }
      const res = await client.callTool({ name: 'ue427_native', arguments: { mode: 'query', project, session,
        content: 'widget.tree', target: '/Game/W', ...(withCandidate ? { queryCandidate: candidate } : {}) } });
      assert.equal(res.isError, false, res.content[0].text.slice(0, 2000));
    } finally { await transport.close(); }
  }
  await read('first-host', true);
  assert.deepEqual(readdirSync(approvals), []);
  await read('second-host', false);
  assert.equal(requests.length, 2);
  const [{ req, grant }, second] = requests;
  assert.equal(grant.requestId, req.request_id);
  assert.equal(grant.manifestSha256, digest(readFileSync(join(root, plan.queryHash + '.json'))));
  assert.equal(second.grant, undefined);
  assert.deepEqual(second.req.query, req.query);
});
