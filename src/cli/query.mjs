import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { createQueryArtifactResolver } from '../reading/query-artifacts.mjs';
import { queryDiagnostic } from '../reading/query-contract.mjs';
import { localPath, readBytes, utf8 } from './files.mjs';
import { parseObject } from './args.mjs';

export function queryResolver(options, session) {
  if (!options.manifest) return createQueryArtifactResolver();
  return async (plan, { signal }) => {
    const manifestPath = resolve(options.manifest);
    let entry;
    const resolver = createQueryArtifactResolver({ manifestPath, async readText(file, { maxInputBytes }) {
      const text = utf8(await readBytes(await localPath(file), maxInputBytes, signal));
      const manifest = parseObject(text);
      entry = manifest.entries?.find(item => item.recipeId === plan.recipeId && item.queryHash === plan.queryHash);
      return text;
    } });
    try {
      const artifact = await resolver(plan, { signal });
      if (entry.session !== session || !/^4\.27\.\d+[^|]*\|.+$/.test(entry.engine)) throw new Error('Query session or engine mismatch');
      if (!Number.isInteger(entry.maxOutputBytes) || entry.maxOutputBytes < 1024 || entry.maxOutputBytes > 16777216 ||
          !(typeof entry.maxDurationMs === 'number' && entry.maxDurationMs >= 1 && entry.maxDurationMs <= 30000) ||
          !Array.isArray(entry.approvedImports) || !entry.approvedImports.every(name => typeof name === 'string' && name)) {
        throw new Error('Invalid query budget or imports');
      }
      const root = await localPath(options['artifact-root'] ?? dirname(manifestPath));
      const image = await readBytes(await localPath(artifact.path, root), 128 * 1024 * 1024, signal);
      if (!image.length || createHash('sha256').update(image).digest('hex') !== artifact.sha256) throw new Error('Query artifact hash mismatch');
      return artifact;
    } catch (error) {
      signal.throwIfAborted();
      if (error.diagnostic) throw error;
      const code = error.code === 'ENOENT' ? 'query_artifact_unavailable' : 'query_artifact_mismatch';
      throw Object.assign(error, { code, diagnostic: queryDiagnostic('load', code, error.message, { queryHash: plan.queryHash, recipeId: plan.recipeId }) });
    }
  };
}
