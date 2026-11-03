import { useCallback, useRef, useState } from 'react'

/**
 * Busy state for an action button. While the action runs, or while something else makes it wait
 * (`blocked`, for example a sync settling before conflict choices are safe), the button says so:
 * `aria-busy` and `aria-disabled` are set and `label` holds the busy wording. The button stays
 * focusable (no `disabled`), and repeated presses are ignored instead of failing silently.
 */

export interface BusyOptions {
  /** Shown instead of the normal label while busy, for example "Checking…". */
  busyLabel?: string
  /** True while the action must wait for something outside it. */
  blocked?: boolean
}

export interface BusyAction<A extends unknown[], R> {
  busy: boolean
  /** Runs the action unless already busy; resolves to undefined when the press was ignored. */
  run: (...args: A) => Promise<R | undefined>
  /** The busy wording, or undefined when not busy. */
  label: string | undefined
  busyProps: { 'aria-busy'?: true; 'aria-disabled'?: true }
}

export function useBusyAction<A extends unknown[], R>(
  action: (...args: A) => Promise<R>,
  { busyLabel, blocked = false }: BusyOptions = {},
): BusyAction<A, R> {
  const [pending, setPending] = useState(false)
  const inFlight = useRef(false)
  const busy = pending || blocked

  const run = useCallback(
    async (...args: A) => {
      if (inFlight.current || blocked) return undefined
      inFlight.current = true
      setPending(true)
      try {
        return await action(...args)
      } finally {
        inFlight.current = false
        setPending(false)
      }
    },
    [action, blocked],
  )

  return {
    busy,
    run,
    label: busy ? busyLabel : undefined,
    busyProps: busy ? { 'aria-busy': true, 'aria-disabled': true } : {},
  }
}
