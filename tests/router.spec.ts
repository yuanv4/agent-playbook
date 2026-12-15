import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SkillSummary } from '@deepseek-ai/dsh-skill'
import { Catalog } from '../src/catalog.ts'
import { ConflictError, RoleStore } from '../src/store.ts'
import { spawnTool, listTool, type ToolHost } from '../src/tools.ts'
import { workflowPrompt } from '../src/workflows.ts'
import { options, settingsRequest } from '../src/settings.ts'
import { trustedRequest } from '../src/http-trust.ts'
import { draftNotice, filterSkills, newRole, reloadDraft, routeSelection, validateDraft } from '../src/client/draft.ts'
import { zh } from '../src/client/locales.ts'

test('the role picker prioritizes assignable skills and supports manual slash search', () => {
  const skills = [
    { name: 'how', description: '运行链路', modelInvocable: false },
    { name: 'ue427-diagnose', description: 'UE4.27 诊断', modelInvocable: true },
    { name: 'swarm', description: '并行调查', modelInvocable: false },
    { name: 'source-check', description: '核实引用', modelInvocable: true },
  ]
  const names = (term: string, assignableOnly = false) => filterSkills(skills, term, assignableOnly).map(skill => skill.name)
  assert.deepEqual(names(''), ['ue427-diagnose', 'source-check', 'how', 'swarm'])
  assert.deepEqual(names('/'), ['how', 'swarm'])
  assert.deepEqual(names(' /Ho '), ['how'])
  assert.deepEqual(names('/how', true), ['how'])
  assert.deepEqual(names('运行'), ['how'])
  assert.deepEqual(names('', true), ['ue427-diagnose', 'source-check'])
  assert.deepEqual(names('运行', true), [])
  assert.deepEqual(names('ue427'), ['ue427-diagnose'])
  assert.equal(skills[0].name, 'how')
})

const role = { id: 'capture', name: '帧耗分析', description: '核对证据', instructions: '只读', skills: ['ue427-diagnose'], routes: [
  { provider: 'a', model: 'gone' }, { provider: 'a', model: 'active', reasoningEffort: 'low' },
] }
const task = { role: 'capture', prompt: '分析采样', description: '帧耗', name: 'analysis' }
const agent = {} as Agent
const summary = (name: string, auto = true) => ({ name, description: name, provider: 'sample', source: 'bundled', invocation: { userInvocable: true, modelInvocable: auto } }) as SkillSummary

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'playbook-router-'))
  const store = new RoleStore(home)
  let available = true, lookups = 0, released = 0
  const directory = {
    listProviders: () => [{ id: 'a', name: 'Provider' }],
    async listModels() { lookups++; return available ? [{ id: 'active', name: 'A' }] : [] },
    async resolveModelInfo() { return { id: 'active', name: 'Active', reasoning: { efforts: [{ id: 'low', name: 'Low' }] } } },
  }
  const catalog = new Catalog(() => directory)
  t.after(async () => { catalog.dispose(); await store.dispose(); await rm(home, { recursive: true, force: true }) })
  const initial = await store.read()
  await store.save({ version: 2, roles: [role, { ...role, id: 'empty', skills: [], instructions: '', routes: [] }] }, initial.revision)
  const registry = { async list() { return [summary('ue427-diagnose'), summary('how', false)] } }
  const requests: { prompt: { text: string }[]; agentOptions?: unknown; agentPreset?: string; name?: string }[] = []
  const host: ToolHost = {
    catalog, store, allowedAgentPresets: ['review'],
    workflows: (r, scope, signal) => workflowPrompt(registry, r, { scope, signal }),
    subagents: {
      async startActivation(input: typeof requests[number]) { requests.push(input); return { childId: '42', name: input.name, result: Promise.resolve({ output: ['evidence'] }), dispose: async () => { released++ } } },
    } as unknown as ToolHost['subagents'],
  }
  return { host, registry, requests, run: spawnTool(host).execute, count: () => ({ lookups, released }), offline: () => { available = false } }
}

