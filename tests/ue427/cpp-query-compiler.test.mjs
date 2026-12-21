import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { APPROVED_UE_POLICY, QUERY_VERSION, QueryError, FIXTURE_POLICY, compileQuery, generateQueryModule, createUeBuildPlan, queryIdentity, validateQuerySpec, defaultFixtureCompiler, selectFixtureCompiler, fixtureLinkArgs, runFixtureQuery, runProcess } from '../../tools/ue427/src/query/index.mjs';
const spec = (source, limits) => ({ version: QUERY_VERSION, target: { type: 'Texture' }, source, ...(limits ? { limits } : {}) });
const extendedPolicy = () => structuredClone(FIXTURE_POLICY);

test('two different custom queries compile to DLLs and execute the exported C ABI', async () => {
  const first = await runFixtureQuery(spec('emit("width", target.GetSizeX());'));
  const second = await runFixtureQuery(spec('emit("area", target.GetSizeX() * target.GetSizeY()); emit("samples", target.SampleCount + 1); emit("wide", target.GetSizeX() > target.GetSizeY());'));
  assert.equal(first.ok, true, JSON.stringify(first)); assert.deepEqual(first.value, { width: 512 });
  assert.equal(second.ok, true, JSON.stringify(second)); assert.deepEqual(second.value, { area: 131072, samples: 5, wide: true });
  assert.notEqual(first.identity.queryHash, second.identity.queryHash);
  assert.equal(first.evidence.transport, 'dynamic-library-callback'); assert.equal(first.evidence.loaded, true); assert.equal(first.evidence.ueVerified, false);
});

test('an audited signature extension executes without host or bridge changes', async () => {
  const policy = extendedPolicy();
  policy.version = '2';
  policy.types.Texture.members.GetMipCount = { kind: 'method', result: 'number', parameters: [], audited: true };
  policy.types.Texture.members.ScaledWidth = { kind: 'method', result: 'number', parameters: ['number'], audited: true };
  policy.types.Texture.members.GetLabel = { kind: 'method', result: 'string', parameters: [], audited: true };
  policy.types.Texture.members.IsResident = { kind: 'method', result: 'boolean', parameters: [], audited: true };
  const query = spec('emit("mips", target.GetMipCount()); emit("half", target.ScaledWidth(0.5)); emit("label", target.GetLabel()); emit("resident", target.IsResident() && true);');
  assert.throws(() => compileQuery(query, FIXTURE_POLICY), e => e.diagnostic.code === 'unapproved_member');
  const result = await runFixtureQuery(query, { policy });
  assert.equal(result.ok, true, JSON.stringify(result)); assert.deepEqual(result.value, { mips: 10, half: 256, label: 'fixture-texture', resident: true });
});

test('closed grammar rejects mutations, unknown calls, pointers, macros and forged signatures', () => {
  const denied = ['target.SampleCount = 9;', 'emit("x", target.UpdateResource());', 'emit("x", target.GetSizeX);', 'emit("x", target.GetSizeX(1));', 'emit("x", target.SampleCount++);', '#include <cstdlib>\nemit("x", 1);', 'emit("x", system("whoami"));', 'emit("x", target.PlatformData->SizeX);', 'emit("x", (double*)0);', 'while(true) {}', 'emit("x", [](){return 1;}());', 'emit("x", true + 1);', 'emit("x", 1); emit("x", 2);'];
  for (const source of denied) assert.throws(() => compileQuery(spec(source), FIXTURE_POLICY), QueryError, source);
  const policy = extendedPolicy(); policy.types.Texture.members.GetSizeX.audited = false;
  assert.throws(() => compileQuery(spec('emit("x", target.GetSizeX());'), policy), e => e.diagnostic.code === 'invalid_policy');
  assert.throws(() => compileQuery({ ...spec('emit("x", 1);'), target: { type: '__proto__' } }, FIXTURE_POLICY), QueryError);
});

