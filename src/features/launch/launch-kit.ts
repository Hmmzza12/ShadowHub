import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { placeholderColour } from '@/features/library/cover-cache'
import {
  animateFromTo,
  animateTo,
  type MotionFinalState,
  type MotionOptions,
} from '@/features/motion/motion'
import { libraryIpc } from '@/lib/ipc'

/** The launch animations and the intro play in performance mode too, shortened by their own code. */
const ALWAYS = { duringPerformance: true } as const

/** Animates one element (when it is there) to a state. */
export function go(
  element: Element | null | undefined,
  final: MotionFinalState,
  options: MotionOptions = {},
) {
  if (element)
    return animateTo(element as HTMLElement, final, { ...ALWAYS, ...options })
  return Promise.resolve()
}

/** Starts an element in one state and animates it to another. */
export function fromTo(
  element: Element | null | undefined,
  from: MotionFinalState,
  to: MotionFinalState,
  options: MotionOptions = {},
) {
  if (element)
    return animateFromTo(element as HTMLElement, from, to, {
      ...ALWAYS,
      ...options,
    })
  return Promise.resolve()
}

export function all(root: ParentNode, selector: string) {
  return [...root.querySelectorAll<HTMLElement>(selector)]
}

/** A promise and the way to keep it. */
export function deferred() {
  let resolve: () => void = () => {}
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

export const wait = (ms: number) =>
  new Promise<void>((resolve) => window.setTimeout(resolve, ms))

/** One game as the animations draw it: its cover when it has one, else a colour of its own. */
export interface LaunchCover {
  id: string
  title: string
  coverId: string | null
  /** The cover's own colour (or a steady one made from its name): hex tiles and streaks use it. */
  colour: string
}

const PLACEHOLDERS: [string, string][] = [
  ['Ember Saga', '#d9542b'],
  ['Star Drift', '#4f46e5'],
  ['Hollow Tide', '#0e7490'],
  ['Neon Harbor', '#c026d3'],
  ['Iron Vale', '#78716c'],
  ['Frost Line', '#38bdf8'],
  ['Dust Lords', '#b45309'],
  ['Glass City', '#16a34a'],
  ['Sky Forge', '#dc2626'],
  ['Echo Run', '#6366f1'],
  ['Moon Atlas', '#7c3aed'],
  ['Red Meridian', '#b91c1c'],
]

/** Covers of the library's games, or twelve made-up ones when the library has none yet. */
export function useLaunchCovers(count = 40): {
  covers: LaunchCover[]
  /** The library's first page has come (or could not): Home is ready to show. */
  loaded: boolean
} {
  const games = useQuery({
    queryKey: ['launch', 'covers', count],
    queryFn: () => libraryIpc.page(0, count, 'all', ''),
    retry: false,
    staleTime: 60_000,
  })
  const real = (games.data?.items ?? [])
    .filter((game) => game.coverId)
    .map((game) => ({
      id: game.id,
      title: game.title,
      coverId: game.coverId ?? null,
      colour: placeholderColour([game.coverId], game.title),
    }))
  return {
    loaded: !games.isPending,
    covers:
      real.length >= 4
        ? real
        : PLACEHOLDERS.map(([title, colour], index) => ({
            id: `placeholder-${index}`,
            title,
            coverId: null,
            colour,
          })),
  }
}

/** Calls `end` once, when a run is cancelled (the component goes away). */
export function useCancelled() {
  const cancelled = useRef(false)
  useEffect(() => {
    cancelled.current = false
    return () => {
      cancelled.current = true
    }
  }, [])
  return cancelled
}
