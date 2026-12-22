import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { accessSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  extractReadmeExternalSkills,
  getFirstPartySkillNames,
  parseExternalSkillFrontmatter,
  validateLockSchema,
} from '../../scripts/upstream-skills.mjs';
import { assembleReleaseSkills } from '../../scripts/assemble-release-skills.mjs';
import { syncUpstreamSkills } from '../../scripts/sync-upstream-skills.mjs';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

function gitRun(cwd, args, env = {}) {
  return execFileSync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      ...env,
    },
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
}

function createFixtureRepo(t, files) {
  const base = mkdtempSync(join(tmpdir(), 'playbook-upstream-test-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const bare = join(base, 'remote.git');
  const work = join(base, 'work');
  gitRun(base, ['init', '--bare', bare]);
  gitRun(bare, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  gitRun(base, ['init', '-b', 'main', work]);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(work, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  gitRun(work, ['add', '-A']);
  gitRun(work, ['commit', '-m', 'initial']);
  const sha = gitRun(work, ['rev-parse', 'HEAD']);
  gitRun(work, ['push', bare, 'refs/heads/main:refs/heads/main']);
  return { base, bare, work, url: pathToFileURL(bare).href, sha };
}

function commitChanges(repo, files, message) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(repo.work, rel);
    if (content === null) {
      rmSync(full, { force: true });
    } else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
  gitRun(repo.work, ['add', '-A']);
  gitRun(repo.work, ['commit', '-m', message]);
  const sha = gitRun(repo.work, ['rev-parse', 'HEAD']);
  gitRun(repo.work, ['push', repo.bare, 'refs/heads/main:refs/heads/main']);
  return sha;
}

function commitSymlink(repo, linkPath, target, message) {
  const blobSha = execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd: repo.work,
    input: target,
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
  gitRun(repo.work, ['update-index', '--add', '--cacheinfo', `120000,${blobSha},${linkPath}`]);
  const treeSha = gitRun(repo.work, ['write-tree']);
  const parentSha = gitRun(repo.work, ['rev-parse', 'HEAD']);
  const commitSha = gitRun(repo.work, ['commit-tree', treeSha, '-p', parentSha, '-m', message]);
  gitRun(repo.work, ['update-ref', 'refs/heads/main', commitSha]);
  gitRun(repo.work, ['push', repo.bare, 'refs/heads/main:refs/heads/main']);
  return commitSha;
}

test('validateLockSchema enforces schema, uniqueness, safe paths, and first-party isolation', () => {
  const validSha = 'a'.repeat(40);
  const baseLock = {
    version: 1,
    sources: [
      {
        id: 'upstream-one',
        repo: 'owner/repo',
        branch: 'main',
        commit: validSha,
        license: 'LICENSE',
        skills: [{ name: 'ext-skill', path: 'skills/ext-skill' }],
      },
    ],
  };
  assert.deepEqual(validateLockSchema(baseLock, ['ue427']), []);
  assert.ok(validateLockSchema({ ...baseLock, version: 2 }, ['ue427']).length > 0);
  assert.ok(validateLockSchema({
    ...baseLock,
    sources: [{ ...baseLock.sources[0], commit: 'not-a-sha' }],
  }, ['ue427']).length > 0);
  assert.ok(validateLockSchema({
    ...baseLock,
    sources: [{ ...baseLock.sources[0], repo: 'invalid-repo-format' }],
  }, ['ue427']).length > 0);
  assert.ok(validateLockSchema({
    ...baseLock,
    sources: [{ ...baseLock.sources[0], license: '../LICENSE' }],
  }, ['ue427']).length > 0);
  assert.ok(validateLockSchema({
    ...baseLock,
    sources: [{ ...baseLock.sources[0], skills: [{ name: 'ext-skill', path: 'skills/../escape' }] }],
  }, ['ue427']).length > 0);
  assert.ok(validateLockSchema({
    ...baseLock,
    sources: [{ ...baseLock.sources[0], skills: [{ name: 'ue427', path: 'skills/ue427' }] }],
  }, ['ue427']).length > 0);
  assert.ok(validateLockSchema({
    ...baseLock,
    sources: [
      baseLock.sources[0],
      {
        ...baseLock.sources[0],
        id: 'upstream-two',
        skills: [{ name: 'ext-skill', path: 'other/ext-skill' }],
      },
    ],
  }, ['ue427']).length > 0);
});

test('parseExternalSkillFrontmatter accepts single-line, quoted, and YAML block scalars and rejects invalid docs', () => {
  assert.equal(
    parseExternalSkillFrontmatter('---\nname: alpha\ndescription: Simple desc\n---\nBody\n', 'alpha').ok,
    true
  );
  assert.equal(
    parseExternalSkillFrontmatter('---\nname: alpha\ndescription: "Quoted # desc"\n---\nBody\n', 'alpha').description,
    'Quoted # desc'
  );
  const folded = parseExternalSkillFrontmatter(
    '---\nname: alpha\ndescription: >-\n  First line\n  second line\n---\nBody\n',
    'alpha'
  );
  assert.equal(folded.ok, true);
  assert.equal(folded.description, 'First line second line');

  const literal = parseExternalSkillFrontmatter(
    '---\nname: alpha\ndescription: |\n  Line one\n  Line two\n---\nBody\n',
    'alpha'
  );
  assert.equal(literal.ok, true);
  assert.equal(literal.description, 'Line one\nLine two');

  const bomAndPlainMultiline = parseExternalSkillFrontmatter(
    '\uFEFF---\nname: alpha\ndescription:\n  Plain line one\n  plain line two\n---\nBody\n',
    'alpha'
  );
  assert.equal(bomAndPlainMultiline.ok, true);
  assert.equal(bomAndPlainMultiline.description, 'Plain line one plain line two');

  assert.equal(parseExternalSkillFrontmatter('# No frontmatter', 'alpha').ok, false);
  assert.equal(parseExternalSkillFrontmatter('---\nname: alpha\ndescription:\nnext-key: val\n---\nBody', 'alpha').ok, false);
  assert.equal(parseExternalSkillFrontmatter('---\nname: alpha\ndescription:   \n---\nBody', 'alpha').ok, false);
  assert.equal(parseExternalSkillFrontmatter('---\nname: wrong\ndescription: ok\n---\nBody', 'alpha').ok, false);
  assert.equal(parseExternalSkillFrontmatter('---\nname: alpha\nname: alpha\ndescription: ok\n---\nBody', 'alpha').ok, false);
  assert.equal(parseExternalSkillFrontmatter('---\nname: alpha\ndescription: ok\n---\n   \n', 'alpha').ok, false);
});

test('extractReadmeExternalSkills matches skills/upstream-skills.json', () => {
  const readme = readFileSync(join(repoRoot, 'skills/README.md'), 'utf8');
  const lock = JSON.parse(readFileSync(join(repoRoot, 'skills/upstream-skills.json'), 'utf8'));
  const lockNames = lock.sources.flatMap(s => s.skills.map(k => k.name)).sort();
  assert.deepEqual(extractReadmeExternalSkills(readme), lockNames);
});

test('assembleReleaseSkills merges first-party and external skills deterministically and guards output paths', t => {
  const repo = createFixtureRepo(t, {
    LICENSE: 'MIT License\nCopyright (c) 2026 Fixture\n',
    'skills/ext-alpha/SKILL.md': '---\nname: ext-alpha\ndescription: >-\n  Multi-line alpha description\n---\n\n# Alpha\n',
    'skills/ext-alpha/references/note.md': 'reference\n',
  });
  const lockPath = join(repo.base, 'lock.json');
  writeFileSync(lockPath, JSON.stringify({
    version: 1,
    sources: [{
      id: 'fixture',
      repo: 'example/fixture',
      branch: 'main',
      commit: repo.sha,
      license: 'LICENSE',
      skills: [{ name: 'ext-alpha', path: 'skills/ext-alpha' }],
    }],
  }, null, 2));

  const out1 = join(repo.base, 'out1');
  const out2 = join(repo.base, 'out2');
  const sourceUrlMap = new Map([['fixture', repo.url]]);
  const manifest = assembleReleaseSkills({ outputDir: out1, lockPath, sourceUrlMap });
  assembleReleaseSkills({ outputDir: out2, lockPath, sourceUrlMap });

  for (const name of getFirstPartySkillNames()) {
    accessSync(join(out1, 'skills', name, 'SKILL.md'));
  }
  accessSync(join(out1, 'skills', 'ext-alpha', 'SKILL.md'));
  accessSync(join(out1, 'skills', 'ext-alpha', 'references', 'note.md'));
  assert.deepEqual(manifest.firstParty, getFirstPartySkillNames());
  assert.equal(existsSync(join(out1, 'skills', 'catalog.mjs')), false);
  assert.equal(existsSync(join(out1, 'skills', 'upstream-skills.json')), false);

  for (const file of ['manifest.json', 'THIRD-PARTY-LICENSES.txt', 'README.md']) {
    assert.equal(
      readFileSync(join(out1, 'skills', file), 'utf8'),
      readFileSync(join(out2, 'skills', file), 'utf8'),
      `${file} must be deterministic`
    );
  }
  assert.match(readFileSync(join(out1, 'skills', 'THIRD-PARTY-LICENSES.txt'), 'utf8'), /example\/fixture@/);

  // Existing output dir must be rejected.
  assert.throws(() => assembleReleaseSkills({ outputDir: out1, lockPath, sourceUrlMap }), /Refusing to overwrite/);
  // Output dir inside repo must be rejected.
  assert.throws(() => assembleReleaseSkills({ outputDir: join(repoRoot, '.tmp-release-skills-guard'), lockPath, sourceUrlMap }), /outside the repository/);
});

test('assembleReleaseSkills rejects symlinks, nested SKILL.md, bad frontmatter, and missing license', t => {
  const symlinkRepo = createFixtureRepo(t, {
    LICENSE: 'MIT\n',
    'skills/ext-link/SKILL.md': '---\nname: ext-link\ndescription: ok\n---\nbody\n',
  });
  const symlinkSha = commitSymlink(symlinkRepo, 'skills/ext-link/evil', '/etc/passwd', 'add symlink');
  const lockSymlink = join(symlinkRepo.base, 'lock-symlink.json');
  writeFileSync(lockSymlink, JSON.stringify({
    version: 1,
    sources: [{ id: 's', repo: 'a/b', branch: 'main', commit: symlinkSha, license: 'LICENSE', skills: [{ name: 'ext-link', path: 'skills/ext-link' }] }],
  }));
  assert.throws(
    () => assembleReleaseSkills({ outputDir: join(symlinkRepo.base, 'out-sym'), lockPath: lockSymlink, sourceUrlMap: new Map([['s', symlinkRepo.url]]) }),
    /symlink/i
  );

  const nestedRepo = createFixtureRepo(t, {
    LICENSE: 'MIT\n',
    'skills/ext-nested/SKILL.md': '---\nname: ext-nested\ndescription: ok\n---\nbody\n',
    'skills/ext-nested/sub/SKILL.md': '---\nname: nested\ndescription: bad\n---\nbody\n',
  });
  const lockNested = join(nestedRepo.base, 'lock-nested.json');
  writeFileSync(lockNested, JSON.stringify({
    version: 1,
    sources: [{ id: 's', repo: 'a/b', branch: 'main', commit: nestedRepo.sha, license: 'LICENSE', skills: [{ name: 'ext-nested', path: 'skills/ext-nested' }] }],
  }));
  assert.throws(
    () => assembleReleaseSkills({ outputDir: join(nestedRepo.base, 'out-nested'), lockPath: lockNested, sourceUrlMap: new Map([['s', nestedRepo.url]]) }),
    /nested SKILL\.md/i
  );

  const badFmRepo = createFixtureRepo(t, {
    LICENSE: 'MIT\n',
    'skills/ext-bad/SKILL.md': '---\nname: wrong-name\ndescription: ok\n---\nbody\n',
  });
  const lockBad = join(badFmRepo.base, 'lock-bad.json');
  writeFileSync(lockBad, JSON.stringify({
    version: 1,
    sources: [{ id: 's', repo: 'a/b', branch: 'main', commit: badFmRepo.sha, license: 'LICENSE', skills: [{ name: 'ext-bad', path: 'skills/ext-bad' }] }],
  }));
  assert.throws(
    () => assembleReleaseSkills({ outputDir: join(badFmRepo.base, 'out-bad'), lockPath: lockBad, sourceUrlMap: new Map([['s', badFmRepo.url]]) }),
    /does not match expected/i
  );

  const noLicRepo = createFixtureRepo(t, {
    'skills/ext-nolic/SKILL.md': '---\nname: ext-nolic\ndescription: ok\n---\nbody\n',
  });
  const lockNoLic = join(noLicRepo.base, 'lock-nolic.json');
  writeFileSync(lockNoLic, JSON.stringify({
    version: 1,
    sources: [{ id: 's', repo: 'a/b', branch: 'main', commit: noLicRepo.sha, license: 'LICENSE', skills: [{ name: 'ext-nolic', path: 'skills/ext-nolic' }] }],
  }));
  assert.throws(
    () => assembleReleaseSkills({ outputDir: join(noLicRepo.base, 'out-nolic'), lockPath: lockNoLic, sourceUrlMap: new Map([['s', noLicRepo.url]]) }),
    /license/i
  );
});

test('syncUpstreamSkills ignores untracked commits, updates on tracked changes, and fails closed on deletion or invalid skill', t => {
  const repo = createFixtureRepo(t, {
    LICENSE: 'MIT License\n',
    'README.md': 'root readme\n',
    'skills/ext-sync/SKILL.md': '---\nname: ext-sync\ndescription: v1\n---\nbody v1\n',
  });
  const lockPath = join(repo.base, 'lock.json');
  const reportJson = join(repo.base, 'report.json');
  const reportMd = join(repo.base, 'report.md');
  const sourceUrlMap = new Map([['fixture', repo.url]]);

  writeFileSync(lockPath, JSON.stringify({
    version: 1,
    sources: [{
      id: 'fixture',
      repo: 'example/fixture',
      branch: 'main',
      commit: repo.sha,
      license: 'LICENSE',
      skills: [{ name: 'ext-sync', path: 'skills/ext-sync' }],
    }],
  }, null, 2) + '\n');

  // 1. Unchanged
  const r1 = syncUpstreamSkills({ lockPath, write: true, sourceUrlMap });
  assert.equal(r1.updated, false);
  assert.equal(r1.sources[0].status, 'unchanged');

  // 2. Commit touching only untracked README.md must NOT bump lockfile.
  commitChanges(repo, { 'README.md': 'root readme updated\n' }, 'unrelated change');
  const r2 = syncUpstreamSkills({ lockPath, write: true, sourceUrlMap });
  assert.equal(r2.updated, false);
  assert.equal(r2.sources[0].status, 'no_tracked_changes');
  assert.equal(JSON.parse(readFileSync(lockPath, 'utf8')).sources[0].commit, repo.sha);

  // 3. Commit touching tracked skill (with fenced code block) and LICENSE updates lockfile and produces compare report.
  const v2Sha = commitChanges(repo, {
    LICENSE: 'MIT License\nCopyright (c) 2026 Fixture\n',
    'skills/ext-sync/SKILL.md': '---\nname: ext-sync\ndescription: v2\n---\nbody v2\n\n```js\nconsole.log(1)\n```\n',
  }, 'update ext-sync and license');
  const r3 = syncUpstreamSkills({ lockPath, write: true, reportJson, reportMd, sourceUrlMap });
  assert.equal(r3.updated, true);
  assert.equal(r3.sources[0].status, 'updated');
  assert.deepEqual(r3.sources[0].changedSkills, ['ext-sync']);
  assert.equal(r3.sources[0].changedLicense, true);
  assert.equal(JSON.parse(readFileSync(lockPath, 'utf8')).sources[0].commit, v2Sha);
  const md = readFileSync(reportMd, 'utf8');
  assert.match(md, /https:\/\/github\.com\/example\/fixture\/compare\//);
  assert.match(md, /`ext-sync`, `LICENSE`/);
  assert.match(md, /````diff\n[\s\S]*?\+body v2[\s\S]*?\n````/);
  assert.equal(JSON.parse(readFileSync(reportJson, 'utf8')).updatedCount, 1);

  // 4. Invalid frontmatter at upstream HEAD fails closed and preserves lockfile.
  commitChanges(repo, { 'skills/ext-sync/SKILL.md': 'broken without frontmatter\n' }, 'break skill');
  assert.throws(() => syncUpstreamSkills({ lockPath, write: true, sourceUrlMap }), /frontmatter/i);
  assert.equal(JSON.parse(readFileSync(lockPath, 'utf8')).sources[0].commit, v2Sha);

  // 5. Deleting tracked skill path fails closed and preserves lockfile.
  commitChanges(repo, { 'skills/ext-sync/SKILL.md': null }, 'delete skill');
  assert.throws(() => syncUpstreamSkills({ lockPath, write: true, sourceUrlMap }), /removed or renamed/i);
  assert.equal(JSON.parse(readFileSync(lockPath, 'utf8')).sources[0].commit, v2Sha);
});
