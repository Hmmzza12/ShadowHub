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

function open(game: LibraryItem = two) {
  vi.spyOn(executableIpc, 'list').mockResolvedValue([])
  vi.spyOn(metadataIpc, 'details').mockResolvedValue(details())
  vi.spyOn(playIpc, 'folder').mockResolvedValue('E:\\Shelf\\Combined game')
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

describe('Properties (A2)', () => {
  it('shows the name and the folder, and each store with its id, read only', async () => {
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
    const stores = within(dialog).getByRole('heading', {
      name: 'Stores and ids',
    }).nextElementSibling as HTMLElement
    expect(within(stores).getByText('440')).toBeVisible()
    expect(within(stores).getByText('Installed · owned')).toBeVisible()
    expect(within(stores).getByText('Not installed · owned')).toBeVisible()
    // Not a checkbox or a field: ids are read only.
    expect(within(stores).queryByRole('textbox')).toBeNull()
  })

  it('saves a name you wrote, and gives the store’s back', async () => {
    const correct = vi.spyOn(metadataIpc, 'correct').mockResolvedValue()
    open()
    const name = await screen.findByLabelText('Game name')
    fireEvent.change(name, { target: { value: 'My name' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }))
    await waitFor(() =>
      expect(correct).toHaveBeenCalledWith('game', 'title', '"My name"', 11),
    )
    fireEvent.click(
      screen.getByRole('button', { name: 'Use the store’s name' }),
    )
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
    vi.spyOn(metadataIpc, 'details').mockResolvedValue(details())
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

  it('hides and shows the game', async () => {
    const save = vi.spyOn(metadataIpc, 'collection').mockResolvedValue()
    open()
    fireEvent.click(
      await screen.findByRole('checkbox', { name: /Hide this game/ }),
    )
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ gameId: 'game', hidden: true }),
        11,
      ),
    )
  })

  it('saves a preferred store without launching anything', async () => {
    const prefer = vi.spyOn(libraryIpc, 'prefer').mockResolvedValue(undefined)
    open()
    await screen.findByLabelText('Game name')
    tab('Launch')
    fireEvent.change(await screen.findByLabelText('Starts with'), {
      target: { value: 'association-1' },
    })
    await waitFor(() =>
      expect(prefer).toHaveBeenCalledWith('game', 'association-1', 11),
    )
  })

  it('splits only after a store is picked and confirmed, and says what stays', async () => {
    const split = vi.spyOn(libraryIpc, 'split').mockResolvedValue('new-game')
    const close = open()
    await screen.findByLabelText('Game name')
    tab('Advanced')
    fireEvent.click(
      await screen.findByText('Separate stores into their own game'),
    )
    expect(
      screen.getByRole('button', { name: 'Split selected sources' }),
    ).toBeDisabled()
    expect(
      screen.getByText(
        /Existing play sessions and archived title conflicts stay with the original record/,
      ),
    ).toBeVisible()
    fireEvent.click(screen.getByLabelText('Separate Epic Games Store abc'))
    fireEvent.click(
      screen.getByRole('button', { name: 'Split selected sources' }),
    )
    expect(split).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm split' }))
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
    expect(screen.queryByLabelText('Starts with')).toBeNull()
    tab('Advanced')
    expect(screen.queryByText('Separate stores into their own game')).toBeNull()
  })
})
