import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm, open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generateQueryModule } from './generator.mjs';
import { QueryError, QUERY_STATUS } from './compiler.mjs';

export const FIXTURE_POLICY = Object.freeze({ id: 'offline-fixture-texture', version: '1', types: { Texture: { cppType: 'FixtureTexture', members: { GetSizeX: { kind: 'method', result: 'number', parameters: [], audited: true }, GetSizeY: { kind: 'method', result: 'number', parameters: [], audited: true }, SampleCount: { kind: 'field', result: 'number', parameters: [], audited: true } } } } });
export const FIXTURE_BINDING = Object.freeze({ preamble: '#include "fixture.hpp"', targetBinding: 'FixtureTexture target;' });
const fixtureHeader = `#pragma once
struct FixtureTexture {
  int GetSizeX() const { return 512; }
  int GetSizeY() const { return 256; }
  int GetMipCount() const { return 10; }
  int ScaledWidth(double scale) const { return int(512 * scale); }
  bool IsResident() const { return true; }
  const char* GetLabel() const { return "fixture-texture"; }
  int SampleCount = 4;
};\n`;
const fixtureHost = `#include <string>
#include <fstream>
#include <iterator>
#if defined(_WIN32)
#include <windows.h>
#else
#include <dlfcn.h>
#endif
using Run = int(*)(const char*, unsigned, void*, void(*)(void*,const char*,unsigned));
static void output(void* context, const char* data, unsigned size) { static_cast<std::ofstream*>(context)->write(data, size); }
int main(int argc, char** argv) {
  if (argc != 4) return 90;
  std::ifstream input(argv[2], std::ios::binary); std::string text((std::istreambuf_iterator<char>(input)), {});
  std::ofstream result(argv[3], std::ios::binary);
#if defined(_WIN32)
  HMODULE module = LoadLibraryA(argv[1]); if (!module) return 91;
  Run run = reinterpret_cast<Run>(GetProcAddress(module, "UE427QueryRun"));
#else
  void* module = dlopen(argv[1], RTLD_NOW | RTLD_LOCAL); if (!module) return 91;
  Run run = reinterpret_cast<Run>(dlsym(module, "UE427QueryRun"));
#endif
  int status = run ? run(text.data(), unsigned(text.size()), &result, output) : 92;
  result.close();
#if defined(_WIN32)
  FreeLibrary(module);
#else
  dlclose(module);
#endif
  return status;
}\n`;
async function logText(file) { try { const buffer = await readFile(file); return buffer.subarray(0, 32768).toString('utf8'); } catch { return ''; } }

export async function runProcess(executable, args, { cwd, logFile, signal, timeoutMs = 30000, stage = 'execute' }) {
  if (signal?.aborted) return { ok: false, diagnostic: { stage, code: 'cancelled', message: 'Cancelled before process launch' } };
  const log = await open(logFile, 'w');
  try {
    const result = await new Promise(resolve => {
      let child, timer, reason;
      const abort = () => { reason ??= 'cancelled'; child?.kill(); };
      try { child = spawn(executable, args, { cwd, shell: false, windowsHide: true, stdio: ['ignore', log.fd, log.fd] }); }
      catch (error) { resolve({ error }); return; }
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      timer = setTimeout(() => { reason ??= 'timeout'; child.kill(); }, timeoutMs);
      child.once('error', error => { clearTimeout(timer); signal?.removeEventListener('abort', abort); resolve({ error }); });
      child.once('close', (exitCode, processSignal) => { clearTimeout(timer); signal?.removeEventListener('abort', abort); resolve({ exitCode, processSignal, reason }); });
    });
    if (result.error) return { ok: false, diagnostic: { stage, code: 'spawn', message: result.error.message, systemCode: result.error.code } };
    if (result.reason) return { ok: false, diagnostic: { stage, code: result.reason === 'timeout' ? 'budget_timeout' : 'cancelled', message: result.reason === 'timeout' ? `Process exceeded ${timeoutMs} ms` : 'Process cancelled', exitCode: result.exitCode } };
    if (result.exitCode !== 0) return { ok: false, exitCode: result.exitCode, diagnostic: { stage, code: 'process_exit', message: `Process exited with ${result.exitCode}`, exitCode: result.exitCode, output: await logText(logFile) } };
    return { ok: true, exitCode: 0 };
  } finally { await log.close(); }
}
function failure(diagnostic, generated) { return { ok: false, status: diagnostic.code === 'cancelled' ? 'cancelled' : diagnostic.code.startsWith('budget') ? 'budget_exhausted' : 'failed', diagnostics: [diagnostic], ...(generated ? { identity: { queryHash: generated.queryHash, sourceHash: generated.sourceHash, policyHash: generated.policyHash } } : {}) }; }

