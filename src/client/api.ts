import { OPTIONS, SETTINGS } from '../model.ts'
import type { ConfigDocument, Model, Options, Role, Route, Snapshot } from '../model.ts'

export class RequestError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null }
function strings(value: unknown): value is string[] { return Array.isArray(value) && value.every(item => typeof item === 'string') }
function route(value: unknown): value is Route {
  return record(value) && typeof value.provider === 'string' && typeof value.model === 'string' && (value.reasoningEffort === undefined || typeof value.reasoningEffort === 'string')
}
function role(value: unknown): value is Role {
  return record(value) && typeof value.id === 'string' && typeof value.name === 'string' && typeof value.description === 'string' && typeof value.instructions === 'string' && strings(value.skills) && Array.isArray(value.routes) && value.routes.every(route)
}
function snapshot(value: unknown): value is Snapshot {
  return record(value) && typeof value.revision === 'string' && (value.source === 'saved' || value.source === 'imported' || value.source === 'defaults') && record(value.config) && value.config.version === 2 && Array.isArray(value.config.roles) && value.config.roles.every(role)
}
function model(value: unknown): value is Model {
  return record(value) && typeof value.provider === 'string' && typeof value.providerName === 'string' && typeof value.model === 'string' && typeof value.modelName === 'string' && (value.defaultEffort === undefined || typeof value.defaultEffort === 'string') && Array.isArray(value.efforts) && value.efforts.every(item => record(item) && typeof item.id === 'string' && typeof item.name === 'string' && (item.description === undefined || typeof item.description === 'string'))
}
function options(value: unknown): value is Options {
  return record(value) && Array.isArray(value.models) && value.models.every(model) && strings(value.warnings) && Array.isArray(value.skills) && value.skills.every(item => record(item) && typeof item.name === 'string' && typeof item.description === 'string' && typeof item.modelInvocable === 'boolean')
}

async function request<T>(path: string, parse: (value: unknown) => value is T, signal: AbortSignal, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'PUT',
    signal,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { accept: 'application/json', ...body === undefined ? {} : { 'content-type': 'application/json' } },
    ...body === undefined ? {} : { body: JSON.stringify(body) },
  })
  const value: unknown = await response.json().catch(() => undefined)
  if (!response.ok) throw new RequestError(record(value) && typeof value.error === 'string' ? value.error : `HTTP ${response.status}`, response.status)
  if (!parse(value)) throw new RequestError('Invalid server response', response.status)
  return value
}

export function loadSettings(signal: AbortSignal): Promise<Snapshot> { return request(SETTINGS, snapshot, signal) }
export function loadOptions(signal: AbortSignal): Promise<Options> { return request(OPTIONS, options, signal) }
export function saveSettings(config: ConfigDocument, revision: string, signal: AbortSignal): Promise<Snapshot> {
  return request(SETTINGS, snapshot, signal, { config, revision })
}
