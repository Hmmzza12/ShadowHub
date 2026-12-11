import { useRef, useState, useLayoutEffect, type KeyboardEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { focusables } from '@/features/controller/spatial'
import { Btn } from '@/features/details/properties-kit'
import { toasts } from '@/features/feedback/toast-queue'
import { scaleIn } from '@/features/motion/moments'
import { artMatchIpc, type StoreCandidate } from '@/lib/art-match-ipc'
import { LIBRARY_COUNTS_QUERY_KEY } from '@/lib/collections-ipc'
import { libraryIpc, sourceIpc } from '@/lib/ipc'
import { manualIpc } from '@/lib/manual-ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { storeIpc } from '@/lib/store-ipc'
import { useSourceDescriptors } from './library-data'
import { librarySelection } from './selection'
import { closeness } from './match-words'
import { MatchPicture, StoreMatchStep } from './store-match-step'
import './add-game-window.css'

type Way = 'pc' | 'folder' | 'find'

const WAYS: readonly (readonly [Way, string, string, string])[] = [
  [
    'pc',
    'A game on this PC',
    'Pick its .exe file',
    'M14 3v5h5M6 3h8l5 5v13H6z',
  ],
  ['folder', 'Scan a folder', 'Finds every game inside', 'M3 7h6l2 2h10v10H3z'],
  [
    'find',
    'Find a game',
    'Search by name, add to Wishlist or Want to play',
    'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-3.5-3.5',
  ],
]

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path

/**
 * Add a game (design 09): one window with three ways in. A game on this PC (its .exe), a folder to scan, or a game
 * found by name for the Wishlist or "Want to play". Whatever is added, the store match step then suggests the Steam
 * games it may be, with their covers, so a game named in its own way still finds its art.
 */
export function AddGameWindow({
  onDone,
  first = 'pc',
}: {
  onDone: () => void
  first?: Way
}) {
  const client = useQueryClient()
  const dialog = useRef<HTMLDialogElement>(null)
  const [way, setWay] = useState<Way>(first)
  const [added, setAdded] = useState<{ id: string; title: string } | null>(null)

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    if (!element.open) element.showModal()
    element
      .querySelector<HTMLElement>('[data-safe-choice]')
      ?.focus({ preventScroll: true })
    void scaleIn(element)
    return () => {
      if (element.open) element.close()
    }
  }, [])

  const refresh = async () => {
    await client.invalidateQueries({ queryKey: ['library'] })
    void client.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
    void client.invalidateQueries({ queryKey: ['metadata'] })
    void client.invalidateQueries({ queryKey: ['store'] })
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
  const skipMatch = () => {
    if (added)
      void artMatchIpc.setSkipped(added.id, true).catch(() => undefined)
    onDone()
  }

  return (
    <dialog
      ref={dialog}
      className="sh-ag"
      aria-label="Add a game"
      onCancel={(event) => {
        event.preventDefault()
        onDone()
      }}
      onKeyDown={tab}
    >
      <header className="sh-ag__top">
        <h3>Add a game</h3>
        <button
          type="button"
          className="sh-ag__x"
          aria-label="Close"
          onClick={onDone}
        >
          ✕
        </button>
      </header>
      <div
        className="sh-ag__ways"
        role="tablist"
        aria-label="Ways to add a game"
      >
        {WAYS.map(([id, name, hint, icon]) => (
          <button
            key={id}
            type="button"
            role="tab"
            className="sh-ag__way"
            aria-selected={way === id}
            disabled={added !== null}
            onClick={() => setWay(id)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d={icon} />
            </svg>
            <b>{name}</b>
            <span>{hint}</span>
          </button>
        ))}
      </div>
      {way === 'pc' ? (
        <GameOnThisPc
          added={added}
          onAdded={async (game) => {
            setAdded(game)
            await refresh()
            const found = await libraryIpc
              .page(0, 1, `game:${game.id}`, '')
              .catch(() => null)
            if (found?.items[0]) librarySelection.select(found.items[0])
          }}
          onClose={onDone}
          onSkip={skipMatch}
        />
      ) : way === 'folder' ? (
        <ScanFolder onDone={onDone} refresh={refresh} />
      ) : (
        <FindGame onDone={onDone} refresh={refresh} />
      )}
    </dialog>
  )
}

function GameOnThisPc({
  added,
  onAdded,
  onClose,
  onSkip,
}: {
  added: { id: string; title: string } | null
  onAdded: (game: { id: string; title: string }) => Promise<void>
  onClose: () => void
  onSkip: () => void
}) {
  const [program, setProgram] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [error, setError] = useState<string | null>(null)
  const choose = async () => {
    const path = await manualIpc.pickProgram().catch(() => null)
    if (!path) return
    setProgram(path)
    setError(null)
    // A sensible starting name: the program's file name without ".exe".
    if (!title.trim()) setTitle(fileName(path).replace(/\.exe$/i, ''))
  }
  const add = useMutation({
    mutationFn: () => manualIpc.add(title.trim(), program ?? '', null),
    onSuccess: async (id) => {
      toasts.done({ title: 'Game added', detail: title.trim() })
      await onAdded({ id, title: title.trim() })
    },
    onError: (cause) =>
      setError(
        typeof cause === 'string' ? cause : 'The game could not be added.',
      ),
  })
  const submit = () => {
    if (!program) return setError('Choose the game’s program.')
    if (!title.trim()) return setError('Give the game a name.')
    add.mutate()
  }
  if (added)
    return (
      <>
        <div className="sh-ag__step">
          <div className="sh-ag__cap">
            2 · Is it one of these? · from the Steam store
          </div>
          <StoreMatchStep gameId={added.id} title={added.title} />
        </div>
        <footer className="sh-ag__foot">
          <span>
            Your name stays “{added.title}” unless you choose the store name.
          </span>
          <div className="sh-ag__r">
            <Btn onClick={onSkip}>Skip match</Btn>
            <Btn tone="primary" data-safe-choice onClick={onClose}>
              Done
            </Btn>
          </div>
        </footer>
      </>
    )
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <div className="sh-ag__step">
        <div className="sh-ag__cap">1 · Game file</div>
        <div className="sh-ag__file">
          <div
            className="sh-ag__inp sh-ag__inp--mono"
            title={program ?? undefined}
            aria-label="Game file"
          >
            {program ?? 'No game file chosen'}
          </div>
          <Btn onClick={() => void choose()}>
            {program ? 'Change…' : 'Choose file…'}
          </Btn>
        </div>
        <div className="sh-ag__fld">
          <label htmlFor="sh-ag-name">Name</label>
          <input
            id="sh-ag-name"
            className="sh-ag__inp"
            maxLength={512}
            value={title}
            onChange={(event) => {
              setTitle(event.currentTarget.value)
              setError(null)
            }}
          />
        </div>
        {error ? (
          <p className="sh-ag__error" role="alert">
            <span aria-hidden="true">●</span> {error}
          </p>
        ) : null}
      </div>
      <footer className="sh-ag__foot">
        <span>Next, SHADOW HUB suggests store matches with covers for it.</span>
        <div className="sh-ag__r">
          <Btn data-safe-choice onClick={onClose}>
            Cancel
          </Btn>
          <Btn tone="primary" disabled={add.isPending} onClick={submit}>
            {add.isPending ? 'Adding…' : 'Add game'}
          </Btn>
        </div>
      </footer>
    </form>
  )
}

