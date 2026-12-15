import path from 'node:path';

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
    for (const entry of listing) {
      signal?.throwIfAborted();
      if (typeof entry.name !== 'string' || !entry.name || entry.name === '.' || entry.name === '..' || /[\\/:\x00-\x1f]/.test(entry.name)) throw new TypeError('invalid host directory entry name');
      if (!ctx.fs.contains(root, entry.target)) { skipped.outsideRoot++; continue; }
      const info = await ctx.fs.lstat(path.join(directory, entry.name), { cwd }, signal);
      if (info?.type === 'symlink') { skipped.reparse++; continue; }
      entries.push({ name: entry.name, type: info?.type === entry.type ? entry.type : 'other' });
    }
    signal?.throwIfAborted();
    return { entries, skipped };
  };
}
