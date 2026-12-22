import { createMemoryHistory } from '@tanstack/react-router'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/app/app'
import { SmartCollections, WhatToPlay } from './preview-pages'
import { appearanceIpc, fallbackAppearance } from '@/lib/appearance-ipc'
import { libraryIpc, playIpc } from '@/lib/ipc'
import { storeIpc } from '@/lib/store-ipc'
import { defaultUiPreferences, uiIpc } from '@/lib/ui-ipc'

function configure() {
  vi.spyOn(appearanceIpc, 'state').mockResolvedValue(fallbackAppearance)
  vi.spyOn(uiIpc, 'get').mockResolvedValue(defaultUiPreferences)
  vi.spyOn(libraryIpc, 'page').mockResolvedValue({
    revision: 1,
    total: 0,
    items: [],
  })
  vi.spyOn(libraryIpc, 'revision').mockResolvedValue(1)
  vi.spyOn(libraryIpc, 'sourceStatuses').mockResolvedValue([])
  vi.spyOn(libraryIpc, 'counts').mockResolvedValue({
    all: 0,
    recent: 0,
    favorites: 0,
    installed: 0,
    wanted: 0,
    backlog: 0,
    playing: 0,
    completed: 0,
    sources: [],
  })
  vi.spyOn(playIpc, 'statuses').mockResolvedValue([])
  vi.spyOn(storeIpc, 'count').mockResolvedValue(0)
}

afterEach(() => vi.restoreAllMocks())

describe('Preview screens (Part 5)', () => {
  it('What to play tonight says it is a preview, shows sample picks and lets one be skipped', async () => {
    render(<WhatToPlay />)
    expect(
      await screen.findByRole('heading', {
        name: 'What should I play tonight?',
      }),
    ).toBeVisible()
    expect(screen.getByRole('note')).toHaveTextContent(/Preview/)
    expect(screen.getByRole('note')).toHaveTextContent(/Sample picks/)
    const picks = screen.getByRole('list', { name: 'Sample picks' })
    expect(within(picks).getAllByRole('listitem')).toHaveLength(3)
    fireEvent.click(
      within(picks).getAllByRole('button', { name: 'Not this one' })[0]!,
    )
    expect(within(picks).getAllByRole('listitem')).toHaveLength(2)
  })

  it('Smart collections shows how rules will work, with a sample count and nothing saved', async () => {
    render(<SmartCollections />)
    const rules = await screen.findByRole('list', { name: 'Rules' })
    expect(within(rules).getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByRole('status')).toHaveTextContent(
      '5 games match (sample)',
    )
    fireEvent.click(screen.getByRole('button', { name: 'any' }))
    expect(screen.getByRole('status')).toHaveTextContent(
      '13 games match (sample)',
    )
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove rule Installed' }),
    )
    expect(within(rules).getAllByRole('listitem')).toHaveLength(2)
    expect(
      screen.getByRole('button', { name: 'Create collection' }),
    ).toBeDisabled()
    expect(screen.getByText('Not available in the preview.')).toBeVisible()
  })

  it('are in no menu, and their addresses go to the library', async () => {
    configure()
    for (const address of ['/discover/play', '/discover/smart']) {
      const history = createMemoryHistory({ initialEntries: [address] })
      const app = render(<App history={history} />)
      const discover = await screen.findAllByRole('region', {
        name: 'Discover',
      })
      await waitFor(() => expect(history.location.pathname).toBe('/library'))
      expect(
        within(discover[0]!)
          .getAllByRole('link')
          .map((link) => link.getAttribute('title')),
      ).toEqual(['Store', 'Wishlist', 'Stats'])
      expect(screen.queryByText(/sample/i)).toBeNull()
      expect(document.querySelector('[href*="/discover/smart"]')).toBeNull()
      expect(document.querySelector('[href*="/discover/play"]')).toBeNull()
      app.unmount()
    }
  })
})
