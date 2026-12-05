import { render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/app/app'
import { appearanceIpc, fallbackAppearance } from '@/lib/appearance-ipc'
import { libraryIpc, playIpc, type LibraryItem } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { saveIpc } from '@/lib/save-ipc'
import { defaultUiPreferences, uiIpc } from '@/lib/ui-ipc'

const game: LibraryItem = {
  id: 'g-1',
  title: 'Ashen Gate',
  lastPlayedAt: Date.now() - 24 * 3_600_000,
  playedMs: 12 * 3_600_000,
  saveStatus: 'backed_up',
  sources: [
    {
      gameSourceId: 's',
      externalId: 'g-1',
      sourceInstanceId: 'steam-main',
      sourceTypeId: 'steam',
      sourceLabel: 'Steam',
      ownership: 'owned',
    },
  ],
  installations: [
    { gameSourceId: 's', locationKey: 'default', state: 'installed' },
  ],
}

function configure(options: {
  main?: number
  copies?: boolean
  playerBar?: boolean
}) {
  vi.spyOn(appearanceIpc, 'state').mockResolvedValue({
    ...fallbackAppearance,
    activeThemeId: 'studio',
    resolvedThemeId: 'studio',
    libraryLayout: 'detailed_list',
  })
  vi.spyOn(uiIpc, 'get').mockResolvedValue({
    ...defaultUiPreferences,
    playerBar: options.playerBar ?? true,
  })
  vi.spyOn(libraryIpc, 'page').mockResolvedValue({
    revision: 1,
    total: 1,
    items: [game],
  })
  vi.spyOn(libraryIpc, 'revision').mockResolvedValue(1)
  vi.spyOn(libraryIpc, 'sourceStatuses').mockResolvedValue([])
  vi.spyOn(libraryIpc, 'counts').mockResolvedValue({
    all: 1,
    recent: 1,
    favorites: 0,
    installed: 1,
    wanted: 0,
    backlog: 0,
    playing: 0,
    completed: 0,
    sources: [],
  })
  vi.spyOn(playIpc, 'statuses').mockResolvedValue([])
  vi.spyOn(playIpc, 'choices').mockResolvedValue([])
  vi.spyOn(metadataIpc, 'details').mockResolvedValue({
    gameId: 'g-1',
    title: 'Ashen Gate',
    revision: 1,
    collection: null,
    fields: options.main
      ? [
          {
            fieldName: 'completion_times',
            valueJson: JSON.stringify({
              mainMinutes: options.main,
              source: 'IGDB',
            }),
            provenanceKind: 'provider',
            providerId: 'igdb',
            updatedAt: 1,
          },
        ]
      : [],
    artwork: [],
    matches: [],
    refresh: [],
    audit: [],
  })
  vi.spyOn(saveIpc, 'view').mockResolvedValue({
    profiles: options.copies
      ? [
          {
            profile: { id: 'p', gameId: 'g-1', name: 'Saves', active: true },
            roots: [],
            history: [
              {
                id: 'h',
                createdAt: Date.now() - 2 * 3_600_000,
                state: 'verified',
              },
            ],
            bytes: 10,
          },
        ]
      : [],
    jobs: [],
    settings: {
      autoBackup: true,
      keepLatest: 10,
      dailyDays: 30,
      capBytes: null,
    },
    totalBytes: 0,
    busy: false,
    gameTitles: {},
  } as never)
}

const open = () =>
  render(
    <App history={createMemoryHistory({ initialEntries: ['/library'] })} />,
  )

afterEach(() => vi.restoreAllMocks())

describe('Studio player bar (ST1)', () => {
  it('shows the last game, Play, the story so far and the last backup', async () => {
    configure({ main: 20 * 60, copies: true })
    open()
    const bar = await screen.findByRole('contentinfo', { name: 'Player' })
    await waitFor(() =>
      expect(bar.querySelector('.sh-player__title')).toHaveTextContent(
        'Ashen Gate',
      ),
    )
    expect(within(bar).getByText(/Last played yesterday · 12 h/)).toBeVisible()
    // 12 h of a 20 h story is 60 %, 8 h left.
    await waitFor(() =>
      expect(
        within(bar).getByRole('progressbar', { name: 'Story' }),
      ).toHaveAttribute('aria-valuenow', '60'),
    )
    expect(within(bar).getByText('~8 h left')).toBeVisible()
    expect(
      await within(bar).findByText(/Saves backed up · 2 h ago/),
    ).toBeVisible()
    expect(within(bar).getByRole('button', { name: /Play/ })).toBeVisible()
  })

  it('leaves out the story and saves lines it has no real data for', async () => {
    configure({ copies: false })
    open()
    const bar = await screen.findByRole('contentinfo', { name: 'Player' })
    await waitFor(() =>
      expect(bar.querySelector('.sh-player__title')).toHaveTextContent(
        'Ashen Gate',
      ),
    )
    expect(within(bar).queryByRole('progressbar')).toBeNull()
    expect(within(bar).getByText('12 h played')).toBeVisible()
    expect(within(bar).queryByText(/Saves backed up/)).toBeNull()
  })

  it('is not there when the person turned it off', async () => {
    configure({ playerBar: false })
    open()
    await screen.findByRole('navigation', { name: 'Library' })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(screen.queryByRole('contentinfo', { name: 'Player' })).toBeNull()
  })
})
