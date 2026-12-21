import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { isStrictAbsolute, localPath, projectPath, readBytes, resolveLocal, utf8 } from './files.mjs';
import { sessionQueryRoot } from './query.mjs';
import { editorRequest } from '../../src/client.js';
import { createRequest } from '../../src/request.mjs';
import { QUERY_BRIDGE_BUILD, QUERY_POLICY, QUERY_VERSION, recipeQueryPlan } from '../../src/reading/query-contract.mjs';
import { APPROVED_UE_POLICY } from '../../src/query/policy.mjs';
import { recipes } from '../../src/reading/registry.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const imageLimit = 128 * 1024 * 1024;
const manifestLimit = 1024 * 1024;

function checkCandidate(candidate) {
  const { version, status, recipeId, queryHash, sha256, bridge, policy, toolchain, imports } = candidate;
  const custom = recipeId === 'cpp.query';
  if (version !== QUERY_VERSION || status !== 'compiled' || bridge !== QUERY_BRIDGE_BUILD ||
      !hash(queryHash) || !hash(sha256) || !hash(candidate.sourceSha256) ||
      policy !== (custom ? APPROVED_UE_POLICY.id : QUERY_POLICY) ||
      (!custom && (recipes[recipeId]?.executor !== 'cpp_module' || recipeQueryPlan(recipeId).queryHash !== queryHash)) ||
      candidate.machine !== 'x64' || candidate.entry !== 'UE427QueryRun' || candidate.delayImports !== false ||
      typeof toolchain !== 'string' || !toolchain.trim() || toolchain.length > 4096 ||
      !Array.isArray(imports) || !imports.length || imports.length > 4096 ||
      !imports.every(name => typeof name === 'string' && /^[\w.-]{1,255}\.dll$/i.test(name))) {
    throw new TypeError('Expected verified build evidence from prepare:query');
  }
}

// Planning is read-only apart from a status handshake. Keep the exact image
// bytes in memory until the host has made its decision.
export async function planCandidate({ project, session, candidate, replace = false, plan, signal }, request = editorRequest) {
  project = await projectPath(project);
  const root = sessionQueryRoot(project, session);
  if (!root) throw new TypeError('Specify the active Editor session GUID');
  const evidence = JSON.parse(utf8(await readBytes(await localPath(resolve(candidate)), manifestLimit)));
  checkCandidate(evidence);
  if (plan && (plan.recipeId !== evidence.recipeId || plan.queryHash !== evidence.queryHash)) throw new Error('Candidate does not match requested query');
  if (typeof evidence.path !== 'string' || !evidence.path.toLowerCase().endsWith('.dll')) throw new TypeError('Expected candidate DLL');
  const { recipeId, queryHash, bridge, sha256, toolchain, policy, imports, engineBuildId } = evidence;
  const sourcePath = await localPath(evidence.path);
  const image = await readBytes(sourcePath, imageLimit, signal);
  if (!image.length || digest(image) !== sha256) throw new Error('Candidate DLL digest mismatch');
  const { report } = await request(createRequest({ operation: 'status', project, session }), { signal });
  const trust = report.query_trust;
  if (report.status !== 'ready' || report.session !== session || report.build_id !== bridge ||
      !report.capabilities?.includes('cpp_query_v1') || trust?.version !== 'ue427-session-query-v2' ||
      !engineBuildId || trust.engineBuildId !== engineBuildId || !isStrictAbsolute(trust.root) || relative(resolveLocal(trust.root), root) ||
      !/^4\.27\.\d+[^|]*\|.+$/.test(trust.engine) || !trust.engine.startsWith(evidence.engineVersion + '-')) {
    throw Object.assign(new Error('Session query trust unavailable or runtime mismatch. Verify the loaded bridge and engine before staging.'), { code: 'runtime_mismatch' });
  }
  await localPath(root, undefined, { allowMissing: true });
  const path = join(root, sha256 + '.dll');
  const manifest = join(root, queryHash + '.json');
  const entry = { recipeId, queryHash, bridge, session, engine: trust.engine, toolchain, policy, path, sha256,
    approvedImports: imports, maxOutputBytes: 4194304, maxDurationMs: 1000 };
  const data = JSON.stringify({ schema: 'ue427-query-artifacts-v1', project, engineBuildId, entries: [entry] }, null, 2) + '\n';
  const pin = digest(data);
  const current = async () => readBytes(await localPath(manifest, undefined, { allowMissing: true }), manifestLimit, signal)
    .catch(error => { if (error.code !== 'ENOENT') throw error; });
  const previous = await current();
  if (previous && digest(previous) !== pin && !replace) throw new Error('A different session candidate exists. Use --replace to invalidate its current approval and stage the new candidate.');
  async function publish() {
    signal?.throwIfAborted();
    await localPath(root, undefined, { allowMissing: true });
    await mkdir(root, { recursive: true });
    await localPath(root);
    const existing = await current();
    if ((existing && digest(existing)) !== (previous && digest(previous))) throw new Error('Session manifest changed during approval');
    try { await writeFile(path, image, { flag: 'wx' }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (digest(await readBytes(await localPath(path, root), imageLimit)) !== sha256) throw new Error('Staged DLL digest mismatch');
    if (!previous) await writeFile(manifest, data, { flag: 'wx' });
    else if (digest(previous) !== pin) {
      const temp = join(root, randomUUID() + '.tmp');
      await writeFile(temp, data, { flag: 'wx' });
      try { await rename(temp, manifest); }
      catch (error) { await unlink(temp); throw error; }
    }
  }
  return { publish, entry, manifest, manifestSha256: pin, engineBuildId, sourcePath, alreadyStaged: Boolean(previous && digest(previous) === pin), sourceSha256: evidence.sourceSha256,
    approvalObservedAtHandshake: trust.pins?.[queryHash] === pin };
}

export async function stageQuery(args, request) {
  const { publish, ...offer } = await planCandidate(args, request);
  await publish();
  return { status: 'staged', ...offer, loaded: false, nextAction: 'Use ue427_read. The MCP host requests consent on first use.' };
}
