import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultFixtureCompiler, fixtureLinkArgs } from '../src/query/runner.mjs';

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('The Ops ABI probe requires Win64 x64');
const compiler = defaultFixtureCompiler();
const root = fileURLToPath(new URL('../', import.meta.url));
const fixture = join(root, 'tests/fixtures/ops-abi');
const flags = ['-std=c++17', '-Wall', '-Wextra', '-Werror', ...fixtureLinkArgs(compiler),
  '-I', join(root, 'native/Shared'), '-I', join(root, 'native/UE427EditorBridge/Source/UE427EditorBridge')];
const cwd = mkdtempSync(join(tmpdir(), 'ue427-ops-abi-'));
try {
  const options = { cwd, windowsHide: true, shell: false, stdio: 'inherit', timeout: 60000,
    env: { ...process.env, TEMP: cwd, TMP: cwd, TMPDIR: cwd } };
  const images = ['A', 'B', 'Bad'].map(version => {
    const dll = join(cwd, version + '.dll');
    execFileSync(compiler, [...flags, '-shared', '-DVERSION_' + version, join(fixture, 'Module.cpp'), '-o', dll], options);
    return dll;
  });
  const host = join(cwd, 'Host.exe');
  execFileSync(compiler, [...flags, join(fixture, 'Host.cpp'), '-o', host], options);
  execFileSync(host, images, options);
} finally {
  rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
}
