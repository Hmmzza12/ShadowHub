import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { markShadowModeSeen } from '@/features/couch/shadow-mode-seen'
import { playIpc } from '@/lib/ipc'
import { windowIpc } from '@/lib/window-ipc'
import { TitleBar } from './title-bar'

async function show() {
  vi.spyOn(windowIpc, 'isMaximized').mockResolvedValue(false)
  vi.spyOn(playIpc, 'statuses').mockResolvedValue([])
  const root = createRootRoute({ component: () => <TitleBar /> })
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return screen.findByRole('button', { name: 'Shadow Mode (F11)' })
}

describe('the Shadow Mode button in the title bar (D69)', () => {
  beforeEach(() => window.localStorage.clear())
  afterEach(() => vi.restoreAllMocks())

  it('says what Shadow Mode is the first time it is shown', async () => {
    const button = await show()
    expect(button).toHaveAttribute(
      'title',
      'Shadow Mode (F11): the big-screen mode for your TV and controller',
    )
  })

  it('is just its name once Shadow Mode has been used', async () => {
    markShadowModeSeen()
    const button = await show()
    expect(button).toHaveAttribute('title', 'Shadow Mode (F11)')
  })
})
