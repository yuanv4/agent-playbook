import { lstat, open, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export function inside(root, target) {
  const path = relative(root, target);
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}

export function isStrictAbsolute(file) {
  if (typeof file !== 'string' || !file.trim() || /[\x00-\x1f]/.test(file)) return false;
  if (process.platform === 'win32') return /^[a-z]:[\\/]/i.test(file) && !file.slice(2).includes(':');
  return isAbsolute(file);
}

export function resolveLocal(file, root) {
  if (typeof file !== 'string' || !file.trim() || /[\x00-\x1f]/.test(file)) throw new TypeError('Expected a local path');
  if (process.platform === 'win32' && (/^[\\/]/.test(file) || /^[a-z]:(?![\\/])/i.test(file))) throw new TypeError('Expected a local drive absolute path');
  if (!root && !isStrictAbsolute(file)) throw new TypeError('Expected a local drive absolute path');
  const path = root ? resolve(root, file) : resolve(file);
  if (process.platform === 'win32' && (!/^[a-z]:\\/i.test(path) || path.slice(2).includes(':'))) throw new TypeError('Expected a local drive path');
  if (root && !inside(root, path)) throw new TypeError('Path outside workspace');
  return path;
}

export async function localPath(file, root, { allowMissing = false } = {}) {
  const path = resolveLocal(file, root);
  const actual = await realpath(path).catch(async error => {
    if (!allowMissing || error.code !== 'ENOENT' || dirname(path) === path || path === root) throw error;
    // A dangling link is an existing entry and must not be treated as a missing path.
    await lstat(path).then(() => { throw error; }, missing => { if (missing.code !== 'ENOENT') throw missing; });
    const parent = await localPath(dirname(path), root, { allowMissing });
    return join(parent, basename(path));
  });
  if (relative(path, actual) || (root && !inside(root, actual))) throw new TypeError('Refusing redirected path outside the selected location');
  for (let cursor = path; ;) {
    const info = await lstat(cursor).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (info?.isSymbolicLink()) throw new TypeError('Refusing redirected path outside the selected location');
    const parent = dirname(cursor);
    if (parent === cursor || (root && !relative(root, cursor))) break;
    cursor = parent;
  }
  return actual;
}

export async function projectPath(file, root) {
  if (file === undefined) {
    if (!root) throw new TypeError('Specify an absolute project .uproject file');
    const matches = (await readdir(root, { withFileTypes: true })).filter(entry =>
      !entry.isDirectory() && extname(entry.name).toLowerCase() === '.uproject');
    if (matches.length !== 1) throw new TypeError(matches.length
      ? 'Multiple projects found. Specify a project .uproject file'
      : 'No project found. Specify a project .uproject file');
    file = join(root, matches[0].name);
  }
  if (typeof file !== 'string' || extname(file).toLowerCase() !== '.uproject') throw new TypeError('Expected a project .uproject file');
  const project = await localPath(file, root);
  if (!(await stat(project)).isFile()) throw new TypeError('Project must be a file');
  if (sep === '/' && project.includes('\\')) throw new TypeError('Backslashes in project paths are not supported');
  return project.replaceAll('\\', '/');
}

export async function readBytes(file, maxBytes, signal) {
  signal?.throwIfAborted();
  if (!(await lstat(file)).isFile()) throw new TypeError('Expected a regular file');
  const handle = await open(file, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new TypeError('Expected a regular file');
    if (info.size > maxBytes) throw new RangeError(`Input exceeds ${maxBytes} bytes`);
    const bytes = Buffer.allocUnsafe(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    signal?.throwIfAborted();
    if (offset !== info.size) throw new Error('Input size changed during read');
    return bytes.subarray(0, offset);
  } finally { await handle.close(); }
}

export function utf8(bytes) {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
