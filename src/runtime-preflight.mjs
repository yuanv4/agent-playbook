import { editorRequest as defaultEditorRequest } from './client.js';
import { statusRequest } from './request.mjs';
import { isCompatibleBridge } from './bridge-compatibility.js';
import { assessRuntimeIdentity } from './runtime-identity.mjs';
import { CODES } from './errors.mjs';

export async function runtimePreflight(request, { editorRequest = defaultEditorRequest, pluginPath, signal } = {}) {
  const cancelled = () => {
    if (signal?.aborted) throw Object.assign(new Error('Runtime preflight cancelled; no further request will be published'), { code: CODES.cancelled });
  };
  cancelled();
  const receipt = await editorRequest(statusRequest(request.project, request.session), { signal });
  cancelled();
  const live = receipt.report;
  const compatible = isCompatibleBridge(live, request.operation, request.view);
  if (compatible) {
    if (typeof live.session !== 'string' || !live.session) throw new Error('Editor handshake missing session');
    if (request.session !== undefined && live.session !== request.session) throw new Error('Editor handshake session mismatch');
  }
  return { receipt, compatible, identity: { ...assessRuntimeIdentity(live, { pluginPath }), receiptPath: receipt.receiptPath, requestId: live.request_id } };
}
