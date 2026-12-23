import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareSemver, evaluateReleaseVersion, parseStrictSemver } from '../../scripts/check-release-version.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const cliPath = join(root, 'scripts', 'check-release-version.mjs');

function writeFiles(baseDir, files) {
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(baseDir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

function makeReleaseTree(baseDir, version, overrides = {}) {
  const files = {
    'README.md': '# Altair Mode Release\n',
    '.agents/plugins/marketplace.json': '{"name":"altair-mode"}\n',
    'plugins/altair-mode/plugin.json': JSON.stringify({ name: 'altair-mode', version }, null, 2) + '\n',
    'plugins/altair-mode/mcp.json': '{"mcpServers":{"ue427":{}}}\n',
    'plugins/altair-mode/skills/altair-mode/SKILL.md': '# altair-mode\n',
    'plugins/altair-mode/tools/ue427/bin/server.mjs': "#!/usr/bin/env node\nimport './service.mjs'\n",
    'plugins/altair-mode/tools/ue427/bin/service.mjs': '// bundle v1\n',
    ...overrides,
  };
  writeFiles(baseDir, files);
}

function withTempDirs(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'altair-mode-release-ver-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runCli(args) {
  return spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8' });
}

test('strict semver parsing and numeric ordering', () => {
  assert.deepEqual(parseStrictSemver('1.0.0'), [1, 0, 0]);
  assert.deepEqual(parseStrictSemver('1.10.2'), [1, 10, 2]);
  assert.equal(parseStrictSemver('1.0.0-alpha.1'), null);
  assert.equal(parseStrictSemver('01.0.0'), null);
  assert.equal(parseStrictSemver('1.0'), null);
  assert.equal(parseStrictSemver('9007199254740992.1.0'), null);
  assert.throws(() => compareSemver('9007199254740992.1.0', '9007199254740993.0.0'), /strict X\.Y\.Z/);
  assert.equal(compareSemver('1.10.0', '1.2.0'), 1);
  assert.equal(compareSemver('1.2.0', '1.10.0'), -1);
  assert.equal(compareSemver('1.0.9', '1.1.0'), -1);
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0);
});

test('first release publishes cleanly, corrupted non-empty release rejects fail-closed, and explicit migration requires matching legacy source', () => {
  withTempDirs(tmp => {
    const built = join(tmp, 'built');
    makeReleaseTree(built, '1.0.0');

    const missing = evaluateReleaseVersion({ builtDir: built, releaseDir: join(tmp, 'does-not-exist') });
    assert.equal(missing.ok, true);
    assert.equal(missing.decision, 'publish');
    assert.equal(missing.reason, 'first_release');
    assert.equal(missing.releaseVersion, null);

    const omitted = evaluateReleaseVersion({ builtDir: built });
    assert.equal(omitted.decision, 'publish');
    assert.equal(omitted.reason, 'first_release');

    const empty = join(tmp, 'empty');
    mkdirSync(empty);
    assert.equal(evaluateReleaseVersion({ builtDir: built, releaseDir: empty }).decision, 'publish');

    // Non-empty corrupted release tree without plugin manifest must reject fail-closed.
    const corrupted = join(tmp, 'corrupted');
    writeFiles(corrupted, { 'README.md': '# Broken release tree\n' });
    const badCli = runCli(['--built-dir', built, '--release-dir', corrupted, '--json']);
    assert.equal(badCli.status, 1);
    const badParsed = JSON.parse(badCli.stdout);
    assert.equal(badParsed.ok, false);
    assert.equal(badParsed.decision, 'reject_invalid_release');
    assert.equal(badParsed.reason, 'missing_release_manifest');
    assert.match(badCli.stderr, /--allow-migration-from/);

    // Legacy layouts reject unless --allow-migration-from is explicitly passed and matches disk.
    const legacy = join(tmp, 'legacy-flat');
    writeFiles(legacy, {
      'package.json': '{"name":"playbook-ue427-mcp","version":"0.12.4"}\n',
      'skills/ue427/SKILL.md': '# legacy\n',
    });
    assert.equal(runCli(['--built-dir', built, '--release-dir', legacy, '--json']).status, 1);
    const cli = runCli(['--built-dir', built, '--release-dir', legacy, '--allow-migration-from', 'legacy-flat', '--json']);
    assert.equal(cli.status, 0, cli.stderr);
    const parsed = JSON.parse(cli.stdout);
    assert.equal(parsed.decision, 'publish');
    assert.equal(parsed.reason, 'explicit_migration');

    const legacyPlugin = join(tmp, 'legacy-plugin-name');
    writeFiles(legacyPlugin, {
      'plugins/agent-playbook/plugin.json': '{"name":"agent-playbook","version":"1.0.1"}\n',
    });
    assert.equal(runCli(['--built-dir', built, '--release-dir', legacyPlugin, '--json']).status, 1);
    assert.equal(runCli(['--built-dir', built, '--release-dir', corrupted, '--allow-migration-from', 'agent-playbook', '--json']).status, 1);
    const cli2 = runCli(['--built-dir', built, '--release-dir', legacyPlugin, '--allow-migration-from', 'agent-playbook', '--json']);
    assert.equal(cli2.status, 0, cli2.stderr);
    assert.equal(JSON.parse(cli2.stdout).decision, 'publish');
    assert.equal(JSON.parse(cli2.stdout).reason, 'explicit_migration');

    // Corrupt, mismatched, or invalid legacy manifests must fail closed even with --allow-migration-from.
    for (const [label, files, flag] of [
      ['corrupt-plugin-json', { 'plugins/agent-playbook/plugin.json': 'broken' }, 'agent-playbook'],
      ['mismatched-plugin-name', { 'plugins/agent-playbook/plugin.json': '{"name":"other","version":"1.0.0"}\n' }, 'agent-playbook'],
      ['invalid-plugin-version', { 'plugins/agent-playbook/plugin.json': '{"name":"agent-playbook","version":"1.0.0-rc.1"}\n' }, 'agent-playbook'],
      ['corrupt-flat-pkg', { 'package.json': '{not-json', 'skills/ue427/SKILL.md': '# legacy\n' }, 'legacy-flat'],
      ['unrelated-flat-pkg', { 'package.json': '{"name":"unrelated","version":"0.1.0"}\n', 'skills/ue427/SKILL.md': '# legacy\n' }, 'legacy-flat'],
      ['invalid-flat-ver', { 'package.json': '{"name":"playbook-ue427-mcp","version":"oops"}\n', 'skills/ue427/SKILL.md': '# legacy\n' }, 'legacy-flat'],
      ['skills-is-file', { 'package.json': '{"name":"playbook-ue427-mcp","version":"0.1.0"}\n', 'skills': 'not-a-dir' }, 'legacy-flat'],
    ]) {
      const badDir = join(tmp, label);
      writeFiles(badDir, files);
      const badRes = runCli(['--built-dir', built, '--release-dir', badDir, '--allow-migration-from', flag, '--json']);
      assert.equal(badRes.status, 1, `${label} must fail closed`);
      assert.equal(JSON.parse(badRes.stdout).reason, 'missing_release_manifest', label);
    }
  });
});

test('same version with identical tree skips even when release contains .git and .gitattributes', () => {
  withTempDirs(tmp => {
    const built = join(tmp, 'built');
    const release = join(tmp, 'release');
    makeReleaseTree(built, '1.0.0');
    makeReleaseTree(release, '1.0.0', {
      '.gitattributes': '* text=auto eol=lf\n',
      '.git': 'gitdir: /tmp/mock-worktree\n',
    });
    const cli = runCli(['--built-dir', built, '--release-dir', release, '--json']);
    assert.equal(cli.status, 0, cli.stderr);
    const parsed = JSON.parse(cli.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.decision, 'skip');
    assert.equal(parsed.reason, 'unchanged');
    assert.equal(parsed.builtDigest, parsed.releaseDigest);
  });
});

test('same version with any content drift or extra file rejects fail-closed', () => {
  const driftCases = [
    ['skill edit', 'plugins/altair-mode/skills/altair-mode/SKILL.md', '# altair-mode v2\n'],
    ['mcp bundle edit', 'plugins/altair-mode/tools/ue427/bin/service.mjs', '// bundle v2\n'],
    ['README edit', 'README.md', '# Altair Mode Release v2\n'],
    ['marketplace edit', '.agents/plugins/marketplace.json', '{"name":"altair-mode","extra":true}\n'],
  ];

  for (const [label, relPath, content] of driftCases) {
    withTempDirs(tmp => {
      const built = join(tmp, 'built');
      const release = join(tmp, 'release');
      makeReleaseTree(built, '1.0.0', { [relPath]: content });
      makeReleaseTree(release, '1.0.0');
      const cli = runCli(['--built-dir', built, '--release-dir', release, '--json']);
      assert.equal(cli.status, 1, `${label}: expected exit 1`);
      const parsed = JSON.parse(cli.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.decision, 'reject_same_version_drift');
      assert.deepEqual(parsed.changedFiles, [relPath]);
      assert.match(cli.stderr, /config\/plugin\/plugin\.json/);
    });
  }

  withTempDirs(tmp => {
    const built = join(tmp, 'built');
    const release = join(tmp, 'release');
    makeReleaseTree(built, '1.0.0');
    makeReleaseTree(release, '1.0.0', { 'plugins/altair-mode/extra-stray.txt': 'stray\n' });
    const result = evaluateReleaseVersion({ builtDir: built, releaseDir: release });
    assert.equal(result.ok, false);
    assert.equal(result.decision, 'reject_same_version_drift');
    assert.deepEqual(result.changedFiles, ['plugins/altair-mode/extra-stray.txt']);
  });
});

test('version downgrade rejects fail-closed and version bump publishes', () => {
  for (const [builtVer, releaseVer] of [['1.0.0', '1.0.1'], ['1.2.0', '1.10.0']]) {
    withTempDirs(tmp => {
      const built = join(tmp, 'built');
      const release = join(tmp, 'release');
      makeReleaseTree(built, builtVer);
      makeReleaseTree(release, releaseVer);
      const cli = runCli(['--built-dir', built, '--release-dir', release, '--json']);
      assert.equal(cli.status, 1);
      assert.equal(JSON.parse(cli.stdout).decision, 'reject_downgrade');
    });
  }

  for (const [builtVer, releaseVer] of [['1.0.1', '1.0.0'], ['1.1.0', '1.0.9'], ['1.10.0', '1.2.0']]) {
    withTempDirs(tmp => {
      const built = join(tmp, 'built');
      const release = join(tmp, 'release');
      makeReleaseTree(built, builtVer, { 'plugins/altair-mode/tools/ue427/bin/service.mjs': '// changed\n' });
      makeReleaseTree(release, releaseVer);
      const cli = runCli(['--built-dir', built, '--release-dir', release, '--json']);
      assert.equal(cli.status, 0, cli.stderr);
      const parsed = JSON.parse(cli.stdout);
      assert.equal(parsed.ok, true);
      assert.equal(parsed.decision, 'publish');
      assert.equal(parsed.reason, 'version_bump');
    });
  }
});

test('invalid semver in built or release manifest fails closed', () => {
  for (const badVersion of ['1.0.0-alpha.1', '01.0.0']) {
    withTempDirs(tmp => {
      const built = join(tmp, 'built');
      const release = join(tmp, 'release');
      makeReleaseTree(built, badVersion);
      makeReleaseTree(release, '1.0.0');
      assert.throws(() => evaluateReleaseVersion({ builtDir: built, releaseDir: release }), /strict X\.Y\.Z/);
      assert.equal(runCli(['--built-dir', built, '--release-dir', release]).status, 1);
    });

    withTempDirs(tmp => {
      const built = join(tmp, 'built');
      const release = join(tmp, 'release');
      makeReleaseTree(built, '1.0.0');
      makeReleaseTree(release, badVersion);
      const cli = runCli(['--built-dir', built, '--release-dir', release, '--json']);
      assert.equal(cli.status, 1);
      assert.equal(JSON.parse(cli.stdout).decision, 'reject_invalid_release');
    });
  }

  // Normal release manifest with wrong plugin name must reject fail-closed even at a lower version.
  withTempDirs(tmp => {
    const built = join(tmp, 'built');
    const release = join(tmp, 'release');
    makeReleaseTree(built, '1.1.0');
    makeReleaseTree(release, '1.0.0', {
      'plugins/altair-mode/plugin.json': JSON.stringify({ name: 'wrong-plugin', version: '1.0.0' }, null, 2) + '\n',
    });
    const cli = runCli(['--built-dir', built, '--release-dir', release, '--json']);
    assert.equal(cli.status, 1);
    assert.equal(JSON.parse(cli.stdout).decision, 'reject_invalid_release');
  });
});

test('CI workflow uses single-pass tar artifact and manual version gate without legacy references', () => {
  const workflow = readFileSync(join(root, '.github', 'workflows', 'check.yml'), 'utf8');
  for (const required of [
    'check-repo:',
    'check-ue427:',
    'build-and-smoke:',
    'verify-release-windows:',
    'cygpath -u "$RUNNER_TEMP"',
    'tar --version',
    'ALTAIR_RELEASE_ROOT',
    'pull_request',
    'release:',
    'scripts/check-release-version.mjs',
    'altair-mode-release.tar',
    'altair-mode-release.tar.sha256',
    'sha256sum -c',
    'verify-mcp-release.mjs',
    'refs/heads/main',
    'release-altair-mode',
    '100755',
    'OUT="$WORK/release-tree"',
  ]) {
    assert.ok(workflow.includes(required), `check.yml missing required token: ${required}`);
  }
  assert.ok(!workflow.includes('OUT=$(mktemp -d)'), 'check.yml must pass a fresh non-existent subdirectory to build:plugin');
  for (const forbidden of [
    'npx',
    'assemble-release-skills',
    'resolve-release-version',
    'test-runtime.mjs',
    'release_version',
  ]) {
    assert.ok(!workflow.includes(forbidden), `check.yml must not reference legacy token: ${forbidden}`);
  }
});
