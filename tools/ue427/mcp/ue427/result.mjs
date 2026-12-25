import { lstat, open } from 'node:fs/promises';
import { dirname, relative } from 'node:path';
import { CODES } from '../../src/errors.mjs';
import { localPath } from './files.mjs';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MIN_PNG_BYTES = 57; // 8B signature + 25B IHDR + >=12B IDAT + 12B IEND
export const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024;

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function sameFileIdentity(a, b) {
  if (typeof a?.ino !== 'number' || typeof b?.ino !== 'number' || a.ino <= 0 || b.ino <= 0) return false;
  if (typeof a?.dev !== 'number' || typeof b?.dev !== 'number' || a.dev <= 0 || b.dev <= 0) return false;
  if (typeof a?.mtimeMs !== 'number' || typeof b?.mtimeMs !== 'number' || !Number.isFinite(a.mtimeMs) || !Number.isFinite(b.mtimeMs) || a.mtimeMs <= 0 || b.mtimeMs <= 0) return false;
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

function isValidPngBuffer(bytes, report) {
  if (bytes.length < MIN_PNG_BYTES) return false;
  if (!bytes.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) return false;
  let offset = PNG_MAGIC.length;
  let sawIhdr = false;
  let sawIdat = false;
  let sawIend = false;
  while (offset + 12 <= bytes.length) {
    const len = bytes.readUInt32BE(offset);
    if (len > bytes.length - offset - 12) return false;
    const type = bytes.subarray(offset + 4, offset + 8).toString('latin1');
    if (!/^[A-Za-z]{4}$/.test(type)) return false;
    const expectedCrc = bytes.readUInt32BE(offset + 8 + len);
    if (crc32(bytes.subarray(offset + 4, offset + 8 + len)) !== expectedCrc) return false;
    const dataStart = offset + 8;
    if (!sawIhdr) {
      if (type !== 'IHDR' || len !== 13) return false;
      const width = bytes.readUInt32BE(dataStart);
      const height = bytes.readUInt32BE(dataStart + 4);
      if (width <= 0 || height <= 0) return false;
      if (Number.isInteger(report?.width) && width !== report.width) return false;
      if (Number.isInteger(report?.height) && height !== report.height) return false;
      sawIhdr = true;
    } else if (type === 'IHDR') {
      return false;
    } else if (type === 'IDAT') {
      if (len > 0) sawIdat = true;
    } else if (type === 'IEND') {
      if (len !== 0) return false;
      sawIend = true;
      offset += 12;
      break;
    }
    offset += 12 + len;
  }
  return sawIhdr && sawIdat && sawIend && offset === bytes.length;
}

export async function readInlineScreenshot(result, { project, verifiedPath, maxBytes = MAX_INLINE_IMAGE_BYTES } = {}) {
  const report = result?.report;
  const outputPath = report?.output_path;
  if (report?.status !== 'ok' || typeof outputPath !== 'string' || !verifiedPath || !project) {
    return { media: [], omittedReason: 'screenshot_unavailable' };
  }
  if (Number.isInteger(report.bytes)) {
    if (report.bytes > maxBytes) return { media: [], omittedReason: 'image_exceeds_budget' };
    if (report.bytes < MIN_PNG_BYTES) return { media: [], omittedReason: 'invalid_png' };
  }
  try {
    const resolved = await localPath(outputPath, dirname(project));
    if (relative(verifiedPath, resolved)) {
      return { media: [], omittedReason: 'path_mismatch' };
    }
    const preStat = await lstat(resolved);
    if (preStat.isSymbolicLink() || !preStat.isFile() || preStat.nlink > 1) {
      return { media: [], omittedReason: 'unsafe_file' };
    }
    const handle = await open(resolved, 'r');
    let bytes;
    let info;
    try {
      info = await handle.stat();
      if (!info.isFile() || info.nlink > 1 || !sameFileIdentity(preStat, info)) {
        return { media: [], omittedReason: 'unsafe_file' };
      }
      if (info.size > maxBytes) {
        return { media: [], omittedReason: 'image_exceeds_budget' };
      }
      if (info.size < MIN_PNG_BYTES) {
        return { media: [], omittedReason: 'invalid_png' };
      }
      if (Number.isInteger(report.bytes) && info.size !== report.bytes) {
        return { media: [], omittedReason: 'size_mismatch' };
      }
      // Strictly bounded read via single open handle (+1 byte sentinel to detect concurrent growth).
      const buf = Buffer.allocUnsafe(info.size + 1);
      let offset = 0;
      while (offset < buf.length) {
        const { bytesRead } = await handle.read(buf, offset, buf.length - offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== info.size) {
        return { media: [], omittedReason: 'size_changed' };
      }
      bytes = buf.subarray(0, offset);
    } finally {
      await handle.close();
    }
    // Re-verify path resolution and file identity after reading to catch directory/file swaps.
    const postResolved = await localPath(outputPath, dirname(project));
    if (relative(verifiedPath, postResolved)) {
      return { media: [], omittedReason: 'path_changed' };
    }
    const postStat = await lstat(postResolved);
    if (postStat.isSymbolicLink() || !postStat.isFile() || postStat.nlink > 1 || !sameFileIdentity(info, postStat)) {
      return { media: [], omittedReason: 'path_changed' };
    }
    if (!isValidPngBuffer(bytes, report)) {
      return { media: [], omittedReason: 'invalid_png' };
    }
    return {
      media: [{ type: 'image', mimeType: 'image/png', data: bytes.toString('base64') }],
      omittedReason: undefined,
    };
  } catch {
    return { media: [], omittedReason: 'read_failed' };
  }
}

const dependencies = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'editor_endpoint_unavailable', 'runtime_identity_unverified',
  'runtime_mismatch', 'engine_not_found', 'invalid_engine', 'unsupported_engine', 'maintenance_required', 'live_version_mismatch', 'server_build_mismatch',
  'query_artifact_unavailable', 'query_artifact_ambiguous', 'query_artifact_mismatch', 'query_runtime_mismatch', 'python_plugin_unavailable',
  'ops_module_unavailable']);

