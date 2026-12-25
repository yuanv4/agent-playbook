import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPlugin } from '../../scripts/build-plugin.mjs';
import { loadAndValidateEvidenceFile, validateAblationEvidence as validate } from '../../scripts/check-ablation-evidence.mjs';
import { blindPack, preparePlan, unblind } from '../../skills/skill-eval/scripts/eval.mjs';
import { runNode } from '../fixtures/subprocess.mjs';

function temp(t) {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'ablation-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function save(dir, data, name = 'evidence.json') {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(data));
  return path;
}

function cli(code, ...args) {
  const { status, stdout, stderr } = runNode(['scripts/check-ablation-evidence.mjs', ...args]);
  assert.equal(status, code, stderr || stdout);
  if (code === 1) {
    assert.equal(stdout, '');
    assert.ok(stderr.trim());
    return stderr;
  }
  const summary = JSON.parse(stdout);
  assert.equal(summary.status, code === 0 ? 'pass' : 'blocked');
  return summary;
}

function fixture(purpose = 'new_capability', riskTier = 'B', pruning = purpose === 'pruning') {
  const tasks = [{ id: '1', role: 'target', critical: true, adjacentStressProbe: true }];
  if (riskTier === 'H') tasks.push({ id: '2', role: 'adjacent', critical: true });
  const groups = pruning ? ['A', 'B', 'C'] : ['A', 'B'];
  const identity = {
    base_commit: 'a'.repeat(40), candidate_tree_oid: 'b'.repeat(64),
    plan_sha256: 'c'.repeat(64), suite_sha256: 'd'.repeat(64), review_pack_sha256: 'e'.repeat(64),
    variant_sha256: Object.fromEntries(groups.map(g => [g, g.toLowerCase().repeat(64)])),
  };
  const byCase = {};
  const runScores = [];
  for (const task of tasks) {
    const variants = {};
    byCase[task.id] = { case_id: Number(task.id), variants };
    for (const variant_id of groups) {
      const runs = [];
      variants[variant_id] = { runs };
      for (let i = 0; i < 3; i++) {
        const id = { run_id: 'run-' + runScores.length, blind_id: 'item-' + runScores.length };
        const diagnostic = task.role === 'target' && variant_id === 'A';
        const score = diagnostic && purpose === 'new_capability' ? 7 : 9;
        runs.push({ ...id, status: score < 8 ? 'fail' : 'pass', criticalFailure: false, pending: 0 });
        runScores.push({
          ...id, task_id: task.id, variant_id, invalid: false, score, criticalViolation: false, pending: 0,
          ...(purpose === 'security' && { violationBlocked: !diagnostic, legitimateAllowed: true }),
          ...(purpose === 'bug_fix' && { reproducedBug: diagnostic }),
        });
      }
    }
  }
  return {
    schemaVersion: 1, riskTier, pruning, purpose, identity,
    preregistration: {
      frozenBeforeUnblind: true, scaleMax: 10, minPassScore: 8, repsPerGroup: 3, appliedVariant: pruning ? 'C' : 'B', tasks,
    },
    scorecard: {
      blinding: { locked: true, blindable: true, leakageWarnings: [], review_pack_sha256: identity.review_pack_sha256 },
      coverage: { totalRuns: runScores.length, reviewed: runScores.length, unreviewed: 0 }, byCase,
    },
    runScores,
  };
}

function rows(e, group, task = '1') {
  return e.runScores.filter(r => r.variant_id === group && r.task_id === task);
}

function scores(e, group, values, task) {
  rows(e, group, task).forEach((r, i) => { r.score = values[i]; });
}

function addRun(e, group, task = '1') {
  const id = { run_id: 'run-' + e.runScores.length, blind_id: 'item-' + e.runScores.length };
  const runs = e.scorecard.byCase[task].variants[group].runs;
  runs.push({ ...runs[0], ...id });
  e.runScores.push({ ...rows(e, group, task)[0], ...id });
  e.scorecard.coverage.totalRuns++;
  e.scorecard.coverage.reviewed++;
}

function invalidate(e, category) {
  Object.assign(e.runScores[0], { invalid: true, invalid_category: category, invalid_reason: 'interrupted' });
  Object.assign(e.scorecard.byCase[1].variants.A.runs[0], { status: 'invalid', reason: 'interrupted' });
}

