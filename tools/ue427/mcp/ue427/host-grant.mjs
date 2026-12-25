import { isEpoch, isSha, isUuid, normalizeImports } from '../../src/ops/ops-contract.mjs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { localPath, resolveLocal } from './files.mjs';

export async function writeGrant(base, grant, signal, kind = 'query') {
  if (!['query', 'action', 'ops'].includes(kind)) throw new TypeError('Unknown host grant kind');
  if (kind === 'ops') {
    const { project, session, requestId, transactionId, epoch, expectedRuntimeManifestSha256, candidateManifestSha256, approvedImports } = grant;
    if (typeof session !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(session) || !isUuid(requestId) || !isUuid(transactionId) || !isEpoch(epoch) || !isSha(candidateManifestSha256) ||
        !(expectedRuntimeManifestSha256 === '' || isSha(expectedRuntimeManifestSha256))) throw new TypeError('Invalid Ops grant');
    resolveLocal(project);
    grant = { project, session, requestId, transactionId, epoch, expectedRuntimeManifestSha256, candidateManifestSha256,
      approvedImports: normalizeImports(approvedImports) };
  }
  const action = kind === 'action';
  const version = kind === 'ops' ? 'ue427-ops-reload-v1' : action ? 'ue427-action-approval-v1' : 'ue427-host-approval-v1';
  signal?.throwIfAborted();
  const dir = await localPath(join(resolveLocal(base), 'UE427EditorBridge', kind === 'ops' ? 'OpsApprovals' : action ? 'ActionApprovals' : 'QueryApprovals', grant.session), undefined, { allowMissing: true });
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
