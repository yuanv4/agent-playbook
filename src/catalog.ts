import type { ConfigDocument, Model, Options, Route } from './model.ts'

interface Provider { id: string; name: string }
interface Info extends Provider { reasoning?: { efforts: readonly Model['efforts'][number][]; defaultEffort?: string } }
export interface Directory {
  listProviders(): readonly Provider[]
  listModels(provider: string): Promise<readonly Provider[]>
  resolveModelInfo(provider: string, model: string, signal?: AbortSignal): Promise<Info>
}

type Group = { provider: Provider; models: Map<string, Provider> }
const MAX_AGE = 30_000

export class Catalog {
  private readonly source: () => Directory | undefined
  private directory?: Directory
  private expires = 0
  private groups = new Map<string, Promise<Group>>()
  private details = new Map<string, Promise<Model>>()
  private readonly lifetime = new AbortController()

  constructor(source: () => Directory | undefined) { this.source = source }

  invalidate(): void {
    this.expires = 0
    this.groups.clear()
    this.details.clear()
  }

  dispose(): void {
    this.lifetime.abort()
    this.invalidate()
  }

  private current(): Directory {
    this.lifetime.signal.throwIfAborted()
    const source = this.source()
    if (!source) throw new Error('DSH model service unavailable')
    const now = Date.now()
    if (this.directory !== source || now >= this.expires) {
      this.invalidate()
      this.directory = source
      this.expires = now + MAX_AGE
    }
    return source
  }

  private group(source: Directory, id: string, known?: Provider): Promise<Group> {
    const cached = this.groups.get(id)
    if (cached) return cached
    const provider = known ?? source.listProviders().find(p => p.id === id)
    if (!provider) throw new Error(`Unknown provider ${id}`)
    const pending = source.listModels(id).then(rows => ({ provider, models: new Map(rows.map(row => [row.id, row])) }))
    this.groups.set(id, pending)
    pending.catch(() => { if (this.groups.get(id) === pending) this.groups.delete(id) })
    return pending
  }

  private model(provider: string, model: string): Promise<Model> {
    const source = this.current()
    const key = JSON.stringify([provider, model])
    const cached = this.details.get(key)
    if (cached) return cached
    const pending = this.group(source, provider).then(async group => {
      const item = group.models.get(model)
      if (!item) throw new Error(`Unavailable model ${provider}/${model}`)
      const info = await source.resolveModelInfo(provider, model, this.lifetime.signal)
      return {
        provider, providerName: group.provider.name, model, modelName: info.name || item.name,
        efforts: info.reasoning?.efforts.map(({ id, name, description }) => ({ id, name, description })) ?? [],
        defaultEffort: info.reasoning?.defaultEffort,
      }
    })
    this.details.set(key, pending)
    pending.catch(() => { if (this.details.get(key) === pending) this.details.delete(key) })
    return pending
  }

  async validate(route: Route): Promise<void> {
    const model = await this.model(route.provider, route.model)
    if (route.reasoningEffort && !model.efforts.some(e => e.id === route.reasoningEffort)) {
      throw new Error(`Unsupported reasoning effort ${route.reasoningEffort} for ${route.provider}/${route.model}`)
    }
  }

  async validateChanges(next: ConfigDocument, current: ConfigDocument): Promise<void> {
    const existing = new Set(current.roles.flatMap(r => r.routes.map(route => JSON.stringify(route))))
    for (const role of next.roles) {
      for (const route of role.routes) {
        const key = JSON.stringify(route)
        if (existing.has(key)) continue
        await this.validate(route)
        existing.add(key)
      }
    }
  }

  async options(): Promise<Pick<Options, 'models' | 'warnings'>> {
    const source = this.current()
    const warnings: string[] = []
    const groups = await Promise.all(source.listProviders().map(async p => {
      try { return await this.group(source, p.id, p) }
      catch (error) { warnings.push(`${p.name}: ${String(error)}`) }
    }))
    const rows = groups.flatMap(g => g ? Array.from(g.models.keys(), id => [g.provider.id, id] as const) : [])
    const ordered: (Model | undefined)[] = []
    let cursor = 0
    const collect = async () => {
      while (cursor < rows.length) {
        const i = cursor++
        const [provider, model] = rows[i]
        try { ordered[i] = await this.model(provider, model) }
        catch (error) { warnings.push(`${provider}/${model}: ${String(error)}`) }
      }
    }
    await Promise.all(Array.from({ length: Math.min(8, rows.length) }, collect))
    return { models: ordered.filter((row): row is Model => !!row), warnings }
  }
}