function ScanFolder({
  onDone,
  refresh,
}: {
  onDone: () => void
  refresh: () => Promise<void>
}) {
  const sources = useSourceDescriptors()
  const folders = (sources.data ?? []).find(
    (source) => source.sourceTypeId === 'folder',
  )
  const stores = (sources.data ?? []).filter(
    (source) =>
      source.libraryScan &&
      source.sourceTypeId !== 'folder' &&
      (source.availability === 'available' ||
        source.availability === 'degraded'),
  )
  const [error, setError] = useState<string | null>(null)
  const scan = useMutation({
    mutationFn: async () => {
      if (!folders) throw 'Game folders are not available.'
      const chosen = await manualIpc
        .pickFolder('Choose a folder with games')
        .catch(() => null)
      if (!chosen) return null
      const known = await sourceIpc.paths(folders.sourceInstanceId)
      if (known.some((path) => path.toLowerCase() === chosen.toLowerCase()))
        throw 'That folder is already in the list.'
      await sourceIpc.savePaths(folders.sourceInstanceId, [...known, chosen])
      await sourceIpc.start(folders.sourceInstanceId)
      return chosen
    },
    onSuccess: async (chosen) => {
      if (!chosen) return
      toasts.done({ title: 'Scanning a folder', detail: fileName(chosen) })
      await refresh()
      onDone()
    },
    onError: (cause) =>
      setError(
        typeof cause === 'string'
          ? cause
          : 'The game folder could not be added.',
      ),
  })
  const again = useMutation({
    mutationFn: () =>
      Promise.allSettled(
        stores.map((source) => sourceIpc.start(source.sourceInstanceId)),
      ),
    onSuccess: async () => {
      toasts.done({
        title: 'Scanning this PC',
        detail: `${stores.length} ${stores.length === 1 ? 'store' : 'stores'}`,
      })
      await refresh()
      onDone()
    },
  })
  return (
    <>
      <div className="sh-ag__step">
        <div className="sh-ag__cap">Choose a folder</div>
        <p className="sh-ag__text">
          SHADOW HUB looks inside the folder for games and adds each one it
          finds. The folder is kept in Settings › Library &amp; sources, and
          scanned again whenever you scan.
        </p>
        <div className="sh-ag__more">
          <Btn
            tone="primary"
            data-safe-choice
            disabled={scan.isPending || !folders}
            onClick={() => scan.mutate()}
          >
            {scan.isPending ? 'Scanning…' : 'Choose a folder…'}
          </Btn>
          <Btn
            disabled={again.isPending || stores.length === 0}
            onClick={() => again.mutate()}
          >
            Scan this PC’s stores again
          </Btn>
        </div>
        {error ? (
          <p className="sh-ag__error" role="alert">
            <span aria-hidden="true">●</span> {error}
          </p>
        ) : null}
      </div>
      <footer className="sh-ag__foot">
        <span>Each game found gets suggested store matches too.</span>
        <div className="sh-ag__r">
          <Btn onClick={onDone}>Close</Btn>
        </div>
      </footer>
    </>
  )
}

