import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ue427BridgeFiles, ue427StandaloneFiles } from './runtime-files.mjs';
import { isProductionSourceEntry } from '../src/ops/production-source.mjs';

const ueRoot = fileURLToPath(new URL('../', import.meta.url));
const STRICT_SEMVER_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const isStrictSemver = version => typeof version === 'string' && STRICT_SEMVER_RE.test(version)
  && version.split('.').every(raw => { const n = Number(raw); return Number.isSafeInteger(n) && String(n) === raw; });

function collectDependencyLicenses(metaFile) {
  const { outputs } = JSON.parse(readFileSync(metaFile, 'utf8'));
  const packages = new Set();
  for (const { inputs } of Object.values(outputs)) {
    for (const [file, { bytesInOutput }] of Object.entries(inputs)) {
      const parts = resolve(ueRoot, file).split(sep);
      const index = parts.lastIndexOf('node_modules');
      if (index < 0 || !bytesInOutput) continue;
      packages.add(parts.slice(0, index + (parts[index + 1].startsWith('@') ? 3 : 2)).join(sep));
    }
  }
  return [...packages].map(directory => {
    const { name, version } = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
    const files = readdirSync(directory).filter(file => /^(?:licen[cs]e|copying|notice)(?:[.-]|$)/i.test(file)).sort();
    if (!files.length) throw new Error(`No license file for bundled dependency ${name}@${version}`);
    return `${name}@${version}\n${files.map(file => readFileSync(join(directory, file), 'utf8').trim()).join('\n\n')}`;
  }).sort();
}

export function buildRuntime({ outputDir, version } = {}) {
  if (!isStrictSemver(version)) {
    throw new Error(`buildRuntime requires strict X.Y.Z version, got ${JSON.stringify(version)}`);
  }
  if (!outputDir || !isAbsolute(outputDir) || /^\\\\[?.]\\/.test(outputDir)) {
    throw new Error('buildRuntime requires an absolute outputDir');
  }
  const resolvedOut = resolve(outputDir);
  if (existsSync(resolvedOut)) {
    throw new Error(`Refusing to overwrite existing runtime directory: ${resolvedOut}`);
  }

  const parent = dirname(resolvedOut);
  mkdirSync(parent, { recursive: true });
  const staging = mkdtempSync(join(parent, '.ue427-runtime-'));
  const intermediate = mkdtempSync(join(staging, '.esbuild-'));
  try {
    const runtime = join(staging, 'runtime');
    mkdirSync(runtime, { recursive: true });
    for (const entry of [...ue427BridgeFiles, 'docs/mcp.md', ...ue427StandaloneFiles]) {
      cpSync(join(ueRoot, entry), join(runtime, entry), {
        recursive: true,
        filter: file => isProductionSourceEntry(basename(file)),
      });
    }

    const esbuild = fileURLToPath(import.meta.resolve('esbuild/bin/esbuild'));
    const bundle = join(intermediate, 'service.mjs');
    const metafile = join(intermediate, 'metafile.json');
    const options = [
      join(ueRoot, 'mcp/server.mjs'),
      '--bundle',
      '--platform=node',
      '--format=esm',
      '--log-level=warning',
      '--legal-comments=eof',
      `--define:__ALTAIR_RELEASE_VERSION__=${JSON.stringify(version)}`,
      `--metafile=${metafile}`,
      "--banner:js=import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
      `--outfile=${bundle}`,
    ];
    // Inherited stdio works in Windows hosts that disallow child-process pipes.
    if (process.platform === 'win32') {
      execFileSync(process.execPath, [esbuild, ...options], { cwd: ueRoot, stdio: 'inherit' });
    } else {
      execFileSync(esbuild, options, { cwd: ueRoot, stdio: 'inherit' });
    }

    const dependencyLicenses = collectDependencyLicenses(metafile);
    // Bridge source lookup requires the bundle one level below tools/ue427/.
    const bin = join(runtime, 'bin');
    mkdirSync(bin);
    cpSync(bundle, join(bin, 'service.mjs'));
    // Wrapper avoids matching CLI import.meta.url === argv[1] checks inside bundled recipes.
    const serverEntry = join(bin, 'server.mjs');
    writeFileSync(serverEntry, "#!/usr/bin/env node\nimport './service.mjs'\n");
    chmodSync(serverEntry, 0o755);

    renameSync(runtime, resolvedOut);
    return { outputDir: resolvedOut, version, entryFile: 'bin/server.mjs', dependencyLicenses };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