test('public validation selects package policy and cannot supply trusted source or policy', () => {
  const query = { version: QUERY_VERSION, target: { type: 'UTexture2D', objectPath: '/Game/Textures/T.T' }, source: 'emit("width", target.GetSizeX()); emit("painted", target.bHasBeenPaintedInEditor);' };
  const ir = validateQuerySpec(query); assert.equal(ir.policyId, APPROVED_UE_POLICY.id); assert.equal(ir.queryHash, queryIdentity(query));
  for (const key of ['policy', 'trustedRecipe', 'binding']) assert.throws(() => validateQuerySpec({ ...query, [key]: { audited: true, source: 'arbitrary' } }), e => e.diagnostic.code === 'invalid_query_spec');
  assert.throws(() => validateQuerySpec({ ...query, limits: { executionTimeoutMs: 0 } }), QueryError);
  assert.throws(() => validateQuerySpec({ ...query, target: { type: 'UTexture2D', load: true } }), QueryError);
  assert.throws(() => validateQuerySpec({ ...query, source: 'emit("x", target.UpdateResource());' }), e => e.diagnostic.code === 'unapproved_member');
});

test('untrusted string contents remain values after real compilation', async () => {
  const dangerous = '"; system("not-a-call"); // \\ \n \u0000 汉字';
  const result = await runFixtureQuery(spec(`emit(${JSON.stringify(dangerous)}, ${JSON.stringify(dangerous)});`));
  assert.equal(result.ok, true, JSON.stringify(result)); assert.deepEqual(result.value, { [dangerous]: dangerous });
});

