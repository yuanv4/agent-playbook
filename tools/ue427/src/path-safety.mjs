import { realpath as resolveComponents } from 'node:fs';
import { promisify } from 'node:util';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, join, normalize, resolve } from 'node:path';

const componentPath = promisify(resolveComponents);
const comparable = p => process.platform === 'win32' ? normalize(p).toLowerCase() : normalize(p);

async function isWindowsShortNameAlias(cursor, canonicalParent, actual, info) {
  if (process.platform !== 'win32' || info.isSymbolicLink()) return false;
  if (comparable(dirname(actual)) !== comparable(canonicalParent)) return false;
  let actualInfo;
  try {
    actualInfo = await lstat(actual, { bigint: true });
  } catch {
    return false;
  }
  if (actualInfo.isSymbolicLink() || !info.ino || !actualInfo.ino) return false;
  if (info.dev !== actualInfo.dev || info.ino !== actualInfo.ino) return false;
  let entries;
  try {
    entries = await readdir(canonicalParent);
  } catch {
    return false;
  }
  const base = basename(cursor).toLowerCase();
  return !entries.some(name => name.toLowerCase() === base);
}

/**
 * Verifies no path component is a symlink or junction while allowing NTFS 8.3 short-name aliases.
 * Returns the canonicalized path for the deepest existing ancestor joined with any trailing segments.
 */
export async function assertNoPathLinks(p, onUnsafe, stopAt) {
  const start = resolve(p);
  let cursor = start;
  let canonical;
  let resolvedLeaf;
  const suffix = [];
  for (;;) {
    const parent = dirname(cursor);
    let info;
    try {
      info = await lstat(cursor, { bigint: true });
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    if (info) {
      if (info.isSymbolicLink()) onUnsafe(cursor);
      let actual = canonical;
      if (parent !== cursor) {
        actual = canonical ?? await realpath(cursor);
        try { canonical = await realpath(parent); }
        catch (error) {
          // Restricted Windows profiles may deny a handle to an ancestor while
          // allowing the child. Require both component resolution and the native
          // final path of the child to agree. Every ancestor still passes lstat.
          if (process.platform !== 'win32' || error.code !== 'EPERM' ||
              comparable(dirname(actual)) !== comparable(parent) ||
              comparable(await componentPath(parent)) !== comparable(parent)) throw error;
          canonical = dirname(actual);
        }
        const expected = join(canonical, basename(cursor));
        if (comparable(actual) !== comparable(expected)) {
          if (!await isWindowsShortNameAlias(cursor, canonical, actual, info)) onUnsafe(cursor);
        }
      } else {
        actual ??= await realpath(cursor);
      }
      if (resolvedLeaf === undefined) resolvedLeaf = actual;
    } else {
      canonical = undefined;
      if (resolvedLeaf === undefined && parent !== cursor) suffix.unshift(basename(cursor));
    }
    if (stopAt && comparable(cursor) === comparable(stopAt)) break;
    if (parent === cursor) break;
    cursor = parent;
  }
  if (resolvedLeaf === undefined) return start;
  return suffix.length ? join(resolvedLeaf, ...suffix) : resolvedLeaf;
}
