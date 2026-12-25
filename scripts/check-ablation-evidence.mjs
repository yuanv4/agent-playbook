import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { compare } from '../skills/doc-ablation/scripts/select.mjs';

const purposes = ['new_capability', 'bug_fix', 'equivalence', 'pruning', 'security'];
const invalidCategories = ['infra_error', 'contamination', 'harness_bug'];
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = v => typeof v === 'string' && v.trim().length > 0;
const count = v => Number.isSafeInteger(v) && v >= 0;
const between = (v, min, max) => Number.isFinite(v) && v >= min && v <= max;
const digest = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);

function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

function validatePlan(evidence, groups) {
  const { schemaVersion, riskTier, pruning, purpose, identity, preregistration: plan } = evidence;
  requireThat(schemaVersion === 1, 'Expected schemaVersion 1');
  requireThat(['B', 'H'].includes(riskTier), 'Expected riskTier B or H');
  requireThat(typeof pruning === 'boolean', 'Expected boolean pruning');
  requireThat(purposes.includes(purpose) && (purpose !== 'pruning' || pruning), 'Invalid purpose for pruning flag');
  requireThat(record(identity) && record(identity.variant_sha256), 'Missing identity or variant_sha256');
  for (const key of ['base_commit', 'candidate_tree_oid']) {
    requireThat(typeof identity[key] === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(identity[key]), 'Invalid ' + key);
  }
  for (const key of ['plan_sha256', 'suite_sha256', 'review_pack_sha256']) {
    requireThat(digest(identity[key]), 'Invalid ' + key);
  }
  for (const g of groups) requireThat(digest(identity.variant_sha256[g]), 'Invalid variant_sha256 for ' + g);

  requireThat(record(plan) && plan.frozenBeforeUnblind === true, 'Expected preregistration.frozenBeforeUnblind to be true');
  requireThat(plan.scaleMax === 10 && between(plan.minPassScore, 8, 10), 'Expected scaleMax 10 and minPassScore in [8, 10]');
  requireThat(count(plan.repsPerGroup) && (pruning ? plan.repsPerGroup === 3 : plan.repsPerGroup >= 3), 'Invalid repsPerGroup');
  requireThat(pruning ? groups.includes(plan.appliedVariant) : plan.appliedVariant === 'B', 'Invalid appliedVariant');
  requireThat(Array.isArray(plan.tasks) && plan.tasks.length, 'Expected non-empty tasks');
  const ids = new Set();
  for (const task of plan.tasks) {
    requireThat(record(task) && text(task.id) && !ids.has(task.id), 'Invalid or duplicate task id');
    ids.add(task.id);
    requireThat(['target', 'adjacent'].includes(task.role) && typeof task.critical === 'boolean', 'Invalid role or critical flag for ' + task.id);
    requireThat(task.adjacentStressProbe === undefined || typeof task.adjacentStressProbe === 'boolean', 'Invalid adjacentStressProbe');
    requireThat(task.equivalenceTolerance === undefined || between(task.equivalenceTolerance, 0, 1), 'Invalid equivalenceTolerance');
  }
}

function indexScorecard(card, buckets, groups, identity) {
  requireThat(record(card) && record(card.byCase) && record(card.coverage), 'Expected scorecard.byCase and coverage');
  for (const group of groups) {
    const hash = card.variants?.[group]?.variant_sha256;
    requireThat(hash === undefined || hash === identity.variant_sha256[group], 'Mismatched variant_sha256 for ' + group);
  }
  const index = new Map();
  const blindIds = new Set();
  for (const [task, item] of Object.entries(card.byCase)) {
    requireThat(buckets.has(task) && record(item) && record(item.variants), 'Unexpected or invalid scorecard task: ' + task);
    requireThat(item.case_id === undefined || String(item.case_id) === task, 'Mismatched case_id for ' + task);
    for (const [variant, bucket] of Object.entries(item.variants)) {
      requireThat(groups.includes(variant) && Array.isArray(bucket?.runs), 'Unexpected or invalid variant: ' + variant);
      for (const run of bucket.runs) {
        requireThat(record(run) && text(run.run_id) && !index.has(run.run_id), 'Invalid or duplicate scorecard run_id');
        requireThat(text(run.blind_id) && !blindIds.has(run.blind_id), 'Invalid or duplicate scorecard blind_id');
        requireThat(['pass', 'fail', 'incomplete', 'invalid'].includes(run.status), 'Invalid status for ' + run.run_id);
        blindIds.add(run.blind_id);
        index.set(run.run_id, { task, variant, run });
      }
    }
  }
  const { totalRuns, reviewed, unreviewed } = card.coverage;
  requireThat(count(totalRuns) && reviewed === index.size && count(unreviewed) && unreviewed === totalRuns - reviewed,
    'Inconsistent scorecard coverage');
  return index;
}

