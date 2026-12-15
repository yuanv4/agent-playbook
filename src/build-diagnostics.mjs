import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

const DEFAULT_MAX_DIAGNOSTICS = 100;
const DEFAULT_MAX_LOG_BYTES = 4 * 1024 * 1024;

// Trailing wrapper lines that report an exit status rather than the root cause.
const SUMMARY_ONLY_PATTERNS = [
  /^AutomationTool exiting with ExitCode=(?!0\b)/i,
  /^UnrealHeaderTool failed\b/i,
  /^BUILD FAILED\b/i,
  /^RunUAT\.bat ERROR:/i,
  /^LogInit: Display: Failure - /i,
  /^LINK : fatal error LNK1120:/i,
];

const MSVC_COMPILE_RE = /^(.+?)\((\d+)(?:,(\d+))?\)\s*:\s*(fatal error|error|warning)\s+([A-Z]+\d+)\s*:\s*(.+)$/;
const UHT_FILE_ERROR_RE = /^(.+?\.h(?:pp)?)\((\d+)\)\s*:\s*(Error|Warning)\s*:\s*(.+)$/;
const CLANG_COMPILE_RE = /^([A-Za-z]:[^:]+|[^:\s][^:]*\.(?:h|hpp|c|cc|cpp|cxx|mm|m)):(\d+):(\d+):\s*(fatal error|error|warning)\s*:\s*(.+)$/;
const MSVC_LINK_RE = /^(.+?)\s*:\s*(fatal error|error|warning)\s+(LNK\d+)\s*:\s*(.+)$/;
const LLD_LINK_RE = /^ld(?:\.lld)?\s*:\s*(error|warning)\s*:\s*(.+)$/i;
const UE_LOG_RE = /^(?:\[[^\]]+\]\s*)*(Log[A-Za-z0-9_]+)\s*:\s*(Error|Warning)\s*:\s*(.+)$/;
const UBT_ERROR_RE = /^(?:ERROR|Error)\s*:\s*(.+)$/;
const GRADLE_TASK_FAIL_RE = /^>\s*Task\s+(:[^\s]+)\s+FAILED\b/;
const GRADLE_FAILURE_RE = /^FAILURE:\s*Build failed with an exception\./;
const KOTLIN_GRADLE_RE = /^e:\s*(.+?):\s*\((\d+),\s*(\d+)\):\s*(.+)$/;

function isSummaryOnly(line) {
  return SUMMARY_ONLY_PATTERNS.some((re) => re.test(line));
}

function classifyLogCategoryStage(category) {
  if (/^LogCook/i.test(category) || /^LogPackage/i.test(category) || /^LogAsset/i.test(category)) return 'cook';
  if (/^LogLiveCoding/i.test(category)) return 'live_coding';
  if (/^LogBlueprint/i.test(category) || /^LogKismet/i.test(category)) return 'cook';
  return 'uat';
}

