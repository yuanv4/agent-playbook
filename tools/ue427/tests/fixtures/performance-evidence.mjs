import { createHash } from 'node:crypto';

export const id = '0123456789abcdef0123456789abcdef';
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export function fixture() {
  const csv = Buffer.from('\ufeffEVENTS,FrameTime,Other\r\n"event, ""one""",10,1\r\n,20,2\r\n,30,3\r\n,10,4\r\nEVENTS,FrameTime,Other\r\n[HasHeaderRowAtEnd],1,[csvid],' + id + '\r\n');
  const prefix = '前缀\r\n';
  const window = '[time]LogCsvProfiler: Display: Capture Starting\r\nLogCsvProfiler: Display: Capture started. CSV ID: ' + id + '\r\n中间\r\nLogCsvProfiler: Display: Capture Ending\r\n';
  const log = Buffer.from(prefix + window + 'LogCsvProfiler: Display: Capture Ended. Writing CSV to file sample\r\nLogCsvProfiler: Display:   Frames : 4\r\nLogCsvProfiler: Display: CSV finalize time 1ms\r\n');
  const observationLog = Buffer.from(window);
  const metadata = { schema:'ue427-perf-evidence-v1', sourceKind:'synthetic', capture:{csvId:id,frames:4,logWindow:{startByte:Buffer.byteLength(prefix),endByte:Buffer.byteLength(prefix+window)}}, files:{csvSha256:sha(csv),logSha256:sha(log),observationLogSha256:sha(observationLog)}, method:{frameColumn:'FrameTime',frameTimeUnit:'ms',quantile:'nearest_rank',trimStartMs:10,trimEndMs:10,minimumWindowMs:50,budgetMs:15,longFrameMs:25,rollingWindowMs:30,rollingMinimumFrames:2} };
  return {csv,log,observationLog,metadata};
}
export function nativeFooterFixture() {
  const f = fixture();
  f.csv = Buffer.from(f.csv.toString().replace(`[HasHeaderRowAtEnd],1,[csvid],${id}`, `[HasHeaderRowAtEnd],1,[Platform],Windows,[csvid],${id},[Commandline]," /Game/Map -ExecCmds="t.IdleWhenNotForeground 0,t.MaxFPS 0""`));
  f.metadata.files.csvSha256 = sha(f.csv);
  return f;
}
export function args(f) { return {...f,metadata:Buffer.from(JSON.stringify(f.metadata))}; }
