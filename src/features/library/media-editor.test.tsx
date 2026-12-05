import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { manualIpc } from '@/lib/manual-ipc'
import { metadataIpc, type Artwork, type GameDetails } from '@/lib/metadata-ipc'
import { MediaEditor } from './media-editor'

const art = (over: Partial<Artwork>): Artwork => ({
  id: 'a',
  providerId: 'steam',
  kind: 'cover',
  sourceUrl: 'https://shared.cloudflare.steamstatic.com/a.jpg',
  relativePath: 'images/a.png',
  attribution: 'Steam',
  selected: false,
  manual: false,
  ...over,
})

function details(artwork: Artwork[]): GameDetails {
  return {
    gameId: 'g',
    title: 'Ashen Gate',
    revision: 1,
    collection: null,
    fields: [],
    artwork,
    matches: [],
    refresh: [],
    audit: [],
  }
}

function open(artwork: Artwork[]) {
  vi.spyOn(metadataIpc, 'details').mockResolvedValue(details(artwork))
  // Pictures never finish loading here: the editor shows its fallbacks, which is all these checks need.
  vi.spyOn(metadataIpc, 'image').mockReturnValue(new Promise(() => {}))
  vi.spyOn(metadataIpc, 'preview').mockReturnValue(new Promise(() => {}))
  const onClose = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MediaEditor gameId="g" title="Ashen Gate" onClose={onClose} />
    </QueryClientProvider>,
  )
  return onClose
}

afterEach(() => vi.restoreAllMocks())

describe('the media editor (D55, H2)', () => {
  it('has a tab per kind, shows what is in use and who supplied it, and lists choices by source', async () => {
    open([
      art({ id: 'c1', selected: true }),
      art({ id: 'c2', providerId: 'steamgriddb', attribution: 'SteamGridDB' }),
      art({
        id: 'h1',
        kind: 'hero',
        providerId: 'epic',
        attribution: 'Epic Games Launcher',
        selected: true,
      }),
    ])
    const tabs = await screen.findByRole('radiogroup', {
      name: 'Kind of image',
    })
    expect(
      within(tabs)
        .getAllByRole('radio')
        .map((tab) => tab.textContent),
    ).toEqual(['Cover', 'Background', 'Logo', 'Icon'])
    const use = screen.getByRole('region', { name: 'In use' })
    await within(use).findByText('From Steam')
    expect(screen.getByText('FROM STEAM · 1')).toBeVisible()
    expect(screen.getByText('FROM STEAMGRIDDB · 1')).toBeVisible()
    // Nothing of yours yet, so there is nothing to go back from.
    expect(
      within(use).getByRole('button', { name: 'Back to automatic' }),
    ).toBeDisabled()
    fireEvent.click(within(tabs).getByRole('radio', { name: 'Background' }))
    await within(use).findByText('From Epic Games Launcher')
    expect(screen.getByText('FROM EPIC GAMES LAUNCHER · 1')).toBeVisible()
    expect(screen.queryByText('FROM STEAMGRIDDB · 1')).toBeNull()
  })

  it('uses another supplied image when it is chosen, and says so for the one in use', async () => {
    const choose = vi.spyOn(metadataIpc, 'selectArtwork').mockResolvedValue()
    open([
      art({ id: 'c1', selected: true }),
      art({ id: 'c2', providerId: 'steamgriddb', attribution: 'SteamGridDB' }),
    ])
    const grid = await screen.findByRole('list', { name: 'SteamGridDB' })
    fireEvent.click(
      within(grid).getByRole('button', { name: 'SteamGridDB cover' }),
    )
    await waitFor(() => expect(choose).toHaveBeenCalledWith('c2'))
    const inUse = screen.getByRole('button', { name: 'Steam cover, in use' })
    expect(inUse).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(inUse)
    expect(choose).toHaveBeenCalledTimes(1)
  })

  it('uses your own file for the open kind, then goes back to automatic', async () => {
    const pick = vi
      .spyOn(manualIpc, 'pickCover')
      .mockResolvedValue('D:\\Art\\mine.png')
    const set = vi.spyOn(metadataIpc, 'setArtworkFromFile').mockResolvedValue()
    const reset = vi
      .spyOn(metadataIpc, 'resetArtwork')
      .mockResolvedValue('supplied')
    open([
      art({ id: 'c1' }),
      art({
        id: 'mine',
        providerId: 'manual',
        attribution: 'Your image',
        manual: true,
        selected: true,
      }),
    ])
    const use = await screen.findByRole('region', { name: 'In use' })
    await within(use).findByText('Your choice')
    expect(screen.getByText('YOUR IMAGES · 1')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Choose a file…' }))
    await waitFor(() =>
      expect(set).toHaveBeenCalledWith('g', 'cover', 'D:\\Art\\mine.png'),
    )
    expect(pick).toHaveBeenCalledTimes(1)
    fireEvent.click(
      within(use).getByRole('button', { name: 'Back to automatic' }),
    )
    await waitFor(() => expect(reset).toHaveBeenCalledWith('g', 'cover'))
  })

  it('says why a file was refused, and leaves nothing changed when the picker is cancelled', async () => {
    const set = vi.spyOn(metadataIpc, 'setArtworkFromFile').mockResolvedValue()
    vi.spyOn(manualIpc, 'pickCover')
      .mockRejectedValueOnce(
        'This image is larger than 20 MB. Choose a smaller one.',
      )
      .mockResolvedValueOnce(null)
    open([art({ id: 'c1', selected: true })])
    await screen.findByRole('region', { name: 'In use' })
    fireEvent.click(screen.getByRole('button', { name: 'Choose a file…' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'larger than 20 MB',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Choose a file…' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(set).not.toHaveBeenCalled()
  })

  it('shows the generated title tile when nothing was supplied, never an empty box', async () => {
    open([])
    const use = await screen.findByRole('region', { name: 'In use' })
    expect(within(use).getByText('Generated title tile')).toBeVisible()
    expect(
      screen.getByText(/No store or launcher has supplied a cover/),
    ).toBeVisible()
    expect(screen.getByText(/IGDB results appear once/)).toBeVisible()
  })
})
