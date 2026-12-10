import type { ClaudeSettings } from './api'

/** The models to choose from; `''` leaves Claude Code's default (the plan's). */
export const MODELS: { value: string; label: string }[] = [
  { value: '', label: 'Par défaut (selon le forfait)' },
  { value: 'claude-fable-5-2', label: 'Fable 5.2' },
  { value: 'claude-fable-5-2[1m]', label: 'Fable 5.2 · contexte 1M' },
  { value: 'claude-opus-5-5', label: 'Opus 5.5' },
  { value: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { value: 'claude-haiku-5-5', label: 'Haiku 5.5' },
]

export const EFFORTS: { value: string; label: string }[] = [
  { value: '', label: 'Par défaut' },
  { value: 'low', label: 'Faible' },
  { value: 'medium', label: 'Moyen' },
  { value: 'high', label: 'Élevé' },
  { value: 'xhigh', label: 'Très élevé' },
  { value: 'max', label: 'Maximum' },
]

/** Models that take an effort level, for when the model is the plan's default. */
const WITH_EFFORT = ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5']

/** `claude-fable-5-2[1m]` → `claude-fable-5-2`: what /effort keys its level by. */
const modelId = (model: string) => model.replace(/\[[^\]]*\]$/, '')

/**
 * The model ids an effort is written under: settings.json keeps one per
 * model. With the default model, which one that is depends on the plan, so
 * every model that takes an effort gets it.
 */
export function effortModels(model: string): string[] {
  return model ? [modelId(model)] : WITH_EFFORT
}

export function modelLabel(model: string | null | undefined): string {
  if (!model) return 'par défaut'
  return MODELS.find((m) => m.value === model)?.label ?? model
}

export function effortLabel(effort: string | null | undefined): string {
  if (!effort) return 'par défaut'
  return EFFORTS.find((e) => e.value === effort)?.label.toLowerCase() ?? effort
}

/** The effort new sessions get: `''` none set, `null` different per model. */
export function currentEffort(settings: { model: string | null; efforts: Record<string, string> }): string | null {
  const values = effortModels(settings.model ?? '').map((id) => settings.efforts[id] ?? '')
  return values.every((value) => value === values[0]) ? values[0] : null
}

export function isError(settings: ClaudeSettings | undefined): settings is { error: string } {
  return Boolean(settings && 'error' in settings)
}
