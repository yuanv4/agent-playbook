import path from 'node:path';

const METADATA_BATCH = 8;

export function createInventoryDirectoryReader(ctx, exec) {
  const roots = new Map();
  const visited = new Set();
  return async (directory, { rootPath, signal }) => {
    signal?.throwIfAborted();
    const cwd = exec?.agent ? await ctx.workingDirectory.ensure(exec.agent, signal) : undefined;
    const entries = [];
    const skipped = { reparse: 0, outsideRoot: 0, aliases: 0 };
    if (!roots.has(rootPath)) {
      const metadata = await ctx.fs.lstat(rootPath, { cwd }, signal);
      if (metadata?.type === 'symlink') return { entries, skipped: { ...skipped, reparse: 1 } };
      roots.set(rootPath, await ctx.fs.resolve(rootPath, { cwd, signal }));
    }
    const root = roots.get(rootPath);
    const metadata = await ctx.fs.lstat(directory, { cwd }, signal);
    if (metadata?.type === 'symlink') return { entries, skipped: { ...skipped, reparse: 1 } };
    const target = await ctx.fs.resolve(directory, { cwd, signal });
    if (!ctx.fs.contains(root, target)) return { entries, skipped: { ...skipped, outsideRoot: 1 } };
    if (visited.has(target.targetKey)) return { entries, skipped: { ...skipped, aliases: 1 } };
    visited.add(target.targetKey);
    const listing = await ctx.fs.listDir(target, signal);
    signal?.throwIfAborted();
    async function inspectEntry(entry) {
      signal?.throwIfAborted();
      if (typeof entry.name !== 'string' || !entry.name || entry.name === '.' || entry.name === '..' || /[\\/:\x00-\x1f]/.test(entry.name)) throw new TypeError('invalid host directory entry name');
      if (!ctx.fs.contains(root, entry.target)) return 'outsideRoot';
      const info = await ctx.fs.lstat(path.join(directory, entry.name), { cwd }, signal);
      if (info?.type === 'symlink') return 'reparse';
      return { name: entry.name, type: info?.type === entry.type ? entry.type : 'other' };
    }
    // Only overlap probes within this directory. Consume results and errors in listing order.
    for (let i = 0; i < listing.length; i += METADATA_BATCH) {
      const batch = await Promise.allSettled(listing.slice(i, i + METADATA_BATCH).map(inspectEntry));
      signal?.throwIfAborted();
      for (const result of batch) {
        if (result.status === 'rejected') throw result.reason;
        if (typeof result.value === 'string') skipped[result.value]++;
        else entries.push(result.value);
      }
    }
    signal?.throwIfAborted();
    return { entries, skipped };
  };
}
