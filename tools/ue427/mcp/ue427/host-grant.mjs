import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { localPath, resolveLocal } from './files.mjs';

export async function writeGrant(base, grant, signal, kind = 'query') {
  const action = kind === 'action';
  const version = action ? 'ue427-action-approval-v1' : 'ue427-host-approval-v1';
  signal.throwIfAborted();
  const dir = join(resolveLocal(base), 'UE427EditorBridge', action ? 'ActionApprovals' : 'QueryApprovals', grant.session);
  await localPath(dir, undefined, { allowMissing: true });
  await mkdir(dir, { recursive: true });
  await localPath(dir);
  const file = join(dir, grant.requestId + '.json');
  await writeFile(file, JSON.stringify({ ...grant, version, expires: Math.floor(Date.now() / 1000) + 30 }), { flag: 'wx', mode: 0o600 });
  return async () => {
    // A cleanup error must never cause an already published request to be replayed.
    try { await unlink(await localPath(file, dir)); }
    catch (error) { if (error.code !== 'ENOENT') console.error('Expired host approval could not be removed:', error.code); }
  };
}
