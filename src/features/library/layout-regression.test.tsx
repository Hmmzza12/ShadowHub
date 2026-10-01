import { render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import type { LibraryItem } from '@/lib/ipc'
import type { LibraryLayout } from '@/lib/appearance-ipc'
import { LibraryGrid } from './virtual-library-grid'

const items: LibraryItem[] = Array.from({ length: 100 }, (_, index) => ({
  id: `game-${index}`,
  title: `Game ${index}`,
  sources: [],
  installations: [],
}))

describe('library presentation regressions', () => {
  it('reserves footer space for achievement progress and details controls', () => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <LibraryGrid
          items={[
            { ...items[0]!, achievementTotal: 10, achievementUnlocked: 7 },
          ]}
          total={1}
          hasNextPage={false}
          isFetchingNextPage={false}
          fetchNextPage={vi.fn()}
          onSelect={vi.fn()}
          onInspect={vi.fn()}
        />
      </QueryClientProvider>,
    )
    const row = container.querySelector<HTMLElement>('.virtual-row')!
    expect(Number.parseFloat(row.style.height)).toBeGreaterThan(450)
    expect(
      container.querySelector('.game-achievement-progress'),
    ).toHaveTextContent('7 / 10')
    expect(
      container.querySelector('button[aria-label="Sources for Game 0"]'),
    ).toBeInTheDocument()
  })
  it.each<LibraryLayout>(['cover_grid', 'detailed_list', 'compact_list'])(
    'keeps %s virtualized for a large collection',
    (layout) => {
      const { container } = render(
        <QueryClientProvider client={new QueryClient()}>
          <LibraryGrid
            layout={layout}
            tileSize={180}
            items={items}
            total={5_000}
            hasNextPage
            isFetchingNextPage={false}
            fetchNextPage={vi.fn()}
          />
        </QueryClientProvider>,
      )
      const scroller = container.querySelector('.library-scroller')
      const cards = container.querySelectorAll('[data-game-card]')
      expect(scroller).toHaveAttribute('data-layout', layout)
      expect(cards.length).toBeGreaterThan(0)
      expect(cards.length).toBeLessThan(50)
      expect({
        layout,
        firstRowColumns:
          container.querySelector<HTMLElement>('.virtual-row')?.style
            .gridTemplateColumns,
      }).toMatchSnapshot()
    },
  )
})
