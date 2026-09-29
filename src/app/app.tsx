import { useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, type RouterHistory } from '@tanstack/react-router'
import { createAppRouter } from './router'
import { AppearanceProvider } from '@/features/appearance/appearance-provider'
import { ControllerProvider } from '@/features/controller/controller-provider'

export function App({ history }: { history?: RouterHistory }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false } },
      }),
  )
  const [router] = useState(() => createAppRouter(queryClient, history))

  return (
    <QueryClientProvider client={queryClient}>
      <AppearanceProvider>
        <ControllerProvider>
          <RouterProvider router={router} />
        </ControllerProvider>
      </AppearanceProvider>
    </QueryClientProvider>
  )
}
