import { manageBridge as defaultManager } from './bridge-manager.js';
import { editorRequest as defaultRequest } from './client.js';
import { runtimePreflight } from './runtime-preflight.mjs';
import { CODES } from './errors.mjs';
import { BUILD_ID } from './contract/wire.mjs';
import { withSession } from './request.mjs';

const current = (value) => ['current_unverified', 'cache_verified'].includes(value);
const cancelled = (signal) => { if (signal?.aborted) throw new Error('Auto-maintenance cancelled; no further request will be published'); };

/**
 * Read-path maintenance policy: one preflight per ordinary read. Never retries
 * a published mailbox request. Consumes only the manager's `outcome`,
 * `conflicts` and the few disk facts it needs to decide.
 */
export function createAutoMaintenance({ manageBridge = defaultManager, editorRequest = defaultRequest } = {}) {
  return async function autoMaintenance(request, { signal } = {}) {
    if (!['status', 'query', 'read', 'inspect', 'inspect_niagara'].includes(request.operation)) throw new TypeError('Read preflight does not accept write or discovery operations');
    const { project, session } = request;
    cancelled(signal);
    const started = Date.now();
    let receipt;
    const wrap = (reason, details, nextAction, receiptPath = receipt?.receiptPath ?? '', receiptRole = 'status_handshake') => ({
      report: { status: 'maintenance_required', project, maintenance: { reason, ...details, ...(receiptPath ? { receipt_role: receiptRole } : {}) }, nextAction, receiptPath, client_elapsed_scope: 'automatic preflight and maintenance' },
      receiptPath, elapsedMs: Math.max(0, Date.now() - started),
    });
    let check;
    try { check = await manageBridge({ project, action: 'check' }, { signal }); }
    catch (error) { check = { outcome: 'failed', status: 'error', errorCode: error.code ?? 'operation_failed', error: String(error.message).slice(0, 1800) }; }
    cancelled(signal);
    if (check?.outcome !== 'checked' || !['missing', 'outdated_or_incompatible', 'current_unverified', 'cache_verified'].includes(check.installed) ||
        typeof check.pluginEnabled !== 'boolean' || !Number.isSafeInteger(check.editorCount) || check.editorCount < 0) {
      const nextAction = check?.errorCode === CODES.serverBuildMismatch && typeof check.nextAction === 'string' && check.nextAction
        ? check.nextAction
        : 'Resolve the maintenance diagnostic, then invoke the normal read again.';
      return wrap('check_failed', { check }, nextAction);
    }
    if (check.conflicts?.length) {
      return wrap('plugin_conflict', { check }, check.nextAction ?? 'Inspect conflicting copies manually before planning maintenance. No files were moved.');
    }
    const healthyDisk = current(check.installed) && check.pluginEnabled;
    if (healthyDisk && (check.editorScope?.blocking ?? check.editorCount) === 0) {
      return wrap('start_editor_required', { check }, 'Start the project Editor, then invoke the normal read again.');
    }
    if (healthyDisk) {
      // Preserve the caller session expectation on the fresh handshake. Timeout,
      // cancellation, mismatched sessions, and other mailbox failures stay explicit.
      const runtime = await runtimePreflight(request, { editorRequest, pluginPath: check.pluginPath, signal });
      receipt = runtime.receipt;
      cancelled(signal);
      const live = receipt.report;
      if (runtime.compatible && (request.operation !== 'query' || request.query.artifact.bridge === live.build_id)) {
        const runtimeIdentity = runtime.identity;
        if (runtimeIdentity.state === 'conflict') return wrap('runtime_identity_conflict', { check, runtimeIdentity }, 'Resolve the disagreement between the loaded module, module record and checked plugin before reading. No inspection was published.');
        let result;
        try {
          result = request.operation === 'status' ? receipt : await editorRequest(withSession(request, session ?? live.session), {
            signal, ...(request.operation === 'query' ? { queryRuntime: live } : {}),
          });
        } catch (error) {
          if (error?.code === CODES.editorBusy) {
            const nativeError = typeof error.nativeError === 'string' && Buffer.byteLength(error.nativeError, 'utf8') <= 512 ? error.nativeError : undefined;
            return wrap('editor_busy', { check, live: { buildId: live.build_id, session: live.session }, busy: error.message,
              failure: { code: error.code, nativeError, ...(nativeError === undefined && error.nativeError !== undefined ? { nativeErrorOmitted: true } : {}), requestId: error.requestId, recovery: error.recovery } },
              'Finish the editor operation that is blocking reads (PIE, compile, save or load), then invoke the normal read again. The request was not retried.', typeof error.receiptPath === 'string' ? error.receiptPath : '', 'inspection_failure');
          }
          throw error;
        }
        const pinned = check.ops?.activeManifestSha256;
        const active = live.ops_pack?.activeManifestSha256;
        const drift = request.operation === 'status' && pinned && typeof active === 'string' && pinned !== active;
        return { ...result, report: { ...result.report, autoMaintenance: { disk: check.installed, pluginEnabled: true,
          ...(drift && { opsDiagnostic: { code: 'ops_session_manifest_differs', session: live.session,
            trustedManifestSha256: pinned, runtimeManifestSha256: active } }),
          live: 'verified', buildId: live.build_id, runtimeIdentity } } };
      }
    }
    return wrap('explicit_maintenance_required', { check, ...(receipt ? { live: { buildId: receipt.report.build_id, expectedBuildId: BUILD_ID, capabilities: receipt.report.capabilities, session: receipt.report.session } } : {}) },
      receipt && receipt.report.build_id !== BUILD_ID
        ? `Running Editor bridge (${receipt.report.build_id ?? 'unknown'}) does not match the MCP server (${BUILD_ID}). Check whether the Editor needs a restart after plugin deployment or the host MCP server needs to be reconnected or restarted.`
        : receipt ? 'Check the requested capability, session and artifact against the live bridge. Continue independent work. No read was retried or upgrade started.'
          : check.nextAction ?? 'Check that the current bridge is installed and enabled. Prepare a cache with approval if needed. Defer deployment until affected Editors exit.');
  };
}
