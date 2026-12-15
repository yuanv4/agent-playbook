import { resolve } from 'node:path';
import { apply } from '../src/adapters/dsh.js';
import { createUE427Service, editSchemaLookup, renderToolResult } from '../src/core/index.js';
import { createDshPolicy } from '../src/adapters/dsh.js';
import { BUNDLED_BUILD_ID } from '../src/bridge-compatibility.js';
import { createRequest } from '../src/request.mjs';
import { parseReceipt } from '../src/protocol.mjs';
import { prepareQuery, validatedQueryEnvelope } from './fixtures/query-envelope.mjs';
import * as corpus from './fixtures/receipts.mjs';

export function domainReport(request, session = request.session ?? 's') {
  if (request.operation === 'query') return validatedQueryEnvelope(request, domainReport({ ...request, ...request.parameters }, session));
  const fixture = request.operation === 'inspect_niagara' ? corpus.niagaraSystem : corpus[({ full: 'full', defaults: 'defaults', data: 'dataAsset', material: 'material', world: 'world' })[request.view ?? 'full']];
  const report = { ...structuredClone(fixture ?? corpus.full), project: request.project, asset: request.asset, session, request_id: 'test', build_id: BUILD_ID, load_if_needed: false, loaded_by_request: false };
  for (const [input, output] of [['propertyNames', 'requested_property_names'], ['rowNames', 'requested_row_names'], ['sections', 'requested_sections'], ['objectPaths', 'requested_object_paths'], ['fieldSets', 'requested_field_sets']]) {
    if (request[input] !== undefined) report[output] = structuredClone(request[input]);
    else delete report[output];
  }
  return report;
}

/** Shared fixtures: one place for the project path, capability set and request factory. */
export const project = resolve('Fixture.uproject');
export const BUILD_ID = BUNDLED_BUILD_ID;
export const CAPABILITIES = Object.freeze([
  'cpp_query_v1', 'inspect', 'read_editor_memory', 'member_name_filter', 'animations',
  'inherited_contracts', 'graph_node_identity_v1', 'load_if_needed_v1',
]);

export function makeRequest(overrides = {}) {
  const { operation = 'inspect', ...rest } = overrides;
  const base = { project, operation, loadIfNeeded: true, ...(operation === 'status' ? {} : { asset: '/Game/Test' }) };
  return createRequest({ ...base, ...rest });
}

export function makeReceipt(overrides = {}) {
  return { schema: 'ue427-editor-receipt-v1', request_id: 'test', project, session: 's', status: 'ok', ...overrides };
}

export function parseWith(value, request, requestId = 'test') {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return parseReceipt(text, { request, requestId });
}

export function ready(overrides = {}) {
  return { status: 'ready', build_id: BUILD_ID, session: 's', capabilities: CAPABILITIES, ...overrides };
}

/**
 * Register the plugin against a fake DSH context; returns the four tool definitions.
 * `outcome` may be a function returning the approval outcome, so a test can act
 * between request publication and the approval decision.
 */
export function mount(outcome = 'allowed-once', dependencies, preset) {
  const definitions = [];
  const requests = [];
  const disposers = [];
  const ctx = {
    effect(fn) { disposers.push(fn()); },
    tools: { register(definition) { definitions.push(definition); return () => { const index = definitions.indexOf(definition); if (index >= 0) definitions.splice(index, 1); }; } },
    approval: { async request(request) { requests.push(request); return typeof outcome === 'function' ? outcome(request) : outcome; } },
  };
  if (preset !== undefined) ctx.permissionPresets = { current: (session) => session.preset ?? preset };
  apply(ctx, undefined, dependencies);
  return { definitions, requests, disposers, _ctx: ctx, _deps: dependencies };
}

const LEGACY_INTERNAL_TOOLS = new Set(['ue427_editor_edit', 'ue427_data_edit', 'ue427_editor_edit_schema']);

export function tool(mounted, name) {
  const definition = mounted.definitions.find((candidate) => candidate.name === name);
  if (definition) return definition;
  if (LEGACY_INTERNAL_TOOLS.has(name) && mounted._ctx) {
    return {
      name,
      presentCall: (args) => ({ card: 'generic', title: name, kind: 'write', rawInput: args }),
      output: { render: (args, value) => renderToolResult(name, args, value) },
      async execute(args, exec) {
        if (name === 'ue427_editor_edit_schema') return editSchemaLookup(args);
        const service = createUE427Service({
          editorRequest: mounted._deps?.editorRequest,
          manageBridge: mounted._deps?.manageBridge,
          prepareQuery: mounted._deps?.prepareQuery,
          queryManifestPath: mounted._deps?.queryManifestPath,
          policy: createDshPolicy(mounted._ctx, exec),
        });
        return service.execute(name, args, { signal: exec?.signal });
      },
    };
  }
  throw new Error(`tool ${name} not registered`);
}

export async function operationSchema(_mounted, op) {
  return editSchemaLookup({ op }).schema;
}



export function mountFixture(outcome = 'allowed-once', dependencies, preset) {
  return mount(outcome, { prepareQuery, ...dependencies }, preset);
}
