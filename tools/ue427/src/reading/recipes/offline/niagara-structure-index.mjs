import { defineOfflineRecipe } from './recipe.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';
import { readOfflineObservation } from '../../../protocol.mjs';
import { createRequest } from '../../../request.mjs';
import { OFFLINE_READ_BUILDS, NIAGARA_SECTIONS } from '../../../contract/wire.mjs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
const bytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8');

/** Offline index of one receipt. Selectors and identity are caller-supplied, not inferred from its echoes. */
export function indexNiagaraStructure({ project, session, build, asset, requestId, sections, objectPaths, receipt, maxInputBytes, maxRecords, maxOutputBytes }) {
  if (![project, session, asset, requestId].every(text) || !OFFLINE_READ_BUILDS.includes(build) || typeof receipt !== 'string') throw new TypeError('invalid identity or receipt');
  for (const n of [maxInputBytes, maxRecords, maxOutputBytes]) if (!Number.isSafeInteger(n) || n < 0) throw new TypeError('invalid budget');
  const request = createRequest({ operation: 'inspect_niagara', project, session, asset, sections, objectPaths });
  const inputBytes = Buffer.byteLength(receipt, 'utf8');
  if (inputBytes > maxInputBytes) throw new RangeError('input byte budget exceeded');
  const r = readOfflineObservation(receipt, header => {
    if (!object(header) || header.status !== 'ok' || header.project !== project || header.session !== session || header.build_id !== build || header.view !== 'full' || !text(header.asset) || ![asset, `${asset}.${asset.slice(asset.lastIndexOf('/') + 1)}`].includes(header.asset)) throw new TypeError('receipt identity mismatch');
    // loadIfNeeded is an acquisition choice; the native flags must still be internally valid.
    return { request: { ...request, loadIfNeeded: undefined }, requestId, build };
  });
  const requested = r.requested_sections;
  const sectionResults = Object.fromEntries(NIAGARA_SECTIONS.map(section => [section, { status: 'unknown', reasons: requested.includes(section) ? [] : ['not_requested'] }]));
  const output = { project, session, build, asset: r.asset, request_id: r.request_id, requested_sections: requested, requested_object_paths: r.requested_object_paths, unmatched_object_paths: r.unmatched_object_paths, receipt_scope: r.scope, receipt_limitations: r.limitations, complete_for_scope: r.complete_for_scope, input_bytes: inputBytes, sections: sectionResults, records: [], limitations: [OFFLINE_TRUST_LIMITATION,
    'Records are reported structural observations, not execution order, simulation or runtime effects; shared graphs are deduplicated by the native reader and their reference counts cannot be inferred.',
    'Section status concerns this requested scope only, not the whole UE asset. Native traversal silently skips null sources, graphs, nodes and other objects; partial=false does not prove structural coverage. System emitter-handle availability is not reported when system is unrequested.',
    'UTF-8 input and serialized output bytes and emitted record counts are bounded; already allocated input, JSON.parse heap, intermediate serialization, and UE acquisition or resource use are not bounded.'
  ] };
  const reason = (section, code) => { const a = sectionResults[section].reasons; if (!a.includes(code)) a.push(code); };
  for (const section of requested) {
    if (section === 'graphs') reason(section, 'native_graph_coverage_unavailable');
    if (['emitters', 'renderers', 'scripts'].includes(section)) reason(section, 'native_object_coverage_unavailable');
    if (r.asset_kind === 'niagara_system' && section !== 'system' && (!requested.includes('system') || r.niagara.emitter_handles_available !== true || !Array.isArray(r.niagara.emitter_handles))) reason(section, 'emitter_handle_coverage_unknown');
    if (!r.complete_for_scope) reason(section, 'incomplete_receipt');
    if (r.unmatched_object_paths.length) reason(section, 'unmatched_object_paths');
    if (r.niagara.partial !== false) reason(section, r.niagara.partial === true ? 'partial' : 'missing_partial');
  }
  const inspect = (value, section) => {
    const todo = [value];
    while (todo.length) {
      const x = todo.pop();
      if (!x || typeof x !== 'object') continue;
      if (!Array.isArray(x)) {
        if (Object.hasOwn(x, 'omitted')) reason(section, 'omitted');
        if (Object.hasOwn(x, 'unavailable_fields') && (!Array.isArray(x.unavailable_fields) || x.unavailable_fields.length)) reason(section, 'unavailable_fields');
      }
      for (const v of Object.values(x)) todo.push(v);
    }
  };
  let exhausted = false;
  const add = (section, kind, source, raw) => {
    if (exhausted || output.records.length >= maxRecords) { reason(section, 'records_budget'); exhausted = true; return; }
    inspect(raw, section);
    const record = { section, kind, source, raw };
    output.records.push(record);
    if (bytes(output) > maxOutputBytes) { output.records.pop(); reason(section, 'output_bytes_budget'); exhausted = true; }
  };
  const expectedFields = {
    system: ['ExposedParameters', 'SystemSpawnScript', 'SystemUpdateScript', 'bFixedBounds', 'FixedBounds'],
    emitters: ['bLocalSpace', 'bDeterminism', 'RandomSeed', 'SimTarget', 'FixedBounds', 'SpawnScriptProps', 'UpdateScriptProps', 'EmitterSpawnScriptProps', 'EmitterUpdateScriptProps', 'EventHandlerScriptProps', 'SimulationStages', 'RendererProperties', 'GraphSource'],
    renderers: ['bIsEnabled', 'Material', 'Meshes', 'OverrideMaterials', 'FacingMode', 'Alignment', 'SortMode', 'SubImageSize', 'PositionBinding', 'ColorBinding', 'VelocityBinding', 'RendererVisibilityTag'],
    scripts: ['Usage', 'UsageId', 'ExposedVersion', 'bVersioningEnabled', 'RapidIterationParameters'],
    node: ['FunctionScript', 'SelectedScriptVersion', 'FunctionDisplayName', 'Signature', 'ScriptType', 'ScriptTypeId'],
  };
  const checkFields = (value, kind, section) => {
    if (!Array.isArray(value.unavailable_fields)) { reason(section, 'missing_unavailable_fields'); return; }
    if (expectedFields[kind].some(key => !Object.hasOwn(value, key) && !value.unavailable_fields.includes(key))) reason(section, 'missing_field');
  };
  const identity = (item, section) => {
    if (!object(item) || !text(item.path) || !text(item.class)) { reason(section, 'missing_identity'); return false; }
    return true;
  };
  if (!text(r.niagara.path) || !text(r.niagara.class) || r.niagara.path !== r.asset) for (const section of requested) reason(section, 'missing_or_mismatched_root_identity');
  if (requested.includes('system')) {
    if (r.asset_kind === 'niagara_system') {
      const { emitters, scripts, renderers, graphs, ...system } = r.niagara;
      checkFields(system, 'system', 'system');
      if (system.emitter_handles_available !== true || !Array.isArray(system.emitter_handles)) reason('system', 'missing_emitter_handles');
      else for (const handle of system.emitter_handles) {
        const keys = ['Id', 'Name', 'bIsEnabled', 'Instance'];
        if (!object(handle) || !Array.isArray(handle.unavailable_fields) || !handle.unavailable_fields.every(name => typeof name === 'string' && keys.includes(name)) || new Set(handle.unavailable_fields).size !== handle.unavailable_fields.length || Object.keys(handle).some(name => name !== 'unavailable_fields' && !keys.includes(name)) || keys.some(name => Object.hasOwn(handle, name) === handle.unavailable_fields.includes(name))) reason('system', 'invalid_emitter_handle');
      }
      add('system', 'system', '/niagara', system);
    } else reason('system', 'not_applicable_to_asset_kind');
  }
  for (const section of ['emitters', 'scripts', 'renderers', 'graphs']) {
    if (!requested.includes(section)) continue;
    const list = r.niagara[section];
    if (!Array.isArray(list)) { reason(section, 'missing_section'); continue; }
    if (section === 'scripts' && requested.includes('graphs')) for (const script of list) {
      if (!object(script) || script.version_data_available !== true) reason('graphs', 'script_version_data_coverage_unknown');
      if (!object(script) || script.legacy_graph_available !== true) reason('graphs', 'script_legacy_graph_coverage_unknown');
    }
    for (const [i, item] of list.entries()) {
      if (exhausted) { reason(section, 'output_or_records_budget'); break; }
      const source = `/niagara/${section}/${i}`;
      if (!identity(item, section)) { reason(section, 'missing_record'); continue; }
      if (section !== 'graphs') { checkFields(item, section, section); add(section, section.slice(0, -1), source, item); continue; }
      const { nodes, ...graph } = item;
      add(section, 'graph', source, graph);
      if (!Array.isArray(nodes)) { reason(section, 'missing_nodes'); continue; }
      for (const [j, node] of nodes.entries()) {
        if (exhausted) { reason(section, 'output_or_records_budget'); break; }
        const nodeSource = `${source}/nodes/${j}`;
        if (!identity(node, section)) { reason(section, 'missing_node'); continue; }
        checkFields(node, 'node', section);
        if (!text(node.guid)) reason(section, 'missing_node_guid');
        const { pins, ...fields } = node;
        add(section, 'node', nodeSource, fields);
        if (!Array.isArray(pins)) { reason(section, 'missing_pins'); continue; }
        for (const [k, pin] of pins.entries()) {
          if (exhausted) { reason(section, 'output_or_records_budget'); break; }
          const pinSource = `${nodeSource}/pins/${k}`;
          if (!object(pin)) { reason(section, 'missing_pin'); continue; }
          if (!text(pin.id) || typeof pin.name !== 'string' || !['input', 'output'].includes(pin.direction)) reason(section, 'missing_pin_identity');
          const { links, ...fields } = pin;
          add(section, 'pin', pinSource, fields);
          if (!Array.isArray(links)) { reason(section, 'missing_links'); continue; }
          for (const [l, link] of links.entries()) {
            if (exhausted) { reason(section, 'output_or_records_budget'); break; }
            if (!text(link)) reason(section, object(link) && Object.hasOwn(link, 'omitted') ? 'omitted' : 'missing_link');
            add(section, 'link', `${pinSource}/links/${l}`, link);
          }
        }
      }
    }
  }
  for (const section of requested) if (!sectionResults[section].reasons.length) sectionResults[section].status = 'observed';
  // Reasons added after admission are also part of the byte budget.
  while (bytes(output) > maxOutputBytes && output.records.length) {
    const removed = output.records.pop();
    reason(removed.section, 'output_bytes_budget');
    sectionResults[removed.section].status = 'unknown';
  }
  if (bytes(output) > maxOutputBytes) throw new RangeError('output byte budget too small for metadata');
  return output;
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.niagara.structure', view: 'full', operation: 'inspect_niagara', mode: 'single',
  budgetKeys: ["maxInputBytes","maxRecords"],
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text, asset: args.source.asset.split('.')[0], sections: args.source.selection.sections, objectPaths: args.source.selection.objectPaths }),
  execute: indexNiagaraStructure,
});
