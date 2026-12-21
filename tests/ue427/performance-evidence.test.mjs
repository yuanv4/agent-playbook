import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePerformanceEvidence as analyze, summarizeFrameCsv } from '../../tools/ue427/src/performance-evidence.mjs';
import { fixture, nativeFooterFixture, args, sha, id } from '../fixtures/performance-evidence.mjs';
const run = f => analyze(args(f));
const code = f => run(f).validation.errors[0]?.code;

test('summarizes standalone UE frame CSV with native footer and optional counters', () => {
  const header = 'EVENTS,Timing/FrameTime,Timing/GameThreadTime,GPUTime';
  const csv = Buffer.from(`\ufeff${header}\r\n,1000,5,7\r\n,16,4,0\r\n"quoted,event",35,6,n/a\r\n,1000,5,7\r\n${header}\r\n[HasHeaderRowAtEnd],1,[CommandLine],""quoted project" -someFlag"\r\n`);
  const result = summarizeFrameCsv(csv);
  assert.equal(result.validation.state, 'valid');
  assert.equal(result.csvSha256, sha(csv));
  assert.equal(result.footerRows, 2);
  assert.equal(result.raw.count, 4);
  assert.deepEqual(result.window, { durationMs: 51, count: 2, meanMs: 25.5, p50Ms: 16, p95Ms: 35, p99Ms: 35, maxMs: 35 });
  assert.equal(result.thresholds[60].overFrameFraction, .5);
  assert.deepEqual(result.thresholds[40].segments, [{ startMs: 16, endMs: 51, durationMs: 35, frames: 1 }]);
  assert.deepEqual(result.longFrames.map(entry => entry.count), [1, 0, 0]);
  assert.equal(result.threads.GameThreadTime.stats.meanMs, 5);
  assert.equal(result.threads.GPUTime.stats.meanMs, 0);
  assert.equal(result.threads.RenderThreadTime.stats, null);
});

test('rejects malformed standalone time axes and handles header-only exports', () => {
  const summarize = (source, trimEdgeMs = 0) => summarizeFrameCsv(Buffer.from(source), { trimEdgeMs });
  for (const [source, error] of [
    ['FrameTime,Path/FrameTime\n10,2\n', 'CSV_FRAME_COLUMN'],
    ['FrameTime,Other\n10\n', 'CSV_ROW_LENGTH'],
    ['FrameTime\n0\n', 'CSV_FRAME_TIME'],
    ['FrameTime\nNaN\n', 'CSV_FRAME_TIME'],
    ['FrameTime\n10\n[HasHeaderRowAtEnd],1\n', 'CSV_HEADER'],
    ['FrameTime\n', 'CSV_FRAME_COUNT'],
  ]) assert.equal(summarize(source).validation.errors[0].code, error);
  assert.equal(summarize('FrameTime\n1000\n', 1000).validation.errors[0].code, 'WINDOW_TOO_SHORT');
  const result = summarize('FrameTime\n' + '25\n'.repeat(50));
  assert.deepEqual(result.thresholds[60].rollingBelow, [[1000, 1250]]);
  assert.deepEqual(result.thresholds[40].rollingBelow, []);
});

test('bounds standalone CSV parsing and rejects oversized reports without partial metrics', () => {
  const summarize = (source, limits = {}) => summarizeFrameCsv(Buffer.from(source), { trimEdgeMs: 0, ...limits });
  assert.equal(summarize('FrameTime\n1\n', { maxInputBytes: 1 }).validation.errors[0].code, 'INPUT_BUDGET');
  assert.equal(summarize('FrameTime\n1\n'.replace('1\n', '1\n'.repeat(250_002))).validation.errors[0].code, 'CSV_ROW_BUDGET');
  assert.deepEqual(summarize('FrameTime\n' + '19\n15\n'.repeat(10_000), { maxOutputBytes: 256 }),
    { validation: { state: 'invalid', errors: [{ code: 'OUTPUT_BUDGET', location: 'output' }] } });
  assert.equal(summarize('FrameTime\n1e-320\n').validation.errors[0].code, 'METRICS_RANGE');
});

