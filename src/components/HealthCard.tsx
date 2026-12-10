import { useQuery } from '@tanstack/react-query'

import { api, errorMessage, type RemoteHost } from '../api'
import { formatBytes } from './ui'

function uptime(seconds: number): string {
  const days = Math.floor(seconds / 86_400)
  const hours = Math.floor((seconds % 86_400) / 3_600)
  return days > 0 ? `${days} j ${hours} h` : `${hours} h ${Math.floor((seconds % 3_600) / 60)} min`
}

function Gauge({ label, used, total, detail }: { label: string; used: number; total: number; detail: string }) {
  const percent = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0
  const tone = percent >= 95 ? 'critical' : percent >= 85 ? 'warn' : 'ok'
  return (
    <div className="limit">
      <div className="limit-head">
        <span>{label}</span>
        <span className="limit-value">
          {tone !== 'ok' && <span className={`limit-flag ${tone}`}>{tone === 'critical' ? '⛔ presque plein' : '⚠ élevé'}</span>}
          <strong>{percent} %</strong>
        </span>
      </div>
      <div className="meter" role="meter" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
        <div className={`meter-fill ${tone}`} style={{ width: `${percent}%` }} />
      </div>
      <div className="small muted">{detail}</div>
    </div>
  )
}

/** Disk, memory and load of the host, over ssh. */
export function HealthCard({ host }: { host: RemoteHost }) {
  const health = useQuery({
    queryKey: ['health', host.id],
    queryFn: () => api.hostHealth(host.id),
    refetchInterval: 60_000,
    retry: false,
  })
  const data = health.data
  const load = data && data.cpus > 0 ? data.load1 / data.cpus : 0

  return (
    <section className="card">
      <div className="card-head">
        <h3>État de la machine</h3>
        <button type="button" onClick={() => health.refetch()} disabled={health.isFetching}>
          {health.isFetching ? 'Lecture…' : 'Actualiser'}
        </button>
      </div>
      {health.isError && <p className="small muted">{errorMessage(health.error)}</p>}
      {data && (
        <div className="health-grid">
          <Gauge
            label="Disque (dossier personnel)"
            used={data.diskTotal - data.diskFree}
            total={data.diskTotal}
            detail={`${formatBytes(data.diskFree)} libres sur ${formatBytes(data.diskTotal)}`}
          />
          <Gauge
            label="Mémoire"
            used={data.memTotal - data.memAvailable}
            total={data.memTotal}
            detail={`${formatBytes(data.memAvailable)} disponibles sur ${formatBytes(data.memTotal)}`}
          />
          <Gauge
            label="Charge processeur"
            used={Math.min(load, 1)}
            total={1}
            detail={`${data.load1.toFixed(2)} (5 min : ${data.load5.toFixed(2)}) sur ${data.cpus} cœurs · allumée depuis ${uptime(data.uptimeSeconds)}`}
          />
        </div>
      )}
    </section>
  )
}
