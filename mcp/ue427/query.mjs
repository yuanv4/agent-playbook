import { createHash } from 'node:crypto';
import { dirname, join, relative, resolve } from 'node:path';
import { createQueryArtifactResolver } from '../../src/reading/query-artifacts.mjs';
import { queryDiagnostic } from '../../src/reading/query-contract.mjs';
import { localPath, readBytes, resolveLocal, utf8 } from './files.mjs';

export function parseManifest(text) {
  const manifest = JSON.parse(text, (_, value) => {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new TypeError('Expected finite JSON numbers');
    return value;
  });
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new TypeError('Expected a query manifest object');
  // Reject ambiguous manifest keys before relying on the parser’s last value for each key.
  const stack = [];
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}[\]]/g)) {
    if (token === '{' || token === '[') {
      if (stack.length >= 32) throw new RangeError('Query manifest exceeds 32 levels');
      stack.push(new Set());
    } else if (token === '}' || token === ']') stack.pop();
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1));
      const keys = stack.at(-1);
      if (keys.has(key)) throw new TypeError('Duplicate manifest field: ' + key);
      keys.add(key);
    }
  }
  return manifest;
}

export function sessionQueryRoot(project, session) {
  return sessionModuleRoot(project, session, 'Queries');
}

export function sessionModuleRoot(project, session, folder) {
  if (!project || typeof session !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(session)) return;
  return join(dirname(resolveLocal(project)), 'Saved', 'UE427EditorBridge', folder, session);
}

export function queryResolver(options, session, project, onSession) {
  const sessionRoot = !options.manifest && sessionQueryRoot(project, session);
  if (!options.manifest && !sessionRoot) return createQueryArtifactResolver();
  return async (plan, { signal }) => {
    let entry, manifestSha256, engineBuildId;
    try {
      if (sessionRoot && !/^[a-f0-9]{64}$/.test(plan.queryHash)) throw new Error('Invalid session query hash');
      const manifestPath = sessionRoot ? join(sessionRoot, plan.queryHash + '.json')
        : options.root ? resolve(options.root, options.manifest) : resolveLocal(options.manifest);
      const resolver = createQueryArtifactResolver({ manifestPath, async readText(file, { maxInputBytes }) {
        const bytes = await readBytes(await localPath(file), maxInputBytes, signal);
        const text = utf8(bytes);
        const manifest = parseManifest(text);
        manifestSha256 = createHash('sha256').update(bytes).digest('hex');
        engineBuildId = manifest.engineBuildId;
        if (sessionRoot && (manifest.entries?.length !== 1 || relative(resolveLocal(manifest.project), resolveLocal(project)))) {
          throw new Error('Session query manifest project or entry mismatch');
        }
        entry = manifest.entries?.find(item => item.recipeId === plan.recipeId && item.queryHash === plan.queryHash);
        return text;
      } });
      const artifact = await resolver(plan, { signal });
      if (sessionRoot && relative(join(sessionRoot, artifact.sha256 + '.dll'), artifact.path)) throw new Error('Unexpected session DLL path');
      if (entry.session !== session || !/^4\.27\.\d+[^|]*\|.+$/.test(entry.engine)) throw new Error('Query session or engine mismatch');
      if (!Number.isInteger(entry.maxOutputBytes) || entry.maxOutputBytes < 1024 || entry.maxOutputBytes > 16777216 ||
          !(typeof entry.maxDurationMs === 'number' && entry.maxDurationMs >= 1 && entry.maxDurationMs <= 30000) ||
          !Array.isArray(entry.approvedImports) || !entry.approvedImports.every(name => typeof name === 'string' && name)) {
        throw new Error('Invalid query budget or imports');
      }
      const root = await localPath(options.artifactRoot
        ? (options.root ? resolve(options.root, options.artifactRoot) : resolveLocal(options.artifactRoot))
        : dirname(manifestPath));
      const image = await readBytes(await localPath(artifact.path, root), 128 * 1024 * 1024, signal);
      if (!image.length || createHash('sha256').update(image).digest('hex') !== artifact.sha256) throw new Error('Query artifact hash mismatch');
      if (sessionRoot) onSession?.({ entry, manifestSha256, engineBuildId, manifest: manifestPath });
      return artifact;
    } catch (error) {
      signal?.throwIfAborted();
      if (error.diagnostic) throw error;
      const code = error.code === 'ENOENT' ? 'query_artifact_unavailable' : 'query_artifact_mismatch';
      throw Object.assign(error, { code, diagnostic: queryDiagnostic('load', code, error.message, { queryHash: plan.queryHash, recipeId: plan.recipeId }) });
    }
  };
}
