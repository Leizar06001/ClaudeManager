import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, type ClaudeSettings, errorMessage, type RemoteHost } from '../api'
import { currentEffort, EFFORTS, effortLabel, effortModels, isError, MODELS, modelLabel } from '../claudeModels'
import { ErrorText, useAction } from './ui'

/** Each account's model and effort on the host (one ssh for all of them). */
export function useClaudeSettings(host: RemoteHost) {
  return useQuery({
    queryKey: ['claudeSettings', host.id],
    queryFn: () => api.claudeSettingsGet(host.id),
    staleTime: 60_000,
    retry: false,
  })
}

/** "Opus 5.5 · effort très élevé" */
export function describeClaudeSettings(settings: ClaudeSettings | undefined): string {
  if (!settings) return '…'
  if (isError(settings)) return `illisible (${settings.error})`
  const effort = currentEffort(settings)
  return `${modelLabel(settings.model)} · effort ${effort === null ? 'variable selon le modèle' : effortLabel(effort)}`
}

/** A select that also shows a value that isn't in the list (set by hand). */
function Choice({
  value,
  options,
  onChange,
  label,
}: {
  value: string
  options: { value: string; label: string }[]
  onChange: (value: string) => void
  label: string
}) {
  const all = options.some((o) => o.value === value) ? options : [...options, { value, label: value }]
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {all.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  )
}

export function ModelEffortFields({
  model,
  effort,
  onModel,
  onEffort,
}: {
  model: string
  effort: string
  onModel: (model: string) => void
  onEffort: (effort: string) => void
}) {
  return (
    <>
      <Choice label="Modèle" value={model} options={MODELS} onChange={onModel} />
      <Choice label="Effort" value={effort} options={EFFORTS} onChange={onEffort} />
    </>
  )
}

/** The model and effort an account's new sessions start with, and changing them. */
export function ModelPicker({ host, account }: { host: RemoteHost; account: string }) {
  const queryClient = useQueryClient()
  const query = useClaudeSettings(host)
  const current = query.data?.[account]
  const [editing, setEditing] = useState<{ model: string; effort: string } | null>(null)
  const action = useAction()

  function edit() {
    if (!current || isError(current)) setEditing({ model: '', effort: '' })
    else setEditing({ model: current.model ?? '', effort: currentEffort(current) ?? '' })
  }

  async function save() {
    if (!editing) return
    const saved = await action.run('model', () =>
      api.claudeSettingsSet({
        hostId: host.id,
        accounts: [account],
        model: editing.model || null,
        effort: editing.effort || null,
        effortModels: effortModels(editing.model),
      }),
    )
    if (saved) {
      queryClient.setQueryData<Record<string, ClaudeSettings>>(['claudeSettings', host.id], (old) => ({ ...old, ...saved }))
      setEditing(null)
    }
  }

  return (
    <div className="model-line small">
      <span className="muted">Nouvelles sessions :</span>{' '}
      {editing === null ? (
        <>
          {query.isError ? (
            <span className="muted">modèle illisible ({errorMessage(query.error)})</span>
          ) : (
            <strong>{describeClaudeSettings(current)}</strong>
          )}{' '}
          <button type="button" className="link" onClick={edit} disabled={query.isLoading}>
            modifier
          </button>
        </>
      ) : (
        <span className="inline-form">
          <ModelEffortFields
            model={editing.model}
            effort={editing.effort}
            onModel={(model) => setEditing({ ...editing, model })}
            onEffort={(effort) => setEditing({ ...editing, effort })}
          />
          <button type="button" className="primary" onClick={save} disabled={action.busy !== null}>
            Enregistrer
          </button>
          <button type="button" className="ghost" onClick={() => setEditing(null)}>
            Annuler
          </button>
        </span>
      )}
      {editing && (
        <div className="muted">
          Écrit dans le settings.json du compte, comme /model et /effort. Les sessions en cours le prennent à leur
          prochain redémarrage.
        </div>
      )}
      <ErrorText error={action.error} />
    </div>
  )
}

/** Whether the account's sessions tell the app what Claude does (its hooks), and installing them. */
export function ActivityLine({ host, account }: { host: RemoteHost; account: string }) {
  const queryClient = useQueryClient()
  const query = useClaudeSettings(host)
  const current = query.data?.[account]
  const action = useAction()
  const [installed, setInstalled] = useState(false)
  if (!current || isError(current)) return null

  async function install() {
    const saved = await action.run('hooks', () => api.claudeHooksSet({ hostId: host.id, accounts: [account], enabled: true }))
    if (saved) {
      queryClient.setQueryData<Record<string, ClaudeSettings>>(['claudeSettings', host.id], (old) => ({ ...old, ...saved }))
      setInstalled(true)
    }
  }

  return (
    <div className="model-line small">
      <span className="muted">Suivi de Claude :</span>{' '}
      {current.activity ? (
        <>
          <strong>actif</strong>
          {installed && <span className="muted"> · redémarre les sessions déjà ouvertes pour qu’elles en profitent</span>}
        </>
      ) : (
        <>
          <span className="warn-text">pas installé</span>
          <span className="muted"> : l’app ne peut pas savoir quand Claude a fini ou pose une question.</span>{' '}
          <button type="button" className="link" onClick={install} disabled={action.busy !== null}>
            {action.busy ? 'installation…' : 'installer'}
          </button>
        </>
      )}
      <ErrorText error={action.error} />
    </div>
  )
}