test('selects a usable candidate, delegates once and keeps model and workflow choices independent', async t => {
  const { host, run, requests, count } = await fixture(t)
  const result = await run({ ...task, agent_preset: 'review', run_in_background: false }, { agent })
  assert.equal(requests.length, 1)
  assert.equal(requests[0].agentPreset, 'review')
  assert.deepEqual(requests[0].agentOptions, role.routes[1])
  assert.match(requests[0].prompt[0].text, /只读[\s\S]+ue427-diagnose/)
  assert.equal(requests[0].prompt[1].text, task.prompt)
  assert.equal((result as { routeIndex: number }).routeIndex, 1)
  assert.equal(count().released, 1)
  const listed = await listTool(host).execute({}, { agent }) as { id: string }[]
  assert.deepEqual(listed.map(r => r.id), ['capture', 'empty'])
  await run({ ...task, role: 'empty' }, { agent })
  assert.equal(requests[1].agentOptions, undefined)
  assert.doesNotMatch(requests[1].prompt[0].text, /poteto|pstack|ue427-diagnose/i)
})

test('pinning, unknown roles, permission checks and cancellation never start a fallback task', async t => {
  const { run, requests } = await fixture(t)
  for (const overrides of [{ route_index: -1 }, { route_index: 1.5 }, { route_index: 0 }, { route_index: 3 }, { role: 'unknown' }, { agent_preset: 'not-allowed' }]) {
    await assert.rejects(run({ ...task, ...overrides }, { agent }))
  }
  await assert.rejects(run(task, { agent, signal: AbortSignal.abort() }))
  assert.equal(requests.length, 0)
})

test('a failed activation never duplicates side effects on another route', async t => {
  const { host } = await fixture(t)
  let attempts = 0
  host.subagents!.startActivation = async () => { attempts++; throw new Error('activation error') }
  await assert.rejects(spawnTool(host).execute(task, { agent }), /activation error/)
  assert.equal(attempts, 1)
})

test('requesting options enumerates providers only once across all model groups', async () => {
  let calls = 0
  const providers = ['a', 'b', 'c'].map(id => ({ id, name: id }))
  const directory = {
    listProviders() { calls++; return providers },
    async listModels() { return [{ id: 'model', name: 'Model' }] },
    async resolveModelInfo() { return { id: 'model', name: 'Model' } },
  }
  const catalog = new Catalog(() => directory)
  assert.deepEqual((await catalog.options()).models.map(model => model.provider), ['a', 'b', 'c'])
  assert.equal(calls, 1)
  catalog.dispose()
})

test('hot starts share model discovery, invalidation refreshes and rejects removed choices', async t => {
  const { host, run, count, offline, requests } = await fixture(t)
  await Promise.all(Array.from({ length: 12 }, () => run(task, { agent })))
  assert.equal(count().lookups, 1)
  offline(); host.catalog.invalidate()
  await assert.rejects(run(task, { agent }), /No available route/)
  assert.equal(count().lookups, 2); assert.equal(requests.length, 12)
})

test('manual-only or missing skills cannot be auto-attached, including project overrides', async t => {
  const { host, registry, run, requests } = await fixture(t)
  const opts = await options(host.catalog, registry)
  assert.equal(opts.skills.find(item => item.name === 'how')?.modelInvocable, false)
  assert.equal(opts.models[0].modelName, 'Active')
  for (const name of ['how', 'missing']) {
    const before = await host.store.read()
    await host.store.save({ version: 2, roles: [{ ...role, skills: [name] }] }, before.revision)
    await assert.rejects(run(task, { agent }), /cannot be invoked/)
  }
  assert.equal(requests.length, 0)
})

