import { CODES } from '../errors.mjs';

const dependencies = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'editor_endpoint_unavailable', 'runtime_identity_unverified',
  'runtime_mismatch', 'engine_not_found', 'invalid_engine', 'unsupported_engine', 'maintenance_required', 'live_version_mismatch',
  'query_artifact_unavailable', 'query_artifact_ambiguous', 'query_artifact_mismatch', 'query_runtime_mismatch', 'python_plugin_unavailable']);

function exitFor(code) {
  if (code === CODES.invalidArgs) return 2;
  if (code === CODES.approvalDenied) return 3;
  if (dependencies.has(code)) return 4;
  if (code === 'outcome_unknown') return 6;
  if (code === CODES.timeout) return 124;
  if (code === CODES.cancelled) return 130;
  return 5;
}

export function failure(error, signal) {
  const invalid = error instanceof TypeError || error instanceof SyntaxError || error instanceof RangeError;
  const code = error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA' || error.code?.startsWith?.('ERR_PARSE_ARGS') ? CODES.invalidArgs
    : error.code ?? (invalid ? CODES.invalidArgs : CODES.operationFailed);
  const status = signal?.aborted ? (signal.reason?.name === 'AbortError' ? CODES.cancelled : signal.reason?.code ?? CODES.cancelled) : code;
  const detail = { code: status, message: error.message };
  if (code !== status) detail.causeCode = code;
  for (const key of ['phase', 'stage', 'diagnostic', 'nativeError', 'requestId', 'session', 'receiptPath', 'report', 'recovery', 'nextAction', 'lockRetained', 'buildPending', 'lockPath', 'lockWarning']) {
    if (error[key] !== undefined) detail[key] = error[key];
  }
  return { exitCode: detail.recovery?.outcome === 'unknown' || detail.buildPending ? 6 : exitFor(status), error: detail };
}

export function outcome(result, group) {
  const report = result.report ?? result.receipt ?? result;
  const reason = result.error?.code ?? result.errorCode ?? result.diagnostic?.code ?? report.error?.code ?? report.errorCode;
  if (result.buildPending || reason === 'build_result_unknown' || result.error?.recovery?.outcome === 'unknown' || result.recovery?.outcome === 'unknown' ||
      (group === 'lookup' && (result.state !== 'completed' || !result.receipt?.status))) return { exitCode: 6, code: reason ?? 'outcome_unknown' };
  if (result.status === 'maintenance_required' || report.status === 'maintenance_required') return { exitCode: 4, code: 'maintenance_required' };
  const preflight = report.runtimePreflight;
  if (result.status === 'live_version_mismatch' || preflight?.compatible === false || preflight?.identity?.state === 'conflict') return { exitCode: 4, code: 'runtime_mismatch' };
  const failed = value => value?.ok === false || ['error', 'failed', 'rejected', 'busy', 'cancelled', 'unsupported', 'partial'].includes(value?.status) || ['failed', 'cancelled'].includes(value?.outcome);
  if (failed(result) || failed(report) || reason || result.reopen?.errorCode || result.validation?.state === 'invalid' ||
    report.succeeded === false && group !== 'build' || report.error || result.error || result.route === 'blocked') {
    const code = reason ?? result.reopen?.errorCode ?? result.validation?.errors?.[0]?.code ?? result.blockedReason ?? CODES.operationFailed;
    return { exitCode: exitFor(code), code };
  }
  return { exitCode: 0 };
}

export function formatResult(context, status, result, maxBytes = 1048576) {
  const { exitCode, ...details } = status;
  const body = { ok: exitCode === 0, ...context, ...details, result };
  const json = JSON.stringify(body);
  const bytes = Buffer.byteLength(json);
  if (bytes <= maxBytes) return { exitCode, json };
  const info = status.error ?? (typeof result?.error === 'object' ? result.error : undefined) ?? result ?? {};
  const report = result?.report ?? result?.receipt ?? result?.identity ?? info.report ?? info;
  const recovery = info.recovery ?? result?.recovery;
  const brief = { ok: body.ok, truncated: true, bytes };
  const evidence = {
    command: context.command, action: context.action, code: status.code ?? info.code, causeCode: info.causeCode,
    requestId: info.requestId ?? result?.request_id ?? report.request_id ?? report.requestId ?? result?.source?.requestId ?? context.requestId,
    state: result?.state, outcome: result?.outcome, status: report.status, lockRetained: info.lockRetained, buildPending: info.buildPending,
    recovery: recovery && { outcome: recovery.outcome, publication: recovery.publication, replayAllowed: recovery.replayAllowed,
      automaticRetry: recovery.automaticRetry, mayHaveModifiedAsset: recovery.mayHaveModifiedAsset },
    session: info.session ?? report.session ?? context.session, project: context.project ?? report.project,
    receiptPath: info.receiptPath ?? result?.receiptPath ?? result?.source?.receiptPath, lockPath: info.lockPath,
    stage: info.stage ?? result?.stage, phase: info.phase ?? info.diagnostic?.phase, target: context.target ?? report.asset,
    saved: report.saved, possiblyModified: report.possibly_modified, nextAction: info.nextAction ?? recovery?.nextAction ?? result?.nextAction,
  };
  // Keep the original lookup ID even when a later field cannot fit.
  for (const [key, value] of Object.entries(evidence)) {
    if (value === undefined) continue;
    brief[key] = value;
    if (Buffer.byteLength(JSON.stringify(brief)) > maxBytes) delete brief[key];
  }
  return { exitCode, json: JSON.stringify(brief) };
}
