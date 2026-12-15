import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-skill'
import { apply as registerEditor, inject as editorServices } from '../src/adapters/dsh.js'
import { createWorkflowSkillProvider } from '../src/adapters/dsh-skills.mjs'

export const name = 'dsh-playbook'
export const inject = ['tools', 'skills']

export function apply(ctx: Context): void {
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
