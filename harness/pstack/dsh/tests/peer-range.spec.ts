import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import semver from 'semver'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..')

const HARNESS = '0.3.0-rc.1'

describe('DSH compatibility', () => {
  it('keeps the engine and peers on the supported 0.3.0 release line', async () => {
    const manifest = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')) as {
      engines: { dsh: string }
      peerDependencies: Record<string, string>
      devDependencies: Record<string, string>
    }
    const engine = manifest.engines.dsh
    for (const version of [HARNESS, '0.3.0-rc.2', '0.3.0']) {
      assert.equal(semver.satisfies(version, engine), true, `must accept ${version}`)
    }
    for (const version of ['0.2.2-rc.5', '0.2.2', '0.3.0-rc.0', '0.3.1']) {
      assert.equal(semver.satisfies(version, engine), false, `must reject ${version}`)
    }
    const peers = Object.entries(manifest.peerDependencies).filter(([name]) => name.startsWith('@deepseek-ai/dsh-'))
    assert.ok(peers.length > 0)
    for (const [name, range] of peers) {
      assert.equal(range, engine, name)
      assert.equal(manifest.devDependencies[name], HARNESS, name)
    }
    assert.equal(manifest.peerDependencies['@deepseek-ai/cordis'], '~4.2.0')
    assert.equal(manifest.devDependencies['@deepseek-ai/cordis'], '~4.2.0')
    assert.equal(manifest.peerDependencies.react, '^19.3.1')
    assert.equal(manifest.devDependencies.react, '^19.3.1')
    assert.equal(manifest.devDependencies['@types/react'], '~19.3.0')
  })
})