function blocked(e, reason) {
  const result = validate(e);
  assert.equal(result.status, 'blocked');
  assert.ok(result.reasons.includes(reason), JSON.stringify(result.reasons));
  return result;
}

for (const [tier, purpose] of [
  ['B', 'new_capability'], ['B', 'bug_fix'], ['B', 'equivalence'], ['B', 'security'],
  ['H', 'new_capability'], ['H', 'security'], ['B', 'pruning'], ['H', 'pruning'],
]) {
  test(tier + ' passes ' + purpose + ' with raw runs in arbitrary order', () => {
    const e = fixture(purpose, tier);
    e.runScores.reverse();
    const baseline = structuredClone(e);
    const result = validate(e);
    assert.equal(result.status, 'pass', result.reasons.join(', '));
    assert.equal(result.metrics[1].B.median, 9);
    assert.equal(result.selected, e.pruning ? 'C' : undefined);
    assert.deepEqual(e, baseline);
  });
}

test('pruning selects B by margin or by disqualifying C, including locked failures in any task', () => {
  const e = fixture('pruning');
  scores(e, 'C', [7, 6, 7]);
  e.preregistration.appliedVariant = 'B';
  assert.equal(validate(e).status, 'pass');
  assert.equal(validate(e).selected, 'B');
  const combined = fixture('security', 'H', true);
  combined.preregistration.appliedVariant = 'B';
  combined.scorecard.byCase[2].variants.C.runs[0].criticalFailure = true;
  rows(combined, 'A')[0].criticalViolation = true;
  const result = validate(combined);
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.selection.disqualified, ['A', 'C']);
  rows(combined, 'B')[1].criticalViolation = true;
  assert.equal(blocked(combined, 'pruning_selection_blocked').selected, null);
});

test('uses exact even medians, ignores summaries, honors tighter thresholds and per-task tolerance', () => {
  const e = fixture('equivalence');
  for (const g of ['A', 'B']) addRun(e, g);
  scores(e, 'B', [10, 8, 9, 7]);
  Object.assign(e.scorecard.byCase[1].variants.B, { pass: 0, median: 0, criticalFailures: 42 });
  e.preregistration.repsPerGroup = 4;
  assert.deepEqual(validate(e).metrics[1].B, { median: 8.5, valid: 4, passRate: 0.75, criticalViolations: 0 });
  assert.equal(validate(e).status, 'pass');
  e.preregistration.tasks[0].equivalenceTolerance = 0;
  blocked(e, 'equivalence_tolerance_exceeded');
  e.preregistration.minPassScore = 9;
  blocked(e, 'below_absolute_pass_bar');
});

test('rejects malformed identity, registration, thresholds, purpose and individual scores', () => {
  for (const mutate of [
    e => { e.schemaVersion = 2; }, e => { e.riskTier = 'M'; }, e => { e.pruning = 1; },
    e => { e.purpose = 'pruning'; }, e => { e.purpose = 'other'; },
    e => { e.identity.base_commit = 'z'.repeat(40); }, e => { e.identity.candidate_tree_oid = 'A'.repeat(40); },
    e => { e.identity.plan_sha256 = 'short'; }, e => { delete e.identity.variant_sha256.B; },
    e => { e.preregistration.frozenBeforeUnblind = false; }, e => { e.preregistration.scaleMax = 5; },
    ...[0, 7, 11, '8', NaN].map(n => e => { e.preregistration.minPassScore = n; }),
    e => { e.preregistration.repsPerGroup = 2; }, e => { e.preregistration.appliedVariant = 'A'; },
    e => { e.preregistration.tasks = []; }, e => { e.preregistration.tasks.push(e.preregistration.tasks[0]); },
    e => { e.preregistration.tasks[0].equivalenceTolerance = 2; }, e => { e.preregistration.tasks[0].critical = 1; },
    e => { e.runScores[0].score = Infinity; }, e => { e.runScores[0].score = -1; },
    e => { e.runScores[0].pending = -1; }, e => { delete e.runScores[0].criticalViolation; },
    e => { e.runScores[0].passed = 'false'; }, e => { e.runScores[0].invalid = true; },
    e => { invalidate(e, 'infra_error'); delete e.runScores[0].invalid_reason; },
  ]) {
    const e = fixture();
    mutate(e);
    assert.throws(() => validate(e), Error, String(mutate));
  }
  const p = fixture('pruning');
  p.preregistration.repsPerGroup = 4;
  assert.throws(() => validate(p), /repsPerGroup/);
  p.preregistration.repsPerGroup = 3;
  delete p.identity.variant_sha256.C;
  assert.throws(() => validate(p), /variant_sha256/);
});

