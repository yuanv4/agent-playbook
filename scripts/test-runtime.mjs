import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [mode] = process.argv.slice(2)
if (!['unit', 'package'].includes(mode)) throw new Error(`Unknown test suite ${mode}`)

const root = mkdtempSync(join(tmpdir(), 'playbook-test-build-'))

function run(argv) {
  const result = spawnSync(process.execPath, argv, {
    stdio: 'inherit', env: { ...process.env, PLAYBOOK_BUILD_ROOT: root },
    timeout: 300_000, windowsHide: true,
  })
  if (result.error) throw result.error
  return result.status ?? 1
}

function test() {
  symlinkSync(fileURLToPath(new URL('../node_modules', import.meta.url)), join(root, 'node_modules'), 'junction')
  const status = run(['scripts/build.mjs'])
  if (status !== 0) return status
  const suite = ['--test', '--test-isolation=none']
  if (mode === 'package') return run([...suite, 'tests/package/*.test.mjs'])
  const files = ['tests/repo', 'tests/ue427'].flatMap(dir =>
    readdirSync(dir).filter(name => name.endsWith('.test.mjs')).map(name => join(dir, name))
  )
  return run([...suite, ...files])
}

try {
  process.exitCode = test()
} finally {
  rmSync(root, { recursive: true, force: true })
}
