import { defineOfflineRecipe } from './recipe.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';
// Pure offline comparison of caller-supplied registry receipt JSON.
import { readOfflineObservation } from '../../../protocol.mjs';
import { OFFLINE_READ_BUILDS } from '../../../contract/wire.mjs';

const pathPattern = /^\/[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)+$/;
const scope = 'on-disk-registry-single-package-assets-and-direct-package-dependencies-referencers';
const capability = 'asset_registry_package_edges_v1';
const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const fail = message => { throw new TypeError(message); };

/**
 * Compare directed package pairs within expectedPackages. Receipts must be JSON
 * strings; maxInputBytes counts their UTF-8 encoding before parsing. maxEdges
 * counts both directional evidence arrays (or name projections for legacy
 * receipts); maxPairs counts candidate directed pairs, including self-pairs.
 * A budget overrun yields unknown rather than a partial consistency claim.
 */
export function analyzeRegistryConsistency({ project, session, build, registryReceipts, expectedPackages, maxInputBytes, maxPairs, maxEdges }) {
  if (![project, session, build].every(x => typeof x === 'string' && x.trim()) || !OFFLINE_READ_BUILDS.includes(build) || !Array.isArray(registryReceipts) || !registryReceipts.every(x => typeof x === 'string') || !Array.isArray(expectedPackages)) fail('invalid input identity or receipts');
  for (const n of [maxInputBytes, maxPairs, maxEdges]) if (!Number.isSafeInteger(n) || n < 0) fail('invalid budget');
  const names = new Map();
  function identity(name) {
    if (typeof name !== 'string' || !pathPattern.test(name)) fail('invalid package path');
    const key = name.toLowerCase();
    if (names.has(key) && names.get(key) !== name) fail('case-conflicting package identity');
    names.set(key, name);
  }
  const expected = new Set();
  for (const name of expectedPackages) { identity(name); if (expected.has(name)) fail('duplicate expected package'); expected.add(name); }
  const limitations = [OFFLINE_TRUST_LIMITATION, 'Same-session receipts are not an atomic snapshot; differences are observations, not proof of an error.', 'External edges are observations only; no consistency claim is made outside expectedPackages.', 'Budgets limit offline input UTF-8 bytes, candidate pairs, and evidence edges; they do not limit UE queries, JSON heap usage, or receipt parsing and validation before edge and pair budget checks.', 'has_observed_mismatch=false means no mismatch was observed, not that none exists, especially when status is unknown or a budget truncated analysis.'];
  const base = { project, session, build, expected_packages: [...expected].sort(cmp), limitations };
  const unknown = (reason, counts) => ({ ...base, status: 'unknown', has_observed_mismatch: false, reasons: [reason], pairs: [], external_edges: [], ...counts });
  let bytes = 0;
  for (const input of registryReceipts) { bytes += Buffer.byteLength(input, 'utf8'); if (bytes > maxInputBytes) return unknown('maxInputBytes', { input_bytes: bytes }); }
  const receipts = new Map(); const indexes = new Map(); const requests = new Set(); let edgeCount = 0;
  for (const input of registryReceipts) {
    const r = readOfflineObservation(input, r => {
      if (!r || typeof r !== 'object' || Array.isArray(r) || r.schema !== 'ue427-editor-receipt-v1' || r.status !== 'ok' || r.project !== project || r.session !== session || r.build_id !== build || r.view !== 'registry' || r.scope !== scope || r.report_version !== 'ue427-registry-report-v1' || typeof r.complete_for_scope !== 'boolean' || typeof r.request_id !== 'string' || !r.request_id.trim()) fail('receipt identity or scope mismatch');
      return { request: { operation: 'inspect', view: 'registry', asset: r.asset, project, session }, requestId: r.request_id, build };
    });
    identity(r.asset);
    if (!expected.has(r.asset) || receipts.has(r.asset) || requests.has(r.request_id)) fail('unexpected or duplicate receipt identity');
    requests.add(r.request_id); receipts.set(r.asset, r);
    const objectPaths = new Set();
    for (const a of r.registry.assets) {
      identity(a.package_name);
      if (a.package_name !== r.asset || typeof a.object_path !== 'string' || !a.object_path.startsWith(r.asset + '.') || !/^[A-Za-z0-9_]+$/.test(a.object_path.slice(r.asset.length + 1)) || objectPaths.has(a.object_path.toLowerCase())) fail('invalid or duplicate object identity');
      objectPaths.add(a.object_path.toLowerCase());
    }
    const index = {};
    const detailed = r.capabilities.includes(capability);
    for (const [namesKey, edgesKey, availableKey] of [['dependencies', 'dependency_edges', 'dependencies_available'], ['referencers', 'referencer_edges', 'referencers_available']]) {
      const data = r.registry;
      if (!data[availableKey] && data[namesKey].length) fail('unavailable evidence is nonempty');
      for (const name of data[namesKey]) identity(name);
      const entries = detailed ? data[edgesKey] : data[namesKey];
      const seen = new Set();
      const flagsByPackage = new Map();
      for (const entry of entries) {
        const name = typeof entry === 'string' ? entry : entry.package_name;
        identity(name);
        const key = `${name.toLowerCase()}\0${typeof entry === 'string' ? '' : entry.flags}`;
        if (seen.has(key)) fail('duplicate evidence identity');
        seen.add(key);
        if (detailed) {
          if (!flagsByPackage.has(name)) flagsByPackage.set(name, []);
          flagsByPackage.get(name).push(entry.flags);
        }
      }
      index[namesKey] = { names: new Set(data[namesKey]), flags: flagsByPackage };
      edgeCount += entries.length;
    }
    indexes.set(r.asset, index);
  }
  if (expected.size === 0) return unknown('empty_scope', { input_bytes: bytes, evidence_edges: edgeCount });
  if (edgeCount > maxEdges) return unknown('maxEdges', { input_bytes: bytes, evidence_edges: edgeCount });
  const packages = [...expected].sort(cmp);
  if (packages.length > 0 && packages.length > Math.floor(maxPairs / packages.length)) return unknown('maxPairs', { input_bytes: bytes, evidence_edges: edgeCount });
  const external = [];
  for (const [owner, r] of receipts) for (const [namesKey, edgesKey, reverse] of [['dependencies', 'dependency_edges', false], ['referencers', 'referencer_edges', true]]) {
    const detailed = r.capabilities.includes(capability);
    for (const item of detailed ? r.registry[edgesKey] : r.registry[namesKey]) {
      const name = detailed ? item.package_name : item;
      if (!expected.has(name)) external.push({ from: reverse ? name : owner, to: reverse ? owner : name, observed_from: owner, flags: detailed ? item.flags : null });
    }
  }
  external.sort((a, b) => cmp(a.from, b.from) || cmp(a.to, b.to) || cmp(a.observed_from, b.observed_from) || (a.flags ?? -1) - (b.flags ?? -1));
  const pairs = [];
  for (const from of packages) for (const to of packages) {
    const a = receipts.get(from), b = receipts.get(to);
    const reasons = [];
    if (!a || !b) reasons.push('missing_receipt');
    if ((a && !a.complete_for_scope) || (b && !b.complete_for_scope)) reasons.push('incomplete_receipt');
    if ((a && !a.registry.dependencies_available) || (b && !b.registry.referencers_available)) reasons.push('edge_unavailable');
    if (reasons.length) { pairs.push({ from, to, status: 'unknown', attributes: 'unknown', reasons }); continue; }
    const dependencies = indexes.get(from).dependencies, referencers = indexes.get(to).referencers;
    const left = dependencies.names.has(to), right = referencers.names.has(from);
    const detailed = a.capabilities.includes(capability) && b.capabilities.includes(capability);
    const dependency_flags = a.capabilities.includes(capability) ? dependencies.flags.get(to) ?? [] : null;
    const referencer_flags = b.capabilities.includes(capability) ? referencers.flags.get(from) ?? [] : null;
    const status = left !== right ? 'mismatch' : detailed && JSON.stringify(dependency_flags) !== JSON.stringify(referencer_flags) ? 'mismatch' : 'consistent';
    pairs.push({ from, to, status, attributes: detailed ? (status === 'consistent' ? 'consistent' : 'mismatch') : 'unknown', dependency_present: left, referencer_present: right, dependency_flags, referencer_flags, reasons: detailed ? [] : ['edge_capability_missing'] });
  }
  const has_observed_mismatch = pairs.some(p => p.status === 'mismatch');
  const status = pairs.some(p => p.status === 'unknown' || p.attributes === 'unknown') ? 'unknown' : has_observed_mismatch ? 'mismatch' : 'consistent';
  return { ...base, status, has_observed_mismatch, reasons: [], input_bytes: bytes, evidence_edges: edgeCount, pairs, external_edges: external };
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.registry.consistency', view: 'registry', operation: 'inspect', mode: 'collection',
  budgetKeys: ["maxInputBytes","maxPairs","maxEdges"],
  selectors: {"expectedPackages":{"type":"array","minItems":1,"maxItems":32,"items":{"type":"string","minLength":1}}},
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text, registryReceipts: observations.map(item => item.text), expectedPackages: args.selector?.expectedPackages ?? observations.map(item => item.source.asset) }),
  execute: analyzeRegistryConsistency,
});
