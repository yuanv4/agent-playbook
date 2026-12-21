import { defineOfflineRecipe } from './recipe.mjs';
import { readOfflineObservation } from '../../../protocol.mjs';
import { OFFLINE_READ_BUILDS, REGISTRY_DISK_SIZE_CAPABILITY, REGISTRY_PACKAGE_FLAGS_CAPABILITY, REGISTRY_TAGS_CAPABILITY } from '../../../contract/wire.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';

const SCOPE = 'on-disk-registry-single-package-assets-and-direct-package-dependencies-referencers';
const limitations = [OFFLINE_TRUST_LIMITATION,
  'Native registry values are registered metadata, not live disk measurements. Receipts are non-atomic observations; their chronological order is unknown, including across sessions.',
  'Only the listed package_data.disk_size and asset metadata fields are compared; dependencies and referencers are not compared. Completeness refers only to these field comparisons, not the whole registry scope.',
  'Differences and one-sided observations do not establish lifecycle, causality, authorization, identity continuity, or saved/runtime state. Asset name and package path consistency with object path is not established. Tags are registry string observations, not all asset properties, and may vary with culture.',
  'Budgets cover combined UTF-8 input bytes, total input assets, and emitted field comparisons; they do not bound parsing heap, validation, or asset grouping work. Field budget is checked after parsing, validation, and grouping, before field comparison.'
];

/** Compare two trusted, raw single-package registry receipt strings offline. */
export function diffRegistryMetadata({ project, build, asset, beforeSession, afterSession, before, after, maxInputBytes, maxAssets, maxFields }) {
  for (const value of [maxInputBytes, maxAssets, maxFields]) if (!Number.isSafeInteger(value) || value < 0) throw new TypeError('invalid budget');
  if (![project, build, asset, beforeSession, afterSession].every(x => typeof x === 'string' && x.trim()) || !OFFLINE_READ_BUILDS.includes(build) || typeof before !== 'string' || typeof after !== 'string') throw new TypeError('invalid identity or receipts');
  const input_bytes = Buffer.byteLength(before, 'utf8') + Buffer.byteLength(after, 'utf8');
  const base = { project, build, asset, before_session: beforeSession, after_session: afterSession, input_bytes, limitations: [...limitations] };
  const unknown = reason => ({ ...base, status: 'unknown', complete: false, reasons: [reason], fields: [] });
  if (input_bytes > maxInputBytes) return unknown('maxInputBytes');
  function parse(text, session) {
    return readOfflineObservation(text, raw => {
      if (!raw || typeof raw !== 'object' || typeof raw.request_id !== 'string' || !raw.request_id.trim() || raw.status !== 'ok' || raw.project !== project || raw.session !== session || raw.build_id !== build || raw.asset !== asset || raw.scope !== SCOPE || raw.complete_for_scope !== true) throw new TypeError('receipt identity or scope mismatch');
      return { request: { operation: 'inspect', view: 'registry', asset, project, session }, requestId: raw.request_id, build };
    });
  }
  const left = parse(before, beforeSession), right = parse(after, afterSession);
  const provenance = r => ({ project: r.project, build: r.build_id, asset: r.asset, session: r.session, request_id: r.request_id });
  base.before = provenance(left); base.after = provenance(right);
  const assets = left.registry.assets.length + right.registry.assets.length;
  if (assets > maxAssets) return { ...unknown('maxAssets'), input_assets: assets };
  const groups = new Map();
  for (const [side, receipt] of [['before', left], ['after', right]]) for (const item of receipt.registry.assets) {
    const key = item.object_path.toLowerCase();
    if (!groups.has(key)) groups.set(key, { before: [], after: [] });
    groups.get(key)[side].push(item);
  }
  const invalid = x => x && (x.package_name !== asset || !x.object_path.startsWith(asset + '.') || !/^[A-Za-z0-9_]+$/.test(x.object_path.slice(asset.length + 1)));
  const ambiguousGroup = group => {
    const [a] = group.before, [b] = group.after;
    return group.before.length > 1 || group.after.length > 1 || (a && b && a.object_path !== b.object_path) || invalid(a) || invalid(b);
  };
  let required_fields = 1;
  for (const group of groups.values()) required_fields += !ambiguousGroup(group) && group.before.length && group.after.length ? 7 : 1;
  if (required_fields > maxFields) return { ...unknown('maxFields'), input_assets: assets, required_fields };
  const fields = [];
  const add = (field, a, b, reason, extra = {}) => fields.push({ field, status: reason ? 'unknown' : JSON.stringify(a) === JSON.stringify(b) ? 'equal' : 'different', before: a, after: b, ...(reason ? { reason } : {}), ...extra });
  const state = (present, value) => present ? { state: value === null ? 'null' : 'present', value } : { state: 'missing' };
  const disk = r => state(r.capabilities.includes(REGISTRY_DISK_SIZE_CAPABILITY), r.registry.package_data?.disk_size ?? null);
  const aDisk = disk(left), bDisk = disk(right);
  const diskKnown = aDisk.state === 'present' && bDisk.state === 'present';
  add('package_data.disk_size', aDisk, bDisk, diskKnown ? null : 'unavailable_package_data', diskKnown ? { delta: (BigInt(bDisk.value) - BigInt(aDisk.value)).toString() } : {});
  for (const group of groups.values()) {
    const [a] = group.before, [b] = group.after;
    const ambiguous = ambiguousGroup(group);
    const path = a?.object_path ?? b.object_path;
    if (ambiguous || !a || !b) {
      add('asset', group.before.map(x => x.object_path), group.after.map(x => x.object_path), ambiguous ? 'ambiguous_identity' : 'one_sided_observation', { object_path: path });
      continue;
    }
    for (const name of ['package_name', 'package_path', 'asset_name', 'asset_class']) add(name, state(true, a[name]), state(true, b[name]), null, { object_path: path });
    for (const [name, capability] of [['package_flags', REGISTRY_PACKAGE_FLAGS_CAPABILITY], ['chunk_ids', REGISTRY_PACKAGE_FLAGS_CAPABILITY], ['tags', REGISTRY_TAGS_CAPABILITY]]) {
      const normalized = value => name === 'tags' && Array.isArray(value) ? value.map(tag => ({ name: tag.name, value: tag.value })) : value;
      const x = state(left.capabilities.includes(capability), normalized(a[name])), y = state(right.capabilities.includes(capability), normalized(b[name]));
      let reason = x.state !== 'present' || y.state !== 'present' ? 'capability_missing' : null;
      if (name === 'tags' && !reason) {
        const names = new Map();
        for (const tag of [...a.tags, ...b.tags]) {
          if (!/^[\x00-\x7f]+$/.test(tag.name)) { reason = 'ambiguous_tag_identity'; continue; }
          const key = tag.name.toLowerCase();
          if (names.has(key) && names.get(key) !== tag.name) reason = 'ambiguous_tag_identity'; else names.set(key, tag.name);
        }
      }
      add(name, x, y, reason, { object_path: path });
    }
  }
  const reasons = [...new Set(fields.filter(x => x.status === 'unknown').map(x => x.reason))];
  return { ...base, input_assets: assets, fields, status: reasons.length ? 'unknown' : fields.some(x => x.status === 'different') ? 'different' : 'equal', complete: reasons.length === 0, reasons };
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.registry.diff', view: 'registry', operation: 'inspect', mode: 'pair',
  budgetKeys: ["maxInputBytes","maxAssets","maxFields"],
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text, before: observations[0].text, after: observations[1].text, beforeSession: observations[0].source.session, afterSession: observations[1].source.session }),
  execute: diffRegistryMetadata,
});
