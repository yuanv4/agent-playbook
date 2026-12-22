import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertFreshOutputDir, assertOutsideRepo, canonicalize, isInside } from '../../scripts/build-paths.mjs';
import { discoverSkills, validateSkillDirectory } from '../../scripts/skill-discovery.mjs';
import { runNode } from '../fixtures/subprocess.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('repo check linter passes without UE build or PLAYBOOK_BUILD_ROOT', () => {
  const env = { ...process.env };
  delete env.PLAYBOOK_BUILD_ROOT;
  const result = runNode(['scripts/check-repo.mjs'], { cwd: root, env, timeout: 30_000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /PASS: check-repo/);
});

test('skill metadata and discovery policy pass the context audit probes in a fresh process', () => {
  const result = runNode(['tests/fixtures/skill-context-probe.mjs'], { cwd: root });
  assert.equal(result.status, 0, result.stderr);
  const checks = JSON.parse(result.stdout);
  assert.equal(checks.length, 6);
  for (const [name, passed, reason] of checks) assert.equal(passed, 1, `${name}: ${reason}`);
});

test('build-paths and scripts/build-plugin.mjs refuse missing, relative, device, aliased, in-repo, and existing outputs', t => {
  const temp = mkdtempSync(join(tmpdir(), 'build-guard-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  const linkToRepo = join(temp, 'repo-link');
  symlinkSync(root, linkToRepo, linkType);
  const outerWithLinkedOut = join(temp, 'outer');
  mkdirSync(outerWithLinkedOut);
  symlinkSync(root, join(outerWithLinkedOut, 'out'), linkType);
  const probeInRepo = join(root, '.build-guard-probe');
  const existingOut = join(temp, 'existing');
  mkdirSync(existingOut, { recursive: true });

  assert.equal(isInside(canonicalize(root), canonicalize(probeInRepo)), true);
  assert.equal(isInside(canonicalize(root), canonicalize(join(temp, 'outside'))), false);
  for (const bad of [undefined, '', 'dist', root, probeInRepo, linkToRepo, join(outerWithLinkedOut, 'out', 'sub'), ...(process.platform === 'win32' ? [`\\\\?\\${root}`] : [])]) {
    assert.throws(() => assertOutsideRepo(bad, 'output'), `assertOutsideRepo should reject ${String(bad)}`);
  }
  assert.throws(() => assertFreshOutputDir(existingOut, 'output'), /Refusing to overwrite/);
  const fresh = join(temp, 'fresh-out');
  assert.equal(assertFreshOutputDir(fresh, 'output'), fresh);

  const cases = [
    undefined,
    '',
    'dist',
    root,
    probeInRepo,
    ...(process.platform === 'win32' ? [`\\\\?\\${root}`] : []),
    linkToRepo,
    join(outerWithLinkedOut, 'out', 'sub'),
    existingOut,
  ];
  for (const outDir of cases) {
    const env = { ...process.env };
    delete env.PLAYBOOK_BUILD_ROOT;
    const args = outDir === undefined ? ['scripts/build-plugin.mjs'] : ['scripts/build-plugin.mjs', '--output', outDir];
    const result = runNode(args, { cwd: root, env, timeout: 15_000 });
    assert.notEqual(result.status, 0, `expected failure for --output=${String(outDir)}`);
    assert.match(result.stderr, /--output|outside the repository|Refusing to overwrite/);
  }
  assert.equal(existsSync(probeInRepo), false, 'scripts/build-plugin.mjs must not create paths inside the repo');
});

test('skill-discovery validates skill directories strictly and rejects duplicates across roots', t => {
  const temp = mkdtempSync(join(tmpdir(), 'skill-discovery-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const writeSkill = (base, name, frontmatter, body = 'Body\n') => {
    const dir = join(base, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), `---\n${frontmatter}\n---\n${body}`);
    return dir;
  };

  // Valid skill with nested evals/SKILL.md allowed by default.
  const validDir = writeSkill(temp, 'alpha', 'name: alpha\ndescription: >-\n  Folded alpha desc');
  mkdirSync(join(validDir, 'evals/sub'), { recursive: true });
  writeFileSync(join(validDir, 'evals/sub/SKILL.md'), 'fixture');
  const validated = validateSkillDirectory(validDir, 'alpha');
  assert.equal(validated.frontmatter.description, 'Folded alpha desc');
  assert.throws(() => validateSkillDirectory(validDir, 'alpha', { allowEvalNestedSkill: false }), /nested SKILL\.md/);

  // Root symlink rejected.
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  const rootLink = join(temp, 'alpha-link');
  symlinkSync(validDir, rootLink, linkType);
  assert.throws(() => validateSkillDirectory(rootLink, 'alpha-link'), /not a symlink/);

  // Inner symlink rejected.
  const innerSym = writeSkill(temp, 'inner-sym', 'name: inner-sym\ndescription: ok');
  symlinkSync(validDir, join(innerSym, 'linked'), linkType);
  assert.throws(() => validateSkillDirectory(innerSym, 'inner-sym'), /forbidden symlink/);

  // .git entry rejected.
  const withGit = writeSkill(temp, 'with-git', 'name: with-git\ndescription: ok');
  mkdirSync(join(withGit, '.git'), { recursive: true });
  assert.throws(() => validateSkillDirectory(withGit, 'with-git'), /forbidden \.git/);

  // Nested SKILL.md outside evals rejected.
  const nested = writeSkill(temp, 'nested', 'name: nested\ndescription: ok');
  mkdirSync(join(nested, 'references'), { recursive: true });
  writeFileSync(join(nested, 'references/SKILL.md'), 'nested');
  assert.throws(() => validateSkillDirectory(nested, 'nested'), /nested SKILL\.md/);

  // Missing SKILL.md, empty body, mismatched name, missing explicit name.
  const emptyDir = join(temp, 'empty-dir');
  mkdirSync(emptyDir);
  assert.throws(() => validateSkillDirectory(emptyDir, 'empty-dir'), /missing SKILL\.md/);
  const emptyBody = writeSkill(temp, 'empty-body', 'name: empty-body\ndescription: ok', '   \n');
  assert.throws(() => validateSkillDirectory(emptyBody, 'empty-body'), /invalid SKILL\.md/);
  const badName = writeSkill(temp, 'bad-name', 'name: wrong\ndescription: ok');
  assert.throws(() => validateSkillDirectory(badName, 'bad-name'), /does not match expected/);
  const noName = writeSkill(temp, 'no-name', 'description: ok');
  assert.throws(() => validateSkillDirectory(noName, 'no-name'), /invalid SKILL\.md/);

  // Duplicate skill across roots rejected.
  const multi = join(temp, 'multi');
  writeSkill(join(multi, 'skills'), 'shared', 'name: shared\ndescription: one');
  writeSkill(join(multi, 'workflows'), 'shared', 'name: shared\ndescription: two');
  assert.throws(() => discoverSkills(['skills', 'workflows'], multi), /Duplicate skill name: shared/);

  // Non-directory root rejected.
  const filePath = join(temp, 'not-a-dir.txt');
  writeFileSync(filePath, 'hi');
  assert.throws(() => validateSkillDirectory(filePath, 'not-a-dir'), /real directory/);
});
