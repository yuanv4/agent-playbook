import { createHash } from 'node:crypto';

const MiB = 1024 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true });
const isObject = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const positive = x => typeof x === 'number' && Number.isFinite(x) && x > 0;
const nonnegative = x => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const integer = x => Number.isSafeInteger(x) && x > 0;
const text = x => typeof x === 'string' && x.trim().length > 0;
const digest = x => createHash('sha256').update(x).digest('hex');
const hex = (x, n) => typeof x === 'string' && new RegExp('^[0-9a-fA-F]{' + n + '}$').test(x);
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
function fault(code, location) { throw { evidenceFault: true, code, location }; }
function shape(value, required, optional, location) {
  if (!isObject(value)) fault('METADATA_SCHEMA', location);
  for (const key of Object.keys(value)) if (!required.includes(key) && !optional.includes(key)) fault('METADATA_UNKNOWN_FIELD', location + '.' + key);
  for (const key of required) if (!Object.hasOwn(value, key)) fault('METADATA_SCHEMA', location + '.' + key);
}
function jsonWithUniqueKeys(source) {
  let i = 0;
  const ws = () => { while (/[\x20\t\r\n]/.test(source[i] ?? '') && i < source.length) i++; };
  function string() {
    const start = i++;
    while (i < source.length) {
      if (source[i] === '"') { i++; return JSON.parse(source.slice(start, i)); }
      if (source[i++] === '\\') i++;
    }
    throw new SyntaxError();
  }
  function value(depth) {
    if (depth > 32) fault('METADATA_DEPTH', 'metadata');
    ws();
    if (source[i] === '{') {
      i++; ws(); const keys = new Set();
      if (source[i] === '}') { i++; return; }
      while (true) {
        ws(); if (source[i] !== '"') throw new SyntaxError();
        const key = string();
        if (keys.has(key)) fault('METADATA_DUPLICATE_KEY', 'metadata');
        keys.add(key); ws(); if (source[i++] !== ':') throw new SyntaxError();
        value(depth + 1); ws();
        if (source[i] === '}') { i++; return; }
        if (source[i++] !== ',') throw new SyntaxError();
      }
    }
    if (source[i] === '[') {
      i++; ws(); if (source[i] === ']') { i++; return; }
      while (true) { value(depth + 1); ws(); if (source[i] === ']') { i++; return; } if (source[i++] !== ',') throw new SyntaxError(); }
    }
    if (source[i] === '"') { string(); return; }
    const match = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(source.slice(i));
    if (!match) throw new SyntaxError(); i += match[0].length;
  }
  try { value(0); ws(); if (i !== source.length) throw new SyntaxError(); return JSON.parse(source); }
  catch (error) { if (error?.evidenceFault) throw error; fault('METADATA_JSON', 'metadata'); }
}
function metadataCheck(m, hasObservation) {
  shape(m, ['schema','sourceKind','capture','files','method'], ['context','focus'], 'metadata');
  if (m.schema !== 'ue427-perf-evidence-v1' || !['historical','synthetic'].includes(m.sourceKind)) fault('METADATA_SCHEMA', 'metadata');
  shape(m.capture, ['csvId','frames','logWindow'], [], 'metadata.capture');
  shape(m.capture.logWindow, ['startByte','endByte'], [], 'metadata.capture.logWindow');
  const w = m.capture.logWindow;
  if (!hex(m.capture.csvId,32) || !integer(m.capture.frames) || !Number.isSafeInteger(w.startByte) || w.startByte < 0 || !Number.isSafeInteger(w.endByte) || w.endByte <= w.startByte) fault('METADATA_SCHEMA', 'metadata.capture');
  shape(m.files, ['csvSha256','logSha256'], ['observationLogSha256'], 'metadata.files');
  if (!hex(m.files.csvSha256,64) || !hex(m.files.logSha256,64) || (hasObservation !== Object.hasOwn(m.files,'observationLogSha256')) || (hasObservation && !hex(m.files.observationLogSha256,64))) fault('METADATA_SCHEMA', 'metadata.files');
  const method = m.method;
  shape(method, ['frameColumn','frameTimeUnit','quantile','trimStartMs','trimEndMs','minimumWindowMs','budgetMs','longFrameMs','rollingWindowMs','rollingMinimumFrames'], [], 'metadata.method');
  if (!text(method.frameColumn) || method.frameTimeUnit !== 'ms' || method.quantile !== 'nearest_rank' || !nonnegative(method.trimStartMs) || !nonnegative(method.trimEndMs) || !positive(method.minimumWindowMs) || !positive(method.budgetMs) || !positive(method.longFrameMs) || !positive(method.rollingWindowMs) || !integer(method.rollingMinimumFrames)) fault('METADATA_SCHEMA', 'metadata.method');
  if (Object.hasOwn(m,'context')) {
    shape(m.context, [], ['project','map','engineVersion','mode'], 'metadata.context');
    for (const [key, v] of Object.entries(m.context)) if (v !== null && !text(v)) fault('METADATA_SCHEMA', 'metadata.context.' + key);
  }
  if (Object.hasOwn(m,'focus')) {
    const f = m.focus;
    shape(f, ['policy','captureStartMs','captureEndMs','maxGapMs','targetPid','targetHwnd','width','height','observations'], [], 'metadata.focus');
    if (!['foreground','background'].includes(f.policy) || !nonnegative(f.captureStartMs) || !positive(f.captureEndMs) || f.captureEndMs <= f.captureStartMs || !positive(f.maxGapMs) || !integer(f.targetPid) || !integer(f.targetHwnd) || !integer(f.width) || !integer(f.height) || !Array.isArray(f.observations)) fault('METADATA_SCHEMA', 'metadata.focus');
    for (const [i,o] of f.observations.entries()) {
      shape(o, ['atMs','pid','hwnd','minimized','width','height'], [], 'metadata.focus.observations.' + i);
      if (!nonnegative(o.atMs) || !Number.isSafeInteger(o.pid) || o.pid < 0 || !Number.isSafeInteger(o.hwnd) || o.hwnd < 0 || typeof o.minimized !== 'boolean' || !Number.isSafeInteger(o.width) || o.width < 0 || !Number.isSafeInteger(o.height) || o.height < 0) fault('METADATA_SCHEMA', 'metadata.focus.observations.' + i);
    }
  }
}
function csvRows(source, maxRows = Infinity, maxFields = Infinity) {
  if (source.charCodeAt(0) === 0xfeff) source = source.slice(1);
  const rows = []; let row = [], field = '', quoted = false, afterQuote = false, atStart = true;
  let fieldCount = 0;
  function pushField() {
    if (++fieldCount > maxFields) fault('CSV_FIELD_BUDGET', 'csv');
    row.push(field);
  }
  function pushRow() {
    if (rows.length === maxRows) fault('CSV_ROW_BUDGET', 'csv');
    pushField();
    rows.push(row);
  }
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) { if (c === '"') { if (source[i+1] === '"') { field += '"'; i++; } else { quoted = false; afterQuote = true; } } else field += c; continue; }
    if (afterQuote && c !== ',' && c !== '\r' && c !== '\n') fault('CSV_SYNTAX', 'csv');
    if (c === '"') { if (!atStart) fault('CSV_SYNTAX', 'csv'); quoted = true; atStart = false; }
    else if (c === ',') { pushField(); field = ''; atStart = true; afterQuote = false; }
    else if (c === '\r' || c === '\n') { if (c === '\r' && source[i+1] === '\n') i++; pushRow(); row = []; field = ''; atStart = true; afterQuote = false; }
    else { field += c; atStart = false; }
  }
  if (quoted) fault('CSV_SYNTAX', 'csv');
  if (row.length || field.length || afterQuote) pushRow();
  return rows;
}
function csvCheck(source, m) {
  const end = source.replace(/(?:\r\n|\r|\n)$/, '');
  const split = Math.max(end.lastIndexOf('\r'), end.lastIndexOf('\n'));
  if (split < 0) fault('CSV_FOOTER', 'csv.footer');
  const footer = end.slice(split + 1), rows = csvRows(end.slice(0, split + 1)), header = rows[0];
  if (rows.length < 3 || !header || header[0] !== 'EVENTS' || header.some(x => !x) || new Set(header).size !== header.length || JSON.stringify(rows.at(-1)) !== JSON.stringify(header)) fault('CSV_HEADER', 'csv');
  const index = header.indexOf(m.method.frameColumn);
  if (index <= 0) fault('CSV_FRAME_COLUMN', 'csv.header');
  const keys = new Set(); let position = 0, id;
  while (position < footer.length) {
    const comma = footer.indexOf(',', position);
    if (comma < 0) fault('CSV_FOOTER', 'csv.footer');
    const key = footer.slice(position, comma);
    if (!/^\[[^\[\],]+\]$/.test(key) || keys.has(key.toLowerCase())) fault('CSV_FOOTER', 'csv.footer');
    keys.add(key.toLowerCase()); position = comma + 1;
    if (key.toLowerCase() === '[commandline]') {
      const value = footer.slice(position);
      if (value.length < 2 || !value.startsWith('"') || !value.endsWith('"')) fault('CSV_FOOTER', 'csv.footer');
      position = footer.length;
    } else {
      const next = footer.indexOf(',', position);
      const value = footer.slice(position, next < 0 ? footer.length : next);
      if (!value || (keys.size === 1 && (key !== '[HasHeaderRowAtEnd]' || value !== '1'))) fault('CSV_FOOTER', 'csv.footer');
      if (key.toLowerCase() === '[csvid]') id = value;
      position = next < 0 ? footer.length : next + 1;
      if (next >= 0 && position === footer.length) fault('CSV_FOOTER', 'csv.footer');
    }
  }
  if (!keys.has('[hasheaderrowatend]')) fault('CSV_FOOTER', 'csv.footer');
  if (!hex(id,32) || id.toLowerCase() !== m.capture.csvId.toLowerCase()) fault('CSV_ID', 'csv.footer');
  if (rows.length - 2 !== m.capture.frames) fault('CSV_FRAME_COUNT', 'csv');
  const times = [];
  for (let i=1; i<rows.length-1; i++) {
    const row = rows[i]; if (row.length !== header.length) fault('CSV_ROW_LENGTH', 'csv.row.' + (i+1));
    for (let j=1; j<row.length; j++) if (!decimal.test(row[j].trim()) || !Number.isFinite(Number(row[j]))) fault('CSV_NUMBER', 'csv.row.' + (i+1));
    const t = Number(row[index]); if (t <= 0) fault('CSV_FRAME_TIME', 'csv.row.' + (i+1)); times.push(t);
  }
  return times;
}
function logCheck(bytes, m, observation) {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  const specs = [
    ['starting', /^Capture Start/, /^Capture Starting\r?\n$/],
    ['started', /^Capture start/, /^Capture started\. CSV ID: ([0-9A-Fa-f]{32})\r?\n$/],
    ['ending', /^Capture End(?:i|$)/, /^Capture Ending\r?\n$/],
    ['ended', /^Capture End(?:e|$)/, /^Capture Ended\. Writing CSV to file[^\r\n]*\r?\n$/],
    ['frames', /^Frames\b/, /^Frames[ \t]*:[ \t]*(\d+)\r?\n$/],
    ['finalized', /^CSV finalize/, /^CSV finalize time[^\r\n]*\r?\n$/]
  ];
  const lines = [...data.matchAll(/^(?:\[[^\]\r\n]*\])*LogCsvProfiler: Display:[ \t]*([^\r\n]*(?:\r?\n|$))/gm)];
  let last = 0; const found = {};
  for (const [name, family, format] of specs) {
    const matches = lines.filter(line => family.test(line[1]));
    if (matches.length !== 1) fault('LOG_MARKER', 'log.' + name);
    const line = matches[0], match = format.exec(line[1]);
    if (!match) fault('LOG_MARKER', 'log.' + name);
    if (line.index < last) fault('LOG_ORDER', 'log.' + name);
    last = line.index + line[0].length; found[name] = { index:line.index, length:line[0].length, value:match[1] };
  }
  if (found.started.value.toLowerCase() !== m.capture.csvId.toLowerCase() || Number(found.frames.value) !== m.capture.frames) fault('LOG_ID_OR_FRAMES', 'log');
  const start = data.lastIndexOf('\n', found.starting.index - 1) + 1, end = found.ending.index + found.ending.length;
  if (start !== m.capture.logWindow.startByte || end !== m.capture.logWindow.endByte) fault('LOG_WINDOW', 'metadata.capture.logWindow');
  if (observation && (observation.length === 0 || !Buffer.from(observation).equals(Buffer.from(bytes.subarray(start,end))))) fault('OBSERVATION_LOG_MISMATCH', 'observationLog');
}
function focusCheck(f) {
  if (!f || f.policy === 'background') return { state:'unverified' };
  const o = f.observations;
  const invalid = (code, location) => ({ state:'invalid', error:{code,location} });
  for (let i=1; i<o.length; i++) {
    if (o[i].atMs <= o[i-1].atMs) return invalid('FOCUS_ORDER', 'metadata.focus.observations.' + i);
  }
  const first = o.findLastIndex(x => x.atMs <= f.captureStartMs);
  const last = o.findIndex(x => x.atMs >= f.captureEndMs);
  if (first < 0 || last < 0 || first >= last) return invalid('FOCUS_COVERAGE', 'metadata.focus.observations');
  for (let i=first; i<=last; i++) {
    const x = o[i], location = 'metadata.focus.observations.' + i;
    if (i > first && x.atMs - o[i-1].atMs > f.maxGapMs) return invalid('FOCUS_GAP', location);
    if (x.pid !== f.targetPid || x.hwnd !== f.targetHwnd || x.minimized || x.width !== f.width || x.height !== f.height) return invalid('FOCUS_STATE', location);
  }
  return { state:'declared_window_consistent' };
}
function cumulative(values) {
  let sum = 0, correction = 0;
  return values.map(value => { const adjusted = value - correction, next = sum + adjusted; correction = (next - sum) - adjusted; return sum = next; });
}
const atLeast = (a,b,...scale) => a >= b || b-a <= 4 * Number.EPSILON * Math.max(Math.abs(a),Math.abs(b),...scale.map(Math.abs));

