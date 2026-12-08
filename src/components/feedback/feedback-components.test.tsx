import { desktopBack } from '@/features/controller/desktop-controller'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emitAction } from '@/features/controller/input'
import { createBannerStore } from '@/features/feedback/banners'
import { useFormFields } from '@/features/feedback/fields'
import { createToastQueue } from '@/features/feedback/toast-queue'
import { setMotionConditions } from '@/features/motion/motion'
import { BannerArea } from './banner'
import { Button, UnavailableButton } from './button'
import { ConfirmDialog } from './confirm-dialog'
import { FormField } from './form-field'
import {
  ConflictChip,
  PlayConflictPrompt,
  SaveConflictDialog,
} from './save-conflict'
import { ToastViewport } from './toast-viewport'

// jsdom has no layout; the dialog's Tab trap only considers rendered elements.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
    {} as DOMRect,
  ] as unknown as DOMRectList)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  document.querySelector('[data-couch-scope]')?.remove()
})

describe('buttons', () => {
  it('says it is busy, keeps both labels for its width and ignores presses', () => {
    const onClick = vi.fn()
    render(
      <Button busy busyLabel="Backing up…" variant="primary" onClick={onClick}>
        Back up now
      </Button>,
    )
    const button = screen.getByRole('button', { name: 'Backing up…' })
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).not.toBeDisabled()
    // The idle label stays in place (hidden) so the width doesn't change.
    expect(button).toHaveTextContent('Back up now')
    expect(button.querySelector('.sh-spinner')).not.toBeNull()
    fireEvent.click(button)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('works normally when not busy', () => {
    const onClick = vi.fn()
    render(
      <Button busyLabel="Backing up…" onClick={onClick}>
        Back up now
      </Button>,
    )
    const button = screen.getByRole('button', { name: 'Back up now' })
    expect(button).not.toHaveAttribute('aria-busy')
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['performance mode', { performanceMode: true }],
    ['the reduce-motion setting', { reduceMotion: true }],
    ['a running game', { gameRunning: true }],
  ])('holds the spinner still with %s', (_label, condition) => {
    // Windows asks for no less motion here (the test setup turns it on for the other tests).
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }))
    act(() => setMotionConditions(condition))
    expect(document.documentElement.dataset.motion).toBe('off')
    act(() =>
      setMotionConditions({
        performanceMode: false,
        reduceMotion: false,
        gameRunning: false,
      }),
    )
    expect(document.documentElement.dataset.motion).toBe('on')
  })

  it('links an unavailable button to the reason next to it', () => {
    render(
      <UnavailableButton reason="Available when you're back online.">
        Sync now
      </UnavailableButton>,
    )
    const button = screen.getByRole('button', { name: 'Sync now' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAccessibleDescription(
      "Available when you're back online.",
    )
    button.focus()
    expect(button).toHaveFocus()
  })
})

