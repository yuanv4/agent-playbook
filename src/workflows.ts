import type { SkillViewOptions, SkillSummary } from '@deepseek-ai/dsh-skill'
import type { Role, Options } from './model.ts'

export interface Registry {
  list(options?: SkillViewOptions): Promise<readonly SkillSummary[]>
}

export async function skillOptions(registry?: Registry): Promise<Options['skills']> {
  const summaries = await registry?.list() ?? []
  return summaries.filter(s => s.invocation.modelInvocable || s.invocation.userInvocable).map(s => ({
    name: s.name, description: s.description, modelInvocable: s.invocation.modelInvocable,
  }))
}

export async function workflowPrompt(registry: Registry, role: Role, lookup: SkillViewOptions): Promise<string> {
  const skills = await registry.list(lookup)
  for (const name of role.skills) {
    const skill = skills.find(item => item.name === name)
    if (!skill?.invocation.modelInvocable) {
      throw new Error(`${role.id}: skill "${name}" is missing or cannot be invoked by a model in this workspace`)
    }
  }
  return `Before acting, load these skills in order with the DSH skill tool: ${role.skills.join(', ')}. Follow their instructions within the assigned scope. If any skill is unavailable, stop and report it. A role grants no additional permissions. Stay within the user’s authorization for edits, external actions, builds, deployments and Editor operations.`
}
