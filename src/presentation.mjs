import { ALL_SUMMARY_KEYS, MAX_MODEL_BYTES, SUMMARY_COMMON_KEYS, summaryKeysFor } from './contract/wire.mjs';

const plainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const bytes = (text) => Buffer.byteLength(text, 'utf8');
const pathPrefix = (path) => {
  let prefix = path.slice(0, 1024);
  if (prefix.length < path.length && /[\uD800-\uDBFF]/.test(prefix.at(-1)) && /[\uDC00-\uDFFF]/.test(path[prefix.length])) prefix = prefix.slice(0, -1);
  return prefix;
};

function summaryKeys(hint) {
  if (!hint || !hint.operation) return ALL_SUMMARY_KEYS;
  return [...summaryKeysFor(hint.operation, hint.view), ...SUMMARY_COMMON_KEYS];
}

/**
 * Model-facing compatible report: a bounded index over the receipt on disk.
 * `hint` is `{ operation, view }`; it selects the contract's field priority.
 * Without a hint the historical full priority order is used, which is
 * behaviourally identical because absent fields are skipped.
 */
export function summarize(value, hint) {
  if (!plainObject(value) || !plainObject(value.report) || typeof value.receiptPath !== 'string' ||
      typeof value.elapsedMs !== 'number' || !Number.isFinite(value.elapsedMs) || value.elapsedMs < 0) {
    throw new TypeError('value must contain report, receiptPath, and nonnegative finite elapsedMs');
  }
  const { report, receiptPath, elapsedMs } = value;
  const clientReport = { ...report,
    report_version: typeof report.report_version === 'string' ? report.report_version : 'unknown',
    build_id: typeof report.build_id === 'string' ? report.build_id : 'unknown',
    capabilities: Array.isArray(report.capabilities) ? report.capabilities : [],
    capability_status: Array.isArray(report.capabilities) ? 'reported' : 'unknown',
    client_elapsed_ms: elapsedMs, client_elapsed_scope: report.status === 'maintenance_required' ? 'automatic preflight and maintenance' : 'request serialization through receipt read' };
  if (report.status !== 'ok') {
    const modelReport = Object.fromEntries(Object.entries(clientReport).filter(([key]) => !['schema', 'request_id', 'source'].includes(key)));
    modelReport.receiptPath = receiptPath;
    const fullText = JSON.stringify(modelReport);
    if (bytes(fullText) <= MAX_MODEL_BYTES) return fullText;
  }
  const receiptRole = report.status === 'maintenance_required' && receiptPath &&
    ['status_handshake', 'inspection_failure'].includes(report.maintenance?.receipt_role)
    ? report.maintenance.receipt_role : undefined;
  const summary = { truncated: true, receiptPath, ...(receiptRole ? { receipt_role: receiptRole } : {}) };
  // Reserve room for omission markers even when the path alone nearly fills the budget.
  // Impossible filesystem paths can also reach this standalone formatter.
  if (bytes(JSON.stringify(summary)) > MAX_MODEL_BYTES - 2048) {
    summary.receiptPath = '';
    delete summary.receipt_role;
    // A truncated path cannot locate the receipt; omit both path and provenance.
    summary.receiptPathTruncated = true;
  }
  if (plainObject(report.cached_subpaths)) {
    summary.cached_subpaths = { omitted: true, reason: 'See receiptPath for complete cached path snapshot', path_count: report.cached_subpaths.paths?.length };
    for (const key of ['package_path', 'recursive', 'source']) {
      const candidate = { ...summary.cached_subpaths, [key]: report.cached_subpaths[key] };
      if (bytes(JSON.stringify({ ...summary, cached_subpaths: candidate })) <= MAX_MODEL_BYTES - 2048) summary.cached_subpaths = candidate;
    }
  }
  if (plainObject(report.discovery)) {
    const discovery = { omitted: true, reason: 'See receiptPath for the complete discovery list' };
    summary.discovery = discovery;
    const fields = { package_path: report.discovery.package_path, recursive: report.discovery.recursive,
      asset_class: report.discovery.asset_class, source: report.discovery.source,
      asset_count: report.discovery.assets?.length };
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) continue;
      discovery[key] = value;
      if (bytes(JSON.stringify(summary)) > MAX_MODEL_BYTES - 2048) {
        delete discovery[key];
        (discovery.omitted_metadata ??= []).push(key);
      }
    }
  }
  for (const key of summaryKeys(hint)) {
    if (clientReport[key] === undefined) continue;
    if (key === 'maintenance' && summary.receiptPathTruncated && plainObject(clientReport.maintenance)) {
      const { receipt_role, ...maintenance } = clientReport.maintenance;
      clientReport.maintenance = maintenance;
    }
    const candidate = { ...summary, [key]: clientReport[key] };
    if (bytes(JSON.stringify(candidate)) <= MAX_MODEL_BYTES - 1024) summary[key] = clientReport[key];
    else (summary.omitted_metadata ??= []).push(key);
  }
  if (plainObject(report.niagara)) {
    summary.niagara = { omitted: true, reason: 'bounded summary; see receiptPath for full Niagara structure' };
  }
  if (plainObject(report.defaults)) summary.defaults = { omitted: true, reason: 'bounded summary; see receiptPath for defaults and explicit native omissions' };
  if (plainObject(report.data)) summary.data = { omitted: true, reason: 'bounded summary; see receiptPath for data and explicit native omissions' };
  if (plainObject(report.material)) summary.material = { omitted: true, reason: 'bounded summary; see receiptPath for material and explicit native omissions' };
  if (plainObject(report.static_mesh)) summary.static_mesh = { omitted: true, reason: 'bounded summary; see receiptPath for Static Mesh structure' };
  summary.field_directory = [];
  for (const key of Object.keys(report).filter((key) => !['schema', 'request_id', 'source'].includes(key))) {
    const candidate = [...summary.field_directory, key.slice(0, 128)];
    if (bytes(JSON.stringify({ ...summary, field_directory: candidate })) > MAX_MODEL_BYTES - 1024) {
      summary.field_directory_truncated = true;
      break;
    }
    summary.field_directory = candidate;
  }
  summary.counts = {
    functions: Array.isArray(report.generated_functions) ? report.generated_functions.length : undefined,
    contract_members: Array.isArray(report.contract_members) ? report.contract_members.length : undefined,
    widgets: Array.isArray(report.widgets) ? report.widgets.length : undefined,
  };
  for (const [key, source] of Object.entries({ animations: 'animation_count', graphs: 'graph_count', nodes: 'node_count', pins: 'pin_count' })) {
    if (Number.isSafeInteger(report[source]) && report[source] >= 0) summary.counts[key] = report[source];
  }
  if (summary.discovery && report.discovery.tag_names !== undefined) {
    summary.discovery.tag_names = report.discovery.tag_names;
    if (bytes(JSON.stringify(summary)) > MAX_MODEL_BYTES && Array.isArray(report.discovery.tag_names)) {
      summary.discovery.tag_names = [];
      summary.discovery.tag_names_truncated = true;
      for (const name of report.discovery.tag_names) {
        summary.discovery.tag_names.push(name);
        if (bytes(JSON.stringify(summary)) > MAX_MODEL_BYTES) {
          summary.discovery.tag_names.pop();
          break;
        }
      }
    } else if (bytes(JSON.stringify(summary)) > MAX_MODEL_BYTES) {
      delete summary.discovery.tag_names;
      (summary.discovery.omitted_metadata ??= []).push('tag_names');
    }
  }
  let text = JSON.stringify(summary);
  if (bytes(text) > MAX_MODEL_BYTES) {
    // Keep the receipt and compact discovery ahead of optional metadata.
    for (const key of [...summaryKeys(hint)].reverse()) {
      if (summary[key] === undefined) continue;
      delete summary[key];
      (summary.omitted_metadata ??= []).push(key);
      text = JSON.stringify(summary);
      if (bytes(text) <= MAX_MODEL_BYTES) return text;
    }
    delete summary.field_directory;
    summary.field_directory_truncated = true;
    delete summary.counts;
    text = JSON.stringify(summary);
  }
  if (bytes(text) > MAX_MODEL_BYTES) {
    // Last resort for unusually large standalone inputs; never alter the receipt.
    const fallback = { truncated: true, receiptPath: summary.receiptPath,
      ...(summary.receipt_role ? { receipt_role: summary.receipt_role } : {}),
      ...(summary.receiptPathTruncated ? { receiptPathTruncated: true } : {}), omitted_metadata: ['all report fields'] };
    let compact = JSON.stringify(fallback);
    if (bytes(compact) > MAX_MODEL_BYTES) {
      const minimal = { truncated: true, receiptPath: '', receiptPathTruncated: true };
      compact = JSON.stringify(minimal);
      if (bytes(compact) > MAX_MODEL_BYTES) compact = '{}';
    }
    return compact;
  }
  return text;
}
