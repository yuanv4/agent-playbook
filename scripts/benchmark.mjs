import { strict as assert } from 'node:assert'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// Measure pre-activation time, including configuration and model checks. No inference.
const home = await mkdtemp(join(tmpdir(), 'router-bench-'))
const before = process.argv[2]
const roles = ['feature, refactoring', 'bug-fix', 'perf-issue', 'hillclimb', 'judgment and prose', 'design', 'arena runners', 'arena cross-judge pool', 'swarm workers', 'interrogate reviewers']
const route = { provider: 'p2', model: 'm1', reasoningEffort: 'medium' }
const config = { version: 1, roles: Object.fromEntries(roles.map((id, index) => [id, { inherit: false, routes: index < 6 ? [route] : [route, route] }])) }
const providers = [5, 5, 4, 4, 4].map((size, index) => ({ id: `p${index}`, name: `Provider ${index}`, size }))
const args = { role: 'bug-fix', description: 'Fix regression', prompt: 'Investigate the regression without edits.' }
const exec = { agent: {}, signal: new AbortController().signal }
function host() {
  const counts = { activations: 0, lists: 0, resolutions: 0 }
  const llm = {
    listProviders: () => providers,
    async listModels(id) {
      counts.lists++
      return Array.from({ length: providers.find(p => p.id === id).size }, (_, i) => ({ id: `m${i}`, name: `Model ${i}` }))
    },
    async resolveModelInfo(provider, id) {
      counts.resolutions++
      return { id, name: id, reasoning: { efforts: [{ id: 'medium', name: 'Medium' }] } }
    },
  }
  const subagents = {
    async startActivation(request) {
      counts.activations++
      assert.deepEqual(request.agentOptions, route)
      assert.ok(request.prompt.some(block => block.text.includes(args.prompt)))
      return { childId: 'id', name: 'test' }
    },
  }
  return { llm, subagents, dshHome: home, counts }
}
const median = values => [...values].sort((a, b) => a - b)[values.length >> 1]
async function prepare(legacy) {
  const dir = legacy ? resolve(before, 'harness/pstack/dsh/src') : resolve('src')
  const load = file => import(pathToFileURL(join(dir, file)).href)
  const tools = await load('tools.ts')
  if (legacy) {
    const { loadSettingsSnapshot } = await load('settings-api.ts')
    return () => {
      const h = host()
      const tool = tools.spawnTool(h)
      return { counts: h.counts, run: () => tool.execute(args, exec), options: async () => (await loadSettingsSnapshot(h)).catalog.routes }
    }
  }
  const { RoleStore } = await load('store.ts')
  const { Catalog } = await load('catalog.ts')
  return () => {
    const h = host()
    const store = new RoleStore(home)
    const catalog = new Catalog(() => h.llm)
    const tool = tools.spawnTool({ ...h, catalog, store })
    return { counts: h.counts, run: () => tool.execute(args, exec), options: async () => (await Promise.all([store.read(true), catalog.options()]))[1].models }
  }
}
async function sample(make) {
  const ctx = make()
  const t0 = performance.now()
  await ctx.run()
  const cold = performance.now() - t0
  for (let i = 0; i < 10; i++) await ctx.run()
  const t1 = performance.now()
  for (let i = 0; i < 150; i++) await ctx.run()
  const warm = (performance.now() - t1) / 150
  assert.equal(ctx.counts.activations, 161)
  const fresh = make()
  const start = performance.now()
  const models = await fresh.options()
  const settings = performance.now() - start
  assert.equal(models.length, 22)
  return { cold, warm, settings, ...ctx.counts }
}
try {
  await writeFile(join(home, 'pstack-dsh.json'), JSON.stringify(config))
  const factories = {}
  if (before) factories.before = await prepare(true)
  if (process.argv[3] !== '--baseline-only') factories.after = await prepare(false)
  const results = {}
  for (let i = 0; i < 10; i++) {
    const order = Object.keys(factories)
    if (i % 2 === 1) order.reverse()
    for (const key of order) {
      const row = await sample(factories[key])
      if (i > 0) (results[key] ??= []).push(row)
    }
  }
  const summary = {}
  for (const [key, rows] of Object.entries(results)) {
    summary[key] = Object.fromEntries(Object.keys(rows[0]).map(k => [k, median(rows.map(row => row[k]))]))
  }
  const ratios = {}
  if (summary.before && summary.after) for (const k of ['cold', 'warm', 'settings']) ratios[k] = summary.before[k] / summary.after[k]
  console.log(JSON.stringify({ node: process.version, unit: 'ms', samples: 9, summary, ratios, results }))
} finally {
  await rm(home, { recursive: true, force: true })
}