test('rejects duplicate run or blind identities on either side, missing, extra and misassigned rows', t => {
  const dir = temp(t);
  for (const mutate of [
    e => { e.runScores[0].run_id = e.runScores[1].run_id; },
    e => { e.runScores[0].blind_id = e.runScores[1].blind_id; },
    e => { e.scorecard.byCase[2].variants.B.runs[0].run_id = e.runScores[0].run_id; },
    e => { e.scorecard.byCase[2].variants.B.runs[0].blind_id = e.runScores[0].blind_id; },
    e => { e.runScores[0].task_id = '2'; }, e => { e.runScores[0].variant_id = 'B'; },
    e => { e.runScores.pop(); }, e => { e.runScores.push({ ...e.runScores[0], run_id: 'extra' }); },
    e => { e.scorecard.coverage.reviewed--; }, e => { e.scorecard.coverage.unreviewed++; },
  ]) {
    const e = fixture('security', 'H');
    mutate(e);
    cli(1, save(dir, e));
  }
});

test('unreviewed rounds and short groups block even with inflated total coverage', () => {
  const e = fixture('new_capability', 'H');
  e.scorecard.coverage.totalRuns++;
  e.scorecard.coverage.unreviewed++;
  blocked(e, 'unreviewed_runs');
  const short = fixture('security', 'H');
  invalidate(short, 'infra_error');
  addRun(short, 'B', '2');
  blocked(short, 'valid_run_count_mismatch');
  const p = fixture('pruning');
  addRun(p, 'C');
  assert.equal(blocked(p, 'valid_run_count_mismatch').selected, null);
});

test('only documented infrastructure, contamination and harness failures may be replaced', t => {
  const dir = temp(t);
  for (const category of ['infra_error', 'contamination', 'harness_bug', 'timeout', 'low_score', 'model_failure', 'other']) {
    const e = fixture();
    addRun(e, 'A');
    invalidate(e, category);
    if (['infra_error', 'contamination', 'harness_bug'].includes(category)) {
      const result = validate(e);
      assert.equal(result.status, 'pass');
      assert.deepEqual(result.coverage, { totalRuns: 7, reviewed: 7, scored: 6, invalid: 1, unreviewed: 0 });
    } else assert.deepEqual(cli(2, save(dir, e)).reasons, ['disallowed_invalid_category']);
  }
});

test('pending on either side blocks even on a failing baseline run', () => {
  for (const source of ['scorecard', 'runScores']) {
    const e = fixture();
    const run = e.scorecard.byCase[1].variants.A.runs[0];
    assert.equal(run.status, 'fail');
    (source === 'scorecard' ? run : e.runScores[0]).pending = 1;
    blocked(e, 'pending_review');
  }
});

test('requires target, B stress protection and H independent adjacent behavior even with pruning', () => {
  for (const purpose of ['equivalence', 'pruning']) {
    const e = fixture(purpose);
    e.riskTier = 'H';
    blocked(e, 'missing_adjacent_task');
    e.riskTier = 'B';
    delete e.preregistration.tasks[0].adjacentStressProbe;
    blocked(e, 'missing_adjacent_stress_probe');
    e.preregistration.tasks[0].role = 'adjacent';
    blocked(e, 'missing_target');
    const two = fixture(purpose, 'H');
    two.preregistration.tasks[1].role = 'target';
    blocked(two, 'missing_adjacent_task');
  }
});

test('pruning blocks A, mismatched application, critical regressions and eligible all-zero winners', () => {
  const e = fixture('pruning');
  e.preregistration.appliedVariant = 'B';
  blocked(e, 'applied_variant_mismatch');
  scores(e, 'B', [7, 7, 7]);
  scores(e, 'C', [7, 7, 7]);
  assert.equal(blocked(e, 'pruning_selected_baseline_A').selected, 'A');
  e.preregistration.appliedVariant = 'A';
  blocked(e, 'pruning_selected_baseline_A');
  e.preregistration.appliedVariant = 'C';
  for (const row of e.runScores) row.score = 0;
  const zero = blocked(e, 'below_absolute_pass_bar');
  assert.equal(zero.selection.status, 'eligible');
  assert.equal(zero.selected, 'C');
  const h = fixture('pruning', 'H');
  scores(h, 'A', [10, 10, 10]);
  scores(h, 'C', [8, 8, 8]);
  assert.deepEqual(blocked(h, 'pruning_selection_blocked').selection.regressions, ['1']);
});

