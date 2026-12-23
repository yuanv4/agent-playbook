import { createRequest, publicRequest } from '../request.mjs';
import { requestBody } from '../request-body.mjs';
import { discoverEdit } from '../edit-catalog.mjs';
import { queryIdentity } from '../query/compiler.mjs';
import { validateQuerySpec } from '../query/policy.mjs';
import { QUERY_VERSION, recipeQueryPlan } from './query-contract.mjs';
import { parseOfflineReceipt } from '../protocol.mjs';
import { runReadAnalysis } from '../read-analyses.mjs';
import { projectFacts, projectionHints } from '../read-projection.mjs';
import { queryWidgetReceipt } from '../widget-query.mjs';
import { queryReceipt } from '../receipt-query.mjs';
import { contents, recipes, readArguments, readCatalog, isOfflineRead, receiptKey, queryGapGuidance } from './registry.mjs';

export { readArguments, isOfflineRead } from './registry.mjs';
const bytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8');
const MAX_INPUT = 16 * 1024 * 1024;
const TRUST = 'Receipt references are unauthenticated historical observations. Identity agreement does not prove origin, freshness, current residency or edit safety.';
const nativeKeys = ['query', 'parameters', 'target', 'propertyNames', 'rowNames', 'sections', 'objectPaths', 'discover', 'readBudget', 'fieldSets', 'packagePath', 'recursive', 'assetClass', 'tagNames'];
function nativeSelection(request) { return Object.fromEntries(nativeKeys.filter(k => request[k] !== undefined).map(k => [k, request[k]])); }
export function planRead(input) {
  const args = readArguments(input);
  if (args.source?.operation === 'read_blueprint_structure') {
    const { project, operation, asset, session } = args.source;
    const [target] = asset.split('.');
    if (asset !== `${target}.${target.split('/').at(-1)}`) throw new TypeError('Invalid Blueprint source object path');
    return { args, offline: true, request: createRequest({ operation, project, asset: target, session }) };
  }
  if (args.structureTool) return { args, offline: false, structureTool: args.structureTool, params: args.params };
  const offline = isOfflineRead(args);
  if (offline && args.action !== 'validate_query') return { args, offline };
  const spec = contents[args.content];
  if (spec.native) return { args, offline: false, native: true, request: createRequest({ operation: spec.operation, project: args.project, asset: args.target, session: args.session }) };
  if (args.content === 'cpp.query') {
    const ir = validateQuerySpec(args.query);
    return { args, offline, request: { operation: 'cpp', view: 'query', project: args.project, asset: args.target, session: args.session }, queryPlan: { version: QUERY_VERSION, recipeId: 'cpp.query', queryHash: ir.queryHash ?? queryIdentity(args.query), spec: args.query } };
  }
  const wire = { operation: spec.operation, view: spec.view, project: args.project, asset: args.target, session: args.session };
  if (spec.operation === 'read') {
    const s = args.subject ?? { kind: 'object' };
    wire.target = { kind: s.kind, ...(s.objectPath === undefined ? {} : { object_path: s.objectPath }), ...(s.expectedClass === undefined ? {} : { expected_class: s.expectedClass }), ...(s.rowName === undefined ? {} : { row_name: s.rowName }) };
    wire.propertyNames = args.fields;
    wire.discover = args.action === 'discover';
    wire.readBudget = { max_depth: args.budget?.maxDepth ?? 8, max_elements: args.budget?.maxElements ?? 2048, max_bytes: args.budget?.maxBytes ?? 262144 };
  } else {
    if (spec.fields) wire.propertyNames = args.fields;
    if (spec.rows) wire.rowNames = args.rows;
    if (spec.fieldSets) wire.fieldSets = recipes[args.recipe]?.fieldSets ?? spec.fieldSets;
    if (spec.operation === 'inspect_niagara') { wire.sections = args.selector?.sections; wire.objectPaths = args.selector?.objectPaths; }
  }
  const recipeId = args.recipe ?? args.content;
  return { args, offline, request: createRequest(wire), queryPlan: recipeQueryPlan(recipeId) };
}
const contentByKind = Object.freeze({ data_asset: 'data.asset', data_table: 'data.rows', material: 'material.graph', material_instance: 'material.overrides' });
function sourceArguments(args, report) {
  if (report.operation === 'query') report = report.result;
  if (!args.inferContent || !contentByKind[report.asset_kind]) return args;
  const content = contentByKind[report.asset_kind];
  if (content === 'data.asset' && args.rows !== undefined) throw new TypeError('DataAsset does not accept rows');
  if (args.cursor && args.cursor.content !== content) throw new TypeError('Cursor content does not match source asset kind');
  return { ...args, content };
}
function reference(report, receiptPath, request) {
  return { receiptPath, project: report.project, asset: report.asset, session: report.session, build: report.build_id, requestId: report.request_id, operation: request.operation, view: request.view, selection: nativeSelection(request) };
}
const blueprintCollections = ['graphs', 'widgets', 'animations', 'widget_animation_structure', 'generated_functions', 'contract_members', 'variables', 'authored_variables', 'authored_function_graphs'];
function selectedReport(report, selected) {
  return Object.fromEntries(Object.entries(report).map(([key, value]) => [key, blueprintCollections.includes(key) && !selected.includes(key) ? { state: 'not_selected' } : value]));
}
function rawFacts(report, content) {
  switch (content) {
    case 'cpp.query': return report.result;
    case 'properties': return report.read;
    case 'blueprint.defaults': return report.defaults;
    case 'data.asset': case 'data.rows': return report.data;
    case 'material.graph': case 'material.overrides': return report.material;
    case 'niagara.structure': return report.niagara;
    case 'world.actors': return report.world;
    case 'registry.discovery': return report.discovery;
    case 'registry.subpaths': return report.cached_subpaths;
    case 'blueprint.graphs': return selectedReport(report, ['graphs']);
    case 'blueprint.variables': return selectedReport(report, ['authored_variables', 'variables', 'contract_members']);
    case 'blueprint.functions': return selectedReport(report, ['generated_functions', 'contract_members', 'authored_function_graphs']);
    case 'widget.tree': return selectedReport(report, ['widgets']);
    case 'widget.animations': return selectedReport(report, ['animations', 'widget_animation_structure']);
    default: return report;
  }
}
function choose(records, key, value) {
  if (!Array.isArray(records)) return { status: 'unavailable', records: [] };
  const matches = records.filter(r => r?.[key] === value);
  return { status: matches.length === 1 ? 'found' : matches.length ? 'ambiguous' : 'unmatched', records: matches.length === 1 ? matches : [] };
}
function absentSelection(name, report, kind, matches = value => value === name) {
  if (report[`unmatched_${kind}_names`]?.some(matches)) return { name, state: 'missing', reason: 'provider_unmatched' };
  if (report[`unexamined_${kind}_names`]?.some(matches)) return { name, state: 'unexamined', reason: 'provider_unexamined' };
  const requested = report[`requested_${kind}_names`];
  if (Array.isArray(requested) && requested.length && !requested.some(matches)) return { name, state: 'not_selected', reason: 'not_in_source_selection' };
  return { name, state: 'unavailable', reason: 'not_recorded_by_provider' };
}
// Data and Blueprint defaults use case-insensitive names. Exact property reads do not.
function selectRecords(records, names, report, kind = 'property') {
  if (!Array.isArray(records)) return names.map(name => ({ name, state: 'unavailable', reason: 'provider_collection_unavailable' }));
  const byName = new Map();
  for (const record of records) {
    if (typeof record?.name !== 'string') continue;
    const key = record.name.toLowerCase();
    byName.set(key, byName.has(key) ? null : record);
  }
  return names.map(name => {
    const key = name.toLowerCase();
    const match = byName.get(key);
    if (match === null) return { name, state: 'ambiguous', reason: `duplicate_${kind}_identity` };
    return match ?? absentSelection(name, report, kind, value => value.toLowerCase() === key);
  });
}
function selectFacts(args, report, raw, text, source, historical) {
  const q = args.selector;
  const common = { project: source.project, asset: source.asset, session: source.session, build: source.build, requestId: source.requestId, receiptPath: source.receiptPath, maxOutputBytes: args.maxOutputBytes };
  if (args.content === 'widget.tree' && q?.widgetPath) {
    const query = queryWidgetReceipt({ ...common, widgetPath: q.widgetPath }, text ?? JSON.stringify(report));
    return { ...raw, widgets: query.status === 'found' ? raw.widgets.filter(w => w?.path === q.widgetPath) : [], selection: query };
  }
  if (args.content === 'blueprint.graphs' && q?.graphPath) {
    const query = queryReceipt({ ...common, domain: 'graph', ...q }, text ?? JSON.stringify(report));
    const graph = choose(raw.graphs, 'path', q.graphPath);
    let records = graph.records;
    if (q.nodePath && records.length) {
      const node = choose(records[0].nodes, 'path', q.nodePath);
      const pinKey = id => typeof id === 'string' ? id.replaceAll('-', '').toLowerCase() : id;
      const nodes = q.pinId && node.records.length ? [{ ...node.records[0], pins: query.status === 'found' ? node.records[0].pins.filter(pin => pin && pinKey(pin.id) === pinKey(q.pinId)) : [] }] : node.records;
      records = [{ ...records[0], nodes }];
    }
    return { ...raw, graphs: records, selection: query };
  }
  if (args.content === 'properties' && raw) {
    const wanted = args.fields;
    const records = Array.isArray(raw.fields) ? raw.fields : [];
    return { ...raw, fields: wanted ? wanted.map(name => records.find(f => f.name === name) ?? absentSelection(name, { requested_property_names: raw.requested_fields, unexamined_property_names: raw.budget_exhausted ? raw.requested_fields : [] }, 'property')) : records };
  }
  if (args.content === 'niagara.structure' && q && raw && historical) {
    const selected = { ...raw };
    const sections = q.sections ?? report.requested_sections ?? ['system', 'emitters', 'renderers'];
    const acquired = report.requested_sections ?? ['system', 'emitters', 'renderers'];
    const keys = ['emitters', 'renderers', 'scripts', 'graphs'];
    const requested = new Set(report.requested_object_paths.map(path => path.toLowerCase()));
    const unmatched = new Set(report.unmatched_object_paths.map(path => path.toLowerCase()));
    const records = q.objectPaths && keys.flatMap(key => Array.isArray(raw[key]) ? raw[key] : []);
    const reachable = q.objectPaths?.map(path => {
      const key = path.toLowerCase();
      const matches = records.filter(record => record?.path?.toLowerCase() === key);
      // A standalone script or emitter also appears in its own detail array.
      if (raw.path?.toLowerCase() === key && !matches.some(record => record.class === raw.class)) matches.push(raw);
      let state;
      if (matches.length > 1) state = 'ambiguous';
      else if (unmatched.has(key)) state = 'unmatched';
      else if (matches.length || requested.has(key)) state = 'found';
      else state = requested.size ? 'not_acquired' : 'unmatched';
      const includeChildren = matches[0]?.class === '/Script/Niagara.NiagaraEmitter' || (!matches.length && requested.has(key));
      return { path, key, state, includeChildren };
    });
    // A native emitter filter can include child scripts without emitting the parent.
    const replay = reachable && requested.size > 0 && [...requested].every(key =>
      unmatched.has(key) || reachable.some(item => item.key === key && item.state === 'found'));
    for (const key of keys) {
      if (!sections.includes(key)) selected[key] = { state: 'not_selected' };
      else if (!acquired.includes(key)) selected[key] = { state: 'not_acquired', reason: 'not_in_source_selection' };
      else if (reachable && !replay && Array.isArray(raw[key])) selected[key] = raw[key].filter(record => {
        const path = record?.path?.toLowerCase();
        return reachable.some(item => item.state === 'found' && (path === item.key || item.includeChildren && (path?.startsWith(`${item.key}.`) || path?.startsWith(`${item.key}:`))));
      });
    }
    const systemKeys = [...new Set([...contents['niagara.structure'].fieldSets.system, ...(report.requested_field_sets?.system ?? []), 'emitter_handles', 'emitter_handles_available'])];
    if (!sections.includes('system')) {
      for (const key of systemKeys) if (Object.hasOwn(selected, key)) selected[key] = { state: 'not_selected' };
    } else if (!acquired.includes('system')) {
      for (const key of systemKeys) selected[key] = { state: 'not_acquired', reason: 'not_in_source_selection' };
    }
    selected.selection = { sections, ...(reachable ? { objectPaths: reachable.map(({ path, state }) => ({ path, state })) } : {}) };
    return selected;
  }
  if (args.content === 'data.rows' && raw && (args.rows || args.fields)) {
    const rows = args.rows ? selectRecords(raw.rows, args.rows, report, 'row') : raw.rows;
    return { ...raw, rows: rows?.map(row => args.fields && Array.isArray(row?.properties) ? { ...row, properties: selectRecords(row.properties, args.fields, report) } : row) };
  }
  if (args.content === 'data.asset' && raw && args.fields) return { ...raw, properties: selectRecords(raw.properties, args.fields, report) };
  if (args.content === 'blueprint.defaults' && raw && args.fields && (historical || args.projection)) {
    const selected = object => object && { ...object, properties: selectRecords(object.properties, args.fields, report) };
    return { ...raw, cdo: selected(raw.cdo), components: raw.components?.map(c => ({ ...c, effective_template: selected(c.effective_template) })) };
  }
  if (args.content === 'blueprint.variables' && historical) return { ...raw, graphs: { state: 'not_selected' }, generated_functions: { state: 'not_selected' } };
  if (args.content === 'widget.animations' && q?.animationPath) {
    const structure = report.widget_animation_structure;
    const authored = structure?.authored ?? [], generated = structure?.generated ?? [];
    const structural = [...authored, ...generated].filter(a => a.path === q.animationPath);
    const legacy = (report.animations ?? []).filter(a => a.movie_scene_path === q.animationPath);
    const count = structural.length || legacy.length;
    const status = count === 1 ? 'found' : count ? 'ambiguous' : 'unmatched';
    return { ...raw, animations: status === 'found' ? legacy : [], ...(structure ? { widget_animation_structure: { ...structure, authored: status === 'found' ? authored.filter(a => a.path === q.animationPath) : [], generated: status === 'found' ? generated.filter(a => a.path === q.animationPath) : [] } } : {}), selection: { status } };
  }
  if (args.content === 'world.actors' && q) {
    const levels = q.levelPath ? choose(raw?.levels, 'object_path', q.levelPath) : { status: 'found', records: raw?.levels ?? [] };
    let status = levels.status;
    let selected = levels.records;
    if (q.actorPath) {
      const actor = choose(selected.flatMap(l => l.actors ?? []), 'object_path', q.actorPath);
      status = actor.status;
      selected = selected.filter(l => l.actors?.some(a => a.object_path === q.actorPath)).map(l => ({ ...l, actors: actor.records }));
      if (q.componentPath && actor.records.length) {
        const component = choose(actor.records[0].components, 'object_path', q.componentPath);
        status = component.status;
        selected = selected.map(l => ({ ...l, actors: l.actors.map(a => ({ ...a, components: component.records })) }));
      }
    }
    return { ...raw, levels: selected, selection: { status } };
  }
  return raw;
}
function outputHints(payload, original, args) {
  const projected = args.projection;
  const hints = [];
  for (const hint of projectionHints(projected ? payload.value : original)) {
    let pointer = hint.pointer;
    const window = projected && payload.selection?.window;
    if (window?.unit === 'items' && pointer.startsWith('/')) {
      const tokens = pointer.slice(1).split('/');
      tokens[0] = String(Number(tokens[0]) + window.offset);
      pointer = `/${tokens.join('/')}`;
    }
    const entry = { ...hint, pointer: (projected?.pointer ?? '') + pointer, ...(hint.pointer === '' && window ? { length: window.total } : {}) };
    if (bytes([...hints, entry]) > 1024) break;
    hints.push(entry);
  }
  return hints;
}
// Measure the collection once. The unpaged response can fit even when a page
// with cursor metadata would not. Stop as soon as both budgets are exceeded.
function pageCollection(result, args, payload, key, records) {
  const start = args.cursor?.offset ?? 0;
  if (start > records.length) throw new TypeError('cursor offset exceeds source collection');
  const withRecords = items => key === null ? items : { ...payload, [key]: items };
  result.facts[args.content] = withRecords([]);
  const fullBudget = args.cursor ? -1 : args.maxOutputBytes - bytes(result);
  const page = result.output.page = { collection: key, offset: start, returned: 0, total: records.length };
  // The empty page includes [] and one digit for returned. Reserve cursor and recovery space.
  const pageBudget = args.maxOutputBytes - bytes(result) + 1 - 768;
  let scannedBytes = 0, selectedBytes = 0;
  for (let i = start; i < records.length; i++) {
    scannedBytes += bytes([records[i]]) - 2 + (i === start ? 0 : 1);
    if (scannedBytes + String(page.returned + 1).length <= pageBudget) {
      selectedBytes = scannedBytes;
      page.returned++;
    } else if (scannedBytes > fullBudget) break;
  }
  if (scannedBytes <= fullBudget) {
    result.facts[args.content] = payload;
    delete result.output.page;
    return;
  }
  let index = start + page.returned;
  if (!page.returned && index < records.length) {
    result.output.omissions.push({ index, reason: 'record_exceeds_output_budget' });
    index++;
  }
  if (index < records.length) {
    result.nextCursor = { content: args.content, offset: index, requestId: result.source.requestId, receiptKey: receiptKey({ ...args, source: result.source }) };
    result.output.omissions.push({ content: args.content, collection: key, reason: 'page_remaining', remaining: records.length - index });
  }
  if (bytes(result) + selectedBytes > args.maxOutputBytes) {
    result.facts[args.content] = { state: 'omitted', reason: 'output_budget', sourceAvailable: true };
    result.output.omissions.push({ content: args.content, reason: 'metadata_exceeds_output_budget' });
    delete result.nextCursor;
  } else {
    result.facts[args.content] = withRecords(records.slice(start, start + page.returned));
  }
}
function pageResult(result, args, original) {
  const payload = result.facts[args.content];
  const nativeOmissions = result.output.omissions.length;
  const preferred = ({ properties: 'fields', 'data.rows': 'rows', 'data.asset': 'properties', blueprint: 'graphs', 'blueprint.graphs': 'graphs', 'blueprint.variables': 'authored_variables', 'blueprint.functions': 'generated_functions', 'widget.tree': 'widgets', 'widget.animations': 'animations', 'world.actors': 'levels', 'material.graph': 'expressions', 'niagara.structure': 'emitters', 'registry.discovery': 'assets', 'registry.subpaths': 'paths' })[args.content];
  const key = Array.isArray(payload) ? null : Array.isArray(payload?.[preferred]) ? preferred : undefined;
  const records = key === null ? payload : key === undefined ? undefined : payload[key];
  if (records) {
    pageCollection(result, args, payload, key, records);
  } else {
    if (args.cursor) throw new TypeError('This content has no pageable collection');
    if (bytes(result) > args.maxOutputBytes) {
      result.facts[args.content] = { state: 'omitted', reason: 'output_budget', sourceAvailable: true };
      result.output.omissions.push({ content: args.content, reason: 'output_budget' });
    }
  }
  if (result.output.omissions.length > nativeOmissions) {
    result.output.complete = false;
    delete result.nextProjection;
    result.recovery = contents[args.content].analysis
      ? { automaticRetry: false, nextAction: 'Pass source and relatedSources unchanged with smaller selector algorithm budgets or a higher maxOutputBytes. Analysis results are atomic and do not support cursors.' }
      : result.nextCursor
        ? { automaticRetry: false, nextAction: 'Pass source unchanged with nextCursor and preserve content and selections. Use projection for records marked oversized.' }
        : { automaticRetry: false, nextAction: 'Pass source unchanged. Choose an exact projection from availableProjections; use offset and limit for strings or arrays. Retain the same offset and reduce limit if that window is omitted. Preserve content and selections. maxOutputBytes accepts up to 65536.', availableProjections: outputHints(payload, original, args) };
    while (result.recovery.availableProjections?.length && bytes(result) > args.maxOutputBytes) result.recovery.availableProjections.pop();
  } else if (result.nextProjection) {
    result.recovery = { automaticRetry: false, nextAction: 'Pass source unchanged with the same content and selections, using nextProjection as projection for the next window.' };
    if (bytes(result) > args.maxOutputBytes) delete result.recovery;
    return result;
  } else return result;
  if (bytes(result) > args.maxOutputBytes) throw new RangeError('Read identity and source metadata exceed maxOutputBytes; narrow the original acquisition or increase maxOutputBytes');
  return result;
}
export function projectRead(args, report, source, text, historical = false, payloadOverride) {
  if (report.operation === 'query' && args.content !== 'cpp.query') {
    report = { ...report.result, query: report.query, ...(report.autoMaintenance ? { autoMaintenance: report.autoMaintenance } : {}) };
    text = undefined; // Graph/widget selectors need the inner report, never the outer envelope.
  }
  if (['data.asset', 'data.rows', 'material.graph', 'material.overrides'].includes(args.content) && contentByKind[report.asset_kind] !== args.content) return boundedFailure({ content: args.content, status: 'not_applicable', identity: { project: report.project, asset: report.asset, session: report.session, build: report.build_id, requestId: report.request_id }, source, freshness: historical ? 'historical' : 'observed_during_request', facts: { [args.content]: { state: 'not_applicable', observedAssetKind: report.asset_kind } }, recovery: { automaticRetry: false, nextContent: contentByKind[report.asset_kind], nextAction: 'Pass source unchanged and set content to nextContent.' } }, args);
  const payload = contents[args.content].analysis ? payloadOverride : rawFacts(report, args.content);
  const selected = payload === undefined ? { state: 'unavailable', reason: 'provider_payload_absent' } : contents[args.content].analysis ? payload : selectFacts(args, report, payload, text, source, historical);
  const projected = args.projection ? projectFacts(selected, args.projection) : undefined;
  const result = {
    identity: { project: report.project, asset: report.asset ?? source.asset, session: report.session, build: report.build_id, requestId: report.request_id },
    action: args.action, content: args.content,
    selection: { fields: args.fields, rows: args.rows, subject: args.subject, selector: args.selector, projection: args.projection },
    facts: { [args.content]: projected?.facts ?? selected },
    ...(projected?.nextProjection ? { nextProjection: projected.nextProjection } : {}),
    source,
    ...(args.relatedSources ? { relatedSources: args.relatedSources } : {}),
    observation: Object.fromEntries(Object.entries(report).filter(([key]) => !['project', 'asset', 'session', 'build_id', 'request_id', 'scope', 'report_version', 'complete_for_scope', 'limitations', 'result', 'read', 'data', 'defaults', 'material', 'niagara', 'world', 'registry', 'static_mesh', 'discovery', 'cached_subpaths', 'graphs', 'widgets', 'animations', 'widget_animation_structure', 'generated_functions', 'contract_members', 'variables', 'authored_variables', 'authored_function_graphs'].includes(key))),
    coverage: { scope: report.scope, reportVersion: report.report_version, completeForScope: report.complete_for_scope, partial: report.partial ?? report.read?.partial ?? payload?.partial, unordered: report.read?.unordered, budgetExhausted: report.read?.budget_exhausted, omissions: report.omissions, notSelected: Object.keys(contents).filter(id => id !== args.content && !contents[id].analysis), analyses: contents[args.content].analysis ? 'only_selected_analysis_requested' : 'not_selected', acquisitionBudget: report.read?.budget, outputSelectionReducesAcquisition: false },
    freshness: historical ? 'historical' : 'observed_during_request',
    limitations: [TRUST, ...(Array.isArray(report.limitations) ? report.limitations : [])],
    output: { maxBytes: args.maxOutputBytes, complete: true, omissions: [] },
  };
  if (args.content === 'properties' && payload?.fields?.some(field => field.state === 'missing' || field.state === 'omitted' || field.state === 'unexamined')) result.recovery = { automaticRetry: false, nextAction: 'Discover the resident target schema and choose available fields explicitly.', suggestedCall: { action: 'discover', project: args.project, target: args.target, content: 'properties', ...(args.subject ? { subject: args.subject } : {}) }, ...(payload.fields.some(field => field.state === 'missing') ? queryGapGuidance : {}) };
  return pageResult(result, args, selected);
}
function blueprintStructure(args, report, source, historical) {
  const { project, asset, session, build, requestId, receiptPath } = source;
  const { scope, asset_kind, blueprint_object_path, parent_class, dirty, target_was_resident, target_load_attempted,
    target_loaded_by_request, dependency_load_side_effects_possible, saved, truncated, complete_for_scope,
    variables, graphs, widget_tree, widget_animations, component_templates } = report;
  const identity = { project, asset, session, build, requestId };
  const summary = { scope, asset_kind, blueprint_object_path, parent_class, dirty, target_was_resident,
    target_load_attempted, target_loaded_by_request, dependency_load_side_effects_possible, saved, truncated, complete_for_scope };
  const payload = { ...summary, variables, graphs, widget_tree, widget_animations, component_templates };
  const result = { content: args.content, status: 'ok', freshness: historical ? 'historical' : 'live', identity, source, receiptPath,
    ...(historical && { limitations: [TRUST] }), facts: { [args.content]: payload },
    coverage: { completeForScope: complete_for_scope, omissions: report.omissions },
    output: { maxBytes: args.maxOutputBytes, complete: complete_for_scope, omissions: [] } };
  if (!complete_for_scope) result.output.omissions.push({ state: 'omitted', reason: 'native_structure_limit' });
  if (args.projection) {
    const projected = projectFacts(payload, args.projection);
    result.facts[args.content] = projected.facts;
    if (projected.nextProjection) result.nextProjection = projected.nextProjection;
    return pageResult(result, args, payload);
  }
  if (bytes(result) <= args.maxOutputBytes) return result;

  // A graph can exceed the largest allowed response. Keep paths to its nodes and pins reachable.
  result.output.complete = false;
  result.output.omissions.push({ state: 'omitted', reason: 'output_budget', fields: ['graphs', 'variables', 'widget_tree', 'widget_animations', 'component_templates'] });
  result.facts[args.content] = summary;
  const collections = { '/variables': variables.length, '/graphs': graphs.length };
  if (widget_tree) {
    collections['/widget_tree/widgets'] = widget_tree.widgets.length;
    collections['/widget_tree/edges'] = widget_tree.edges.length;
  }
  if (widget_animations) collections['/widget_animations/animations'] = widget_animations.animations.length;
  if (component_templates) collections['/component_templates/nodes'] = component_templates.nodes.length;
  result.recovery = { automaticRetry: false, nextAction: 'Pass source unchanged with projection {pointer,offset,limit}. Use an array path below, or append /0/pins to a nodes path for one node. Reduce limit for large records.', collections };
  result.graphIndex = graphs.map(({ name, guid, nodes }, i) => ({ name, guid, count: nodes.length, pointer: `/graphs/${i}/nodes` }));
  if (bytes(result) > args.maxOutputBytes) {
    delete result.graphIndex;
    result.recovery.nextAction += ' For a graph name, pass projection {pointer:"/graphs/0/name"} with its zero-based index.';
  }
  return boundedFailure(result, args);
}

