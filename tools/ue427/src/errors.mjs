import { operationEffect } from './contract/wire.mjs';

/** Shared error vocabulary. One place decides the code a caller may branch on. */

export const CODES = Object.freeze({
  // Host transport and approval
  approvalDenied: 'approval_denied',
  cancelled: 'cancelled',
  timeout: 'timeout',
  receiptMismatch: 'receipt_mismatch',
  inspectionRejected: 'inspection_rejected',
  editorBusy: 'editor_busy',
  invalidArgs: 'invalid_args',
  operationFailed: 'operation_failed',
  // Native bridge maintenance
  serverBuildMismatch: 'server_build_mismatch',
  unsafePath: 'unsafe_path',
  invalidPackage: 'invalid_package',
  buildIdMismatch: 'build_id_mismatch',
  engineNotFound: 'engine_not_found',
  unsupportedEngine: 'unsupported_engine',
  invalidEngine: 'invalid_engine',
  engineChanged: 'engine_changed',
  unsafeCache: 'unsafe_cache',
  engineTargetRefused: 'engine_target_refused',
  invalidProject: 'invalid_project',
  processProbeFailed: 'process_probe_failed',
  sourceChanged: 'source_changed',
  cacheBusy: 'cache_busy',
  cacheChanged: 'cache_changed',
  targetChanged: 'target_changed',
  projectPluginConflict: 'project_plugin_conflict',
  duplicatePluginConflict: 'duplicate_plugin_conflict',
  deployBusy: 'deploy_busy',
  rollbackFailed: 'rollback_failed',
  buildFailed: 'build_failed',
});

export const MAX_ERROR_MESSAGE_BYTES = 4096;

export function withRecovery(error, { published, operation, requestId, receiptPath, receiptReceived = false }) {
  const mayModify = operationEffect(operation) !== 'read';
  error.requestId = requestId;
  error.receiptPath = receiptPath;
  error.recovery = {
    publication: published ? 'published' : 'not_published',
    outcome: !published ? 'not_executed' : receiptReceived ? 'rejected' : 'unknown',
    mayHaveModifiedAsset: published && mayModify && !(receiptReceived && error.report?.possibly_modified === false),
    replayAllowed: false,
    nextAction: !published ? 'resolve_failure_before_new_request' : mayModify ? 'check_original_receipt_then_inspect_current_state' : 'check_original_receipt_before_new_read',
  };
  if (Buffer.byteLength(error.message, 'utf8') > MAX_ERROR_MESSAGE_BYTES) {
    const bounded = (value, limit) => Buffer.byteLength(value, 'utf8') <= limit ? value : Buffer.from(value, 'utf8').subarray(0, limit - 3).toString('utf8') + ' [truncated]';
    error.message = `${bounded(error.message, 1024)}; message truncated; publication: ${error.recovery.publication}; outcome: ${error.recovery.outcome}; requestId: ${requestId}; receiptPath: ${bounded(receiptPath, 2048)}; do not replay published edits`;
  }
  return error;
}

export function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
