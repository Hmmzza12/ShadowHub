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
  const titles = () => queue.getSnapshot().map((toast) => toast.title)

  beforeEach(() => {
    vi.useFakeTimers()
    queue = createToastQueue({ maxVisible: 2 })
  })
  afterEach(() => {
    vi.useRealTimers()
    act(() => clearAnnouncements())
  })

  it('shows up to the limit, queues the rest and expires after 5 s', () => {
    queue.done({ title: 'Saved' })
    queue.done({ title: 'Snapshot created' })
    queue.done({ title: 'Sync done' })
    expect(titles()).toEqual(['Saved', 'Snapshot created'])
    vi.advanceTimersByTime(5000)
    expect(titles()).toEqual(['Sync done'])
  })

  it('keeps toasts with an action for 10 s', () => {
    queue.done({
      title: '20 games hidden',
      action: { label: 'Undo', run: () => {} },
    })
    vi.advanceTimersByTime(9999)
    expect(titles()).toEqual(['20 games hidden'])
    vi.advanceTimersByTime(1)
    expect(titles()).toEqual([])
  })

  it('treats a repeat as the same toast only when title and detail match', () => {
    const id = queue.done({ title: 'Added to Favorites', detail: 'Ashen Gate' })
    expect(
      queue.done({ title: 'Added to Favorites', detail: 'Ashen Gate' }),
    ).toBe(id)
    queue.done({ title: 'Added to Favorites', detail: 'Neon Harbor' })
    expect(queue.getSnapshot().map((toast) => toast.detail)).toEqual([
      'Ashen Gate',
      'Neon Harbor',
    ])
  })

  it('holds one toast while hovered or focused', () => {
    const id = queue.done({ title: 'Saved' })
    vi.advanceTimersByTime(4000)
    queue.hold(id)
    vi.advanceTimersByTime(60_000)
    expect(titles()).toEqual(['Saved'])
    queue.release(id)
    vi.advanceTimersByTime(1000)
    expect(titles()).toEqual([])
  })

  it('holds toasts during a game and shows one summary after', () => {
    queue.pause()
    queue.done({ title: 'Backup complete', tone: 'saves' })
    queue.done({ title: 'Sync done', tone: 'saves' })
    queue.done({ title: 'Added to Favorites' })
    expect(titles()).toEqual([])
    queue.resume()
    expect(queue.getSnapshot()).toEqual([
      expect.objectContaining({
        title: '3 updates while you played',
        detail: 'Backup complete · Sync done and 1 more',
        tone: 'neutral',
      }),
    ])
  })

  it('announces title and detail politely when a toast appears', () => {
    render(<LiveRegion />)
    act(() => {
      queue.done({ title: 'Backup complete', detail: 'Ashen Gate' })
    })
    expect(region('polite')).toHaveTextContent('Backup complete. Ashen Gate')
  })

  it('feeds components through useToasts', () => {
    function List() {
      const items = useToasts(queue)
      return (
        <ul>
          {items.map((toast) => (
            <li key={toast.id}>{toast.title}</li>
          ))}
        </ul>
      )
    }
    render(<List />)
    act(() => {
      queue.done({ title: 'Saved' })
    })
    expect(screen.getByText('Saved')).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(5000))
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
