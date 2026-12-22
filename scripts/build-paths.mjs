import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = fileURLToPath(new URL('../', import.meta.url));

export function canonicalize(target) {
  let cursor = resolve(target);
  const trailing = [];
  for (;;) {
    try {
      const real = realpathSync.native(cursor);
      return trailing.length ? join(real, ...trailing) : real;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = dirname(cursor);
      if (parent === cursor) return resolve(target);
      trailing.unshift(basename(cursor));
      cursor = parent;
    }
  }
}

const normalizeForCompare = p => process.platform === 'win32'
  ? p.replace(/^\\\\\?\\/, '').toLowerCase()
  : p;

export function isInside(parent, child) {
  const rel = relative(normalizeForCompare(parent), normalizeForCompare(child));
  return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
}

export function assertOutsideRepo(target, label = 'output directory') {
  if (!target || !isAbsolute(target) || /^\\\\[?.]\\/.test(target)) {
    throw new Error(`${label} must be an absolute path outside the repository`);
  }
  const repoReal = canonicalize(repoRoot);
  if (isInside(repoReal, canonicalize(target))) {
    throw new Error(`${label} must be outside the repository: ${target}`);
  }
  return resolve(target);
}

export function assertFreshOutputDir(target, label = 'output directory') {
  const resolved = assertOutsideRepo(target, label);
  if (existsSync(resolved)) {
    throw new Error(`Refusing to overwrite existing ${resolved}; use a fresh ${label}`);
  }
  return resolved;
}
