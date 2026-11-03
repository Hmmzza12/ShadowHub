import { useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, type RouterHistory } from '@tanstack/react-router'
import { createAppRouter } from './router'
import { AppearanceProvider } from '@/features/appearance/appearance-provider'
import { ControllerProvider } from '@/features/controller/controller-provider'
import { LiveRegion } from '@/features/feedback/live-region'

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

  return (
    <QueryClientProvider client={queryClient}>
      <AppearanceProvider>
        <ControllerProvider>
          <RouterProvider router={router} />
          <LiveRegion />
        </ControllerProvider>
      </AppearanceProvider>
    </QueryClientProvider>
  )
}