export function parseBuildDiagnostics(text, { exitCode = null, maxDiagnostics = DEFAULT_MAX_DIAGNOSTICS } = {}) {
  const input = typeof text === 'string' ? text : String(text ?? '');
  const lines = input.split(/\r?\n/);
  const diagnostics = [];
  let truncated = false;
  let firstCausalError = null;
  let errorCount = 0;
  let warningCount = 0;
  let inUhtSection = false;
  let sawLiveCoding = false;
  let liveCodingSucceeded = false;

  const pushDiag = (entry) => {
    if (entry.severity === 'error') {
      errorCount++;
      if (!firstCausalError || (firstCausalError.summaryOnly && !entry.summaryOnly)) firstCausalError = entry;
    } else if (entry.severity === 'warning') warningCount++;
    if (diagnostics.length >= maxDiagnostics) {
      truncated = true;
      return;
    }
    diagnostics.push(entry);
  };

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const line = raw.trim();
    if (!line) continue;

    if (/Parsing headers for\b|UnrealHeaderTool/i.test(line)) inUhtSection = true;
    if (/Reflection code generated for\b|Building \d+ actions with/i.test(line)) inUhtSection = false;
    if (/\bLive coding\b|LogLiveCoding/i.test(line)) {
      sawLiveCoding = true;
      if (/Live coding succeeded/i.test(line)) liveCodingSucceeded = true;
    }

    const summaryOnly = isSummaryOnly(line);
    let m;

    if ((m = MSVC_LINK_RE.exec(line))) {
      pushDiag({
        stage: 'link',
        severity: m[2].includes('warning') ? 'warning' : 'error',
        file: m[1].trim(),
        line: null,
        column: null,
        code: m[3],
        message: m[4].trim(),
        rawLineNumber: i + 1,
        summaryOnly,
      });
      continue;
    }

    if ((m = MSVC_COMPILE_RE.exec(line))) {
      pushDiag({
        stage: inUhtSection ? 'uht' : 'compile',
        severity: m[4].includes('warning') ? 'warning' : 'error',
        file: m[1].trim(),
        line: Number.parseInt(m[2], 10),
        column: m[3] ? Number.parseInt(m[3], 10) : null,
        code: m[5],
        message: m[6].trim(),
        rawLineNumber: i + 1,
        summaryOnly,
      });
      continue;
    }

    if ((m = UHT_FILE_ERROR_RE.exec(line))) {
      pushDiag({
        stage: 'uht',
        severity: m[3].toLowerCase() === 'warning' ? 'warning' : 'error',
        file: m[1].trim(),
        line: Number.parseInt(m[2], 10),
        column: null,
        code: 'UHT',
        message: m[4].trim(),
        rawLineNumber: i + 1,
        summaryOnly,
      });
      continue;
    }

    if ((m = CLANG_COMPILE_RE.exec(line))) {
      pushDiag({
        stage: 'compile',
        severity: m[4].includes('warning') ? 'warning' : 'error',
        file: m[1].trim(),
        line: Number.parseInt(m[2], 10),
        column: Number.parseInt(m[3], 10),
        code: null,
        message: m[5].trim(),
        rawLineNumber: i + 1,
        summaryOnly,
      });
      continue;
    }

    if ((m = LLD_LINK_RE.exec(line))) {
      pushDiag({
        stage: 'link',
        severity: m[1].toLowerCase() === 'warning' ? 'warning' : 'error',
        file: null,
        line: null,
        column: null,
        code: 'LLD',
        message: m[2].trim(),
        rawLineNumber: i + 1,
        summaryOnly,
      });
      continue;
    }

    if ((m = KOTLIN_GRADLE_RE.exec(line))) {
      pushDiag({
        stage: 'gradle',
        severity: 'error',
        file: m[1].trim(),
        line: Number.parseInt(m[2], 10),
        column: Number.parseInt(m[3], 10),
        code: 'GRADLE',
        message: m[4].trim(),
        rawLineNumber: i + 1,
        summaryOnly,
      });
      continue;
    }

    if ((m = GRADLE_TASK_FAIL_RE.exec(line))) {
      pushDiag({
        stage: 'gradle',
        severity: 'error',
        file: null,
        line: null,
        column: null,
        code: 'GRADLE_TASK',
        message: `Task ${m[1]} FAILED`,
        rawLineNumber: i + 1,
        summaryOnly,
      });
      continue;
    }

    if (GRADLE_FAILURE_RE.test(line)) {
      pushDiag({
        stage: 'gradle',
        severity: 'error',
        file: null,
        line: null,
        column: null,
        code: 'GRADLE',
        message: line,
        rawLineNumber: i + 1,
        summaryOnly: true,
      });
      continue;
    }

    if ((m = UE_LOG_RE.exec(line))) {
      pushDiag({
        stage: classifyLogCategoryStage(m[1]),
        severity: m[2].toLowerCase() === 'warning' ? 'warning' : 'error',
        file: null,
        line: null,
        column: null,
        code: m[1],
        message: m[3].trim(),
        rawLineNumber: i + 1,
        summaryOnly,
      });
      continue;
    }

    if ((m = UBT_ERROR_RE.exec(line))) {
      const stage = sawLiveCoding && /Live coding/i.test(line)
        ? 'live_coding'
        : inUhtSection ? 'uht' : 'ubt';
      pushDiag({
        stage,
        severity: 'error',
        file: null,
        line: null,
        column: null,
        code: stage.toUpperCase(),
        message: m[1].trim(),
        rawLineNumber: i + 1,
        summaryOnly,
      });
      continue;
    }

    if (summaryOnly || /Live coding failed/i.test(line)) {
      pushDiag({
        stage: summaryOnly ? (inUhtSection ? 'uht' : 'uat') : 'live_coding',
        severity: 'error',
        file: null,
        line: null,
        column: null,
        code: summaryOnly ? null : 'LIVE_CODING',
        message: line,
        rawLineNumber: i + 1,
        summaryOnly: true,
      });
    }
  }

  const successMarker = liveCodingSucceeded || /Total execution time:|BUILD SUCCESS(?:FUL)?\b|AutomationTool exiting with ExitCode=0\b|Build succeeded/i.test(input);
  const succeeded = errorCount === 0 && (exitCode == null ? successMarker : exitCode === 0);

  const stage = firstCausalError
    ? firstCausalError.stage
    : succeeded
      ? 'succeeded'
      : sawLiveCoding ? 'live_coding' : 'unknown';

  const stripInternal = (d) => ({
    stage: d.stage,
    severity: d.severity,
    file: d.file,
    line: d.line,
    column: d.column,
    code: d.code,
    message: d.message,
    rawLineNumber: d.rawLineNumber,
  });

  return {
    stage,
    succeeded,
    exitCode,
    firstCausalError: firstCausalError ? stripInternal(firstCausalError) : null,
    errorCount,
    warningCount,
    diagnostics: diagnostics.map(stripInternal),
    truncated,
  };
}

export function diagnoseBuildLogFile(logPath, { maxDiagnostics = DEFAULT_MAX_DIAGNOSTICS, maxBytes = DEFAULT_MAX_LOG_BYTES, exitCode = null } = {}) {
  if (typeof logPath !== 'string' || !logPath || !isAbsolute(logPath)) {
    throw new TypeError('logPath must be an absolute file path');
  }
  const resolved = resolve(logPath);
  const fd = openSync(resolved, 'r');
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`Log path is not a regular file: ${resolved}`);
    const buffer = Buffer.allocUnsafe(Math.min(st.size, maxBytes));
    let size = 0;
    while (size < buffer.length) {
      const n = readSync(fd, buffer, size, buffer.length - size, null);
      if (!n) break;
      size += n;
    }
    const logTruncated = size < st.size;
    const result = parseBuildDiagnostics(buffer.toString('utf8', 0, size), { maxDiagnostics, exitCode });
    if (logTruncated && exitCode == null && result.succeeded) { result.succeeded = false; result.stage = 'unknown'; }
    return { logPath: resolved, logBytes: st.size, logTruncated, ...result };
  } finally { closeSync(fd); }
}
