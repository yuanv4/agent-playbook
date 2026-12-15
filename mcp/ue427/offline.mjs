import { lstat, opendir } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { INVENTORY_LIMITS } from '../../src/asset-inventory.mjs';
import { analyzePerformanceEvidence } from '../../src/performance-evidence.mjs';
import { inside, localPath, readBytes, utf8 } from './files.mjs';

async function readLocal(file, root, limit, signal) {
  signal?.throwIfAborted();
  if (!isAbsolute(root)) throw new TypeError('Expected an absolute input root');
  const bytes = await readBytes(await localPath(file, root), limit, signal);
  signal?.throwIfAborted();
  return bytes;
}

export function offlineIO(root) {
  const visited = new Set();
  return {
    async readReceipt(file, { signal, maxInputBytes }) {
      if (!Number.isSafeInteger(maxInputBytes) || maxInputBytes < 0 || maxInputBytes > INVENTORY_LIMITS.maxInputBytes) throw new RangeError('Invalid receipt input budget');
      return utf8(await readLocal(file, root, maxInputBytes, signal));
    },
    async listDirectory(directory, { rootPath, signal }) {
      signal?.throwIfAborted();
      if (!isAbsolute(root) || !inside(root, rootPath) || !inside(rootPath, directory)) throw new TypeError('Path outside inventory root');
      const path = await localPath(directory, root);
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
  const input = { ...args };
  let remaining = input.maxInputBytes ?? 16 * 1024 * 1024;
  if (!Number.isSafeInteger(remaining) || remaining < 1 || remaining > 64 * 1024 * 1024) throw new RangeError('Invalid performance input budget');
  const output = input.maxOutputBytes ?? 16 * 1024;
  if (!Number.isSafeInteger(output) || output < 256 || output > 64 * 1024) throw new RangeError('Invalid performance output budget');
  for (const key of ['csv', 'log', 'metadata', 'observationLog']) {
    if (key === 'observationLog' && input[key] === undefined) continue;
    const limit = key === 'metadata' ? Math.min(remaining, 64 * 1024) : remaining;
    input[key] = await readLocal(input[key], root, limit, signal);
    remaining -= input[key].byteLength;
  }
  return analyzePerformanceEvidence(input);
}
