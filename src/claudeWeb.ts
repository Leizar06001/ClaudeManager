import { useQueryClient } from '@tanstack/react-query'

import { api, type ClaudeWeb, type Settings } from './api'
import { useSettings } from './settings'
import { closeWeb, openWeb } from './terminal/store'

/**
 * claude.ai/code in tabs of the app, one per Claude account, each with its
 * own sign-in: the account's Remote Control sessions, with or without the server.
 */
export function useClaudeWeb() {
  const { settings } = useSettings()
  const queryClient = useQueryClient()
  const saved = (next: Settings) => queryClient.setQueryData(['settings'], next)
  const windows = settings.claudeWeb ?? []
  return {
    windows,
    /** Its tab, in the terminals page. */
    open: (w: ClaudeWeb) => openWeb(w.id, w.name),
    /** A new one, opened in a tab; `color`: its account's, when it has one. */
    add: async (name: string, email: string | null = null, color: string | null = null) => {
      const [next, id] = await api.claudeWebAdd(name, email)
      saved(color ? await api.claudeWebSetColor(id, color) : next)
      openWeb(id, name)
    },
    rename: async (id: string, name: string) => saved(await api.claudeWebRename(id, name)),
    setColor: async (id: string, color: string) => saved(await api.claudeWebSetColor(id, color)),
    remove: async (id: string) => {
      closeWeb(id)
      saved(await api.claudeWebRemove(id))
    },
    /** The window of the account with this e-mail. */
    forEmail: (email: string | null | undefined): ClaudeWeb | undefined =>
      email ? windows.find((w) => w.email?.toLowerCase() === email.toLowerCase()) : undefined,
  }
}
