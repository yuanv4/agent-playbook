import { defineOfflineRecipe } from './recipe.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';
// Offline observations of one already acquired Blueprint receipt.
import { readVerifiedBlueprintObservation } from '../../../blueprint/blueprint-observation-internal.mjs';

const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const text = x => typeof x === 'string' && x.trim().length > 0;
const name = x => text(x) && x !== 'None';
const raw = (o, k) => object(o) && Object.hasOwn(o, k) ? o[k] : null;

/** Output budgets count widgets and individual raw parent/child declarations. */
export function indexWidgetTree({ project, session, build, receipt, maxInputBytes, maxWidgets, maxEdges }) {
  const { receipt: r, input_bytes } = readVerifiedBlueprintObservation(
    { project, session, build, receipt, maxInputBytes, maxWidgets, maxEdges }, ['maxWidgets', 'maxEdges']);
  const reasons = new Set();
  if (!r.complete_for_scope) reasons.add('incomplete');
  const available = r.umg_applicable === true && r.tree_available === true && Array.isArray(r.widgets);
  if (!available) reasons.add(r.tree_available === false ? 'tree_unavailable' : 'unknown');
  const source = available ? r.widgets : [];
  const byName = new Map(), byPath = new Map();
  for (const w of source) if (object(w)) {
    if (name(w.name)) { const key = w.name.toLowerCase(); const entries = byName.get(key) ?? []; entries.push(w); byName.set(key, entries); }
    if (text(w.path)) { const key = w.path.toLowerCase(); byPath.set(key, (byPath.get(key) ?? 0) + 1); }
  }
  const validIdentity = w => object(w) && name(w.name) && text(w.path);
  const duplicate = w => validIdentity(w) && (byName.get(w.name.toLowerCase()).length !== 1 || byPath.get(w.path.toLowerCase()) !== 1);
  const unknownIdentity = source.some(w => !validIdentity(w));
  if (unknownIdentity) reasons.add('unknown');
  if (source.some(duplicate)) reasons.add('duplicate');
  if (source.length > maxWidgets) reasons.add('budget_widgets');
  const hasTruncation = source.length > maxWidgets || source.reduce((n, w) => n + (object(w) && Array.isArray(w.children) ? w.children.length : 0) + (object(w) && typeof w.panel_parent === 'string' && w.panel_parent !== '' ? 1 : 0), 0) > maxEdges;
  // The native traversal visits each widget once; competing child declarations
  // or cycles make its recorded parent insufficient to resolve any such edge.
  const incoming = new Map(), adjacency = new Map(), childrenFacts = new Map();
  for (const w of source) if (object(w) && Array.isArray(w.children)) {
    const counts = new Map(); let valid = true;
    for (const child of w.children) {
      if (!name(child)) { valid = false; continue; }
      counts.set(child, (counts.get(child) ?? 0) + 1);
      if (!name(w.name)) continue;
      const p = w.name.toLowerCase(), c = child.toLowerCase();
      incoming.set(c, (incoming.get(c) ?? 0) + 1);
      const edges = adjacency.get(p) ?? []; edges.push(c); adjacency.set(p, edges);
    }
    childrenFacts.set(w, { valid, counts });
  }
  const ambiguous = new Set([...incoming].filter(([, count]) => count > 1).map(([key]) => key));
  const active = new Set(), finished = new Set();
  let hasCycle = false;
  const visit = start => {
    const stack = [{ key: start, index: 0 }]; active.add(start);
    while (stack.length) {
      const frame = stack[stack.length - 1], children = adjacency.get(frame.key) ?? [];
      if (frame.index === children.length) { active.delete(frame.key); finished.add(frame.key); stack.pop(); continue; }
      const next = children[frame.index++];
      if (active.has(next)) hasCycle = true;
      else if (!finished.has(next)) { active.add(next); stack.push({ key: next, index: 0 }); }
    }
  };
  const root = typeof r.root_widget === 'string' ? r.root_widget : null;
  const roots = source.filter(w => object(w) && w.panel_parent === '');
  const rootEntries = name(root) ? byName.get(root.toLowerCase()) ?? [] : [];
  if (rootEntries.length === 1) visit(root.toLowerCase());
  for (const key of adjacency.keys()) if (!finished.has(key)) visit(key);
  const reachableFromRoot = new Set();
  if (rootEntries.length === 1) {
    const todo = [root.toLowerCase()];
    while (todo.length) { const key = todo.pop(); if (reachableFromRoot.has(key)) continue; reachableFromRoot.add(key); for (const child of adjacency.get(key) ?? []) todo.push(child); }
  }
  const coverageKnown = available && typeof root === 'string' && (source.length === 0 ? root === '' : rootEntries.length === 1 && rootEntries[0].name === root && roots.length === 1 && roots[0] === rootEntries[0] && source.every(w => validIdentity(w) && reachableFromRoot.has(w.name.toLowerCase()))) && source.every(w => object(w) && Array.isArray(w.children) && w.children.every(name)) && ambiguous.size === 0 && !hasCycle;
  if (available && !coverageKnown) reasons.add('coverage_unknown');
  const status = (parentName, childName) => {
    if (!name(parentName) || !name(childName)) return 'unknown';
    const ps = byName.get(parentName.toLowerCase()) ?? [], cs = byName.get(childName.toLowerCase()) ?? [];
    if (ps.length > 1 || cs.length > 1 || ps.some(duplicate) || cs.some(duplicate)) return 'duplicate';
    if (ambiguous.has(childName.toLowerCase())) return 'duplicate';
    if (ps.length !== 1 || cs.length !== 1 || !validIdentity(ps[0]) || !validIdentity(cs[0]) || unknownIdentity || !r.complete_for_scope || hasTruncation || !coverageKnown) return 'unknown';
    const p = ps[0], c = cs[0];
    if (p.name !== parentName || c.name !== childName) return 'unknown';
    const facts = childrenFacts.get(p);
    if (!facts || !facts.valid || typeof c.panel_parent !== 'string') return 'unknown';
    const count = facts.counts.get(childName) ?? 0;
    if (count > 1) return 'duplicate';
    return count === 1 && c.panel_parent === parentName ? 'report_fields_consistent' : 'inconsistent';
  };
  let emitted_edges = 0;
  const widgets = [];
  for (const w of source.slice(0, maxWidgets)) {
    const children = object(w) && Array.isArray(w.children) ? w.children : null;
    const output = { path: raw(w, 'path'), name: raw(w, 'name'), class: raw(w, 'class'), panel_parent: raw(w, 'panel_parent'), slot_class: raw(w, 'slot_class'), offsets: raw(w, 'offsets'), is_variable: raw(w, 'is_variable'), children: children ? [] : raw(w, 'children'), children_truncated: false, edges: [] };
    if (!validIdentity(w) || (object(w) && Object.hasOwn(w, 'children') && !children) || !object(w) || typeof w.panel_parent !== 'string') reasons.add('unknown');
    if (children) for (const child of children) {
      if (emitted_edges >= maxEdges) { output.children_truncated = true; reasons.add('budget_edges'); break; }
      output.children.push(child);
      const s = status(w.name, child); output.edges.push({ source: 'children', parent_name: w.name ?? null, child_name: child, status: s });
      if (s !== 'report_fields_consistent') reasons.add(s);
      emitted_edges++;
    }
    if (object(w) && typeof w.panel_parent === 'string' && w.panel_parent !== '') {
      if (emitted_edges >= maxEdges) reasons.add('budget_edges');
      else {
        const s = status(w.panel_parent, w.name);
        output.edges.push({ source: 'panel_parent', parent_name: w.panel_parent, child_name: w.name ?? null, status: s });
        if (s !== 'report_fields_consistent') reasons.add(s);
        emitted_edges++;
      }
    }
    widgets.push(output);
  }
  if (hasTruncation && source.length <= maxWidgets) reasons.add('budget_edges');
  return { project, session, build, asset: r.asset, input_bytes, complete: reasons.size === 0, reasons: [...reasons], widgets, emitted_edges, limitations: [OFFLINE_TRUST_LIMITATION,
    'Only raw same-receipt name declarations are compared; cross-component references remain raw. panel_parent is the traversal parent name, not an independent GetParent or Slot parent check. Report field consistency does not establish runtime layout, visibility, event binding, or lifecycle.',
    'Missing, unmatched, unavailable, incomplete, or truncated data does not prove absence. Duplicate names, paths, or child declarations are ambiguous. Native traversal skips null children and revisited widgets; unreachable widgets and slot completeness are unknown, even with a complete report. Missing children arrays make coverage unknown, including for non-panel classes.',
    'Budgets bound input UTF-8 bytes and emitted widgets and raw parent/child declarations, not UE collection or JSON parsing memory; output budgets do not limit preprocessing, and other raw fields are not independently size-bounded.',
  ] };
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.widget.tree', view: 'full', operation: 'inspect', mode: 'single',
  budgetKeys: ["maxInputBytes","maxWidgets","maxEdges"],
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text }),
  execute: indexWidgetTree,
});
