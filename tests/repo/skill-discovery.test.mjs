import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repoRoot } from '../../scripts/build-paths.mjs';
import { compareCodeUnits, discoverSkills, extractReadmeIndexedSkills, parseSkillMarkdown, validateSkillDirectory } from '../../scripts/skill-discovery.mjs';
import { allSkills, manualSkills, retiredSkillNames } from '../fixtures/bundled-skills.mjs';

test('parseSkillMarkdown handles frontmatter quoting, comments, block scalars, BOM, and strict booleans', () => {
  const skill = raw => `\uFEFF---\r\nname: demo-manual\r\ndescription: ${raw}\r\ndisable-model-invocation: true\r\n---\r\nbody`;
  for (const raw of ['', '   ', '" \t"', "'　'", '# note', ' #comment']) {
    assert.equal(parseSkillMarkdown(skill(raw)), undefined, raw);
  }
  for (const raw of ['" # text "', "' # text '", 'C#']) {
    const parsed = parseSkillMarkdown(skill(raw));
    assert.equal(parsed.frontmatter.description, raw === 'C#' ? raw : ' # text ');
    assert.equal(parsed.frontmatter.modelInvocable, false);
  }
  assert.equal(parseSkillMarkdown('---\nname: a\ndescription: >-\n  One\n  two\n---\nbody').frontmatter.description, 'One two');
  assert.equal(parseSkillMarkdown('---\nname: a\ndescription: |\n  One\n  Two\n---\nbody').frontmatter.description, 'One\nTwo');
  for (const raw of ['"  " # empty', "'\t' # note", "'' # empty"]) {
    assert.equal(parseSkillMarkdown(`---\nname: a\ndescription: ${raw}\n---\nbody`), undefined);
  }
  assert.equal(parseSkillMarkdown('---\nname: a\ndescription: "it\'\'s #1" # note\n---\nbody').frontmatter.description, "it''s #1");
  assert.equal(parseSkillMarkdown("---\nname: a\ndescription: 'it''s #1' # note\n---\nbody").frontmatter.description, "it's #1");
  assert.equal(parseSkillMarkdown('---\nname: a\ndescription: "a \\" # b" # note\n---\nbody').frontmatter.description, 'a " # b');
  assert.equal(parseSkillMarkdown('---\nname: a\ndescription: val\ndisable-model-invocation: "true" # note\n---\nbody'), undefined);
  assert.equal(parseSkillMarkdown('---\nname: a\nname: a\ndescription: val\n---\nbody'), undefined);
  assert.equal(parseSkillMarkdown('---\nname: a\ndescription: val\nmetadata:\n  name: b\n  disable-model-invocation: true\n---\nbody').frontmatter.name, 'a');
});

test('discoverSkills matches independent expected set, manual policy, README index, and excludes retired names', () => {
  const discovered = discoverSkills(['skills'], repoRoot);
  const discoveredNames = discovered.map(entry => entry.name);
  assert.deepEqual(discoveredNames, allSkills);
  const actualManual = discovered.filter(entry => entry.isManual).map(entry => entry.name).sort();
  assert.deepEqual(actualManual, manualSkills);

  for (const retired of retiredSkillNames) {
    assert.equal(existsSync(join(repoRoot, 'skills', retired)), false, `retired skill must not exist: ${retired}`);
  }

  const index = readFileSync(join(repoRoot, 'skills/AGENTS.md'), 'utf8');
  assert.deepEqual(extractReadmeIndexedSkills(index), allSkills);
});

test('validateSkillDirectory enforces real dirs, no symlinks/.git/nested SKILL.md, and unique names', t => {
  const temp = mkdtempSync(join(tmpdir(), 'skill-dir-neg-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const write = (base, name, fm = `name: ${name}\ndescription: ok`, body = 'Body\n') => {
    const dir = join(base, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), `---\n${fm}\n---\n${body}`);
    return dir;
  };
  const ok = write(temp, 'valid');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  const symDir = write(temp, 'sym');
  symlinkSync(ok, join(symDir, 'escape'), linkType);
  assert.throws(() => validateSkillDirectory(symDir, 'sym'), /symlink/);
  const gitDir = write(temp, 'git-inside');
  mkdirSync(join(gitDir, '.git'));
  assert.throws(() => validateSkillDirectory(gitDir, 'git-inside'), /\.git/);
  const nested = write(temp, 'nested');
  mkdirSync(join(nested, 'refs'));
  writeFileSync(join(nested, 'refs/SKILL.md'), 'bad');
  assert.throws(() => validateSkillDirectory(nested, 'nested'), /nested SKILL\.md/);
  const bad = write(temp, 'bad', 'name: other\ndescription: ok');
  assert.throws(() => validateSkillDirectory(bad, 'bad'), /does not match/);
  const empty = join(temp, 'empty');
  mkdirSync(empty);
  assert.throws(() => validateSkillDirectory(empty, 'empty'), /missing SKILL\.md/);
});

test('compareCodeUnits and extractReadmeIndexedSkills produce deterministic locale-independent order', () => {
  assert.deepEqual(['z', 'ab', 'a-b', 'A', 'a'].sort(compareCodeUnits), ['A', 'a', 'a-b', 'ab', 'z']);
  const md = '[`z-skill`](z-skill/SKILL.md) [`ab`](ab/SKILL.md) [`a-b`](a-b/SKILL.md) [`a`](a/SKILL.md)';
  assert.deepEqual(extractReadmeIndexedSkills(md), ['a', 'a-b', 'ab', 'z-skill']);
});
