import { useQueries } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { api, errorMessage, type AccountLimits, type RemoteHost } from '../api'
import { groupLimits, type LimitsEntry } from '../limitsGroup'

const LABELS: Record<string, string> = {
  five_hour: 'Session en cours (5 h)',
  seven_day: 'Semaine, tous modèles',
  seven_day_opus: 'Semaine, Opus',
  seven_day_sonnet: 'Semaine, Sonnet',
  seven_day_oauth_apps: 'Semaine, apps connectées',
}

const ORDER = ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet']

const ERRORS: Record<string, string> = {
  signedOut: 'non connecté',
  expired: 'connexion expirée : elle se renouvelle à la prochaine utilisation de Claude Code',
  'http 401': 'connexion refusée par Anthropic (expirée ?)',
  'http 429': 'trop de demandes, réessaie dans un moment',
}

function label(key: string): string {
  return LABELS[key] ?? key.replace(/_/g, ' ')
}

/** "dans 1 h 42 · 15:30", "dans 3 j · ven. 14:00" */
export function resetText(iso: string, now: number): string {
  const at = new Date(iso)
  const minutes = Math.max(0, Math.round((at.getTime() - now) / 60_000))
  const left =
    minutes < 60
      ? `${minutes} min`
      : minutes < 48 * 60
        ? `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`
        : `${Math.round(minutes / 1440)} j`
  const sameDay = at.toDateString() === new Date(now).toDateString()
  const time = at.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
  const when = sameDay ? time : `${at.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`
  return `dans ${left} · ${when}`
}

function level(percent: number): 'ok' | 'warn' | 'critical' {
  return percent >= 95 ? 'critical' : percent >= 80 ? 'warn' : 'ok'
}

/** What's left of each account's plan limits, as Claude Code's /usage shows it. */
export function LimitsSection({ hosts }: { hosts: RemoteHost[] }) {
  const queries = useQueries({
    queries: hosts.map((host) => ({
      queryKey: ['limits', host.id],
      queryFn: () => api.hostLimits(host.id),
      refetchInterval: 120_000,
      staleTime: 60_000,
      retry: false,
    })),
  })
  // Who each account is signed in as: the same e-mail is one card.
  const accounts = useQueries({
    queries: hosts.map((host) => ({ queryKey: ['accounts', host.id], queryFn: () => api.accountsList(host.id) })),
  })
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])

  const entries: LimitsEntry<AccountLimits>[] = []
  hosts.forEach((host, index) => {
    for (const [name, limits] of Object.entries(queries[index]?.data ?? {})) {
      const email = accounts[index]?.data?.find((account) => account.name === name)?.account?.email ?? null
      entries.push({ hostId: host.id, hostLabel: host.label, name, email, limits })
    }
  })
  const cards = groupLimits(entries)
  const hostById = new Map(hosts.map((host) => [host.id, host]))

  return (
    <>
      <div className="section-head">
        <h2>Limites du forfait</h2>
        <button
          type="button"
          disabled={queries.some((query) => query.isFetching)}
          onClick={() => queries.forEach((query) => void query.refetch())}
        >
          {queries.some((query) => query.isFetching) ? 'Lecture…' : 'Actualiser'}
        </button>
      </div>
      {hosts.map((host, index) =>
        queries[index]?.isError ? (
          <p key={host.id} className="callout warn">
            {host.label} : {errorMessage(queries[index].error)}
          </p>
        ) : null,
      )}
      {cards.length === 0 && queries.some((query) => query.isLoading) && <p className="muted">Lecture des limites…</p>}
      <div className="limit-cards">
        {cards.map(({ key, email, shown, places }) => {
          const { limits } = shown
          const color = hostById.get(shown.hostId)?.profiles[shown.name]?.color ?? '#94a3b8'
          return (
            <section className="card limit-card" key={key}>
              <div className="title-line">
                <span className="swatch" style={{ background: color }} />
                <strong className="ellipsis">{email ?? shown.name}</strong>
                {limits.plan && <span className="small muted">{limits.plan}</span>}
              </div>
              <div className="small muted limit-places" title={places.length > 1 ? 'Le même compte Claude : ses limites sont les mêmes partout' : undefined}>
                {places.map((place) => `${place.hostLabel} · ${place.name}`).join(', ')}
              </div>
              {!('limits' in limits) ? (
                <p className="small muted">{ERRORS[limits.error ?? ''] ?? limits.error}</p>
              ) : (
                <>
                  {Object.entries(limits.limits)
                    .filter(([, limit]) => limit.utilization !== null && (limit.resetsAt !== null || (limit.utilization ?? 0) > 0))
                    .sort(([a], [b]) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99))
                    .map(([key, limit]) => {
                      const percent = Math.min(100, Math.max(0, Math.round(limit.utilization ?? 0)))
                      const tone = level(percent)
                      return (
                        <div className="limit" key={key}>
                          <div className="limit-head">
                            <span>{label(key)}</span>
                            <span className="limit-value">
                              {tone !== 'ok' && <span className={`limit-flag ${tone}`}>{tone === 'critical' ? '⛔ presque épuisé' : '⚠ élevé'}</span>}
                              <strong>{percent} %</strong> utilisé
                            </span>
                          </div>
                          <div
                            className="meter"
                            role="meter"
                            aria-valuenow={percent}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-label={label(key)}
                          >
                            <div className={`meter-fill ${tone}`} style={{ width: `${percent}%` }} />
                          </div>
                          <div className="small muted">
                            {limit.resetsAt ? `Réinitialisation ${resetText(limit.resetsAt, now)}` : 'Pas encore entamée'}
                          </div>
                        </div>
                      )
                    })}
                  {limits.extra?.is_enabled && (
                    <div className="small muted">
                      Usage supplémentaire : {limits.extra.used_credits ?? 0} / {limits.extra.monthly_limit ?? '?'} crédits ce mois-ci
                    </div>
                  )}
                </>
              )}
            </section>
          )
        })}
      </div>
      <h2 className="section-title">Tokens consommés</h2>
    </>
  )
}
