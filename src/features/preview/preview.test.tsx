import { createMemoryHistory } from '@tanstack/react-router'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/app/app'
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

const show = (path: string) =>
  render(<App history={createMemoryHistory({ initialEntries: [path] })} />)

afterEach(() => vi.restoreAllMocks())

describe('Preview screens (Part 5)', () => {
  it('What to play tonight says it is a preview, shows sample picks and lets one be skipped', async () => {
    configure()
    show('/discover/play')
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
    configure()
    show('/discover/smart')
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

  it('Save Guard and Discord are labelled Preview and their switches only change the sample', async () => {
    configure()
    show('/settings?page=saveguard')
    expect(
      await screen.findByRole('switch', { name: 'Save Guard' }),
    ).toBeChecked()
    expect(screen.getByRole('note')).toHaveTextContent('Preview')
    fireEvent.click(screen.getByRole('switch', { name: 'Save Guard' }))
    expect(screen.getByText(/Off: no copy is made at Play/)).toBeVisible()
    fireEvent.click(screen.getByRole('switch', { name: 'Discord status' }))
    expect(screen.queryByLabelText(/What friends would see/)).toBeNull()
  })

  it('the sidebar marks the unfinished entries Preview and lists Stats', async () => {
    configure()
    show('/library')
    const discover = await screen.findAllByRole('region', { name: 'Discover' })
    const links = within(discover[0]!).getAllByRole('link')
    expect(links.map((link) => link.getAttribute('title'))).toEqual([
      'What to play tonight',
      'Store',
      'Wishlist',
      'Stats',
    ])
    expect(within(links[0]!).getByText('Preview')).toBeInTheDocument()
    expect(within(links[3]!).queryByText('Preview')).toBeNull()
  })
})
