import { useCallback, useEffect, useState } from 'react'
import { playSound } from '@/features/sound/engine'
import { splashThen } from '@/features/motion/play-splash'
import { popFavoriteOver } from '@/features/motion/moments'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAppearance } from '@/features/appearance/appearance-context'
import { useController } from '@/features/controller/controller-context'
import { useGamesWithoutFolder } from '@/features/saves/missing-folders'
import { cloudIpc } from '@/lib/cloud-ipc'
import type {
  CouchSettings,
  TvLayout,
  TvLibraryStyle,
  TvTopBar,
} from '@/lib/couch-ipc'
import { libraryIpc, playIpc, type LibraryItem } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { emitAction } from '@/features/controller/input'
import { formatPlaytime, storeLabel } from '@/components/library/game-text'
import { gameFacts, useGameMetadata } from '@/features/details/details-data'
import { toasts } from '@/features/feedback/toast-queue'
import { LIBRARY_COUNTS_QUERY_KEY } from '@/lib/collections-ipc'
import { pulse } from './rumble'
import type { TvHint } from './tv-hints'
import { whileBusy } from '@/lib/poll'

/** Y on a focused game is Favorite on every TV screen; View / Create opens search. */
export const FAVORITE_HINT: TvHint = { action: 'favorite', label: 'Favorite' }
export const SEARCH_HINT: TvHint = { action: 'search', label: 'Search' }
/** LT and RT switch the top tabs on every TV screen (C3). */
export const PAGES_HINT: TvHint = {
  action: 'pageUp',
  label: 'Tabs',
  buttons: ['leftTrigger', 'rightTrigger'],
}

/** The five Home layouts, in the order the quick menu steps through them. */
export const TV_LAYOUTS: readonly (readonly [TvLayout, string])[] = [
  ['spotlight', 'Spotlight'],
  ['rows', 'Rows'],
  ['inspector', 'Inspector'],
  ['shelf', 'Shelf'],
  ['wall', 'Wall'],
]

export function layoutName(layout: TvLayout) {
  return TV_LAYOUTS.find(([id]) => id === layout)![1]
}

/** The layout `step` places on from this one (1 = next, -1 = previous), wrapping round. */
export function cycleLayout(layout: TvLayout, step: 1 | -1): TvLayout {
  const index = TV_LAYOUTS.findIndex(([id]) => id === layout)
  return TV_LAYOUTS[(index + step + TV_LAYOUTS.length) % TV_LAYOUTS.length]![0]
}

/** D44: each theme sets its own TV defaults; custom themes use Obsidian's. */
export function useTvDefaults(): {
  layout: TvLayout
  libraryStyle: TvLibraryStyle
  topBar: TvTopBar
} {
  const { appearance } = useAppearance()
  // D103: every theme opens with the centred icon bar (Obsidian, Aurora Graphite and Silver, Studio and Glass). Whoever
  // chose text tabs by hand keeps them: only an untouched (empty) choice follows this.
  const topBar: TvTopBar = 'icons'
  // Studio's TV Home is the big typographic list beside the art (STV1): the Inspector template.
  if (appearance.resolvedThemeId === 'studio')
    return { layout: 'inspector', libraryStyle: 'portrait', topBar }
  return appearance.resolvedThemeId === 'aurora'
    ? { layout: 'rows', libraryStyle: 'landscape', topBar }
    : { layout: 'spotlight', libraryStyle: 'portrait', topBar }
}

/** The stored TV choices with the theme's defaults filled in, and a way to change them. */
export function useTvSettings() {
  const { settings, save } = useController()
  const defaults = useTvDefaults()
  return {
    settings,
    layout: settings.tvLayout ?? defaults.layout,
    libraryStyle: settings.tvLibraryStyle ?? defaults.libraryStyle,
    topBar: settings.tvTopBar ?? defaults.topBar,
    landscapeFocus: settings.tvLandscapeFocus,
    save: (changes: Partial<CouchSettings>) =>
      save({ ...settings, ...changes }),
  }
}

/** HH:MM, updated on the minute. */
export function useClock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15_000)
    return () => clearInterval(timer)
  }, [])
  return now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** "Saves safe" unless a save folder can't be found or a Cloud copy is in conflict. */
export function useSavesBadge() {
  const gone = useGamesWithoutFolder().size
  const view = useQuery({
    queryKey: ['cloud', 'view'],
    queryFn: cloudIpc.view,
    retry: false,
    staleTime: 30_000,
  })
  const conflict = (view.data?.bindings ?? []).some(
    (binding) => binding.state === 'conflict',
  )
  if (gone) return gone === 1 ? 'Save folder missing' : 'Save folders missing'
  return conflict ? 'Save conflict' : 'Saves safe'
}

/** A short list of games for a TV row (newest data on each library revision). */
export function useTvGames(
  filter: string,
  limit = 24,
  sort: 'name' | 'recent' = filter === 'recent' ? 'recent' : 'name',
) {
  const client = useQueryClient()
  const revision = useQuery({
    queryKey: ['library', 'revision'],
    queryFn: libraryIpc.revision,
    refetchInterval: whileBusy(2_000),
    retry: false,
  })
  useEffect(() => {
    if (revision.data !== undefined)
      void client.invalidateQueries({ queryKey: ['library', 'tv'] })
  }, [client, revision.data])
  return useQuery({
    queryKey: ['library', 'tv', filter, limit, sort],
    queryFn: () =>
      libraryIpc.page(0, limit, filter, '', {
        sort,
        installedOnly: false,
      }),
    retry: false,
  })
}

