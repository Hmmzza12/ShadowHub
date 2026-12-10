import { Icon, type IconName } from '@/components/icons'
import { playSound } from '@/features/sound/engine'
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useQuery } from '@tanstack/react-query'
import { splashThen } from '@/features/motion/play-splash'
import { staggerResults } from '@/features/motion/pack-2'
import { shakeIcon } from '@/features/motion/pack-3'
import { useNavigate } from '@tanstack/react-router'
import { requestCouchMode } from '@/features/couch/navigation'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { useCollections } from '@/features/shell/shell-data'
import { libraryIpc, playIpc, type LibraryItem } from '@/lib/ipc'
import './shell.css'

type Option =
  | {
      kind: 'game'
      id: string
      label: string
      meta: string
      coverId?: string | null
    }
  | { kind: 'collection'; id: string; label: string; meta: string }
  | {
      kind: 'action'
      id: string
      label: string
      meta: string
      icon: IconName
      run: () => void
    }

/** Underlines the matching letters; colour stays the text colour (Batch C). */
function highlight(text: string, query: string): ReactNode {
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1
  if (at < 0) return text
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + query.length)}</mark>
      {text.slice(at + query.length)}
    </>
  )
}

function gameMeta(game: LibraryItem) {
  const store = game.sources[0]?.sourceLabel ?? 'Personal'
  const installed = game.installations.some(
    (installation) => installation.state === 'installed',
  )
  return `${store} · ${installed ? 'Installed' : 'Not installed'}`
}

/**
 * Ctrl K: search everything (Batch C). Games first, then collections, then actions. Arrow keys
 * never leave the list; Enter opens; Ctrl+Enter plays a game that has one way to launch (W-C2).
 */
export function CommandPalette() {
  // The element that had focus when Ctrl K was pressed; focus returns there on close.
  const [opener, setOpener] = useState<HTMLElement | null | undefined>(
    undefined,
  )
  useEffect(() => {
    const open = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setOpener(
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null,
        )
      }
    }
    window.addEventListener('keydown', open)
    return () => window.removeEventListener('keydown', open)
  }, [])
  if (opener === undefined) return null
  return (
    <Palette
      onClose={() => {
        setOpener(undefined)
        if (opener?.isConnected) opener.focus()
      }}
    />
  )
}

const ACTIONS: {
  id: string
  label: string
  meta: string
  icon: IconName
  to?: { filter?: string }
  settings?: boolean
  tv?: boolean
}[] = [
  { id: 'all', label: 'Show all games', meta: 'Library', icon: 'grid', to: {} },
  {
    id: 'installed',
    label: 'Show installed games',
    meta: 'Library',
    icon: 'download',
    to: { filter: 'installed' },
  },
  {
    id: 'favorites',
    label: 'Show favorites',
    meta: 'Library',
    icon: 'star',
    to: { filter: 'favorites' },
  },
  {
    id: 'tv',
    label: 'Switch to Shadow Mode',
    meta: 'F11',
    icon: 'tv',
    tv: true,
  },
  {
    id: 'settings',
    label: 'Open settings',
    meta: 'Settings',
    icon: 'gear',
    settings: true,
  },
]

