import { useEffect, useMemo, useRef, useState } from 'react'
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import {
  isDecoded,
  keepDecoded,
  placeholderColour,
} from '@/features/library/cover-cache'
import {
  animateTo,
  applyFinalState,
  motionAllowed,
  type MotionFinalState,
  type MotionOptions,
} from '@/features/motion/motion'
import { libraryIpc } from '@/lib/ipc'
import { launchIpc } from '@/lib/launch-ipc'
import { metadataIpc } from '@/lib/metadata-ipc'

/** The launch animations and the intro play in performance mode too, shortened by their own code. */
const ALWAYS = { duringPerformance: true } as const

/**
 * Animates one element (when it is there) to a state. A delayed animation is not created until it is due: Anime.js
 * replaces an earlier animation of the same property on the same element the moment a later one is created, even a
 * delayed one, so "fade in at 0.3 s" and "fade out at 2.5 s" made together left the element at its first value
 * for ever (the intro's scenes never showed). Created when due, the second starts from where the first ended.
 */
export function go(
  element: Element | null | undefined,
  final: MotionFinalState,
  options: MotionOptions = {},
) {
  if (!element) return Promise.resolve()
  const target = element as HTMLElement
  const { delay = 0, ...rest } = options
  if (delay <= 0) return animateTo(target, final, { ...ALWAYS, ...rest })
  return wait(delay).then(() =>
    target.isConnected
      ? animateTo(target, final, { ...ALWAYS, ...rest })
      : undefined,
  )
}

/** Starts an element in one state and animates it to another (the `from` state is in place at once). */
export function fromTo(
  element: Element | null | undefined,
  from: MotionFinalState,
  to: MotionFinalState,
  options: MotionOptions = {},
) {
  if (!element) return Promise.resolve()
  const target = element as HTMLElement
  const { delay = 0, ...rest } = options
  if (!motionAllowed(rest.duringGame, ALWAYS.duringPerformance)) {
    applyFinalState(target, to)
    return Promise.resolve()
  }
  applyFinalState(target, from)
  return go(target, to, { ...rest, delay })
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

/** How many pictures are asked for (the animations repeat them), and how long they are given. */
const PICTURES = 16
const GIVE_UP_MS = 1200
/** Covers that are enough to start with. */
const ENOUGH = 12
/** However the library answers, the animation starts by now with what it has. */
const LATE_MS = 1500

interface WantedCover {
  id: string
  title: string
  coverId: string
}

/** The library's games that have a cover, in the order the library lists them. */
function withCovers(
  games: { id: string; title: string; coverId?: string | null }[],
): WantedCover[] {
  return games
    .filter((game) => game.coverId)
    .slice(0, PICTURES)
    .map((game) => ({ id: game.id, title: game.title, coverId: game.coverId! }))
}

/**
 * Asks for these covers through the app's own picture cache (the library's: the files already downloaded to this
 * PC, never an address on the web), decodes them, and answers with the games whose picture is really ready. It does
 * not wait for all of them: a dozen is enough (the animations repeat what they have), and no longer than the
 * deadline. The pictures are asked for straight away, not behind the library's own tiles, under the same query
 * key, so the library finds them here too.
 */
async function loadPictures(client: QueryClient, wanted: WantedCover[]) {
  const enough = Math.min(ENOUGH, wanted.length)
  let ready = 0
  const gate = deferred()
  if (enough === 0) gate.resolve()
  void Promise.all(
    wanted.map(async (game) => {
      try {
        const data = await client.fetchQuery({
          queryKey: ['artwork', game.coverId],
          queryFn: () => metadataIpc.image(game.coverId),
          staleTime: Infinity,
          gcTime: 5 * 60_000,
        })
        await keepDecoded(game.coverId, data)
        if (isDecoded(game.coverId) && ++ready >= enough) gate.resolve()
      } catch {
        // This one is left out below.
      }
    }),
  ).then(() => gate.resolve())
  await Promise.race([gate.promise, wait(GIVE_UP_MS)])
  return wanted.filter((game) => isDecoded(game.coverId))
}

/**
 * Resolves when the app has gone quiet behind the animation: nothing is being fetched and two frames have painted
 * without anything new (the library has mounted and laid out), or after `maxMs` whatever is going on. The flare waits
 * for this, so the heavy work of mounting Home never lands in the middle of the bloom.
 */
export async function quiet(client: QueryClient, maxMs: number) {
  const end = performance.now() + maxMs
  let still = 0
  while (performance.now() < end && still < 3) {
    await wait(100)
    still = client.isFetching() === 0 ? still + 1 : 0
  }
  // Two painted frames (a window nobody can see paints none: never wait more than a moment for one).
  for (let frame = 0; frame < 2; frame++)
    await Promise.race([
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
      wait(100),
    ])
}

function placeholders(): LaunchCover[] {
  return PLACEHOLDERS.map(([title, colour], index) => ({
    id: `placeholder-${index}`,
    title,
    coverId: null,
    colour,
  }))
}

/**
 * Covers of the library's games, loaded and decoded before an animation uses them (so a tile never starts empty and
 * grows its picture later), or twelve made-up ones when the library has none yet. Fewer than a dozen real covers are
 * simply repeated by the animations. `settled`: the covers are final, and the animation may start.
 */
export function useLaunchCovers(): {
  covers: LaunchCover[]
  settled: boolean
} {
  const client = useQueryClient()
  const games = useQuery({
    queryKey: ['launch', 'covers'],
    queryFn: () => libraryIpc.page(0, 40, 'all', ''),
    retry: false,
    staleTime: 60_000,
  })
  const [loaded, setLoaded] = useState<{
    key: string
    covers: LaunchCover[]
  } | null>(null)
  const [late, setLate] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setLate(true), LATE_MS)
    return () => window.clearTimeout(timer)
  }, [])
  const wanted = useMemo(
    () => withCovers(games.data?.items ?? []),
    [games.data],
  )
  const key = wanted.map((game) => game.coverId).join(',')
  const asked = !games.isPending
  useEffect(() => {
    if (!asked) return
    let live = true
    void loadPictures(client, wanted).then((ready) => {
      console.info(
        `[launch] covers loaded: ${ready.length} of ${wanted.length}`,
      )
      void launchIpc
        .trace('covers', ready.length, wanted.length)
        .catch(() => undefined)
      if (!live) return
      setLoaded({
        key,
        covers: ready.map((game) => ({
          id: game.id,
          title: game.title,
          coverId: game.coverId,
          // Learnt from the decoded picture just now; a steady colour made from the name until then.
          colour: placeholderColour([game.coverId], game.title),
        })),
      })
    })
    return () => {
      live = false
    }
  }, [asked, client, key, wanted])
  const done = loaded && loaded.key === key ? loaded.covers : null
  return {
    covers: done && done.length > 0 ? done : placeholders(),
    settled: (asked && done !== null) || late,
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
