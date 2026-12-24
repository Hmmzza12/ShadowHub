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
import { toasts } from '@/features/feedback/toast-queue'
import { appearanceIpc, fallbackAppearance } from '@/lib/appearance-ipc'
import { libraryIpc, playIpc } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import {
  formatFreeDay,
  storeIpc,
  type StoreItem,
  type StorePage,
  type WishlistEntry,
  type WishlistPage,
} from '@/lib/store-ipc'
import { defaultUiPreferences, uiIpc } from '@/lib/ui-ipc'

const price = (current: number, initial = current, discountPercent = 0) => ({
  currency: 'EUR',
  initial,
  current,
  discountPercent,
})

function item(
  id: string,
  title: string,
  extra: Partial<StoreItem> = {},
): StoreItem {
  return {
    storeId: 'steam',
    externalId: id,
    title,
    price: null,
    comingSoon: false,
    libraryGameId: null,
    wishlistId: null,
    coverUrl: null,
    headerUrl: `https://cdn.akamai.steamstatic.com/steam/apps/${id}/header.jpg`,
    heroUrl: `https://cdn.akamai.steamstatic.com/steam/apps/${id}/library_hero.jpg`,
    free: null,
    ...extra,
  }
}

function entry(
  id: string,
  title: string,
  extra: Partial<WishlistEntry> = {},
): WishlistEntry {
  return {
    kind: 'store',
    id,
    storeId: 'steam',
    externalId: id.replace('wl-', ''),
    gameId: null,
    title,
    addedAt: 1,
    price: null,
    coverUrl: null,
    headerUrl: null,
    ...extra,
  }
}

function configure(theme: 'obsidian' | 'aurora' | 'studio' = 'obsidian') {
  vi.spyOn(appearanceIpc, 'state').mockResolvedValue({
    ...fallbackAppearance,
    activeThemeId: theme,
    resolvedThemeId: theme,
  })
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
  vi.spyOn(metadataIpc, 'preview').mockRejectedValue('no network in tests')
  vi.spyOn(storeIpc, 'count').mockResolvedValue(0)
  return { open: vi.spyOn(storeIpc, 'open').mockResolvedValue() }
}

const show = (path: string) =>
  render(<App history={createMemoryHistory({ initialEntries: [path] })} />)

afterEach(() => vi.restoreAllMocks())

