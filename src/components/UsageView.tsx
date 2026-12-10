import { useQueries } from '@tanstack/react-query'
import { useState } from 'react'

import { api, errorMessage, type RemoteHost, type UsageReport } from '../api'
import { LimitsSection } from './LimitsSection'
import { shortPath, timeAgo } from './ui'

const HOUR = 3_600_000

/** Tokens counted as "used": what's read from the cache is far cheaper, shown apart. */
interface Totals {
  input: number
  output: number
  cacheWrite: number
  cacheRead: number
  replies: number
}

const zero = (): Totals => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, replies: 0 })
const used = (t: Totals) => t.input + t.output + t.cacheWrite

function add(t: Totals, [input, output, cacheWrite, cacheRead, replies]: number[]) {
  t.input += input
  t.output += output
  t.cacheWrite += cacheWrite
  t.cacheRead += cacheRead
  t.replies += replies
}

export function formatTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)} G`
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)} M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)} k`
  return String(n)
}

/** `claude-opus-5-5-20261101` → `Opus 5.5` */
function modelName(model: string): string {
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(model)
  if (!match) return model
  const family = match[1].charAt(0).toUpperCase() + match[1].slice(1)
  return match[3] ? `${family} ${match[2]}.${match[3]}` : `${family} ${match[2]}`
}

function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

interface AccountRow {
  host: RemoteHost
  name: string
  totals: Totals
  last5h: number
  models: Map<string, number>
}

