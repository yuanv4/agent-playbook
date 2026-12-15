export const PLUGIN_ID = 'dsh-playbook'
export const SETTINGS = '/plugins/agent-router/settings'
export const OPTIONS = '/plugins/agent-router/options'

export interface Route {
  provider: string
  model: string
  reasoningEffort?: string
}

export interface Role {
  id: string
  name: string
  description: string
  instructions: string
  skills: string[]
  routes: Route[]
}

export interface ConfigDocument {
  version: 2
  roles: Role[]
}

export function newSkillBindings(next: ConfigDocument, previous?: ConfigDocument) {
  const saved = new Map(previous?.roles.map(role => [role.id, role.skills]))
  return next.roles.flatMap((role, index) => role.skills
    .filter(name => !saved.get(role.id)?.includes(name))
    .map(name => ({ index, name })))
}

export interface Snapshot {
  config: ConfigDocument
  revision: string
  source: 'saved' | 'imported' | 'defaults'
}

export interface Model {
  provider: string
  providerName: string
  model: string
  modelName: string
  efforts: { id: string; name: string; description?: string }[]
  defaultEffort?: string
}

export interface Options {
  models: Model[]
  skills: { name: string; description: string; modelInvocable: boolean }[]
  warnings: string[]
}

export const LIMITS = { roles: 128, routes: 16, skills: 16, name: 80, description: 500, instructions: 8000 } as const
export const ROLE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/
export const SKILL_NAME = /^(?=.{1,128}$)[a-z0-9]+(?:-[a-z0-9]+)*$/
