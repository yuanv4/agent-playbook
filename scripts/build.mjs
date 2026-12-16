import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ue427StandaloneFiles, workflowGroups } from '../skills/catalog.mjs'

const guides = ['docs/mcp.md', 'docs/workflows']
const skills = [...Object.values(workflowGroups).map(group => `skills/${group.directory}`), 'skills/catalog.mjs', ...guides,
  ...ue427StandaloneFiles.filter(path => path.startsWith('scripts/'))]
const bridge = ['native/UE427EditorBridge/Source', 'native/UE427EditorBridge/UE427EditorBridge.uplugin']

function assemble(source, output, entries, overrides = {}) {
  const manifest = JSON.parse(readFileSync(`${source}/package.json`, 'utf8'))
  mkdirSync(output, { recursive: true })
  for (const entry of ['LICENSE', ...entries]) cpSync(entry, join(output, entry), { recursive: true })
  cpSync(`${source}/README.md`, `${output}/README.md`)
  writeFileSync(`${output}/package.json`, JSON.stringify({ ...manifest, ...overrides }, null, 2) + '\n')
}

function publish(source, destination) {
  mkdirSync(dirname(destination), { recursive: true })
  const previous = `${source}-previous`
  let saved = false
  try {
    renameSync(destination, previous)
    saved = true
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  try {
    renameSync(source, destination)
  } catch (error) {
    if (saved) {
      try {
        renameSync(previous, destination)
      } catch (restoreError) {
        keepStaging = true
        throw new AggregateError([error, restoreError], `Cannot publish or restore ${destination}. Previous build: ${previous}`)
      }
    }
    throw error
  }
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

function bundleMcp(output) {
  // The native CLI needs a workspace path in Windows DSH. Keep its files under node_modules.
  const intermediate = mkdtempSync(resolve('node_modules/.playbook-esbuild-'))
  try {
    const esbuild = fileURLToPath(import.meta.resolve('esbuild/bin/esbuild'))
    const bundle = join(intermediate, 'service.mjs')
    const metafile = join(intermediate, 'metafile.json')
    const options = ['mcp/server.mjs', '--bundle', '--platform=node', '--format=esm', '--log-level=warning', '--legal-comments=eof', `--metafile=${metafile}`,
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
    writeFileSync(join(bin, 'server.mjs'), "import './service.mjs'\n")
  } finally {
    rmSync(intermediate, { recursive: true, force: true })
  }
}

const root = process.env.PLAYBOOK_BUILD_ROOT ?? process.cwd()
if (!isAbsolute(root)) throw new Error('PLAYBOOK_BUILD_ROOT must be absolute')
const dist = join(root, 'dist')
mkdirSync(dist, { recursive: true })
const staging = mkdtempSync(join(dist, '.playbook-build-'))
let keepStaging = false
try {
  if (process.argv[2] === 'dsh') {
    const output = join(staging, 'dsh')
    assemble('adapters/dsh', output, [...skills, ...bridge, 'src', 'native/QueryRecipes/Source', 'scripts/generate-query-module.mjs',
      'adapters/dsh/core.js', 'adapters/dsh/dsh-schema.mjs', 'adapters/dsh/dsh.js', 'adapters/dsh/dsh-inventory.mjs',
      'adapters/dsh/dsh-skills.mjs', 'adapters/dsh/workspace-activation.mjs'])
    for (const entry of ['icon.svg', 'locale', 'cordis.patch.yml']) {
      cpSync(`adapters/dsh/${entry}`, join(output, entry), { recursive: true })
    }
    const tsc = fileURLToPath(import.meta.resolve('typescript/bin/tsc'))
    execFileSync(process.execPath, [tsc, '-p', 'tsconfig.json', '--noEmit', 'false', '--outDir', output], { stdio: 'inherit' })
    publish(output, join(root, 'adapters/dsh/build'))
  } else {
    const skillsOutput = join(staging, 'skills')
    const mcpOutput = join(staging, 'mcp')
    assemble('skills', skillsOutput, [...skills, 'skills/ue427-mcp', 'skills/export.mjs', 'skills/package.json', 'src/performance-evidence.mjs'], {
      exports: './skills/catalog.mjs', scripts: { export: 'node skills/export.mjs' },
    })
    assemble('mcp', mcpOutput, [...bridge, 'docs/mcp.md', ...ue427StandaloneFiles], { main: 'bin/server.mjs', dependencies: undefined })
    bundleMcp(mcpOutput)
    publish(skillsOutput, join(dist, 'skills'))
    publish(mcpOutput, join(dist, 'mcp'))
    console.log('Built dist/skills and dist/mcp')
  }
} finally {
  if (!keepStaging) rmSync(staging, { recursive: true, force: true })
}
