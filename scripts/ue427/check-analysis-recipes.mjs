import assert from 'node:assert/strict';
import { readFile, readdir, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, dirname, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { OFFLINE_RECIPES } from '../../tools/ue427/src/reading/recipes/offline/index.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const algorithms = [
  ['analysis.graph.links', 'graph-link-index'],
  ['analysis.widget.tree', 'widget-tree-index'],
  ['analysis.widget.events', 'widget-event-index'],
  ['analysis.widget.first-hop', 'widget-first-hop'],
  ['analysis.widget.animations', 'widget-animation-index'],
  ['analysis.blueprint.variables', 'blueprint-variable-index'],
  ['analysis.blueprint.variable-diff', 'blueprint-variable-diff'],
  ['analysis.widget.tree-diff', 'widget-tree-diff'],
  ['analysis.data.asset-fields', 'data-asset-field-index'],
  ['analysis.data.table-fields', 'data-table-field-index'],
  ['analysis.niagara.structure', 'niagara-structure-index'],
  ['analysis.material.parents', 'material-parent-evidence'],
  ['analysis.world.relationships', 'world-relationships'],
  ['analysis.world.collision', 'world-collision-index'],
  ['analysis.world.collision-diff', 'world-collision-diff'],
  ['analysis.world.render-diff', 'world-render-diff'],
  ['analysis.world.visibility-diff', 'world-scene-visibility-diff'],
  ['analysis.world.transform-diff', 'world-relative-transform-diff'],
  ['analysis.world.dependencies', 'world-dependencies'],
  ['analysis.registry.consistency', 'registry-consistency'],
  ['analysis.registry.diff', 'registry-metadata-diff'],
  ['analysis.impact', 'impact-graph'],
];
const helpers = ['graph-link-index-internal', 'widget-event-index-internal', 'world-diff-identity-internal', 'world-diff-preparation-internal', 'world-collision-identities-internal'];
const names = [...algorithms.map(([, name]) => name), ...helpers];
const exists = async file => { try { await access(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } };
assert.deepEqual(Object.keys(OFFLINE_RECIPES).sort(), algorithms.map(([id]) => id).sort());
for (const name of names) {
  assert.equal(await exists(resolve(root, 'tools/ue427/src', `${name}.mjs`)), false, `legacy algorithm remains: ${name}`);
  assert.equal(await exists(resolve(root, 'tools/ue427/src/reading/recipes/offline', `${name}.mjs`)), true, `missing recipe source: ${name}`);
}
for (const [id, name] of algorithms) {
  const file = new URL(`../../tools/ue427/src/reading/recipes/offline/${name}.mjs`, import.meta.url);
  const { recipe } = await import(file);
  assert.equal(OFFLINE_RECIPES[id], recipe);
  assert.equal(recipe.id, id);
  assert.equal(typeof recipe.execute, 'function');
  assert.equal(typeof recipe.mapInput, 'function');
  assert.equal(recipe.selector.additionalProperties, false);
  assert.ok(Object.isFrozen(recipe.sources));
  assert.equal(Object.hasOwn(recipe, 'module'), false);
  assert.equal(Object.hasOwn(recipe, 'symbol'), false);
  const source = await readFile(file, 'utf8');
  assert.match(source, /export function /, `algorithm body must belong to recipe: ${name}`);
  assert.match(source, /mapInput:/, `mapping must belong to recipe: ${name}`);
}
const route = await readFile(new URL('../../tools/ue427/src/read-analyses.mjs', import.meta.url), 'utf8');
assert.doesNotMatch(route, /spec\.(?:module|symbol)|args\.content\s*===\s*['"]analysis\.|import\(`/);

async function checkImports(folder) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const file = resolve(folder, entry.name);
    if (entry.isDirectory()) { await checkImports(file); continue; }
    if (!/\.(?:mjs|js|ts)$/.test(entry.name)) continue;
    const source = await readFile(file, 'utf8');
    for (const match of source.matchAll(/(?:from\s*|import\s*\(\s*)['"`]([^'"`]+)['"`]/g)) {
      if (!match[1].startsWith('.') || match[1].includes('${')) continue;
      const target = resolve(dirname(file), match[1]);
      for (const name of names) assert.notEqual(target, resolve(root, 'tools/ue427/src', `${name}.mjs`), `legacy import in ${relative(root, file)}`);
    }
  }
}
await checkImports(resolve(root, 'tools/ue427/src'));
await checkImports(resolve(root, 'tests'));
console.log('PASS: 22 executable offline recipes, 27 migrated source files, recipe-owned mappings and source contracts, no legacy algorithm imports or dedicated dispatch');

if (process.argv.includes('--test')) {
  const tests = [...algorithms.map(([, name]) => `tests/ue427/${name}.test.mjs`), 'tests/ue427/read-analyses.test.mjs', 'tests/ue427/offline-trust.test.mjs', 'tests/ue427/blueprint-observation.test.mjs', 'tests/ue427/world-diff-identity-behavior.test.mjs'];
  let failures = 0;
  for (const file of tests) {
    console.log(`\nRunning ${file}`);
    const result = spawnSync(process.execPath, ['--test', '--test-isolation=none', file], { cwd: root, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) failures++;
  }
  assert.equal(failures, 0, `${failures} test files failed`);
  console.log(`PASS: ${tests.length} algorithm, routing and historical-semantics test files`);
}
