import { randomUUID } from 'node:crypto';
import { mkdir, rmdir } from 'node:fs/promises';
import { join } from 'node:path';

const guidance = 'Check the owner, build processes and Live Coding receipt before manually clearing a stale lock. Do not retry automatically.';

// A sibling of the canonical project is shared even when hosts use different temp directories.
export async function withBuildLock(project, run) {
  const lockPath = `${project}.ue427-build.lock`;
  try {
    await mkdir(lockPath, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return { action: 'compile', ok: false, stage: 'preflight', errorCode: 'build_in_progress', lockPath,
      message: `Project build lock exists at ${lockPath}. ${guidance}` };
  }

  const owner = join(lockPath, `pid-${process.pid}-${randomUUID()}`);
  await mkdir(owner);
  const lock = { owner, pending: false };
  let result, failure;
  try {
    result = await run(lock);
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error));
  }

  let warning;
  if (lock.pending) {
    warning = 'Build completion is unknown.';
  } else {
    try {
      // A replacement lock lacks our private marker. Never remove a non-empty lock.
      await rmdir(owner);
      await rmdir(lockPath);
    } catch (error) {
      warning = `Could not release the original build lock (${error.code}).`;
    }
  }
  if (warning) {
    const lockWarning = `${warning} Inspect ${lockPath}. ${guidance}`;
    const details = { lockRetained: true, buildPending: lock.pending, lockPath, lockWarning };
    if (failure) throw Object.assign(new Error(`${failure.message} ${lockWarning}`, { cause: failure }),
      failure, { name: failure.name, code: failure.code }, details);
    return { ...result, ...details };
  }
  if (failure) throw failure;
  return result;
}