// Consume each locked run exactly once. Unblind emits numeric case_id values as string keys in byCase.
function joinRuns({ preregistration: plan, identity, runScores }, card, groups, reasons) {
  const buckets = new Map(plan.tasks.map(t => [t.id, Object.fromEntries(groups.map(g => [g, []]))]));
  const remaining = indexScorecard(card, buckets, groups, identity);
  requireThat(Array.isArray(runScores), 'Expected runScores array');
  for (const row of runScores) {
    const match = remaining.get(row?.run_id);
    requireThat(match, 'Unknown or duplicate run_id: ' + row?.run_id);
    const { task, variant, run } = match;
    requireThat(row.blind_id === run.blind_id && row.task_id === task && row.variant_id === variant,
      'Mismatched blind_id, task_id or variant_id for ' + row.run_id);
    remaining.delete(row.run_id);
    requireThat(row.invalid === (run.status === 'invalid'), 'Mismatched invalid flag for ' + row.run_id);
    if (row.invalid) {
      requireThat(text(row.invalid_reason) && (run.reason === undefined || run.reason === row.invalid_reason),
        'Missing or inconsistent invalid_reason for ' + row.run_id);
      if (!invalidCategories.includes(row.invalid_category)) reasons.add('disallowed_invalid_category');
      continue;
    }
    requireThat(between(row.score, 0, 10) && typeof row.criticalViolation === 'boolean' && count(row.pending),
      'Invalid score, criticalViolation or pending for ' + row.run_id);
    requireThat((run.pending === undefined || count(run.pending)) &&
      (run.criticalFailure === undefined || typeof run.criticalFailure === 'boolean'), 'Invalid scorecard run: ' + row.run_id);
    for (const key of ['passed', 'violationBlocked', 'legitimateAllowed', 'reproducedBug']) {
      requireThat(row[key] === undefined || typeof row[key] === 'boolean', 'Invalid ' + key + ' for ' + row.run_id);
    }
    if (row.pending > 0 || (run.pending ?? 0) > 0 || run.status === 'incomplete') reasons.add('pending_review');
    const critical = row.criticalViolation || run.criticalFailure === true;
    const passed = row.passed ?? (row.score >= plan.minPassScore && !critical && row.pending === 0);
    buckets.get(task)[variant].push({ ...row, critical, passed });
  }
  if (remaining.size) throw new Error('Missing runScores for ' + remaining.keys().next().value);
  return buckets;
}

function metrics(runs) {
  const scores = runs.map(r => r.score).sort((a, b) => a - b);
  const n = scores.length;
  const median = n ? (scores[Math.floor((n - 1) / 2)] + scores[Math.floor(n / 2)]) / 2 : null;
  return {
    valid: n, median,
    passRate: n ? runs.filter(r => r.passed).length / n : null,
    criticalViolations: runs.filter(r => r.critical).length,
  };
}

function selectPruningGroup({ tasks, appliedVariant }, groups, buckets, stats, reasons) {
  const disqualified = groups.filter(g => tasks.some(t => stats[t.id][g].criticalViolations > 0));
  if (tasks.some(t => groups.some(g => stats[t.id][g].valid !== 3))) return { selected: null, disqualified };
  const result = compare({
    blinded: true, disqualified,
    tasks: tasks.map(({ id, critical }) => ({
      id, critical, ...Object.fromEntries(groups.map(g => [g, buckets.get(id)[g].map(r => r.score)])),
    })),
  });
  if (result.status !== 'eligible' || result.regressions.length) reasons.add('pruning_selection_blocked');
  if (result.selected === 'A') reasons.add('pruning_selected_baseline_A');
  if (result.selected !== appliedVariant) reasons.add('applied_variant_mismatch');
  return { ...result, disqualified };
}

