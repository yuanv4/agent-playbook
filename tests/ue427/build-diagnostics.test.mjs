import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseBuildDiagnostics, diagnoseBuildLogFile } from '../../tools/ue427/src/build/build-diagnostics.mjs';

test('parseBuildDiagnostics extracts UHT first causal error over trailing UHT failure line', () => {
  const log = [
    'Parsing headers for WiiSportEditor',
    '  Running UnrealHeaderTool "D:\\witisports-lfs\\WiiSport.uproject"',
    'D:/witisports-lfs/Source/WiiSport/Public/Foo.h(42) : Error: Unrecognized type \'TObjectPtr\' - type must be a UCLASS, USTRUCT or UENUM',
    'UnrealHeaderTool failed for target \'WiiSportEditor\' (platform: Win64, module info: ...)',
  ].join('\n');

  const res = parseBuildDiagnostics(log, { exitCode: 6 });
  assert.equal(res.stage, 'uht');
  assert.equal(res.succeeded, false);
  assert.equal(res.firstCausalError.file, 'D:/witisports-lfs/Source/WiiSport/Public/Foo.h');
  assert.equal(res.firstCausalError.line, 42);
  assert.equal(res.firstCausalError.code, 'UHT');
});

test('parseBuildDiagnostics parses MSVC compile and linker errors and skips LNK1120 summary as root cause', () => {
  const log = [
    'Building 4 actions with 16 processes...',
    'D:\\proj\\Source\\Game\\Player.cpp(88): warning C4996: deprecated',
    'D:\\proj\\Source\\Game\\Player.cpp(105,12): error C2065: \'MissingVar\': undeclared identifier',
    'Player.cpp.obj : error LNK2019: unresolved external symbol foo',
    'LINK : fatal error LNK1120: 1 unresolved externals',
  ].join('\n');

  const res = parseBuildDiagnostics(log, { exitCode: 6 });
  assert.equal(res.stage, 'compile');
  assert.equal(res.warningCount, 1);
  assert.equal(res.errorCount, 3);
  assert.equal(res.firstCausalError.code, 'C2065');
  assert.equal(res.firstCausalError.line, 105);
  assert.equal(res.firstCausalError.column, 12);
});

test('parseBuildDiagnostics parses Android Clang NDK and Gradle failures', () => {
  const clangLog = [
    'D:/proj/Source/WiiSport/Private/Ble.cpp:77:9: error: use of undeclared identifier \'AndroidJni\'',
    'ld.lld: error: undefined symbol: JNI_OnLoad',
  ].join('\n');
  const r1 = parseBuildDiagnostics(clangLog, { exitCode: 1 });
  assert.equal(r1.stage, 'compile');
  assert.equal(r1.firstCausalError.file, 'D:/proj/Source/WiiSport/Private/Ble.cpp');
  assert.equal(r1.firstCausalError.line, 77);
  assert.equal(r1.firstCausalError.column, 9);

  const gradleLog = [
    'FAILURE: Build failed with an exception.',
    '> Task :app:compileReleaseJavaWithJavac FAILED',
  ].join('\n');
  const r2 = parseBuildDiagnostics(gradleLog, { exitCode: 1 });
  assert.equal(r2.stage, 'gradle');
  assert.equal(r2.firstCausalError.code, 'GRADLE_TASK');
});

test('parseBuildDiagnostics identifies Cook error before AutomationTool exit summary', () => {
  const log = [
    'LogCook: Display: Cooking /Game/Maps/Main',
    'LogCook: Error: Package /Game/UI/WBP_Broken failed to load.',
    'AutomationTool exiting with ExitCode=25 (Error_UnknownCookFailure)',
  ].join('\n');

  const res = parseBuildDiagnostics(log, { exitCode: 25 });
  assert.equal(res.stage, 'cook');
  assert.equal(res.firstCausalError.code, 'LogCook');
  assert.match(res.firstCausalError.message, /WBP_Broken/);
});

test('diagnostic limits never suppress the first causal error or turn a failure into success', () => {
  const log = ['Foo.cpp(1): warning C4996: old', 'LINK : fatal error LNK1120: summary', 'Foo.cpp(2): error C2065: missing', 'Total execution time: 1s'].join('\n');
  for (const maxDiagnostics of [0, 1, 2, 3, 4]) {
    const result = parseBuildDiagnostics(log, { maxDiagnostics });
    assert.equal(result.succeeded, false);
    assert.equal(result.errorCount, 2);
    assert.equal(result.firstCausalError.code, 'C2065');
    assert.equal(result.truncated, maxDiagnostics < 3);
  }
  assert.equal(parseBuildDiagnostics('BUILD FAILED\nTotal execution time: 1s').succeeded, false);
  assert.equal(parseBuildDiagnostics('AutomationTool exiting with ExitCode=0 (Success)').errorCount, 0);
});

test('log byte limits apply before UTF-8 decoding and incomplete logs cannot prove success', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ue427-log-limit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'ubt.log');
  const prefix = '编译日志\nTotal execution time: 1s\n';
  writeFileSync(file, prefix + 'ERROR: x');
  const limited = diagnoseBuildLogFile(file, { maxBytes: Buffer.byteLength(prefix) });
  assert.equal(limited.logTruncated, true);
  assert.equal(limited.succeeded, false);
  assert.equal(limited.errorCount, 0);
  assert.equal(diagnoseBuildLogFile(file).firstCausalError.message, 'x');
});

test('diagnoseBuildLogFile reads an absolute log file and detects clean success', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ue427-build-diag-'));
  try {
    const file = join(dir, 'ubt.log');
    writeFileSync(file, 'Building 1 actions with 16 processes...\nTotal execution time: 3.12 seconds\n');
    const res = diagnoseBuildLogFile(file);
    assert.equal(res.stage, 'succeeded');
    assert.equal(res.succeeded, true);
    assert.equal(res.firstCausalError, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
