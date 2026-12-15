import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-subagent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { snapshotJsonValue, type JsonValue } from '@deepseek-ai/dsh-util-values'
import { apply as registerEditor, inject as editorServices } from '../src/adapters/dsh.js'
import { createWorkflowSkillProvider } from '../src/adapters/dsh-skills.mjs'
import { Catalog } from './catalog.ts'
import { resolveDshHome } from './home.ts'
import { PLUGIN_ID } from './model.ts'
import { Config, type Config as PluginConfig } from './plugin-config.ts'
import { registerSettings } from './settings.ts'
import { RoleStore } from './store.ts'
import { interruptTool, listTool, spawnTool, type ToolHost } from './tools.ts'
import { workflowPrompt } from './workflows.ts'

export const name = PLUGIN_ID
export const inject = ['tools', 'skills']
export { Config }

interface WorkingDirectory {
  host(session: Agent['session']): { id: string; cwd: string } | undefined
  ensure(agent: Agent, signal: AbortSignal): Promise<string>
}

export function apply(ctx: Context, config: PluginConfig = {}): void {
  const store = new RoleStore(resolveDshHome())
  const catalog = new Catalog(() => ctx.get('llm'))
  const host: ToolHost = {
    ...config, store, catalog,
    get subagents() { return ctx.get('subagents') },
    async workflows(role, agent, signal) {
      const directory = ctx.get('workingDirectory') as WorkingDirectory | undefined
      const remote = directory?.host(agent.session)
      const cwd = remote ? remote.cwd : await directory?.ensure(agent, signal)
      return workflowPrompt(ctx.skills, role, { cwd, host: remote?.id, signal, scope: agent })
    },
  }
  ctx.on('llm/adapters-updated', () => catalog.invalidate())
  ctx.on('llm/models-updated', () => catalog.invalidate())
  ctx.effect(() => () => { catalog.dispose(); return store.dispose() })
  for (const tool of [listTool(host), spawnTool(host), interruptTool(host)]) {
    ctx.tools.register(defineTool({
      name: tool.name, description: tool.description, parameters: tool.parameters,
      output: {
        schema: { type: 'json' as const },
        render: (_args: unknown, value: JsonValue) => [{ type: 'text' as const, text: JSON.stringify(value) }],
      },
      async execute(args: Record<string, unknown>, exec: { agent?: Agent; signal?: AbortSignal }) {
        const result = snapshotJsonValue(await tool.execute(args, exec))
        if (result === undefined) throw new TypeError(`Invalid output from ${tool.name}`)
        return result as JsonValue
      },
    }))
  }
  ctx.inject(['webServer', 'connection'], web => registerSettings(web, store, catalog))
  ctx.skills.registerProvider(createWorkflowSkillProvider)
  ctx.inject(editorServices, editor => {
    try {
      registerEditor(editor)
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'ToolCompositionError' || !error.message.includes('"ue427_search"')) throw error
      editor.logger.warn('Standalone UE4.27 tools are active. Disable the standalone bundle and reload to use the integrated tools.')
    }
  })
}