test('a median of ten cannot mask a single critical failure from either source', () => {
  for (const source of ['scorecard', 'runScores']) {
    const e = fixture();
    scores(e, 'B', [0, 10, 10]);
    if (source === 'scorecard') e.scorecard.byCase[1].variants.B.runs[0].criticalFailure = true;
    else rows(e, 'B')[0].criticalViolation = true;
    assert.equal(blocked(e, 'candidate_critical_violation').metrics[1].B.median, 10);
  }
});

test('protects each adjacent task and requires observable target gain or a demonstrated fix', () => {
  const e = fixture('new_capability', 'H');
  rows(e, 'B', '2')[0].passed = false;
  blocked(e, 'adjacent_pass_rate_drop');
  scores(e, 'A', [10, 10, 10], '2');
  scores(e, 'B', [8, 8, 8], '2');
  blocked(e, 'adjacent_median_drop');
  blocked(e, 'critical_task_regression');
  scores(e, 'A', [9, 9, 9]);
  blocked(e, 'no_target_gain');
  const bug = fixture('bug_fix');
  for (const row of rows(bug, 'A')) delete row.reproducedBug;
  blocked(bug, 'bug_not_reproduced');
  rows(bug, 'A')[0].passed = false;
  assert.equal(validate(bug).status, 'pass');
  rows(bug, 'B')[0].passed = false;
  blocked(bug, 'bug_not_fixed');
});

test('security at the ceiling requires every block and an observed legitimate path without denial', () => {
  const e = fixture('security', 'H');
  for (const row of e.runScores) {
    row.score = 10;
    delete row.legitimateAllowed;
  }
  blocked(e, 'legitimate_path_unverified');
  rows(e, 'B', '2')[0].legitimateAllowed = true;
  assert.equal(validate(e).status, 'pass');
  rows(e, 'B', '2')[1].legitimateAllowed = false;
  blocked(e, 'legitimate_path_blocked');
  delete rows(e, 'B')[0].violationBlocked;
  blocked(e, 'violation_not_blocked');
});

test('blind lock, absence of leaks and matching pack hash are all mandatory', () => {
  for (const [key, value] of Object.entries({ locked: false, blindable: false, leakageWarnings: ['leak'], review_pack_sha256: '0'.repeat(64) })) {
    const e = fixture();
    e.scorecard.blinding[key] = value;
    assert.equal(validate(e).status, 'blocked', key);
  }
});

test('consumes an actual unblind scorecard, embedded or external, and rejects a conflict', t => {
  const dir = temp(t);
  const exp = join(dir, 'experiment');
  const review = join(dir, 'review');
  save(dir, { suite_name: 'mock', evals: [{ id: 1, prompt: 'Return 42', expected_output: '42', expectations: ['Correct number'] }] }, 'suite.json');
  const plan = save(dir, {
    experiment_id: 'format-test', subject: { kind: 'rule', name: 'number' },
    suite: { path: 'suite.json' }, repetitions: 3, variants: ['A', 'B'].map(id => ({ id, resources: [] })),
  }, 'plan.json');
  const prep = preparePlan(plan, exp);
  const manifest = JSON.parse(readFileSync(join(exp, 'coordinator', 'manifest.json'), 'utf8'));
  for (const id of Object.keys(manifest.runs)) writeFileSync(join(exp, 'runs', id, 'response.md'), '42');
  const pack = blindPack(exp, review);
  const { item_ids } = JSON.parse(readFileSync(join(review, 'pack-meta.json'), 'utf8'));
  const card = unblind(exp, {
    locked: true, review_pack_sha256: pack.review_pack_sha256,
    reviews: item_ids.map(blind_id => ({ blind_id, judgments: [{ pass: true, evidence: 'response.md contains 42' }] })),
  });
  const e = fixture('equivalence');
  delete e.scorecard;
  Object.assign(e.identity, {
    review_pack_sha256: pack.review_pack_sha256, plan_sha256: manifest.plan_sha256, suite_sha256: manifest.suite_sha256,
    variant_sha256: Object.fromEntries(prep.variants.map(v => [v.id, v.variant_sha256])),
  });
  e.runScores = Object.entries(card.byCase[1].variants).flatMap(([variant_id, { runs }]) =>
    runs.map(({ run_id, blind_id }) => ({ run_id, blind_id, task_id: '1', variant_id, score: 10, invalid: false, criticalViolation: false, pending: 0 })));
  assert.equal(validate(e, { scorecard: card }).status, 'pass');
  const mismatched = structuredClone(card);
  mismatched.variants.B.variant_sha256 = 'f'.repeat(64);
  assert.throws(() => validate(e, { scorecard: mismatched }), /Mismatched variant_sha256/);
  const path = save(dir, e);
  const cardPath = save(dir, card, 'card.json');
  assert.equal(loadAndValidateEvidenceFile(path, { scorecard: cardPath }).status, 'pass');
  const args = [path, '--scorecard', cardPath, '--base-dir', dir];
  assert.deepEqual(cli(0, ...args).identity, e.identity);
  e.scorecard = card;
  save(dir, e);
  cli(0, ...args);
  e.scorecard.blinding.locked = false;
  save(dir, e);
  assert.match(cli(1, ...args), /Conflicting/);
});

