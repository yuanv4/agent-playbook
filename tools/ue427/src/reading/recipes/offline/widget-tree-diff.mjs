import { defineOfflineRecipe } from './recipe.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';
import { indexWidgetTree } from './widget-tree-index.mjs';

const text = value => typeof value === 'string' && value.trim().length > 0;

/** Compare reported child path sequences, not widget identity or lifecycle. */
export function diffWidgetTrees({ project, asset, build, beforeSession, afterSession, before, after, maxInputBytes, maxWidgets, maxEdges, maxChanges }) {
  for (const n of [maxInputBytes, maxWidgets, maxEdges, maxChanges]) {
    if (!Number.isSafeInteger(n) || n < 0) throw new TypeError('invalid budget');
  }
  if (!text(asset) || typeof before !== 'string' || typeof after !== 'string') throw new TypeError('invalid asset or receipts');
  const input_bytes = Buffer.byteLength(before, 'utf8') + Buffer.byteLength(after, 'utf8');
  if (input_bytes > maxInputBytes) throw new RangeError('input byte budget exceeded');
  const index = (receipt, session) => indexWidgetTree({ project, session, build, receipt, maxInputBytes, maxWidgets, maxEdges });
  const left = index(before, beforeSession), right = index(after, afterSession);
  if (left.asset !== asset || right.asset !== asset) throw new TypeError('asset mismatch');
  const provenance = (result, receipt) => ({ project: result.project, asset: result.asset, build: result.build, session: result.session, request_id: JSON.parse(receipt).request_id, input_bytes: result.input_bytes, complete: result.complete, reasons: result.reasons });
  const groups = new Map(), folded = new Map();
  for (const [side, result] of [['before', left], ['after', right]]) for (const widget of result.widgets) {
    const path = widget.path;
    if (!text(path)) continue;
    if (!groups.has(path)) groups.set(path, { before: [], after: [] });
    groups.get(path)[side].push(widget);
    const key = path.toLowerCase();
    if (!folded.has(key)) folded.set(key, new Set());
    folded.get(key).add(path);
  }
  const paths = result => new Map(result.widgets.map(w => [w.name, w.path]));
  const leftPaths = paths(left), rightPaths = paths(right);
  const sequence = (widget, names) => widget.children.map(name => names.get(name));
  const nonAsciiIdentity = [left, right].some(result => result.widgets.some(widget =>
    (typeof widget.name === 'string' && /[^\x00-\x7f]/.test(widget.name)) ||
    (Array.isArray(widget.children) && widget.children.some(child => typeof child === 'string' && /[^\x00-\x7f]/.test(child)))
  ));
  const changes = [];
  let omitted = false, unknown = false;
  for (const [path, pair] of groups) {
    let reason;
    if (!left.complete || !right.complete) reason = 'incomplete_coverage';
    else if (nonAsciiIdentity) reason = 'non_ascii_identity';
    else if (pair.before.length !== 1 || pair.after.length !== 1) reason = 'unpaired_or_duplicate';
    else if (folded.get(path.toLowerCase()).size !== 1 || /[^\x00-\x7f]/.test(path)) reason = 'ambiguous_path';
    let a, b;
    if (!reason) {
      const [x, y] = [pair.before[0], pair.after[0]];
      if (!Array.isArray(x.children) || !Array.isArray(y.children) || x.children_truncated || y.children_truncated) reason = 'children_unknown';
      else {
        a = sequence(x, leftPaths); b = sequence(y, rightPaths);
        if ([...a, ...b].some(p => !text(p) || /[^\x00-\x7f]/.test(p) || folded.get(p.toLowerCase())?.size !== 1)) reason = 'ambiguous_child_path';
      }
    }
    const record = reason ? { path, status: 'unknown', reason } : {
      path, status: 'candidate_pair', comparison: a.length === b.length && a.every((p, i) => p === b[i]) ? 'report_sequence_same' : 'report_sequence_different', before_children: a, after_children: b,
    };
    if (reason) unknown = true;
    if (changes.length < maxChanges) changes.push(record); else omitted = true;
  }
  if (omitted) for (let i = 0; i < changes.length; i++) {
    if (changes[i].status === 'candidate_pair') changes[i] = { path: changes[i].path, status: 'unknown', reason: 'budget_changes' };
  }
  const reasons = [...new Set([...left.reasons, ...right.reasons, ...(unknown ? ['comparison_unknown'] : []), ...(omitted ? ['budget_changes'] : [])])];
  return { before: provenance(left, before), after: provenance(right, after), input_bytes, changes, complete: left.complete && right.complete && !unknown && !omitted, truncated: omitted || reasons.includes('budget_widgets') || reasons.includes('budget_edges'), reasons, limitations: [OFFLINE_TRUST_LIMITATION,
    'Exact widget paths are candidate pairs only, not proof of object identity. Each reported child name is resolved to its path within that receipt, then ordered path sequences are compared, not raw name sequences: the same name with a different path is different, while a different name with the same path is the same. These labels do not establish additions, removals, or unchanged runtime state.',
    'Missing widgets or children, incomplete coverage, aliases, cycles, duplicates and truncated output are unknown, never evidence of absence or no change. Missing children arrays remain unknown even for non-panel widgets. Non-ASCII identities are conservatively unknown.',
    'These offline observations do not establish native slot relationships, lifecycle, causality, temporal order, saves, or runtime behavior. Before and after are caller labels, not proof of chronology.',
    'maxInputBytes bounds combined accepted UTF-8 input bytes. maxWidgets and maxEdges are separate per-receipt output count limits; maxChanges limits output record count, not output bytes. These count budgets do not bound already allocated input, JSON parsing, or preprocessing and comparison work; they do not imply those resources are unlimited.',
  ] };
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.widget.tree-diff', view: 'full', operation: 'inspect', mode: 'pair',
  budgetKeys: ["maxInputBytes","maxWidgets","maxEdges","maxChanges"],
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text, before: observations[0].text, after: observations[1].text, beforeSession: observations[0].source.session, afterSession: observations[1].source.session }),
  execute: diffWidgetTrees,
});
