import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compare } from '../../skills/custom/doc-ablation/scripts/select.mjs';

test('document pruning respects the current winner, exclusions, sample count and critical regressions', () => {
  const one = { id: 'one', critical: false, C: [6, 5, 6], B: [8, 8, 6], A: [9, 10, 9] };
  const plan = { blinded: true, disqualified: [], tasks: [one] };
  assert.equal(compare(plan).selected, 'B');
  assert.equal(compare({ ...plan, disqualified: ['B'] }).selected, 'A');
  assert.equal(compare({ ...plan, disqualified: ['C','B','A'] }).status, 'blocked');
  assert.throws(() => compare({ ...plan, blinded: false }));
  assert.throws(() => compare({ ...plan, tasks: [{ ...one, C: [6, 6] }] }));
  const pair = compare({ ...plan, tasks: [
    { id: 'ordinary', critical: false, A: [6,6,6], B: [7,7,7], C: [10,10,10] },
    { id: 'critical', critical: true, A: [10,10,10], B: [9,9,9], C: [6,6,6] },
  ] });
  assert.equal(pair.selected, 'C');
  assert.equal(pair.status, 'blocked');
  assert.deepEqual(pair.regressions, ['critical']);
});

test('two-point thresholds include integer and decimal boundaries but exclude smaller gaps', () => {
  const task = (id, a, b, c) => ({ id, critical: true, A: [a, a, a], B: [b, b, b], C: [c, c, c] });
  const plan = { blinded: true, disqualified: ['A'] };
  const group = compare({ ...plan, tasks: [task('1', 8, 8, 6), task('2', 9, 9, 7), task('3', 9, 9, 7)] });
  assert.equal(group.selected, 'B');
  assert.equal(group.status, 'eligible');
  const exact = compare({ ...plan, tasks: [task('edge', 8.2, 8.199999999, 6.2)] });
  assert.equal(exact.selected, 'C');
  assert.deepEqual(exact.regressions, ['edge']);
  assert.equal(exact.status, 'blocked');
  const below = compare({ ...plan, tasks: [task('below', 8.199999999, 8.199999999, 6.2)] });
  assert.equal(below.selected, 'C');
  assert.equal(below.status, 'eligible');
});

test('standalone selection distinguishes eligible scores, a blocked decision and invalid input', t => {
  const dir = mkdtempSync(join(tmpdir(), 'doc-ablation-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scores = join(dir, 'scores.json');
  const task = { id: 'one', critical: false, A: [8, 8, 8], B: [7, 7, 7], C: [6, 6, 6] };
  function run(blinded, disqualified) {
    writeFileSync(scores, JSON.stringify({ blinded, disqualified, tasks: [task] }));
    return spawnSync(process.execPath, ['scripts/select.mjs', scores], {
      cwd: 'skills/custom/doc-ablation', encoding: 'utf8', windowsHide: true,
    });
  }
  const eligible = run(true, []);
  assert.equal(eligible.status, 0, eligible.stderr);
  assert.equal(JSON.parse(eligible.stdout).selected, 'A');
  task.critical = true;
  const blocked = run(true, ['A']);
  assert.equal(blocked.status, 2, blocked.stderr);
  assert.deepEqual(JSON.parse(blocked.stdout).regressions, ['one']);
  assert.equal(run(false, []).status, 1);
});