function change(f, key, transform) { f[key] = Buffer.from(transform(f[key].toString())); f.metadata.files[key + 'Sha256'] = sha(f[key]); }
const observation = atMs => ({atMs,pid:42,hwnd:43,minimized:false,width:800,height:600});
const focus = () => ({policy:'foreground',captureStartMs:10,captureEndMs:30,maxGapMs:15,targetPid:42,targetHwnd:43,width:800,height:600,observations:[observation(5),observation(20),observation(35)]});
test('calculates aggregates from raw frames with explicit method', () => {
  const result = run(fixture());
  assert.equal(result.validation.state,'valid');
  const f0=fixture(); assert.deepEqual(result.capture,f0.metadata.capture); assert.deepEqual(result.method,f0.metadata.method);
  assert.equal(result.hashes.metadataSha256,sha(args(f0).metadata));
  assert.equal(result.hashes.csvSha256,sha(f0.csv));
  assert.deepEqual(result.metrics.raw,{count:4,durationMs:70,maxMs:30,longFrameCount:1});
  assert.deepEqual(result.metrics.window,{count:2,durationMs:50,meanMs:25,p50Ms:20,p95Ms:30,p99Ms:30,overBudgetFrameFraction:1,overBudgetTimeFraction:1,longestOverBudgetMs:50});
  assert.deepEqual(result.metrics.rolling,{completeWindowCount:1,minimumFrames:1,belowThresholdWindowCount:1});
  assert.equal(result.focus.state,'unverified');
  assert.deepEqual(Object.values(result.conclusions),Array(6).fill('unverified'));
  assert.deepEqual(result.context,{project:null,map:null,engineVersion:null,mode:null});
  const f = fixture(); Object.assign(f.metadata.method,{trimStartMs:0,trimEndMs:0,minimumWindowMs:1,rollingWindowMs:20,rollingMinimumFrames:1});
  assert.equal(run(f).metrics.window.count,4); assert.equal(run(f).metrics.rolling.completeWindowCount,3);
});
function frameTimes(f, values) {
  change(f,'csv',s=>s.replace(',10,1',','+values[0]+',1').replace(',20,2',','+values[1]+',2').replace(',30,3',','+values[2]+',3').replace(',10,4',','+values[3]+',4'));
}
test('handles reconstructed decimal time boundaries without admitting real overflows', () => {
  let f=fixture(); frameTimes(f,[10.1,20.2,30.3,10.1]);
  Object.assign(f.metadata.method,{trimStartMs:10.1,trimEndMs:10.1,minimumWindowMs:50.5});
  let r=run(f); assert.equal(r.validation.state,'valid');
  assert.equal(r.metrics.window.count,2); assert.equal(r.metrics.window.durationMs,50.5); assert.equal(r.metrics.window.p95Ms,30.3);
  f.metadata.method.minimumWindowMs=50.500001; assert.equal(code(f),'WINDOW_TOO_SHORT');
  f.metadata.method.minimumWindowMs=.01; f.metadata.method.trimEndMs=10.100001;
  assert.equal(run(f).metrics.window.count,1);
  f=fixture(); frameTimes(f,[.3,.3,.3,.3]);
  Object.assign(f.metadata.method,{trimStartMs:0,trimEndMs:0,minimumWindowMs:1.2,rollingWindowMs:.9,rollingMinimumFrames:3});
  r=run(f); assert.equal(r.validation.state,'valid');
  assert.deepEqual(r.metrics.rolling,{completeWindowCount:2,minimumFrames:3,belowThresholdWindowCount:0});
  f.metadata.method.minimumWindowMs=1.200001; assert.equal(code(f),'WINDOW_TOO_SHORT');
  f.metadata.method.minimumWindowMs=.01; f.metadata.method.rollingWindowMs=.900001;
  assert.equal(run(f).metrics.rolling.completeWindowCount,1);
});
test('ignores non-native text while rejecting malformed native families', () => {
  let f=fixture(); change(f,'log',s=>s+'LogTemp: user selected Capture Starting label\nLogTemp: LogCsvProfiler: Display: Capture Ending\nLogTemp: Frames : 999\n');
  assert.equal(run(f).validation.state,'valid');
  for (const line of ['[time][42]LogCsvProfiler: Display: Capture Starting\n','LogCsvProfiler: Display: Capture started. CSV ID: bad\n','LogCsvProfiler: Display: Frames : bad\n','LogCsvProfiler: Display: CSV finalize time','LogCsvProfiler: Display: Capture Start','LogCsvProfiler: Display: Capture End']) {
    f=fixture(); change(f,'log',s=>s+line); assert.equal(code(f),'LOG_MARKER');
  }
});
test('rejects mismatched CSV id, missing footer, deleted frames and malformed data', () => {
  let f = fixture(); change(f,'csv',s=>s.replace(id,'f'.repeat(32))); assert.equal(code(f),'CSV_ID');
  f = fixture(); change(f,'csv',s=>s.replace('[HasHeaderRowAtEnd]','bad')); assert.equal(code(f),'CSV_FOOTER');
  f = fixture(); change(f,'csv',s=>s.replace('[HasHeaderRowAtEnd],1','[HasHeaderRowAtEnd],0')); assert.equal(code(f),'CSV_FOOTER');
  f = fixture(); change(f,'csv',s=>s.replace(',20,2\r\n','')); assert.equal(code(f),'CSV_FRAME_COUNT');
  for (const value of ['NaN','Infinity','-Infinity','0x10','0b10','0','-1']) {
    f=fixture(); change(f,'csv',s=>s.replace(',20,2',','+value+',2'));
    assert.equal(code(f),['0','-1'].includes(value) ? 'CSV_FRAME_TIME' : 'CSV_NUMBER');
  }
  f=fixture(); change(f,'csv',s=>s.replace(',20,2',',20')); assert.equal(code(f),'CSV_ROW_LENGTH');
  f=fixture(); change(f,'csv',s=>s.replace('EVENTS,FrameTime,Other\r\n[Has','EVENTS,FrameTime,Wrong\r\n[Has')); assert.equal(code(f),'CSV_HEADER');
});
test('accepts native footer command line while preserving identity boundaries', () => {
  let f = nativeFooterFixture();
  assert.equal(run(f).validation.state,'valid');
  assert.equal(run(f).hashes.csvSha256,sha(f.csv));
  change(f,'csv',s=>s.replace('t.MaxFPS 0','t.MaxFPS 0,[csvid],'+ 'f'.repeat(32)));
  assert.equal(run(f).validation.state,'valid');
  f=nativeFooterFixture(); change(f,'csv',s=>s.replace('[csvid],'+id+',','').replace('t.MaxFPS 0','t.MaxFPS 0,[csvid],'+id));
  assert.equal(code(f),'CSV_ID');
  f=nativeFooterFixture(); change(f,'csv',s=>s.replace('[Platform],Windows','[Platform],Windows,[Platform],Windows'));
  assert.equal(code(f),'CSV_FOOTER');
  f=nativeFooterFixture(); change(f,'csv',s=>s.replace('[csvid],'+id,'[csvid],'+id+',[CSVID],'+id));
  assert.equal(code(f),'CSV_FOOTER');
  f=nativeFooterFixture(); change(f,'csv',s=>s.replace('[Platform],Windows','[Platform],'));
  assert.equal(code(f),'CSV_FOOTER');
  f=nativeFooterFixture(); change(f,'csv',s=>s.replace(',20,2',',20"bad,2'));
  assert.equal(code(f),'CSV_SYNTAX');
  f=nativeFooterFixture(); change(f,'csv',s=>s.replace('0""\r\n','0\r\n'));
  assert.equal(code(f),'CSV_FOOTER');
  f=nativeFooterFixture(); change(f,'csv',s=>s+'extra\r\n');
  assert.notEqual(run(f).validation.state,'valid');
  f=nativeFooterFixture(); change(f,'csv',s=>s.replace(/\r\n$/, ''));
  assert.equal(run(f).validation.state,'valid');
});
test('rejects duplicated, truncated and mismatched native markers', () => {
  let f=fixture(); change(f,'log',s=>s+'LogCsvProfiler: Display: Capture Starting\n'); assert.equal(code(f),'LOG_MARKER');
  f=fixture(); change(f,'log',s=>s.replace('Frames : 4','Frames : 5')); assert.equal(code(f),'LOG_ID_OR_FRAMES');
  f=fixture(); change(f,'log',s=>s.replace('Capture started. CSV ID: '+id,'Capture started. CSV ID: '+'f'.repeat(32))); assert.equal(code(f),'LOG_ID_OR_FRAMES');
  f=fixture(); change(f,'log',s=>s.slice(0,-2)); assert.equal(code(f),'LOG_MARKER');
});
test('validates exact byte window, derived bytes, hashes and UTF-8', () => {
  let f=fixture(); f.metadata.capture.logWindow.startByte++; assert.equal(code(f),'LOG_WINDOW');
  f=fixture(); f.observationLog=Buffer.alloc(0); f.metadata.files.observationLogSha256=sha(f.observationLog); assert.equal(code(f),'OBSERVATION_LOG_MISMATCH');
  f=fixture(); f.observationLog=Buffer.from('wrong'); f.metadata.files.observationLogSha256=sha(f.observationLog); assert.equal(code(f),'OBSERVATION_LOG_MISMATCH');
  f=fixture(); f.csv=Buffer.concat([f.csv,Buffer.from('x')]); assert.equal(code(f),'HASH_MISMATCH');
  f=fixture(); f.csv=Buffer.from([0xff]); assert.equal(code(f),'INVALID_UTF8');
});
test('rejects duplicate and unknown metadata keys, including escaped equivalents', () => {
  const f=fixture(), a=args(f), raw=a.metadata.toString();
  for (const suffix of [',"schema":"ue427-perf-evidence-v1"',',"\\u0073chema":"ue427-perf-evidence-v1"']) {
    assert.equal(analyze({...a,metadata:Buffer.from(raw.slice(0,-1)+suffix+'}')}).validation.errors[0].code,'METADATA_DUPLICATE_KEY');
  }
  f.metadata.method.summary = 5; assert.equal(code(f),'METADATA_UNKNOWN_FIELD');
  f.metadata.sourceKind='current'; delete f.metadata.method.summary; assert.equal(code(f),'METADATA_SCHEMA');
});
test('checks foreground declarations and leaves background unverified', () => {
  let f=fixture(); f.metadata.focus=focus(); assert.equal(run(f).focus.state,'declared_window_consistent'); assert.equal(run(f).conclusions.environment,'unverified');
  for (const mutate of [x=>x.observations[1].pid++,x=>x.observations[1].minimized=true,x=>x.observations[1].width++,x=>x.maxGapMs=14,x=>x.observations.shift(),x=>x.observations[1].atMs=5]) {
    f=fixture(); f.metadata.focus=focus(); mutate(f.metadata.focus); const r=run(f); assert.equal(r.focus.state,'invalid'); assert.equal(r.conclusions.environment,'invalid'); assert.equal(r.conclusions.sample,'invalid');
  }
  f=fixture(); f.metadata.focus=focus(); f.metadata.focus.maxGapMs=14; assert.equal(run(f).focus.error.code,'FOCUS_GAP');
  assert.equal(run(f).focus.error.location,'metadata.focus.observations.1');
  f=fixture(); f.metadata.focus=focus(); f.metadata.focus.policy='background'; f.metadata.focus.observations=[]; assert.equal(run(f).focus.state,'unverified');
});
test('enforces budgets and API errors without truncating results', () => {
  let f=fixture(); assert.equal(analyze({...args(f),maxInputBytes:1}).validation.errors[0].code,'INPUT_BUDGET');
  assert.equal(analyze({...args(f),maxOutputBytes:256}).validation.errors[0].code,'OUTPUT_BUDGET');
  assert.throws(()=>analyze({...args(f),maxOutputBytes:1}),{name:'RangeError',code:'INVALID_BUDGET'});
  assert.throws(()=>analyze({...args(f),csv:'bad'}),{name:'TypeError',code:'INVALID_BYTES'});
  f.metadata.method.minimumWindowMs=51; assert.equal(code(f),'WINDOW_TOO_SHORT');
});

