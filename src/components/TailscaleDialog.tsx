import { useEffect, useMemo, useState } from 'react'

import { api, errorMessage, type RemoteHost, type Tailnet, type TailscaleApplied } from '../api'
import { ADMIN_TAG, diffLines, findDevice, HOST_TAG, mergePolicy, SERVER_PORT } from '../tailscalePolicy'
import { ErrorText, Modal } from './ui'

/**
 * Sets the tailnet's rules for Claude Manager through Tailscale's API: reads
 * the policy, merges the app's rules in, shows what changes and has
 * Tailscale check it, then writes it (if nobody changed it meanwhile) and
 * tags the machines. The token lives only in this dialog.
 */
export function TailscaleDialog({ hosts, onClose }: { hosts: RemoteHost[]; onClose: () => void }) {
  const [token, setToken] = useState('')
  const [tailnet, setTailnet] = useState<Tailnet | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ssh, setSsh] = useState(false)
  const [chosen, setChosen] = useState<Record<string, boolean>>({})
  const [tagThisPc, setTagThisPc] = useState(false)
  const [check, setCheck] = useState<{ policy: string; problem: string | null } | null>(null)
  const [showDiff, setShowDiff] = useState(false)
  const [applied, setApplied] = useState<TailscaleApplied | null>(null)

  const merged = useMemo(() => (tailnet ? mergePolicy(tailnet.policy, { ssh }) : null), [tailnet, ssh])
  const matches = useMemo(
    () => (tailnet ? hosts.map((host) => ({ host, device: findDevice(host, tailnet.devices) })) : []),
    [tailnet, hosts],
  )
  const thisPc = useMemo(
    () => tailnet?.devices.find((device) => device.hostname.toLowerCase() === tailnet.thisComputer.toLowerCase()),
    [tailnet],
  )

  // Tailscale's own check, again whenever the policy changes.
  const policyText = merged ? JSON.stringify(merged.policy) : ''
  useEffect(() => {
    if (!merged || !token) return
    let gone = false
    setCheck(null)
    api
      .tailscaleValidate(token, merged.policy)
      .then((problem) => !gone && setCheck({ policy: policyText, problem }))
      .catch((err) => !gone && setCheck({ policy: policyText, problem: errorMessage(err) }))
    return () => {
      gone = true
    }
    // The token doesn't change once the tailnet is read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [policyText])

  async function prepare() {
    setBusy('prepare')
    setError(null)
    try {
      const read = await api.tailscaleTailnet(token)
      setTailnet(read)
      const preset: Record<string, boolean> = {}
      for (const host of hosts) preset[host.id] = Boolean(findDevice(host, read.devices))
      setChosen(preset)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const tagChanges = [
    ...matches
      .filter(({ host, device }) => device && chosen[host.id] && !device.tags.includes(HOST_TAG))
      .map(({ host, device }) => ({ deviceId: device!.id, name: host.label, tags: [...device!.tags, HOST_TAG] })),
    ...(tagThisPc && thisPc && !thisPc.tags.includes(ADMIN_TAG)
      ? [{ deviceId: thisPc.id, name: `${thisPc.hostname} (ce PC)`, tags: [...thisPc.tags, ADMIN_TAG] }]
      : []),
  ]
  const checked = check && check.policy === policyText
  const nothingToDo = merged && merged.changes.length === 0 && tagChanges.length === 0

  async function apply() {
    if (!tailnet || !merged) return
    setBusy('apply')
    setError(null)
    try {
      const done = await api.tailscaleApply({
        token,
        // Only tags to give: the policy (and its comments) stays as it is.
        policy: merged.changes.length ? merged.policy : null,
        etag: tailnet.etag,
        hujson: tailnet.hujson,
        tags: tagChanges,
      })
      setApplied(done)
      // Done with it: forgotten.
      setToken('')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Modal title="Tailscale : les règles du Tailnet" onClose={onClose} wide>
      {applied ? (
        <div className="stack">
          <p className="callout ok">
            Règles appliquées.
            {applied.tagged.length > 0 && ` Machines taguées : ${applied.tagged.join(', ')}.`}
          </p>
          {applied.errors.map((text) => (
            <p key={text} className="callout warn">
              {text}
            </p>
          ))}
          <p className="small muted">
            La politique d’avant est gardée dans <code className="wrap">{applied.backup}</code> (Paramètres → Dossier des
            données). Le jeton est oublié : tu peux le révoquer dans Tailscale.
          </p>
          <div className="row">
            <span className="grow" />
            <button type="button" className="primary" onClick={onClose}>
              Fermer
            </button>
          </div>
        </div>
      ) : !tailnet ? (
        <div className="stack">
          <p>L’app règle ton Tailnet pour que les machines qui font tourner Claude ne puissent rien joindre d’autre :</p>
          <ul className="small">
            <li>
              elles portent le tag <code>{HOST_TAG}</code>, et aucune règle ne les laisse ouvrir une connexion : une machine
              compromise ne peut pas atteindre tes autres appareils ;
            </li>
            <li>
              tes appareils les joignent (port {SERVER_PORT} et SSH), et ceux qui portent <code>{ADMIN_TAG}</code> aussi ;
            </li>
            <li>le reste ne change pas : tes appareils entre eux, les nœuds de sortie, tes autres tags.</li>
          </ul>
          <p className="small muted">
            Tu verras chaque changement, vérifié par Tailscale, avant qu’il soit appliqué. Les commentaires de ta politique
            seront perdus : sa version d’avant est gardée dans le dossier des données.
          </p>
          <ol className="steps small">
            <li>
              Crée un jeton d’accès à l’API, qui expire dans 1 jour :{' '}
              <button type="button" className="link" onClick={() => void api.openTailscaleKeys()}>
                ouvrir la page des clés Tailscale
              </button>{' '}
              (« Generate access token… »).
            </li>
            <li>Colle-le ici. L’app ne le garde pas : il sert le temps de cette fenêtre.</li>
          </ol>
          <form
            className="inline-form"
            onSubmit={(event) => {
              event.preventDefault()
              void prepare()
            }}
          >
            <input
              className="grow"
              type="password"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder="tskey-api-…"
              autoComplete="off"
              spellCheck={false}
              aria-label="Jeton d’API Tailscale"
              autoFocus
            />
            <button type="submit" className="primary" disabled={!token.trim() || busy !== null}>
              {busy ? 'Lecture…' : 'Préparer'}
            </button>
          </form>
          <ErrorText error={error} />
        </div>
      ) : (
        <div className="stack">
          <h4>Machines Claude</h4>
          {matches.length === 0 && <p className="small muted">Aucune machine appairée.</p>}
          {matches.map(({ host, device }) => (
            <label key={host.id} className="row small">
              <input
                type="checkbox"
                checked={Boolean(chosen[host.id]) && Boolean(device)}
                disabled={!device || device.tags.includes(HOST_TAG)}
                onChange={(event) => setChosen({ ...chosen, [host.id]: event.target.checked })}
              />
              <strong>{host.label}</strong>
              <span className="muted">
                {!device
                  ? 'introuvable dans le Tailnet'
                  : device.tags.includes(HOST_TAG)
                    ? `${device.name} · déjà ${HOST_TAG}`
                    : `${device.name}${device.tags.length ? ` · ${device.tags.join(', ')}` : ''} → ${HOST_TAG}`}
              </span>
            </label>
          ))}
          <p className="small muted">
            Une machine taguée n’appartient plus à ton compte Tailscale : sa clé n’expire plus, et seuls les
            administrateurs du Tailnet la gèrent.
          </p>

          <h4>Options</h4>
          <label className="row small">
            <input type="checkbox" checked={ssh} onChange={(event) => setSsh(event.target.checked)} />
            <span>
              <strong>Tailscale SSH vers les machines Claude</strong>, en mode check : Tailscale redemande de temps en temps
              de te connecter, depuis tes appareils seulement.
            </span>
          </label>
          <label className="row small">
            <input
              type="checkbox"
              checked={tagThisPc}
              disabled={!thisPc || thisPc.tags.includes(ADMIN_TAG)}
              onChange={(event) => setTagThisPc(event.target.checked)}
            />
            <span>
              <strong>Donner à ce PC le rôle « admin Claude »</strong> (tag <code>{ADMIN_TAG}</code>,{' '}
              {thisPc
                ? thisPc.tags.includes(ADMIN_TAG)
                  ? 'déjà fait'
                  : thisPc.name
                : `${tailnet.thisComputer} introuvable dans le Tailnet`}
              ).
              <br />
              <span className="muted">
                Laisse décoché si c’est ton PC : connecté à ton compte Tailscale, il accède déjà aux machines Claude. À cocher
                seulement pour un PC partagé, qui doit y accéder sans ton compte. Il n’est alors plus à ton nom : la connexion
                Tailscale SSH avec vérification ne marche plus depuis lui.
              </span>
            </span>
          </label>

          <h4>Changements</h4>
          {merged!.changes.length === 0 ? (
            <p className="small muted">La politique est déjà à jour.</p>
          ) : (
            <ul className="small">
              {merged!.changes.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          )}
          {merged!.warnings.map((text) => (
            <p key={text} className="callout warn">
              À vérifier : {text}
            </p>
          ))}
          {merged!.changes.length > 0 && (
            <>
              <button type="button" className="link small" onClick={() => setShowDiff(!showDiff)}>
                {showDiff ? 'Masquer' : 'Voir'} la politique, avant → après
              </button>
              {showDiff && <PolicyDiff before={tailnet.policy} after={merged!.policy} />}
              <p className="small">
                {!checked ? (
                  <span className="muted">Vérification par Tailscale…</span>
                ) : check!.problem ? (
                  <span className="error">Tailscale refuse : {check!.problem}</span>
                ) : (
                  <span className="ok-text">Vérifiée par Tailscale.</span>
                )}
              </p>
            </>
          )}
          <ErrorText error={error} />
          <div className="row">
            <button type="button" onClick={() => setTailnet(null)} disabled={busy !== null}>
              Retour
            </button>
            <span className="grow" />
            <button
              type="button"
              className="primary"
              onClick={apply}
              disabled={
                busy !== null || Boolean(nothingToDo) || (merged!.changes.length > 0 && (!checked || Boolean(check!.problem)))
              }
            >
              {busy ? 'Application…' : nothingToDo ? 'Rien à faire' : 'Appliquer'}
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}

function PolicyDiff({ before, after }: { before: unknown; after: unknown }) {
  const lines = useMemo(() => diffLines(JSON.stringify(before, null, 2), JSON.stringify(after, null, 2)), [before, after])
  return (
    <pre className="policy-diff">
      {lines.map((line, index) => (
        <span key={index} className={`diff-${line.kind}`}>
          {line.kind === 'add' ? '+ ' : line.kind === 'del' ? '- ' : '  '}
          {line.text}
        </span>
      ))}
    </pre>
  )
}