export async function runFixtureQuery(spec, options = {}) {
  let generated;
  try { generated = generateQueryModule(spec, { policy: options.policy ?? FIXTURE_POLICY, binding: options.binding ?? FIXTURE_BINDING, trustedRecipe: options.trustedRecipe }); }
  catch (error) { if (error instanceof QueryError) return failure(error.diagnostic); throw error; }
  if (options.signal?.aborted) return failure({ stage: 'execute', code: 'cancelled', message: 'Cancelled before compilation' }, generated);
  const root = await mkdtemp(path.join(tmpdir(), 'ue427-cpp-query-'));
  const compiler = options.compiler ?? (process.platform === 'win32' ? 'C:\\Program Files\\LLVM\\bin\\clang++.exe' : 'clang++');
  try {
    const moduleFile = path.join(root, process.platform === 'win32' ? 'query.dll' : 'query.so');
    const hostFile = path.join(root, process.platform === 'win32' ? 'host.exe' : 'host');
    await Promise.all([writeFile(path.join(root, 'query.cpp'), generated.source), writeFile(path.join(root, 'fixture.hpp'), fixtureHeader), writeFile(path.join(root, 'host.cpp'), fixtureHost), writeFile(path.join(root, 'input.json'), JSON.stringify(options.input ?? spec.parameters ?? {}))]);
    const moduleArgs = ['-std=c++17', '-shared', ...(process.platform === 'win32' ? [] : ['-fPIC']), path.join(root, 'query.cpp'), '-o', moduleFile];
    const module = await runProcess(compiler, moduleArgs, { cwd: root, logFile: path.join(root, 'module.log'), signal: options.signal, timeoutMs: generated.limits.compileTimeoutMs, stage: 'compile' });
    if (!module.ok) return failure(module.diagnostic, generated);
    const host = await runProcess(compiler, ['-std=c++17', path.join(root, 'host.cpp'), '-o', hostFile, ...(process.platform === 'linux' ? ['-ldl'] : [])], { cwd: root, logFile: path.join(root, 'host.log'), signal: options.signal, timeoutMs: generated.limits.compileTimeoutMs, stage: 'link' });
    if (!host.ok) return failure(host.diagnostic, generated);
    const execution = await runProcess(hostFile, [moduleFile, path.join(root, 'input.json'), path.join(root, 'result.json')], { cwd: root, logFile: path.join(root, 'execute.log'), signal: options.signal, timeoutMs: generated.limits.executionTimeoutMs, stage: 'execute' });
    if (!execution.ok) {
      const statusName = Object.entries(QUERY_STATUS).find(([, n]) => n === execution.exitCode)?.[0];
      if (statusName) execution.diagnostic = { stage: statusName === 'serialization' ? 'serialization' : 'execute', code: statusName === 'budget' ? 'budget_exhausted' : statusName, message: `UE427QueryRun returned ${execution.exitCode} (${statusName})`, abiStatus: execution.exitCode };
      if (execution.exitCode === 91 || execution.exitCode === 92) execution.diagnostic = { stage: 'load', code: execution.exitCode === 91 ? 'module_load' : 'missing_export', message: execution.exitCode === 91 ? 'Fixture module could not be loaded' : 'Fixture module has no UE427QueryRun export', exitCode: execution.exitCode };
      return failure(execution.diagnostic, generated);
    }
    let value;
    try { value = JSON.parse(await readFile(path.join(root, 'result.json'), 'utf8')); }
    catch (error) { return failure({ stage: 'serialization', code: 'invalid_json', message: error.message }, generated); }
    return { ok: true, status: 'success', value, diagnostics: [], identity: { queryHash: generated.queryHash, sourceHash: generated.sourceHash, policyHash: generated.policyHash }, evidence: { compiled: true, linked: true, loaded: true, executed: true, abi: generated.abi, transport: 'dynamic-library-callback', ueVerified: false } };
  } finally { await rm(root, { recursive: true, force: true }); }
}
