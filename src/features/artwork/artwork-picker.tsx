import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { couchIpcFree } from './desktop-switch'
import { WindowContext } from '@/features/details/properties-context'
import { Btn, Field } from '@/features/details/properties-kit'
import { focusables } from '@/features/controller/spatial'
import { ACTION_EVENT } from '@/features/controller/input'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { usePictureCounts } from '@/features/library/picture-counts'
import { scaleIn } from '@/features/motion/moments'
import { playSound } from '@/features/sound/engine'
import { TvHints } from '@/features/tv/tv-hints'
import {
  artPickerIpc,
  type PickerCandidate,
  type PickerKind,
} from '@/lib/art-picker-ipc'
import type { LibraryItem } from '@/lib/ipc'
import { manualIpc } from '@/lib/manual-ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import './artwork-picker.css'

const KINDS: readonly (readonly [PickerKind, string, string])[] = [
  ['cover', 'Cover', '2 / 3'],
  ['hero', 'Background', '16 / 9'],
  ['logo', 'Logo', '16 / 9'],
  ['icon', 'Icon', '1 / 1'],
]

/**
 * The artwork picker (design 05, D102): Cover, Background, Logo or Icon, a search by name, the Steam store's pictures
 * (no key needed), a file of your own, or a picture pasted from the clipboard. A click chooses, Apply keeps it; what
 * you pick is yours and survives every refresh, and "Reset to automatic" gives the store's back. In Shadow Mode the
 * D-pad moves through it and L2 / R2 change the kind; choosing a file needs the desktop.
 */
