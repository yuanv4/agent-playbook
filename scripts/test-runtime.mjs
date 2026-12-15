import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const { DSH_INSTALL_DIR: install, DSH_NODE_EXECUTABLE: desktop } = process.env
const asar = install?.includes('.asar') && !existsSync(join(install, 'package.json'))
const hostTests = new Set(['asset-inventory-host.test.mjs', 'dsh-skills-provider.test.mjs', 'dsh-schema-compat.test.mjs', 'dsh-tool-activation-integration.test.mjs', 'portable-skills.test.mjs'])
const [mode, ...args] = process.argv.slice(2)
if (!['ue', 'package', 'skills'].includes(mode)) throw new Error(`Unknown test suite ${mode}`)
if (mode === 'skills' && !install) throw new Error('Set DSH_INSTALL_DIR to the installed DSH package root')

const prebuiltSkills = mode === 'skills' && process.env.UE427_SKILL_PACKAGE_ROOT
const root = prebuiltSkills ? undefined : mkdtempSync(join(tmpdir(), 'playbook-test-build-'))

function run(host, argv) {
  const electron = host && asar
  if (electron && !desktop) throw new Error('DSH_NODE_EXECUTABLE is required to read the installed desktop archive')
  const result = spawnSync(electron ? desktop : process.execPath, argv, {
    stdio: 'inherit', env: { ...process.env, ...root && { PLAYBOOK_BUILD_ROOT: root }, ...electron && { ELECTRON_RUN_AS_NODE: '1' } },
    timeout: 300_000, windowsHide: true,
  })
  if (result.error) throw result.error
  return result.status ?? 1
}

function test() {
  if (root) {
    symlinkSync(fileURLToPath(new URL('../node_modules', import.meta.url)), join(root, 'node_modules'), 'junction')
    if (mode !== 'skills') {
      const status = run(false, ['scripts/build.mjs'])
      if (status !== 0) return status
    }
    const status = run(false, ['scripts/build.mjs', 'dsh'])
    if (status !== 0) return status
  }
  if (mode === 'skills') return run(true, [fileURLToPath(new URL('../tests/skills-host-verify.mjs', import.meta.url)), ...args])
  const suite = ['--test', '--test-isolation=none']
  if (mode === 'package') return run(false, [...suite, 'tests/package/*.test.mjs'])
  const files = readdirSync('tests').filter(name => name.endsWith('.test.mjs'))
  const filePath = name => join('tests', name)
  if (!asar) return run(false, [...suite, ...files.map(filePath)])
  return run(false, [...suite, ...files.filter(name => !hostTests.has(name)).map(filePath)]) ||
    run(true, [...suite, ...files.filter(name => hostTests.has(name)).map(filePath)])
}

try {
  process.exitCode = test()
} finally {
  if (root) rmSync(root, { recursive: true, force: true })
}
