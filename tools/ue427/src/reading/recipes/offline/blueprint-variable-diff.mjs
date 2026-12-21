import { defineOfflineRecipe } from './recipe.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';
import { indexBlueprintVariables } from './blueprint-variable-index.mjs';

const guid = value => typeof value === 'string' ? value.replaceAll('-', '').toLowerCase() : null;
const declarationIdentity = v => [v.guid, v.name];
const nodeIdentity = n => [n.graph_path, n.graph_guid, n.node_path, n.node_guid, n.observed_class, n.reference_guid, n.reference_name];
const declarationKey = v => JSON.stringify([guid(v.guid), v.name]);
const nodeKey = n => JSON.stringify([n.graph_path, guid(n.graph_guid), n.node_path, guid(n.node_guid), n.observed_class, guid(n.reference_guid), n.reference_name]);

/** Offline comparison of bounded observations, not object identity or lifecycle events. */
export function diffBlueprintVariables({ project, build, asset, beforeSession, afterSession, before, after, maxInputBytes, maxVariables, maxNodes, maxChanges }) {
  for (const n of [maxInputBytes, maxVariables, maxNodes, maxChanges]) {
    if (!Number.isSafeInteger(n) || n < 0) throw new TypeError('invalid budget');
  }
  if (typeof before !== 'string' || typeof after !== 'string') throw new TypeError('receipts must be strings');
  const input_bytes = Buffer.byteLength(before, 'utf8') + Buffer.byteLength(after, 'utf8');
  if (input_bytes > maxInputBytes) throw new RangeError('input byte budget exceeded');
  const index = (receipt, session) => indexBlueprintVariables({ project, session, build, asset, receipt, maxInputBytes, maxVariables, maxNodes });
  const left = index(before, beforeSession), right = index(after, afterSession);
  const provenance = (result, receipt) => ({ project: result.project, session: result.session, build: result.build, asset: result.asset, request_id: JSON.parse(receipt).request_id, input_bytes: result.input_bytes, complete: result.complete, reasons: result.reasons });
  const changes = [];
  let omitted = false;
  const emit = record => { if (changes.length < maxChanges) changes.push(record); else omitted = true; };
  const complete = left.complete && right.complete;
  const compare = (kind, a, b, key, identity, eligible) => {
    const leftGroups = new Map(), rightGroups = new Map();
    for (const [items, groups] of [[a, leftGroups], [b, rightGroups]]) {
      for (const item of items) {
        if (!eligible(item)) { emit({ kind, status: 'unknown', reason: 'unclassified_observation', before: items === a ? item : null, after: items === b ? item : null }); continue; }
        const k = key(item);
        if (identity(item).some(part => typeof part === 'string' && /[^\x00-\x7f]/.test(part))) {
          emit({ kind, status: 'unknown', reason: 'non_ascii_identity', before: items === a ? item : null, after: items === b ? item : null });
          continue;
        }
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(item);
      }
    }
    const caseGroups = new Map();
    for (const k of new Set([...leftGroups.keys(), ...rightGroups.keys()])) {
      const folded = k.toLowerCase();
      if (!caseGroups.has(folded)) caseGroups.set(folded, []);
      caseGroups.get(folded).push(k);
    }
    for (const keys of caseGroups.values()) {
      if (keys.length > 1) {
        emit({ kind, status: 'unknown', reason: 'case_variant_ambiguous', before: keys.flatMap(k => leftGroups.get(k) ?? []), after: keys.flatMap(k => rightGroups.get(k) ?? []) });
        continue;
      }
      const k = keys[0];
      const xs = leftGroups.get(k) ?? [], ys = rightGroups.get(k) ?? [];
      if (xs.length > 1 || ys.length > 1) {
        emit({ kind, status: 'unknown', reason: 'duplicate_candidate', before: xs, after: ys });
      } else if (xs.length && ys.length) {
        emit({ kind, status: complete ? 'candidate_pair' : 'unknown', ...(complete ? {} : { reason: 'incomplete_coverage' }), before: xs[0], after: ys[0] });
      } else {
        emit({ kind, status: complete ? (xs.length ? 'observed_only_before' : 'observed_only_after') : 'unknown', ...(complete ? {} : { reason: 'incomplete_coverage' }), before: xs[0] ?? null, after: ys[0] ?? null });
      }
    }
  };
  compare('declaration', left.declarations, right.declarations, declarationKey, declarationIdentity, v => typeof v.name === 'string' && typeof v.guid === 'string');
  compare('node', left.nodes.filter(n => n.status !== 'observed_non_variable_class'), right.nodes.filter(n => n.status !== 'observed_non_variable_class'), nodeKey, nodeIdentity, n => n.status === 'observed_authored_self_match');
  const comparisonUnknown = changes.some(change => change.status === 'unknown');
  if (omitted || comparisonUnknown) for (const change of changes) {
    if (change.status === 'observed_only_before' || change.status === 'observed_only_after') {
      change.status = 'unknown'; change.reason = omitted ? 'budget_changes' : 'ambiguous_comparison';
    }
  }
  const unknownReasons = changes.filter(change => change.status === 'unknown').map(change => change.reason ?? 'unknown');
  const reasons = [...new Set([...left.reasons, ...right.reasons, ...unknownReasons, ...(omitted ? ['budget_changes'] : [])])];
  return {
    before: provenance(left, before), after: provenance(right, after), input_bytes, changes,
    complete: complete && !omitted && unknownReasons.length === 0, truncated: omitted || reasons.includes('budget_variables') || reasons.includes('budget_nodes'), reasons,
    limitations: [OFFLINE_TRUST_LIMITATION,
      'Matching graph path and GUID, node path and GUID, exact class, and variable GUID and name are candidate associations only, not proof of the same object, causality, creation or deletion.',
      'Observations are non-atomic, unauthenticated and subject to ABA; neither saves nor runtime behavior are established. Inputs must be trusted native receipts with unique JSON object keys; JSON.parse does not detect duplicate keys.',
      'Non-ASCII candidate identities are unknown; JavaScript case folding does not establish Unreal FName equivalence. Unknown classes, unsupported data, omissions, duplicates and budgets prevent absence conclusions. Only authored-self get/set observations are compared; known non-variable nodes are not variable observations.',
      'The combined UTF-8 byte budget bounds accepted input text; it and the per-receipt declaration, node and emitted-record budgets do not bound JSON parsing heap or total preliminary work.',
    ],
  };
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.blueprint.variable-diff', view: 'full', operation: 'inspect', mode: 'pair',
  budgetKeys: ["maxInputBytes","maxVariables","maxNodes","maxChanges"],
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text, before: observations[0].text, after: observations[1].text, beforeSession: observations[0].source.session, afterSession: observations[1].source.session }),
  execute: diffBlueprintVariables,
});