function categoryFor(code) {
  if (code === CODES.invalidArgs) return 'invalid';
  if (code === CODES.approvalDenied) return 'denied';
  if (dependencies.has(code)) return 'unavailable';
  if (code === 'outcome_unknown') return 'unknown';
  if (code === CODES.timeout) return 'timeout';
  if (code === CODES.cancelled) return 'cancelled';
  return 'failed';
}

export function failure(error, signal) {
  if (!(error instanceof Error) && (error === null || typeof error !== 'object')) error = new Error(String(error ?? 'Operation failed'));
  const invalid = error instanceof TypeError || error instanceof SyntaxError || error instanceof RangeError;
  const code = error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA' ? CODES.invalidArgs
    : error.code ?? (invalid ? CODES.invalidArgs : CODES.operationFailed);
  const status = signal?.aborted ? (signal.reason?.name === 'AbortError' ? CODES.cancelled : signal.reason?.code ?? CODES.cancelled) : code;
  const detail = { code: status, message: error.message };
  if (code !== status) detail.causeCode = code;
  for (const key of ['phase', 'stage', 'diagnostic', 'nativeError', 'requestId', 'session', 'receiptPath', 'report', 'recovery', 'nextAction', 'lockRetained', 'buildPending', 'lockPath', 'lockWarning', 'transactionId', 'diskCommitted', 'runtimeActivated', 'candidateManifestSha256', 'lockOwner', 'rejectedBeforeExecution']) {
    if (error[key] !== undefined) detail[key] = error[key];
  }
  if (detail.rejectedBeforeExecution && status === code) {
    const reason = detail.nativeError ?? code;
    if (reason === 'ops_generation_changed_while_queued' || reason === 'ops_module_unavailable') {
      detail.code = reason;
      detail.recovery = {
        publication: 'not_published', outcome: 'not_executed', mayHaveModifiedAsset: false, replayAllowed: false,
        ...detail.recovery,
        nextAction: reason === 'ops_generation_changed_while_queued'
          ? 'Verify the current Ops generation and inspect fresh values before submitting a new request. Do not replay the queued request.'
          : 'Check the target session and its active Ops modules. Review and activate the required domain before submitting a new request.',
      };
    }
  }
  return { category: detail.recovery?.outcome === 'unknown' || detail.buildPending ? 'unknown' : categoryFor(detail.code), error: detail };
}

