import { useSyncExternalStore } from 'react'
import { announce } from './announce'

/**
 * Toasts confirm finished actions only ("Backup complete", "20 games hidden"). Problems never use
 * a toast: they stay as a banner or on the item, so there is deliberately no error toast.
 * Batch B (Feedback.html, locked 2026-11-03).
 */

/** Dot colour: the saves colour for "your saves are safe", the text colour otherwise. */
export type ToastTone = 'saves' | 'neutral'

/** An achievement unlock is a small card of its own (D54), not a plain confirmation. */
export type ToastVariant = 'achievement'

/**
 * What a toast is about, for Shadow Mode's toasts (design 10): its icon and colour. A toast with none is worked out
 * from its variant and tone: an achievement card is an achievement, a "saves" toast a backup, the rest "saved".
 * Only an error is new: it stays 6 s and has the error sound.
 */
export type ToastKind =
  'saved' | 'backup' | 'achievement' | 'rare' | 'controller' | 'error'

export interface ToastAction {
  label: string
  run: () => void
}

export interface ToastInput {
  title: string
  detail?: string
  tone?: ToastTone
  /** For example Undo. Toasts with an action stay longer; the same action is also on the item. */
  action?: ToastAction
  /** Milliseconds; defaults to 5 s, or 10 s with an action. */
  duration?: number
  variant?: ToastVariant
  kind?: ToastKind
}

export interface Toast {
  id: number
  title: string
  detail?: string
  tone: ToastTone
  action?: ToastAction
  variant?: ToastVariant
  /** How long it stays, in milliseconds (the timer line under a toast with an action shows it). */
  duration?: number
  kind: ToastKind
}

export interface ToastQueueOptions {
  /** How many toasts show at once; the rest wait. */
  maxVisible?: number
  duration?: number
  actionDuration?: number
}

export interface ToastQueue {
  done: (toast: ToastInput) => number
  dismiss: (id: number) => void
  /** Keeps one toast on screen while it is hovered or focused. */
  hold: (id: number) => void
  release: (id: number) => void
  /** Holds the whole queue while a game runs: nothing shows and nothing expires. */
  pause: () => void
  /** Ends the hold. Toasts that arrived meanwhile come back as one summary. */
  resume: () => void
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => readonly Toast[]
}

interface Entry extends Toast {
  key: string
  duration: number
  remaining: number
  startedAt: number | null
  timer: ReturnType<typeof setTimeout> | null
  held: boolean
}

export function toastText(toast: Pick<Toast, 'title' | 'detail'>) {
  return toast.detail ? `${toast.title}. ${toast.detail}` : toast.title
}

export function createToastQueue({
  // Design 10: two at a time, the newest at the bottom; the rest wait their turn.
  maxVisible = 2,
  duration = 5000,
  actionDuration = 10_000,
}: ToastQueueOptions = {}): ToastQueue {
  let visible: Entry[] = []
  let waiting: Entry[] = []
  let heldForGame: Entry[] = []
  let snapshot: readonly Toast[] = []
  let paused = false
  let nextId = 1
  const listeners = new Set<() => void>()

  function publish() {
    snapshot = visible.map(
      ({ id, title, detail, tone, action, variant, kind, duration }) => ({
        id,
        title,
        detail,
        tone,
        action,
        variant,
        kind,
        duration,
      }),
    )
    for (const listener of listeners) listener()
  }

  function start(entry: Entry) {
    if (paused || entry.held || entry.timer) return
    entry.startedAt = Date.now()
    entry.timer = setTimeout(() => dismiss(entry.id), entry.remaining)
  }

  function stop(entry: Entry) {
    if (entry.timer) clearTimeout(entry.timer)
    if (entry.startedAt !== null) {
      entry.remaining = Math.max(
        0,
        entry.remaining - (Date.now() - entry.startedAt),
      )
    }
    entry.timer = null
    entry.startedAt = null
  }

  function fill() {
    while (!paused && visible.length < maxVisible && waiting.length > 0) {
      const entry = waiting.shift()!
      visible = [...visible, entry]
      announce(toastText(entry))
      start(entry)
    }
  }

  function entry(toast: ToastInput): Entry {
    const title = toast.title.trim()
    const detail = toast.detail?.trim() || undefined
    const kind: ToastKind =
      toast.kind ??
      (toast.variant === 'achievement'
        ? 'achievement'
        : toast.tone === 'saves'
          ? 'backup'
          : 'saved')
    // Shadow Mode's toasts stay 4 s (an error 6 s); the desktop's keep their 5 s.
    const inShadowMode =
      typeof window !== 'undefined' && window.location.hash.startsWith('#/tv')
    const ms =
      toast.duration ??
      (toast.action
        ? actionDuration
        : kind === 'error'
          ? 6000
          : inShadowMode
            ? 4000
            : duration)
    return {
      kind,
      id: nextId++,
      key: `${title}\u0000${detail ?? ''}`,
      title,
      detail,
      tone: toast.tone ?? 'neutral',
      action: toast.action,
      variant: toast.variant,
      duration: ms,
      remaining: ms,
      startedAt: null,
      timer: null,
      held: false,
    }
  }

  function done(toast: ToastInput) {
    const next = entry(toast)
    if (paused) {
      heldForGame = [...heldForGame, next]
      return next.id
    }
    const same = [...visible, ...waiting].find((e) => e.key === next.key)
    if (same) {
      stop(same)
      same.remaining = same.duration
      if (visible.includes(same)) start(same)
      return same.id
    }
    waiting = [...waiting, next]
    fill()
    publish()
    return next.id
  }

  function dismiss(id: number) {
    const shown = visible.find((e) => e.id === id)
    if (shown) {
      stop(shown)
      visible = visible.filter((e) => e !== shown)
    } else {
      waiting = waiting.filter((e) => e.id !== id)
    }
    fill()
    publish()
  }

  function hold(id: number) {
    const shown = visible.find((e) => e.id === id)
    if (!shown || shown.held) return
    stop(shown)
    shown.held = true
  }

  function release(id: number) {
    const shown = visible.find((e) => e.id === id)
    if (!shown || !shown.held) return
    shown.held = false
    start(shown)
  }

  function pause() {
    if (paused) return
    paused = true
    visible.forEach(stop)
  }

  function resume() {
    if (!paused) return
    paused = false
    visible.forEach(start)
    const held = heldForGame
    heldForGame = []
    if (held.length === 1) {
      waiting = [...waiting, held[0]!]
    } else if (held.length > 1) {
      const titles = [...new Set(held.map((e) => e.title))]
      const shown = titles.slice(0, 2).join(' · ')
      waiting = [
        ...waiting,
        entry({
          title: `${held.length} updates while you played`,
          detail:
            titles.length > 2
              ? `${shown} and ${titles.length - 2} more`
              : shown,
          tone: held.every((e) => e.tone === 'saves') ? 'saves' : 'neutral',
        }),
      ]
    }
    fill()
    publish()
  }

  return {
    done,
    dismiss,
    hold,
    release,
    pause,
    resume,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => snapshot,
  }
}

/** The app's queue. Screens call `toasts.done({ title: 'Backup complete', ... })`. */
export const toasts = createToastQueue()

export function useToasts(queue: ToastQueue = toasts) {
  return useSyncExternalStore(
    queue.subscribe,
    queue.getSnapshot,
    queue.getSnapshot,
  )
}