/** Index of the first game whose title starts after the current letter (or before it). */
export function jumpIndex(items: LibraryItem[], from: number, step: 1 | -1) {
  const letter = (item: LibraryItem | undefined) =>
    (item?.title.trim()[0] ?? '').toLocaleUpperCase()
  const current = letter(items[from])
  if (step === 1) {
    const next = items.findIndex(
      (item, index) => index > from && letter(item) !== current,
    )
    return next < 0 ? null : next
  }
  // Back: the first game of the previous letter.
  let index = from
  while (index > 0 && letter(items[index - 1]) === current) index--
  if (index === 0) return null
  const previous = letter(items[index - 1])
  while (index > 0 && letter(items[index - 1]) === previous) index--
  return index
}

/** The selected art of one kind for a game, from its details (cached per game). */
export function useArt(gameId: string | undefined, kind: 'hero' | 'logo') {
  const details = useQuery({
    queryKey: ['metadata', 'details', gameId],
    queryFn: () => metadataIpc.details(gameId!),
    enabled: !!gameId,
    retry: false,
    staleTime: 60_000,
  })
  return (
    details.data?.artwork?.find(
      (art) => art.kind === kind && art.selected && art.relativePath,
    )?.id ?? null
  )
}

/** X on a focused game in `items` plays it (the hint bar says so). */
export function usePlayFocused(
  items: LibraryItem[],
  open: (game: LibraryItem) => void,
) {
  useEffect(() => {
    const play = (event: Event) => {
      if ((event as CustomEvent).detail !== 'options') return
      const id = (document.activeElement as HTMLElement | null)?.dataset.gameId
      const target = items.find((item) => item.id === id)
      if (!target) return
      event.preventDefault()
      void quickPlay(target, () => open(target))
    }
    window.addEventListener('tv-action', play)
    return () => window.removeEventListener('tv-action', play)
  })
}

/** LB/RB step through a screen's filters instead of the nav tabs. */
export function useFilterCycle<T extends string>(
  filters: readonly (readonly [T, string])[],
  filter: T,
  setFilter: (filter: T) => void,
) {
  useEffect(() => {
    const onTab = (event: Event) => {
      event.preventDefault()
      const step = (event as CustomEvent<1 | -1>).detail
      const index = filters.findIndex(([id]) => id === filter)
      setFilter(filters[(index + step + filters.length) % filters.length]![0])
    }
    window.addEventListener('tv-tab', onTab)
    return () => window.removeEventListener('tv-tab', onTab)
  })
}

/** Store, first genre and playtime for a game's hero line. */
export function useHeroFacts(game: LibraryItem | null) {
  const metadata = useGameMetadata(game?.id ?? '')
  const facts = gameFacts(game ? metadata.data : undefined)
  const meta = game
    ? [
        storeLabel(game),
        facts.genres[0] ?? null,
        game.playedMs ? `${formatPlaytime(game.playedMs)} played` : null,
      ].filter(Boolean)
    : []
  return { facts, meta: meta.join(' · ') }
}

/** Y on a focused game anywhere in TV mode adds it to Favorites or takes it out. */
export function useToggleFavorite() {
  const client = useQueryClient()
  return useCallback(
    async (gameId: string) => {
      const details = await client.fetchQuery({
        queryKey: ['metadata', 'details', gameId],
        queryFn: () => metadataIpc.details(gameId),
        staleTime: 0,
      })
      const favorite = !(details.collection?.favorite ?? false)
      await metadataIpc.collection(
        {
          gameId,
          favorite,
          status: details.collection?.status ?? null,
          hidden: details.collection?.hidden ?? false,
          updatedAt: details.collection?.updatedAt ?? 0,
        },
        details.revision,
      )
      void client.invalidateQueries({ queryKey: ['metadata'] })
      void client.invalidateQueries({ queryKey: ['library'] })
      void client.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
      if (favorite) {
        playSound('favorite')
        // D90: the star pops over the art of the game that was pressed (the focused tile when it is that game).
        const focused =
          document.activeElement?.closest<HTMLElement>('[data-game-id]')
        const tile =
          focused?.dataset.gameId === gameId
            ? focused
            : document.querySelector<HTMLElement>(
                `[data-game-id="${CSS.escape(gameId)}"]`,
              )
        void popFavoriteOver(
          tile?.querySelector('.tv-cover__art, .tv-landscape__art') ?? null,
        )
      }
      toasts.done({
        title: favorite ? 'Added to Favorites' : 'Removed from Favorites',
        detail: details.title,
      })
    },
    [client],
  )
}

/** Whether focus is inside the elements matching `selector` (for hints that follow focus). */
export function useFocusWithin(selector: string) {
  const [inside, setInside] = useState(false)
  useEffect(() => {
    const update = () => setInside(!!document.activeElement?.closest(selector))
    queueMicrotask(update)
    document.addEventListener('focusin', update)
    return () => document.removeEventListener('focusin', update)
  }, [selector])
  return inside
}

/** Starts a game that has one way to launch; otherwise opens its details to choose. */
export async function quickPlay(
  game: LibraryItem,
  openDetails: () => void,
): Promise<void> {
  const usable = (await playIpc.choices(game.id)).filter((c) => c.available)
  if (usable.length === 1) {
    await splashThen(game.title, () =>
      playIpc.launch(game.id, usable[0]!.associationId),
    )
    pulse('confirm')
  } else openDetails()
}

export function playedFor(game: LibraryItem) {
  if (!game.playedMs) return 'Not played yet'
  const hours = Math.floor(game.playedMs / 3_600_000)
  if (hours < 1) {
    const minutes = Math.max(1, Math.floor(game.playedMs / 60_000))
    return `Played for ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
  }
  return `Played for ${hours} ${hours === 1 ? 'hour' : 'hours'}`
}

/** Opens the quick menu as if ≡ had been pressed. */
export function openQuickMenu() {
  emitAction('menu')
}
