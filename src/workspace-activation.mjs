import { dirname } from 'node:path';

const unavailable = new Set(['FS_NOT_FOUND', 'FS_NOT_DIRECTORY', 'FS_PERMISSION_DENIED', 'FS_SANDBOX_DENIED']);

export function workspaceActivation(ctx, registry) {
  const names = registry.getAll().map(tool => tool.name);
  const scans = new WeakMap();
  const cache = new WeakMap();
  const pending = new Set();
  const lifetime = new AbortController();
  let disposed = false;

  async function refresh({ agent, signal }) {
    const combined = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
    combined.throwIfAborted();
    const directory = ctx.workingDirectory.get(agent.session);
    const scan = {};
    scans.set(agent, scan);
    const previous = cache.get(agent);
    if (previous?.directory === directory && previous.expires > Date.now()) {
      registry.set(agent, previous.active ? names : []);
      return;
    }
    registry.set(agent, []);
    const active = await hasProject(ctx, directory, combined);
    combined.throwIfAborted();
    if (disposed || scans.get(agent) !== scan || ctx.workingDirectory.get(agent.session) !== directory) return;
    // Recheck markers after one second; directory changes always bypass the cache.
    cache.set(agent, { directory, active, expires: Date.now() + 1000 });
    registry.set(agent, active ? names : []);
  }

  function update(context) {
    const task = refresh(context);
    pending.add(task);
    task.then(() => pending.delete(task), () => pending.delete(task));
    return task;
  }
  ctx.on('agent/created', async context => { await update(context); });
  ctx.on('agent/pre-step', async (context, next) => {
    await update(context);
    return next();
  });
  ctx.on('agent/disposed', ({ agent }) => {
    scans.delete(agent);
    cache.delete(agent);
    registry.set(agent, []);
  });
  ctx.effect(() => () => {
    disposed = true;
    lifetime.abort();
    return Promise.allSettled([...pending]);
  });
}

async function hasProject(ctx, directory, signal) {
  signal.throwIfAborted();
  while (true) {
    signal.throwIfAborted();
    try {
      const target = await ctx.fs.resolve(directory, { signal });
      const entries = await ctx.fs.listDir(target, signal);
      signal.throwIfAborted();
      if (entries.some((entry) => entry.type === 'file' && entry.name.toLowerCase().endsWith('.uproject'))) return true;
    } catch (error) {
      signal.throwIfAborted();
      if (!unavailable.has(error?.code)) throw error;
    }
    const parent = dirname(directory);
    if (parent === directory) return false;
    directory = parent;
  }
}
