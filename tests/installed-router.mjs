import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'

export async function checkRouter(ctx, bundle, agent, signal) {
  const previous = process.env.DSH_HOME
  const home = await mkdtemp(join(tmpdir(), 'host-role-'))
  const handlers = new Map()
  let queries = 0, launches = 0
  let registration
  try {
    process.env.DSH_HOME = home
    ctx.provide('connection', { admit: () => ({ rejection: 401 }) })
    ctx.provide('webServer', { register({ path, handler }) { handlers.set(path, handler); return () => handlers.delete(path) } })
    ctx.provide('llm', {
      listProviders: () => [{ id: 'a', name: 'Provider' }],
      async listModels() { queries++; return [{ id: 'model', name: 'Model' }] },
      async resolveModelInfo() { return { id: 'model', name: 'Model', reasoning: { efforts: [{ id: 'low', name: 'Low' }] } } },
    })
    ctx.provide('subagents', { async startActivation(request) {
      assert.equal(request.agentOptions.model, 'model')
      assert.equal(request.agentOptions.reasoningEffort, 'low')
      assert.match(request.prompt[0].text, /ue427-diagnose/)
      assert.equal(request.prompt[1].text, 'read only')
      return { childId: `child-${++launches}`, name: 'observer' }
    } })
    registration = ctx.plugin(bundle, {})
    await registration.await()
    async function request(path, body, status = 200, kind = 'owner') {
      const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { headers: {host: 'local'}, method: body ? 'PUT' : 'GET' })
      let result
      const res = { writeHead(code) { assert.equal(code, status) }, end(text) { result = JSON.parse(text) } }
      await handlers.get('/plugins/agent-router/' + path)(req, res, { principal: { kind } })
      assert.ok(result)
      return result
    }
    await request('settings', null, 403, 'guest')
    const {config, revision} = await request('settings')
    const {skills, models} = await request('options')
    assert.equal(models[0].model, 'model')
    assert.equal(skills.find(skill => skill.name === 'how').modelInvocable, false)
    assert.equal(skills.find(skill => skill.name === 'playbook').modelInvocable, false)
    const role = config.roles.find(role => role.id === 'ue-diagnose')
    role.routes.push({provider:'a', model:'model', reasoningEffort:'low'})
    const saved = await request('settings', { config, revision })
    assert.equal(saved.source, 'saved')
    await request('settings', { config, revision }, 409)
    const call = ctx.tools.get('role_spawn', agent)
    for (let i = 0; i < 3; i++) {
      const result = await call.execute({role: role.id, description: 'diagnose', prompt: 'read only'}, {agent,signal})
      assert.equal(result.subagentId, `child-${i+1}`)
    }
    assert.equal(launches, 3)
    assert.equal(queries, 1, 'host service lookups must not invalidate the catalog')
    await registration.dispose()
    assert.equal(handlers.size, 0)
    registration = ctx.plugin(bundle, {})
    await registration.await()
    assert.deepEqual(await request('settings'), saved)
  } finally {
    await registration?.dispose()
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  }
}
