import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appIpc } from '@/lib/app-ipc'
import { recoveryIpc } from '@/lib/ipc'
import { AboutPage, SystemPage } from './system-pages'

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {children}
    </QueryClientProvider>
  )
}

afterEach(() => vi.restoreAllMocks())

describe('System and About', () => {
  it('says the version and where a portable copy keeps its data', async () => {
    vi.spyOn(appIpc, 'about').mockResolvedValue({
      version: '0.1.0',
      portable: true,
      dataFolder: 'E:\\Shelf\\SHADOW HUB\\data',
      edition: 'standard',
    })
    vi.spyOn(recoveryIpc, 'exportSnapshot').mockResolvedValue('{}')
    render(<SystemPage />, { wrapper })
    expect(await screen.findByText('SHADOW HUB 0.1.0 · portable')).toBeVisible()
    expect(screen.getByText('E:\\Shelf\\SHADOW HUB\\data')).toBeVisible()
    // Updates stay hidden until auto-update exists.
    expect(screen.queryByText('Updates')).toBeNull()
    expect(screen.getByRole('button', { name: 'Open folder' })).toBeEnabled()
    expect(
      screen.getByRole('region', { name: 'Library snapshot' }),
    ).toBeInTheDocument()
  })

  it('says so when this copy’s details cannot be read', async () => {
    vi.spyOn(appIpc, 'about').mockRejectedValue('no')
    render(<SystemPage />, { wrapper })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This copy\u2019s details could not be read.',
    )
  })

  it('shows the version on About', async () => {
    vi.spyOn(appIpc, 'about').mockResolvedValue({
      version: '0.1.0',
      portable: false,
      dataFolder: 'C:\\Data',
      edition: 'standard',
      community: [{ id: 'discord', title: 'Discord', line: 'Help' }],
    })
    const open = vi.spyOn(appIpc, 'openCommunity').mockResolvedValue()
    render(<AboutPage />, { wrapper })
    expect(await screen.findByText(/Version 0\.1\.0/)).toBeVisible()
    expect(screen.getByText('Made in Morocco')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord' }))
    await waitFor(() => expect(open.mock.calls[0]?.[0]).toBe('discord'))
  })

  it('says Beta on About in the friends’ build', async () => {
    Object.assign(globalThis, { __BETA__: true })
    try {
      vi.spyOn(appIpc, 'about').mockResolvedValue({
        version: '0.9.0-beta.3',
        portable: false,
        dataFolder: 'C:\\Data',
        edition: 'beta',
      })
      render(<AboutPage />, { wrapper })
      expect(
        await screen.findByText(/^Beta · Version 0\.9\.0-beta\.3/),
      ).toBeVisible()
      expect(screen.getByText(/Cloud arrives after the beta/)).toBeVisible()
    } finally {
      Object.assign(globalThis, { __BETA__: false })
    }
  })
})
