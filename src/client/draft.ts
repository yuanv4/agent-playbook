import { LIMITS, newSkillBindings, ROLE_ID, SKILL_NAME } from '../model.ts'
import type { ConfigDocument, Model, Options, Role, Route, Snapshot } from '../model.ts'

export type Feedback = { kind: 'error' | 'success' | 'warn'; message: string } | null

export function draftNotice(feedback: Feedback, conflict?: string): Feedback {
  if (!conflict) return feedback
  return { kind: 'error', message: feedback ? `${conflict} ${feedback.message}` : conflict }
}

export async function reloadDraft(action: 'undo' | 'sync', draft: ConfigDocument, load: () => Promise<Snapshot>) {
  const snapshot = await load()
  return { snapshot, draft: action === 'undo' ? snapshot.config : draft }
}

export function routeSelection(route: Route, models?: Model[]) {
  const modelIndex = models?.findIndex(model => model.provider === route.provider && model.model === route.model) ?? -1
  const live = models?.[modelIndex]
  const effort = route.reasoningEffort
  const missingEffort = effort && !live?.efforts.some(item => item.id === effort) ? effort : undefined
  return { modelIndex, live, missingEffort }
}

export function filterSkills(skills: Options['skills'], search: string, assignableOnly: boolean) {
  const term = search.trim().toLowerCase()
  const slash = term.startsWith('/')
  const query = slash ? term.slice(1) : term
  return skills.filter(skill => {
    if (slash) return !skill.modelInvocable && skill.name.startsWith(query)
    if (assignableOnly && !skill.modelInvocable) return false
    return skill.name.includes(query) || skill.description.toLowerCase().includes(query)
  }).sort((a, b) => Number(b.modelInvocable) - Number(a.modelInvocable))
}

export type Issue = { role: number; field: 'id' | 'name' | 'skills'; key: 'invalidId' | 'duplicateId' | 'requiredName' | 'invalidSkill' | 'tooManySkills' | 'manualBlocked' }

export function validateDraft(config: ConfigDocument, skills: Options['skills'] = [], previous?: ConfigDocument): Issue[] {
  const issues: Issue[] = []
  const counts = new Map<string, number>()
  for (const { id } of config.roles) counts.set(id, (counts.get(id) ?? 0) + 1)
  const manual = new Set(skills.filter(skill => !skill.modelInvocable).map(skill => skill.name))
  const blocked = new Set(newSkillBindings(config, previous).filter(item => manual.has(item.name)).map(item => item.index))
  config.roles.forEach((role, index) => {
    if (!ROLE_ID.test(role.id)) issues.push({ role: index, field: 'id', key: 'invalidId' })
    else if ((counts.get(role.id) ?? 0) > 1) issues.push({ role: index, field: 'id', key: 'duplicateId' })
    if (!role.name.trim()) issues.push({ role: index, field: 'name', key: 'requiredName' })
    if (role.skills.length > LIMITS.skills) issues.push({ role: index, field: 'skills', key: 'tooManySkills' })
    if (role.skills.some(name => !SKILL_NAME.test(name))) issues.push({ role: index, field: 'skills', key: 'invalidSkill' })
    if (blocked.has(index)) issues.push({ role: index, field: 'skills', key: 'manualBlocked' })
  })
  return issues
}

export function newRole(roles: Role[], source?: Role): Role {
  const stem = source ? `${source.id.slice(0, 52)}-copy` : 'new-role'
  let id = stem
  let suffix = 2
  while (roles.some(role => role.id === id)) id = `${stem}-${suffix++}`
  return source ? { ...source, id, routes: source.routes.map(route => ({ ...route })), skills: [...source.skills] } : { id, name: '', description: '', instructions: '', routes: [], skills: [] }
}
