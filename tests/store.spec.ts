import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ConflictError, RoleStore } from '../src/store.ts'

async function withHome(run: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'role-store-'))
  try { await run(home) } finally { await rm(home, { recursive: true, force: true }) }
}

const config = (id = 'developer') => ({ version: 2, roles: [{ id, name: 'Developer', description: 'Build software', instructions: '', skills: [], routes: [{ provider: 'test', model: 'model-a', reasoningEffort: 'high' }, { provider: 'test', model: 'model-a', reasoningEffort: 'low' }] }] })

test('defaults are hot cached and materialize only on first save', async () => withHome(async home => {
  const store = new RoleStore(home)
  const initial = await store.read()
  assert.equal(initial.source, 'defaults')
  assert.ok(initial.config.roles.some(role => role.id === 'explorer'))
  assert.deepEqual((await store.role('researcher'))?.skills, [])
  assert.deepEqual((await store.role('ue-diagnose'))?.skills, ['ue427-diagnose'])
  await assert.rejects(readFile(join(home, 'agent-router.json')))
  const saved = await store.save(config(), initial.revision)
  assert.equal(saved.source, 'saved')
  assert.deepEqual((await store.read()).config, config())
  const role = await store.role('developer')
  assert.equal(role?.routes.length, 2)
  if (role) role.name = 'caller mutation'
  assert.equal((await store.role('developer'))?.name, 'Developer')
  assert.equal(await store.role('missing'), undefined)
  const recovered = await store.save(config('reviewer'), saved.revision)
  assert.equal(recovered.config.roles[0]?.id, 'reviewer')
  await store.dispose()
}))

test('single role reads return an isolated copy from a cold store', async () => withHome(async home => {
  const store = new RoleStore(home)
  const role = await store.role('developer')
  assert.equal(role?.id, 'developer')
  if (role) role.routes.push({ provider: 'mutated', model: 'outside' })
  assert.equal((await store.role('developer'))?.routes.length, 0)
  await store.dispose()
}))

test('imports every legacy role and preserves ordered routes without rewriting legacy file', async () => withHome(async home => {
  const oldPath = join(home, 'pstack-dsh.json')
  const old = { version: 1, roles: { 'Code Reviewer': { inherit: false, routes: [{ provider: 'p', model: 'm', reasoningEffort: 'xhigh' }, { provider: 'p', model: 'm', reasoningEffort: 'low' }] }, custom: { inherit: true, routes: [] } } }
  await writeFile(oldPath, JSON.stringify(old))
  const store = new RoleStore(home)
  const imported = await store.read()
  assert.equal(imported.source, 'imported')
  assert.equal(imported.config.roles.find(role => role.id === 'code-reviewer')?.routes[1]?.reasoningEffort, 'low')
  assert.ok(imported.config.roles.some(role => role.id === 'custom'))
  const saved = await store.save(imported.config, imported.revision)
  assert.equal(saved.source, 'saved')
  assert.equal(await readFile(oldPath, 'utf8'), JSON.stringify(old))
  await store.dispose()
}))

test('new presets never displace existing roles in a full legacy profile', async () => withHome(async home => {
  const roles = Object.fromEntries(Array.from({ length: 128 }, (_, i) => [`work-${i}`, { inherit: true }]))
  await writeFile(join(home, 'pstack-dsh.json'), JSON.stringify({ version: 1, roles }))
  const store = new RoleStore(home)
  const imported = await store.read()
  assert.deepEqual(imported.config.roles.map(role => role.id), Object.keys(roles))
  await store.dispose()
}))

test('concurrent stale saves conflict and zero roles can be saved', async () => withHome(async home => {
  const first = new RoleStore(home), second = new RoleStore(home)
  const initial = await first.read()
  const empty = { version: 2, roles: [] }
  await first.save(empty, initial.revision)
  await assert.rejects(second.save(config(), initial.revision), ConflictError)
  assert.deepEqual((await second.read(true)).config.roles, [])
  await first.dispose(); await second.dispose()
}))

test('a second host sees saves, route changes and removals on the next delegation', async () => withHome(async home => {
  const reader = new RoleStore(home), writer = new RoleStore(home)
  const { revision } = await reader.read()
  const first = await writer.save(config(), revision)
  assert.deepEqual((await reader.read()).config, config())
  const edited = config()
  edited.roles[0].routes[0].model = 'model-b'
  const second = await writer.save(edited, first.revision)
  assert.equal((await reader.role('developer'))?.routes[0].model, 'model-b')
  await writer.save({ version: 2, roles: [] }, second.revision)
  assert.equal(await reader.role('developer'), undefined)
  await reader.dispose(); await writer.dispose()
}))

test('model validation does not hold the writer lock and stale validation cannot overwrite a save', async () => withHome(async home => {
  const first = new RoleStore(home), second = new RoleStore(home)
  const { revision } = await first.read()
  await assert.rejects(first.save(config(), revision, async () => {
    await second.save(config('reviewer'), revision)
  }), ConflictError)
  assert.deepEqual((await first.read()).config, config('reviewer'))
  await first.dispose(); await second.dispose()
}))

test('invalid documents fail without replacing the saved value', async () => withHome(async home => {
  const store = new RoleStore(home)
  const initial = await store.read()
  const saved = await store.save(config(), initial.revision)
  await assert.rejects(store.save({ ...config(), roles: [config().roles[0], config().roles[0]] }, saved.revision), /duplicate/i)
  assert.deepEqual((await store.read()).config, config())
  await store.dispose()
}))

test('dispose waits for an accepted write to finish', async () => withHome(async home => {
  const store = new RoleStore(home)
  const initial = await store.read()
  const saving = store.save(config(), initial.revision)
  await store.dispose()
  assert.equal((await saving).source, 'saved')
  await assert.rejects(store.read(), /disposed/i)
}))

test('legacy IDs that normalize to the same role are rejected without loss', async () => withHome(async home => {
  await writeFile(join(home, 'pstack-dsh.json'), JSON.stringify({ version: 1, roles: { 'code reviewer': { inherit: false, routes: [] }, 'Code-Reviewer': { inherit: false, routes: [] } } }))
  const store = new RoleStore(home)
  await assert.rejects(store.read(), /duplicate role/i)
  await store.dispose()
}))
