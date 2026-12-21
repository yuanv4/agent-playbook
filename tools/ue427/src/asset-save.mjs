import { snapshot } from './edit-operations.mjs';

const PACKAGE_RE = /^\/Game\/[A-Za-z0-9_\/-]+$/;

export function parseSavePackages(packages) {
  const list = snapshot(packages, 0, 'save packages', 8);
  if (!Array.isArray(list) || list.length < 1 || list.length > 64) {
    throw new TypeError('save requires a non-empty packages array (1..64 /Game/... paths); blind save_all is forbidden');
  }
  const seen = new Set();
  for (const pkg of list) {
    if (typeof pkg !== 'string' || pkg.length > 512 || !PACKAGE_RE.test(pkg) || pkg.endsWith('/') || pkg.includes('//')) {
      throw new TypeError(`invalid package path for save: ${String(pkg)}`);
    }
    const key = pkg.toLowerCase();
    if (seen.has(key)) throw new TypeError(`duplicate package in save list: ${pkg}`);
    seen.add(key);
  }
  return list;
}

export function assertSavePackagesReceipt(value, packages) {
  if (!value || typeof value !== 'object') throw new Error('invalid save_packages receipt');
  if (!Array.isArray(value.saved) || !Array.isArray(value.skipped) || !Array.isArray(value.failed)) {
    throw new Error('save_packages receipt missing saved/skipped/failed arrays');
  }
  const remaining = new Set(packages);
  if (value.failed.length || ![...value.saved, ...value.skipped].every(name => remaining.delete(name)) || remaining.size) {
    throw new Error('save_packages result does not match requested packages');
  }
}
