import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DetailStrip } from '@/components/library/detail-strip'
import type { LibraryItem } from '@/lib/ipc'
import { defaultUiPreferences, uiIpc, type LibraryTiles } from '@/lib/ui-ipc'
import { LibraryGrid } from './virtual-library-grid'

const installed = [
  { state: 'installed' },
] as unknown as LibraryItem['installations']

function game(patch: Partial<LibraryItem>): LibraryItem {
  return {
    id: patch.id ?? 'g',
    title: patch.title ?? 'Game',
    sources: [],
    installations: installed,
    ...patch,
  }
}

function show(tiles: LibraryTiles, items: LibraryItem[]) {
  vi.spyOn(uiIpc, 'get').mockResolvedValue({
    ...defaultUiPreferences,
    libraryTiles: tiles,
  })
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <LibraryGrid
        tileSize={180}
        items={items}
        total={items.length}
        hasNextPage={false}
        isFetchingNextPage={false}
        fetchNextPage={vi.fn()}
      />
    </QueryClientProvider>,
  )
}

describe('the Detailed library tiles (D68, I9)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('Detailed is the default', () =>
    expect(defaultUiPreferences.libraryTiles).toBe('detailed'))

  it('Clean adds nothing under the art', async () => {
    const { container } = show('clean', [game({ playedMs: 3_600_000 })])
    await waitFor(() =>
      expect(container.querySelector('.sh-tile')).not.toBeNull(),
    )
    expect(container.querySelector('[data-detail-strip]')).toBeNull()
  })

  it('Detailed adds a strip under the art, not over it, and makes the rows taller', async () => {
    const clean = show('clean', [game({ playedMs: 3_600_000 })])
    const cleanHeight = Number.parseFloat(
      clean.container.querySelector<HTMLElement>('.sh-virtual-row')!.style
        .height,
    )
    clean.unmount()
    const { container } = show('detailed', [game({ playedMs: 3_600_000 })])
    await waitFor(() =>
      expect(container.querySelector('[data-detail-strip]')).not.toBeNull(),
    )
    const tile = container.querySelector('.sh-tile')!
    const strip = tile.querySelector('[data-detail-strip]')!
    const art = tile.querySelector('.sh-art')!
    // After the art in the tile, never inside it.
    expect(art.contains(strip)).toBe(false)
    expect(
      art.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    const height = Number.parseFloat(
      container.querySelector<HTMLElement>('.sh-virtual-row')!.style.height,
    )
    expect(height).toBeGreaterThan(cleanHeight)
  })

  it('says "Not installed" on the art for a game that is not, and never writes "Ready"', async () => {
    const { container } = show('detailed', [
      game({ id: 'a', title: 'Away', installations: [] }),
      game({ id: 'b', title: 'Here' }),
    ])
    await waitFor(() =>
      expect(container.querySelectorAll('.sh-tile')).toHaveLength(2),
    )
    await waitFor(() =>
      expect(container.querySelector('.sh-art .sh-art__badge')).not.toBeNull(),
    )
    const badges = container.querySelectorAll('.sh-art__badge')
    expect(badges).toHaveLength(1)
    expect(badges[0]).toHaveTextContent('Not installed')
    expect(container.textContent).not.toMatch(/Ready/)
    // The words under the tile do not repeat it.
    expect(
      within(
        container.querySelectorAll<HTMLElement>('.sh-tile')[0]!,
      ).queryAllByText('Not installed'),
    ).toHaveLength(1)
  })
})

describe('the strip (D68, I9)', () => {
  it('says "Not played yet" and shows no zeros for a game that was never played', () => {
    const { container } = render(
      <DetailStrip
        item={{ playedMs: 0, achievementTotal: 47, achievementUnlocked: 0 }}
      />,
    )
    expect(screen.getByText('Not played yet')).toBeVisible()
    expect(container.textContent).not.toMatch(/0 \/ 47|0 ?%/)
    expect(container.querySelector('[role="meter"]')).toBeNull()
  })

  it('shows the time, unlocked / total and one thin bar, with no percentage', () => {
    const { container } = render(
      <DetailStrip
        item={{
          playedMs: 5 * 3_600_000,
          achievementTotal: 42,
          achievementUnlocked: 10,
        }}
      />,
    )
    expect(screen.getByText('5 h')).toBeVisible()
    expect(screen.getByText('10 / 42')).toBeVisible()
    const bar = screen.getByRole('meter', { name: 'Achievements unlocked' })
    expect(bar).toHaveAttribute('aria-valuenow', '10')
    expect(container.textContent).not.toMatch(/%/)
    expect(container.querySelectorAll('[role="meter"]')).toHaveLength(1)
  })

  it('leaves the achievements out for a game that has none', () => {
    const { container } = render(<DetailStrip item={{ playedMs: 60_000 }} />)
    expect(container.querySelector('[role="meter"]')).toBeNull()
    expect(container.textContent).not.toMatch(/\//)
  })
})

describe('the strip keeps one height (D68)', () => {
  it.each([
    ['components/library/library.css', '.sh-strip', 'min-height: 44px'],
    ['features/tv/tv.css', '.tv-strip', 'min-height: 58px'],
  ])(
    'so the tiles of a row line up, with or without the bar: %s',
    async (file, selector, rule) => {
      const { readFileSync } = await import('node:fs')
      const { join } = await import('node:path')
      const css = readFileSync(join(__dirname, '..', '..', file), 'utf8')
      const start = css.indexOf(`${selector} {`)
      expect(start).toBeGreaterThan(-1)
      const block = css.slice(start, css.indexOf('}', start))
      expect(block).toContain(rule)
    },
  )
})
