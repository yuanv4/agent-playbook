import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createScope } from '@deepseek-ai/dsh-scope'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { PSTACK_TOOLS } from '../src/ids.ts'
import { registerPotetoMode, writeModes } from '../src/poteto-mode.ts'
import { writePotetoDefault } from '../src/poteto-default.ts'

it('releases agent registrations on unload and applies the off state on reload', async () => {
  const previous = process.env.DSH_HOME
  const home = await mkdtemp(join(tmpdir(), 'pstack-lifecycle-'))
  process.env.DSH_HOME = home
  const ctx = new Context()
  new SystemPrompt(ctx, {})
  const tools = new ToolsService(ctx)
  tools.setExecutor({ describe: () => ({ schemas: [] }), execute: async () => ({ results: [] }) } as never)
  for (const name of [...PSTACK_TOOLS, 'subagent', 'subagent_fork']) {
    tools.register({ name, description: name, parameters: {}, output: { schema: {}, render: () => '' }, execute: async () => ({}) } as never)
  }
  const agent = { session: { id: 'root', header: { origin: 'user' } } } as unknown as Agent
  const agentScope = createScope(ctx, agent)
  Object.assign(agent, { ctx: agentScope.ctx })
  ctx.provide('agents', { list: () => [agent], get: (id: string) => id === 'root' ? agent : undefined })
  const hasPrompt = async () => (await ctx.systemPrompt.assemble({ scope: agent })).sections.some(section => section.name === 'pstack:poteto-workflow')
  try {
    await writeModes(new Set(['root']))
    const plugin = createScope(ctx, {})
    registerPotetoMode(plugin.ctx)
    assert.equal(tools.get('subagent', agent), undefined)
    assert.ok(tools.get(PSTACK_TOOLS[0], agent))
    assert.equal(await hasPrompt(), true)
    await plugin.dispose()
    assert.ok(tools.get('subagent', agent))
    assert.equal(await hasPrompt(), false)
    await writeModes(new Set())
    const reload = createScope(ctx, {})
    let changes = 0
    const api = registerPotetoMode(reload.ctx, { onChanged: () => { changes++ } })
    assert.ok(tools.get('subagent', agent))
    assert.equal(tools.get(PSTACK_TOOLS[0], agent), undefined)
    assert.equal(await hasPrompt(), false)
    const pending = api.setEnabled('root', true)
    await Promise.resolve()
    await reload.dispose()
    await pending
    api.sync('root')
    assert.equal(changes, 0)
    assert.ok(tools.get('subagent', agent))
    assert.equal(await hasPrompt(), false)

    await writeModes(new Set())
    await writePotetoDefault(true)
    const startup = createScope(ctx, {})
    registerPotetoMode(startup.ctx)
    const creation = ctx.parallel('agent/created', { agent, source: 'startup' })
    assert.equal(tools.get('subagent', agent), undefined)
    await startup.dispose()
    await creation
    assert.ok(tools.get('subagent', agent))
    assert.equal(await hasPrompt(), false)
  } finally {
    await agentScope.dispose()
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  }
})
