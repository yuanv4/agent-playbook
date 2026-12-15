import { lstat, open, readdir, realpath, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export function inside(root, target) {
  const path = relative(root, target);
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}

export function resolveLocal(file, root) {
  if (typeof file !== 'string' || !file.trim() || /[\x00-\x1f]/.test(file)) throw new TypeError('Expected a local path');
  const path = resolve(file);
  if (process.platform === 'win32' && (!/^[a-z]:\\/i.test(path) || path.slice(2).includes(':'))) throw new TypeError('Expected a local drive path');
  if (root && !inside(root, path)) throw new TypeError('Path outside workspace');
  return path;
}

export async function localPath(file, root) {
  const path = resolveLocal(file, root);
  const actual = await realpath(path);
  if (relative(path, actual) || (root && !inside(root, actual))) throw new TypeError('Refusing redirected path outside the selected location');
  return actual;
}

export async function projectPath(file) {
  if (file === undefined) {
    for (let dir = await realpath('.'); ; dir = dirname(dir)) {
      const matches = (await readdir(dir, { withFileTypes: true })).filter(entry =>
        !entry.isDirectory() && extname(entry.name).toLowerCase() === '.uproject');
      if (matches.length > 1) throw new TypeError('Multiple projects found. Specify --project <file.uproject>');
      if (matches.length) { file = join(dir, matches[0].name); break; }
      if (dirname(dir) === dir) throw new TypeError('No project found. Specify --project <file.uproject>');
    }
  }
  if (typeof file !== 'string' || extname(file).toLowerCase() !== '.uproject') throw new TypeError('Expected --project <file.uproject>');
  const project = await localPath(file);
  if (!(await stat(project)).isFile()) throw new TypeError('Project must be a file');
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
