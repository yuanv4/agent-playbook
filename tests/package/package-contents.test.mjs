import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { runNode } from '../subprocess.mjs';
import { verifyPackedHost } from '../../scripts/smoke-package.mjs';
import { allSkills, skillFile } from '../fixtures/bundled-skills.mjs';
import { buildRoot } from '../fixtures/build-paths.mjs';
import { fixture as performanceFixture, args as performanceArgs } from '../fixtures/performance-evidence.mjs';
import { ue427StandaloneFiles } from '../../skills/catalog.mjs';

function unpack(t, name) {
  const npmCli = process.env.npm_execpath;
  assert.ok(npmCli, 'Run this check with npm run test:pack');
  const root = join(buildRoot, name === 'dsh' ? 'adapters/dsh/build' : 'dist/skills');
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const output = mkdtempSync(join(tmpdir(), 'ue427-package-check-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  const child = runNode([npmCli, 'pack', '--json', '--ignore-scripts', '--pack-destination', output, '--cache', join(output, 'cache')], { cwd: root, timeout: 60_000 });
  assert.equal(child.status, 0, child.stderr);
  const [pack] = JSON.parse(child.stdout);
  const archive = join(output, pack.filename);
  assert.ok(statSync(archive).isFile());
  const files = new Set(pack.files.map(file => file.path));
  const tar = gunzipSync(readFileSync(archive));
  assert.ok(tar.length > 512);
  const extracted = join(output, 'extracted');
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    const text = (start, end) => header.subarray(start, end).toString('utf8').replace(/\0.*$/s, '');
    const name = text(0, 100); if (!name) break;
    const prefix = text(345, 500), relative = prefix ? `${prefix}/${name}` : name;
    const length = Number.parseInt(text(124, 136).trim(), 8) || 0;
    const destination = resolve(extracted, relative);
    assert.ok(destination.startsWith(resolve(extracted) + sep));
    const type = text(156, 157);
    if (type === '' || type === '0') { mkdirSync(dirname(destination), { recursive: true }); writeFileSync(destination, tar.subarray(offset + 512, offset + 512 + length)); }
    else { assert.equal(type, '5'); mkdirSync(destination, { recursive: true }); }
    offset += 512 + Math.ceil(length / 512) * 512;
  }
  return { output, extracted, files, manifest };
}

test('Agent Skills archive exports workflows without server or host dependencies', t => {
  const { output, extracted, files, manifest } = unpack(t, 'skills');
  assert.equal(manifest.peerDependencies, undefined);
  assert.equal(manifest.bin, undefined);
  assert.ok(files.has('skills/ue427-mcp/SKILL.md'));
  for (const path of ue427StandaloneFiles) assert.ok(files.has(path), `missing ${path}`);
  for (const path of files) assert.doesNotMatch(path, /^(mcp|native|adapters|node_modules|src\/core)\//);
  const exportedRoot = join(output, 'portable');
  const exportResult = runNode([join(extracted, 'package/skills/export.mjs'), 'codex', exportedRoot], { cwd: output });
  assert.equal(exportResult.status, 0, exportResult.stderr);
  for (const name of allSkills) assert(statSync(join(exportedRoot, '.agents/skills', name, 'SKILL.md')).isFile());
  assert.match(readFileSync(join(exportedRoot, 'docs/mcp.md'), 'utf8'), /MCP/);
});

test('DSH archive includes public modules, skills, performance and query sources', async t => {
  const { extracted, files, manifest } = unpack(t, 'dsh');
  for (const path of files) assert.doesNotMatch(path, /^(mcp\/|skills\/(export|ue427-mcp))/);
  const exported = Object.values(manifest.exports).flatMap(path => typeof path === 'string' ? [path] : Object.values(path)).filter(path => !path.includes('*')).map(path => path.slice(2));
  const required = [
    'README.md', 'LICENSE', 'docs/mcp.md',
    'native/UE427EditorBridge/UE427EditorBridge.uplugin',
    'docs/workflows/ue427-reference.md',
    'skills/ue427/ue427-diagnose/references/performance.md',
    'scripts/generate-query-module.mjs', 'src/query/index.mjs', 'src/query/policy.mjs', 'native/QueryRecipes/Source/RecipeEntry.cpp',
    'native/UE427EditorBridge/Source/UE427EditorBridge/QueryHost.cpp', 'native/UE427EditorBridge/Source/UE427EditorBridge/QueryImagePolicy.cpp',
    ...ue427StandaloneFiles,
    ...exported,
  ];
  for (const path of required) assert.ok(files.has(path), `missing ${path}`);
  assert.deepEqual([...files].filter(file => file.endsWith('/SKILL.md')).sort(), allSkills.map(skillFile).sort());
  for (const name of ['receipt-query', 'receipt-extraction', 'data-table', 'material-instance', 'niagara-emitter', 'niagara-script']) assert.equal(files.has(`docs/reading/${name}.md`), false, `obsolete guide ${name}`);
  for (const path of files) {
    assert.ok(!['.audit/', 'audit/', '.agents/', '.cursor/', 'tests/', 'docs/archive/', 'native/DSHImpactFixture/'].some(prefix => path.startsWith(prefix)), `unexpected ${path}`);
    assert.doesNotMatch(path, /(^|\/)(?:AGENTS|CLAUDE)\.md$/i);
  }
  for (const obsolete of ['docs/read-design.md', 'docs/read-refactor-decisions.tsv', 'docs/read-capability-migration.md', 'docs/workflows/roadmap-progress.md', 'docs/workflows/native-local-acquisition.md', 'docs/workflows/runtime-preflight-plan.md']) assert.equal(files.has(obsolete), false, `obsolete document ${obsolete}`);
  for (const name of ['RegistryInspection', 'RegistryDiscovery', 'StaticMeshInspection']) for (const extension of ['cpp', 'h']) assert.equal(files.has(`native/QueryRecipes/Source/${name}.${extension}`), false, `obsolete collector ${name}.${extension}`);
  verifyPackedHost(extracted, files);
  const performance = await import(pathToFileURL(join(extracted, 'package', manifest.exports['./performance-evidence'])).href);
  const sample = performanceFixture();
  const analyzed = performance.analyzePerformanceEvidence(performanceArgs(sample));
  assert.equal(analyzed.validation.state, 'valid');
  assert.equal(analyzed.metrics.raw.durationMs, 70);
  assert.equal(analyzed.conclusions.benefit, 'unverified');
  sample.csv = Buffer.from('changed input');
  assert.equal(performance.analyzePerformanceEvidence(performanceArgs(sample)).validation.errors[0].code, 'HASH_MISMATCH');
  const generator = await import(pathToFileURL(join(extracted, 'package/scripts/generate-query-module.mjs')).href);
  const builtin = await generator.generateRecipeModule({ recipeId: 'blueprint.graphs', queryHash: 'a'.repeat(64) });
  try {
    assert.ok(readFileSync(join(builtin.sourceDir, 'BlueprintReport.cpp'), 'utf8').includes('BuildBlueprintReport'));
    assert.ok(statSync(builtin.pluginPath).isFile());
  } finally { await builtin.cleanup(); }
  const custom = await generator.generateConstrainedQueryModule({ spec: { version: 'ue427-cpp-query-v1', target: { type: 'UTexture2D' }, source: 'emit("width", target.GetSizeX());' } });
  try {
    assert.ok(statSync(custom.pluginPath).isFile());
    assert.ok(custom.source.includes('UE427QueryRun'));
    assert.ok(custom.source.includes('query_number(target.GetSizeX())'));
  } finally { await custom.cleanup(); }
});
