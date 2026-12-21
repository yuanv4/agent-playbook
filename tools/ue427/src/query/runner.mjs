import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, writeFile, readFile, rm, open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generateQueryModule } from './generator.mjs';
import { QueryError, QUERY_STATUS } from './compiler.mjs';

function parseVersionTuple(name) {
  return /^\d+(?:\.\d+)*$/.test(name) ? name.split('.').map(Number) : null;
}

function compareVersionTuples(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function listDirectories(dir, listDir) {
  try {
    return listDir(dir, { withFileTypes: true })
      .map(entry => typeof entry === 'string' ? entry : (entry.isDirectory() ? entry.name : null))
      .filter(Boolean);
  } catch {
    return [];
  }
}

function detectClangVersion(exe, p, listDir) {
  const binDir = p.dirname(exe);
  let best = [0];
  for (const rel of [['..', 'lib', 'clang'], ['..', '..', 'lib', 'clang']]) {
    for (const entry of listDirectories(p.resolve(binDir, ...rel), listDir)) {
      const tuple = parseVersionTuple(entry);
      if (tuple && compareVersionTuples(tuple, best) > 0) best = tuple;
    }
  }
  return best;
}

export function selectFixtureCompiler({ platform = process.platform, env = process.env, exists = existsSync, listDir = readdirSync } = {}) {
  const override = env?.UE427_CLANGXX?.trim();
  if (override) return override;
  if (platform !== 'win32') return 'clang++';
  const p = path.win32;
  const candidates = [];
  for (const vsRoot of ['C:\\Program Files\\Microsoft Visual Studio', 'C:\\Program Files (x86)\\Microsoft Visual Studio']) {
    for (const ver of listDirectories(vsRoot, listDir)) {
      for (const edition of listDirectories(p.join(vsRoot, ver), listDir)) {
        for (const sub of [['VC', 'Tools', 'Llvm', 'x64', 'bin', 'clang++.exe'], ['VC', 'Tools', 'Llvm', 'bin', 'clang++.exe']]) {
          const exe = p.join(vsRoot, ver, edition, ...sub);
          if (exists(exe)) {
            candidates.push({ path: exe, bundled: true, version: detectClangVersion(exe, p, listDir) });
            break;
          }
        }
      }
    }
  }
  const standalone = 'C:\\Program Files\\LLVM\\bin\\clang++.exe';
  if (exists(standalone)) {
    candidates.push({ path: standalone, bundled: false, version: detectClangVersion(standalone, p, listDir) });
  }
  candidates.sort((a, b) => compareVersionTuples(b.version, a.version) || Number(b.bundled) - Number(a.bundled));
  return candidates[0]?.path ?? standalone;
}

let cachedCompiler;
export function defaultFixtureCompiler() {
  return process.env.UE427_CLANGXX?.trim() || (cachedCompiler ??= selectFixtureCompiler({ env: {} }));
}

export function fixtureLinkArgs(compiler, { platform = process.platform, exists = existsSync } = {}) {
  if (platform !== 'win32' || !path.win32.isAbsolute(compiler)) return [];
  const p = path.win32;
  return exists(p.join(p.dirname(compiler), 'lld-link.exe')) ? ['-fuse-ld=lld'] : [];
}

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
  const compiler = options.compiler ?? defaultFixtureCompiler();
  const linkArgs = fixtureLinkArgs(compiler);
  try {
    const moduleFile = path.join(root, process.platform === 'win32' ? 'query.dll' : 'query.so');
    const hostFile = path.join(root, process.platform === 'win32' ? 'host.exe' : 'host');
    await Promise.all([writeFile(path.join(root, 'query.cpp'), generated.source), writeFile(path.join(root, 'fixture.hpp'), fixtureHeader), writeFile(path.join(root, 'host.cpp'), fixtureHost), writeFile(path.join(root, 'input.json'), JSON.stringify(options.input ?? spec.parameters ?? {}))]);
    const moduleArgs = ['-std=c++17', '-shared', ...(process.platform === 'win32' ? [] : ['-fPIC']), ...linkArgs, path.join(root, 'query.cpp'), '-o', moduleFile];
    const module = await runProcess(compiler, moduleArgs, { cwd: root, logFile: path.join(root, 'module.log'), signal: options.signal, timeoutMs: generated.limits.compileTimeoutMs, stage: 'compile' });
    if (!module.ok) return failure(module.diagnostic, generated);
    const host = await runProcess(compiler, ['-std=c++17', ...linkArgs, path.join(root, 'host.cpp'), '-o', hostFile, ...(process.platform === 'linux' ? ['-ldl'] : [])], { cwd: root, logFile: path.join(root, 'host.log'), signal: options.signal, timeoutMs: generated.limits.compileTimeoutMs, stage: 'link' });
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
