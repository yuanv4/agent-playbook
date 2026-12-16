import path from 'node:path';
import { logicalQueryRequest } from './reading/query-contract.mjs';
import { snapshot } from './edit-operations.mjs';
import { readOfflineObservation } from './protocol.mjs';
import { OFFLINE_READ_BUILDS, HISTORICAL_DATA_BUILD_ID } from './contract/wire.mjs';
import { OFFLINE_TRUST_LIMITATION } from './offline-trust.mjs';

export const INVENTORY_LIMITS = Object.freeze({ maxRoots: 8, maxReceipts: 32, maxDepth: 16, maxEntries: 20000, maxCandidates: 2000, maxInputBytes: 16 * 1024 * 1024, maxTotalInputBytes: 64 * 1024 * 1024, maxOutputBytes: 16384, minOutputBytes: 4096, maxOutputBytesCap: 65536 });
const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const text = x => typeof x === 'string' && x.length > 0 && x.trim() === x && !/[\x00-\x1f\x7f-\x9f]/.test(x);
const keys = (x, allowed) => obj(x) && Object.keys(x).every(k => allowed.includes(k));
const segment = x => typeof x === 'string' && x.length > 0 && !/[\s.\/\\*?\x00-\x1f\x7f-\x9f:"<>|,;'\[\]{}()&!~@#%^=+]/u.test(x);
const packagePath = x => typeof x === 'string' && x.startsWith('/') && x.slice(1).split('/').every(segment);
const objectPath = x => {
  if (typeof x !== 'string') return false;
  const [object, ...subobjects] = x.split(':');
  const dot = object.indexOf('.');
  return dot > 0 && packagePath(object.slice(0, dot)) && object.slice(1, dot).includes('/') &&
    segment(object.slice(dot + 1)) && subobjects.every(part => part.split('.').every(segment));
};
const validName = x => text(x) && x !== '.' && x !== '..' && !/[<>:"/\\|?*]/.test(x) &&
  !/[. ]$/.test(x) && !/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(x) && !path.win32.parse(x).root;
const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const size = x => Buffer.byteLength(JSON.stringify(x), 'utf8');
const abort = signal => signal?.throwIfAborted();

export function inventoryArguments(input) {
  const frozen = snapshot(input, 0, 'inventory', 10);
  if (!keys(frozen, ['project', 'roots', 'receipts', 'maxDepth', 'maxEntries', 'maxCandidates', 'maxOutputBytes'])) throw new TypeError('invalid inventory arguments');
  const a = { ...frozen };
  if (!text(a.project) || !path.isAbsolute(a.project) || !/\.uproject$/i.test(a.project)) throw new TypeError('project must be an absolute .uproject path');
  if (!Array.isArray(a.roots) || a.roots.length < 1 || a.roots.length > INVENTORY_LIMITS.maxRoots) throw new TypeError('invalid roots');
  for (const r of a.roots) if (!keys(r, ['mountPath', 'directory']) || !packagePath(r.mountPath) || !text(r.directory) || !path.isAbsolute(r.directory)) throw new TypeError('invalid root');
  const dirs = a.roots.map(r => path.resolve(r.directory).toLowerCase());
  for (let i = 0; i < dirs.length; i++) for (let j = 0; j < i; j++) {
    const rel = path.relative(dirs[i], dirs[j]);
    const reverse = path.relative(dirs[j], dirs[i]);
    if (!rel || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel)) || (!reverse.startsWith('..' + path.sep) && reverse !== '..' && !path.isAbsolute(reverse))) throw new TypeError('overlapping roots');
  }
  if (a.receipts === undefined) a.receipts = [];
  if (!Array.isArray(a.receipts) || a.receipts.length > INVENTORY_LIMITS.maxReceipts) throw new TypeError('invalid receipts');
  const ids = new Set();
  for (const r of a.receipts) {
    if (!keys(r, ['receiptPath', 'asset', 'session', 'build', 'requestId', 'view', 'source']) || !['receiptPath', 'asset', 'session', 'build', 'requestId', 'view'].every(k => text(r[k])) || !path.isAbsolute(r.receiptPath) || !(objectPath(r.asset) || (packagePath(r.asset) && r.asset.slice(1).includes('/'))) || !['full', 'defaults', 'data', 'material', 'world', 'niagara', 'properties'].includes(r.view) || !(OFFLINE_READ_BUILDS.includes(r.build) || (r.build === HISTORICAL_DATA_BUILD_ID && r.view === 'data')) || ids.has(r.requestId)) throw new TypeError('invalid receipt descriptor');
    if (r.view === 'properties' && !r.source) throw new TypeError('Property inventory evidence requires its complete source');
    if (r.source !== undefined && (!obj(r.source) || r.source.project !== a.project || r.source.receiptPath !== r.receiptPath || r.source.asset !== r.asset || r.source.session !== r.session || r.source.build !== r.build || r.source.requestId !== r.requestId)) throw new TypeError('Inventory source differs from caller expectations');
    ids.add(r.requestId);
  }
  for (const [key, def, min, max] of [['maxDepth', 16, 1, 16], ['maxEntries', 20000, 1, 20000], ['maxCandidates', 2000, 1, 2000], ['maxOutputBytes', 16384, 4096, 65536]]) {
    if (a[key] === undefined) a[key] = def;
    if (!Number.isSafeInteger(a[key]) || a[key] < min || a[key] > max) throw new TypeError(`invalid ${key}`);
  }
  return a;
}

