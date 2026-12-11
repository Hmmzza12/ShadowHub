import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toasts } from '@/features/feedback/toast-queue'
import { libraryIpc, playIpc, type LibraryItem } from '@/lib/ipc'
import { metadataIpc, type GameDetails } from '@/lib/metadata-ipc'
import { executableIpc } from '@/lib/executable-ipc'
import { extensionIpc } from '@/lib/extension-ipc'
import {
  defaultLaunchSettings,
  launchSettingsIpc,
} from '@/lib/launch-settings-ipc'
import { PropertiesDialog } from './properties-dialog'

afterEach(() => vi.restoreAllMocks())

const two: LibraryItem = {
  id: 'game',
  title: 'Combined game',
  sources: [
    {
      sourceInstanceId: 'a',
      gameSourceId: 'association-0',
      externalId: '440',
      sourceTypeId: 'steam',
      sourceLabel: 'Steam',
      ownership: 'owned',
    },
    {
      sourceInstanceId: 'b',
      gameSourceId: 'association-1',
      externalId: 'abc',
      sourceTypeId: 'epic',
      sourceLabel: 'Epic Games Store',
      ownership: 'owned',
    },
  ],
  installations: [
    { gameSourceId: 'association-0', locationKey: 'local', state: 'installed' },
  ],
}

/** A game found in a folder: SHADOW HUB starts its program itself, so the launch settings apply. */
const folderGame: LibraryItem = {
  id: 'game',
  title: 'Folder game',
  sources: [
    {
      sourceInstanceId: 'f',
      gameSourceId: 'association-f',
      externalId: 'E:\\Shelf\\Folder game',
      sourceTypeId: 'folder',
      sourceLabel: 'Game folders',
      ownership: 'owned',
    },
  ],
  installations: [
    { gameSourceId: 'association-f', locationKey: 'local', state: 'installed' },
  ],
}

function details(extra: Partial<GameDetails> = {}): GameDetails {
  return {
    gameId: 'game',
    title: 'Combined game',
    revision: 11,
    collection: null,
    fields: [],
    artwork: [],
    matches: [],
    refresh: [],
    audit: [],
    ...extra,
  } as GameDetails
}

/** The window has a tab for each part of a game (D96). */
const tab = (name: string) => fireEvent.click(screen.getByRole('tab', { name }))

function mocks() {
  vi.spyOn(executableIpc, 'list').mockResolvedValue([])
  vi.spyOn(metadataIpc, 'details').mockResolvedValue(details())
  vi.spyOn(playIpc, 'folder').mockResolvedValue('E:\\Shelf\\Combined game')
  vi.spyOn(launchSettingsIpc, 'get').mockResolvedValue(defaultLaunchSettings)
  vi.spyOn(extensionIpc, 'actions').mockResolvedValue([])
}

function open(game: LibraryItem = two) {
  mocks()
  const close = vi.fn()
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <PropertiesDialog game={game} revision={11} onClose={close} />
    </QueryClientProvider>,
  )
  return close
}

