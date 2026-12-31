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

/**
 * What an effort is written under (`modelSettings.<key>.effortLevel`).
 * Claude Code (2.1.358) ignores the user settings' `effortLevel` for Opus
 * 5.5 and the models after it, but takes a family's alias as a key: its
 * latest version, so the next ones too. A level `/effort` saved for that
 * version wins. The versions before the latest need their own id.
 */
const FAMILIES = ['fable', 'opus', 'sonnet', 'haiku']
const EARLIER_MODELS = ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5']

/** Claude Code ignores a saved `max` (it's for one session, by `/effort`): the level below. */
export function savedEffort(effort: string | null): string | null {
  return effort === 'max' ? 'xhigh' : effort
}

/**
 * The change claude_settings_set takes for a model and an effort. The
 * effort is for every model: `effortLevel` for the older ones, and
 * `effortModels` for the others, the pinned model and those the accounts
 * already have an effort under (`known`) included.
 */
export function modelChange(model: string | null, effort: string | null, known: string[] = []) {
  const own = model && pinned(model) ? [canonicalModel(model)] : []
  const effortModels = [...new Set([...FAMILIES, ...EARLIER_MODELS, ...own, ...known])]
  return { model, effort: savedEffort(effort), everyModel: true, effortModels }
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
 * The effort new sessions start with: `''` none set, `null` when it depends
 * on the model that runs. A model's own level wins over its family's. The
 * one for every model (`effort`) alone doesn't tell: the recent models
 * ignore it (see `FAMILIES`).
 */
export function currentEffort(settings: { model: string | null; effort?: string | null; efforts: Record<string, string> }): string | null {
  const { model, efforts } = settings
  if (model && pinned(model) && efforts[canonicalModel(model)]) return efforts[canonicalModel(model)]
  const every = settings.effort ?? ''
  const levels = Object.values(efforts)
  const family = model ? [model.replace(/\[[^\]]*\]$/, '')].filter((name) => FAMILIES.includes(name)) : FAMILIES
  const covered = family.length > 0 && family.every((name) => efforts[name])
  if (!covered) return every || levels.length > 0 ? null : ''
  return levels.every((level) => level === levels[0]) && (!every || every === levels[0]) ? levels[0] : null
}

export function isError(settings: ClaudeSettings | undefined): settings is { error: string } {
  return Boolean(settings && 'error' in settings)
}