function frameWindow(times, trimStartMs, trimEndMs, minimumWindowMs) {
  const rawEnds = cumulative(times), duration = rawEnds.at(-1);
  if (!Number.isFinite(duration)) fault('METRICS_RANGE', 'csv');
  const first = rawEnds.findIndex((_, i) => atLeast(i ? rawEnds[i-1] : 0, trimStartMs));
  const last = rawEnds.findLastIndex(end => atLeast(duration - trimEndMs, end, duration, trimEndMs));
  const retained = first >= 0 && last >= first ? times.slice(first, last + 1) : [];
  const ends = cumulative(retained), windowDuration = ends.at(-1) ?? 0;
  if (!retained.length || !atLeast(windowDuration, minimumWindowMs)) fault('WINDOW_TOO_SHORT', 'metadata.method');
  return { first, last, duration, retained, ends, windowDuration };
}

function distribution(values, durationMs = cumulative(values).at(-1)) {
  if (!Number.isFinite(durationMs)) fault('METRICS_RANGE', 'csv');
  const sorted = [...values].sort((a,b) => a-b), quantile = p => sorted[Math.ceil(p * sorted.length)-1];
  return { count: sorted.length, meanMs: durationMs / sorted.length, p50Ms: quantile(.5), p95Ms: quantile(.95), p99Ms: quantile(.99), maxMs: sorted.at(-1) };
}

