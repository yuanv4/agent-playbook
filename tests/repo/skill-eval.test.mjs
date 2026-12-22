import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadSuite, prepare, score } from '../../skills/skill-eval/scripts/eval.mjs';
import { allSkills, skillFile } from '../fixtures/bundled-skills.mjs';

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
  for (const name of ['altair-mode', 'doc-gardening', 'doc-ablation', 'skill-eval', 'experience-capture', 'ue427']) assert.ok(checked.includes(name));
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
