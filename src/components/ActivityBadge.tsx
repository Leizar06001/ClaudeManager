import { useActivity } from '../activity'
import { Badge } from './ui'

/** What Claude is doing in a session, from its hooks: nothing shown when idle and seen. */
export function ActivityBadge({ hostId, sessionId, waiting }: { hostId: string; sessionId: string; waiting?: boolean }) {
  const shown = useActivity(hostId, sessionId)
  // The server already says it waits (« Trust this folder? »).
  if (waiting && shown === 'question') return null
  if (shown === 'working')
    return (
      <Badge tone="info">
        <span className="pulse" aria-hidden /> Claude travaille
      </Badge>
    )
  if (shown === 'question') return <Badge tone="warn">attend ta réponse</Badge>
  if (shown === 'done') return <Badge tone="done">a fini</Badge>
  return null
}

/** For a row: a left mark when the session waits for the user. */
export function useRowAttention(hostId: string, sessionId: string): string | undefined {
  const shown = useActivity(hostId, sessionId)
  return shown === 'question' ? 'attention-ask' : shown === 'done' ? 'attention-done' : undefined
}
