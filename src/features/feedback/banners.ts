import { useSyncExternalStore } from 'react'
import { announce } from './announce'

/**
 * Persistent banners under the title bar. One shows at a time; the highest priority wins and the
 * rest come back when it clears. Priority (Batch B): problems › offline › uploads paused or near
 * quota › update ready. Amber banners never block anything, they explain.
 */

export const BANNER_PRIORITY = [
  'problem',
  'offline',
  'quota',
  'update',
] as const
export type BannerKind = (typeof BANNER_PRIORITY)[number]

export interface BannerAction {
  label: string
  run: () => void
  /** The banner's main action uses the accent; the rest are quiet. */
  primary?: boolean
}

interface BannerBase {
  /** Stable key such as "offline" or "source:steam"; showing the same id again replaces it. */
  id: string
  title: string
  actions?: BannerAction[]
}

/** A problem banner always names what still works ("Other stores are fine."). */
export type BannerInput =
  | (BannerBase & { kind: 'problem'; detail: string })
  | (BannerBase & { kind: Exclude<BannerKind, 'problem'>; detail?: string })

export type Banner = BannerInput & { order: number }

export interface BannerStore {
  show: (banner: BannerInput) => void
  clear: (id: string) => void
  subscribe: (listener: () => void) => () => void
  /** The one banner to show, or null. */
  getSnapshot: () => Banner | null
}

export function bannerText(banner: Pick<Banner, 'title' | 'detail'>) {
  return banner.detail ? `${banner.title}. ${banner.detail}` : banner.title
}

export function createBannerStore(): BannerStore {
  let all: Banner[] = []
  let current: Banner | null = null
  let order = 0
  const listeners = new Set<() => void>()

  function choose() {
    const next =
      [...all].sort(
        (a, b) =>
          BANNER_PRIORITY.indexOf(a.kind) - BANNER_PRIORITY.indexOf(b.kind) ||
          b.order - a.order,
      )[0] ?? null
    const changed =
      next?.id !== current?.id ||
      bannerText(next ?? { title: '' }) !== bannerText(current ?? { title: '' })
    current = next
    if (changed && next) announce(bannerText(next))
    for (const listener of listeners) listener()
  }

  return {
    show(banner) {
      all = [
        ...all.filter((b) => b.id !== banner.id),
        { ...banner, order: order++ },
      ]
      choose()
    },
    clear(id) {
      if (!all.some((b) => b.id === id)) return
      all = all.filter((b) => b.id !== id)
      choose()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => current,
  }
}

/** The app's banners. Screens call `banners.show({ id: 'offline', kind: 'offline', ... })`. */
export const banners = createBannerStore()

export function useBanner(store: BannerStore = banners) {
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  )
}