function FindGame({
  onDone,
  refresh,
}: {
  onDone: () => void
  refresh: () => Promise<void>
}) {
  const [term, setTerm] = useState('')
  const [asked, setAsked] = useState<string | null>(null)
  const [picked, setPicked] = useState<StoreCandidate | null>(null)
  const [error, setError] = useState<string | null>(null)
  const found = useQuery({
    queryKey: ['art-match', 'search', asked],
    queryFn: () => artMatchIpc.search(asked!),
    enabled: asked !== null,
    retry: false,
  })
  const results = (found.data ?? []).slice(0, 8)
  const wishlist = useMutation({
    mutationFn: (candidate: StoreCandidate) =>
      storeIpc.add(candidate.appId, candidate.title),
    onSuccess: async (_id, candidate) => {
      toasts.done({ title: 'Added to wishlist', detail: candidate.title })
      await refresh()
      onDone()
    },
    onError: () => setError('It could not be added to the wishlist.'),
  })
  const want = useMutation({
    mutationFn: async (candidate: StoreCandidate) => {
      const id = await metadataIpc.add(candidate.title)
      const details = await metadataIpc.details(id)
      await metadataIpc.collection(
        {
          gameId: id,
          favorite: details.collection?.favorite ?? false,
          status: 'wanted',
          hidden: false,
          updatedAt: 0,
        },
        details.revision,
      )
      await artMatchIpc
        .link(id, candidate.appId, candidate.title, candidate.image)
        .catch(() => 0)
    },
    onSuccess: async (_value, candidate) => {
      toasts.done({ title: 'Added to Want to play', detail: candidate.title })
      await refresh()
      onDone()
    },
    onError: () => setError('It could not be added.'),
  })
  const busy = wishlist.isPending || want.isPending
  return (
    <>
      <div className="sh-ag__step">
        <div className="sh-ag__cap">Search the Steam store by name</div>
        <form
          className="sh-ag__file"
          onSubmit={(event) => {
            event.preventDefault()
            if (term.trim()) {
              setAsked(term.trim())
              setPicked(null)
              setError(null)
            }
          }}
        >
          <input
            className="sh-ag__inp"
            aria-label="Game name"
            maxLength={200}
            value={term}
            placeholder="Resident Evil 9"
            onChange={(event) => setTerm(event.currentTarget.value)}
          />
          <Btn tone="primary" onClick={() => setAsked(term.trim() || null)}>
            Search
          </Btn>
        </form>
        {asked !== null && found.isPending ? (
          <p role="status" className="sh-ag__text">
            Searching…
          </p>
        ) : null}
        {found.isError ? (
          <p role="alert" className="sh-ag__error">
            Steam’s store could not be searched. Try again in a moment.
          </p>
        ) : null}
        {found.isSuccess && results.length === 0 ? (
          <p className="sh-ag__text">Nothing on Steam goes by that name.</p>
        ) : null}
        {results.length ? (
          <div
            className="sh-sm__grid sh-ag__results"
            role="group"
            aria-label="Search results"
          >
            {results.map((candidate) => (
              <button
                key={candidate.appId}
                type="button"
                className="sh-sm__opt"
                data-on={picked?.appId === candidate.appId || undefined}
                aria-label={`Choose ${candidate.title}`}
                onClick={() => setPicked(candidate)}
              >
                <MatchPicture candidate={candidate} />
                <b>{candidate.title}</b>
                <span>{closeness(candidate.score)}</span>
              </button>
            ))}
          </div>
        ) : null}
        {error ? (
          <p className="sh-ag__error" role="alert">
            <span aria-hidden="true">●</span> {error}
          </p>
        ) : null}
      </div>
      <footer className="sh-ag__foot">
        <span>
          {picked
            ? `${picked.title} — nothing is bought or installed.`
            : 'Choose a game to add it to your Wishlist or to Want to play.'}
        </span>
        <div className="sh-ag__r">
          <Btn data-safe-choice onClick={onDone}>
            Cancel
          </Btn>
          <Btn
            disabled={!picked || busy}
            onClick={() => picked && want.mutate(picked)}
          >
            Want to play
          </Btn>
          <Btn
            tone="primary"
            disabled={!picked || busy}
            onClick={() => picked && wishlist.mutate(picked)}
          >
            Add to Wishlist
          </Btn>
        </div>
      </footer>
    </>
  )
}