test('rejects nested duplicate keys and oversized metadata', () => {
  const f=fixture(), a=args(f), raw=a.metadata.toString();
  const nested=raw.replace('"trimStartMs":10','"trimStartMs":10,"trimStartMs":11');
  assert.equal(analyze({...a,metadata:Buffer.from(nested)}).validation.errors[0].code,'METADATA_DUPLICATE_KEY');
  assert.equal(analyze({...a,metadata:Buffer.alloc(65537,32)}).validation.errors[0].code,'METADATA_BUDGET');
  const deep='['.repeat(34)+'0'+']'.repeat(34);
  assert.equal(analyze({...a,metadata:Buffer.from(deep)}).validation.errors[0].code,'METADATA_DEPTH');
});
test('accepts omitted observation log and detects ordering and focus coverage', () => {
  let f=fixture(); delete f.observationLog; delete f.metadata.files.observationLogSha256;
  assert.equal(run(f).validation.state,'valid');
  f=fixture(); change(f,'log',s=>s.replace('LogCsvProfiler: Display: Capture Ending\r\n','').replace('LogCsvProfiler: Display: CSV finalize time 1ms\r\n','LogCsvProfiler: Display: CSV finalize time 1ms\r\nLogCsvProfiler: Display: Capture Ending\r\n'));
  assert.equal(code(f),'LOG_ORDER');
  f=fixture(); f.metadata.focus=focus(); f.metadata.focus.observations.shift();
  assert.equal(run(f).focus.error.code,'FOCUS_COVERAGE');
  f=fixture(); f.metadata.focus=focus(); f.metadata.focus.observations[1].hwnd=0;
  assert.equal(run(f).focus.error.code,'FOCUS_STATE');
});

test('rejects aggregate floating-point overflow fail-closed without leaking Infinity or NaN', () => {
  const f = fixture();
  frameTimes(f, [1e308, 1e308, 10, 10]);
  const result = run(f);
  assert.equal(result.validation.state, 'invalid');
  assert.equal(result.validation.errors[0].code, 'METRICS_RANGE');
});