describe('Store (OB4)', () => {
  const page: StorePage = {
    offline: false,
    items: [
      item('1', 'Featured Game', { price: price(2999) }),
      item('2', 'Owned Game', { libraryGameId: 'g' }),
      item('3', 'Liked Game', { wishlistId: 'wl-3' }),
      item('4', 'Sale Game', { price: price(1499, 1999, 25) }),
      item('5', 'Soon Game', { comingSoon: true }),
      item('6', 'Mystery Game'),
    ],
  }

  it('features the first popular game and says whether each card is yours, wanted or what it costs', async () => {
    configure()
    vi.spyOn(storeIpc, 'browse').mockResolvedValue(page)
    show('/discover/store')
    const featured = await screen.findByRole('region', {
      name: 'Featured game',
    })
    expect(
      within(featured).getByRole('heading', { name: 'Featured Game' }),
    ).toBeVisible()
    expect(within(featured).getByText(/29[.,]99/)).toBeVisible()
    const grid = screen.getByRole('list', { name: 'Popular now' })
    expect(
      within(grid)
        .getAllByRole('heading')
        .map((h) => h.textContent),
    ).toEqual([
      'Owned Game',
      'Liked Game',
      'Sale Game',
      'Soon Game',
      'Mystery Game',
    ])
    expect(within(grid).getByText('In your library')).toBeVisible()
    expect(within(grid).getByText('On your wishlist')).toBeVisible()
    expect(within(grid).getByText('−25%')).toBeVisible()
    expect(within(grid).getByText('Not for sale yet')).toBeVisible()
    expect(within(grid).getByText('See price in store')).toBeVisible()
    // An owned game has no heart.
    expect(
      within(grid).queryByRole('button', { name: /Owned Game to wishlist/ }),
    ).toBeNull()
    expect(storeIpc.browse).toHaveBeenCalledWith('popular')
  })

  it('♡ adds a game to the wishlist, ♥ takes it off, and a card opens the official page', async () => {
    const { open } = configure()
    vi.spyOn(storeIpc, 'browse').mockResolvedValue(page)
    const add = vi.spyOn(storeIpc, 'add').mockResolvedValue('wl-4')
    const remove = vi.spyOn(storeIpc, 'remove').mockResolvedValue()
    show('/discover/store')
    const grid = await screen.findByRole('list', { name: 'Popular now' })
    fireEvent.click(
      within(grid).getByRole('button', { name: 'Add Sale Game to wishlist' }),
    )
    await waitFor(() => expect(add).toHaveBeenCalledWith('4', 'Sale Game'))
    fireEvent.click(
      within(grid).getByRole('button', {
        name: 'Remove Liked Game from wishlist',
      }),
    )
    await waitFor(() => expect(remove).toHaveBeenCalledWith('wl-3'))
    fireEvent.click(
      within(grid).getByRole('button', { name: 'View Soon Game in store' }),
    )
    expect(open).toHaveBeenCalledWith('steam', '5', 'Soon Game')
  })

  it('switches lists, searches after a pause, and says so when nothing matches', async () => {
    configure()
    const browse = vi
      .spyOn(storeIpc, 'browse')
      .mockResolvedValue({ offline: false, items: [item('9', 'Cheap')] })
    const search = vi
      .spyOn(storeIpc, 'search')
      .mockResolvedValue({ offline: false, items: [] })
    show('/discover/store')
    await screen.findByRole('heading', { name: 'Cheap' })
    fireEvent.click(screen.getByRole('button', { name: 'On sale' }))
    await waitFor(() => expect(browse).toHaveBeenCalledWith('sale'))
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'zelda' },
    })
    await waitFor(() => expect(search).toHaveBeenCalledWith('zelda'))
    expect(await screen.findByText(/No games match “zelda”/)).toBeVisible()
  })

  it('Ctrl K on the Store searches the Store: it focuses the search field and does not open the library palette', async () => {
    configure()
    vi.spyOn(storeIpc, 'browse').mockResolvedValue(page)
    show('/discover/store')
    const field = await screen.findByRole('searchbox')
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(field).toHaveFocus()
    expect(
      screen.queryByRole('dialog', { name: 'Search everything' }),
    ).toBeNull()
  })

  it('the Search button goes to the Store’s own search field and never opens a game’s details', async () => {
    configure()
    vi.spyOn(storeIpc, 'browse').mockResolvedValue(page)
    show('/discover/store')
    const field = await screen.findByRole('searchbox')
    expect(document.activeElement).not.toBe(field)
    fireEvent.click(screen.getByRole('button', { name: 'Search the Store' }))
    expect(field).toHaveFocus()
    expect(
      screen.queryByRole('dialog', { name: 'Search everything' }),
    ).toBeNull()
    // Still on the Store: no game page opened.
    expect(screen.getByRole('heading', { name: 'Store' })).toBeVisible()
    expect(screen.queryByRole('tab', { name: 'Overview' })).toBeNull()
  })

  it('says the list isn’t available and keeps the last list when offline', async () => {
    configure()
    vi.spyOn(storeIpc, 'browse').mockResolvedValue({
      offline: true,
      items: [item('9', 'Cached game')],
    })
    show('/discover/store')
    expect(
      await screen.findByText('This list isn’t available right now.'),
    ).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Cached game' })).toBeVisible()
    expect(screen.getByText(/never buys, claims or downloads/)).toBeVisible()
  })

  it('has the Free right now, Co-op and RPG lists, each asking for its own list', async () => {
    configure()
    const browse = vi
      .spyOn(storeIpc, 'browse')
      .mockResolvedValue({ offline: false, items: [item('9', 'Some game')] })
    show('/discover/store')
    await screen.findByRole('heading', { name: 'Some game' })
    for (const [label, list] of [
      ['Free right now', 'free'],
      ['Co-op', 'coop'],
      ['RPG', 'rpg'],
    ] as const) {
      fireEvent.click(screen.getByRole('button', { name: label }))
      await waitFor(() => expect(browse).toHaveBeenCalledWith(list))
    }
  })

  it('lists free games with their end time, dims the next one, and Claim opens the official page only', async () => {
    const { open } = configure()
    const ends = Date.UTC(2026, 11, 10, 16)
    const starts = Date.UTC(2026, 11, 17, 16)
    const epic = (slug: string, title: string, free: StoreItem['free']) =>
      item(slug, title, {
        storeId: 'epic',
        coverUrl: `https://cdn1.epicgames.com/offer/x/${slug}-tall`,
        headerUrl: '',
        heroUrl: '',
        free,
      })
    vi.spyOn(storeIpc, 'browse').mockResolvedValue({
      offline: false,
      items: [
        epic('strange-antiquities-e37660', 'Strange Antiquities', {
          upcoming: false,
          startsAt: ends - 7 * 86_400_000,
          endsAt: ends,
        }),
        item('20', 'Free Gift', {
          price: price(0, 1999, 100),
          free: { upcoming: false, startsAt: null, endsAt: null },
        }),
        epic('quiet-atlas', 'Quiet Atlas', {
          upcoming: true,
          startsAt: starts,
          endsAt: starts + 7 * 86_400_000,
        }),
      ],
    })
    const add = vi.spyOn(storeIpc, 'add').mockResolvedValue('wl-x')
    show('/discover/store')
    fireEvent.click(
      await screen.findByRole('button', { name: 'Free right now' }),
    )
    const grid = await screen.findByRole('list', { name: 'Free right now' })
    expect(within(grid).getAllByText('Free to keep')).toHaveLength(2)
    expect(within(grid).getByText(`until ${formatFreeDay(ends)}`)).toBeVisible()
    expect(
      within(grid).getByText(`From ${formatFreeDay(starts)}`),
    ).toBeVisible()
    // Steam gives no end time, so none is shown for its giveaway.
    expect(within(grid).queryAllByText(/^until /)).toHaveLength(1)
    expect(
      within(grid)
        .getAllByRole('button', { name: /Claim on|View on/ })
        .map((button) => button.textContent),
    ).toEqual(['Claim on Epic ↗', 'Claim on Steam ↗', 'View on Epic ↗'])
    // The wishlist keeps Steam games: an Epic game has no heart.
    expect(
      within(grid).queryByRole('button', {
        name: /Strange Antiquities to wishlist/,
      }),
    ).toBeNull()
    expect(
      within(grid).getByRole('button', { name: 'Add Free Gift to wishlist' }),
    ).toBeVisible()
    fireEvent.click(
      within(grid).getAllByRole('button', { name: 'Claim on Epic ↗' })[0]!,
    )
    expect(open).toHaveBeenCalledWith(
      'epic',
      'strange-antiquities-e37660',
      'Strange Antiquities',
    )
    fireEvent.click(
      within(grid).getByRole('button', { name: 'Claim on Steam ↗' }),
    )
    expect(open).toHaveBeenCalledWith('steam', '20', 'Free Gift')
    expect(add).not.toHaveBeenCalled()
  })

  it('says "Free to play" for a game that costs nothing, and says when nothing is free to keep', async () => {
    configure()
    const browse = vi
      .spyOn(storeIpc, 'browse')
      .mockImplementation(async (list) => ({
        offline: false,
        items:
          list === 'free'
            ? []
            : [item('9', 'Warframe', { price: price(0, 0, 0) })],
      }))
    show('/discover/store')
    expect(await screen.findByText('Free to play')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Free right now' }))
    await waitFor(() => expect(browse).toHaveBeenCalledWith('free'))
    expect(
      await screen.findByText('No games are free to keep right now.'),
    ).toBeVisible()
  })

  it('shows a calm block while a picture loads and the letter tile only when there is no picture (A6)', async () => {
    configure()
    // The pictures do not arrive while the test looks: they are still on their way.
    const waiting: (() => void)[] = []
    vi.spyOn(metadataIpc, 'preview').mockImplementation(
      () =>
        new Promise<ArrayBuffer>((_, fail) =>
          waiting.push(() => fail('picture_missing')),
        ),
    )
    vi.spyOn(storeIpc, 'browse').mockResolvedValue({
      offline: false,
      items: [
        item('1', 'First'),
        item('2', 'Pictured'),
        item('3', 'Bare', { headerUrl: '', coverUrl: null }),
      ],
    })
    show('/discover/store')
    await screen.findByRole('heading', { name: 'Bare' })
    const cards = document.querySelectorAll('.sh-store-card')
    expect(cards[0]!.querySelector('.artwork-skeleton')).not.toBeNull()
    expect(cards[0]!.querySelector('.artwork-fallback')).toBeNull()
    // No picture at all: the generated tile with its name.
    expect(cards[1]!.querySelector('.artwork-skeleton')).toBeNull()
    expect(cards[1]!.textContent).toContain('B')
    // Nothing is left on its way for the tests that follow.
    waiting.forEach((end) => end())
  })

  it('fetches the next list quietly once this one is shown, so a switch has pictures ready (A6)', async () => {
    configure()
    const browse = vi
      .spyOn(storeIpc, 'browse')
      .mockResolvedValue({ offline: false, items: [item('9', 'Some game')] })
    show('/discover/store')
    await screen.findByRole('heading', { name: 'Some game' })
    expect(browse).toHaveBeenCalledWith('popular')
    await waitFor(() => expect(browse).toHaveBeenCalledWith('new'), {
      timeout: 4000,
    })
    // Its first pictures are asked for as well.
    await waitFor(
      () =>
        expect(metadataIpc.preview).toHaveBeenCalledWith(
          expect.stringContaining('/9/header.jpg'),
        ),
      { timeout: 4000 },
    )
  })

  it('shows portrait pictures on every theme: the cover, else the header over a blurred copy, never the wide picture alone', async () => {
    configure('aurora')
    vi.spyOn(storeIpc, 'browse').mockResolvedValue({
      offline: false,
      items: [
        item('1', 'A'),
        item('2', 'B', {
          coverUrl:
            'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/2/h/library_capsule_2x.jpg',
        }),
        item('3', 'C'),
      ],
    })
    show('/discover/store')
    await screen.findByRole('heading', { name: 'C' })
    expect(document.querySelector('.sh-store-card[data-landscape]')).toBeNull()
    // A game with a portrait asks for that picture first.
    await waitFor(() =>
      expect(metadataIpc.preview).toHaveBeenCalledWith(
        'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/2/h/library_capsule_2x.jpg',
      ),
    )
    // A game without one shows its header twice: blurred behind, whole in front.
    const cards = document.querySelectorAll('.sh-store-card')
    expect(cards[1]!.querySelector('.sh-store-art--header')).not.toBeNull()
    expect(cards[1]!.querySelector('.sh-store-art__bg')).not.toBeNull()
    expect(cards[1]!.querySelector('.sh-store-art__fit')).not.toBeNull()
  })
})