describe('toasts', () => {
  beforeEach(() => vi.useFakeTimers())

  it('shows title, detail, Undo and a dismiss button', () => {
    const queue = createToastQueue()
    const undo = vi.fn()
    render(<ToastViewport queue={queue} />)
    act(() => {
      queue.done({
        title: '20 games hidden',
        detail: 'Moved out of All games',
        action: { label: 'Undo', run: undo },
      })
    })
    const list = screen.getByRole('list', { name: 'Notifications' })
    expect(list).toHaveTextContent('20 games hidden')
    expect(list).toHaveTextContent('Moved out of All games')
    expect(
      screen.getByRole('button', { name: 'Dismiss: 20 games hidden' }),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(undo).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('stays while hovered and leaves after the pointer goes', () => {
    const queue = createToastQueue()
    render(<ToastViewport queue={queue} />)
    act(() => {
      queue.done({ title: 'Backup complete' })
    })
    const toast = screen.getByRole('listitem')
    fireEvent.mouseEnter(toast)
    act(() => vi.advanceTimersByTime(30_000))
    expect(screen.getByRole('listitem')).toBeInTheDocument()
    fireEvent.mouseLeave(toast)
    act(() => vi.advanceTimersByTime(5000))
    expect(screen.queryByRole('listitem')).toBeNull()
  })

  it('stays while focused and Esc dismisses it', () => {
    const queue = createToastQueue()
    render(<ToastViewport queue={queue} />)
    act(() => {
      queue.done({ title: 'Backup complete' })
    })
    const dismiss = screen.getByRole('button', {
      name: 'Dismiss: Backup complete',
    })
    act(() => dismiss.focus())
    act(() => vi.advanceTimersByTime(30_000))
    expect(screen.getByRole('listitem')).toBeInTheDocument()
    fireEvent.keyDown(dismiss, { key: 'Escape' })
    expect(screen.queryByRole('listitem')).toBeNull()
  })

  it('uses the larger TV placement without a dismiss button', () => {
    const queue = createToastQueue()
    render(<ToastViewport queue={queue} tv />)
    act(() => {
      queue.done({ title: 'Backup complete', tone: 'saves' })
    })
    expect(screen.getByRole('list')).toHaveClass('sh-toasts--tv')
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('banners', () => {
  it('shows only the highest-priority banner and brings the next one back', () => {
    const store = createBannerStore()
    render(<BannerArea store={store} />)
    act(() => {
      store.show({ id: 'update', kind: 'update', title: 'Update ready' })
      store.show({
        id: 'offline',
        kind: 'offline',
        title: 'Offline',
        detail: 'Cloud is paused. Everything local still works.',
      })
      store.show({
        id: 'source:steam',
        kind: 'problem',
        title: "Steam library couldn't be read.",
        detail: 'Other stores are fine.',
      })
    })
    const area = screen.getByRole('region', { name: 'Notice' })
    expect(area).toHaveTextContent(
      "Steam library couldn't be read. Other stores are fine.",
    )
    expect(area.querySelector('.sh-dot')).toHaveAttribute('aria-hidden', 'true')
    act(() => store.clear('source:steam'))
    expect(area).toHaveTextContent('Offline · Cloud is paused.')
    act(() => store.clear('offline'))
    expect(area).toHaveTextContent('Update ready')
  })
})

describe('form fields', () => {
  function Form() {
    const { field, validateAll } = useFormFields({
      email: {
        validate: (value) =>
          value.includes('.') ? null : 'That email looks incomplete.',
      },
      name: { validate: (value) => (value ? null : 'Give this PC a name.') },
    })
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault()
          validateAll()
        }}
      >
        <FormField label="Email" type="email" field={field('email')} />
        <FormField label="PC name" field={field('name')} />
        <button type="submit">Save</button>
      </form>
    )
  }

  it('never shows an error while typing, only after leaving the field', () => {
    render(<Form />)
    const email = screen.getByRole('textbox', { name: 'Email' })
    fireEvent.change(email, { target: { value: 'shadow@exmple' } })
    expect(email).not.toHaveAttribute('aria-invalid')
    fireEvent.blur(email)
    expect(email).toHaveAttribute('aria-invalid', 'true')
    expect(email).toHaveAccessibleDescription('That email looks incomplete.')
  })

  it('focuses the first invalid field on submit', () => {
    render(<Form />)
    fireEvent.change(screen.getByRole('textbox', { name: 'Email' }), {
      target: { value: 'shadow@example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const name = screen.getByRole('textbox', { name: 'PC name' })
    expect(name).toHaveFocus()
    expect(name).toHaveAccessibleDescription('Give this PC a name.')
  })
})

describe('confirm dialog', () => {
  function Harness({ onConfirm = vi.fn(), onCancel = vi.fn(), tv = false }) {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Restore save…
        </button>
        <ConfirmDialog
          open={open}
          size={tv ? 'tv' : 'desktop'}
          title="Restore save from 2 h ago?"
          description="Your current save is kept as a safety snapshot."
          confirmLabel="Restore"
          onConfirm={() => {
            onConfirm()
            setOpen(false)
          }}
          onCancel={() => {
            onCancel()
            setOpen(false)
          }}
        />
      </>
    )
  }

  function open() {
    const opener = screen.getByRole('button', { name: 'Restore save…' })
    opener.focus()
    fireEvent.click(opener)
    return opener
  }

  it('opens with focus on the safe choice and names its action', () => {
    render(<Harness />)
    open()
    const dialog = screen.getByRole('dialog', {
      name: 'Restore save from 2 h ago?',
    })
    expect(dialog).toHaveAccessibleDescription(
      'Your current save is kept as a safety snapshot.',
    )
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Restore' })).toBeInTheDocument()
  })

  it('cancels with Esc and gives focus back to what opened it', () => {
    const onCancel = vi.fn()
    render(<Harness onCancel={onCancel} />)
    const opener = open()
    fireEvent(
      screen.getByRole('dialog'),
      new Event('cancel', { cancelable: true }),
    )
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(opener).toHaveFocus()
  })

  it("cancels with the controller's Back outside Shadow Mode", () => {
    const onCancel = vi.fn()
    render(<Harness onCancel={onCancel} />)
    open()
    // ModeRoot routes the desktop's Back here (features/controller/desktop-controller).
    act(() => desktopBack())
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it("leaves Back to the TV layout's hidden cancel inside Shadow Mode", () => {
    const onCancel = vi.fn()
    const scope = document.createElement('div')
    scope.dataset.couchScope = ''
    document.body.append(scope)
    render(<Harness onCancel={onCancel} />)
    open()
    // The dialog does not listen to Back itself, so nothing fires twice.
    act(() => emitAction('back'))
    expect(onCancel).not.toHaveBeenCalled()
    // The TV layout presses this on Back.
    act(() =>
      document
        .querySelector<HTMLButtonElement>('dialog [data-couch-back]')!
        .click(),
    )
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('keeps Tab inside the dialog', () => {
    render(<Harness />)
    open()
    const dialog = screen.getByRole('dialog')
    const cancel = screen.getByRole('button', { name: 'Cancel' })
    const restore = screen.getByRole('button', { name: 'Restore' })
    restore.focus()
    fireEvent.keyDown(dialog, { key: 'Tab' })
    expect(cancel).toHaveFocus()
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true })
    expect(restore).toHaveFocus()
  })

  it('is couch sized in Shadow Mode with key hints', () => {
    render(<Harness tv />)
    open()
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveClass('sh-dialog--tv')
    expect(dialog).toHaveTextContent('EnterSelect')
    expect(dialog).toHaveTextContent('EscCancel')
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveClass(
      'sh-btn--tv',
    )
  })
})

describe('save conflict (D34)', () => {
  const thisPc = {
    source: 'This PC',
    pcName: 'Living room PC',
    savedLabel: 'Saved today, 21:10',
    sizeLabel: '12.4 MB',
    uploadLabel: 'not uploaded yet',
  }
  const cloud = {
    source: 'Cloud',
    pcName: 'From Desk PC',
    savedLabel: 'Saved today, 20:55',
    sizeLabel: '12.1 MB',
    uploadLabel: 'uploaded 15 min ago',
  }

  it('starts on "Decide later" and shows the versions as information only', () => {
    const onChoose = vi.fn()
    render(
      <SaveConflictDialog
        open
        gameTitle="Ashen Gate"
        thisPc={thisPc}
        cloud={cloud}
        onChoose={onChoose}
        onDecideLater={vi.fn()}
      />,
    )
    expect(
      screen.getByRole('dialog', {
        name: 'Two different saves for Ashen Gate',
      }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Decide later' })).toHaveFocus()
    const versions = screen.getAllByRole('listitem')
    expect(versions.map((item) => item.textContent)).toEqual([
      'This PC · Living room PCSaved today, 21:1012.4 MB · not uploaded yet',
      'Cloud · From Desk PCSaved today, 20:5512.1 MB · uploaded 15 min ago',
    ])
    expect(screen.queryByRole('radio')).toBeNull()
    expect(document.querySelector('[aria-selected],[aria-checked]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Keep both versions' }))
    expect(onChoose).toHaveBeenCalledWith('keepBoth')
  })

  it('says "Checking…" and ignores presses while a sync settles', () => {
    const onChoose = vi.fn()
    render(
      <SaveConflictDialog
        open
        blocked
        gameTitle="Ashen Gate"
        thisPc={thisPc}
        cloud={cloud}
        onChoose={onChoose}
        onDecideLater={vi.fn()}
      />,
    )
    const checking = screen.getAllByRole('button', { name: 'Checking…' })
    expect(checking).toHaveLength(3)
    for (const button of checking) {
      expect(button).toHaveAttribute('aria-busy', 'true')
      fireEvent.click(button)
    }
    expect(onChoose).not.toHaveBeenCalled()
    // Deciding later is always possible.
    expect(
      screen.getByRole('button', { name: 'Decide later' }),
    ).not.toHaveAttribute('aria-disabled')
  })

  it('asks before Play with focus on "Resolve first"', () => {
    const onPlay = vi.fn()
    render(
      <PlayConflictPrompt
        open
        gameTitle="Ashen Gate"
        onResolveFirst={vi.fn()}
        onPlay={onPlay}
        onCancel={vi.fn()}
      />,
    )
    expect(
      screen.getByRole('dialog', { name: 'Play with the save on this PC?' }),
    ).toHaveAccessibleDescription(
      'Ashen Gate has a save conflict. You can resolve it first, or play now and decide later.',
    )
    expect(screen.getByRole('button', { name: 'Resolve first' })).toHaveFocus()
    fireEvent.click(
      screen.getByRole('button', { name: "Play with this PC's save" }),
    )
    expect(onPlay).toHaveBeenCalledTimes(1)
  })

  it('offers the conflict chip as a button', () => {
    const onResolve = vi.fn()
    render(<ConflictChip onResolve={onResolve} />)
    fireEvent.click(
      screen.getByRole('button', { name: 'Save conflict · Resolve…' }),
    )
    expect(onResolve).toHaveBeenCalledTimes(1)
  })
})
