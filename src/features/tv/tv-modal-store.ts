import { useSyncExternalStore } from 'react'

/**
 * Shadow Mode's modals (design 10): a popup that needs an answer. The screen behind blurs and dims, the buttons are
 * big, A confirms, B cancels, and focus starts on the safe choice, never on a destructive one. Lists stack up and
 * down. Nothing else asks a question in Shadow Mode: no native Windows dialog, no browser alert or confirm, no small
 * dropdown, no hover tip, no right-click menu.
 */

export interface TvModalButton {
  id: string
  label: string
  /** Red text; never focused first, never what A does by default. */
  tone?: 'danger' | 'primary'
  /** Where focus starts (default: the first button that is not dangerous). */
  safe?: boolean
}

export interface TvModalOption {
  id: string
  label: string
  hint?: string
}

export interface TvModalSpec {
  title: string
  body?: string
  icon?: { glyph: string; tone: 'danger' | 'info' | 'ok' }
  /** Buttons side by side (←→). The first is the cancel / safe one and carries the B glyph. */
  buttons?: TvModalButton[]
  /** Or a list of options stacked (↑↓), with the current one marked. */
  options?: TvModalOption[]
  selected?: string
}

export interface Entry {
  spec: TvModalSpec
  resolve: (id: string | null) => void
}
let queue: Entry[] = []
/** Where a modal waits in the queue (it keys the card, so the next one starts afresh). */
export const queueIndex = (entry: Entry) => queue.indexOf(entry)
let snapshot: Entry | null = null
const listeners = new Set<() => void>()
const emit = () => {
  snapshot = queue[0] ?? null
  listeners.forEach((listener) => listener())
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const tvModal = {
  /** Asks; the answer is the id of the button (or option) chosen, or null when it was cancelled (B). */
  ask(spec: TvModalSpec): Promise<string | null> {
    return new Promise((resolve) => {
      queue = [...queue, { spec, resolve }]
      emit()
    })
  },
  /** A list of options to pick one from; the replacement for a small dropdown. */
  pick(spec: Omit<TvModalSpec, 'buttons'>): Promise<string | null> {
    return tvModal.ask({ ...spec })
  },
  /** "Choosing a file needs the desktop": true when the person wants to switch to it. */
  async needsDesktop(
    what = 'Picking a picture or a game file',
    title = 'Choosing a file needs the desktop',
    how = 'works with a mouse',
  ): Promise<boolean> {
    const answer = await tvModal.ask({
      icon: { glyph: '🖥', tone: 'info' },
      title,
      body: `${what} ${how}. Switch to the desktop to finish, then come back.`,
      buttons: [
        { id: 'stay', label: 'Stay here' },
        { id: 'switch', label: 'Switch to desktop', tone: 'primary' },
      ],
    })
    return answer === 'switch'
  },
  /** For tests and teardown: answers whatever is open with a cancel. */
  closeAll() {
    const open = queue
    queue = []
    emit()
    open.forEach((entry) => entry.resolve(null))
  },
}

export const useModal = () => useSyncExternalStore(subscribe, () => snapshot)
/** Whether a modal is open: the screen under it is inert. */
export const useTvModalOpen = () => useModal() !== null

export function finish(entry: Entry, id: string | null) {
  queue = queue.filter((one) => one !== entry)
  emit()
  entry.resolve(id)
}