describe('Every Store and Wishlist button goes where its label says (A3)', () => {
  it('Wishlist → on the Store opens the Wishlist, and Open the Store on an empty Wishlist opens the Store', async () => {
    configure()
    vi.spyOn(storeIpc, 'browse').mockResolvedValue({
      offline: false,
      items: [item('1', 'One game')],
    })
    vi.spyOn(storeIpc, 'wishlist').mockResolvedValue({
      entries: [],
      offline: false,
      notice: null,
    })
    show('/discover/store')
    fireEvent.click(await screen.findByRole('button', { name: 'Wishlist →' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Wishlist' }),
    ).toBeVisible()
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open the Store' }),
    )
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Store' }),
    ).toBeVisible()
  })

  it('the featured game’s two buttons add it and open its own store page, nothing else', async () => {
    const { open } = configure()
    vi.spyOn(storeIpc, 'browse').mockResolvedValue({
      offline: false,
      items: [item('7', 'Featured One')],
    })
    const add = vi.spyOn(storeIpc, 'add').mockResolvedValue('wl-7')
    show('/discover/store')
    const featured = await screen.findByRole('region', {
      name: 'Featured game',
    })
    fireEvent.click(
      within(featured).getByRole('button', { name: /Add to wishlist/ }),
    )
    await waitFor(() => expect(add).toHaveBeenCalledWith('7', 'Featured One'))
    fireEvent.click(
      within(featured).getByRole('button', { name: /View in store/ }),
    )
    expect(open).toHaveBeenCalledWith('steam', '7', 'Featured One')
  })
})

