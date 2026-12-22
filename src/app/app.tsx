import { useEffect, useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, type RouterHistory } from '@tanstack/react-router'
import { createAppRouter } from './router'
import { setPollClient } from '@/lib/poll'
import { subscribeAppEvents } from '@/lib/app-events'
import { watchConnection } from '@/features/library/artwork-query'
import { AppearanceProvider } from '@/features/appearance/appearance-provider'
import { ControllerProvider } from '@/features/controller/controller-provider'
import { LiveRegion } from '@/features/feedback/live-region'
import { FirstPlay } from '@/features/rating/first-play'
import { CloseToTray } from '@/features/shell/close-to-tray'

export function App({ history }: { history?: RouterHistory }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        // IPC targets the local Rust backend, not the browser's network stack.
        defaultOptions: {
          queries: { retry: false, networkMode: 'always' },
          mutations: { networkMode: 'always' },
        },
      }),
  )
  const [router] = useState(() => createAppRouter(queryClient, history))
  // Status polls slow down while nothing runs (idle CPU, ui-direction §9).
  setPollClient(queryClient)
  useEffect(() => subscribeAppEvents(queryClient), [queryClient])
  useEffect(() => watchConnection(queryClient), [queryClient])

  return (
    <QueryClientProvider client={queryClient}>
      <AppearanceProvider>
        <ControllerProvider>
          <RouterProvider router={router} />
          <LiveRegion />
          <CloseToTray />
          <FirstPlay />
        </ControllerProvider>
      </AppearanceProvider>
    </QueryClientProvider>
  )
}
