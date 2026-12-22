import test from 'node:test';
import assert from 'node:assert/strict';
import { runNode } from '../fixtures/subprocess.mjs';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkModuleBoundaries } from '../../scripts/module-boundaries.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('repository invariant linter passes (UE4.27 C++ hygiene, tool schemas, fail-closed bounds, manifest)', () => {
  const result = runNode(['scripts/lint-invariants.mjs'], { cwd: root, timeout: 30_000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /PASS: lint-invariants/);
});

test('module boundaries follow re-exports, cycles, literal imports and require without executing code', () => {
  const files = {
    'src/a.mjs': `export * from './nested/b.mjs'; // import './client.js'`,
    'src/nested/b.mjs': `import '../a.mjs'; import('../client.js'); require('@deepseek-ai/dsh-tools');`,
    'src/client.js': `const example = "import '@deepseek-ai/example'";`,
  };
  const check = offline => checkModuleBoundaries({ standalone: offline ? [] : ['src/a.mjs'], offline: offline ? ['src/a.mjs'] : [] }, file => files[file]);
  const dsh = 'DSH dependency: src/a.mjs -> src/nested/b.mjs -> @deepseek-ai/dsh-tools';
  assert.deepEqual(check(false), [dsh]);
  assert.deepEqual(check(true), ['Editor/process dependency: src/a.mjs -> src/nested/b.mjs -> src/client.js', dsh]);
  files['src/nested/b.mjs'] = `export { spawn } from 'node:child_process'`;
  assert.deepEqual(check(false), []);
  assert.match(check(true)[0], /node:child_process/);
  files['src/nested/b.mjs'] = 'import(variable)';
  assert.throws(() => check(true), /cannot verify/);
});

test('offline imports and workflow metadata pass the context audit probes in a fresh process', () => {
  for (const task of ['offline', 'skills']) {
    const result = runNode(['tests/fixtures/context-probe.mjs', task], { cwd: root });
    assert.equal(result.status, 0, result.stderr);
    const checks = JSON.parse(result.stdout);
    assert.equal(checks.length, task === 'offline' ? 5 : 6);
    for (const [name, passed, reason] of checks) assert.equal(passed, 1, `${name}: ${reason}`);
  }
});

test('scripts/build.mjs refuses missing, aliased, or in-repo PLAYBOOK_BUILD_ROOT and existing output', t => {
  const temp = mkdtempSync(join(tmpdir(), 'build-guard-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  const linkToRepo = join(temp, 'repo-link');
  symlinkSync(root, linkToRepo, linkType);
  const outerWithLinkedDist = join(temp, 'outer');
  mkdirSync(outerWithLinkedDist);
  symlinkSync(root, join(outerWithLinkedDist, 'dist'), linkType);
  const probeInRepo = join(root, '.build-guard-probe');
  const existingOut = join(temp, 'existing');
  mkdirSync(join(existingOut, 'dist', 'mcp'), { recursive: true });
  const cases = [
    undefined,
    '',
    'dist',
    root,
    probeInRepo,
    ...(process.platform === 'win32' ? [`\\\\?\\${root}`] : []),
    linkToRepo,
    outerWithLinkedDist,
    existingOut,
  ];
  for (const buildRoot of cases) {
    const env = { ...process.env };
    if (buildRoot === undefined) delete env.PLAYBOOK_BUILD_ROOT;
    else env.PLAYBOOK_BUILD_ROOT = buildRoot;
    const result = runNode(['scripts/build.mjs'], { cwd: root, env, timeout: 15_000 });
    assert.notEqual(result.status, 0, `expected failure for PLAYBOOK_BUILD_ROOT=${String(buildRoot)}`);
    assert.match(result.stderr, /PLAYBOOK_BUILD_ROOT/);
  }
  assert.equal(existsSync(probeInRepo), false, 'scripts/build.mjs must not create paths inside the repo');
});
