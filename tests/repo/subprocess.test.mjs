import test from 'node:test';
import assert from 'node:assert/strict';
import { runNode } from '../fixtures/subprocess.mjs';

test('isolated Node execution passes UTF-8 stdin unchanged', () => {
  const input = '输入🙂\nsecond line\n';
  const result = runNode(['-e', "process.stdin.pipe(process.stdout)"], { input });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, input);
});

test('isolated Node execution retains stdout, stderr and a nonzero exit without pipes', () => {
  const stdout = '输出\n';
  const stderr = 'diagnostic\n';
  const script = 'process.stdout.write(' + JSON.stringify(stdout) + '); process.stderr.write(' + JSON.stringify(stderr) + '); process.exit(7)';
  const result = runNode(['-e', script]);
  assert.equal(result.status, 7);
  assert.equal(result.signal, null);
  assert.equal(result.stdout, stdout);
  assert.equal(result.stderr, stderr);
});
