import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { artPickerIpc, type ArtworkPreferences } from '@/lib/art-picker-ipc'
import { coverUrl } from '@/features/library/cover-cache'

/**
 * A game's Wide or Square pick as an object URL (null when none was picked): Wide drives Aurora's landscape
 * cards, Square the profile's favourite games (Round 3C).
 */
export function useVariantArt(gameId: string, kind: 'wide' | 'square') {
  // One list for the whole library, so a tile asks for its picture only when it has one.
  const games = useQuery({
    queryKey: ['artwork', 'variants', kind],
    queryFn: () => artPickerIpc.variantGames(kind),
    staleTime: 5 * 60_000,
    retry: false,
  })
  const has = games.data?.includes(gameId) ?? false
  const bytes = useQuery({
    queryKey: ['artwork', 'variant', gameId, kind],
    queryFn: () => artPickerIpc.variantBytes(gameId, kind),
    enabled: has,
    staleTime: 5 * 60_000,
    retry: false,
  })
  return useObjectUrl(bytes.data, 'image/png')
}

/**
 * An object URL for some bytes, valid for as long as anything shows it: the library's own address for those
 * bytes, let go only once the bytes are. (An address revoked by an effect clean-up while its image was still
 * on screen turned Wide picks into broken images: React runs clean-ups while a tile stays, in development.)
 */
export function useObjectUrl(bytes: ArrayBuffer | undefined, type: string) {
  return bytes && bytes.byteLength > 0 ? coverUrl(bytes, type) : null
}

export function useArtworkPreferences() {
  return useQuery({
    queryKey: ['artwork', 'preferences'],
    queryFn: artPickerIpc.preferences,
    staleTime: Infinity,
    retry: false,
  })
}

/** Battery saver, as far as the page can tell: on battery and at a fifth or less. */
export function useBatterySaver() {
  const [low, setLow] = useState(false)
  useEffect(() => {
    const nav = navigator as Navigator & {
      getBattery?: () => Promise<{
        charging: boolean
        level: number
        addEventListener: (type: string, listener: () => void) => void
        removeEventListener: (type: string, listener: () => void) => void
      }>
    }
    if (!nav.getBattery) return
    let battery: Awaited<
      ReturnType<NonNullable<typeof nav.getBattery>>
    > | null = null
    const check = () =>
      setLow(!!battery && !battery.charging && battery.level <= 0.2)
    let gone = false
    void nav
      .getBattery()
      .then((found) => {
        if (gone) return
        battery = found
        check()
        found.addEventListener('chargingchange', check)
        found.addEventListener('levelchange', check)
      })
      .catch(() => {})
    return () => {
      gone = true
      battery?.removeEventListener('chargingchange', check)
      battery?.removeEventListener('levelchange', check)
    }
  }, [])
  return low
}

/**
 * Whether animated art may move now: never with the "Never" setting, in Performance mode or on battery
 * saver; always with "Always"; on hover or focus otherwise.
 */
export function animationAllowed(
  preferences: ArtworkPreferences | undefined,
  engaged: boolean,
  constrained: boolean,
) {
  const mode = preferences?.animated ?? 'hover'
  if (constrained || mode === 'never') return false
  return mode === 'always' || engaged
}

/** Performance mode (the appearance provider marks it on the page root). */
export function usePerformanceMode() {
  const read = () => document.documentElement.dataset.performance === 'on'
  const [on, setOn] = useState(read)
  useEffect(() => {
    const observer = new MutationObserver(() => setOn(read()))
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-performance'],
    })
    return () => observer.disconnect()
  }, [])
  return on
}
