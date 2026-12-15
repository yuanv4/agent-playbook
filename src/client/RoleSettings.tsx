import { useEffect, useRef, useState } from 'react'
import type { PluginConfigViewProps } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { LIMITS, SKILL_NAME } from '../model.ts'
import type { ConfigDocument, Options, Role, Snapshot } from '../model.ts'
import { loadOptions, loadSettings, RequestError, saveSettings } from './api.ts'
import { draftNotice, filterSkills, newRole, reloadDraft, routeSelection, validateDraft, type Feedback } from './draft.ts'
import type { SettingsKey } from './locales.ts'
import { styles } from './styles.ts'

type Props = PluginConfigViewProps & PropsLocale<'settings.agent-router'>
type Confirmation = 'delete' | 'undo' | 'sync' | null
type Translator = Props['t']

function message(error: unknown, t: Translator): string {
  return error instanceof RequestError && error.message === 'Invalid server response' ? t('invalidResponse') : error instanceof Error ? error.message : t('requestFailed')
}

export function RoleSettings({ t }: Props) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [draft, setDraft] = useState<ConfigDocument | null>(null)
  const [options, setOptions] = useState<Options | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(true)
  const [pending, setPending] = useState<'save' | 'reload' | null>(null)
  const busy = pending !== null
  const [initialError, setInitialError] = useState<string | null>(null)
  const [optionsError, setOptionsError] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const [conflict, setConflict] = useState(false)
  const [confirmation, setConfirmation] = useState<Confirmation>(null)
  const [selected, setSelected] = useState(0)
  const [query, setQuery] = useState('')
  const [mobileEditor, setMobileEditor] = useState(false)
  const [showValidation, setShowValidation] = useState(false)
  const formRef = useRef<HTMLDivElement>(null)
  const newButton = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLElement | null>(null)
  const [editSession, setEditSession] = useState(0)
  function ask(action: Exclude<Confirmation, null>) {
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setConfirmation(action)
  }
  function cancel() {
    setConfirmation(null)
    requestAnimationFrame(() => trigger.current?.focus())
  }
  const controllers = useRef(new Set<AbortController>())
  const mounted = useRef(true)
  const focusName = useRef(false)
  const [loadAttempt, setLoadAttempt] = useState(0)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; for (const controller of controllers.current) controller.abort(); controllers.current.clear() }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    controllers.current.add(controller)
    setLoading(true)
    setInitialError(null)
    void loadSettings(controller.signal).then(value => {
      if (controller.signal.aborted) return
      setSnapshot(value); setDraft(value.config)
    }).catch(error => { if (!controller.signal.aborted) setInitialError(message(error, t)) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); controllers.current.delete(controller) })
    return () => controller.abort()
  }, [loadAttempt])

  useEffect(() => {
    const controller = new AbortController()
    void refreshOptions(controller)
    return () => controller.abort()
  }, [])

  async function refreshOptions(controller = new AbortController()) {
    controllers.current.add(controller)
    setRefreshing(true); setOptionsError(null)
    try { const value = await loadOptions(controller.signal); if (!controller.signal.aborted && mounted.current) setOptions(value) }
    catch (error) { if (!controller.signal.aborted && mounted.current) setOptionsError(message(error, t)) }
    finally { controllers.current.delete(controller); if (!controller.signal.aborted && mounted.current) setRefreshing(false) }
  }

  const role = draft?.roles[selected]
  const savedRoles = new Map(snapshot?.config.roles.map(item => [item.id, item]))
  const changedRoles = new Set(draft?.roles.filter(item => {
    const saved = savedRoles.get(item.id)
    return saved !== item && JSON.stringify(saved) !== JSON.stringify(item)
  }))
  const dirty = !!draft && (changedRoles.size > 0 || draft.roles.length !== savedRoles.size || draft.roles.some((item, i) => item.id !== snapshot?.config.roles[i]?.id))
  const issues = draft ? validateDraft(draft, options?.skills, snapshot?.config) : []
  const visibleRoles = draft?.roles.map((item, index) => ({ item, index })).filter(({ item }) => `${item.name} ${item.id} ${item.description}`.toLowerCase().includes(query.toLowerCase())) ?? []

  useEffect(() => {
    if (focusName.current && role) { focusName.current = false; formRef.current?.querySelector<HTMLInputElement>('[data-field=name]')?.focus() }
  }, [selected, role, mobileEditor])

  function updateRole(value: Role) {
    setDraft(current => current ? { ...current, roles: current.roles.map((item, index) => index === selected ? value : item) } : current)
    setFeedback(null)
  }

  function addRole(source?: Role) {
    if (!draft || draft.roles.length >= LIMITS.roles) return
    const value = newRole(draft.roles, source)
    setDraft({ ...draft, roles: [value, ...draft.roles] })
    setEditSession(value => value + 1)
    setSelected(0); setQuery(''); setMobileEditor(true); setFeedback(null); setShowValidation(false); focusName.current = true
  }

  async function save() {
    if (!draft || !snapshot || busy || conflict) return
    setShowValidation(true)
    const issue = issues.find(item => item.role === selected) ?? issues[0]
    if (issue) {
      setSelected(issue.role); setMobileEditor(true); setFeedback({ kind: 'error', message: t('validation') })
      requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>(`[data-field=${issue.field}]`)?.focus())
      return
    }
    const controller = new AbortController()
    controllers.current.add(controller)
    setPending('save'); setFeedback(null)
    try {
      const value = await saveSettings(draft, snapshot.revision, controller.signal)
      if (!mounted.current || controller.signal.aborted) return
      setSnapshot(value); setDraft(value.config); setConflict(false); setFeedback({ kind: 'success', message: t('saved') })
    } catch (error) {
      if (!mounted.current || controller.signal.aborted) return
      if (error instanceof RequestError && error.status === 409) setConflict(true)
      else setFeedback({ kind: 'error', message: message(error, t) })
    } finally { controllers.current.delete(controller); if (mounted.current && !controller.signal.aborted) setPending(null) }
  }

  async function confirm() {
    const action = confirmation
    setConfirmation(null)
    if (action === 'delete' && draft) {
      setEditSession(value => value + 1)
      const roles = draft.roles.filter((_, index) => index !== selected)
      const next = Math.min(selected, Math.max(0, roles.length - 1))
      if (!roles.length) setMobileEditor(false)
      setDraft({ ...draft, roles }); setSelected(next); setFeedback(null)
      requestAnimationFrame(() => roles.length ? formRef.current?.querySelector<HTMLElement>('[data-editor-heading]')?.focus() : newButton.current?.focus())
    } else if ((action === 'undo' || action === 'sync') && draft) {
      const controller = new AbortController()
      controllers.current.add(controller); setPending('reload'); setFeedback(null)
      try {
        const next = await reloadDraft(action, draft, () => loadSettings(controller.signal))
        if (!mounted.current || controller.signal.aborted) return
        setSnapshot(next.snapshot); setDraft(next.draft); setConflict(false)
        if (action === 'undo') {
          setEditSession(value => value + 1)
          setMobileEditor(false); setQuery(''); setSelected(0); setShowValidation(false)
          requestAnimationFrame(() => newButton.current?.focus())
        } else setFeedback({ kind: 'warn', message: t('synced') })
      } catch (error) { if (mounted.current && !controller.signal.aborted) setFeedback({ kind: 'error', message: message(error, t) }) }
      finally { controllers.current.delete(controller); if (mounted.current && !controller.signal.aborted) setPending(null) }
    }
  }

  const notice = draftNotice(feedback, conflict ? t('conflict') : undefined)
  const status = pending === 'reload' ? 'loading' : busy ? 'saving' : conflict ? 'outdated' : dirty ? 'dirty' : snapshot?.source === 'imported' ? 'pendingImport' : 'clean'
  const confirmationKeys: Record<Exclude<Confirmation, null>, [SettingsKey, SettingsKey, SettingsKey]> = { delete: ['deleteTitle', 'deleteHint', 'confirmDelete'], undo: ['undoTitle', 'undoHint', 'confirmUndo'], sync: ['syncTitle', 'syncHint', 'confirmSync'] }
  return <div className="ar" data-mobile-editor={mobileEditor} ref={formRef}>
    <style>{styles}</style>
    <div className="ar-heading"><div><h2>{t('title')}</h2><p>{t('intro')}</p></div>
      <button type="button" className="ar-btn ar-btn-quiet" onClick={() => void refreshOptions()} disabled={refreshing}>{t(refreshing ? 'refreshing' : 'refresh')}</button></div>
    {optionsError && <div className="ar-banner ar-banner-error" role="alert">{optionsError}</div>}
    {options?.warnings.map((warning, index) => <div className="ar-banner ar-banner-warn" key={index}>{warning}</div>)}
    {snapshot?.source === 'imported' && !dirty && <div className="ar-banner ar-banner-warn">{t('imported')}</div>}
    {loading ? <div className="ar-empty" role="status">{t('loading')}</div> : initialError ? <div className="ar-empty"><p role="alert">{initialError}</p><button type="button" className="ar-btn" onClick={() => setLoadAttempt(value => value + 1)}>{t('retry')}</button></div> : draft && <fieldset className="ar-fieldset" disabled={busy || confirmation !== null}>
      <div className="ar-layout">
        <aside className="ar-sidebar" aria-label={t('title')}>
          <div className="ar-sidebar-tools"><input className="ar-input" type="search" placeholder={t('searchRoles')} aria-label={t('searchRoles')} value={query} onChange={event => setQuery(event.target.value)} />
            <button ref={newButton} type="button" className="ar-btn" onClick={() => addRole()} disabled={draft.roles.length >= LIMITS.roles}>+ {t('newRole')}</button>
            <span className="ar-help">{t('roleCount', { count: draft.roles.length })}</span></div>
          <nav className="ar-list" aria-label={t('title')}>{visibleRoles.map(({ item, index }) => {
            const changed = changedRoles.has(item)
            return <button key={index} type="button" className="ar-role" aria-current={index === selected ? 'true' : undefined} onClick={() => { setSelected(index); setMobileEditor(true); setConfirmation(null) }}>
              <span className="ar-role-line"><span className="ar-role-name">{item.name || t('untitled')}</span>{changed && <span className="ar-dot ar-dot-dirty" role="img" aria-label={t('dirty')} />}</span>
              <code className="ar-role-meta ar-code" title={item.id}>{item.id}</code><span className="ar-role-meta">{item.routes.length ? t('modelCount', { count: item.routes.length }) : t('inherit')}</span>
            </button>
          })}{visibleRoles.length === 0 && <p className="ar-empty">{t(draft.roles.length ? 'noMatch' : 'empty')}</p>}</nav>
        </aside>
        <div className="ar-editor">
          <button type="button" className="ar-btn ar-btn-quiet ar-back" onClick={() => setMobileEditor(false)}>← {t('back')}</button>
          {role ? <>
            <div className="ar-editor-head"><div className="ar-editor-title" tabIndex={-1} data-editor-heading><h2>{role.name || t('untitled')}</h2><code className="ar-code">{role.id}</code></div>
              <div className="ar-actions"><button type="button" className="ar-btn ar-btn-quiet" disabled={draft.roles.length >= LIMITS.roles} onClick={() => addRole(role)}>{t('duplicate')}</button><button type="button" className="ar-btn ar-btn-quiet ar-btn-danger" onClick={() => ask('delete')}>{t('delete')}</button></div></div>
            <section className="ar-section" aria-labelledby="ar-details"><div className="ar-section-head"><h3 id="ar-details">{t('identity')}</h3></div><div className="ar-fields">
              <label className="ar-field"><span className="ar-label">{t('name')}</span><input data-field="name" className="ar-input" maxLength={LIMITS.name} value={role.name} placeholder={t('namePlaceholder')} onBlur={() => setShowValidation(true)} onChange={event => updateRole({ ...role, name: event.target.value })} aria-invalid={showValidation && issues.some(issue => issue.role === selected && issue.field === 'name')} />{showValidation && issues.filter(issue => issue.role === selected && issue.field === 'name').map(issue => <span className="ar-error" key={issue.key}>{t(issue.key)}</span>)}</label>
              <label className="ar-field"><span className="ar-label">{t('id')}</span><input data-field="id" className="ar-input ar-code" maxLength={64} spellCheck={false} value={role.id} onBlur={() => setShowValidation(true)} onChange={event => updateRole({ ...role, id: event.target.value })} aria-invalid={showValidation && issues.some(issue => issue.role === selected && issue.field === 'id')} /><span className="ar-help">{t('idHint')}</span>{showValidation && issues.filter(issue => issue.role === selected && issue.field === 'id').map(issue => <span className="ar-error" key={issue.key}>{t(issue.key)}</span>)}</label>
              <label className="ar-field ar-field-wide"><span className="ar-label">{t('description')}</span><textarea className="ar-input" rows={2} maxLength={LIMITS.description} value={role.description} placeholder={t('descriptionPlaceholder')} onChange={event => updateRole({ ...role, description: event.target.value })} /></label>
              <label className="ar-field ar-field-wide"><span className="ar-label">{t('instructions')}</span><textarea className="ar-input ar-instructions" rows={6} maxLength={LIMITS.instructions} value={role.instructions} placeholder={t('instructionsPlaceholder')} onChange={event => updateRole({ ...role, instructions: event.target.value })} /></label>
            </div></section>
            <Models failed={!!optionsError} role={role} options={options} update={updateRole} t={t} />
            <Skills key={`${editSession}-${selected}`} errors={showValidation ? issues.filter(issue => issue.role === selected && issue.field === 'skills').map(issue => t(issue.key)) : []} failed={!!optionsError} role={role} options={options} update={updateRole} t={t} />
          </> : <div className="ar-empty"><h3>{t('empty')}</h3><p>{t('emptyHint')}</p><button type="button" className="ar-btn ar-btn-primary" onClick={() => addRole()}>+ {t('newRole')}</button></div>}
        </div>
      </div>
    </fieldset>}
    {draft && <div className="ar-sticky">
    {notice && <div className={`ar-banner ar-banner-${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
      {notice.message}
      {conflict && <div><button type="button" className="ar-btn" disabled={busy || confirmation !== null} onClick={() => ask('sync')}>{t('syncDraft')}</button></div>}
    </div>}
    {confirmation && <div className="ar-confirm" role="alertdialog" onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); cancel() } }} aria-labelledby="ar-confirm-title" aria-describedby="ar-confirm-description">
      <h3 id="ar-confirm-title">{t(confirmationKeys[confirmation][0])}</h3><p id="ar-confirm-description">{t(confirmationKeys[confirmation][1])}</p>
      <div className="ar-confirm-actions"><button autoFocus type="button" className="ar-btn" onClick={cancel}>{t('cancel')}</button>
        <button type="button" className="ar-btn ar-btn-danger" onClick={() => void confirm()}>{t(confirmationKeys[confirmation][2])}</button></div></div>}
    <div className="ar-footer">
      <span className="ar-status" role="status" aria-live="polite"><span className={`ar-dot ${status === 'clean' ? 'ar-dot-clean' : ''}`} />{t(status)}</span>
      <div className="ar-footer-actions">
        <button type="button" className="ar-btn ar-btn-quiet" disabled={(!dirty && !conflict) || busy || confirmation !== null} onClick={() => ask('undo')}>{t('undo')}</button>
        <button type="button" className="ar-btn ar-btn-primary" disabled={(!dirty && snapshot?.source !== 'imported') || busy || conflict || confirmation !== null} onClick={() => void save()}>{t(pending === 'save' ? 'saving' : 'save')}</button>
      </div>
    </div>
    </div>}
  </div>
}

type EditorProps = { failed: boolean; role: Role; options: Options | null; update: (role: Role) => void; t: Translator }

function Models({ failed, role, options, update, t }: EditorProps) {
  function move(index: number, delta: number) {
    const routes = [...role.routes]
    const current = routes[index]; const target = routes[index + delta]
    if (!current || !target) return
    routes[index] = target; routes[index + delta] = current; update({ ...role, routes })
  }
  return <section className="ar-section" aria-labelledby="ar-models"><div className="ar-section-head"><h3 id="ar-models">{t('models')}</h3><span className="ar-help">{role.routes.length} / {LIMITS.routes}</span></div>
    {role.routes.length === 0 && <div className="ar-inherit"><strong>{t('inherit')}</strong>{t('inheritHint')}</div>}
    {role.routes.map((route, index) => {
      const { modelIndex, live, missingEffort } = routeSelection(route, options?.models)
      return <div className="ar-route" key={index}><span className="ar-route-index">{index}</span>
        <label className="ar-field"><span className="ar-label">{t('model')}</span><select className="ar-input" aria-label={t('index', { index })} value={modelIndex < 0 ? 'unavailable' : String(modelIndex)} onChange={event => {
          const model = options?.models[Number(event.target.value)]
          if (model) update({ ...role, routes: role.routes.map((item, position) => position === index ? { provider: model.provider, model: model.model } : item) })
        }}>{modelIndex < 0 && <option value="unavailable">{route.provider} / {route.model} · {options ? t('unavailable') : t(failed ? 'optionsFailed' : 'loadingOptions')}</option>}{options?.models.map((model, position) => <option key={position} value={position}>{model.providerName} / {model.modelName}</option>)}</select></label>
        <label className="ar-field"><span className="ar-label">{t('effort')}</span><select className="ar-input" aria-label={`${t('index', { index })} ${t('effort')}`} value={route.reasoningEffort ?? ''} disabled={!live || (live.efforts.length === 0 && !route.reasoningEffort)} onChange={event => update({ ...role, routes: role.routes.map((item, position) => {
          if (position !== index) return item
          return event.target.value ? { ...item, reasoningEffort: event.target.value } : { provider: item.provider, model: item.model }
        }) })}><option value="">{t(live && live.efforts.length === 0 ? 'noEffort' : 'defaultEffort')}</option>{missingEffort && <option value={missingEffort}>{missingEffort}{live && ` · ${t('unavailable')}`}</option>}{live?.efforts.map(effort => <option value={effort.id} key={effort.id}>{effort.name}</option>)}</select></label>
        {options && !live && <p className="ar-route-warning">{t('unavailableHint')}</p>}{live && missingEffort && <p className="ar-route-warning">{t('unavailableEffort')}</p>}
        <div className="ar-route-actions"><button type="button" className="ar-btn ar-btn-quiet" aria-label={`${t('index', { index })} ${t('moveUp')}`} title={t('moveUp')} disabled={index === 0} onClick={() => move(index, -1)}>↑</button><button type="button" className="ar-btn ar-btn-quiet" aria-label={`${t('index', { index })} ${t('moveDown')}`} title={t('moveDown')} disabled={index === role.routes.length - 1} onClick={() => move(index, 1)}>↓</button><button type="button" className="ar-btn ar-btn-quiet" aria-label={`${t('index', { index })} ${t('removeModel')}`} onClick={() => update({ ...role, routes: role.routes.filter((_, position) => position !== index) })}>{t('removeModel')}</button></div>
      </div>
    })}
    <button type="button" className="ar-btn ar-model-add" disabled={!options?.models.length || role.routes.length >= LIMITS.routes} onClick={() => { const first = options?.models[0]; if (first) update({ ...role, routes: [...role.routes, { provider: first.provider, model: first.model }] }) }}>+ {t('addModel')}</button>
    <p className="ar-section-note">{t(!options ? failed ? 'optionsFailed' : 'loadingOptions' : options.models.length ? 'routingHint' : 'noModels')}</p>
  </section>
}

function Skills({ failed, role, options, update, t, errors }: EditorProps & { errors: string[] }) {
  const [search, setSearch] = useState('')
  const [custom, setCustom] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [assignableOnly, setAssignableOnly] = useState(false)
  const slashSearch = search.trimStart().startsWith('/')
  const skills = filterSkills(options?.skills ?? [], search, assignableOnly)
  function add() {
    if (!options) return
    const name = custom.trim()
    const known = options.skills.find(skill => skill.name === name)
    if (!SKILL_NAME.test(name)) return setError(t('invalidSkill'))
    if (role.skills.includes(name)) return setError(t('skillExists'))
    if (known && !known.modelInvocable) return setError(t('manualBlocked'))
    if (role.skills.length >= LIMITS.skills) return setError(t('tooManySkills'))
    update({ ...role, skills: [...role.skills, name] }); setCustom(''); setError(null)
  }
  return <section className="ar-section" aria-labelledby="ar-skills"><div className="ar-section-head"><h3 id="ar-skills">{t('skills')}</h3><span className="ar-help">{t('skillLimit', { count: role.skills.length })}</span></div>
    <p className="ar-section-note">{t('skillHint')}</p><p className="ar-section-note">{t('skillEffect')}</p>
    {errors.map(text => <p className="ar-error" key={text} role="alert">{text}</p>)}
    <div className="ar-skills-selected">{role.skills.map(name => {
      const known = options?.skills.find(skill => skill.name === name)
      return <span className={`ar-chip ${options && !known ? 'ar-chip-unknown' : ''}`} key={name}><span className="ar-chip-text ar-code" title={known?.description}>{name}</span>{options && !known && <span className="ar-badge">{t('unknownSkill')}</span>}{known && !known.modelInvocable && <span className="ar-badge">{t('manualOnly')}</span>}<button type="button" aria-label={`${t('removeSkill')} ${name}`} onClick={() => update({ ...role, skills: role.skills.filter(skill => skill !== name) })}>×</button></span>
    })}</div>
    <div className="ar-section-head">
      <input data-field="skills" className="ar-input" type="search" value={search} placeholder={t('searchSkills')} aria-label={t('searchSkills')} onChange={event => setSearch(event.target.value)} />
      <button type="button" className="ar-btn" aria-pressed={assignableOnly && !slashSearch} onClick={() => {
        if (slashSearch) setSearch('')
        setAssignableOnly(slashSearch || !assignableOnly)
      }}>{t('assignableOnly')}</button>
    </div>
    <div className="ar-skill-list">{!options ? <p className="ar-empty" role="status">{t(failed ? 'optionsFailed' : 'loadingOptions')}</p> : skills.length === 0 ? <p className="ar-empty">{t('noSkills')}</p> : skills.map(skill => {
      const checked = role.skills.includes(skill.name)
      if (!skill.modelInvocable) return <div key={skill.name} className="ar-skill ar-skill-disabled">
        <span className="ar-skill-text"><code className="ar-skill-name ar-code">/{skill.name}</code><span className="ar-skill-desc">{skill.description}</span></span>
        <span className="ar-badge">{t('manualOnly')}</span>
      </div>
      const disabled = !checked && role.skills.length >= LIMITS.skills
      return <label key={skill.name} className={`ar-skill ${disabled ? 'ar-skill-disabled' : ''}`}><input type="checkbox" checked={checked} disabled={disabled} onChange={() => update({ ...role, skills: checked ? role.skills.filter(name => name !== skill.name) : [...role.skills, skill.name] })} /><span className="ar-skill-text"><span className="ar-skill-name ar-code">{skill.name}</span><span className="ar-skill-desc">{skill.description}</span></span></label>
    })}</div>
    <div className="ar-custom-skill"><label className="ar-field"><span className="ar-label">{t('customSkill')}</span><input className="ar-input ar-code" disabled={!options} value={custom} maxLength={128} placeholder={t('customSkillPlaceholder')} aria-invalid={error !== null} aria-describedby={error ? 'ar-skill-error' : undefined} onChange={event => { setCustom(event.target.value); setError(null) }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); add() } }} /></label><button type="button" className="ar-btn" disabled={!options || !custom.trim() || role.skills.length >= LIMITS.skills} onClick={add}>{t('addSkill')}</button></div>
    {error && <p id="ar-skill-error" className="ar-error" role="alert">{error}</p>}
  </section>
}
