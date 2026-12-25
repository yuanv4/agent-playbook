import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareComparison } from '../../scripts/prepare-skill-baselines.mjs';

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const catalog = read(new URL('../fixtures/skill-baselines/sources.json', import.meta.url));
const cases = read(new URL('../fixtures/skill-baselines/cases.json', import.meta.url));

test('the original comparison cohort has complete, pinned inputs and matching unprompted cases', () => {
  assert.deepEqual(Object.keys(cases).sort(), Object.keys(catalog.targets).sort());
  assert.equal(Object.keys(cases).length, 19);
  for (const s of catalog.sources) assert.match(s.commit, /^[a-f0-9]{40}$/);
  for (const [name, target] of Object.entries(catalog.targets)) {
    const paths = [...target, ...(catalog.optional[name] ?? [])];
    assert.ok(target.length > 0);
    assert.equal(new Set(paths).size, paths.length);
    for (const dep of paths) {
      const file = catalog.files[dep];
      assert.ok(catalog.sources[file.source]);
      assert.match(file.blobs['SKILL.md'], /^[a-f0-9]{40}$/);
      for (const blob of Object.values(file.blobs)) assert.match(blob, /^[a-f0-9]{40}$/);
    }
    assert.equal(cases[name].length, 2);
    for (const c of cases[name]) {
      assert.equal(c.expectations.length, 3);
      assert.ok(c.prompt.trim() && c.expectations.every(s => s.trim()));
      for (const path of c.protect ?? []) assert.ok(Object.hasOwn(c.files, path));
    }
  }
});

test('vendored upstream files match their pinned Git blobs', () => {
  for (const [name, file] of [
    ['tdd', 'SKILL.md'],
    ['principle-boundary-discipline', 'SKILL.md'],
    ['principle-model-the-domain', 'SKILL.md'],
    ['domain-modeling', 'GLOSSARY-FORMAT.md'],
    ['domain-modeling', 'ADR-FORMAT.md'],
    ['codebase-design', 'DEEPENING.md'],
    ['handoff', 'SKILL.md'],
  ]) {
    const bytes = readFileSync(new URL('../../skills/' + name + '/' + file, import.meta.url));
    const blob = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    assert.equal(blob, catalog.files[name].blobs[file], name + '/' + file);
  }
});

test('primary-only runs require and expose just the principal original source', t => {
  const root = mkdtempSync(join(tmpdir(), 'altair-primary-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const name = 'principle-model-the-domain';
  const entry = catalog.files[name];
  const dir = join(root, catalog.sources[entry.source].repo, entry.path);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), readFileSync(new URL('../../skills/' + name + '/SKILL.md', import.meta.url)));
  const options = { name, upstream: root, output: join(root, 'anonymous'), group: 'primary' };
  assert.throws(() => prepareComparison({ ...options, name: 'tdd' }), /No composite/);
  const exp = prepareComparison(options);
  const { runs } = read(join(exp, 'coordinator', 'manifest.json'));
  assert.equal(Object.keys(runs).length, 2);
  for (const [id, run] of Object.entries(runs)) {
    assert.equal(run.variant_id, 'P');
    const row = join(exp, 'runs', id);
    assert.equal(readFileSync(join(row, 'load.txt'), 'utf8').trim(), 'work/guide/' + name + '/SKILL.md');
    assert.deepEqual(readdirSync(join(row, 'work', 'guide')), [name]);
  }
});

test('the no-guide arm has identical business inputs, no skill text, and no expected answers', t => {
  const root = mkdtempSync(join(tmpdir(), 'altair-baselines-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const name = 'tdd';
  const entry = catalog.files[name];
  const dir = join(root, catalog.sources[entry.source].repo, entry.path);
  mkdirSync(dir, { recursive: true });
  const upstream = join(dir, 'SKILL.md');
  const original = readFileSync(new URL('../../skills/tdd/SKILL.md', import.meta.url));
  const output = join(root, 'anonymous');
  writeFileSync(upstream, 'wrong revision');
  assert.throws(() => prepareComparison({ name, upstream: root, output }), /blob mismatch/);
  assert.ok(!existsSync(output));
  writeFileSync(upstream, original);
  const exp = prepareComparison({ name, upstream: root, output });
  assert.throws(() => prepareComparison({ name, upstream: root, output }), /already exists/);
  const { runs } = read(join(exp, 'coordinator', 'manifest.json'));
  assert.equal(Object.keys(runs).length, 6);
  for (const [runId, run] of Object.entries(runs)) {
    const src = cases[name][run.case_id - 1];
    const row = join(exp, 'runs', runId);
    const wd = join(row, 'work');
    const blank = run.variant_id === 'N';
    assert.equal(readFileSync(join(row, 'prompt.txt'), 'utf8'), src.prompt);
    assert.equal(readFileSync(join(row, 'load.txt'), 'utf8').trim(), blank ? '' : 'work/guide/tdd/SKILL.md');
    assert.deepEqual(readdirSync(wd).sort(), [...Object.keys(src.files ?? {}), ...(blank ? [] : ['guide'])].sort());
    for (const [file, data] of Object.entries(src.files ?? {})) assert.equal(readFileSync(join(wd, file), 'utf8'), data);
    if (!blank) assert.deepEqual(readdirSync(join(wd, 'guide', name)), ['SKILL.md']);
  }
});

test('the checked-in candidate and transfer tasks reuse the same isolation and grading contract', t => {
  const root = mkdtempSync(join(tmpdir(), 'altair-candidate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const followups = read(new URL('../fixtures/skill-baselines/transfer.json', import.meta.url));
  for (const [name, tasks] of Object.entries(followups)) {
    assert.ok(catalog.targets[name]);
    for (const task of tasks) {
      assert.ok(task.prompt.trim() && !cases[name].some(c => c.prompt === task.prompt));
      assert.equal(task.expectations.length, 3);
    }
  }
  assert.throws(() => prepareComparison({ name: 'tdd', output: root, group: 'other' }), /Unknown comparison/);
  const name = 'principle-make-operations-idempotent';
  const exp = prepareComparison({ name, output: root, group: 'candidate' });
  const { runs } = read(join(exp, 'coordinator', 'manifest.json'));
  assert.equal(Object.keys(runs).length, 2);
  for (const [id, run] of Object.entries(runs)) {
    assert.equal(run.variant_id, 'D');
    const row = join(exp, 'runs', id);
    assert.equal(readFileSync(join(row, 'prompt.txt'), 'utf8'), cases[name][run.case_id - 1].prompt);
    assert.equal(readFileSync(join(row, 'load.txt'), 'utf8').trim(), 'work/guide/' + name + '/SKILL.md');
    const guide = join(row, 'work', 'guide', name);
    assert.deepEqual(readdirSync(guide).sort(), ['SKILL.md', 'references']);
    assert.ok(existsSync(join(guide, 'references', 'ue427.md')));
  }
});