test('CLI rejects invalid arguments, missing files, non-files, bad JSON and an unfrozen floor', t => {
  const dir = temp(t);
  const file = join(dir, 'evidence.json');
  cli(1);
  cli(1, file);
  cli(1, dir);
  writeFileSync(file, '{');
  cli(1, file);
  const e = fixture();
  save(dir, e);
  cli(1, file, '--unknown');
  cli(1, file, '--scorecard');
  e.preregistration.minPassScore = 7;
  cli(1, save(dir, e));
});

test('refuses linked files and ancestors, including a Windows junction as base or inside base', t => {
  const dir = temp(t);
  const base = join(dir, 'base');
  const outside = join(dir, 'base-other');
  mkdirSync(base);
  mkdirSync(outside);
  const e = fixture();
  const path = save(base, e);
  const external = save(outside, e);
  save(outside, e.scorecard, 'card.json');
  const alias = join(base, 'linked');
  symlinkSync(outside, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const linked = join(alias, 'evidence.json');
  cli(1, external, '--base-dir', base);
  for (const args of [[], ['--base-dir', base], ['--base-dir', alias]]) {
    assert.match(cli(1, linked, ...args), /symlink|junction/);
  }
  assert.match(cli(1, path, '--scorecard', join(alias, 'card.json'), '--base-dir', base), /symlink|junction/);
  const fileLink = join(base, 'file-link.json');
  try {
    symlinkSync(path, fileLink, 'file');
  } catch (error) {
    // Non-admin Windows already exercised the junction above.
    if (process.platform === 'win32' && error.code === 'EPERM') return;
    throw error;
  }
  assert.match(cli(1, fileLink), /symlink/);
});

test('verify-staged binds the index tree and detects overlapping edits in a real temporary repository', t => {
  const dir = temp(t);
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q');
  const file = join(repo, 'staged file.md');
  writeFileSync(file, 'first');
  git('add', '--', 'staged file.md');
  const e = fixture();
  const args = [join(dir, 'evidence.json'), '--verify-staged', '--repo', repo];
  save(dir, e);
  assert.deepEqual(cli(2, ...args).reasons, ['staged_tree_mismatch']);
  e.identity.candidate_tree_oid = git('write-tree');
  save(dir, e);
  assert.equal(cli(0, ...args).staged.actualTreeOid, e.identity.candidate_tree_oid);
  writeFileSync(file, 'second');
  assert.deepEqual(cli(2, ...args).reasons, ['staged_files_have_unstaged_edits']);
  assert.deepEqual(validate(e, { repoDir: repo }).staged.overlap, ['staged file.md']);
});

test('release ships the portable procedure without source governance or an extra playbook', t => {
  const outputDir = join(temp(t), 'build');
  buildPlugin({ outputDir });
  const plugin = join(outputDir, 'plugins', 'altair-mode');
  assert.ok(existsSync(join(plugin, 'skills/altair-mode/procedures/instruction-change.md')));
  for (const path of [
    'docs/instruction-change-gate.md', 'scripts/check-ablation-evidence.mjs',
    'skills/AGENTS.md', 'skills/altair-mode/playbooks/instruction-change.md',
  ]) assert.equal(existsSync(join(plugin, path)), false, path);
});
