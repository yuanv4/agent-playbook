import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const { DSH_INSTALL_DIR: install, DSH_NODE_EXECUTABLE: desktop } = process.env
const asar = install?.includes('.asar') && !existsSync(join(install, 'package.json'))
const hostTests = new Set(['asset-inventory-host.test.mjs', 'dsh-skills-provider.test.mjs', 'dsh-schema-compat.test.mjs', 'dsh-tool-activation-integration.test.mjs', 'portable-skills.test.mjs'])
const [mode, ...args] = process.argv.slice(2)
function run(host, argv) {
  const electron = host && asar
  if (electron && !desktop) throw new Error('DSH_NODE_EXECUTABLE is required to read the installed desktop archive')
  const result = spawnSync(electron ? desktop : process.execPath, argv, {
    stdio: 'inherit', env: { ...process.env, ...electron && { ELECTRON_RUN_AS_NODE: '1' } }, timeout: 300_000, windowsHide: true,
  })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
if (mode === 'ue') {
  const files = readdirSync('tests').filter(name => name.endsWith('.test.mjs'))
  const suite = ['--test', '--test-isolation=none']
  const filePath = name => join('tests', name)
  if (asar) {
    run(false, [...suite, ...files.filter(name => !hostTests.has(name)).map(filePath)])
    run(true, [...suite, ...files.filter(name => hostTests.has(name)).map(filePath)])
  } else {
    run(false, [...suite, ...files.map(filePath)])
  }
} else if (mode === 'skills') {
  if (!install) throw new Error('Set DSH_INSTALL_DIR to the installed DSH package root')
  run(true, [fileURLToPath(new URL('../tests/skills-host-verify.mjs', import.meta.url)), ...args])
} else throw new Error(`Unknown test suite ${mode}`)
