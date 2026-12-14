import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createScope } from '@deepseek-ai/dsh-scope'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { defineTool, ToolsService } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { PSTACK_TOOLS } from '../src/ids.ts'
import { registerPotetoMode, writeModes } from '../src/poteto-mode.ts'
import { writePotetoDefault } from '../src/poteto-default.ts'

async function host(t: TestContext) {
  const previous = process.env.DSH_HOME
  const home = await mkdtemp(join(tmpdir(), 'pstack-lifecycle-'))
  process.env.DSH_HOME = home
  t.after(async () => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  })
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const emptyVolatile = { get: () => '' } as never
  new SystemPrompt(ctx, { personaPrefix: emptyVolatile, personaSuffix: emptyVolatile })
  const tools = new ToolsService(ctx)
  const register = (name: string) => tools.register(defineTool({
    name, description: name, parameters: {},
    output: { schema: { type: 'json' }, render: () => [] },
    execute: async () => ({}),
  }))
  for (const name of [...PSTACK_TOOLS, 'subagent']) register(name)
  const agent = { session: { id: 'root', header: { origin: 'user' } } } as unknown as Agent
  const agentScope = createScope(ctx, agent)
  t.after(() => agentScope.dispose())
  Object.assign(agent, { ctx: agentScope.ctx })
  ctx.provide('agents', { list: () => [agent], get: (id: string) => id === 'root' ? agent : undefined })
  return { ctx, agent, tools, register }
}

it('releases agent registrations on unload and applies the off state on reload', async t => {
  const { ctx, agent, tools, register } = await host(t)
  register('subagent_fork')
  tools.setRoot(new NativeToolRegistry())
  const hasPrompt = async () => (await ctx.systemPrompt.assemble({ scope: agent })).sections.some(section => section.name === 'pstack:poteto-workflow')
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
})

it('never exposes both delegation paths to tools/change listeners during a switch', async t => {
  const { ctx, agent, tools } = await host(t)
  tools.setRoot(new NativeToolRegistry())
  const plugin = createScope(ctx, {})
  const api = registerPotetoMode(plugin.ctx)
  const visible: string[][] = []
  const stop = ctx.on('tools/change', () => {
    visible.push(['subagent', 'pstack_spawn'].filter(name => tools.get(name, agent)))
  })
  await api.setEnabled('root', true)
  assert.ok(tools.get('pstack_spawn', agent))
  await api.setEnabled('root', false)
  assert.ok(tools.get('subagent', agent))
  stop()
  assert.ok(visible.length > 0)
  assert.deepEqual(visible.filter(names => names.length > 1), [])
  await plugin.dispose()
})

it('applies denials before a registry is selected and before a tool registers', async t => {
  const { ctx, agent, tools, register } = await host(t)
  await writeModes(new Set(['root']))
  const plugin = createScope(ctx, {})
  registerPotetoMode(plugin.ctx)
  tools.setRoot(new NativeToolRegistry())
  register('subagent_fork')
  assert.equal(tools.get('subagent', agent), undefined)
  assert.equal(tools.get('subagent_fork', agent), undefined)
  assert.ok(tools.get(PSTACK_TOOLS[0], agent))
  await plugin.dispose()
  assert.ok(tools.get('subagent_fork', agent))
})
