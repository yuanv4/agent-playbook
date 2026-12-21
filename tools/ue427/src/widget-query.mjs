import path from 'node:path';
import { readVerifiedBlueprintObservation } from './blueprint/blueprint-observation-internal.mjs';
import { indexWidgetTree } from './reading/recipes/offline/widget-tree-index.mjs';
import { OFFLINE_READ_BUILDS } from './contract/wire.mjs';

export const WIDGET_QUERY_LIMITS = Object.freeze({ maxInputBytes: 16 * 1024 * 1024, maxOutputBytes: 16384 });
const fields = ['name', 'path', 'class', 'is_variable', 'panel_parent', 'children', 'slot_present', 'slot_class', 'slot_values_supported', 'offsets', 'anchors', 'z_order', 'auto_size', 'stored_visibility', 'stored_visibility_source', 'stored_is_enabled', 'stored_is_enabled_source', 'cached_display_text', 'cached_display_text_omitted', 'text_omitted', 'value_source', 'stored_value', 'stored_value_omitted'];
const text = value => typeof value === 'string' && value.trim().length > 0;
const bytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8');

export function widgetQueryArguments(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new TypeError('Expected Widget query arguments');
  const keys = ['project', 'asset', 'session', 'build', 'requestId', 'receiptPath', 'widgetPath', 'maxOutputBytes'];
  if (Object.keys(args).some(key => !keys.includes(key)) || !keys.slice(0, 7).every(key => text(args[key]))) throw new TypeError('Expected receipt reference, explicit identity and exact widgetPath');
  if (!path.isAbsolute(args.receiptPath) || !OFFLINE_READ_BUILDS.includes(args.build)) throw new TypeError('Invalid receipt path or unsupported build');
  const maxOutputBytes = args.maxOutputBytes ?? WIDGET_QUERY_LIMITS.maxOutputBytes;
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 4096 || maxOutputBytes > 65536) throw new RangeError('maxOutputBytes must be between 4096 and 65536');
  return { ...args, maxOutputBytes };
}

export function queryWidgetReceipt(args, receipt) {
  const input = widgetQueryArguments(args);
  const { project, asset, session, build, requestId, receiptPath, widgetPath, maxOutputBytes } = input;
  const observation = { project, asset, session, build, receipt, maxInputBytes: WIDGET_QUERY_LIMITS.maxInputBytes };
  const { receipt: report } = readVerifiedBlueprintObservation(observation);
  if (report.request_id !== requestId) throw new TypeError('Receipt request identity mismatch');
  const widgets = report.umg_applicable === true && report.tree_available === true && Array.isArray(report.widgets) ? report.widgets : [];
  const matches = widgets.filter(widget => widget?.path === widgetPath);
  const tree = indexWidgetTree({ ...observation, maxWidgets: widgets.length, maxEdges: widgets.reduce((n, w) => n + (Array.isArray(w?.children) ? w.children.length : 0) + 1, 0) });
  const reasons = [...tree.reasons];
  if (report.umg_applicable === false) reasons.push('not_widget_blueprint');
  const status = matches.length === 1 ? 'found' : matches.length === 0 ? 'unmatched' : 'ambiguous';
  if (status !== 'found') reasons.push(status);
  const facts = {};
  if (status === 'found') {
    const widget = matches[0];
    for (const field of fields) {
      const omission = field === 'cached_display_text' ? (widget.cached_display_text_omitted ?? widget.text_omitted) : widget[`${field}_omitted`];
      facts[field] = omission !== undefined
        ? { state: 'omitted', reason: omission }
        : Object.hasOwn(widget, field) ? { state: 'present', value: widget[field] } : { state: 'missing' };
    }
  }
  const selected = status === 'found' ? tree.widgets.find(widget => widget.path === widgetPath) : undefined;
  const result = {
    identity: { project, asset, session, build, requestId }, receiptRef: { receiptPath, requestId },
    requestedScope: { widgetPath, view: 'full' }, status,
    coverage: { complete: false, umgApplicable: typeof report.umg_applicable === 'boolean' ? report.umg_applicable : 'unknown', treeAvailable: typeof report.tree_available === 'boolean' ? report.tree_available : 'unknown', treeComplete: tree.complete, reasons, reportCompleteForScope: report.complete_for_scope },
    selectedFacts: facts,
    adjacent: { edges: selected?.edges ?? [], root_widget: Object.hasOwn(report, 'root_widget') ? { state: 'present', value: report.root_widget } : { state: 'missing' } },
    source: { kind: 'asset_widget_tree', fields: `widgets[path=${JSON.stringify(widgetPath)}]`, reportScope: report.scope, limitations: report.limitations ?? [], omissions: report.omissions ?? [] },
    limitations: [...tree.limitations, 'Stored asset WidgetTree configuration only; not Slate, binding results, inherited effective visibility or PIE state. Receipt references are not authentication, authorization or asset versions.'],
  };
  if (status === 'found' && Object.values(facts).some(fact => fact.state === 'missing')) reasons.push('fields_missing');
  if (Object.values(facts).some(fact => fact.state === 'omitted')) reasons.push('fields_omitted');
  if (bytes(result) > maxOutputBytes) {
    for (const [field, fact] of Object.entries(facts).sort((a, b) => bytes(b[1]) - bytes(a[1]))) {
      if (bytes(result) <= maxOutputBytes) break;
      if (fact.state === 'present') facts[field] = { state: 'omitted', reason: 'output_budget' };
    }
    if (!reasons.includes('output_budget')) reasons.push('output_budget');
    if (bytes(result) > maxOutputBytes) result.adjacent = { state: 'omitted', reason: 'output_budget' };
  }
  if (bytes(result) > maxOutputBytes) throw new RangeError('Widget query metadata exceeds output budget; increase maxOutputBytes');
  return result;
}
