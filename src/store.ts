import { createHash } from 'node:crypto'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { LIMITS, ROLE_ID, SKILL_NAME } from './model.ts'
import type { ConfigDocument, Role, Route, Snapshot } from './model.ts'

const FILE = 'agent-router.json'
const LEGACY_FILE = 'pstack-dsh.json'
const defaults: Role[] = [
  { id: 'explorer', name: '代码调查', description: '追踪系统职责、运行时调用链与已有证据。', instructions: '只读调查。标注代码位置和未验证的推断，未经授权不编辑、不编译。', skills: [], routes: [] },
  { id: 'developer', name: '功能开发', description: '实现功能并从使用者的角度验证结果。', instructions: '', skills: [], routes: [] },
  { id: 'reviewer', name: '独立评审', description: '独立核对变更、回归风险和验收证据。', instructions: '只读审查，按影响列出已核实的问题和复现条件。', skills: [], routes: [] },
  { id: 'designer', name: '界面设计', description: '评估界面、操作路径和视觉反馈。', instructions: '', skills: [], routes: [] },
  { id: 'performance', name: '性能分析', description: '核实性能样本、对照条件和瓶颈。', instructions: '', skills: [], routes: [] },
  { id: 'ue-develop', name: 'UE4.27 开发', description: '蓝图、UMG、资产和运行时验证。', instructions: '明确授权范围，同一编辑器只安排一个写入者。', skills: ['ue427-develop'], routes: [] },
  { id: 'ue-diagnose', name: 'UE4.27 诊断', description: '排查运行故障与帧耗异常，核验性能证据。', instructions: '优先分析已有日志和离线证据。', skills: ['ue427-diagnose'], routes: [] },
  { id: 'researcher', name: '资料整理', description: '从多份材料中提取有出处的结论和待核实的问题。', instructions: '围绕当前问题整理材料。标明每条结论的来源，分开列出相互矛盾和缺少依据的内容。', skills: [], routes: [] },
]

export class ConflictError extends Error {
  constructor() { super('Configuration changed since it was read'); this.name = 'ConflictError' }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasKeys(value: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(value).every(key => allowed.includes(key))
}

function text(value: unknown, label: string, max: number, allowEmpty = false): string {
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && value.trim().length === 0)) throw new TypeError(`Invalid ${label}`)
  return value
}

function parseRoute(value: unknown): Route {
  if (!object(value) || !hasKeys(value, ['provider', 'model', 'reasoningEffort'])) throw new TypeError('Invalid route')
  const route: Route = { provider: text(value.provider, 'provider', 128), model: text(value.model, 'model', 256) }
  if (value.reasoningEffort !== undefined) route.reasoningEffort = text(value.reasoningEffort, 'reasoningEffort', 128)
  return route
}

function parseDocument(value: unknown): ConfigDocument {
  if (!object(value) || !hasKeys(value, ['version', 'roles']) || value.version !== 2 || !Array.isArray(value.roles) || value.roles.length > LIMITS.roles) throw new TypeError('Invalid configuration document')
  const ids = new Set<string>()
  const roles = value.roles.map((item): Role => {
    if (!object(item) || !hasKeys(item, ['id', 'name', 'description', 'instructions', 'skills', 'routes'])) throw new TypeError('Invalid role')
    const id = text(item.id, 'role id', 64)
    if (!ROLE_ID.test(id) || ids.has(id)) throw new TypeError(`Invalid or duplicate role id: ${id}`)
    ids.add(id)
    if (!Array.isArray(item.skills) || item.skills.length > LIMITS.skills || item.skills.some(skill => typeof skill !== 'string' || !SKILL_NAME.test(skill))) throw new TypeError(`Invalid skills for ${id}`)
    if (new Set(item.skills).size !== item.skills.length) throw new TypeError(`Duplicate skill for ${id}`)
    if (!Array.isArray(item.routes) || item.routes.length > LIMITS.routes) throw new TypeError(`Invalid routes for ${id}`)
    return { id, name: text(item.name, 'role name', LIMITS.name), description: text(item.description, 'role description', LIMITS.description, true), instructions: text(item.instructions, 'role instructions', LIMITS.instructions, true), skills: [...item.skills], routes: item.routes.map(parseRoute) }
  })
  return { version: 2, roles }
}

function normalizedId(id: string): string {
  const normalized = id.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  if (!ROLE_ID.test(normalized)) throw new TypeError(`Cannot normalize role id: ${id}`)
  return normalized
}

const LEGACY_INHERIT = new Set<unknown>([true, false, undefined, 'auto', 'inherit-parent', 'true', 'false'])

