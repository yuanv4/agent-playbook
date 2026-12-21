import { lstat, opendir } from 'node:fs/promises';
import { INVENTORY_LIMITS } from '../../src/asset-inventory.mjs';
import { analyzePerformanceEvidence, summarizeFrameCsv } from '../../src/performance-evidence.mjs';
import { isStrictAbsolute, localPath, readBytes, utf8 } from './files.mjs';

async function readLocal(file, root, limit, signal) {
  signal?.throwIfAborted();
  if (root !== undefined && !isStrictAbsolute(root)) throw new TypeError('Expected an absolute input root');
  const bytes = await readBytes(await localPath(file, root), limit, signal);
  signal?.throwIfAborted();
  return bytes;
}

export function offlineIO(root) {
  const visited = new Set();
  const canonicalRoots = new Map();
  return {
    async readReceipt(file, { signal, maxInputBytes }) {
      if (typeof root !== 'string' || !isStrictAbsolute(root)) throw new TypeError('Expected an absolute input root');
      if (!Number.isSafeInteger(maxInputBytes) || maxInputBytes < 0 || maxInputBytes > INVENTORY_LIMITS.maxInputBytes) throw new RangeError('Invalid receipt input budget');
      return utf8(await readLocal(file, root, maxInputBytes, signal));
    },
    async listDirectory(directory, { rootPath, signal }) {
      signal?.throwIfAborted();
      if (!isStrictAbsolute(root) || !isStrictAbsolute(rootPath)) throw new TypeError('Path outside inventory root');
      let canonicalRootPath = canonicalRoots.get(rootPath);
      if (!canonicalRootPath) {
        canonicalRootPath = await localPath(rootPath, root);
        canonicalRoots.set(rootPath, canonicalRootPath);
      }
      const path = await localPath(directory, canonicalRootPath, { rootVerified: true });
      const info = await lstat(path, { bigint: true });
      if (!info.isDirectory()) throw new TypeError('Expected an inventory directory');
      const key = `${info.dev}:${info.ino}`;
      if (visited.has(key)) return { entries: [], skipped: { aliases: 1 } };
      visited.add(key);
      const entries = [];
      const skipped = { reparse: 0 };
      for await (const entry of await opendir(path)) {
        signal?.throwIfAborted();
        if (entries.length + skipped.reparse >= INVENTORY_LIMITS.maxEntries) throw new RangeError('Directory exceeds inventory entry budget');
        if (entry.isSymbolicLink()) { skipped.reparse++; continue; }
        entries.push({ name: entry.name, type: entry.isFile() ? 'file' : entry.isDirectory() ? 'directory' : 'other' });
      }
      return { entries, skipped };
    },
  };
}

export async function performance(args, root, signal) {
  const { action = 'verify', trimEdgeMs, ...input } = args;
  if (!['verify', 'summarize'].includes(action)) throw new TypeError('Unknown performance action');
  const evidenceFiles = ['log', 'metadata', 'observationLog'];
  if (typeof input.csv !== 'string' || !input.csv.trim()) throw new TypeError('Performance requires csv');
  if (action === 'summarize' && Object.keys(input).some(key => !['csv', 'maxInputBytes', 'maxOutputBytes'].includes(key))) {
    throw new TypeError('Summarize accepts CSV, trimming and input/output budgets');
  }
  if (action === 'verify' && (trimEdgeMs !== undefined || evidenceFiles.slice(0, 2).some(key => typeof input[key] !== 'string' || !input[key].trim()))) {
    throw new TypeError('Verify requires csv, log and metadata, with trim settings in metadata');
  }
  let remaining = input.maxInputBytes ?? 16 * 1024 * 1024;
  if (!Number.isSafeInteger(remaining) || remaining < 1 || remaining > 64 * 1024 * 1024) throw new RangeError('Invalid performance input budget');
  const output = input.maxOutputBytes ?? 16 * 1024;
  if (!Number.isSafeInteger(output) || output < 256 || output > 64 * 1024) throw new RangeError('Invalid performance output budget');
  if (action === 'summarize') {
    if (trimEdgeMs !== undefined && (!Number.isFinite(trimEdgeMs) || trimEdgeMs < 0)) throw new RangeError('Invalid trimEdgeMs');
    const csv = await readLocal(input.csv, root, remaining, signal);
    return summarizeFrameCsv(csv, { trimEdgeMs, maxInputBytes: remaining, maxOutputBytes: output });
  }
  for (const key of ['csv', ...evidenceFiles]) {
    if (key === 'observationLog' && input[key] === undefined) continue;
    const limit = key === 'metadata' ? Math.min(remaining, 64 * 1024) : remaining;
    input[key] = await readLocal(input[key], root, limit, signal);
    remaining -= input[key].byteLength;
  }
  return analyzePerformanceEvidence(input);
}