export function ArtworkPicker({
  game,
  first,
  tv,
  onClose,
}: {
  game: LibraryItem
  first: PickerKind
  tv: boolean
  onClose: () => void
}) {
  const client = useQueryClient()
  const dialog = useRef<HTMLDialogElement>(null)
  const opener = useRef<Element | null>(null)
  const [kind, setKind] = useState<PickerKind>(first)
  const [asked, setAsked] = useState(game.title)
  const [chosen, setChosen] = useState<string | null>(null)
  const [needsDesktop, setNeedsDesktop] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const found = useQuery({
    queryKey: ['art-picker', game.id, kind, asked],
    queryFn: () => artPickerIpc.candidates(game.id, kind, asked),
    retry: false,
  })
  const items: PickerCandidate[] = found.data ?? []
  usePictureCounts(
    'artwork-picker',
    items.map((item) => item.url),
  )
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['metadata'] })
    void client.invalidateQueries({ queryKey: ['library'] })
    void client.invalidateQueries({ queryKey: ['artwork'] })
  }
  const done = () => {
    playSound('ratingSaved')
    refresh()
    onClose()
  }
  const apply = useMutation({
    mutationFn: () => artPickerIpc.applyUrl(game.id, kind, chosen!),
    onSuccess: done,
    onError: (error) =>
      setMessage(
        typeof error === 'string' ? error : 'That picture could not be used.',
      ),
  })
  const reset = useMutation({
    mutationFn: () => metadataIpc.resetArtwork(game.id, kind),
    onSuccess: done,
  })

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    opener.current = document.activeElement
    if (!element.open) {
      if (tv) element.show()
      else element.showModal()
    }
    element
      .querySelector<HTMLElement>('[data-safe-choice]')
      ?.focus({ preventScroll: true })
    if (!tv) void scaleIn(element)
    return () => {
      if (element.open) element.close()
      if (opener.current instanceof HTMLElement && opener.current.isConnected)
        opener.current.focus()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, when the picker opens
  }, [])

  // The kind changes with L2 and R2 (Shadow Mode's dialogs do not hand those buttons to the screen below).
  useEffect(() => {
    if (!tv) return
    const onAction = (event: Event) => {
      const action = (event as CustomEvent<string>).detail
      if (action !== 'pageUp' && action !== 'pageDown') return
      setKind((now) => {
        const at = KINDS.findIndex(([id]) => id === now)
        const next =
          KINDS[(at + (action === 'pageDown' ? 1 : -1) + KINDS.length) % 4]![0]
        return next
      })
      setChosen(null)
      playSound('tab')
    }
    window.addEventListener(ACTION_EVENT, onAction)
    return () => window.removeEventListener(ACTION_EVENT, onAction)
  }, [tv])

  const back = () => {
    if (needsDesktop) setNeedsDesktop(false)
    else onClose()
  }
  const backRef = useRef(back)
  useEffect(() => {
    backRef.current = back
  })

  const chooseFile = async () => {
    if (tv) {
      setNeedsDesktop(true)
      return
    }
    setMessage(null)
    try {
      const path = await manualIpc.pickCover()
      if (!path) return
      await metadataIpc.setArtworkFromFile(game.id, kind, path)
      done()
    } catch (error) {
      setMessage(
        typeof error === 'string' ? error : 'That picture could not be used.',
      )
    }
  }
  /** A picture on the clipboard, or a link to one on Steam's or SteamGridDB's pictures. */
  const paste = async () => {
    setMessage(null)
    try {
      for (const entry of await navigator.clipboard.read()) {
        const type = entry.types.find((name) => name.startsWith('image/'))
        if (type) {
          const bytes = new Uint8Array(
            await (await entry.getType(type)).arrayBuffer(),
          )
          await artPickerIpc.applyBytes(game.id, kind, bytes)
          done()
          return
        }
      }
      const text = (await navigator.clipboard.readText()).trim()
      if (/^https:\/\//i.test(text)) {
        await artPickerIpc.applyUrl(game.id, kind, text)
        done()
        return
      }
      setMessage('Copy a picture (or a link to one on Steam) first.')
    } catch (error) {
      setMessage(
        typeof error === 'string'
          ? error
          : 'Nothing could be pasted. Copy a picture first.',
      )
    }
  }
  const tab = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'Tab' || event.defaultPrevented) return
    const all = focusables(event.currentTarget)
    if (all.length === 0) return
    const index = all.indexOf(document.activeElement as HTMLElement)
    if (event.shiftKey && index <= 0) {
      event.preventDefault()
      all.at(-1)!.focus()
    } else if (!event.shiftKey && index === all.length - 1) {
      event.preventDefault()
      all[0]!.focus()
    }
  }
  const ratio = KINDS.find(([id]) => id === kind)![2]
  const busy = apply.isPending || reset.isPending
  const frame = (
    <dialog
      ref={dialog}
      className={tv ? 'sh-ap sh-ap--tv' : 'sh-ap'}
      aria-label={`Artwork of ${game.title}`}
      onCancel={(event) => {
        event.preventDefault()
        backRef.current()
      }}
      onKeyDown={tab}
    >
      <WindowContext.Provider value={{ tv }}>
        <header className="sh-ap__top">
          <span className="sh-ap__mini" aria-hidden="true">
            <CachedArtwork id={game.coverId} alt="" fallback={null} />
          </span>
          <div>
            <h3>{game.title}</h3>
            <span>Artwork</span>
          </div>
          <button
            type="button"
            className="sh-ap__x"
            aria-label="Close"
            onClick={onClose}
          >
            ✕
          </button>
        </header>
        <div
          className="sh-ap__kinds"
          role="tablist"
          aria-label="Kind of picture"
        >
          {tv ? <span className="sh-ap__kbd">L2</span> : null}
          {KINDS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={kind === id}
              data-safe-choice={kind === id || undefined}
              onClick={() => {
                setKind(id)
                setChosen(null)
              }}
            >
              {label}
            </button>
          ))}
          {tv ? <span className="sh-ap__kbd">R2</span> : null}
        </div>
        <div className="sh-ap__bar">
          <Field
            label="Search the Steam store by name"
            value={asked}
            placeholder={game.title}
            maxLength={200}
            onCommit={(text) => {
              setAsked(text || game.title)
              setChosen(null)
            }}
          />
          <Btn tone="primary" onClick={() => setChosen(null)}>
            Search
          </Btn>
          <Btn onClick={() => void chooseFile()}>Choose file</Btn>
          {tv ? null : (
            <Btn onClick={() => void paste()}>Paste image or link</Btn>
          )}
        </div>
        <div className="sh-ap__srcs">
          <span>SOURCE</span>
          <b aria-pressed="true">All {items.length}</b>
          <i>Steam store {items.length}</i>
        </div>
        {found.isPending ? (
          <p role="status" className="sh-ap__note">
            Looking…
          </p>
        ) : null}
        {found.isError ? (
          <p role="alert" className="sh-ap__note">
            The Steam store could not be reached. You can still choose a file.
          </p>
        ) : null}
        {found.isSuccess && items.length === 0 ? (
          <p className="sh-ap__note">
            Nothing on Steam for that name. Search again, or choose a file.
          </p>
        ) : null}
        <div
          className="sh-ap__grid"
          data-kind={kind}
          role="group"
          aria-label="Pictures"
        >
          {items.map((item) => (
            <button
              key={item.url}
              type="button"
              className="sh-ap__opt"
              style={{ aspectRatio: ratio }}
              aria-pressed={chosen === item.url}
              aria-label={`${item.title}${item.current ? ' (in use)' : ''}`}
              onClick={() => setChosen(item.url)}
            >
              <CachedArtwork
                preview={item.url}
                alt=""
                className="sh-ap__image"
                skeleton
                fallback={<span className="sh-ap__none">No picture</span>}
              />
              <span className="sh-ap__meta">{item.title}</span>
              {item.current ? <span className="sh-ap__cur">IN USE</span> : null}
            </button>
          ))}
        </div>
        {message ? (
          <p role="alert" className="sh-ap__note">
            {message}
          </p>
        ) : null}
        <footer className="sh-ap__foot">
          <span>
            Your picks are saved on this PC only and kept when games refresh.
          </span>
          <div className="sh-ap__r">
            <Btn disabled={busy} onClick={() => reset.mutate()}>
              Reset to automatic
            </Btn>
            <Btn onClick={onClose}>Cancel</Btn>
            <Btn
              tone="primary"
              disabled={busy || !chosen}
              onClick={() => apply.mutate()}
            >
              Apply
            </Btn>
          </div>
        </footer>
        {tv ? (
          <div className="sh-ap__hints">
            <TvHints
              hints={[
                { action: 'confirm', label: 'Select' },
                { action: 'back', label: 'Close' },
              ]}
            />
          </div>
        ) : null}
        {needsDesktop ? (
          <div
            className="sh-ap__ask"
            role="alertdialog"
            aria-label="Needs the desktop"
          >
            <div>
              <b>Choosing a file needs the desktop. Switch now?</b>
              <div className="sh-ap__r">
                <Btn
                  data-safe-choice
                  autoFocus
                  onClick={() => setNeedsDesktop(false)}
                >
                  Cancel
                </Btn>
                <Btn
                  tone="primary"
                  onClick={() => {
                    couchIpcFree()
                    onClose()
                  }}
                >
                  Switch
                </Btn>
              </div>
            </div>
          </div>
        ) : null}
        <button
          type="button"
          hidden
          data-couch-back
          tabIndex={-1}
          onClick={() => backRef.current()}
        >
          Cancel
        </button>
      </WindowContext.Provider>
    </dialog>
  )
  return tv ? (
    <>
      <div className="sh-ap-scrim" aria-hidden="true" />
      {frame}
    </>
  ) : (
    frame
  )
}
