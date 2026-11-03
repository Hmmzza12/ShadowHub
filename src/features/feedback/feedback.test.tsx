import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useBusyAction } from './busy'
import { announce, clearAnnouncements } from './announce'
import { LiveRegion } from './live-region'
import { createToastQueue, useToasts, type ToastQueue } from './toast-queue'

function region(politeness: 'polite' | 'assertive') {
  return document.querySelector(`[aria-live="${politeness}"]`)!
}

describe('live region', () => {
  afterEach(() => act(() => clearAnnouncements()))

  it('announces politely by default and assertively on request', () => {
    render(<LiveRegion />)
    act(() => announce('Snapshot created'))
    expect(region('polite')).toHaveTextContent('Snapshot created')
    expect(region('assertive')).toBeEmptyDOMElement()

    act(() => announce('Save conflict needs a choice', 'assertive'))
    expect(region('assertive')).toHaveTextContent(
      'Save conflict needs a choice',
    )
  })

  it('re-announces the same text as a new node and ignores blank text', () => {
    render(<LiveRegion />)
    act(() => announce('Sync done'))
    const first = region('polite').firstElementChild
    act(() => announce('Sync done'))
    expect(region('polite').firstElementChild).not.toBe(first)
    act(() => announce('   '))
    expect(region('polite')).toHaveTextContent('Sync done')
  })

  it('stays visually hidden and adds no status or alert role', () => {
    const { container } = render(<LiveRegion />)
    expect(container.firstElementChild).toHaveClass('sr-only')
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('toast queue', () => {
  let queue: ToastQueue
  const messages = () => queue.getSnapshot().map((toast) => toast.message)

  beforeEach(() => {
    vi.useFakeTimers()
    queue = createToastQueue({ maxVisible: 2, duration: 1000 })
  })
  afterEach(() => {
    vi.useRealTimers()
    act(() => clearAnnouncements())
  })

  it('shows up to the limit, queues the rest and expires each on its own', () => {
    queue.done('Saved')
    queue.done('Snapshot created')
    queue.done('Sync done')
    expect(messages()).toEqual(['Saved', 'Snapshot created'])

    vi.advanceTimersByTime(1000)
    expect(messages()).toEqual(['Sync done'])
    vi.advanceTimersByTime(1000)
    expect(messages()).toEqual([])
  })

  it('restarts a repeated message instead of stacking it', () => {
    const id = queue.done('Saved')
    vi.advanceTimersByTime(800)
    expect(queue.done('Saved')).toBe(id)
    vi.advanceTimersByTime(800)
    expect(messages()).toEqual(['Saved'])
    vi.advanceTimersByTime(200)
    expect(messages()).toEqual([])
  })

  it('dismisses by id and promotes the next waiting toast', () => {
    const first = queue.done('One')
    queue.done('Two')
    queue.done('Three')
    queue.dismiss(first)
    expect(messages()).toEqual(['Two', 'Three'])
  })

  it('holds everything while paused and keeps the remaining time', () => {
    queue.done('Saved')
    vi.advanceTimersByTime(600)
    queue.pause()
    queue.done('Sync done')
    queue.done('Restored')
    vi.advanceTimersByTime(10_000)
    expect(messages()).toEqual(['Saved'])

    queue.resume()
    expect(messages()).toEqual(['Saved', 'Sync done'])
    vi.advanceTimersByTime(400)
    expect(messages()).toEqual(['Sync done', 'Restored'])
  })

  it('announces each toast politely when it appears', () => {
    render(<LiveRegion />)
    act(() => {
      queue.done('One')
      queue.done('Two')
      queue.done('Three')
    })
    expect(region('polite')).toHaveTextContent('Two')
    act(() => vi.advanceTimersByTime(1000))
    expect(region('polite')).toHaveTextContent('Three')
  })

  it('feeds components through useToasts', () => {
    function List() {
      const toasts = useToasts(queue)
      return (
        <ul>
          {toasts.map((toast) => (
            <li key={toast.id}>{toast.message}</li>
          ))}
        </ul>
      )
    }
    render(<List />)
    act(() => {
      queue.done('Saved')
    })
    expect(screen.getByText('Saved')).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1000))
    expect(screen.queryByText('Saved')).toBeNull()
  })
})

describe('busy action', () => {
  function Choice({
    action,
    blocked = false,
  }: {
    action: () => Promise<string>
    blocked?: boolean
  }) {
    const keep = useBusyAction(action, { busyLabel: 'Checking…', blocked })
    return (
      <button type="button" {...keep.busyProps} onClick={() => void keep.run()}>
        {keep.label ?? 'Keep both histories'}
      </button>
    )
  }

  it('marks the button busy while the action runs and ignores repeat presses', async () => {
    let finish: (value: string) => void = () => {}
    const action = vi.fn(
      () => new Promise<string>((resolve) => (finish = resolve)),
    )
    render(<Choice action={action} />)
    const button = screen.getByRole('button', { name: 'Keep both histories' })
    expect(button).not.toHaveAttribute('aria-busy')

    fireEvent.click(button)
    fireEvent.click(button)
    expect(action).toHaveBeenCalledTimes(1)
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAccessibleName('Checking…')
    expect(button).not.toBeDisabled()

    await act(async () => finish('ok'))
    expect(button).not.toHaveAttribute('aria-busy')
    expect(button).toHaveAccessibleName('Keep both histories')
  })

  it('says it is busy while blocked from outside and does not run', () => {
    const action = vi.fn(async () => 'ok')
    const { rerender } = render(<Choice action={action} blocked />)
    const button = screen.getByRole('button', { name: 'Checking…' })
    expect(button).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(button)
    expect(action).not.toHaveBeenCalled()

    rerender(<Choice action={action} />)
    fireEvent.click(screen.getByRole('button', { name: 'Keep both histories' }))
    expect(action).toHaveBeenCalledTimes(1)
  })

  it('clears the busy state when the action fails, leaving the error to the caller', async () => {
    const errors: unknown[] = []
    function Failing() {
      const save = useBusyAction(async () => {
        throw new Error('offline')
      })
      return (
        <button
          type="button"
          {...save.busyProps}
          onClick={() =>
            save.run().catch((error: unknown) => errors.push(error))
          }
        >
          Save
        </button>
      )
    }
    render(<Failing />)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    })
    expect(errors).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Save' })).not.toHaveAttribute(
      'aria-busy',
    )
  })
})