export async function inventoryAssets(input, host, { signal } = {}) {
  const a = inventoryArguments(input);
  if (!obj(host) || typeof host.listDirectory !== 'function' || (a.receipts.length > 0 && typeof host.readReceipt !== 'function')) throw new TypeError('invalid host');
  abort(signal);
  const reasons = new Set(['candidate_files_only', 'declared_mounts_unverified', 'current_state_unknown']);
  const roots = a.roots.map(r => ({ ...r, access: 'unknown', reasons: [] }));
  const rootReason = (root, reason) => { if (!root.reasons.includes(reason)) root.reasons.push(reason); };
  const entries = [];
  const packages = new Map();
  const counts = { scannedEntries: 0, scannedCandidates: 0, returnedEntries: 0, omittedEntries: 0, receipts: a.receipts.length, returnedUnmatchedReceipts: 0, omittedUnmatchedReceipts: 0, inputBytes: 0 };
  let truncated = false;
  const cut = reason => { reasons.add(reason); truncated = true; };
  const accessErrors = new Set(['FS_NOT_FOUND', 'FS_NOT_DIRECTORY', 'FS_NOT_REGULAR_FILE', 'FS_NOT_TEXT', 'FS_PERMISSION_DENIED', 'FS_SANDBOX_DENIED', 'FS_IO_ERROR']);
  let exhausted = false;
  for (let ri = 0; ri < roots.length; ri++) {
    const root = roots[ri];
    if (exhausted || counts.scannedEntries >= a.maxEntries) { cut('maxEntries'); rootReason(root, 'maxEntries'); continue; }
    const queue = [{ directory: root.directory, parts: [], depth: 0 }];
    for (let qi = 0; qi < queue.length && !exhausted; qi++) {
      if (counts.scannedEntries >= a.maxEntries) { cut('maxEntries'); rootReason(root, 'maxEntries'); exhausted = true; break; }
      const dir = queue[qi];
      let listing;
      abort(signal);
      try {
        listing = await host.listDirectory(dir.directory, { rootPath: root.directory, signal });
        abort(signal);
      } catch (error) {
        abort(signal);
        if (!accessErrors.has(error?.code)) throw error;
        root.access = 'unknown_error';
        rootReason(root, error.code);
        reasons.add(error.code);
        continue;
      }
      if (!listing || !Array.isArray(listing.entries) || !obj(listing.skipped)) throw new TypeError('invalid directory listing');
      if (qi === 0 && root.access !== 'unknown_error') root.access = 'accessible';
      for (const [key, reason] of [['reparse', 'skipped_reparse'], ['outsideRoot', 'skipped_outside_root'], ['aliases', 'directory_alias_skipped']]) {
        if (listing.skipped[key]) {
          root.access = 'unknown_error';
          rootReason(root, reason);
          reasons.add(reason);
        }
      }
      const sorted = [...listing.entries].sort((x, y) => cmp(String(x?.name), String(y?.name)));
      for (const item of sorted) {
        if (counts.scannedEntries >= a.maxEntries) { cut('maxEntries'); rootReason(root, 'maxEntries'); exhausted = true; break; }
        counts.scannedEntries++;
        if (!item || !validName(item.name) || !['file', 'directory', 'other'].includes(item.type)) {
          reasons.add('invalid_entry');
          rootReason(root, 'invalid_entry');
          root.access = 'unknown_error';
          continue;
        }
        const parts = [...dir.parts, item.name];
        if (item.type === 'directory') {
          if (dir.depth + 1 >= a.maxDepth) { cut('maxDepth'); rootReason(root, 'maxDepth'); continue; }
          queue.push({ directory: path.join(dir.directory, item.name), parts, depth: dir.depth + 1 });
        } else if (item.type === 'file' && /\.(uasset|umap)$/i.test(item.name)) {
          const stem = item.name.replace(/\.(uasset|umap)$/i, '');
          const pkg = `${root.mountPath}/${[...dir.parts, stem].join('/')}`;
          if (!packagePath(pkg)) { reasons.add('invalid_package_path'); continue; }
          counts.scannedCandidates++;
          // Keep only the first candidate per key. Even an omitted file can make it ambiguous.
          const key = pkg.toLowerCase();
          const first = packages.get(key);
          if (first) first.ambiguous = true;
          if (entries.length >= a.maxCandidates) { cut('maxCandidates'); continue; }
          const entry = { packagePath: pkg, discovery: { root: ri, relativePath: parts.join('/'), type: 'candidate_file_only' }, identity: 'candidate_file_only', ambiguous: !!first, residentAtObservation: [], readByView: [], unsupported: 'unknown', current: 'unknown' };
          entries.push(entry);
          if (!first) packages.set(key, entry);
        }
      }
    }
    if (root.access === 'unknown_error') root.access = 'unknown';
  }
  if (entries.some(entry => entry.ambiguous)) reasons.add('package_collision');
  const receiptRefs = a.receipts.map(r => ({ path: r.receiptPath, requestId: r.requestId }));
  const unmatchedReceipts = [];
  for (let i = 0; i < a.receipts.length; i++) {
    const desc = a.receipts[i];
    const ref = receiptRefs[i];
    let raw;
    abort(signal);
    try { raw = await host.readReceipt(desc.receiptPath, { signal, maxInputBytes: Math.min(INVENTORY_LIMITS.maxInputBytes, INVENTORY_LIMITS.maxTotalInputBytes - counts.inputBytes) }); abort(signal); }
    catch (error) { abort(signal); if (!accessErrors.has(error?.code)) throw error; unmatchedReceipts.push({ receiptRef: ref, reason: error.code }); continue; }
    if (typeof raw !== 'string') throw new TypeError('readReceipt must return text');
    const inputBytes = Buffer.byteLength(raw, 'utf8');
    if (inputBytes > INVENTORY_LIMITS.maxInputBytes || counts.inputBytes + inputBytes > INVENTORY_LIMITS.maxTotalInputBytes) throw new RangeError('receipt input byte budget exceeded');
    counts.inputBytes += inputBytes;
    let report;
    try {
      report = readOfflineObservation(raw, h => {
        if (!h || h.status !== 'ok' || h.project !== a.project || h.asset !== desc.asset || h.session !== desc.session || h.build_id !== desc.build || h.request_id !== desc.requestId || (desc.view === 'full' ? h.view !== undefined && h.view !== 'full' : h.view !== (desc.view === 'niagara' ? 'full' : desc.view))) throw new TypeError('receipt identity mismatch');
        if (desc.view === 'properties') {
          const request = desc.source.operation === 'query' ? logicalQueryRequest({ ...desc.source, asset: desc.source.asset.split('.')[0], parameters: desc.source.selection.parameters }) : { ...desc.source.selection, operation: 'read', view: 'properties', project: a.project, asset: desc.asset.split('.')[0], session: desc.session, loadIfNeeded: false };
          return { request, requestId: desc.requestId, build: desc.build };
        }
        const request = { operation: desc.view === 'niagara' ? 'inspect_niagara' : 'inspect', view: desc.view === 'niagara' ? 'full' : desc.view, project: a.project, asset: desc.asset, session: desc.session };
        for (const [source, target] of [['requested_property_names', 'propertyNames'], ['requested_row_names', 'rowNames'], ['requested_sections', 'sections'], ['requested_object_paths', 'objectPaths']]) if (Object.hasOwn(h, source)) request[target] = h[source];
        return { request, requestId: desc.requestId, build: desc.build };
      }, desc.source);
    } catch { abort(signal); unmatchedReceipts.push({ receiptRef: ref, reason: 'invalid_receipt' }); continue; }
    abort(signal);
    const hasObject = objectPath(desc.asset);
    const pkg = hasObject ? desc.asset.slice(0, desc.asset.indexOf('.')) : desc.asset;
    if (report.world && (!objectPath(report.world.object_path) || report.world.object_path.slice(0, report.world.object_path.indexOf('.')) !== pkg)) {
      unmatchedReceipts.push({ receiptRef: ref, reason: 'canonical_object_path_missing' });
      continue;
    }
    const entry = packages.get(pkg.toLowerCase());
    if (!entry || entry.ambiguous || entry.packagePath !== pkg) {
      unmatchedReceipts.push({ receiptRef: ref, reason: entry?.ambiguous ? 'ambiguous_package' : entry ? 'package_case_mismatch' : 'candidate_not_found' });
      continue;
    }
    const selection = {};
    for (const key of ['requested_property_names', 'unmatched_property_names', 'unexamined_property_names', 'requested_row_names', 'unmatched_row_names', 'unexamined_row_names', 'requested_member_names', 'unmatched_member_names', 'requested_sections', 'requested_object_paths', 'unmatched_object_paths']) {
      if (Object.hasOwn(report, key)) selection[key] = report[key];
    }
    const evidence = { receiptRef: ref, view: desc.view, scope: report.scope ?? 'unknown',
      completeForScope: typeof report.complete_for_scope === 'boolean' ? report.complete_for_scope : null,
      reportedSelection: selection, assetKind: report.asset_kind ?? 'unknown', reportVersion: report.report_version ?? null,
      session: desc.session, build: desc.build, object: !hasObject ? 'package' : desc.asset.includes(':') ? 'subobject' : 'object' };
    entry.readByView.push(evidence);
    const state = desc.view === 'world' || typeof report.was_loaded !== 'boolean' || typeof report.loaded_by_request !== 'boolean' ? 'unknown' : report.loaded_by_request ? 'loaded_by_request' : report.was_loaded ? 'already_loaded' : 'unknown';
    entry.residentAtObservation.push({ receiptRef: ref, state });
  }
  const result = { identity: { project: a.project }, scope: { roots }, entries, unmatchedReceipts, counts, coverage: { complete: false, completeForScope: false, truncated, reasons: [...reasons], limits: { maxDepth: a.maxDepth, maxEntries: a.maxEntries, maxCandidates: a.maxCandidates, maxReceipts: INVENTORY_LIMITS.maxReceipts, maxInputBytes: INVENTORY_LIMITS.maxInputBytes, maxTotalInputBytes: INVENTORY_LIMITS.maxTotalInputBytes, maxOutputBytes: a.maxOutputBytes } }, receiptRefs, limitations: [OFFLINE_TRUST_LIMITATION, 'Mount paths are caller-declared hints, not verified identities. Directory listings are nonpaginated and their buffering is not bounded by maxEntries.', 'Read evidence applies only to the supplied view/scope. Unsupported status, plugin mounts, redirects, and unenumerated files are unknown.', 'Candidate files do not establish asset identity. Unscanned files may collide. Current residency, reads, and absence are unknown. Observations from different sessions have no latest ordering.'] };
  counts.returnedEntries = entries.length; counts.omittedEntries = counts.scannedCandidates - entries.length;
  counts.returnedUnmatchedReceipts = unmatchedReceipts.length;
  // Unmatched receipts take priority. Price only the entry prefix that could fit,
  // keeping the original count widths until the output_budget marker is accounted for.
  let remaining = a.maxOutputBytes - size({ ...result, entries: [] });
  let keep = 0;
  for (; keep < entries.length; keep++) {
    remaining -= size(entries[keep]) + (keep ? 1 : 0);
    if (remaining < 0) break;
  }
  if (remaining < 0) {
    cut('output_budget'); result.coverage.truncated = true; result.coverage.reasons = [...reasons];
    entries.length = keep;
    let bytes = size(result);
    while (bytes > a.maxOutputBytes && entries.length) { const removed = entries.pop(); bytes -= size(removed) + (entries.length ? 1 : 0); }
    while (bytes > a.maxOutputBytes && unmatchedReceipts.length) { const removed = unmatchedReceipts.pop(); bytes -= size(removed) + (unmatchedReceipts.length ? 1 : 0); counts.omittedUnmatchedReceipts++; }
    counts.omittedEntries = counts.scannedCandidates - entries.length;
    counts.returnedEntries = entries.length; counts.returnedUnmatchedReceipts = unmatchedReceipts.length;
    while (size(result) > a.maxOutputBytes && entries.length) { entries.pop(); counts.omittedEntries++; counts.returnedEntries--; }
    while (size(result) > a.maxOutputBytes && unmatchedReceipts.length) { unmatchedReceipts.pop(); counts.omittedUnmatchedReceipts++; counts.returnedUnmatchedReceipts--; }
    if (size(result) > a.maxOutputBytes) throw new RangeError('inventory metadata exceeds output budget');
  }
  return result;
}
