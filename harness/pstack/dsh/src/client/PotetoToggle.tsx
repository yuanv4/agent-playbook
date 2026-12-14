/**
 * Model-options row: poteto workflow on/off for the current session.
 *
 * Copied from the Agent Teams row (`dsh-client-ui-agent-team` TeamModeToggle) so
 * the two switches read the same in the model menu.
 */

import { useEffect, useEffectEvent, useState } from 'react'
import { Button, IconInfoOutlineRegular, Switch, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'

export interface PotetoToggleInjected {
  readonly readMode: (signal: AbortSignal) => Promise<boolean>
  readonly selectMode: (enabled: boolean) => Promise<boolean>
}

type PotetoToggleProps = PropsRuntime<'conversation.input.model.options'> & PropsLocale<'settings.pstack'> & PotetoToggleInjected

const ROW_CSS = `
.pstack-poteto-row {
  border-radius: var(--dsw-radius-md);
  min-height: 34px;
  color: var(--dsw-alias-label-primary);
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  padding: 0 8px;
  font-size: 13px;
  line-height: 20px;
  display: flex;
  position: relative;
}
.pstack-poteto-label { align-items: center; gap: 4px; min-width: 0; display: inline-flex; }
.pstack-poteto-info { z-index: 1; width: 24px; height: 24px; color: var(--dsw-alias-label-caption); flex: none; padding: 0; position: relative; }
.pstack-poteto-row .pstack-poteto-switch { position: static; }
.pstack-poteto-row .pstack-poteto-switch:after { content: ""; border-radius: var(--dsw-radius-md); position: absolute; inset: 0; }
.pstack-poteto-row:has(.pstack-poteto-switch:focus-visible) { background: var(--dsw-alias-interactive-bg-hover); }
@media (hover: hover) {
  .pstack-poteto-row:has(.pstack-poteto-switch:not(:disabled)):hover { background: var(--dsw-alias-interactive-bg-hover); }
}
`

export function PotetoToggle(props: PotetoToggleProps) {
  const addressedChild = props.useSession(snapshot => snapshot.subagent !== null)
  const listedChild = props.useSessions(state => state.byId[props.sessionId]?.origin === 'subagent')
  if (addressedChild || listedChild) return null
  return <RootPotetoToggle key={props.sessionId} {...props} />
}

function RootPotetoToggle({ locked, reportFailure, readMode, selectMode, t }: PotetoToggleProps) {
  const [enabled, setEnabled] = useState<boolean | undefined>(undefined)
  const [pending, setPending] = useState(false)
  const reportReadFailure = useEffectEvent((error: unknown) => {
    if (error instanceof Error && 'status' in error && (error.status === 401 || error.status === 403)) return
    reportFailure(error instanceof Error ? error.message : t('requestFailed'))
  })

  useEffect(() => {
    const request = new AbortController()
    setEnabled(undefined)
    readMode(request.signal).then(
      value => { if (!request.signal.aborted) setEnabled(value) },
      error => { if (!request.signal.aborted) reportReadFailure(error) },
    )
    return () => request.abort()
  }, [readMode])

  if (enabled === undefined) return null

  const select = async (next: boolean): Promise<void> => {
    setPending(true)
    try {
      setEnabled(await selectMode(next))
    } catch (error: unknown) {
      reportFailure(error instanceof Error ? error.message : t('requestFailed'))
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="pstack-poteto-row">
      <style>{ROW_CSS}</style>
      <span className="pstack-poteto-label">
        <span>{t('switchLabel')}</span>
        <Tooltip label={t('switchDescription')} side="top" delayMs={300} maxWidth={300} portal openOnClick>
          <Button role="menuitem" variant="ghost" size="sm" className="pstack-poteto-info" aria-label={t('switchInfoLabel')}>
            <IconInfoOutlineRegular size={11} aria-hidden="true" />
          </Button>
        </Tooltip>
      </span>
      <Switch
        className="pstack-poteto-switch"
        checked={enabled}
        disabled={locked || pending}
        label={t('switchLabel')}
        onChange={select}
      />
    </div>
  )
}
