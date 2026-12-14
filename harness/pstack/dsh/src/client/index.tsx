/** Browser half: the pstack role editor lives in the bundle's configuration page. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { PotetoToggle, type PotetoToggleInjected } from './PotetoToggle.tsx'
import { PstackSettings } from './PstackSettings.tsx'
import type { PstackSettingsInjected } from './PstackSettings.tsx'
import { en, zh } from './locales.ts'
import type { PstackSettingsKey } from './locales.ts'
import { PLUGIN_ID } from '../ids.ts'
import { listenForCatalogChanges, readPotetoState, setPotetoState } from './api.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'settings.pstack': PstackSettingsKey
  }
}

export const name = 'dsh-pstack-client'
export const inject = ['slots', 'locale', 'remote']

export function apply(ctx: Context): void {
  const namespace = 'settings.pstack'
  ctx.effect(() => ctx.locale.register(namespace, { zh, en }), 'dsh-pstack: editor copy')
  const subscribeCatalogChanges: PstackSettingsInjected['subscribeCatalogChanges'] = listener =>
    listenForCatalogChanges(ctx, listener)
  // A bundle's own configuration belongs in this slot, keyed by its package
  // name: the Plugins page draws the title, icon, and crumb itself and renders
  // the form between the bundle's description and its component rows.
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config',
    key: PLUGIN_ID,
    locale: namespace,
    inject: (): PstackSettingsInjected => ({ subscribeCatalogChanges }),
  }, PstackSettings))
  const switchSlot = 'conversation.input.model.options'
  ctx.slots.inject(switchSlot, () => ctx.slots.register({
    name: switchSlot,
    id: 'pstack-poteto-switch',
    locale: namespace,
    inject: (sessionId): PotetoToggleInjected => ({
      readMode: signal => readPotetoState(sessionId, signal),
      selectMode: enabled => setPotetoState(sessionId, enabled),
    }),
  }, PotetoToggle))
}
