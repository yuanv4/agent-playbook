import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

if (process.argv[2] !== undefined && process.argv[2] !== 'offline') {
  throw new Error('expected offline');
}

const ueRoot = fileURLToPath(new URL('../../', import.meta.url));
const src = file => pathToFileURL(join(ueRoot, 'src', file)).href;
const checks = [];
async function probe(name, test) {
  try { await test(); checks.push([name, 1]); }
  catch (e) { checks.push([name, 0, e.message.split('\n')[0].slice(0, 160)]); }
}

const guard = registerHooks({
  resolve(id, context, next) {
    const resolved = next(id, context); const { url } = resolved;
    if (id.startsWith('@deepseek-ai/') || ['child_process', 'node:child_process'].includes(id) ||
        /\/adapters\/dsh\//.test(url) || /\/src\/(?:client\.js|editor-process\.mjs|bridge-manager\.js)$/.test(url)) {
      throw new Error(`unexpected import ${id}`);
    }
    return resolved;
  },
});
await probe('inventory', () => import(src('asset-inventory.mjs')));
await probe('reader', async () => {
  await import(src('reading/reader.mjs'));
  await import(src('reading/registry.mjs'));
});
await probe('recipes', async () => {
  await import(src('read-analyses.mjs'));
  const dir = 'reading/recipes/offline';
  for (const file of readdirSync(join(ueRoot, 'src', dir))) {
    if (file.endsWith('.mjs')) await import(src(`${dir}/${file}`));
  }
});
guard.deregister();
await probe('exports', async () => {
  const build = await import(src('build/build-runner.mjs'));
  const query = await import(src('query/index.mjs'));
  for (const name of ['BUILD_READ_ACTIONS', 'buildToolSchema']) assert.equal(typeof build[name], 'object', name);
  for (const fn of ['assertLiveCodingReceipt', 'parseBuildParams', 'discoverTargets', 'runBuildTool']) assert.equal(typeof build[fn], 'function', fn);
  for (const name of ['QUERY_ABI', 'QUERY_VERSION']) assert.equal(typeof query[name], 'string', name);
  for (const name of ['APPROVED_UE_POLICY', 'FIXTURE_BINDING', 'FIXTURE_POLICY', 'QUERY_SPEC_SCHEMA', 'QUERY_STATUS', 'publicQuerySchema']) assert.equal(typeof query[name], 'object', name);
  for (const fn of ['QueryError', 'compileQuery', 'createUeBuildPlan', 'generateQueryModule', 'queryIdentity', 'queryLimits', 'runProcess', 'runFixtureQuery', 'validatePolicy', 'validateQuerySpec']) assert.equal(typeof query[fn], 'function', fn);
});
await probe('receipts1024', async () => {
  const { assertLiveCodingReceipt: validate } = await import(src('build/build-runner.mjs'));
  const fields = ['available', 'enabled_for_session', 'has_started', 'compile_supported'];
  for (let i = 0; i < 1024; i++) {
    const action = i & 1 ? 'compile' : 'status';
    const receipt = { action, ...Object.fromEntries(fields.map((key, j) => [key, Boolean(i & (2 << j))])) };
    const request = { liveCoding: { action } };
    const mode = i >> 5;
    if (mode === 0) delete receipt.compile_supported;
    if (mode < 2) validate(receipt, request);
    else {
      if (mode === 2) receipt.action = action === 'compile' ? 'status' : 'compile';
      else receipt[fields[mode % 4]] = [1, 'true', null, {}, [], 'false', 0, undefined][mode >> 2];
      assert.throws(() => validate(receipt, request));
    }
  }
});
console.log(JSON.stringify(checks));
