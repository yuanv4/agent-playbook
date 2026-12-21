import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function runNode(args, { cwd, env, input, timeout = 10_000 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ue427-test-child-'));
  const stdoutPath = join(root, 'stdout');
  const stderrPath = join(root, 'stderr');
  let stdin; let stdout; let stderr;
  try {
    if (input !== undefined) {
      const stdinPath = join(root, 'stdin');
      writeFileSync(stdinPath, input, { flag: 'wx' });
      stdin = openSync(stdinPath, 'r');
    }
    stdout = openSync(stdoutPath, 'wx');
    stderr = openSync(stderrPath, 'wx');
    const child = spawnSync(process.execPath, args, { cwd, env, timeout, stdio: [stdin ?? 'ignore', stdout, stderr] });
    if (child.error) throw child.error;
    return { status: child.status, signal: child.signal, stdout: readFileSync(stdoutPath, 'utf8'), stderr: readFileSync(stderrPath, 'utf8') };
  } finally {
    if (stdin !== undefined) closeSync(stdin);
    if (stdout !== undefined) closeSync(stdout);
    if (stderr !== undefined) closeSync(stderr);
    rmSync(root, { recursive: true, force: true });
  }
}
