import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'playbook-pack-build-'));

function run(argv) {
  const result = spawnSync(process.execPath, argv, {
    stdio: 'inherit',
    env: { ...process.env, PLAYBOOK_BUILD_ROOT: root },
    timeout: 300_000,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

try {
  const buildStatus = run(['scripts/build.mjs']);
  process.exitCode = buildStatus === 0
    ? run(['--test', '--test-isolation=none', 'tests/package/*.test.mjs'])
    : buildStatus;
} finally {
  rmSync(root, { recursive: true, force: true });
}