function truncateUtf8(value, maxBytes) {
  if (typeof value !== 'string' || maxBytes <= 0) return '';
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
  const suffix = ' [truncated]';
  const limit = Math.max(0, maxBytes - Buffer.byteLength(suffix, 'utf8'));
  let slice = Buffer.from(value, 'utf8').subarray(0, limit).toString('utf8');
  while (slice.length > 0 && (slice.endsWith('\uFFFD') || Buffer.byteLength(slice, 'utf8') > limit)) {
    slice = slice.slice(0, -1);
  }
  return slice + suffix;
}

function boundedFailure(result, args) {
  if (bytes(result) <= args.maxOutputBytes) return result;
  const innerRecovery = result.error?.recovery ?? result.recovery;
  const explicitOutcome = typeof innerRecovery?.outcome === 'string' ? innerRecovery.outcome : undefined;
  const unknownOutcome = explicitOutcome !== undefined
    ? explicitOutcome === 'unknown'
    : innerRecovery?.publication === 'published' || innerRecovery?.publication === 'uncertain';
  const disallowReplay = unknownOutcome
    || innerRecovery?.replayAllowed === false
    || innerRecovery?.publication === 'published'
    || innerRecovery?.mayHaveModifiedAsset === true;
  const requestId = result.error?.requestId ?? result.requestId ?? result.source?.requestId;
  const session = result.error?.session ?? result.session ?? result.source?.session ?? args.session;
  const project = result.error?.project ?? result.source?.project ?? args.project;
  const receiptPath = result.error?.receiptPath ?? result.receiptPath ?? result.source?.receiptPath;
  const nonReplayNextAction = truncateUtf8(
    typeof innerRecovery?.nextAction === 'string' && innerRecovery.nextAction.trim()
      ? innerRecovery.nextAction
      : 'Inspect the original receipt and Editor state before explicitly deciding whether a new request is safe. Do not replay automatically.',
    256
  );

  const compact = unknownOutcome
    ? {
      content: args.content,
      status: 'failed',
      error: {
        code: result.error?.code ?? 'outcome_unknown',
        message: 'Published request outcome is unknown; diagnostic truncated to fit maxOutputBytes. Do not replay; look up the original request with ue427_lookup.',
        recovery: {
          publication: innerRecovery?.publication ?? 'published',
          outcome: 'unknown',
          mayHaveModifiedAsset: Boolean(innerRecovery?.mayHaveModifiedAsset),
          replayAllowed: false,
          nextAction: 'Use ue427_lookup with the original project, session, and requestId. Do not replay.',
        },
      },
      output: { complete: false, omissions: [{ state: 'omitted', reason: 'output_budget', fields: ['diagnostic', 'report', 'source'] }] },
      recovery: {
        automaticRetry: false,
        outcome: 'unknown',
        replayAllowed: false,
        nextAction: 'Use ue427_lookup with the original project, session, and requestId. Do not replay a published request.',
      },
    }
    : {
      content: args.content,
      status: 'failed',
      error: {
        code: explicitOutcome ? (result.error?.code ?? 'read_failed') : 'output_budget',
        message: explicitOutcome
          ? `Request failed with outcome=${explicitOutcome}; diagnostic truncated to fit maxOutputBytes.`
          : 'Failure identity, source or diagnostic exceeds maxOutputBytes.',
        ...(explicitOutcome || disallowReplay ? {
          recovery: {
            ...(innerRecovery?.publication ? { publication: innerRecovery.publication } : {}),
            ...(explicitOutcome ? { outcome: explicitOutcome } : {}),
            ...(typeof innerRecovery?.mayHaveModifiedAsset === 'boolean' ? { mayHaveModifiedAsset: innerRecovery.mayHaveModifiedAsset } : {}),
            ...(disallowReplay ? { replayAllowed: false, nextAction: nonReplayNextAction } : (typeof innerRecovery?.replayAllowed === 'boolean' ? { replayAllowed: innerRecovery.replayAllowed } : {})),
          },
        } : {}),
      },
      output: { complete: false, omissions: [{ state: 'omitted', reason: 'output_budget', fields: ['diagnostic', 'source'] }] },
      recovery: {
        automaticRetry: false,
        ...(explicitOutcome ? { outcome: explicitOutcome } : {}),
        ...(disallowReplay ? { replayAllowed: false } : {}),
        nextAction: disallowReplay
          ? nonReplayNextAction
          : 'Increase maxOutputBytes and pass the unchanged original arguments explicitly.',
      },
    };

  const attach = (key, value) => {
    if (value === undefined) return;
    compact.error[key] = value;
    if (bytes(compact) > args.maxOutputBytes) delete compact.error[key];
  };
  attach('requestId', requestId);
  attach('session', session);
  attach('project', project);
  if (typeof receiptPath === 'string') {
    compact.error.receiptPath = receiptPath;
    if (bytes(compact) > args.maxOutputBytes) {
      delete compact.error.receiptPath;
      const remaining = args.maxOutputBytes - bytes(compact) - 96;
      if (remaining > 32) {
        compact.error.receiptPath = truncateUtf8(receiptPath, remaining);
        compact.error.receiptPathTruncated = true;
        if (bytes(compact) > args.maxOutputBytes) {
          delete compact.error.receiptPath;
          delete compact.error.receiptPathTruncated;
        }
      }
    }
  }
  return compact;
}
function recovery(args, error, queryPlan) {
  const artifactIssue = !args.source && ['query_artifact_unavailable', 'query_artifact_ambiguous', 'query_artifact_mismatch', 'query_runtime_mismatch'].includes(error.code);
  const structure = artifactIssue && ['blueprint', 'blueprint.functions', 'blueprint.defaults', 'widget.tree', 'widget.animations'].includes(args.content);
  const preparation = error.code === 'query_artifact_unavailable' && queryPlan && {
    recipeId: queryPlan.recipeId, queryHash: queryPlan.queryHash,
    repositoryPreview: queryPlan.spec ? 'node tools/ue427/dev/prepare-query.mjs --request <ue427-read.json>' : 'node tools/ue427/dev/prepare-query.mjs --recipe ' + queryPlan.recipeId,
    requiresBuildApproval: true, requiresSeparateTrust: true,
  };
  const nextAction = artifactIssue
    ? 'Check the query manifest, DLL and session independently of bridge deployment. A missing query does not require restarting the Editor.' +
      (preparation ? ' With a session-query-v2 bridge and no static manifest, pass the absolute build evidence path as queryCandidate on ue427_native mode=query after host approval.' : '') +
      (structure ? ' If authored structure answers the question, call ue427_load with content=blueprint.structure separately after host approval. Coverage differs.' : '')
    : error.code === 'approval_denied'
      ? 'No native query approval was granted. Do not retry or seek approval through another channel automatically.'
    : error.nativeError === 'query_session_approval_required'
      ? 'Check the MCP host and bridge session. A changed or revoked query requires a fresh user approval in the host.'
    : error.nativeError === 'query_manifest_untrusted'
      ? 'The manifest no longer matches the approved digest. Check the staged file and session. A replacement needs independent review and explicit approval.'
    : error.nativeError === 'query_trust_not_configured'
      ? 'Check bridge preflight for query_trust. A bridge without session query support needs a one-time upgrade or its existing pinned static manifest.'
    : error.nextAction ?? (args.source
    ? 'Check the unchanged source reference and expected identity, or acquire a new receipt explicitly.'
    : error.nativeError === 'level_not_resident'
      ? 'The target is a .umap level that is not currently open/resident in the Editor. Open the map in the Editor first, then retry ue427_load with content="blueprint.structure" and the map long package path.'
      : error.nativeError === 'level_script_blueprint_absent'
        ? 'The resident .umap level has no LevelScriptBlueprint authored on its PersistentLevel.'
        : args.content === 'blueprint.structure'
          ? 'Inspect the result and bridge status before explicitly requesting another read; loading can have side effects.'
          : 'Check discovery and bridge status. If the asset is not resident, open it explicitly in the Editor before a new read.');
  return { content: args.content, status: 'failed', error: Object.fromEntries(Object.entries({ code: error.code ?? 'read_failed', diagnostic: error.diagnostic, message: error.message, requestId: error.requestId, session: error.session, receiptPath: error.receiptPath, nativeError: error.nativeError, report: error.report, recovery: error.recovery }).filter(([, value]) => value !== undefined)), recovery: { automaticRetry: false, ...(args.content === 'blueprint.structure' ? {} : queryGapGuidance), nextAction,
    ...(preparation ? { preparation } : {}),
    ...(structure ? { suggestedCall: { content: 'blueprint.structure', project: args.project, target: args.target, ...(args.session ? { session: args.session } : {}) }, requiresLoadApproval: true } : {}),
    ...(args.content === 'properties' && !args.source && error.code !== 'approval_denied' ? { suggestedCall: { project: args.project, target: args.target, action: 'discover', ...(args.subject ? { subject: args.subject } : {}) } } : {}) }, ...(args.source ? { source: args.source, freshness: 'historical' } : {}) };
}
export async function executeRead(plan, { acquire, readReceipt, prepareQuery }, { signal } = {}) {
  const { args } = plan;
  signal?.throwIfAborted();
  if (args.action === 'validate_edit') {
    const request = publicRequest('ue427_edit', args.edit);
    requestBody(request);
    return { action: 'validate_edit', status: 'valid', scope: 'request_syntax_only', editAction: args.edit.action,
      published: false, liveStateChecked: false, ...(request.batch && { operations: request.batch.operations.length,
        expectedDirty: request.batch.expectedDirty, compileAfter: request.batch.compileAfter }) };
  }
  if (args.action === 'discover' && !args.target && !args.source) {
    if (args.editAction) return discoverEdit(args);
    const catalog = readCatalog(args.catalogContent);
    if (bytes(catalog) <= args.maxOutputBytes) return catalog;
    return { action: 'discover', freshness: 'offline_catalog', contents: catalog.contents.map(({ id, availability }) => ({ id, availability })), recipes: Object.keys(catalog.recipes), output: { complete: false, omissions: [{ state: 'omitted', reason: 'output_budget', fields: ['parameter_schemas', 'examples', 'recipe_fields'] }] }, recovery: { automaticRetry: false, nextAction: 'Discover with a specific content and maxOutputBytes:65536 for its complete parameter schema and examples.' } };
  }
  try {
    if (args.source) {
      if (typeof readReceipt !== 'function') throw new TypeError('Host readReceipt is required');
      const source = args.source;
      const allowed = new Set(nativeKeys);
      if (Object.keys(source.selection).some(key => !allowed.has(key))) throw new TypeError('Invalid original native selection');
      const request = { ...source.selection, operation: source.operation, view: source.view, project: source.project, asset: ['read', 'query'].includes(source.operation) ? source.asset.split('.')[0] : source.asset, session: source.session, ...(source.operation === 'read' ? { loadIfNeeded: false } : {}) };
      const text = await readReceipt(source.receiptPath, { signal, maxInputBytes: MAX_INPUT });
      signal?.throwIfAborted();
      if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_INPUT) throw new RangeError('Source receipt exceeds the UTF-8 input budget');
      if (source.operation === 'read_blueprint_structure') {
        const report = parseOfflineReceipt(text, { request: { ...plan.request }, requestId: source.requestId, build: source.build });
        if (report.status !== 'ok' || report.source !== 'editor_memory' || report.asset !== source.asset || report.build_id !== source.build ||
            report.view !== undefined && report.view !== source.view || report.operation !== undefined && report.operation !== source.operation) {
          throw new TypeError('Blueprint structure receipt identity mismatch');
        }
        return blueprintStructure(args, report, source, true);
      }
      const report = parseOfflineReceipt(text, { request, requestId: source.requestId, build: source.build });
      const resolved = sourceArguments(args, report);
      if (contents[resolved.content].analysis) {
        const payload = await runReadAnalysis(resolved, { readReceipt, signal, primary: { text, report } });
        signal?.throwIfAborted();
        return projectRead(resolved, report, source, text, true, payload);
      }
      return projectRead(resolved, report, source, text, true);
    }
    if (plan.native) {
      const acquired = await acquire(plan.request, { signal }); signal?.throwIfAborted();
      if (acquired.report?.status !== 'ok') return boundedFailure({ content: args.content, status: acquired.report?.status ?? 'failed', diagnostic: acquired.report, receiptPath: acquired.receiptPath, recovery: { automaticRetry: false, nextAction: 'Check the bridge and resident target before requesting a new read.' } }, args);
      const report = acquired.report;
      const source = reference(report, acquired.receiptPath, { ...plan.request, view: 'structure' });
      return blueprintStructure(args, report, source, false);
    }
    if (typeof prepareQuery !== 'function') throw Object.assign(new Error('An approved query artifact resolver is required. No legacy acquisition was attempted.'), { code: 'query_artifact_unavailable' });
    const artifact = await prepareQuery(plan.queryPlan, { signal });
    signal?.throwIfAborted();
    for (const [key, value] of Object.entries(args.query?.expectedRuntime ?? {})) {
      if (key !== 'session' && artifact[key] !== value) throw Object.assign(new Error(`Query expected runtime ${key} mismatch`), { code: 'query_runtime_mismatch' });
    }
    const parameters = Object.fromEntries(Object.entries(plan.request).filter(([key, value]) => !['project', 'asset', 'session'].includes(key) && value !== undefined));
    if (args.query) Object.assign(parameters, { querySpec: args.query });
    const request = createRequest({ operation: 'query', view: 'query', project: args.project, asset: args.target, session: args.session ?? args.query?.expectedRuntime?.session, query: { version: QUERY_VERSION, recipeId: plan.queryPlan.recipeId, queryHash: plan.queryPlan.queryHash, artifact }, parameters });
    if (args.action === 'validate_query') {
      requestBody(request);
      return { action: args.action, status: 'valid', scope: 'local_query_artifact', published: false, liveStateChecked: false,
        recipeId: request.query.recipeId, queryHash: request.query.queryHash, bridge: artifact.bridge, sha256: artifact.sha256,
        nextAction: 'Verify the live session and bridge separately. Editor trust and asset residency are checked only on a separate read.' };
    }
    const acquired = await acquire(request, { signal });
    signal?.throwIfAborted();
    if (acquired.report?.status !== 'ok') return boundedFailure({ content: args.content, status: acquired.report?.status ?? 'failed', facts: { [args.content]: { state: 'unavailable' } }, diagnostic: acquired.report, receiptPath: acquired.receiptPath, recovery: { automaticRetry: false, ...queryGapGuidance, nextAction: acquired.report?.nextAction ?? 'Check bridge status and resolve the reported failure before explicitly requesting a new read.' } }, args);
    return projectRead(args, acquired.report, reference(acquired.report, acquired.receiptPath, request));
  } catch (error) {
    if (signal?.aborted || error.code === 'cancelled') throw error;
    return boundedFailure(recovery(args, error, plan.queryPlan), args);
  }
}