export function outcome(result, group) {
  const report = result.report ?? result.receipt ?? result;
  const reason = result.error?.code ?? result.errorCode ?? result.diagnostic?.code ?? report.error?.code ?? report.errorCode;
  if (result.state === 'unknown' || report.state === 'unknown' || result.outcome === 'unknown' || report.outcome === 'unknown') return { category: 'unknown', code: reason ?? 'outcome_unknown' };
  if (result.state === 'activated_not_committed' || report.state === 'activated_not_committed' || result.outcome === 'activated_not_committed' || report.outcome === 'activated_not_committed') {
    return { category: 'failed', code: result.state === 'activated_not_committed' || report.state === 'activated_not_committed' ? 'activated_not_committed' : reason ?? 'activated_not_committed' };
  }
  if (result.buildPending || reason === 'build_result_unknown' || result.error?.recovery?.outcome === 'unknown' || result.recovery?.outcome === 'unknown' ||
      (group === 'lookup' && (result.state !== 'completed' || !result.receipt?.status))) return { category: 'unknown', code: reason ?? 'outcome_unknown' };
  if (result.status === 'maintenance_required' || report.status === 'maintenance_required') return { category: 'unavailable', code: 'maintenance_required' };
  const preflight = report.runtimePreflight;
  if (result.status === 'live_version_mismatch' || preflight?.compatible === false || preflight?.identity?.state === 'conflict') return { category: 'unavailable', code: 'runtime_mismatch' };
  const failed = value => value?.ok === false || ['error', 'failed', 'rejected', 'busy', 'cancelled', 'unsupported', 'partial'].includes(value?.status) || ['failed', 'cancelled'].includes(value?.outcome);
  if (failed(result) || failed(report) || reason || result.reopen?.errorCode || result.validation?.state === 'invalid' ||
    report.succeeded === false && group !== 'build' || report.error || result.error || result.route === 'blocked') {
    const code = reason ?? result.reopen?.errorCode ?? result.validation?.errors?.[0]?.code ?? result.blockedReason ?? CODES.operationFailed;
    return { category: categoryFor(code), code };
  }
  return { category: 'ok' };
}

export function formatResult(context, status, result, maxBytes = 1048576, media = []) {
  const { category, ...details } = status;
  const body = { ok: category === 'ok', ...context, ...details, result };
  const json = JSON.stringify(body);
  const bytes = Buffer.byteLength(json);
  const content = text => [{ type: 'text', text }, ...media];
  if (bytes <= maxBytes) return { category, json, content: content(json) };
  const info = status.error ?? (typeof result?.error === 'object' ? result.error : undefined) ?? result ?? {};
  const report = result?.report ?? result?.receipt ?? result?.identity ?? info.report ?? info;
  const recovery = info.recovery ?? result?.recovery;
  const brief = { ok: body.ok, truncated: true, bytes };
  const evidence = {
    command: context.command, action: context.action, code: status.code ?? info.code, causeCode: info.causeCode,
    requestId: info.requestId ?? result?.request_id ?? report.request_id ?? report.requestId ?? result?.source?.requestId ?? context.requestId,
    state: result?.state ?? report.state, lockOwner: result?.lockOwner ?? info.lockOwner, outcome: result?.outcome ?? report.outcome, status: report.status, lockRetained: info.lockRetained, buildPending: info.buildPending,
    transactionId: result?.transactionId ?? report.transactionId ?? info.transactionId,
    diskCommitted: result?.diskCommitted ?? report.diskCommitted ?? info.diskCommitted,
    runtimeActivated: result?.runtimeActivated ?? report.runtimeActivated ?? info.runtimeActivated,
    candidateManifestSha256: result?.candidateManifestSha256 ?? report.candidateManifestSha256 ?? info.candidateManifestSha256,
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
  const compact = JSON.stringify(brief);
  return { category, json: compact, content: content(compact) };
}
