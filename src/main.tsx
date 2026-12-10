import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './App'
import { ContextMenuProvider } from './components/ContextMenu'
import './styles.css'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: true, staleTime: 2_000 },
  },
})

// Dev only: `?mock` in the URL fakes the hosts, to look at the UI in a browser.
if (import.meta.env.DEV && new URLSearchParams(location.search).has('mock')) {
  const { install } = await import('./dev/mock')
  install()
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ContextMenuProvider>
        <App />
      </ContextMenuProvider>
    </QueryClientProvider>
  </StrictMode>,
)
