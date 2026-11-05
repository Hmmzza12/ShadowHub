import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAppearance } from '@/features/appearance/appearance-context'
import { useController } from '@/features/controller/controller-context'
import { cloudIpc } from '@/lib/cloud-ipc'
import type { CouchSettings, TvLayout, TvLibraryStyle } from '@/lib/couch-ipc'
import { libraryIpc, playIpc, type LibraryItem } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { emitAction } from '@/features/controller/input'
import { pulse } from './rumble'

/** D44: each theme sets its own TV defaults; custom themes use Obsidian's. */
export function useTvDefaults(): {
  layout: TvLayout
  libraryStyle: TvLibraryStyle
} {
  const { appearance } = useAppearance()
  return appearance.resolvedThemeId === 'aurora'
    ? { layout: 'rows', libraryStyle: 'landscape' }
    : { layout: 'spotlight', libraryStyle: 'portrait' }
}

/** The stored TV choices with the theme's defaults filled in, and a way to change them. */
export function useTvSettings() {
  const { settings, save } = useController()
  const defaults = useTvDefaults()
  return {
    settings,
    // Part A builds Spotlight and Rows; the other layouts arrive in part B.
    layout: (settings.tvLayout === 'rows' || settings.tvLayout === 'spotlight'
      ? settings.tvLayout
      : defaults.layout) as 'spotlight' | 'rows',
    libraryStyle: settings.tvLibraryStyle ?? defaults.libraryStyle,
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

/** "Saves safe" unless a Cloud copy is in conflict. */
export function useSavesBadge() {
  const view = useQuery({
    queryKey: ['cloud', 'view'],
    queryFn: cloudIpc.view,
    retry: false,
    staleTime: 30_000,
  })
  const conflict = (view.data?.bindings ?? []).some(
    (binding) => binding.state === 'conflict',
  )
  return conflict ? 'Save conflict' : 'Saves safe'
}

/** A short list of games for a TV row (newest data on each library revision). */
export function useTvGames(filter: string, limit = 24) {
  const client = useQueryClient()
  const revision = useQuery({
    queryKey: ['library', 'revision'],
    queryFn: libraryIpc.revision,
    refetchInterval: 2_000,
    retry: false,
  })
  useEffect(() => {
    if (revision.data !== undefined)
      void client.invalidateQueries({ queryKey: ['library', 'tv'] })
  }, [client, revision.data])
  return useQuery({
    queryKey: ['library', 'tv', filter, limit],
    queryFn: () =>
      libraryIpc.page(0, limit, filter, '', {
        sort: filter === 'recent' ? 'recent' : 'name',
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

/** Starts a game that has one way to launch; otherwise opens its details to choose. */
export async function quickPlay(
  game: LibraryItem,
  openDetails: () => void,
): Promise<void> {
  const usable = (await playIpc.choices(game.id)).filter((c) => c.available)
  if (usable.length === 1) {
    await playIpc.launch(game.id, usable[0]!.associationId)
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
