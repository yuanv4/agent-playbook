import path from 'node:path';
import { OFFLINE_READ_BUILDS, HISTORICAL_DATA_BUILD_ID } from './contract/wire.mjs';
import { OFFLINE_TRUST_LIMITATION } from './offline-trust.mjs';

export const RECEIPT_QUERY_LIMITS = Object.freeze({ maxInputBytes: 16 * 1024 * 1024, maxOutputBytes: 16384 });
const text = value => typeof value === 'string' && value.trim().length > 0;
const bytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8');

export function receiptQueryArguments(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('receipt query arguments must be an object');
  const common = ['domain', 'project', 'asset', 'session', 'build', 'requestId', 'receiptPath', 'maxOutputBytes'];
  const selectors = input.domain === 'graph' ? ['graphPath', 'nodePath', 'pinId'] : input.domain === 'data' ? ['propertyName', 'rowName'] : [];
  if (!selectors.length || Object.keys(input).some(key => !common.includes(key) && !selectors.includes(key))) throw new TypeError('invalid domain or receipt query argument');
  const args = { ...input, maxOutputBytes: input.maxOutputBytes ?? RECEIPT_QUERY_LIMITS.maxOutputBytes };
  if (!['project', 'asset', 'session', 'build', 'requestId', 'receiptPath'].every(key => text(args[key])) || !path.isAbsolute(args.receiptPath)) throw new TypeError('receipt query requires explicit identities and an absolute receiptPath');
  const builds = args.domain === 'graph' ? OFFLINE_READ_BUILDS : [...OFFLINE_READ_BUILDS, HISTORICAL_DATA_BUILD_ID];
  if (!builds.includes(args.build)) throw new TypeError('unsupported receipt build');
  if (!Number.isSafeInteger(args.maxOutputBytes) || args.maxOutputBytes < 4096 || args.maxOutputBytes > 65536) throw new TypeError('maxOutputBytes must be an integer from 4096 to 65536');
  if (selectors.some(key => Object.hasOwn(args, key) && !text(args[key]))) throw new TypeError('query selectors must be nonempty strings');
  if (args.domain === 'graph' && (!text(args.graphPath) || (Object.hasOwn(args, 'pinId') && !text(args.nodePath)))) throw new TypeError('graphPath is required; pinId also requires nodePath');
  if (args.domain === 'data' && !text(args.propertyName)) throw new TypeError('propertyName is required');
  return args;
}

export function receiptFact(record, key) {
  if (record && Object.hasOwn(record, key)) return { state: 'present', value: record[key] };
  if (record && Object.hasOwn(record, `${key}_omitted`)) return { state: 'omitted', reason: record[`${key}_omitted`] };
  return { state: 'missing' };
}

export function finishReceiptQuery(args, report, selection, limitations = []) {
  const { domain, graphPath, nodePath, pinId, propertyName, rowName } = args;
  const result = {
    identity: { project: report.project, asset: report.asset, session: report.session, build: report.build_id, requestId: report.request_id },
    receiptRef: { path: args.receiptPath, requestId: report.request_id },
    requestedScope: { domain, ...(domain === 'graph' ? { graphPath, ...(nodePath === undefined ? {} : { nodePath }), ...(pinId === undefined ? {} : { pinId }) } : { propertyName, ...(rowName === undefined ? {} : { rowName }) }) },
    ...selection,
    source: { view: report.view, scope: report.scope, reportVersion: report.report_version, completeForScope: report.complete_for_scope },
    limitations: [OFFLINE_TRUST_LIMITATION, ...limitations],
  };
  if (bytes(result) > args.maxOutputBytes && result.adjacent !== undefined) {
    result.adjacent = { state: 'omitted', reason: 'output_budget' };
    result.coverage.complete = false;
    result.coverage.reasons = [...new Set([...result.coverage.reasons, 'output_budget'])];
  }
  const fields = Object.entries(result.selectedFacts).sort((a, b) => bytes(b[1]) - bytes(a[1]));
  for (const [key] of fields) {
    if (bytes(result) <= args.maxOutputBytes) break;
    result.selectedFacts[key] = { state: 'omitted', reason: 'output_budget' };
    result.coverage.complete = false;
    result.coverage.reasons = [...new Set([...result.coverage.reasons, 'output_budget'])];
  }
  if (bytes(result) > args.maxOutputBytes) throw new RangeError('receipt query identity or coverage metadata exceeds output budget');
  return result;
}
