import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export function defaultAgentsRoot(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..', 'generated', 'agents')
}

function stripFrontmatter(text: string): string {
  if (!text.startsWith('---')) return text
  const end = text.indexOf('\n---', 3)
  if (end < 0) return text
  return text.slice(end + 4).replace(/^\s*\n/, '')
}

export async function loadPersona(agentType: string, agentsRoot = defaultAgentsRoot()): Promise<string> {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(agentType)) throw new Error(`invalid agent_type "${agentType}"`)
  let text: string
  try {
    text = await readFile(join(agentsRoot, `${agentType}.md`), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`unknown agent_type "${agentType}"`)
    throw error
  }
  const body = stripFrontmatter(text).trim()
  if (!body) throw new Error(`empty agent_type profile "${agentType}"`)
  return body
}
