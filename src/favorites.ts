import { api, type Favorite, type LaunchResult } from './api'
import { useSettings } from './settings'

/** Folders to start a session in with one click, kept in the settings. */
export function useFavorites() {
  const { settings, update } = useSettings()
  const favorites = settings.favorites
  return {
    favorites,
    isFavorite: (hostId: string, account: string, cwd: string | null) =>
      favorites.some((f) => f.hostId === hostId && f.account === account && f.cwd === cwd),
    add: (favorite: Omit<Favorite, 'id'>) =>
      update({ favorites: [...favorites, { ...favorite, id: crypto.randomUUID() }] }),
    remove: (id: string) => update({ favorites: favorites.filter((f) => f.id !== id) }),
    rename: (id: string, name: string) => update({ favorites: favorites.map((f) => (f.id === id ? { ...f, name } : f)) }),
    launch: (favorite: Favorite): Promise<LaunchResult> =>
      api.sessionNew({
        hostId: favorite.hostId,
        account: favorite.account,
        request: { cwd: favorite.cwd, name: favorite.name, trustFolder: favorite.trustFolder },
      }),
  }
}
