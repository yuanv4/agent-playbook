import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createSkillProvider } from '../src/skills-provider.ts'

const root = fileURLToPath(new URL('../generated/skills', import.meta.url))

describe('upstream skill availability', () => {
  it('discovers both new principles and loads their content through the provider', async () => {
    const provider = createSkillProvider(root)
    const skills = await provider.list()
    for (const name of ['principle-attack-the-premise', 'principle-test-behavior-not-implementation']) {
      const listed = skills.find(skill => skill.name === name)
      assert.equal(listed?.invocation.modelInvocable, true, name)
      const loaded = await provider.get({ name })
      assert.equal(loaded?.name, name)
      assert.equal(loaded?.invocation.modelInvocable, true)
      assert.ok(loaded?.content.includes(name === 'principle-attack-the-premise'
        ? 'Attack the Premise' : 'Test Behavior'))
    }
  })

  it('loads workflows invoked by other skills and keeps user-only entry points private', async () => {
    const provider = createSkillProvider(root)
    const listed = await provider.list()
    for (const name of ['architect', 'arena', 'swarm', 'interrogate', 'figure-it-out', 'show-me-your-work', 'benchmark-checklist', 'in-your-own-words', 'ketchup', 'tdd']) {
      assert.equal(listed.find(skill => skill.name === name)?.invocation.modelInvocable, true, name)
      const loaded = await provider.get({ name })
      assert.equal(loaded?.invocation.modelInvocable, true, name)
      assert.ok(loaded?.content, name)
    }
    assert.equal((await provider.get({ name: 'poteto-mode' }))?.invocation.modelInvocable, false)
  })

  it('keeps all principle and common workflow skills available to the model', async () => {
    const provider = createSkillProvider(root)
    const names = (await readdir(root)).filter(name => name.startsWith('principle-'))
    const upstream = fileURLToPath(new URL('../../../../pstack/skills', import.meta.url))
    const expected = (await readdir(upstream)).filter(name => name.startsWith('principle-'))
    assert.deepEqual(names.sort(), expected.sort())
    for (const name of [...names, 'how', 'why', 'unslop', 'typescript-best-practices']) {
      const skill = await provider.get({ name })
      assert.equal(skill?.invocation.modelInvocable, true, name)
    }
    assert.equal(await provider.get({ name: 'no-such-skill' }), undefined)
  })
})
