/** Same-origin Settings snapshot/save. Overlay file is `$DSH_HOME/pstack-dsh.json`. */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { CatalogHost } from './catalog.ts'
import { SETTINGS_SNAPSHOT_PATH } from './ids.ts'
import { json, readJson, registerOwnerRoute } from './http-trust.ts'
import { loadSettingsSnapshot, saveSettings } from './settings-api.ts'

async function handleSnapshot(host: CatalogHost, res: ServerResponse): Promise<void> {
  try {
    json(res, 200, await loadSettingsSnapshot(host))
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'failed to load settings'
    json(res, 500, { error: message })
  }
}

async function handleSave(host: CatalogHost, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'PUT' && req.method !== 'POST') {
    json(res, 405, { error: 'method not allowed' })
    return
  }
  try {
    const body = await readJson(req)
    const saved = await saveSettings(host, body)
    json(res, 200, saved)
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'save failed'
    const errors = error instanceof Error && 'errors' in error && Array.isArray(error.errors)
      ? error.errors as string[]
      : undefined
    json(res, 400, { error: message, ...errors === undefined ? {} : { errors } })
  }
}

export function registerPstackSettingsRoutes(ctx: Context, host: CatalogHost): void {
  registerOwnerRoute(ctx, SETTINGS_SNAPSHOT_PATH, (req, res) =>
    req.method === 'GET' ? handleSnapshot(host, res) : handleSave(host, req, res))
}
