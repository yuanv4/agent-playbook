import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ue427StandaloneFiles } from './ue427/ue427-package-files.mjs'

// Include UAT's packaging inputs so the standalone server computes the same cache key as the source tree.
const ue427Root = 'tools/ue427'
const bridge = ['native/UE427EditorBridge/Source', 'native/UE427EditorBridge/UE427EditorBridge.uplugin', 'native/UE427EditorBridge/Config/FilterPlugin.ini']

function assemble(source, output, entries, overrides = {}) {
  const manifest = JSON.parse(readFileSync(`${source}/package.json`, 'utf8'))
  mkdirSync(output, { recursive: true })
  cpSync('LICENSE', join(output, 'LICENSE'))
  for (const entry of entries) cpSync(join(ue427Root, entry), join(output, entry), { recursive: true })
  cpSync(`${source}/README.md`, `${output}/README.md`)
  writeFileSync(`${output}/package.json`, JSON.stringify({ ...manifest, ...overrides }, null, 2) + '\n')
}

function canonicalize(target) {
  let cursor = resolve(target)
  const trailing = []
  for (;;) {
    try {
      const real = realpathSync.native(cursor)
      return trailing.length ? join(real, ...trailing) : real
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      const parent = dirname(cursor)
      if (parent === cursor) return resolve(target)
      trailing.unshift(basename(cursor))
      cursor = parent
    }
  }
}

const normalizeForCompare = p => process.platform === 'win32'
  ? p.replace(/^\\\\\?\\/, '').toLowerCase()
  : p

function isInside(parent, child) {
  const rel = relative(normalizeForCompare(parent), normalizeForCompare(child))
  return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel))
}

function writeDependencyLicenses(metaFile, output) {
  const { outputs } = JSON.parse(readFileSync(metaFile, 'utf8'))
  const packages = new Set()
  for (const { inputs } of Object.values(outputs)) {
    for (const [file, { bytesInOutput }] of Object.entries(inputs)) {
      const parts = resolve(file).split(sep)
      const index = parts.lastIndexOf('node_modules')
      if (index < 0 || !bytesInOutput) continue
      packages.add(parts.slice(0, index + (parts[index + 1].startsWith('@') ? 3 : 2)).join(sep))
    }
  }
  const notices = [...packages].map(directory => {
    const { name, version } = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
    const files = readdirSync(directory).filter(file => /^(?:licen[cs]e|copying|notice)(?:[.-]|$)/i.test(file)).sort()
    if (!files.length) throw new Error(`No license file for bundled dependency ${name}@${version}`)
    return `${name}@${version}\n${files.map(file => readFileSync(join(directory, file), 'utf8').trim()).join('\n\n')}`
  })
  writeFileSync(join(output, 'THIRD-PARTY-LICENSES.txt'), notices.sort().join('\n\n') + '\n')
}

function bundleMcp(output, staging) {
  // Keep intermediate esbuild files inside the external staging directory so nothing is written into the repo.
  const intermediate = mkdtempSync(join(staging, '.esbuild-'))
  try {
    const esbuild = fileURLToPath(import.meta.resolve('esbuild/bin/esbuild'))
    const bundle = join(intermediate, 'service.mjs')
    const metafile = join(intermediate, 'metafile.json')
    const options = ['tools/ue427/mcp/server.mjs', '--bundle', '--platform=node', '--format=esm', '--log-level=warning', '--legal-comments=eof', `--metafile=${metafile}`,
      "--banner:js=import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
      `--outfile=${bundle}`]
    // Inherited stdio works in Windows hosts that disallow child-process pipes.
    if (process.platform === 'win32') execFileSync(process.execPath, [esbuild, ...options], { stdio: 'inherit' })
    else execFileSync(esbuild, options, { stdio: 'inherit' })
    writeDependencyLicenses(metafile, output)
    // Bridge source lookup requires the bundle one level below the package root.
    const bin = join(output, 'bin')
    mkdirSync(bin)
    cpSync(bundle, join(bin, 'service.mjs'))
    // Offline recipes compare import.meta.url with argv[1] for standalone execution.
    const serverEntry = join(bin, 'server.mjs')
    writeFileSync(serverEntry, "#!/usr/bin/env node\nimport './service.mjs'\n")
    chmodSync(serverEntry, 0o755)
  } finally {
    rmSync(intermediate, { recursive: true, force: true })
  }
}

if (process.argv.length > 2) throw new Error(`Unknown build target: ${process.argv.slice(2).join(' ')}`)
const repoReal = canonicalize(fileURLToPath(new URL('../', import.meta.url)))
const root = process.env.PLAYBOOK_BUILD_ROOT
if (!root || !isAbsolute(root) || /^\\\\[?.]\\/.test(root)) {
  throw new Error('Set PLAYBOOK_BUILD_ROOT to an absolute directory outside the repository')
}
for (const candidate of [root, join(root, 'dist'), join(root, 'dist', 'mcp')]) {
  if (isInside(repoReal, canonicalize(candidate))) {
    throw new Error('PLAYBOOK_BUILD_ROOT must be outside the repository')
  }
}
const dist = join(root, 'dist')
const destination = join(dist, 'mcp')
if (existsSync(destination)) {
  throw new Error(`Refusing to overwrite existing ${destination}; use a fresh PLAYBOOK_BUILD_ROOT`)
}
mkdirSync(dist, { recursive: true })
const staging = mkdtempSync(join(dist, '.playbook-build-'))
try {
  const mcpOutput = join(staging, 'mcp')
  assemble('tools/ue427/mcp', mcpOutput, [...bridge, 'docs/mcp.md', ...ue427StandaloneFiles], {
    main: 'bin/server.mjs',
    bin: { 'playbook-ue427-mcp': 'bin/server.mjs' },
    files: [
      'bin/',
      'docs/',
      'native/',
      'scripts/',
      'THIRD-PARTY-LICENSES.txt',
    ],
    dependencies: undefined,
  })
  bundleMcp(mcpOutput, staging)
  renameSync(mcpOutput, destination)
  console.log(`Built ${destination}`)
} finally {
  rmSync(staging, { recursive: true, force: true })
}