/** Tokens used, read from the transcripts on each machine (over SSH). */
export function UsageView({ hosts }: { hosts: RemoteHost[] }) {
  const [days, setDays] = useState(7)
  const queries = useQueries({
    queries: hosts.map((host) => ({
      queryKey: ['usage', host.id, days],
      queryFn: () => api.hostUsage(host.id, days),
      staleTime: 5 * 60_000,
      retry: false,
    })),
  })
  const sessionsByHost = useQueries({
    queries: hosts.map((host) => ({ queryKey: ['accounts', host.id], queryFn: () => api.accountsList(host.id) })),
  })

  const now = Date.now()
  const today = localDay(new Date())
  const dayList: string[] = []
  for (let i = days - 1; i >= 0; i--) dayList.push(localDay(new Date(now - i * 24 * HOUR)))
  const perDay = new Map(dayList.map((day) => [day, zero()]))
  const total = zero()
  const todayTotals = zero()
  let last5h = 0
  const accounts: AccountRow[] = []
  const sessions: { host: RemoteHost; account: string; id: string; cwd: string | null; last: string; totals: Totals }[] = []

  hosts.forEach((host, index) => {
    const report: UsageReport | undefined = queries[index]?.data
    if (!report) return
    for (const [name, usage] of Object.entries(report.accounts)) {
      const row: AccountRow = { host, name, totals: zero(), last5h: 0, models: new Map() }
      for (const [hour, model, ...counts] of usage.hours) {
        const at = new Date(`${hour}:00:00Z`)
        const day = localDay(at)
        add(row.totals, counts)
        add(total, counts)
        const bucket = perDay.get(day)
        if (bucket) add(bucket, counts)
        if (day === today) add(todayTotals, counts)
        const tokens = counts[0] + counts[1] + counts[2]
        // The hour that started 5 h ago still counts, as Claude's window would.
        if (now - at.getTime() < 5 * HOUR + HOUR) {
          row.last5h += tokens
          last5h += tokens
        }
        row.models.set(model, (row.models.get(model) ?? 0) + tokens)
      }
      if (row.totals.replies > 0) accounts.push(row)
      for (const [id, cwd, last, ...counts] of usage.sessions) {
        const totals = zero()
        add(totals, counts)
        sessions.push({ host, account: name, id, cwd, last, totals })
      }
    }
  })
  accounts.sort((a, b) => used(b.totals) - used(a.totals))
  sessions.sort((a, b) => used(b.totals) - used(a.totals))
  const max = Math.max(1, ...[...perDay.values()].map(used))
  const loading = queries.some((query) => query.isFetching)
  const color = (row: { host: RemoteHost; name: string }) => row.host.profiles[row.name]?.color ?? '#94a3b8'

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Usage</h1>
          <p className="muted">
            Les limites viennent d’Anthropic, demandées depuis chaque machine avec la connexion du compte (comme /usage
            dans Claude Code). Les tokens sont lus dans les transcripts. Tout passe par SSH.
          </p>
        </div>
      </header>

      <LimitsSection hosts={hosts} />

      <div className="section-head">
        <span className="small muted">Lectures du cache, bien moins coûteuses, comptées à part.</span>
        <div className="actions">
          <div className="segmented">
            {[1, 7, 30].map((value) => (
              <button key={value} type="button" className={days === value ? 'active' : ''} onClick={() => setDays(value)}>
                {value === 1 ? '24 h' : `${value} jours`}
              </button>
            ))}
          </div>
          <button type="button" disabled={loading} onClick={() => queries.forEach((query) => void query.refetch())}>
            {loading ? 'Lecture…' : 'Actualiser'}
          </button>
        </div>
      </div>

      {hosts.map((host, index) => {
        const query = queries[index]
        if (query?.isError)
          return (
            <p key={host.id} className="callout warn">
              {host.label} : {errorMessage(query.error)}
            </p>
          )
        if (query?.data?.errors.length)
          return (
            <p key={host.id} className="callout warn">
              {host.label} : {query.data.errors.length} fichier(s) illisible(s)
            </p>
          )
        return null
      })}

      <div className="tiles">
        <Tile label="Dernières 5 h" value={last5h} />
        <Tile label="Aujourd’hui" value={used(todayTotals)} sub={`${todayTotals.replies} réponses`} />
        <Tile
          label={days === 1 ? '24 h' : `${days} jours`}
          value={used(total)}
          sub={`+ ${formatTokens(total.cacheRead)} lus en cache`}
        />
        <Tile label="Dont sortie" value={total.output} sub="écrits par Claude" />
      </div>

      {days > 1 && (
        <section className="card">
          <h3>Tokens par jour</h3>
          <div className="bars" role="img" aria-label="Tokens utilisés par jour">
            {dayList.map((day) => {
              const t = perDay.get(day)!
              const label = new Date(`${day}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })
              return (
                <div key={day} className="bar-slot">
                  <div className="bar-track">
                    <div className="bar" style={{ height: `${(used(t) / max) * 100}%` }} />
                    <div className="bar-tip">
                      <strong>{label}</strong>
                      <br />
                      {formatTokens(used(t))} tokens · {t.replies} réponses
                      <br />
                      sortie {formatTokens(t.output)} · cache lu {formatTokens(t.cacheRead)}
                    </div>
                  </div>
                  {(days <= 7 || dayList.indexOf(day) % 5 === 0 || day === today) && <span className="bar-label">{label}</span>}
                </div>
              )
            })}
          </div>
        </section>
      )}

      <section className="card">
        <h3>Par compte</h3>
        {accounts.length === 0 && !loading && <p className="muted">Rien sur la période.</p>}
        <table className="table">
          {accounts.length > 0 && (
            <thead>
              <tr>
                <th>Compte</th>
                <th className="num">5 h</th>
                <th className="num">Période</th>
                <th className="num">Sortie</th>
                <th className="num">Cache lu</th>
                <th className="num">Réponses</th>
                <th>Modèles</th>
              </tr>
            </thead>
          )}
          <tbody>
            {accounts.map((row) => {
              const email = sessionsByHost[hosts.indexOf(row.host)]?.data?.find((a) => a.name === row.name)?.account?.email
              return (
                <tr key={`${row.host.id}/${row.name}`}>
                  <td>
                    <div className="title-line">
                      <span className="swatch" style={{ background: color(row) }} />
                      <strong>{row.name}</strong>
                    </div>
                    <div className="small muted">
                      {row.host.label}
                      {email ? ` · ${email}` : ''}
                    </div>
                  </td>
                  <td className="num">{formatTokens(row.last5h)}</td>
                  <td className="num">
                    <strong>{formatTokens(used(row.totals))}</strong>
                  </td>
                  <td className="num">{formatTokens(row.totals.output)}</td>
                  <td className="num muted">{formatTokens(row.totals.cacheRead)}</td>
                  <td className="num">{row.totals.replies}</td>
                  <td className="small">
                    {[...row.models.entries()]
                      .sort((a, b) => b[1] - a[1])
                      .map(([model, n]) => `${modelName(model)} ${Math.round((n / Math.max(1, used(row.totals))) * 100)} %`)
                      .join(' · ')}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </section>

      {sessions.length > 0 && (
        <section className="card">
          <h3>Sessions les plus gourmandes</h3>
          <table className="table">
            <tbody>
              {sessions.slice(0, 10).map((session) => (
                <tr key={`${session.host.id}/${session.account}/${session.id}`}>
                  <td className="grow">
                    <div className="title-line">
                      <span className="swatch" style={{ background: color({ host: session.host, name: session.account }) }} />
                      <strong>{shortPath(session.cwd, undefined) || session.id.slice(0, 8)}</strong>
                    </div>
                    <div className="small muted">
                      {session.host.label} · {session.account} · {session.id.slice(0, 8)} · {timeAgo(session.last)}
                    </div>
                  </td>
                  <td className="num">
                    <strong>{formatTokens(used(session.totals))}</strong>
                  </td>
                  <td className="num small muted">{session.totals.replies} réponses</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  )
}

function Tile({ label, value, sub }: { label: string; value: number; sub?: string }) {
  return (
    <div className="tile">
      <div className="small muted">{label}</div>
      <div className="tile-value">{formatTokens(value)}</div>
      <div className="small muted">{sub ?? 'tokens'}</div>
    </div>
  )
}
