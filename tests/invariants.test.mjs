import test from 'node:test';
import assert from 'node:assert/strict';
import { runNode } from './subprocess.mjs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

test('repository invariant linter passes (UE4.27 C++ hygiene, tool schemas, fail-closed bounds, manifest)', () => {
  const result = runNode(['scripts/lint-invariants.mjs'], { cwd: root, timeout: 30_000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /PASS: lint-invariants/);
});