function forEachCompleteWindow(ends, width, observe) {
  let left = 0;
  for (const [index, end] of ends.entries()) {
    if (!atLeast(end, width)) continue;
    while (left <= index && atLeast(end - width, ends[left], end, width)) left++;
    observe(index + 1 - left, end);
  }
}

function metricsFor(times, method) {
  const { duration, retained, ends, windowDuration } = frameWindow(times, method.trimStartMs, method.trimEndMs, method.minimumWindowMs);
  const { count, meanMs, p50Ms, p95Ms, p99Ms } = distribution(retained, windowDuration);
  let overCount = 0, overTime = 0, run = 0, longest = 0;
  for (const t of retained) { if (t > method.budgetMs) { overCount++; overTime += t; run += t; longest = Math.max(longest,run); } else run = 0; }
  let minimum = Infinity, below = 0, complete = 0;
  forEachCompleteWindow(ends, method.rollingWindowMs, windowCount => {
    complete++;
    minimum = Math.min(minimum, windowCount);
    if (windowCount < method.rollingMinimumFrames) below++;
  });
  return { raw: { count: times.length, durationMs: duration, maxMs: times.reduce((a,b) => Math.max(a,b),0), longFrameCount: times.filter(t => t > method.longFrameMs).length }, window: { count, durationMs: windowDuration, meanMs, p50Ms, p95Ms, p99Ms, overBudgetFrameFraction: overCount/count, overBudgetTimeFraction: overTime/windowDuration, longestOverBudgetMs: longest }, rolling: { completeWindowCount: complete, minimumFrames: minimum === Infinity ? null : minimum, belowThresholdWindowCount: below } };
}

