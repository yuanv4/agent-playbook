import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { spawnTool, type ToolHost } from '../src/tools.ts'

test('aborting foreground work releases exactly the accepted activation, even during handoff', { timeout: 5000 }, async () => {
  for (const when of ['lookup', 'handoff', 'running']) {
    const controller = new AbortController()
    const started = Promise.withResolvers<void>()
    const pending = Promise.withResolvers<never>()
    let starts = 0, releases = 0
    const host = {
      store: { async role() { return { id: 'test', name: 'Test', skills: [], routes: [{ provider: 'p', model: 'm' }] } } },
      catalog: { validate() {
        if (when === 'lookup') { started.resolve(); return pending.promise }
      } },
      subagents: { async startActivation() {
        starts++
        if (when === 'handoff') controller.abort()
        started.resolve()
        return { childId: '1', name: 'test', result: pending.promise, async dispose() { releases++ } }
      } },
    } as unknown as ToolHost
    const result = spawnTool(host).execute({ role: 'test', description: 'test', prompt: 'test', run_in_background: false }, { agent: {} as Agent, signal: controller.signal })
    await started.promise
    if (when === 'running') await new Promise<void>(resolve => setImmediate(resolve))
    controller.abort()
    await assert.rejects(result, { name: 'AbortError' })
    assert.equal(starts, when === 'lookup' ? 0 : 1)
    assert.equal(releases, starts)
  }
})