function Palette({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const navigate = useNavigate()
  const listId = useId()
  const [query, setQuery] = useState('')
  const [term, setTerm] = useState('')
  const [active, setActive] = useState(0)
  const collections = useCollections()
  // D66 (17): the results slide in one after another as the search changes.
  const list = useRef<HTMLUListElement>(null)
  // D66 (28): nothing found: the magnifier gives one gentle shake.
  const magnifier = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) element.showModal()
  }, [])
  useEffect(() => {
    const timer = setTimeout(() => setTerm(query.trim()), 120)
    return () => clearTimeout(timer)
  }, [query])

  const games = useQuery({
    queryKey: ['palette', 'games', term],
    queryFn: () => libraryIpc.page(0, 5, 'all', term.toLowerCase()),
    enabled: term.length > 0,
    retry: false,
  })

  const options = useMemo<Option[]>(() => {
    const q = term.toLowerCase()
    const found: Option[] = []
    if (q) {
      for (const game of games.data?.items ?? [])
        found.push({
          kind: 'game',
          id: game.id,
          label: game.title,
          meta: gameMeta(game),
          coverId: game.coverId,
        })
      const matching = (collections.data ?? [])
        .filter((collection) => collection.name.toLowerCase().includes(q))
        .slice(0, 5)
      for (const collection of matching)
        found.push({
          kind: 'collection',
          id: collection.id,
          label: collection.name,
          meta: `${collection.gameCount.toLocaleString()} ${collection.gameCount === 1 ? 'game' : 'games'}`,
        })
    }
    const actions: Option[] = ACTIONS.filter(
      (action) => !q || action.label.toLowerCase().includes(q),
    ).map((action) => ({
      kind: 'action',
      id: action.id,
      label: action.label,
      meta: action.meta,
      icon: action.icon,
      run: () => {
        if (action.tv) requestCouchMode(true)
        else if (action.settings) void navigate({ to: '/settings' })
        else void navigate({ to: '/library', search: action.to ?? {} })
      },
    }))
    return [...found, ...actions]
  }, [term, games.data, collections.data, navigate])

  const current = Math.min(active, Math.max(0, options.length - 1))

  const openGame = (title: string) =>
    void navigate({ to: '/library', search: { q: title } })

  const choose = (option: Option, play = false) => {
    onClose()
    if (option.kind === 'action') {
      option.run()
    } else if (option.kind === 'collection') {
      void navigate({
        to: '/library',
        search: { filter: `collection:${option.id}` },
      })
    } else if (play) {
      playIpc
        .choices(option.id)
        .then((choices) => {
          const usable = choices.filter((choice) => choice.available)
          if (usable.length === 1)
            return splashThen(option.label, () =>
              playIpc.launch(option.id, usable[0]!.associationId),
            )
          openGame(option.label)
        })
        .catch(() => openGame(option.label))
    } else {
      openGame(option.label)
    }
  }

  const groups: [string, Option['kind']][] = [
    ['Games', 'game'],
    ['Collections', 'collection'],
    ['Actions', 'action'],
  ]
  const optionId = (index: number) => `${listId}-${index}`
  const empty = term.length > 0 && !games.isFetching && options.length === 0
  const indexed = options.map((option, index) => ({ option, index }))
  const resultKey = options.map((option) => option.id).join('|')
  useEffect(() => {
    if (empty && magnifier.current) {
      void shakeIcon(magnifier.current)
      playSound('error')
    }
  }, [empty, term])
  useLayoutEffect(() => {
    if (term.length > 0 && list.current)
      staggerResults(
        list.current.querySelectorAll<HTMLElement>('[role="option"]'),
      )
  }, [term, resultKey])

  return (
    <dialog
      ref={dialog}
      className="sh-palette"
      aria-label="Search everything"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="sh-palette__input">
        <svg
          aria-hidden="true"
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          style={{ color: 'var(--sh-text-3)' }}
        >
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" />
        </svg>
        <input
          autoFocus
          role="combobox"
          aria-label="Search games, collections and actions"
          aria-expanded={options.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={options.length ? optionId(current) : undefined}
          value={query}
          placeholder="Search games, collections and actions"
          onChange={(event) => {
            setQuery(event.currentTarget.value)
            setActive(0)
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              if (!options.length) return
              const step = event.key === 'ArrowDown' ? 1 : -1
              setActive((current + step + options.length) % options.length)
            } else if (event.key === 'Enter' && options[current]) {
              event.preventDefault()
              choose(options[current], event.ctrlKey || event.metaKey)
            }
          }}
        />
        <kbd className="sh-kbd">Esc</kbd>
      </div>
      {empty ? (
        <div className="sh-palette__empty" role="status">
          <span
            className="sh-palette__magnifier"
            ref={magnifier}
            aria-hidden="true"
          >
            <Icon name="search" />
          </span>
          <strong>Nothing matches “{term}”</strong>
          <p>Check the spelling, or try part of the name.</p>
        </div>
      ) : (
        <ul
          id={listId}
          role="listbox"
          aria-label="Results"
          className="sh-palette__list"
          ref={list}
        >
          {groups.flatMap(([title, kind]) => {
            const items = indexed.filter(({ option }) => option.kind === kind)
            if (!items.length) return []
            return [
              <li key={kind} role="presentation" className="sh-palette__group">
                {title.toUpperCase()}
              </li>,
              ...items.map(({ option, index }) => (
                <li
                  key={`${option.kind}:${option.id}`}
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === current}
                  className="sh-palette__option"
                  onMouseMove={() => setActive(index)}
                  onClick={(event) =>
                    choose(option, event.ctrlKey || event.metaKey)
                  }
                >
                  <span className="sh-palette__icon" aria-hidden="true">
                    {option.kind === 'game' ? (
                      <CachedArtwork
                        id={option.coverId}
                        alt=""
                        className="sh-palette__cover"
                        fallback={option.label.slice(0, 1).toUpperCase()}
                      />
                    ) : option.kind === 'collection' ? (
                      <Icon name="stack" size={16} />
                    ) : (
                      <Icon name={option.icon} size={16} />
                    )}
                  </span>
                  <span className="sh-palette__label">
                    {highlight(option.label, term)}
                  </span>
                  <span className="sh-palette__meta">{option.meta}</span>
                  {option.kind === 'game' && index === current ? (
                    <span className="sh-palette__hint" aria-hidden="true">
                      Enter details · Ctrl+Enter play
                    </span>
                  ) : null}
                </li>
              )),
            ]
          })}
        </ul>
      )}
      <div className="sh-palette__footer" aria-hidden="true">
        <span>
          <kbd className="sh-kbd">↑</kbd>
          <kbd className="sh-kbd">↓</kbd>move
        </span>
        <span>
          <kbd className="sh-kbd">Enter</kbd>open
        </span>
        <span>
          <kbd className="sh-kbd">Ctrl</kbd>
          <kbd className="sh-kbd">Enter</kbd>play
        </span>
        <span>
          <kbd className="sh-kbd">Esc</kbd>close
        </span>
      </div>
    </dialog>
  )
}
