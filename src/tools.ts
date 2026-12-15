import type { Agent } from '@deepseek-ai/dsh-agent'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { SubagentRuntime } from '@deepseek-ai/dsh-subagent'
import type { ParameterSchemaSpec } from '@deepseek-ai/dsh-tools'
import type { Catalog } from './catalog.ts'
import type { Role } from './model.ts'
import type { RoleStore } from './store.ts'
import type { Config } from './plugin-config.ts'

export interface ToolHost extends Config {
  catalog: Catalog
  store: RoleStore
  subagents?: Pick<SubagentRuntime, 'startActivation' | 'resolveName' | 'interrupt'>
  workflows?(role: Role, agent: Agent, signal: AbortSignal): Promise<string>
}

export interface Tool {
  name: string
  description: string
  parameters: ParameterSchemaSpec
  execute(args: Record<string, unknown>, exec: { agent?: Agent; signal?: AbortSignal }): Promise<unknown>
}

function required(value: unknown, field: string) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${field} is required`)
  return value.trim()
}

export function listTool(host: ToolHost): Tool {
  return {
    name: 'role_list',
    description: 'List the user’s available roles, workflow skills and ordered model choices. Use a listed id when delegating a specific role.',
    parameters: {},
    async execute() {
      const { config } = await host.store.read()
      return config.roles.map(({ id, name, description, skills, routes }) => ({ id, name, description, skills, routes }))
    },
  }
}

async function waitFor<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  const cancelled = Promise.withResolvers<never>()
  const abort = () => cancelled.reject(signal.reason)
  if (signal.aborted) abort()
  else signal.addEventListener('abort', abort, { once: true })
  try { return await Promise.race([cancelled.promise, pending]) }
  finally { signal.removeEventListener('abort', abort) }
}

async function select(catalog: Catalog, role: Role, index: unknown, signal: AbortSignal) {
  if (index !== undefined && (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= role.routes.length)) {
    throw new RangeError(`Invalid route_index for ${role.id} (${role.routes.length} routes)`)
  }
  const errors: string[] = []
  for (let i = index ?? 0; i < role.routes.length; i++) {
    signal.throwIfAborted()
    const route = role.routes[i]
    try {
      await waitFor(catalog.validate(route), signal)
      return { route, i }
    } catch (error) {
      signal.throwIfAborted()
      if (index !== undefined) throw error
      errors.push(String(error))
    }
  }
  if (errors.length) throw new Error(`No available route for ${role.id}. ${errors.join(' / ')}`)
  return undefined
}

export function spawnTool(host: ToolHost): Tool {
  return {
    name: 'role_spawn',
    description: 'Delegate one task to a configured role. Uses the first available model in order or inherits the parent when no routes exist. Does not retry started work. Use role_list for role IDs.',
    parameters: {
      role: { type: 'string', required: true, description: 'Exact configured role id.' },
      description: { type: 'string', required: true, description: 'Short task label.' },
      prompt: { type: 'string', required: true, description: 'Self-contained task, scope and completion criteria.' },
      name: { type: 'string', description: 'Optional unique child name for Agent Teams.' },
      route_index: { type: 'number', description: 'Optional zero-based route index. Pins one model, disabling fallback.' },
      run_in_background: { type: 'boolean', description: 'Default true. Set false to wait for a one-shot result.' },
      ...host.allowedAgentPresets && {
        agent_preset: { type: 'string' as const, enum: host.allowedAgentPresets, description: 'Select an authorized DSH agent preset.' },
      },
    },
    async execute(args, exec) {
      const agent = exec.agent
      const runtime = host.subagents
      if (!agent || !runtime) throw new Error('role_spawn needs a DSH agent and subagent service')
      const signal = exec.signal ?? new AbortController().signal
      signal.throwIfAborted()
      const id = required(args.role, 'role')
      const label = required(args.description, 'description')
      const task = required(args.prompt, 'prompt')
      const name = args.name === undefined ? undefined : required(args.name, 'name')
      const preset = args.agent_preset === undefined ? undefined : required(args.agent_preset, 'agent_preset')
      if (preset && !host.allowedAgentPresets?.includes(preset)) throw new Error('Agent preset is not allowed')
      const agentPreset = preset ?? host.agentPreset
      const role = await host.store.role(id)
      if (!role) throw new Error(`Unknown role "${id}". Use role_list to view configured roles.`)
      const selected = await select(host.catalog, role, args.route_index, signal)
      const route = selected?.route
      const agentOptions = route && {
        provider: route.provider, model: route.model,
        ...route.reasoningEffort && { reasoningEffort: ReasoningEffortId(route.reasoningEffort) },
      }
      let workflow = ''
      if (role.skills.length) {
        if (!host.workflows) throw new Error('Skill registry unavailable')
        workflow = await host.workflows(role, agent, signal)
      }
      const background = args.run_in_background !== false
      signal.throwIfAborted()
      const activation = await runtime.startActivation({
        provider: host.spawnProvider ?? 'spawn', parent: agent, label, signal,
        prompt: [{ type: 'text', text: [`Role: ${role.name} (${role.id})`, role.description, role.instructions, workflow].filter(Boolean).join('\n\n') }, { type: 'text', text: task }],
        delivery: background ? 'parent' : 'caller',
        ...name && { name }, ...agentPreset && { agentPreset }, ...agentOptions && { agentOptions },
      })
      const receipt = {
        subagentId: activation.childId, name: activation.name, role: id, skills: role.skills,
        ...agentPreset && { agentPreset },
        ...selected ? { routeIndex: selected.i, ...agentOptions } : { inherit: true },
      }
      if (background) return { kind: 'activation', ...receipt }
      try {
        const result = await waitFor(activation.result, signal)
        return { kind: 'foreground', ...receipt, output: result.output ?? null, stopReason: result.stopReason }
      } finally {
        await activation.dispose()
      }
    },
  }
}

export function interruptTool(host: ToolHost): Tool {
  return {
    name: 'role_interrupt',
    description: 'Stop one descendant’s current turn using its name or session id.',
    parameters: { agent: { type: 'string', required: true, description: 'Name from list_agents or session id.' } },
    async execute(args, exec) {
      const runtime = host.subagents
      if (!exec.agent || !runtime) throw new Error('Subagent service unavailable')
      const target = await runtime.resolveName(exec.agent, required(args.agent, 'agent'), exec.signal ?? new AbortController().signal)
      await runtime.interrupt(target, { kind: 'ancestor', agent: exec.agent })
      return { interrupted: true, agent: target }
    },
  }
}