/** Summarize FrameTime (ms) from a UE CSV profiler export. The SHA-256 identifies the supplied bytes.
 * Rows and cells are capped at 250,002 and 3,000,000 respectively. Results over budget fail untruncated.
 */
export function summarizeFrameCsv(csv, { trimEdgeMs = 1000, maxInputBytes = 16 * MiB, maxOutputBytes = 16 * 1024 } = {}) {
  if (!(csv instanceof Uint8Array)) throw new TypeError('Expected CSV bytes');
  if (!nonnegative(trimEdgeMs)) throw new RangeError('Expected nonnegative trimEdgeMs');
  if (!integer(maxInputBytes) || maxInputBytes > 64 * MiB || !integer(maxOutputBytes) || maxOutputBytes < 256 || maxOutputBytes > 64 * 1024) throw new RangeError('INVALID_BUDGET');
  const fail = (code, location) => ({ validation: { state: 'invalid', errors: [{ code, location }] } });
  if (csv.byteLength > maxInputBytes) return fail('INPUT_BUDGET', 'csv');
  let source;
  try { source = decoder.decode(csv); } catch { return fail('INVALID_UTF8', 'csv'); }
  try {
    // Native metadata can include a literal quoted command line. Parse data rows separately.
    const footer = /(?:\r\n|\r|\n)\[HasHeaderRowAtEnd\],1(?:,[^\r\n]*)?(?:\r\n|\r|\n)?$/.exec(source);
    const rows = csvRows(footer ? source.slice(0, footer.index) : source, 250_002, 3_000_000);
    const header = rows.shift();
    if (!header?.length || header.some(name => !name) || new Set(header).size !== header.length) fault('CSV_HEADER', 'csv.header');
    const lastRow = rows.at(-1);
    const repeatedHeader = lastRow?.length === header.length && header.every((column, index) => column === lastRow[index]);
    if (footer && !repeatedHeader) fault('CSV_HEADER', 'csv.footer');
    if (repeatedHeader) rows.pop();
    const findColumn = name => {
      const matches = header.flatMap((column, index) => column.toLowerCase().split('/').at(-1) === name.toLowerCase() ? [index] : []);
      return matches.length === 1 ? matches[0] : -1;
    };
    const frame = findColumn('FrameTime');
    if (frame < 0) fault('CSV_FRAME_COLUMN', 'csv.header');
    if (rows.length === 0) fault('CSV_FRAME_COUNT', 'csv');
    const times = rows.map((row, index) => {
      const location = 'csv.row.' + (index + 2);
      if (row.length !== header.length) fault('CSV_ROW_LENGTH', location);
      const value = Number(row[frame]);
      if (!decimal.test(row[frame].trim()) || !positive(value)) fault('CSV_FRAME_TIME', location);
      return value;
    });
    const { first, last, duration, retained, ends, windowDuration } = frameWindow(times, trimEdgeMs, trimEdgeMs, Number.MIN_VALUE);
    const threads = Object.fromEntries(['GameThreadTime', 'RenderThreadTime', 'GPUTime'].map(name => {
      const index = findColumn(name);
      const values = index < 0 ? [] : rows.slice(first, last + 1).flatMap(row => {
        const value = Number(row[index]);
        return decimal.test(row[index].trim()) && nonnegative(value) ? [value] : [];
      });
      return [name, { column: header[index] ?? null, stats: values.length ? distribution(values) : null }];
    }));
    let detailCount = 0;
    function addDetail(list, detail) {
      // Every JSON detail uses at least five bytes. The precise limit is checked on the final result.
      if (++detailCount * 5 > maxOutputBytes) fault('OUTPUT_BUDGET', 'output');
      list.push(detail);
    }
    function overBudget(budgetMs) {
      const segments = [];
      let overFrames = 0, overTime = 0, start = 0;
      for (const [index, duration] of retained.entries()) {
        if (duration <= budgetMs) continue;
        if (index === 0 || retained[index - 1] <= budgetMs) start = index;
        overFrames++;
        overTime += duration;
        if (index === retained.length - 1 || retained[index + 1] <= budgetMs) {
          const startMs = ends[start - 1] ?? 0, endMs = ends[index];
          addDetail(segments, { startMs, endMs, durationMs: endMs - startMs, frames: index - start + 1 });
        }
      }
      return { overFrames, overTime, segments };
    }
    const thresholds = Object.fromEntries([60, 40].map(fps => {
      const budgetMs = 1000 / fps, { overFrames, overTime, segments } = overBudget(budgetMs);
      let start;
      const rollingBelow = [];
      forEachCompleteWindow(ends, 1000, (windowCount, end) => {
        if (windowCount < fps) start ??= end;
        else if (start !== undefined) { addDetail(rollingBelow, [start, end]); start = undefined; }
      });
      if (start !== undefined) addDetail(rollingBelow, [start, ends.at(-1)]);
      return [fps, { budgetMs, overFrames, overFrameFraction: overFrames / retained.length, overTimeFraction: overTime / windowDuration,
        segments, longestMs: segments.reduce((max, segment) => Math.max(max, segment.durationMs), 0), rollingBelow }];
    }));
    const longFrames = [1000 / 30, 50, 100].map(budgetMs => {
      const { overFrames, segments } = overBudget(budgetMs);
      return { budgetMs, count: overFrames, segments };
    });
    const meanFps = retained.length * 1000 / windowDuration;
    if (!Number.isFinite(meanFps)) fault('METRICS_RANGE', 'csv');
    const result = { validation: { state: 'valid', errors: [] }, csvSha256: digest(csv), frameColumn: header[frame], trimEdgeMs,
      footerRows: Number(Boolean(footer)) + Number(repeatedHeader), raw: { durationMs: duration, ...distribution(times, duration) },
      window: { durationMs: windowDuration, ...distribution(retained, windowDuration) }, meanFps,
      thresholds, longFrames, threads };
    return Buffer.byteLength(JSON.stringify(result)) <= maxOutputBytes ? result : fail('OUTPUT_BUDGET', 'output');
  } catch (error) {
    if (error?.evidenceFault) return fail(error.code, error.location.replace('metadata.method', 'trimEdgeMs'));
    throw error;
  }
}
function invalid(code, location) {
  return { validation:{ state:'invalid', errors:[{ code, location }] }, conclusions:{ protocol:'unverified', environment:'unverified', sample:'invalid', benefit:'unverified', gameplay:'unverified', target:'unverified' } };
}
function bounded(result, budget) {
  if (Buffer.byteLength(JSON.stringify(result)) <= budget) return result;
  return invalid('OUTPUT_BUDGET', 'output');
}
export function analyzePerformanceEvidence(args) {
  const api = (ErrorType, code) => { const e = new ErrorType(code); e.code = code; throw e; };
  if (!isObject(args) || Object.keys(args).some(k => !['csv','log','metadata','observationLog','maxInputBytes','maxOutputBytes'].includes(k))) api(TypeError,'INVALID_ARGUMENT');
  for (const k of ['csv','log','metadata']) if (!(args[k] instanceof Uint8Array)) api(TypeError,'INVALID_BYTES');
  if (args.observationLog !== undefined && !(args.observationLog instanceof Uint8Array)) api(TypeError,'INVALID_BYTES');
  const inputBudget = args.maxInputBytes ?? 16*MiB, outputBudget = args.maxOutputBytes ?? 16*1024;
  if (!Number.isSafeInteger(inputBudget) || inputBudget < 1 || inputBudget > 64*MiB || !Number.isSafeInteger(outputBudget) || outputBudget < 256 || outputBudget > 64*1024) api(RangeError,'INVALID_BUDGET');
  try {
    const inputs = [args.csv,args.log,args.metadata,...(args.observationLog === undefined ? [] : [args.observationLog])];
    if (inputs.reduce((n,b) => n+b.byteLength,0) > inputBudget) fault('INPUT_BUDGET', 'input');
    if (args.metadata.byteLength > 64*1024) fault('METADATA_BUDGET', 'metadata');
    let csv, log, metadata;
    try { csv = decoder.decode(args.csv); log = decoder.decode(args.log); metadata = decoder.decode(args.metadata); if (args.observationLog !== undefined) decoder.decode(args.observationLog); }
    catch { fault('INVALID_UTF8', 'input'); }
    const m = jsonWithUniqueKeys(metadata); metadataCheck(m, args.observationLog !== undefined);
    const hashes = {};
    for (const [key,bytes] of [['csvSha256',args.csv],['logSha256',args.log],...(args.observationLog === undefined ? [] : [['observationLogSha256',args.observationLog]])]) {
      hashes[key] = digest(bytes);
      if (hashes[key] !== m.files[key].toLowerCase()) fault('HASH_MISMATCH', 'metadata.files.' + key);
    }
    hashes.metadataSha256 = digest(args.metadata);
    const times = csvCheck(csv,m); logCheck(args.log,m,args.observationLog);
    const metrics = metricsFor(times,m.method), focus = focusCheck(m.focus);
    const context = Object.fromEntries(['project','map','engineVersion','mode'].map(k => [k,m.context?.[k] ?? null]));
    const state = focus.state === 'invalid' ? 'invalid' : 'unverified';
    return bounded({
      validation: { state:'valid', errors:[] }, schema:m.schema, sourceKind:m.sourceKind,
      capture:m.capture, method:m.method, hashes, context, focus, metrics,
      conclusions: { protocol:'unverified', environment:state, sample:state, benefit:'unverified', gameplay:'unverified', target:'unverified' },
      limitations: ['Hashes do not authenticate origin or execution.', 'Method and context are caller declarations; the frame column does not prove its clock or source.', 'Focus consistency does not authenticate a native window or bind it to the host clock.', 'Input limits do not bound prior allocation or all parsing overhead.', 'Metrics do not establish benefit, gameplay validity, or a performance target.']
    },outputBudget);
  } catch (error) {
    if (!error?.evidenceFault) throw error;
    return bounded(invalid(error.code, error.location),outputBudget);
  }
}
