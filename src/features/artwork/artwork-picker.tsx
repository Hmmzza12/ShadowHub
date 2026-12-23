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
import { ActionKey } from '@/components/controller/action-key'
import { TvHints } from '@/features/tv/tv-hints'
import {
  artPickerIpc,
  sgdbError,
  type PickerCandidate,
  type PickerKind,
} from '@/lib/art-picker-ipc'
import { KIND_RATIO, pickKey, type Chosen } from './pick'
import { PickPreview } from './pick-preview'
import { SgdbPanel } from './sgdb-panel'
import { StorePanel } from './store-panel'
import { WebPanel } from './web-panel'
import type { LibraryItem } from '@/lib/ipc'
import { manualIpc } from '@/lib/manual-ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import './artwork-picker.css'

const KINDS: readonly (readonly [PickerKind, string])[] = [
  ['cover', 'Cover'],
  ['wide', 'Wide'],
  ['hero', 'Background'],
  ['logo', 'Logo'],
  ['icon', 'Icon'],
  ['square', 'Square'],
]

/**
 * Where pictures come from: Steam's store, the game's own store (shown only when it has pictures), SteamGridDB
 * (your own key), a web search, or your own files.
 */
type Source = 'steam' | 'store' | 'sgdb' | 'web' | 'files'
const SOURCES: readonly (readonly [Source, string])[] = [
  ['steam', 'Steam'],
  ['store', 'Store'],
  ['sgdb', 'SteamGridDB'],
  ['web', 'Web'],
  ['files', 'My files'],
]

/** What the person is told on the card when a picture cannot be used. */
/** The address a pick is kept under (what "In use" is compared with); a web pick is kept as a file. */
function addressOf(pick: Chosen) {
  return pick.from === 'sgdb'
    ? pick.image.url
    : pick.from === 'web'
      ? null
      : pick.url
}

function reasonOf(error: unknown) {
  return typeof error === 'string' && error.startsWith('sgdb_')
    ? sgdbError(error)
    : typeof error === 'string'
      ? error
      : 'That picture could not be used.'
}

