import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

import { api, type Settings } from './api'

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  refreshSeconds: 5,
  autoUpdate: true,
  defaultSshKey: null,
  sshAcceptNewHostKeys: true,
  sessionClick: 'window',
  terminalOpen: 'app',
  terminalReuse: true,
  notify: true,
  favorites: [],
  defaultModel: null,
  defaultEffort: null,
  claudeWeb: [],
}

/** The app's settings (defaults until loaded), and a way to change some of them. */
export function useSettings() {
  const queryClient = useQueryClient()
  const query = useQuery({ queryKey: ['settings'], queryFn: api.settingsGet, staleTime: Number.POSITIVE_INFINITY })
  const settings = query.data ?? DEFAULT_SETTINGS
  const mutation = useMutation({
    mutationFn: (change: Partial<Settings>) => api.settingsSet({ ...settings, ...change }),
    onSuccess: (saved) => queryClient.setQueryData(['settings'], saved),
  })
  return { settings, loaded: query.isSuccess, update: mutation.mutateAsync, error: mutation.error }
}

/** How often lists refresh, in milliseconds, from the settings. */
export function useRefreshInterval(factor = 1): number {
  return useSettings().settings.refreshSeconds * 1000 * factor
}

/** Applies the theme to the page. */
export function useTheme() {
  const { theme } = useSettings().settings
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    document.documentElement.style.colorScheme = theme === 'system' ? 'light dark' : theme
  }, [theme])
}
