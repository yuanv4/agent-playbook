import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Options } from './model.ts'
import { SETTINGS, OPTIONS, newSkillBindings } from './model.ts'
import { ConflictError, type RoleStore } from './store.ts'
import type { Catalog } from './catalog.ts'
import { skillOptions, type Registry } from './workflows.ts'
import { json, readJson, registerOwnerRoute } from './http-trust.ts'

export async function options(catalog: Catalog, registry?: Registry): Promise<Options> {
  const [models, skills] = await Promise.allSettled([catalog.options(), skillOptions(registry)])
  const warnings = [models, skills].flatMap(r => r.status === 'rejected' ? [String(r.reason)] : [])
  return {
    models: models.status === 'fulfilled' ? models.value.models : [],
    skills: skills.status === 'fulfilled' ? skills.value : [],
    warnings: models.status === 'fulfilled' ? [...models.value.warnings, ...warnings] : warnings,
  }
}

export function registerSettings(ctx: Context, store: RoleStore, catalog: Catalog): void {
  registerOwnerRoute(ctx, OPTIONS, async (req, res) => {
    if (req.method !== 'GET') return json(res, 405, { error: 'GET required' })
    catalog.invalidate()
    json(res, 200, await options(catalog, ctx.get('skills')))
  })
  registerOwnerRoute(ctx, SETTINGS, (req, res) => settingsRequest(store, catalog, req, res, ctx.get('skills')))
}

export async function settingsRequest(store: RoleStore, catalog: Catalog, req: IncomingMessage, res: ServerResponse, registry?: Registry) {
  try {
    if (req.method === 'GET') return json(res, 200, await store.read(true))
    if (req.method !== 'PUT') return json(res, 405, { error: 'GET or PUT required' })
    const body = await readJson(req)
    if (!body || typeof body !== 'object' || !('revision' in body) || typeof body.revision !== 'string' || !('config' in body)) {
      throw new TypeError('Expected config and revision')
    }
    const saved = await store.save(body.config, body.revision, async (next, current) => {
      await catalog.validateChanges(next, current)
      const added = newSkillBindings(next, current)
      if (!added.length || !registry) return
      const manual = new Set((await registry.list()).filter(skill => !skill.invocation.modelInvocable).map(skill => skill.name))
      for (const { name } of added) {
        if (manual.has(name)) throw new TypeError(`/${name} is a manual command and cannot be assigned to a role`)
      }
    })
    json(res, 200, saved)
  } catch (error) {
    const status = error instanceof ConflictError ? 409 : req.method === 'GET' ? 500 : 400
    json(res, status, { error: error instanceof Error ? error.message : 'Settings unavailable' })
  }
}
