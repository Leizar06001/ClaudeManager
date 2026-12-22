import type { ClaudeSettings } from './api'

/**
 * The models to choose from: Claude Code's aliases. Each one follows the new
 * versions (`opus` is the latest Opus the host's Claude Code knows), so the
 * list doesn't go stale when a model comes out. `''` leaves Claude Code's
 * default (the plan's). « Autre modèle… » takes a model id, which pins one
 * version.
 */
export const MODELS: { value: string; label: string }[] = [
  { value: '', label: 'Par défaut (selon le forfait)' },
  { value: 'fable', label: 'Fable · dernière version' },
  { value: 'fable[1m]', label: 'Fable · dernière version · contexte 1M' },
  { value: 'opus', label: 'Opus · dernière version' },
  { value: 'opus[1m]', label: 'Opus · dernière version · contexte 1M' },
  { value: 'sonnet', label: 'Sonnet · dernière version' },
  { value: 'sonnet[1m]', label: 'Sonnet · dernière version · contexte 1M' },
  { value: 'haiku', label: 'Haiku · dernière version' },
]

/** The value of the « Autre modèle… » choice: asks for a model id. */
export const OTHER_MODEL = '…'

export const EFFORTS: { value: string; label: string }[] = [
  { value: '', label: 'Par défaut' },
  { value: 'low', label: 'Faible' },
  { value: 'medium', label: 'Moyen' },
  { value: 'high', label: 'Élevé' },
  { value: 'xhigh', label: 'Très élevé' },
  { value: 'max', label: 'Maximum' },
]

/** A model id or alias as Claude Code takes it (and the server checks it): `claude-opus-5-6`, `opus[1m]`. */
export function modelOk(model: string): boolean {
  return model.length > 0 && model.length <= 80 && !model.startsWith('-') && /^[A-Za-z0-9._\-[\]]+$/.test(model)
}

/** A model id, not an alias: one version only. */
const pinned = (model: string) => model.startsWith('claude-')

/** `claude-opus-5-6-20261201[1m]` → `claude-opus-5-6`: what a model's own effort is kept under. */
export function canonicalModel(model: string): string {
  return model.replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '')
}

/** `claude-opus-5-6-20261201` → `Opus 5.6`; anything else as it is. */
export function modelName(model: string): string {
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(model)
  if (!match) return model
  const family = match[1].charAt(0).toUpperCase() + match[1].slice(1)
  return match[3] ? `${family} ${match[2]}.${match[3]}` : `${family} ${match[2]}`
}

export function modelLabel(model: string | null | undefined): string {
  if (!model) return 'par défaut'
  const listed = MODELS.find((m) => m.value === model)
  if (listed) return listed.label
  const wide = /\[1m\]$/.test(model)
  return `${modelName(model.replace(/\[1m\]$/, ''))}${wide ? ' · contexte 1M' : ''}`
}

/** What old app versions wrote efforts under: kept up to date on servers before 0.11.0-cm.7. */
const LEGACY_EFFORT_MODELS = ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5']

/**
 * The change claude_settings_set takes for a model and an effort. The
 * effort is for every model (`effortLevel`): it then follows an alias to
 * its next version. `effortModels` is only for servers before 0.11.0-cm.7,
 * which don't know `everyModel`: the pinned model's id, or the ids the
 * accounts already have an effort under (`known`).
 */
export function modelChange(model: string | null, effort: string | null, known: string[] = []) {
  const effortModels = model && pinned(model) ? [canonicalModel(model)] : [...new Set([...known, ...LEGACY_EFFORT_MODELS])]
  return { model, effort, everyModel: true, effortModels }
}

/** The model ids the host's accounts have an effort of their own under. */
export function knownEffortModels(settings: Record<string, ClaudeSettings> | undefined): string[] {
  return Object.values(settings ?? {}).flatMap((each) => ('efforts' in each ? Object.keys(each.efforts) : []))
}

export function effortLabel(effort: string | null | undefined): string {
  if (!effort) return 'par défaut'
  return EFFORTS.find((e) => e.value === effort)?.label.toLowerCase() ?? effort
}

/**
 * The effort new sessions start with: `''` none set, `null` different per
 * model. A model's own level wins over every model's (`effort`). With an
 * alias or the plan's default, which model runs isn't known here: one
 * answer only when every level agrees.
 */
export function currentEffort(settings: { model: string | null; effort?: string | null; efforts: Record<string, string> }): string | null {
  const every = settings.effort ?? ''
  if (settings.model && pinned(settings.model)) return settings.efforts[canonicalModel(settings.model)] ?? every
  return Object.values(settings.efforts).every((value) => value === every) ? every : null
}

export function isError(settings: ClaudeSettings | undefined): settings is { error: string } {
  return Boolean(settings && 'error' in settings)
}