describe('Wishlist (OB3)', () => {
  const wishlist = (extra: Partial<WishlistPage> = {}): WishlistPage => ({
    offline: false,
    notice: null,
    entries: [
      entry('wl-1', 'Zebra Game', { addedAt: 1, price: price(999, 1999, 50) }),
      entry('wl-2', 'Alpha Game', { addedAt: 3, price: price(2999) }),
      entry('wl-3', 'Wanted Game', {
        kind: 'wanted',
        id: 'game-g3',
        externalId: null,
        storeId: null,
        gameId: 'g3',
        addedAt: 2,
      }),
    ],
    ...extra,
  })
  const names = (list: HTMLElement) =>
    within(list)
      .getAllByRole('listitem')
      .map((r) => r.getAttribute('aria-label'))

  it('lists each game with its price and sale where Steam shares them, and the others plainly', async () => {
    configure()
    vi.spyOn(storeIpc, 'wishlist').mockResolvedValue(wishlist())
    show('/discover/wishlist')
    const list = await screen.findByRole('list', { name: 'Wishlist' })
    // Recently added first.
    expect(names(list)).toEqual(['Alpha Game', 'Wanted Game', 'Zebra Game'])
    const rows = within(list).getAllByRole('listitem')
    expect(within(rows[2]!).getByText('−50%')).toBeVisible()
    expect(within(rows[2]!).getByText('On sale on Steam')).toBeVisible()
    expect(within(rows[0]!).getByText('On Steam')).toBeVisible()
    expect(within(rows[1]!).getByText('See price in store')).toBeVisible()
    expect(
      within(rows[1]!).getByText('Marked Wanted in your library'),
    ).toBeVisible()
    expect(screen.getByText('3 games')).toBeVisible()
  })

  it('sorts by lowest price with unknown prices last, and by name', async () => {
    configure()
    vi.spyOn(storeIpc, 'wishlist').mockResolvedValue(wishlist())
    show('/discover/wishlist')
    const list = await screen.findByRole('list', { name: 'Wishlist' })
    fireEvent.click(screen.getByRole('button', { name: 'Sort' }))
    fireEvent.click(screen.getByRole('option', { name: /price/i }))
    expect(names(list)).toEqual(['Zebra Game', 'Alpha Game', 'Wanted Game'])
    fireEvent.click(screen.getByRole('button', { name: 'Sort' }))
    fireEvent.click(screen.getByRole('option', { name: /name|A to Z/i }))
    expect(names(list)[0]).toBe('Alpha Game')
  })

  it('View in store opens Steam, and Epic and GOG open their own search; none of it buys', async () => {
    const { open } = configure()
    vi.spyOn(storeIpc, 'wishlist').mockResolvedValue(wishlist())
    show('/discover/wishlist')
    const list = await screen.findByRole('list', { name: 'Wishlist' })
    const row = within(list)
      .getAllByRole('listitem')
      .find((r) => r.getAttribute('aria-label') === 'Zebra Game')!
    fireEvent.click(
      within(row).getByRole('button', { name: 'View in store ↗' }),
    )
    expect(open).toHaveBeenLastCalledWith('steam', '1', 'Zebra Game')
    fireEvent.click(
      within(row).getByRole('button', {
        name: 'Search Epic Games Store for Zebra Game',
      }),
    )
    expect(open).toHaveBeenLastCalledWith('epic', null, 'Zebra Game')
    fireEvent.click(
      within(row).getByRole('button', { name: 'Search GOG for Zebra Game' }),
    )
    expect(open).toHaveBeenLastCalledWith('gog', null, 'Zebra Game')
  })

  it('removes a game with Undo, which adds it back', async () => {
    configure()
    vi.spyOn(storeIpc, 'wishlist').mockResolvedValue(wishlist())
    const remove = vi.spyOn(storeIpc, 'remove').mockResolvedValue()
    const add = vi.spyOn(storeIpc, 'add').mockResolvedValue('wl-1')
    const done = vi.spyOn(toasts, 'done')
    show('/discover/wishlist')
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Remove Zebra Game from wishlist',
      }),
    )
    await waitFor(() => expect(remove).toHaveBeenCalledWith('wl-1'))
    await waitFor(() => expect(done).toHaveBeenCalled())
    const toast = done.mock.calls.at(-1)![0]
    expect(toast.title).toBe('Removed from wishlist')
    toast.action!.run()
    await waitFor(() => expect(add).toHaveBeenCalledWith('1', 'Zebra Game'))
  })

  it('explains once that Wanted is now part of the Wishlist (ST5)', async () => {
    configure()
    vi.spyOn(storeIpc, 'wishlist').mockResolvedValue(
      wishlist({ notice: { movedToBacklog: 2, keptOnWishlist: 1 } }),
    )
    const seen = vi.spyOn(storeIpc, 'noticeSeen').mockResolvedValue()
    show('/discover/wishlist')
    expect(
      await screen.findByText('Wanted is now part of your Wishlist.'),
    ).toBeVisible()
    expect(
      screen.getByText(/2 games you already own moved to Backlog/),
    ).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    await waitFor(() => expect(seen).toHaveBeenCalled())
  })

  it('says it is empty and offers the Store; says when prices are old', async () => {
    configure()
    vi.spyOn(storeIpc, 'wishlist').mockResolvedValue({
      entries: [],
      offline: false,
      notice: null,
    })
    const { unmount } = show('/discover/wishlist')
    expect(await screen.findByText('Your wishlist is empty.')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Open the Store' })).toBeVisible()
    unmount()
    vi.restoreAllMocks()
    configure()
    vi.spyOn(storeIpc, 'wishlist').mockResolvedValue(
      wishlist({ offline: true }),
    )
    show('/discover/wishlist')
    expect(
      await screen.findByText('Prices can’t be updated right now.'),
    ).toBeVisible()
  })
})
