import { useSyncExternalStore } from 'react'
import { announce } from './announce'

/**
 * Toasts confirm completed async actions only ("Snapshot created", "Sync done"). Errors that need
 * action stay inline or in a banner, so there is deliberately no error toast.
 */

export interface Toast {
  id: number
  message: string
}

export interface ToastQueueOptions {
  /** How many toasts show at once; the rest wait. */
  maxVisible?: number
  /** Milliseconds a toast stays before it leaves on its own. */
  duration?: number
}

export interface ToastQueue {
  done: (message: string, options?: { duration?: number }) => number
  dismiss: (id: number) => void
  /** Holds the queue: nothing new shows and nothing expires (used while a game runs). */
  pause: () => void
  resume: () => void
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => readonly Toast[]
}

interface Entry extends Toast {
  duration: number
  remaining: number
  startedAt: number | null
  timer: ReturnType<typeof setTimeout> | null
}

export function createToastQueue({
  maxVisible = 3,
  duration = 5000,
}: ToastQueueOptions = {}): ToastQueue {
  let visible: Entry[] = []
  let waiting: Entry[] = []
  let snapshot: readonly Toast[] = []
  let paused = false
  let nextId = 1
  const listeners = new Set<() => void>()

  function publish() {
    snapshot = visible.map(({ id, message }) => ({ id, message }))
    for (const listener of listeners) listener()
  }

  function start(entry: Entry) {
    if (paused) return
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
      announce(entry.message)
      start(entry)
    }
  }

  function done(message: string, options: { duration?: number } = {}) {
    const text = message.trim()
    const same = [...visible, ...waiting].find(
      (entry) => entry.message === text,
    )
    if (same) {
      stop(same)
      same.remaining = same.duration
      if (visible.includes(same)) start(same)
      return same.id
    }
    const ms = options.duration ?? duration
    const entry: Entry = {
      id: nextId++,
      message: text,
      duration: ms,
      remaining: ms,
      startedAt: null,
      timer: null,
    }
    waiting = [...waiting, entry]
    fill()
    publish()
    return entry.id
  }

  function dismiss(id: number) {
    const shown = visible.find((entry) => entry.id === id)
    if (shown) {
      stop(shown)
      visible = visible.filter((entry) => entry !== shown)
    } else {
      waiting = waiting.filter((entry) => entry.id !== id)
    }
    fill()
    publish()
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
    fill()
    publish()
  }

  return {
    done,
    dismiss,
    pause,
    resume,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => snapshot,
  }
}

/** The app's queue. Screens call `toasts.done("Snapshot created")`. */
export const toasts = createToastQueue()

export function useToasts(queue: ToastQueue = toasts) {
  return useSyncExternalStore(
    queue.subscribe,
    queue.getSnapshot,
    queue.getSnapshot,
  )
}