/**
 * The artwork picker (design 05, D102; v2 in Round 3C): one picker for every kind (Cover, Wide, Background, Logo, Icon,
 * Square) and three sources: the Steam store's pictures (no key needed), SteamGridDB's community art (with the
 * person's own key), and their own files or a pasted picture. A card opens a large preview, Apply there keeps it, Esc
 * goes back; a picture that cannot be used says why on its card. What you pick is yours and survives every refresh,
 * and "Reset to automatic" gives the default back. In Shadow Mode the D-pad moves through it, A previews and A again
 * applies, B goes back, L1 / R1 change the source, L2 / R2 the kind, Y shows the filters; typing needs the desktop.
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
  const [source, setSource] = useState<Source>('steam')
  const [asked, setAsked] = useState(game.title)
  const [chosen, setChosen] = useState<Chosen | null>(null)
  // The large preview a card opened, and why the cards that failed cannot be used (by `pickKey`).
  const [preview, setPreview] = useState<Chosen | null>(null)
  const [failed, setFailed] = useState<Record<string, string>>({})
  const opened = useRef<HTMLElement | null>(null)
  const [filtersOpen, setFiltersOpen] = useState(false)
  // What needs the desktop (a file, a key or a name to type), when asked in Shadow Mode.
  const [needsDesktop, setNeedsDesktop] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const found = useQuery({
    queryKey: ['art-picker', game.id, kind, asked],
    queryFn: () => artPickerIpc.candidates(game.id, kind, asked),
    enabled: source === 'steam',
    retry: false,
  })
  const items: PickerCandidate[] = found.data ?? []
  // The game's own store's official pictures, every kind at once; no tab when there are none.
  const store = useQuery({
    queryKey: ['art-picker', 'store', game.id],
    queryFn: () => artPickerIpc.store(game.id),
    staleTime: 5 * 60_000,
    retry: false,
  })
  const storeImages = store.data ?? []
  const sources = SOURCES.filter(
    ([id]) => id !== 'store' || storeImages.length > 0,
  )
  const sourcesRef = useRef(sources)
  useEffect(() => {
    sourcesRef.current = sources
  })
  usePictureCounts(
    'artwork-picker',
    items.map((item) => item.url),
  )
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['metadata'] })
    void client.invalidateQueries({ queryKey: ['library'] })
    void client.invalidateQueries({ queryKey: ['artwork'] })
    void client.invalidateQueries({ queryKey: ['sgdb'] })
  }
  const done = () => {
    playSound('ratingSaved')
    refresh()
    onClose()
  }
  // The picture in use for this kind: its card's preview says "In use" and cannot be applied again.
  const inUse = useQuery({
    queryKey: ['artwork', 'in-use', game.id, kind],
    queryFn: () => artPickerIpc.inUse(game.id, kind),
    retry: false,
  })
  const isInUse = (pick: Chosen | null) =>
    !!pick && !!inUse.data && addressOf(pick) === inUse.data
  // The preview's Apply keeps the picker open (to try another); the footer's Apply applies and closes.
  const apply = useMutation({
    mutationFn: ({ pick }: { pick: Chosen; close: boolean }) =>
      pick.from === 'sgdb'
        ? artPickerIpc.sgdbApply(game.id, kind, pick.image)
        : pick.from === 'web'
          ? artPickerIpc.webApply(game.id, kind, pick.image)
          : artPickerIpc.applyUrl(game.id, kind, pick.url),
    onSuccess: (_: unknown, { close }: { pick: Chosen; close: boolean }) => {
      if (close) return done()
      playSound('ratingSaved')
      refresh()
    },
    onError: (error: unknown, { pick }: { pick: Chosen; close: boolean }) =>
      setFailed((now) => ({ ...now, [pickKey(pick)]: reasonOf(error) })),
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

  // Shadow Mode (its dialogs do not hand these buttons to the screen below): L2 / R2 the kind, L1 / R1 the
  // source, Y the filters.
  useEffect(() => {
    if (!tv) return
    const onAction = (event: Event) => {
      const action = (event as CustomEvent<string>).detail
      const step = (
        list: readonly (readonly [string, ...unknown[]])[],
        now: string,
        ahead: boolean,
      ) =>
        list[
          (list.findIndex(([id]) => id === now) +
            (ahead ? 1 : -1) +
            list.length) %
            list.length
        ]![0]
      if (action === 'pageUp' || action === 'pageDown') {
        setKind((now) => step(KINDS, now, action === 'pageDown') as PickerKind)
      } else if (action === 'previous' || action === 'next') {
        setSource(
          (now) => step(sourcesRef.current, now, action === 'next') as Source,
        )
      } else if (action === 'favorite') {
        setFiltersOpen((open) => !open)
        playSound('tab')
        return
      } else return
      // Another kind or source: its own cards, without the last one's preview or messages.
      setChosen(null)
      setPreview(null)
      setFailed({})
      playSound('tab')
    }
    window.addEventListener(ACTION_EVENT, onAction)
    return () => window.removeEventListener(ACTION_EVENT, onAction)
  }, [tv])

  // A card (click, Enter or A) opens its large preview; Apply there keeps it.
  const choose = (pick: Chosen) => {
    opened.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    setChosen(pick)
    setPreview(pick)
  }
  // Back to the cards, on the card the preview came from.
  const closePreview = () => {
    setPreview(null)
    requestAnimationFrame(() => {
      if (opened.current?.isConnected)
        opened.current.focus({ preventScroll: true })
    })
  }
  const leave = () => {
    setChosen(null)
    setPreview(null)
    setFailed({})
  }
  const back = () => {
    if (needsDesktop) setNeedsDesktop(null)
    else if (preview) closePreview()
    else if (filtersOpen) setFiltersOpen(false)
    else onClose()
  }
  const backRef = useRef(back)
  useEffect(() => {
    backRef.current = back
  })

  const chooseFile = async () => {
    if (tv) {
      setNeedsDesktop('Choosing a file needs the desktop.')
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
  /** A picture or a link dropped on the picker: a picture file is used as one of the person's files, a link
   * is fetched like a pasted one (from the public internet only). */
  const drop = async (data: DataTransfer) => {
    setMessage(null)
    try {
      const file = [...data.files].find((item) =>
        item.type.startsWith('image/'),
      )
      if (file) {
        if (file.size > 20 * 1024 * 1024) {
          setMessage('This image is larger than 20 MB. Choose a smaller one.')
          return
        }
        const bytes = new Uint8Array(await file.arrayBuffer())
        await artPickerIpc.applyBytes(game.id, kind, bytes)
        done()
        return
      }
      const link = (
        data.getData('text/uri-list').split(/\r?\n/)[0] ||
        data.getData('text/plain')
      ).trim()
      if (/^https:\/\//i.test(link)) {
        await artPickerIpc.applyUrl(game.id, kind, link)
        done()
        return
      }
      setMessage('Drop a picture, or a link to one (https).')
    } catch (error) {
      setMessage(reasonOf(error))
    }
  }
  /** A picture on the clipboard, or a link to one (Steam's, SteamGridDB's or another site's). */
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
      setMessage('Copy a picture (or a link to one) first.')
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
  const ratio = KIND_RATIO[kind]
  const busy = apply.isPending || reset.isPending
  const pending = preview ?? chosen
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
          {tv ? <ActionKey action="pageUp" /> : null}
          {KINDS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={kind === id}
              data-safe-choice={kind === id || undefined}
              onClick={() => {
                setKind(id)
                leave()
              }}
            >
              {label}
            </button>
          ))}
          {tv ? <ActionKey action="pageDown" /> : null}
        </div>
        <div
          className="sh-ap__kinds sh-ap__sources"
          role="tablist"
          aria-label="Where pictures come from"
        >
          {tv ? <ActionKey action="previous" /> : null}
          {sources.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={source === id}
              onClick={() => {
                setSource(id)
                leave()
                setMessage(null)
              }}
            >
              {label}
            </button>
          ))}
          {tv ? <ActionKey action="next" /> : null}
        </div>
        <div
          className="sh-ap__body"
          onDragOver={(event) => {
            if (!tv) event.preventDefault()
          }}
          onDrop={(event) => {
            if (tv) return
            event.preventDefault()
            void drop(event.dataTransfer)
          }}
        >
          <div className="sh-ap__content" inert={preview ? true : undefined}>
            {source === 'steam' ? (
              <>
                <div className="sh-ap__bar">
                  <Field
                    label="Search the Steam store by name"
                    value={asked}
                    placeholder={game.title}
                    maxLength={200}
                    onCommit={(text) => {
                      setAsked(text || game.title)
                      leave()
                    }}
                  />
                  <Btn tone="primary" onClick={leave}>
                    Search
                  </Btn>
                </div>
                {found.isPending ? (
                  <p role="status" className="sh-ap__note">
                    Looking…
                  </p>
                ) : null}
                {found.isError ? (
                  <p role="alert" className="sh-ap__note">
                    The Steam store could not be reached. You can still choose a
                    file.
                  </p>
                ) : null}
                {found.isSuccess && items.length === 0 ? (
                  <p className="sh-ap__note">
                    {kind === 'square'
                      ? 'Steam has no square art. Try SteamGridDB, or one of your files.'
                      : 'Nothing on Steam for that name. Search again, or try SteamGridDB.'}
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
                      aria-pressed={
                        chosen?.from === 'steam' && chosen.url === item.url
                      }
                      aria-label={`${item.title}${item.current ? ' (current)' : ''}`}
                      onClick={() => choose({ from: 'steam', url: item.url })}
                    >
                      <CachedArtwork
                        preview={item.url}
                        alt=""
                        className="sh-ap__image"
                        skeleton
                        fallback={
                          <span className="sh-ap__none">No picture</span>
                        }
                      />
                      {failed[`steam:${item.url}`] ? (
                        <span className="sh-ap__fail">
                          Can&apos;t use this one: {failed[`steam:${item.url}`]}
                        </span>
                      ) : (
                        <span className="sh-ap__meta">{item.title}</span>
                      )}
                      {item.current ? (
                        <span className="sh-ap__cur">CURRENT</span>
                      ) : null}
                    </button>
                  ))}
                </div>
              </>
            ) : source === 'store' ? (
              <StorePanel
                kind={kind}
                images={storeImages}
                chosen={chosen?.from === 'store' ? chosen.url : null}
                failed={failed}
                onChoose={(image) =>
                  choose({ from: 'store', url: image.url, image })
                }
              />
            ) : source === 'web' ? (
              <WebPanel
                game={game}
                kind={kind}
                tv={tv}
                chosen={chosen?.from === 'web' ? chosen.image.image : null}
                failed={failed}
                onChoose={(image) => choose({ from: 'web', image })}
                onNeedsDesktop={() =>
                  setNeedsDesktop('Typing a search needs the desktop.')
                }
              />
            ) : source === 'sgdb' ? (
              <SgdbPanel
                game={game}
                kind={kind}
                tv={tv}
                chosen={chosen?.from === 'sgdb' ? chosen.image.id : null}
                filtersOpen={filtersOpen}
                failed={failed}
                onGameChange={leave}
                onChoose={(image) => choose({ from: 'sgdb', image })}
                onNeedsDesktop={() =>
                  setNeedsDesktop('Typing a key or a name needs the desktop.')
                }
              />
            ) : (
              <div className="sh-ap__files">
                <p className="sh-ap__note">
                  A PNG, JPEG or WebP picture of your own (20 MB at most), one
                  you copied, or a link to one. You can also drop a picture or a
                  link anywhere on this window.
                </p>
                <div className="sh-ap__r">
                  <Btn tone="primary" onClick={() => void chooseFile()}>
                    Choose file
                  </Btn>
                  {tv ? (
                    <Btn
                      onClick={() =>
                        setNeedsDesktop(
                          'Pasting a picture or link needs the desktop.',
                        )
                      }
                    >
                      Paste image or link
                    </Btn>
                  ) : (
                    <Btn onClick={() => void paste()}>Paste image or link</Btn>
                  )}
                </div>
              </div>
            )}
          </div>
          {preview ? (
            <PickPreview
              key={pickKey(preview)}
              game={game}
              kind={kind}
              pick={preview}
              failed={failed[pickKey(preview)]}
              busy={busy}
              tv={tv}
              inUse={isInUse(preview)}
              onApply={() => apply.mutate({ pick: preview, close: false })}
              onBack={closePreview}
              onFailed={(reason) =>
                setFailed((now) => ({ ...now, [pickKey(preview)]: reason }))
              }
            />
          ) : null}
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
              disabled={
                busy ||
                !pending ||
                !!failed[pickKey(pending)] ||
                isInUse(pending)
              }
              onClick={() =>
                pending && apply.mutate({ pick: pending, close: true })
              }
            >
              Apply
            </Btn>
          </div>
        </footer>
        {tv ? (
          <div className="sh-ap__hints">
            <TvHints
              hints={
                preview
                  ? [
                      { action: 'confirm', label: 'Apply' },
                      { action: 'back', label: 'Back' },
                    ]
                  : [
                      { action: 'confirm', label: 'Preview' },
                      { action: 'favorite', label: 'Filters' },
                      { action: 'back', label: 'Close' },
                    ]
              }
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
              <b>{needsDesktop} Switch now?</b>
              <div className="sh-ap__r">
                <Btn
                  data-safe-choice
                  autoFocus
                  onClick={() => setNeedsDesktop(null)}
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
