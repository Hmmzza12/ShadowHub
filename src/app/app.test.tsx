import { QueryClient } from '@tanstack/react-query'
import { createMemoryHistory } from '@tanstack/react-router'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { App } from './app'
import { createAppRouter } from './router'

describe('application shell', () => {
  it('renders the routed shell without feature controls', async () => {
    render(<App history={createMemoryHistory({ initialEntries: ['/'] })} />)
    expect(
      await screen.findByRole('heading', { name: 'SHADOW HUB', level: 1 }),
    ).toBeVisible()
    expect(screen.getByRole('main')).toHaveTextContent(
      'Library features are not enabled yet.',
    )
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('provides a recovery link for an unknown route', async () => {
    render(
      <App history={createMemoryHistory({ initialEntries: ['/missing'] })} />,
    )
    expect(
      await screen.findByRole('heading', { name: 'Page not found' }),
    ).toBeVisible()
    expect(
      screen.getByRole('link', { name: 'Return to the application shell' }),
    ).toHaveAttribute('href', '/')
  })

  it('shares the in-memory query client with the router without fetching data', async () => {
    const queryClient = new QueryClient()
    const router = createAppRouter(
      queryClient,
      createMemoryHistory({ initialEntries: ['/'] }),
    )
    await router.load()
    expect(router.options.context.queryClient).toBe(queryClient)
    expect(queryClient.getQueryCache().getAll()).toEqual([])
    queryClient.clear()
  })
})
