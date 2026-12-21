// Private seam for offline Blueprint indices; composed indices share one parsed receipt.
import { readOfflineObservation } from '../protocol.mjs';
import { OFFLINE_READ_BUILDS, BLUEPRINT_REPORT_VERSION, BLUEPRINT_FULL_SCOPE } from '../contract/wire.mjs';

const text = x => typeof x === 'string' && x.trim().length > 0;
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);

/** Reject the first invalid budget in call order, before any receipt work. */
export function assertBudgets(values) {
  for (const value of values) if (!Number.isSafeInteger(value) || value < 0) throw new TypeError('invalid budget');
}

/** Validate the caller's identity and budgets, then parse and validate one receipt. */
export function readVerifiedBlueprintObservation(input, budgetKeys = []) {
  const { project, session, build, receipt, maxInputBytes } = input;
  const expectsAsset = Object.hasOwn(input, 'asset');
  const asset = expectsAsset ? input.asset : undefined;
  if (![project, session, build].every(text) || (expectsAsset && !text(asset)) || !OFFLINE_READ_BUILDS.includes(build) || typeof receipt !== 'string') throw new TypeError('invalid identity or receipt');
  assertBudgets([maxInputBytes, ...budgetKeys.map(key => input[key])]);
  const input_bytes = Buffer.byteLength(receipt, 'utf8');
  if (input_bytes > maxInputBytes) throw new RangeError('input byte budget exceeded');
  const value = readOfflineObservation(receipt, r => {
    if (!object(r) || r.project !== project || r.session !== session || r.build_id !== build || r.status !== 'ok' || r.view !== 'full' || r.report_version !== BLUEPRINT_REPORT_VERSION || r.scope !== BLUEPRINT_FULL_SCOPE || !Array.isArray(r.capabilities) || !text(r.request_id) || !text(r.asset) || (expectsAsset && r.asset !== asset) || typeof r.complete_for_scope !== 'boolean') throw new TypeError('receipt identity or scope mismatch');
    return { request: { operation: 'inspect', view: 'full', asset: r.asset, project, session }, requestId: r.request_id, build };
  }, object(input.source) ? input.source : input.observationSource);
  return { project, session, build, receipt: value, input_bytes };
}
