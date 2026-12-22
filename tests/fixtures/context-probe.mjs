import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const src = file => pathToFileURL(resolve('tools/ue427/src', file)).href;
const checks = [];
async function probe(name, test) {
  try { await test(); checks.push([name, 1]); }
  catch (e) { checks.push([name, 0, e.message.split('\n')[0].slice(0, 160)]); }
}

if (process.argv[2] === 'offline') {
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
    for (const file of readdirSync('tools/ue427/src/' + dir)) {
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
} else if (process.argv[2] === 'skills') {
  const { parseWorkflow, parseSkillMarkdown: parse, workflowGroups: groups } = await import('../../skills/catalog.mjs');
  const manualGroup = { modelInvocable: true, manualNames: ['demo-manual'], names: ['demo-manual'] };
  const doc = (value, newline = '\n') => ['---', 'name: demo-manual', `description: ${value}`, 'disable-model-invocation: true', '---', '正文'].join(newline);
  const both = (value, expected, eol) => {
    const text = doc(value, eol);
    for (const result of [parse(text), parseWorkflow(text, 'demo-manual', manualGroup)]) {
      if (expected === undefined) assert.equal(result, undefined);
      else {
        assert.equal(result.frontmatter.description, expected);
        assert.equal(result.content, '正文');
        assert.equal(result.frontmatter.modelInvocable, false);
      }
    }
  };
  await probe('empty', () => { for (const raw of ['', ' ', '""', '" \t"']) both(raw); });
  await probe('single', () => { for (const raw of ["''", "'  '", "'\t　'"]) both(raw); });
  await probe('comment', () => { for (const raw of ['#', '# comment', '  #注释']) both(raw); });
  await probe('preserve', () => {
    both('"# foo"', '# foo'); both("' # '", ' # '); both('C#', 'C#'); both("'it''s'", "it's"); both('  value  ', 'value');
  });
  await probe('policy', () => {
    const text = doc('value');
    assert.equal(parseWorkflow(text, 'demo-manual', manualGroup).frontmatter.modelInvocable, false);
    assert.equal(parseWorkflow(text, 'demo-manual', groups.workflows).frontmatter.modelInvocable, false);
    assert.equal(parseWorkflow(text.replace('true', 'false'), 'demo-manual', groups.workflows), undefined);
    assert.equal(parseWorkflow(text, 'demo-manual', groups.general), undefined);
    assert.equal(parseWorkflow(text.replace('true', 'false'), 'demo-manual', groups.general).frontmatter.modelInvocable, true);
    assert.equal(parse(text.replace('name: demo-manual\n', ''), 'demo-manual').frontmatter.name, 'demo-manual');
    assert.equal(parse(text.replace('name: demo-manual', 'name: demo-manual\nname: demo-manual')), undefined);
    assert.equal(parse(text.replace('description: value', '')), undefined);
  });
  await probe('mixed1024', () => {
    let mismatches = 0;
    for (let i = 0; i < 1024; i++) {
      const gap = [' ', '\t', '\u00a0', '　'][(i >> 4) % 4].repeat(1 + (i >> 6));
      const values = [[gap], [`"${gap}"`], [`'${gap}'`], [`${gap}# note`], [`'${gap}#'`, gap+'#'], [`"#${gap}"`, '#'+gap], ['C#', 'C#'], ['read', 'read']];
      const [value, expected] = values[i % values.length];
      try { both(value, expected, (i & 8) ? '\n' : '\r\n'); } catch { mismatches++; }
    }
    assert.equal(mismatches, 0, `${mismatches} mismatches`);
  });
} else throw new Error('expected offline or skills');
console.log(JSON.stringify(checks));
