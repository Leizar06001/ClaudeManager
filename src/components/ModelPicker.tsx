import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, type ClaudeSettings, errorMessage, type RemoteHost } from '../api'
import {
  currentEffort,
  EFFORTS,
  effortLabel,
  isError,
  knownEffortModels,
  modelChange,
  modelLabel,
  modelOk,
  MODELS,
  OTHER_MODEL,
  savedEffort,
} from '../claudeModels'
import { askText, tell } from '../dialogs'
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

/** "Opus · dernière version · effort très élevé" */
export function describeClaudeSettings(settings: ClaudeSettings | undefined): string {
  if (!settings) return '…'
  if (isError(settings)) return `illisible (${settings.error})`
  const effort = currentEffort(settings)
  return `${modelLabel(settings.model)} · effort ${effort === null ? 'variable selon le modèle' : effortLabel(effort)}`
}

/** A select that also shows a value that isn't in the list (set by hand, or a model id). */
function Choice({
  value,
  options,
  onChange,
  label,
  named = (value) => value,
}: {
  value: string
  options: { value: string; label: string }[]
  onChange: (value: string) => void
  label: string
  named?: (value: string) => string
}) {
  const all = options.some((o) => o.value === value) ? options : [...options, { value, label: named(value) }]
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
      <ModelChoice value={model} onChange={onModel} />
      <Choice label="Effort" value={effort} options={EFFORTS} onChange={onEffort} />
    </>
  )
}

/** The models, then « Autre modèle… », which asks for a model id (one version, pinned). */
export function ModelChoice({ value, onChange }: { value: string; onChange: (model: string) => void }) {
  async function choose(chosen: string) {
    if (chosen !== OTHER_MODEL) return onChange(chosen)
    const typed = (await askText(
      'Le modèle, tel que Claude Code le prend : un identifiant (claude-opus-5-6, claude-fable-5-2[1m]) fixe une version.',
      value,
      'claude-opus-5-6',
    ))?.trim()
    if (!typed) return
    if (!modelOk(typed)) return tell(`« ${typed} » n'est pas un nom de modèle : lettres, chiffres, . - _ [ ].`)
    onChange(typed)
  }
  return (
    <Choice
      label="Modèle"
      value={value}
      options={[...MODELS, { value: OTHER_MODEL, label: 'Autre modèle…' }]}
      onChange={choose}
      named={modelLabel}
    />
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
    else setEditing({ model: current.model ?? '', effort: savedEffort(currentEffort(current) ?? current.effort ?? '') ?? '' })
  }

  async function save() {
    if (!editing) return
    const saved = await action.run('model', () =>
      api.claudeSettingsSet({
        hostId: host.id,
        accounts: [account],
        ...modelChange(editing.model || null, editing.effort || null, knownEffortModels(query.data)),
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
          Écrit dans le settings.json du compte, comme /model et /effort. « Dernière version » suit les nouveaux
          modèles dès que Claude Code les connaît ; l'effort vaut pour tous les modèles. Les sessions en cours le
          prennent à leur prochain redémarrage.
        </div>
      )}
      <ErrorText error={action.error} />
    </div>
  )
}
