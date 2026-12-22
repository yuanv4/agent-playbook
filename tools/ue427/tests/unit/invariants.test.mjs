import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { checkModuleBoundaries } from '../../dev/module-boundaries.mjs';
import { runNode } from '../fixtures/subprocess.mjs';

const ueRoot = fileURLToPath(new URL('../../', import.meta.url));

test('UE4.27 invariant checker passes (C++ hygiene, tool schemas, 16-tool exact R/D/I/O annotations, fail-closed bounds)', () => {
  const result = runNode(['dev/check-invariants.mjs'], { cwd: ueRoot, timeout: 30_000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /PASS: ue427-invariants/);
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

test('UE4.27 offline imports and receipt checks pass the context audit probes in a fresh process', () => {
  const result = runNode(['tests/fixtures/context-probe.mjs', 'offline'], { cwd: ueRoot });
  assert.equal(result.status, 0, result.stderr);
  const checks = JSON.parse(result.stdout);
  assert.equal(checks.length, 5);
  for (const [name, passed, reason] of checks) assert.equal(passed, 1, `${name}: ${reason}`);
});
