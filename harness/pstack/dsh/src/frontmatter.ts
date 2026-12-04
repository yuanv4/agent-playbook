import { parse } from 'yaml'

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export interface SkillFrontmatter {
  name: string
  description: string
  whenToUse?: string
  modelInvocable: boolean
  userInvocable: boolean
}

export interface ParsedSkill {
  frontmatter: SkillFrontmatter
  content: string
}

function invocationBoolean(value: unknown): boolean | undefined | null {
  if (value === undefined || typeof value === 'boolean') return value
  if (value === 1 || value === '1') return true
  if (value === 0 || value === '0') return false
  if (typeof value === 'string') {
    switch (value.toLowerCase()) {
      case 'true': case 'yes': case 'on': return true
      case 'false': case 'no': case 'off': return false
    }
  }
  return null
}

export function parseSkillMarkdown(text: string, fallbackName: string): ParsedSkill | undefined {
  text = text.replace(/\r\n/g, '\n')
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text)
  if (!match) return undefined
  let value: unknown
  try {
    value = parse(match[1]!, { maxAliasCount: 20 })
  } catch {
    return undefined
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const fields = value as Record<string, unknown>
  const rawName = fields.name === undefined ? fallbackName : fields.name
  const name = rawName === 'Poteto Mode' ? 'poteto-mode' : rawName
  const description = fields.description
  const whenToUse = fields.whenToUse
  const disableModel = invocationBoolean(fields['disable-model-invocation'])
  const userInvocable = invocationBoolean(fields['user-invocable'])
  if (typeof name !== 'string' || !NAME_RE.test(name)
    || typeof description !== 'string' || description.trim().length === 0
    || (whenToUse !== undefined && typeof whenToUse !== 'string')
    || disableModel === null
    || userInvocable === null) return undefined
  return {
    frontmatter: {
      name,
      description,
      ...whenToUse === undefined ? {} : { whenToUse },
      modelInvocable: disableModel !== true,
      userInvocable: userInvocable ?? true,
    },
    content: text.slice(match[0].length).trimStart(),
  }
}