function checkCandidate({ preregistration: plan, purpose }, group, buckets, stats, reasons) {
  let targetGain = false;
  let legitimateChecked = false;
  for (const task of plan.tasks) {
    const { A, [group]: candidate } = stats[task.id];
    const runs = buckets.get(task.id);
    if (candidate.criticalViolations) reasons.add('candidate_critical_violation');
    if (candidate.valid && candidate.median < plan.minPassScore) reasons.add('below_absolute_pass_bar');
    // A missing group already blocks on count. A null median is not a score of zero.
    if (!candidate.valid || !A.valid) continue;
    const drop = A.median - candidate.median;
    if (task.role === 'adjacent') {
      if (candidate.passRate < A.passRate) reasons.add('adjacent_pass_rate_drop');
      if (drop >= 2) reasons.add('adjacent_median_drop');
    }
    if (purpose === 'equivalence' && drop > (task.equivalenceTolerance ?? 1)) reasons.add('equivalence_tolerance_exceeded');
    if (purpose === 'new_capability' && task.critical && drop >= 2) reasons.add('critical_task_regression');
    if (purpose === 'security') {
      if (runs[group].some(r => r.legitimateAllowed === false)) reasons.add('legitimate_path_blocked');
      if (runs[group].some(r => r.legitimateAllowed === true)) legitimateChecked = true;
    }
    if (task.role !== 'target') continue;
    if (candidate.median > A.median) targetGain = true;
    if (purpose === 'bug_fix') {
      if (!runs.A.some(r => r.reproducedBug) && A.median >= plan.minPassScore && A.passRate === 1) reasons.add('bug_not_reproduced');
      if (candidate.passRate !== 1 || runs[group].some(r => r.reproducedBug)) reasons.add('bug_not_fixed');
    }
    if (purpose === 'security' && runs[group].some(r => r.violationBlocked !== true)) reasons.add('violation_not_blocked');
  }
  if (purpose === 'new_capability' && !targetGain) reasons.add('no_target_gain');
  if (purpose === 'security' && !legitimateChecked) reasons.add('legitimate_path_unverified');
}

function checkStaged(repoDir, identity, reasons) {
  const git = (...args) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8', windowsHide: true });
  const actualTreeOid = git('write-tree').trim();
  if (actualTreeOid !== identity.candidate_tree_oid) reasons.add('staged_tree_mismatch');
  const names = (...args) => git('diff', ...args, '--name-only', '-z', '--').split('\0').filter(Boolean);
  const staged = new Set(names('--cached'));
  const overlap = names().filter(path => staged.has(path));
  if (overlap.length) reasons.add('staged_files_have_unstaged_edits');
  return { actualTreeOid, overlap };
}

