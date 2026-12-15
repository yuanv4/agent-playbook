import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { MAX_REQUEST_BYTES, REQUEST_SCHEMA, operationEffect } from './contract/wire.mjs';
import { CODES, fail, withRecovery } from './errors.mjs';
import { isRequest } from './request.mjs';
import { discoverEndpoint, submitHttp, submitMailbox, lookup, validateSnapshot } from './transport-v2.mjs';
import { rejectLive } from './live-policy.mjs';
import { parseReceipt, requestPaths } from './protocol.mjs';

const REQUEST_TIMEOUT_MS = 15_000;
const LOAD_TIMEOUT_MS = 120_000;
const bytes = (text) => Buffer.byteLength(text, 'utf8');

function cancelled(signal, published) {
  if (signal?.aborted) fail(CODES.cancelled, published ? 'wait cancelled; published request may still complete' : 'request cancelled before publication');
}

function wait(signal) {
  return new Promise((resolveWait, reject) => {
    const onAbort = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(Object.assign(new Error('wait cancelled; published request may still complete'), { code: CODES.cancelled })); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolveWait(); }, 100);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

// Serialize trusted request data without inherited toJSON hooks; this does not defend
// against hostile Proxies or replacement of JSON.stringify itself.
function wireData(value) {
  if (value === null || typeof value !== 'object') return value;
  const result = Array.isArray(value) ? Object.setPrototypeOf([], null) : Object.create(null);
  for (const key of Object.keys(value)) Object.defineProperty(result, key, { value: wireData(value[key]), enumerable: true, writable: true, configurable: true });
  return result;
}

function requestBody(request, id, project) {
  const body = {
    schema: REQUEST_SCHEMA,
    request_id: id,
    operation: request.operation,
    project,
    session: request.session ?? null,
    ...(!['status', 'edit_blueprint', 'edit_data_table', 'search_assets', 'create_blueprint', 'blueprint_batch', 'data_batch', 'read_data_structure', 'material_batch', 'read_material_structure', 'actor_batch', 'inspect_runtime', 'play_control', 'exec_python', 'live_coding', 'save_packages', 'read_blueprint_structure', 'discover_blueprint_graph'].includes(request.operation) ? { load_if_needed: request.loadIfNeeded } : {}),
    ...(request.operation === 'inspect_runtime' ? { runtime: request.runtime } : {}),
    ...(request.operation === 'play_control' ? { play: request.play } : {}),
    ...(request.operation === 'exec_python' ? { python: request.python } : {}),
    ...(request.operation === 'live_coding' ? { live_coding: request.liveCoding } : {}),
    ...(request.operation === 'save_packages' ? { packages: request.packages } : {}),
    ...(request.operation === 'search_assets' ? { package_path: request.packagePath, recursive: request.recursive, limit: request.limit } : {}),
    ...(request.operation === 'create_blueprint' ? { parent_class: request.parentClass, blueprint_kind: request.kind } : {}),
    ...(['blueprint_batch', 'data_batch', 'material_batch', 'actor_batch'].includes(request.operation) ? { batch: request.batch } : {}),
    ...(request.operation === 'read_material_structure' ? { name: request.name, kind: request.kind, association: request.association, index: request.index } : {}),
    ...(request.operation === 'read_data_structure' && request.row !== undefined ? { row: request.row } : {}),
    ...(request.operation === 'discover_blueprint_graph' ? { graph: request.graph, query: request.query, limit: request.limit, ...(request.owner === undefined ? {} : { owner: request.owner }) } : {}),
    ...(['discover_registry', 'cached_registry_subpaths'].includes(request.operation) ? { package_path: request.packagePath, recursive: request.recursive, ...(request.assetClass !== undefined ? { asset_class: request.assetClass } : {}), ...(request.tagNames !== undefined ? { tag_names: request.tagNames } : {}) } : {}),
    ...(request.operations ? { operations: request.operations } : {}),
    ...(request.asset ? { asset: request.asset } : {}),
    ...(request.operation === 'query' ? { view: 'query', query: request.query, parameters: Object.fromEntries(Object.entries(request.parameters).filter(([, value]) => value !== undefined).map(([key, value]) => [({ loadIfNeeded: 'load_if_needed', propertyNames: 'property_names', rowNames: 'row_names', objectPaths: 'object_paths', readBudget: 'read_budget', fieldSets: 'field_sets', memberNames: 'member_names' })[key] ?? key, value])) } : {}),
    ...(request.operation === 'read' || request.operation === 'inspect_niagara' || (request.operation === 'inspect' && request.view !== 'full') ? { view: request.view } : {}),
    ...(request.operation === 'read' ? { target: request.target, discover: request.discover, read_budget: request.readBudget } : {}),
    ...(request.fieldSets ? { field_sets: request.fieldSets } : {}),
    ...(request.memberNames ? { member_names: request.memberNames } : {}),
    ...(request.propertyNames ? { property_names: request.propertyNames } : {}),
    ...(request.rowNames ? { row_names: request.rowNames } : {}),
    ...(request.sections ? { sections: request.sections } : {}),
    ...(request.objectPaths ? { object_paths: request.objectPaths } : {}),
  };
  return JSON.stringify(wireData(body));
}

/** Submit once and recover uncertain outcomes by querying the same request. */
export async function editorRequest(request, { signal, now = Date.now } = {}) {
  if (!isRequest(request)) throw new TypeError('editorRequest requires a request created by createRequest');
  rejectLive('publish', { operation: request.operation, view: request.view, editOp: request.operation === 'edit_blueprint' ? request.operations[0].op : undefined, loadIfNeeded: request.loadIfNeeded });
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError('signal must be an AbortSignal');
  if (typeof now !== 'function') throw new TypeError('now must be a function');
  const project = resolve(request.project).replace(/\\/g, '/');
  const dir = resolve(dirname(project), 'Saved', 'UE427EditorBridge');
  const startedAt = now(), id = randomUUID(), files = requestPaths(dir, id);
  let publication = 'not_published', receiptReceived = false, rejected = false, endpoint;
  try {
    cancelled(signal, false);
    if (bytes(requestBody(request, id, project)) > MAX_REQUEST_BYTES) fail(CODES.invalidArgs, 'request exceeds local limit of ' + MAX_REQUEST_BYTES + ' UTF-8 bytes for the complete request including metadata');
    endpoint = await discoverEndpoint(dir, project);
    if (request.session && request.session !== endpoint.session) fail(CODES.invalidArgs, 'Editor session changed before publication');
    const sessionRequest = { ...request, session: endpoint.session };
    const body = requestBody(sessionRequest, id, project);
    if (bytes(body) > MAX_REQUEST_BYTES) fail(CODES.invalidArgs, 'request exceeds local limit of ' + MAX_REQUEST_BYTES + ' UTF-8 bytes for the complete request including metadata');
    const envelope = wireData({ schema: 'ue427.transport.v2', request: JSON.parse(body) });
    const query = wireData({ schema: 'ue427.lookup.v2', project, session: endpoint.session, request_id: id });
    cancelled(signal, false);
    let snapshot, submitSnapshot = true;
    try { publication = 'uncertain'; snapshot = await submitHttp(endpoint, envelope, signal); publication = 'published'; }
    catch (error) {
      if (error.publication === 'not_published' && !signal?.aborted) { publication = 'uncertain'; snapshot = await submitMailbox(endpoint, dir, envelope, signal); if (!validateSnapshot(snapshot, project, endpoint.session, id)) fail(CODES.timeout, 'Editor submission acknowledgement is invalid; result unknown'); publication = 'published'; }
      else if (signal?.aborted) throw error;
    }
    const deadline = now() + ((request.operation !== 'status' && request.loadIfNeeded) || operationEffect(request.operation).endsWith('_load') ? LOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
    while (now() < deadline) {
      cancelled(signal, true);
      if (!snapshot || !validateSnapshot(snapshot, project, endpoint.session, id)) {
        if (snapshot?.state === 'completed' && validateSnapshot({ ...snapshot, state: 'unknown', receipt: undefined }, project, endpoint.session, id)) fail(CODES.timeout, 'Editor receipt identity is invalid; result unknown');
        submitSnapshot = false;
        try { snapshot = await lookup(endpoint, dir, query, signal); } catch { snapshot = null; }
      }
      if (snapshot?.state === 'completed' && !validateSnapshot(snapshot, project, endpoint.session, id) && validateSnapshot({ ...snapshot, state: 'unknown', receipt: undefined }, project, endpoint.session, id)) fail(CODES.timeout, 'Editor receipt identity is invalid; result unknown');
      if (snapshot && validateSnapshot(snapshot, project, endpoint.session, id)) {
        if (snapshot.state === 'rejected') {
          if (!submitSnapshot) fail(CODES.timeout, 'Editor lookup was rejected; result unknown, do not replay the request');
          rejected = true;
          const reason = typeof snapshot.error === 'string' && /^[a-z0-9_]{1,80}$/.test(snapshot.error) ? snapshot.error : 'request_rejected';
          throw Object.assign(new Error('Editor rejected request: ' + reason), { code: CODES.inspectionRejected, nativeError: reason });
        }
        if (snapshot.state === 'unknown') fail(CODES.timeout, 'Editor result is unknown; do not replay the request');
        if (snapshot.state === 'completed') {
          const receipt = parseReceipt(JSON.stringify(wireData(snapshot.receipt)), { request: sessionRequest, requestId: id, project });
          if (request.operation !== 'status' && receipt.asset !== undefined &&
              (typeof receipt.asset !== 'string' || ![request.asset, request.asset + '.' + request.asset.slice(request.asset.lastIndexOf('/') + 1)].some(path => path.toLowerCase() === receipt.asset.toLowerCase()))) fail(CODES.receiptMismatch, 'receipt asset mismatch');
          receiptReceived = true;
          if ((request.operation === 'status' && receipt.status !== 'ready') || (request.operation !== 'status' && receipt.status !== 'ok')) {
            const reason = String(receipt.error ?? receipt.status).replaceAll(endpoint.token, '[redacted]');
            const code = receipt.error === 'busy' || receipt.status === 'busy' ? CODES.editorBusy : CODES.inspectionRejected;
            const rejectedBeforeExecution = receipt.status === 'busy' && receipt.possibly_modified !== true;
            if (rejectedBeforeExecution) rejected = true;
            const effect = operationEffect(request.operation), mayModify = effect !== 'read';
            const label = effect.startsWith('write') ? 'Editor rejected edit: ' : 'Editor request failed: ';
            const suffix = !mayModify ? '' : rejectedBeforeExecution ? '; rejected before execution because Editor is busy' : '; request may have modified assets; do not retry automatically';
            const error = Object.assign(new Error(label + reason + suffix), { code, nativeError: reason, receiptPath: files.receipt });
            if (mayModify) error.report = receipt;
            throw error;
          }
          return { report: receipt, receiptPath: files.receipt, elapsedMs: Math.max(0, now() - startedAt) };
        }
      }
      snapshot = null;
      await wait(signal);
    }
    fail(CODES.timeout, 'Editor receipt timed out; result unknown, request was not replayed and may still complete');
  } catch (error) {
    if (publication !== 'not_published') {
      if (operationEffect(request.operation) !== 'read' && !receiptReceived && !rejected) error.message += operationEffect(request.operation).startsWith('write') ? '; published edit result may be unknown; do not retry automatically' : '; published request effects may be unknown; do not retry automatically';
      error.message += '; requestId: ' + id + '; session: ' + (endpoint?.session ?? '') + '; receiptPath: ' + files.receipt;
      error.requestId = id; error.session = endpoint?.session; error.receiptPath = files.receipt;
    }
    const recovered = withRecovery(error, { published: publication !== 'not_published', operation: request.operation, requestId: id, receiptPath: files.receipt, receiptReceived });
    recovered.recovery.publication = publication;
    if (rejected) { recovered.recovery.outcome = 'rejected'; recovered.recovery.mayHaveModifiedAsset = false; }
    throw recovered;
  }
}

export async function lookupEditorRequest({ project, session, requestId }, { signal } = {}) {
  if (typeof project !== 'string' || typeof session !== 'string' || !session || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) throw new TypeError('lookup requires project, session and requestId');
  const normalized = resolve(project).replace(/\\/g, '/'), dir = resolve(dirname(normalized), 'Saved', 'UE427EditorBridge');
  const endpoint = await discoverEndpoint(dir, normalized);
  const result = await lookup(endpoint, dir, wireData({ schema: 'ue427.lookup.v2', project: normalized, session, request_id: requestId }), signal);
  if (!validateSnapshot(result, normalized, session, requestId)) {
    const unknown = { ...result, state: 'unknown' }; delete unknown.receipt;
    if (result?.state === 'completed' && validateSnapshot(unknown, normalized, session, requestId)) return unknown;
    throw new Error('invalid Editor lookup response');
  }
  if (result.state === 'rejected') return { ...result, state: 'unknown' };
  return result;
}