test('generated runtime compiles when the UE check macro is already defined', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ue427-query-macro-'));
  try {
    const generated = generateQueryModule(spec('emit("value", 1);'), { policy: FIXTURE_POLICY, binding: { preamble: '', targetBinding: '' } });
    const sourceFile = path.join(root, 'query.cpp');
    await writeFile(sourceFile, generated.source);
    const compiler = defaultFixtureCompiler();
    const compiled = await runProcess(compiler, ['-std=c++17', '-Dcheck(Expression)=static_assert(Expression)', '-shared', ...(process.platform === 'win32' ? [] : ['-fPIC']), ...fixtureLinkArgs(compiler), sourceFile, '-o', path.join(root, process.platform === 'win32' ? 'query.dll' : 'query.so')], { cwd: root, logFile: path.join(root, 'compile.log'), timeoutMs: 30000, stage: 'compile' });
    assert.equal(compiled.ok, true, JSON.stringify(compiled));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('compiler failures return compiler diagnostics and do not claim execution', async () => {
  const result = await runFixtureQuery(spec('emit("x", 1);'), { trustedRecipe: { id: 'broken-audited-fixture', version: '1', source: 'this is not valid C++;' } });
  assert.equal(result.ok, false); assert.equal(result.diagnostics[0].stage, 'compile'); assert.match(result.diagnostics[0].output, /error:/); assert.equal(result.evidence, undefined);
});

test('the shared ABI runs an audited full-report recipe and copies JSON before unload', async () => {
  const result = await runFixtureQuery(spec('unused trusted recipe'), { input: { requestId: 'fixture-request' }, trustedRecipe: { id: 'full-report-fixture', version: '1', source: 'output.emitJson(std::string("{\\\"domain\\\":\\\"fixture\\\",\\\"facts\\\":[512,256],\\\"input\\\":") + std::string(inputUtf8, inputBytes) + "}");' } });
  assert.equal(result.ok, true, JSON.stringify(result)); assert.deepEqual(result.value, { domain: 'fixture', facts: [512, 256], input: { requestId: 'fixture-request' } });
});

test('the actual DLL loader reports a missing C ABI export', async () => {
  const result = await runFixtureQuery(spec('unused trusted recipe'), { trustedRecipe: { id: 'wrong-export-fixture', version: '1', preamble: '#define UE427QueryRun WrongExport', source: 'output.emitJson("{}");' } });
  assert.equal(result.ok, false); assert.equal(result.diagnostics[0].stage, 'load'); assert.equal(result.diagnostics[0].code, 'missing_export');
});

test('arithmetic failure and nonfinite output use execution and serialization diagnostics', async () => {
  const arithmetic = await runFixtureQuery(spec('emit("bad", target.GetSizeX() / 0);'));
  assert.equal(arithmetic.ok, false); assert.equal(arithmetic.diagnostics[0].code, 'execute'); assert.equal(arithmetic.diagnostics[0].abiStatus, 4);
  const nonfinite = await runFixtureQuery(spec('emit("bad", 1e308 * 1e308);'));
  assert.equal(nonfinite.ok, false); assert.equal(nonfinite.diagnostics[0].stage, 'serialization'); assert.equal(nonfinite.diagnostics[0].abiStatus, 5);
});

test('operation, output and input budgets are enforced by the real C ABI', async () => {
  for (const query of [spec('emit("x", target.GetSizeX() + 1);', { maxOperations: 1 }), spec('emit("long", "123456789");', { maxOutputBytes: 5 })]) {
    const result = await runFixtureQuery(query); assert.equal(result.ok, false); assert.equal(result.status, 'budget_exhausted'); assert.equal(result.diagnostics[0].abiStatus, 2);
  }
  const input = await runFixtureQuery(spec('emit("x", 1);', { maxInputBytes: 1 }));
  assert.equal(input.ok, false); assert.equal(input.diagnostics[0].abiStatus, 1);
});

test('pre-cancellation and active process cancellation produce structured diagnostics', async () => {
  const cancelled = new AbortController(); cancelled.abort();
  const result = await runFixtureQuery(spec('emit("x", 1);'), { signal: cancelled.signal });
  assert.equal(result.status, 'cancelled');
  const root = await mkdtemp(path.join(tmpdir(), 'ue427-query-cancel-'));
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 150);
    try {
      const active = await runProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: root, logFile: path.join(root, 'cancel.log'), signal: controller.signal, timeoutMs: 5000 });
      assert.equal(active.ok, false); assert.equal(active.diagnostic.code, 'cancelled');
    } finally { clearTimeout(timer); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('execution deadline terminates an isolated trusted fixture and cleans its temporary DLL', async () => {
  const before = new Set((await readdir(tmpdir())).filter(name => name.startsWith('ue427-cpp-query-')));
  const result = await runFixtureQuery(spec('unused', { executionTimeoutMs: 100 }), { trustedRecipe: { id: 'timeout-fixture', version: '1', source: 'for (;;) {}' } });
  assert.equal(result.ok, false); assert.equal(result.diagnostics[0].code, 'budget_timeout');
  const after = (await readdir(tmpdir())).filter(name => name.startsWith('ue427-cpp-query-') && !before.has(name));
  assert.deepEqual(after, []);
});

test('UE plan binds input identities and remains explicitly unexecuted', () => {
  const query = { version: QUERY_VERSION, target: { type: 'UTexture2D' }, source: 'emit("width", target.GetSizeX());', expectedRuntime: { engine: '4.27.2', bridge: 'expected-bridge' } };
  const options = { engineRoot: 'D:/UE_GitHub', projectFile: 'D:/example/example.uproject', engineIdentity: { version: '4.27.2', buildId: 'engine' }, bridgeIdentity: { buildId: 'bridge' }, toolchainIdentity: { id: 'msvc', version: '14.29' }, moduleIdentity: { id: 'QueryFixture', buildId: 'query-1' }, policy: APPROVED_UE_POLICY, binding: { preamble: '#include "Engine/Texture2D.h"', targetBinding: 'UTexture2D& target = GetAuditedResidentTarget();' } };
  const plan = createUeBuildPlan(query, options);
  assert.equal(plan.executionAuthorized, false); assert.equal(plan.verified, false); assert.equal(plan.identity.queryHash, validateQuerySpec(query).queryHash);
  assert.equal(plan.identity.expectedRuntime.bridge, 'expected-bridge'); assert.equal(plan.build.arguments[0], 'BuildPlugin');
  const changed = createUeBuildPlan({ ...query, source: 'emit("height", target.GetSizeY());' }, options);
  assert.notEqual(changed.identityHash, plan.identityHash); assert.notEqual(changed.sourceHash, plan.sourceHash);
  assert.equal(generateQueryModule(query, { policy: APPROVED_UE_POLICY, binding: options.binding }).exports[0], 'UE427QueryRun');
});

test('compiled queries reject a policy signature whose native value needs a user-defined conversion', async () => {
  const binding = { preamble: 'struct Pretender { operator double() const { return 512; } }; struct Texture { Pretender GetSizeX() const { return {}; } };', targetBinding: 'Texture target;' };
  const result = await runFixtureQuery(spec('emit("width", target.GetSizeX());'), { binding });
  assert.equal(result.ok, false);
  assert.equal(result.diagnostics[0].stage, 'compile');
  assert.match(result.diagnostics[0].output, /Approved numbers must have built-in arithmetic types/);
  assert.equal(result.evidence, undefined);
});

test('selectFixtureCompiler prefers newest Clang version, respects UE427_CLANGXX, and detects lld-link', () => {
  const makeFs = (dirs, files) => ({
    exists: p => files.has(p),
    listDir: dir => (dirs.get(dir) ?? []).map(name => ({ name, isDirectory: () => true })),
  });
  const vs2026 = 'C:\\Program Files\\Microsoft Visual Studio\\18\\Enterprise\\VC\\Tools\\Llvm\\x64\\bin\\clang++.exe';
  const vs2022 = 'C:\\Program Files\\Microsoft Visual Studio\\2022\\Enterprise\\VC\\Tools\\Llvm\\x64\\bin\\clang++.exe';
  const standalone = 'C:\\Program Files\\LLVM\\bin\\clang++.exe';

  // (a) VS Clang 22 beats standalone LLVM 20.
  const dirsA = new Map([
    ['C:\\Program Files\\Microsoft Visual Studio', ['18']],
    ['C:\\Program Files\\Microsoft Visual Studio\\18', ['Enterprise']],
    ['C:\\Program Files\\Microsoft Visual Studio\\18\\Enterprise\\VC\\Tools\\Llvm\\x64\\lib\\clang', ['22']],
    ['C:\\Program Files\\LLVM\\lib\\clang', ['20']],
  ]);
  const filesA = new Set([vs2026, standalone]);
  assert.equal(selectFixtureCompiler({ platform: 'win32', env: {}, ...makeFs(dirsA, filesA) }), vs2026);

  // (b) Standalone LLVM 22 beats older VS Clang 19.
  const dirsB = new Map([
    ['C:\\Program Files\\Microsoft Visual Studio', ['2022']],
    ['C:\\Program Files\\Microsoft Visual Studio\\2022', ['Enterprise']],
    ['C:\\Program Files\\Microsoft Visual Studio\\2022\\Enterprise\\VC\\Tools\\Llvm\\x64\\lib\\clang', ['19']],
    ['C:\\Program Files\\LLVM\\lib\\clang', ['22']],
  ]);
  const filesB = new Set([vs2022, standalone]);
  assert.equal(selectFixtureCompiler({ platform: 'win32', env: {}, ...makeFs(dirsB, filesB) }), standalone);

  // (c) UE427_CLANGXX env override wins.
  assert.equal(selectFixtureCompiler({ platform: 'win32', env: { UE427_CLANGXX: 'D:\\custom\\clang++.exe' }, ...makeFs(dirsA, filesA) }), 'D:\\custom\\clang++.exe');

  // (d) -fuse-ld=lld added iff sibling lld-link.exe exists and compiler is absolute.
  const lld = 'C:\\Program Files\\Microsoft Visual Studio\\18\\Enterprise\\VC\\Tools\\Llvm\\x64\\bin\\lld-link.exe';
  assert.deepEqual(fixtureLinkArgs(vs2026, { platform: 'win32', exists: p => p === lld }), ['-fuse-ld=lld']);
  assert.deepEqual(fixtureLinkArgs(vs2026, { platform: 'win32', exists: () => false }), []);
  assert.deepEqual(fixtureLinkArgs('clang++', { platform: 'win32', exists: () => true }), []);
  assert.deepEqual(fixtureLinkArgs('clang++', { platform: 'linux', exists: () => true }), []);

  // (e) defaultFixtureCompiler checks UE427_CLANGXX dynamically even after caching.
  const prevClangxx = process.env.UE427_CLANGXX;
  try {
    delete process.env.UE427_CLANGXX;
    defaultFixtureCompiler();
    process.env.UE427_CLANGXX = 'D:\\override\\clang++.exe';
    assert.equal(defaultFixtureCompiler(), 'D:\\override\\clang++.exe');
  } finally {
    if (prevClangxx === undefined) delete process.env.UE427_CLANGXX;
    else process.env.UE427_CLANGXX = prevClangxx;
  }
});