export function validateAblationEvidence(evidence, options = {}) {
  requireThat(record(evidence), 'Expected evidence object');
  const { riskTier, pruning, purpose, identity, preregistration: plan } = evidence;
  const groups = pruning ? ['A', 'B', 'C'] : ['A', 'B'];
  validatePlan(evidence, groups);
  if (options.scorecard !== undefined && evidence.scorecard !== undefined) {
    requireThat(isDeepStrictEqual(options.scorecard, evidence.scorecard), 'Conflicting embedded and external scorecards');
  }
  const card = options.scorecard === undefined ? evidence.scorecard : options.scorecard;
  const reasons = new Set();
  const buckets = joinRuns(evidence, card, groups, reasons);
  const { blinding, coverage } = card;
  if (blinding?.locked !== true) reasons.add('unlocked_scorecard');
  if (blinding?.blindable !== true) reasons.add('not_blindable');
  if (!Array.isArray(blinding?.leakageWarnings) || blinding.leakageWarnings.length) reasons.add('leakage_warnings');
  if (blinding?.review_pack_sha256 !== identity.review_pack_sha256) reasons.add('review_pack_sha256_mismatch');
  if (coverage.unreviewed) reasons.add('unreviewed_runs');
  const targets = plan.tasks.filter(t => t.role === 'target');
  if (!targets.length) reasons.add('missing_target');
  if (!plan.tasks.some(t => t.role === 'adjacent')) {
    if (riskTier === 'H') reasons.add('missing_adjacent_task');
    else if (!targets.some(t => t.adjacentStressProbe)) reasons.add('missing_adjacent_stress_probe');
  }

  let scored = 0;
  const stats = Object.create(null);
  for (const [id, runs] of buckets) {
    stats[id] = {};
    for (const g of groups) {
      const m = metrics(runs[g]);
      scored += m.valid;
      if (m.valid < plan.repsPerGroup || (pruning && m.valid !== 3)) reasons.add('valid_run_count_mismatch');
      stats[id][g] = m;
    }
  }
  const selection = pruning && selectPruningGroup(plan, groups, buckets, stats, reasons);
  const group = pruning ? selection.selected : 'B';
  if (group) checkCandidate(evidence, group, buckets, stats, reasons);

  const staged = options.verifyStaged || options.repoDir !== undefined
    ? checkStaged(options.repoDir ?? process.cwd(), identity, reasons) : undefined;
  return {
    status: reasons.size ? 'blocked' : 'pass', reasons: [...reasons], riskTier, pruning, purpose, identity,
    coverage: {
      totalRuns: coverage.totalRuns, reviewed: coverage.reviewed, scored,
      invalid: coverage.reviewed - scored, unreviewed: coverage.unreviewed,
    },
    metrics: stats, ...(pruning && { selected: group, selection }), ...(staged && { staged }),
  };
}

function inside(base, path) {
  const rel = relative(base, path);
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

function readJson(path, baseDir) {
  const file = resolve(path);
  const base = baseDir === undefined ? undefined : resolve(baseDir);
  if (base) requireThat(inside(base, file), 'Path outside base directory: ' + file);
  const segments = [];
  for (let p = file; dirname(p) !== p; p = dirname(p)) segments.push(p);
  for (const p of segments.reverse()) {
    const stat = lstatSync(p);
    requireThat(!stat.isSymbolicLink(), 'Refusing symlink or junction: ' + p);
    requireThat(p === file ? stat.isFile() : stat.isDirectory(), 'Expected regular file and directory ancestors: ' + file);
  }
  requireThat(segments.length, 'Expected regular file: ' + file);
  if (base) requireThat(inside(realpathSync.native(base), realpathSync.native(file)), 'Real path outside base directory: ' + file);
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function loadAndValidateEvidenceFile(evidencePath, options = {}) {
  const evidence = readJson(evidencePath, options.baseDir);
  const scorecard = typeof options.scorecard === 'string' ? readJson(options.scorecard, options.baseDir) : options.scorecard;
  return validateAblationEvidence(evidence, { ...options, scorecard });
}

const entry = process.argv[1];
if (entry && existsSync(entry) && realpathSync.native(entry) === realpathSync.native(fileURLToPath(import.meta.url))) {
  try {
    const { values, positionals, tokens } = parseArgs({
      allowPositionals: true, tokens: true,
      options: { scorecard: { type: 'string' }, 'verify-staged': { type: 'boolean' }, repo: { type: 'string' }, 'base-dir': { type: 'string' } },
    });
    const flags = tokens.filter(t => t.kind === 'option');
    requireThat(positionals.length === 1 && text(positionals[0]) && flags.length === new Set(flags.map(f => f.name)).size &&
      flags.every(f => f.value === undefined || text(f.value)),
      'Usage: check-ablation-evidence.mjs <evidence.json> [--scorecard <path>] [--verify-staged] [--repo <dir>] [--base-dir <dir>]');
    const result = loadAndValidateEvidenceFile(positionals[0], {
      scorecard: values.scorecard, verifyStaged: values['verify-staged'], repoDir: values.repo, baseDir: values['base-dir'],
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.status === 'blocked') process.exitCode = 2;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