function parseLegacy(value: unknown): ConfigDocument {
  if (!object(value) || !hasKeys(value, ['version', 'roles']) || value.version !== 1 || !object(value.roles)) throw new TypeError('Invalid legacy configuration')
  const seen = new Set<string>()
  const roles = Object.entries(value.roles).map(([oldId, raw]): Role => {
    if (!object(raw) || !hasKeys(raw, ['inherit', 'routes']) || !LEGACY_INHERIT.has(raw.inherit) || (raw.routes !== undefined && !Array.isArray(raw.routes))) throw new TypeError(`Invalid legacy role: ${oldId}`)
    const id = normalizedId(oldId)
    if (seen.has(id)) throw new TypeError(`Duplicate role after normalization: ${id}`)
    seen.add(id)
    const preset = defaults.find(role => role.id === id)
    const inherit = raw.inherit === true || raw.inherit === 'true' || raw.inherit === 'inherit-parent' || raw.inherit === 'auto'
    const routes = (raw.routes ?? []).map(parseRoute)
    return { id, name: preset?.name ?? oldId, description: preset?.description ?? '', instructions: '', skills: [], routes: inherit ? [] : routes }
  })
  if (roles.length > LIMITS.roles) throw new TypeError('Too many imported roles')
  for (const preset of defaults) {
    if (roles.length === LIMITS.roles) break
    if (!seen.has(preset.id)) roles.push(preset)
  }
  return parseDocument({ version: 2, roles })
}

function revision(config: ConfigDocument, source: Snapshot['source']): string {
  return createHash('sha256').update(JSON.stringify({ source, config })).digest('hex')
}

async function fileVersion(path: string): Promise<string | undefined> {
  try {
    const { ino, mtimeNs, size } = await stat(path, { bigint: true })
    return `${ino}:${mtimeNs}:${size}`
  } catch (error) { if (object(error) && error.code === 'ENOENT') return undefined; throw error }
}

export class RoleStore {
  private readonly path: string
  private readonly legacyPath: string
  private cached?: { key: string; snapshot: Snapshot }
  private pending: Promise<unknown> = Promise.resolve()
  private closed = false

  constructor(home: string) { this.path = join(home, FILE); this.legacyPath = join(home, LEGACY_FILE) }

  async read(fresh = false): Promise<Snapshot> {
    if (this.closed) throw new Error('RoleStore is disposed')
    return structuredClone(await this.load(fresh))
  }

  async role(id: string): Promise<Role | undefined> {
    if (this.closed) throw new Error('RoleStore is disposed')
    const snapshot = await this.load()
    const role = snapshot.config.roles.find(item => item.id === id)
    return role === undefined ? undefined : { ...role, skills: [...role.skills], routes: role.routes.map(route => ({ ...route })) }
  }

  private async load(fresh = false): Promise<Snapshot> {
    const saved = await fileVersion(this.path)
    const legacy = saved ? undefined : await fileVersion(this.legacyPath)
    const source = saved ? 'saved' : legacy ? 'imported' : 'defaults'
    const key = `${source}:${saved ?? legacy ?? ''}`
    if (!fresh && this.cached?.key === key) return this.cached.snapshot
    let config: ConfigDocument
    if (saved) config = parseDocument(JSON.parse(await readFile(this.path, 'utf8')))
    else if (legacy) config = parseLegacy(JSON.parse(await readFile(this.legacyPath, 'utf8')))
    else config = { version: 2, roles: defaults }
    const snapshot: Snapshot = { config, revision: revision(config, source), source }
    this.cached = { key, snapshot }
    return snapshot
  }

  async save(document: unknown, expectedRevision: string, validate?: (next: ConfigDocument, current: ConfigDocument) => Promise<void>): Promise<Snapshot> {
    if (this.closed) throw new Error('RoleStore is disposed')
    const next = parseDocument(document)
    const operation = this.pending.then(async () => {
      if (validate) {
        const current = await this.load()
        if (current.revision !== expectedRevision) throw new ConflictError()
        await validate(structuredClone(next), structuredClone(current.config))
      }
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
      return withFileLock(this.path, async () => {
        if ((await this.load(true)).revision !== expectedRevision) throw new ConflictError()
        await writeFileAtomic(this.path, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 })
        const saved: Snapshot = { config: next, revision: revision(next, 'saved'), source: 'saved' }
        this.cached = undefined
        return structuredClone(saved)
      })
    })
    this.pending = operation.catch(() => undefined)
    return operation
  }

  async dispose(): Promise<void> { this.closed = true; await this.pending }
}
