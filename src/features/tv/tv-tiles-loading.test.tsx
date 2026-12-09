import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  colourFromName,
  placeholderColour,
  resetCoverCache,
} from '@/features/library/cover-cache'
import type { LibraryItem } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { defaultUiPreferences, uiIpc } from '@/lib/ui-ipc'
import { TvCover, TvLandscape } from './tv-tiles'

/**
 * D75: while a cover is on its way, a Shadow Mode tile is the colour of the picture (or a steady colour made
 * from its id), not black with its title; the title tile is for a game that has no cover.
 */
function game(extra: Partial<LibraryItem> = {}): LibraryItem {
  return {
    id: 'game-1',
    title: 'Ashen Gate',
    sources: [],
    installations: [],
    ...extra,
  }
}

function show(ui: ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>,
  )
}

beforeEach(() => {
  resetCoverCache(true)
  vi.spyOn(uiIpc, 'get').mockResolvedValue(defaultUiPreferences)
  // The picture never arrives: the tile stays in its waiting state.
  vi.spyOn(metadataIpc, 'image').mockImplementation(() => new Promise(() => {}))
  vi.spyOn(metadataIpc, 'details').mockResolvedValue({
    gameId: 'game-1',
    title: 'Ashen Gate',
    revision: 1,
    collection: null,
    fields: [],
    artwork: [],
    matches: [],
    refresh: [],
    audit: [],
  })
})
afterEach(() => vi.restoreAllMocks())

describe('a Shadow Mode cover on its way', () => {
  it('is the steady colour made from its id, with its title under the art, and not the black title tile', () => {
    const { container } = show(
      <TvCover game={game({ coverId: 'cover-1' })} onOpen={() => {}} />,
    )
    const art = container.querySelector('.tv-cover__art')!
    const waiting = art.querySelector<HTMLElement>('.artwork-skeleton')!
    expect(waiting).toHaveStyle({ background: colourFromName('cover-1') })
    expect(art.querySelector('.sh-art-fallback')).toBeNull()
    // The title is where it always is, under the art.
    expect(container.querySelector('.tv-cover__title')).toHaveTextContent(
      'Ashen Gate',
    )
    // The tile says which cover it asks for, so the ones ahead can be asked for early.
    expect(container.querySelector('.tv-cover')).toHaveAttribute(
      'data-cover-id',
      'cover-1',
    )
  })

  it('is the picture’s own colour once that has been seen', () => {
    // Seen on an earlier run: the colour is remembered with the other covers'.
    window.localStorage.setItem(
      'sh-cover-colours',
      JSON.stringify({ 'cover-2': '#336699' }),
    )
    const { container } = show(
      <TvCover game={game({ coverId: 'cover-2' })} onOpen={() => {}} />,
    )
    expect(container.querySelector('.artwork-skeleton')).toHaveStyle({
      background: '#336699',
    })
    expect(placeholderColour(['cover-2'], 'Ashen Gate')).toBe('#336699')
  })

  it('is the title tile only for a game that has no cover', () => {
    const { container } = show(
      <TvCover game={game({ coverId: null })} onOpen={() => {}} />,
    )
    expect(container.querySelector('.artwork-skeleton')).toBeNull()
    expect(container.querySelector('.sh-art-fallback')).not.toBeNull()
    expect(container.querySelector('.tv-cover')).not.toHaveAttribute(
      'data-cover-id',
    )
  })

  it('is the same for a landscape card built from a cover: its colour, and no letter on it', async () => {
    const { container, findByRole } = show(
      <TvLandscape game={game({ coverId: 'cover-3' })} onOpen={() => {}} />,
    )
    await findByRole('button', { name: 'Ashen Gate' })
    const built = container.querySelector('.tv-landscape__built')!
    const colours = built.querySelectorAll<HTMLElement>('.artwork-skeleton')
    // The blurred fill and the cover on top.
    expect(colours).toHaveLength(2)
    for (const colour of colours)
      expect(colour).toHaveStyle({ background: colourFromName('cover-3') })
    expect(built.querySelector('.artwork-fallback')).toBeNull()
    expect(container.querySelector('.tv-landscape')).toHaveAttribute(
      'data-cover-id',
      'cover-3',
    )
  })
})