test('settings preserve old offline choices but reject new invalid routes and stale revisions', async t => {
  const { host: { store, catalog }, registry } = await fixture(t)
  async function request(body?: unknown) {
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method: body ? 'PUT' : 'GET' })
    const result = { status: 0, body: {} as { revision: string } }
    const res = { writeHead(code: number) { result.status = code }, end(text: string) { result.body = JSON.parse(text) } }
    await settingsRequest(store, catalog, req as IncomingMessage, res as unknown as ServerResponse, registry)
    return result
  }
  const { revision } = (await request()).body
  const manual = { version: 2 as const, roles: [{ ...role, skills: ['how'] }] }
  const skills = (await options(catalog, registry)).skills
  assert.equal(validateDraft(manual, skills)[0].key, 'manualBlocked')
  assert.deepEqual(validateDraft(manual, skills, manual), [])
  assert.equal((await request({ revision, config: manual })).status, 400)
  const update = { revision, config: { version: 2, roles: [{ ...role, name: '新名称', skills: ['project-skill'] }] } }
  const invalid = { ...role, routes: [{ ...role.routes[1], reasoningEffort: 'invalid' }] }
  assert.equal((await request({ revision, config: { version: 2, roles: [invalid] } })).status, 400)
  assert.equal((await request(update)).status, 200)
  assert.equal((await request(update)).status, 409)
  assert.equal((await store.role('capture'))?.name, '新名称')
  const req = (headers: object) => trustedRequest({ headers } as IncomingMessage)
  assert.equal(req({ host: 'local', origin: 'https://foreign' }), false)
  assert.equal(req({ host: 'local', 'sec-fetch-site': 'cross-site' }), false)
  assert.equal(req({ host: 'local', origin: 'http://local' }), true)
})

test('copying a role does not mutate model routes or skills in the original', () => {
  const copy = newRole([role], role)
  copy.routes[0].model = 'other'; copy.skills.pop()
  assert.notEqual(copy.id, role.id)
  assert.equal(role.routes[0].model, 'gone'); assert.equal(role.skills.length, 1)
})

test('undo after a conflict discards the draft and uses the latest saved revision', async t => {
  const { host: { store } } = await fixture(t)
  const { config, revision } = await store.read()
  const draft = { ...config, roles: [{ ...role, name: 'Local' }] }
  const latest = await store.save({ ...config, roles: [] }, revision)
  await assert.rejects(store.save(draft, revision), ConflictError)
  const undone = await reloadDraft('undo', draft, () => store.read(true))
  assert.deepEqual(undone.snapshot, latest)
  assert.deepEqual(undone.draft, latest.config)
  await store.save({ ...undone.draft, roles: [role] }, undone.snapshot.revision)
})

test('failed sync shows the error alongside the conflict and retry keeps the local draft', async () => {
  const draft = { version: 2 as const, roles: [{ ...role, name: 'Local' }] }
  const failed = new Error('HTTP 500')
  await assert.rejects(reloadDraft('sync', draft, async () => { throw failed }), failed)
  const notice = draftNotice({ kind: 'error', message: failed.message }, zh.conflict)
  assert.deepEqual(notice, { kind: 'error', message: `${zh.conflict} HTTP 500` })
  assert.equal(draftNotice(null, zh.conflict)?.message, zh.conflict)
  const latest = { source: 'saved' as const, revision: 'new', config: { ...draft, roles: [role] } }
  const synced = await reloadDraft('sync', draft, async () => latest)
  assert.equal(synced.snapshot.revision, 'new')
  assert.equal(synced.draft.roles[0].name, 'Local')
})

test('a new role with an existing ID flags both the new and existing role', () => {
  const added = { ...newRole([role]), name: 'QA', id: role.id }
  const issues = validateDraft({ version: 2, roles: [added, role] })
  assert.deepEqual(issues, [
    { role: 0, field: 'id', key: 'duplicateId' },
    { role: 1, field: 'id', key: 'duplicateId' },
  ])
})

test('the effort selector keeps its saved value while models load or disappear', () => {
  const route = { provider: 'a', model: 'active', reasoningEffort: 'high' }
  const model = { provider: 'a', providerName: 'Provider', model: 'active', modelName: 'Active', efforts: [{ id: 'high', name: 'High' }] }
  assert.equal(routeSelection(route).missingEffort, 'high')
  assert.equal(routeSelection(route, [model]).missingEffort, undefined)
  assert.deepEqual(routeSelection(route, []), { modelIndex: -1, live: undefined, missingEffort: 'high' })
  assert.equal(routeSelection(route, [{ ...model, efforts: [] }]).missingEffort, 'high')
  assert.equal(routeSelection(route, [model]).missingEffort, undefined)
  assert.equal(route.reasoningEffort, 'high')
})
