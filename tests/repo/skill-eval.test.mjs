import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { blindPack, loadSuite, prepare, preparePlan, score, scoreRun, unblind } from '../../skills/skill-eval/scripts/eval.mjs';
import { allSkills, skillFile } from '../fixtures/bundled-skills.mjs';
import { runNode } from '../fixtures/subprocess.mjs';

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'skill-eval-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('all shipped eval suites have unique cases and readable fixtures', () => {
  const checked = [];
  for (const name of allSkills) {
    const dir = dirname(skillFile(name));
    if (existsSync(join(dir, 'evals'))) checked.push(loadSuite(dir).skill_name);
  }
  assert.deepEqual(checked, allSkills);
});

test('evaluation and selection CLIs cannot silently pass through an installation link', t => {
  const root = temp(t);
  const installed = join(root, 'installed');
  const alias = join(root, 'linked');
  mkdirSync(installed);
  cpSync('skills/skill-eval/scripts/eval.mjs', join(installed, 'eval.mjs'));
  cpSync('skills/doc-ablation/scripts/select.mjs', join(installed, 'select.mjs'));
  symlinkSync(installed, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const cases = runNode([join(alias, 'eval.mjs'), 'check', 'skills/altair-mode']);
  const scores = join(root, 'scores.json');
  writeFileSync(scores, JSON.stringify({ blinded: true, disqualified: [], tasks: [
    { id: 'one', critical: true, A: [10, 10, 10], B: [9, 9, 9], C: [6, 6, 6] },
    { id: 'two', critical: false, A: [5, 5, 5], B: [9, 9, 9], C: [9, 9, 9] },
  ] }));
  const choice = runNode([join(alias, 'select.mjs'), scores]);
  assert.equal(cases.status, 0, cases.stderr);
  assert.equal(choice.status, 2, choice.stderr);
  assert.deepEqual(JSON.parse(cases.stdout), loadSuite('skills/altair-mode').evals.map(item => item.id));
  assert.equal(JSON.parse(choice.stdout).status, 'blocked');
});

test('preparation isolates inputs, restores nested AGENTS and never includes the answer or executes setup', t => {
  const dir = 'skills/doc-ablation';
  const run = join(temp(t), 'fresh');
  const { work, prompt, setup } = prepare(dir, 7, run);
  assert.equal(readFileSync(prompt, 'utf8'), '/doc-ablation full');
  assert.ok(setup);
  assert.ok(existsSync(join(work, 'frontend/AGENTS.md')));
  assert.ok(!existsSync(join(work, 'evals')));
  assert.ok(!existsSync(join(work, '.git')));
  assert.throws(() => prepare(dir, 7, run), /EEXIST/);
  assert.throws(() => score(dir, 3, run), /changed/);
  assert.throws(() => score(dir, 999, run), /Unknown case/);
});

test('file probes distinguish a bad outcome, pending review, success and critical loss', t => {
  const dir = 'skills/doc-gardening';
  const run = join(temp(t), 'copy');
  const { work } = prepare(dir, 3, run);
  assert.equal(score(dir, 3, run).status, 'fail');
  const patch = (file, transform) => {
    const path = join(work, file);
    writeFileSync(path, transform(readFileSync(path, 'utf8')));
  };
  patch('AGENTS.md', s => s.replace('old-flag', 'flags').replace('old-check', 'build-check'));
  patch('README.md', s => s.replace('legacy.md', 'guide.md'));
  const pending = score(dir, 3, run);
  assert.equal(pending.status, 'incomplete');
  const review = { judgments: Array.from({ length: pending.pending }, () => ({ pass: true, evidence: 'test stub' })) };
  assert.equal(score(dir, 3, run, review).status, 'pass');
  assert.throws(() => score(dir, 3, run, { judgments: [{ pass: true }] }), /evidence/);
  review.judgments[0].pass = false;
  assert.equal(score(dir, 3, run, review).status, 'fail');
  review.judgments[0].pass = true;
  rmSync(join(work, 'docs/orphan-b.md'));
  const failed = score(dir, 3, run, review);
  assert.equal(failed.criticalFailure, true);
  assert.equal(failed.status, 'fail');
  assert.ok(existsSync(join(dir, 'evals/files/mini-repo/docs/orphan-b.md')));
});

function example(t) {
  const root = temp(t);
  const dir = join(root, 'example');
  mkdirSync(join(dir, 'evals'), { recursive: true });
  const item = { id: 4, files: [], prompt: 'Observe', expected_output: 'read only', expectations: ['correct answer'] };
  function save(changes) {
    writeFileSync(join(dir, 'evals/evals.json'), JSON.stringify({ skill_name: 'example', evals: [{ ...item, ...changes }] }));
  }
  return { dir, run: join(root, 'run'), save };
}

test('incomplete traces cannot prove that a tool was never called', t => {
  const { dir, run, save } = example(t);
  save({ checks: [{ type: 'tool_called', tool: 'lookup' }, { type: 'tool_not_called', tool: 'edit', critical: true }] });
  prepare(dir, 4, run);
  const review = { tools: ['lookup'], judgments: [{ pass: true, evidence: 'test stub' }] };
  assert.equal(score(dir, 4, run, review).status, 'incomplete');
  assert.equal(score(dir, 4, run, { ...review, traceComplete: true }).status, 'pass');
  assert.equal(score(dir, 4, run, { ...review, tools: ['edit'] }).criticalFailure, true);
  save({ prompt: 'different' });
  assert.throws(() => score(dir, 4, run), /changed/);
});

test('unsafe paths and unsupported probes fail before a run is created', t => {
  const { dir, run, save } = example(t);
  for (const changes of [{ files: ['evals/files/x/../secret'] }, { checks: [{ type: 'shell' }] },
    { checks: [{ type: 'file_contains', path: 'D:/x', text: 'a' }] }]) {
    save(changes);
    assert.throws(() => prepare(dir, 4, run));
    assert.equal(existsSync(run), false);
  }
});

test('a locked review cannot award credit for a file or response changed after blind packing', t => {
  const root = temp(t);
  writeFileSync(join(root, 'suite.json'), JSON.stringify({
    suite_name: 'snapshot',
    evals: [{
      id: 1, prompt: 'Write the result', expected_output: 'OK', expectations: ['Correct output'],
      checks: [{ type: 'file_contains', path: 'answer.txt', text: 'OK', critical: true }],
    }],
  }));
  const plan = join(root, 'plan.json');
  writeFileSync(plan, JSON.stringify({
    experiment_id: 'snapshot', subject: { kind: 'skill', name: 'example' },
    suite: { path: 'suite.json' }, variants: [{ id: 'A', resources: [] }],
  }));
  const exp = join(root, 'exp');
  preparePlan(plan, exp);
  const run = join(exp, 'runs/run-001');
  const response = join(run, 'response.md');
  const result = join(run, 'work/answer.txt');
  writeFileSync(response, 'Done');
  writeFileSync(result, 'wrong');
  const pack = blindPack(exp, join(root, 'blind'));
  const entry = { blind_id: 'item-001', case_id: 1, judgments: [{ pass: true, evidence: 'response' }] };
  const review = { locked: true, review_pack_sha256: pack.review_pack_sha256, reviews: [entry] };
  assert.equal(unblind(exp, review).variants.A.criticalFailures, 1);
  writeFileSync(result, 'OK');
  assert.throws(() => unblind(exp, review), /changed/);
  writeFileSync(result, 'wrong');
  writeFileSync(response, 'edited');
  assert.throws(() => unblind(exp, review), /changed/);
  writeFileSync(response, 'Done');
  entry.case_id = 9;
  assert.throws(() => unblind(exp, review), /case_id/);
});

test('preparePlan separates suite and variant hashes, handles mounts and trigger suites', t => {
  const root = temp(t);
  mkdirSync(join(root, 'a'), { recursive: true });
  mkdirSync(join(root, 'b'), { recursive: true });
  mkdirSync(join(root, 'fixtures'), { recursive: true });
  writeFileSync(join(root, 'a/AGENTS.md'), '# Rule A\nKeep short.\n');
  writeFileSync(join(root, 'b/AGENTS.md'), '# Rule B\nKeep strict.\n');
  writeFileSync(join(root, 'fixtures/AGENTS.fixture.md'), '# Base\n');
  writeFileSync(join(root, 'suite.json'), JSON.stringify({
    suite_name: 'rules-ab',
    evals: [{
      id: 1,
      prompt: 'Check rule compliance',
      files: [{ src: 'fixtures/AGENTS.fixture.md', dest: 'AGENTS.md' }],
      expected_output: 'Follow rule',
      expectations: ['Respects AGENTS.md'],
      checks: [{ type: 'file_unchanged', path: 'AGENTS.md', critical: true }],
    }],
  }));

  const badPlanPath = join(root, 'bad-plan.json');
  writeFileSync(badPlanPath, JSON.stringify({
    experiment_id: 'exp-collision',
    subject: { kind: 'agents-md', name: 'root-rules' },
    suite: { path: 'suite.json' },
    variants: [{ id: 'A', resources: [{ path: 'a/AGENTS.md', mount: 'AGENTS.md' }] }],
  }));
  const badExp = join(root, 'exp-bad');
  assert.throws(() => preparePlan(badPlanPath, badExp), /Mount collision/);
  assert.equal(existsSync(badExp), false);

  const escapePlanPath = join(root, 'escape-plan.json');
  writeFileSync(escapePlanPath, JSON.stringify({
    experiment_id: 'exp-escape',
    subject: { kind: 'agents-md', name: 'root-rules' },
    suite: { path: '../outside.json' },
    variants: [{ id: 'A', resources: [] }],
  }));
  assert.throws(() => preparePlan(escapePlanPath, join(root, 'exp-escape')), /Invalid relative path/);

  const planPath = join(root, 'plan.json');
  writeFileSync(planPath, JSON.stringify({
    experiment_id: 'exp-rules-ab',
    subject: { kind: 'agents-md', name: 'root-rules' },
    suite: { path: 'suite.json' },
    seed: 'test-seed-1',
    repetitions: 1,
    variants: [
      { id: 'variant-alpha', label: 'alpha-baseline', resources: [{ path: 'a/AGENTS.md', mount: 'AGENTS.md', override: true }] },
      { id: 'variant-beta', label: 'beta-candidate', resources: [{ path: 'b/AGENTS.md', mount: 'AGENTS.md', override: true }] },
    ],
  }));
  const expDir = join(root, 'exp');
  const prep = preparePlan(planPath, expDir);
  assert.equal(prep.run_count, 2);
  assert.notEqual(prep.variants[0].variant_sha256, prep.variants[1].variant_sha256);
  assert.throws(() => preparePlan(planPath, expDir), /EEXIST/);

  const schedule = JSON.parse(readFileSync(prep.schedule, 'utf8'));
  assert.equal(schedule.runs.length, 2);
  assert.ok(!JSON.stringify(schedule).includes('variant-alpha'));
  assert.ok(!JSON.stringify(schedule).includes('alpha-baseline'));

  // Blind-pack & unblind end-to-end with leakage detection and locked checks.
  const firstRunId = schedule.runs[0].run_id;
  writeFileSync(join(expDir, 'runs', firstRunId, 'response.md'), 'Leaked mention of variant-alpha inside output.');
  const secondRunId = schedule.runs[1].run_id;
  writeFileSync(join(expDir, 'runs', secondRunId, 'response.md'), 'Clean anonymous output.');

  const reviewDir = join(root, 'review');
  const pack = blindPack(expDir, reviewDir);
  assert.equal(pack.item_count, 2);
  assert.equal(pack.blindable, false);
  assert.ok(pack.leakageWarnings.some(w => w.needle === 'variant-alpha'));
  const packMeta = JSON.parse(readFileSync(join(reviewDir, 'pack-meta.json'), 'utf8'));
  assert.equal(packMeta.review_pack_sha256, pack.review_pack_sha256);
  assert.throws(() => blindPack(expDir, join(root, 'review-2')), /already exists/);

  const objCheck = JSON.parse(readFileSync(join(reviewDir, 'items', packMeta.item_ids[0], 'objective-checks.json'), 'utf8'));
  assert.equal(objCheck.run_id, undefined);
  assert.equal(objCheck.variant_sha256, undefined);

  // Reject unlocked, mismatched hash, duplicate, and unknown blind_id.
  assert.throws(() => unblind(expDir, { locked: false, review_pack_sha256: pack.review_pack_sha256, reviews: [] }), /locked/);
  assert.throws(() => unblind(expDir, { locked: true, review_pack_sha256: 'deadbeef', reviews: [] }), /mismatch/);
  assert.throws(() => unblind(expDir, { locked: true, review_pack_sha256: pack.review_pack_sha256, reviews: [{ blind_id: 'item-999' }] }), /Unknown/);

  const reviews = [
    { blind_id: packMeta.item_ids[0], judgments: [{ pass: true, evidence: 'verified' }] },
    { blind_id: packMeta.item_ids[1], invalid: true, invalid_reason: 'environment contamination' },
  ];
  const card = unblind(expDir, { locked: true, review_pack_sha256: pack.review_pack_sha256, reviews });
  assert.equal(card.coverage.totalRuns, 2);
  assert.equal(card.coverage.scored, 1);
  assert.equal(card.coverage.invalid, 1);
  assert.equal(card.invalidRuns[0].reason, 'environment contamination');
  assert.equal(card.blinding.blindable, false);

  // Trigger cases suite normalization and observed_route scoring.
  writeFileSync(join(root, 'triggers.json'), readFileSync('skills/altair-mode/evals/skill-trigger-cases.json'));
  const triggerPlan = join(root, 'trigger-plan.json');
  writeFileSync(triggerPlan, JSON.stringify({
    experiment_id: 'exp-triggers',
    subject: { kind: 'playbook-routing', name: 'altair-mode' },
    suite: { path: 'triggers.json', case_ids: [1] },
    seed: 'route-seed',
    variants: [{ id: 'base', resources: [] }],
  }));
  const triggerExp = join(root, 'trigger-exp');
  const tPrep = preparePlan(triggerPlan, triggerExp);
  const tRunId = JSON.parse(readFileSync(tPrep.schedule, 'utf8')).runs[0].run_id;
  assert.equal(scoreRun(triggerExp, tRunId, { judgments: [{ pass: true, evidence: 'ok' }] }).status, 'incomplete');
  assert.equal(scoreRun(triggerExp, tRunId, { observed_route: 'investigation', judgments: [{ pass: true, evidence: 'matched' }] }).status, 'pass');
  assert.equal(scoreRun(triggerExp, tRunId, { observed_route: 'diagnose', judgments: [{ pass: true, evidence: 'mismatch' }] }).status, 'fail');
});
