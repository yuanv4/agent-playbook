import path from 'node:path';
import { queryArtifact, queryDiagnostic } from './query-contract.mjs';

export function createQueryArtifactResolver({ manifestPath, readText } = {}) {
  return async function resolveQueryArtifact(plan, { signal } = {}) {
    signal?.throwIfAborted();
    if (!manifestPath || typeof readText !== 'function') {
      throw Object.assign(new Error('No approved query artifact manifest is configured. Generate and validate the query module, then provision its manifest through the separate authorized deployment workflow.'), { code: 'query_artifact_unavailable', diagnostic: queryDiagnostic('load', 'query_artifact_unavailable', 'An approved compiled artifact is required. No query was compiled, deployed, or acquired.', { queryHash: plan.queryHash, recipeId: plan.recipeId }) });
    }
    if (!path.isAbsolute(manifestPath)) throw new TypeError('Query artifact manifest path must be absolute');
    const text = await readText(manifestPath, { signal, maxInputBytes: 1024 * 1024 });
    signal?.throwIfAborted();
    if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > 1024 * 1024) throw new RangeError('Query manifest exceeds input budget');
    const manifest = JSON.parse(text);
    if (manifest?.schema !== 'ue427-query-artifacts-v1' || !Array.isArray(manifest.entries) || manifest.entries.length > 1024) throw new TypeError('Invalid query artifact manifest');
    const matches = manifest.entries.filter(entry => entry.recipeId === plan.recipeId && entry.queryHash === plan.queryHash);
    if (matches.length !== 1) throw Object.assign(new Error(matches.length ? 'Ambiguous approved query artifact' : 'No approved artifact for the exact query identity'), { code: matches.length ? 'query_artifact_ambiguous' : 'query_artifact_unavailable', diagnostic: queryDiagnostic('load', 'query_artifact_unavailable', 'Resolve the manifest explicitly before acquisition.', { queryHash: plan.queryHash, recipeId: plan.recipeId }) });
    const entry = matches[0];
    return queryArtifact(Object.fromEntries(['path', 'sha256', 'engine', 'bridge', 'toolchain', 'policy'].map(key => [key, entry[key]])));
  };
}
