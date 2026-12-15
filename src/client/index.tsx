import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { PLUGIN_ID } from '../model.ts'
import { RoleSettings } from './RoleSettings.tsx'
import { en, zh } from './locales.ts'
import type { SettingsKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'settings.agent-router': SettingsKey
  }
}

export const name = `${PLUGIN_ID}-client`
export const inject = ['slots', 'locale']

export function apply(ctx: Context): void {
  const namespace = 'settings.agent-router'
  ctx.effect(() => ctx.locale.register(namespace, { en, zh }), 'agent-router: editor copy')
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config',
    key: PLUGIN_ID,
    locale: namespace,
  }, RoleSettings))
}