describe('Properties (A2, design 04 v2)', () => {
  it('shows the name and the folder, and each store with its id', async () => {
    open()
    const dialog = await screen.findByRole('dialog', {
      name: 'Combined game · Properties',
    })
    expect(within(dialog).getByLabelText('Game name')).toHaveValue(
      'Combined game',
    )
    expect(
      await within(dialog).findByText('E:\\Shelf\\Combined game'),
    ).toBeVisible()
    // Six tabs, General first; the stores are on Advanced.
    expect(
      within(dialog)
        .getAllByRole('tab')
        .map((item) => item.textContent),
    ).toEqual([
      'General',
      'Artwork',
      'Launch',
      'Play time',
      'Store match',
      'Advanced',
    ])
    expect(
      within(dialog).getByRole('tab', { name: 'General' }),
    ).toHaveAttribute('aria-selected', 'true')
    tab('Advanced')
    expect(within(dialog).getByText('Installed · 440')).toBeVisible()
    expect(within(dialog).getByText('Not installed · abc')).toBeVisible()
    // Switches and buttons: there is no plain checkbox anywhere in the window.
    for (const name of ['General', 'Launch', 'Advanced']) {
      tab(name)
      expect(within(dialog).queryAllByRole('checkbox')).toHaveLength(0)
    }
  })

  it('saves a name you wrote as you leave the field, and gives the store’s back', async () => {
    const correct = vi.spyOn(metadataIpc, 'correct').mockResolvedValue()
    open()
    const name = await screen.findByLabelText('Game name')
    fireEvent.change(name, { target: { value: 'My name' } })
    fireEvent.blur(name)
    await waitFor(() =>
      expect(correct).toHaveBeenCalledWith('game', 'title', '"My name"', 11),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Use store name' }))
    await waitFor(() =>
      expect(correct).toHaveBeenLastCalledWith('game', 'title', null, 11),
    )
  })

  it('opens the game’s folder, and says so in a toast when it is gone', async () => {
    const opened = vi.spyOn(playIpc, 'openFolder').mockResolvedValue()
    const done = vi.spyOn(toasts, 'done')
    open()
    const button = await screen.findByRole('button', { name: 'Open folder' })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)
    await waitFor(() => expect(opened).toHaveBeenCalledWith('game'))
    expect(done).not.toHaveBeenCalled()
    opened.mockRejectedValue('The game’s folder was not found.')
    fireEvent.click(button)
    await waitFor(() =>
      expect(done).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'That folder wasn’t found' }),
      ),
    )
  })

  it('has no Open folder to press when the game has no folder to show', async () => {
    mocks()
    vi.spyOn(playIpc, 'folder').mockResolvedValue(null)
    render(
      <QueryClientProvider client={new QueryClient()}>
        <PropertiesDialog game={two} revision={11} onClose={vi.fn()} />
      </QueryClientProvider>,
    )
    expect(
      await screen.findByText('No folder SHADOW HUB can open'),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Open folder' })).toBeDisabled()
  })

  it('hides and shows the game with a switch', async () => {
    const save = vi.spyOn(metadataIpc, 'collection').mockResolvedValue()
    open()
    fireEvent.click(
      await screen.findByRole('switch', { name: 'Hide this game' }),
    )
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ gameId: 'game', hidden: true }),
        11,
      ),
    )
  })

  it('saves which store starts the game, from a dropdown, without launching anything', async () => {
    const prefer = vi.spyOn(libraryIpc, 'prefer').mockResolvedValue(undefined)
    open()
    await screen.findByLabelText('Game name')
    tab('Launch')
    fireEvent.click(await screen.findByRole('button', { name: 'Start with' }))
    fireEvent.click(
      await screen.findByRole('option', { name: 'Epic Games Store' }),
    )
    await waitFor(() =>
      expect(prefer).toHaveBeenCalledWith('game', 'association-1', 11),
    )
  })

  it('saves the launch settings as they are changed', async () => {
    const save = vi.spyOn(launchSettingsIpc, 'save').mockResolvedValue()
    open(folderGame)
    await screen.findByLabelText('Game name')
    tab('Launch')
    const options = await screen.findByLabelText('Launch options')
    fireEvent.change(options, { target: { value: '-dx12 -skipintro' } })
    fireEvent.blur(options)
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith('game', {
        launchOptions: '-dx12 -skipintro',
        startIn: null,
        runAsAdmin: false,
        closeToTray: false,
      }),
    )
    fireEvent.click(
      screen.getByRole('switch', { name: 'Run as administrator' }),
    )
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith(
        'game',
        expect.objectContaining({ runAsAdmin: true }),
      ),
    )
    fireEvent.click(
      screen.getByRole('switch', {
        name: 'Close SHADOW HUB to the tray while playing',
      }),
    )
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith(
        'game',
        expect.objectContaining({ closeToTray: true }),
      ),
    )
  })

  it('leaves the words and the folder alone for a store that starts the game itself', async () => {
    open()
    await screen.findByLabelText('Game name')
    tab('Launch')
    expect(await screen.findByLabelText('Launch options')).toBeDisabled()
    expect(
      screen.getByRole('switch', { name: 'Run as administrator' }),
    ).toBeDisabled()
    // Going to the tray does not depend on who starts the game.
    expect(
      screen.getByRole('switch', {
        name: 'Close SHADOW HUB to the tray while playing',
      }),
    ).toBeEnabled()
  })

  it('shows the store’s time and the time tracked here apart', async () => {
    mocks()
    vi.spyOn(playIpc, 'time').mockResolvedValue({
      localMs: 68 * 60_000,
      correctionsMs: 0,
      sessions: [],
      reported: [
        {
          gameSourceId: 'association-0',
          reportedMs: 692 * 60_000,
          observedAt: 1,
          provenance: 'steam',
        },
      ],
      corrections: [],
    })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <PropertiesDialog
          game={{ ...two, playedMs: 760 * 60_000 }}
          revision={11}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    )
    await screen.findByLabelText('Game name')
    tab('Play time')
    expect(await screen.findByText('12 h 40 m')).toBeVisible()
    expect(await screen.findByText('11 h 32 m')).toBeVisible()
    expect(await screen.findByText('1 h 8 m')).toBeVisible()
    expect(screen.queryByText(/Historical/)).toBeNull()
  })

  it('splits only after a store is picked and confirmed', async () => {
    const split = vi.spyOn(libraryIpc, 'split').mockResolvedValue('new-game')
    const close = open()
    await screen.findByLabelText('Game name')
    tab('Advanced')
    expect(
      screen.getByRole('button', { name: 'Separate selected' }),
    ).toBeDisabled()
    fireEvent.click(
      screen.getByRole('switch', { name: 'Separate Epic Games Store abc' }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Separate selected' }))
    expect(split).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await waitFor(() =>
      expect(split).toHaveBeenCalledWith('game', ['association-1'], 11, true),
    )
    await waitFor(() => expect(close).toHaveBeenCalled())
  })

  it('does not offer to split or choose a store when there is only one', async () => {
    const one = { ...two, sources: [two.sources[0]!] }
    open(one)
    await screen.findByLabelText('Game name')
    tab('Launch')
    expect(screen.getByRole('button', { name: 'Start with' })).toBeDisabled()
    tab('Advanced')
    expect(screen.queryByText('Separate a store into its own game')).toBeNull()
  })

  it('offers Remove from library only when the page that opened it can do it', async () => {
    mocks()
    const remove = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <PropertiesDialog
          game={folderGame}
          revision={11}
          onClose={vi.fn()}
          onRemove={remove}
        />
      </QueryClientProvider>,
    )
    await screen.findByLabelText('Game name')
    tab('Advanced')
    fireEvent.click(screen.getByRole('button', { name: 'Remove…' }))
    expect(remove).toHaveBeenCalled()
  })
})
