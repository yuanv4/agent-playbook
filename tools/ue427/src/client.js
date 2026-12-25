import { isUuid } from './ops/ops-contract.mjs';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { operationEffect } from './contract/wire.mjs';
import { encodeWire, requestBody, wireProject } from './request-body.mjs';
import { CODES, fail, withRecovery } from './errors.mjs';
import { isRequest } from './request.mjs';
import { discoverEndpoint, submitHttp, submitMailbox, lookup, validateSnapshot } from './transport-v2.mjs';
import { rejectLive } from './live-policy.mjs';
import { parseReceipt, requestPaths } from './protocol.mjs';

const REQUEST_TIMEOUT_MS = 15_000;
const LOAD_TIMEOUT_MS = 120_000;
const MAX_POLL_MS = 100;

function cancelled(signal, published) {
  if (signal?.aborted) fail(CODES.cancelled, published ? 'wait cancelled; published request may still complete' : 'request cancelled before publication');
}

function wait(signal, delay) {
  return new Promise((resolveWait, reject) => {
    const onAbort = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(Object.assign(new Error('wait cancelled; published request may still complete'), { code: CODES.cancelled })); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolveWait(); }, delay);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

/** Submit once and recover uncertain outcomes by querying the same request. */
export async function editorRequest(request, { signal, now = Date.now, beforeQueryPublish, beforeActionPublish, beforeOpsReloadPublish, requestId } = {}) {
  if (!isRequest(request)) throw new TypeError('editorRequest requires a request created by createRequest');
  rejectLive('publish', { operation: request.operation, view: request.view, loadIfNeeded: request.loadIfNeeded });
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError('signal must be an AbortSignal');
  if (typeof now !== 'function') throw new TypeError('now must be a function');
  const project = wireProject(request.project);
  const dir = resolve(dirname(project), 'Saved', 'UE427EditorBridge');
  if (requestId !== undefined && (request.operation !== 'ops_reload' || !isUuid(requestId))) throw new TypeError('Invalid reserved request ID');
  const startedAt = now(), id = requestId ?? randomUUID(), files = requestPaths(dir, id);
  let publication = 'not_published', receiptReceived = false, rejected = false, endpoint;
  let cleanup;
  try {
    cancelled(signal, false);
    let body = requestBody(request, id, project);
    endpoint = await discoverEndpoint(dir, project);
    if (request.session && request.session !== endpoint.session) fail(CODES.invalidArgs, 'Editor session changed before publication');
    const sessionRequest = { ...request, session: endpoint.session };
    if (!request.session) body = requestBody(sessionRequest, id, project);
    const envelope = { schema: 'ue427.transport.v2', request: body };
    const query = { schema: 'ue427.lookup.v2', project, session: endpoint.session, request_id: id };
    cancelled(signal, false);
    if (request.operation === 'ops_reload') {
      if (!beforeOpsReloadPublish || !requestId) fail(CODES.approvalDenied, 'Ops reload requires a recorded request ID and grant');
      cleanup = await beforeOpsReloadPublish(id);
      cancelled(signal, false);
    }
    if (request.operation === 'native_action') {
      if (!beforeActionPublish) fail(CODES.approvalDenied, 'Native action requires a one-use host decision');
      cleanup = await beforeActionPublish(id);
      cancelled(signal, false);
    }
    if (request.operation === 'query' && beforeQueryPublish) {
      cleanup = await beforeQueryPublish(id);
      cancelled(signal, false);
    }
    let snapshot, submitSnapshot = true;
    try { publication = 'uncertain'; snapshot = await submitHttp(endpoint, envelope, signal); publication = 'published'; }
    catch (error) {
      if (error.publication === 'not_published' && !signal?.aborted) { publication = 'uncertain'; snapshot = await submitMailbox(endpoint, dir, envelope, signal); if (!validateSnapshot(snapshot, project, endpoint.session, id)) fail(CODES.timeout, 'Editor submission acknowledgement is invalid; result unknown'); publication = 'published'; }
      else if (signal?.aborted) throw error;
    }
    const deadline = now() + (request.operation === 'native_action' || (request.operation !== 'status' && request.loadIfNeeded) || operationEffect(request.operation).endsWith('_load') ? LOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
    // Check acknowledged work after roughly one frame, then back off for longer operations.
    let pollMs = 16;
    while (now() < deadline) {
      cancelled(signal, true);
      if (!snapshot || !validateSnapshot(snapshot, project, endpoint.session, id)) {
        if (snapshot?.state === 'completed' && validateSnapshot({ ...snapshot, state: 'unknown', receipt: undefined }, project, endpoint.session, id)) fail(CODES.timeout, 'Editor receipt identity is invalid; result unknown');
        submitSnapshot = false;
        try { snapshot = await lookup(endpoint, dir, query, signal); } catch { snapshot = null; }
      }
      if (snapshot?.state === 'completed' && !validateSnapshot(snapshot, project, endpoint.session, id) && validateSnapshot({ ...snapshot, state: 'unknown', receipt: undefined }, project, endpoint.session, id)) fail(CODES.timeout, 'Editor receipt identity is invalid; result unknown');
      const valid = validateSnapshot(snapshot, project, endpoint.session, id);
      if (valid) {
        if (snapshot.state === 'rejected') {
          if (!submitSnapshot) fail(CODES.timeout, 'Editor lookup was rejected; result unknown, do not replay the request');
          rejected = true;
          const reason = typeof snapshot.error === 'string' && /^[a-z0-9_]{1,80}$/.test(snapshot.error) ? snapshot.error : 'request_rejected';
          throw Object.assign(new Error('Editor rejected request: ' + reason), { code: CODES.inspectionRejected, nativeError: reason });
        }
        if (snapshot.state === 'unknown') fail(CODES.timeout, 'Editor result is unknown; do not replay the request');
        if (snapshot.state === 'completed') {
          const receipt = parseReceipt(encodeWire(snapshot.receipt), { request: sessionRequest, requestId: id, project });
          if (request.operation !== 'status' && receipt.asset !== undefined &&
              (typeof receipt.asset !== 'string' || ![request.asset, request.asset + '.' + request.asset.slice(request.asset.lastIndexOf('/') + 1)].some(path => path.toLowerCase() === receipt.asset.toLowerCase()))) fail(CODES.receiptMismatch, 'receipt asset mismatch');
          receiptReceived = true;
          if ((request.operation === 'status' && receipt.status !== 'ready') || (request.operation !== 'status' && receipt.status !== 'ok')) {
            const reason = String(receipt.error ?? receipt.status).replaceAll(endpoint.token, '[redacted]');
            const code = receipt.error === 'busy' || receipt.status === 'busy' ? CODES.editorBusy : CODES.inspectionRejected;
            const rejectedBeforeExecution = (receipt.status === 'busy' ||
              ['ops_generation_changed_while_queued', 'ops_module_unavailable'].includes(receipt.error)) && receipt.possibly_modified !== true;
            if (rejectedBeforeExecution) rejected = true;
            const effect = operationEffect(request.operation), mayModify = effect !== 'read';
            const label = effect.startsWith('write') ? 'Editor rejected edit: ' : 'Editor request failed: ';
            const suffix = !mayModify ? '' : rejectedBeforeExecution ? (receipt.status === 'busy' ? '; rejected before execution because Editor is busy' : '; rejected before execution') : receipt.possibly_modified === false ? '' : '; request may have modified assets; do not retry automatically';
            const error = Object.assign(new Error(label + reason + suffix), { code, nativeError: reason, receiptPath: files.receipt });
            if (mayModify) error.report = receipt;
            throw error;
          }
          return { report: receipt, receiptPath: files.receipt, elapsedMs: Math.max(0, now() - startedAt) };
        }
      }
      const pending = valid && (snapshot.state === 'accepted' || snapshot.state === 'running');
      snapshot = null;
      await wait(signal, pending ? pollMs : MAX_POLL_MS);
      pollMs = Math.min(MAX_POLL_MS, pollMs * 2);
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
    if (rejected) { recovered.rejectedBeforeExecution = true; recovered.recovery.outcome = 'rejected'; recovered.recovery.mayHaveModifiedAsset = false; }
    throw recovered;
  } finally {
    if (cleanup) await cleanup();
  }
}

export async function lookupEditorRequest({ project, session, requestId }, { signal } = {}) {
  if (typeof project !== 'string' || typeof session !== 'string' || !session || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) throw new TypeError('lookup requires project, session and requestId');
  const normalized = wireProject(project), dir = resolve(dirname(normalized), 'Saved', 'UE427EditorBridge');
  const endpoint = await discoverEndpoint(dir, normalized);
  const result = await lookup(endpoint, dir, { schema: 'ue427.lookup.v2', project: normalized, session, request_id: requestId }, signal);
  if (!validateSnapshot(result, normalized, session, requestId)) {
    const unknown = { ...result, state: 'unknown' }; delete unknown.receipt;
    if (result?.state === 'completed' && validateSnapshot(unknown, normalized, session, requestId)) return unknown;
    throw new Error('invalid Editor lookup response');
  }
  if (result.state === 'rejected') return { ...result, state: 'unknown' };
  return result;
}
