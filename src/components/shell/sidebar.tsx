import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { Link, useNavigate, useRouterState } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { Icon } from '@/components/icons'
import { StoreMark } from '@/components/library/store-mark'
import { ConfirmDialog } from '@/components/feedback/confirm-dialog'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import { toasts } from '@/features/feedback/toast-queue'
import {
  useCollections,
  useFailingSources,
  useLibraryCounts,
} from '@/features/shell/shell-data'
import {
  collectionsIpc,
  COLLECTIONS_QUERY_KEY,
  LIBRARY_COUNTS_QUERY_KEY,
  type UserCollection,
} from '@/lib/collections-ipc'
import { PlayAction } from '@/features/details/play-action'
import { animateTo, motionAllowed } from '@/features/motion/motion'
import { useUiPreferences } from '@/features/settings/ui-preferences'
import { systemName, systemShort } from '@/features/settings/emulator-systems'
import { useGamesWithoutFolder } from '@/features/saves/missing-folders'
import { libraryIpc } from '@/lib/ipc'
import { saveIpc } from '@/lib/save-ipc'
import { ProfileCard } from './profile-card'
import './shell.css'
import { useWishlistCount } from '@/features/store/store-data'

/** A group shows this many items before "Show all"; one extra item is simply shown. */
const VISIBLE_ITEMS = 5

const count = (value: number | undefined) =>
  value === undefined ? '…' : value.toLocaleString()

/**
 * The full sidebar's counts are exact, and read "999+" above 999; the accessible label keeps the real number.
 * The rail has no count badges at all: its counts are in the names and tooltips (D71).
 */
const badge = (value: string) => {
  const digits = Number(value.replace(/\D/g, ''))
  return /^[\d,.\s]+$/.test(value) && digits > 999 ? '999+' : value
}

/**
 * The list the library shows. Read from the router's location: the shell sits above the library
 * route, so the route's own validated search is not visible here.
 */
function useActiveFilter() {
  const location = useRouterState({ select: (state) => state.location })
  if (location.pathname !== '/library') return null
  const filter = (location.search as { filter?: unknown }).filter
  return typeof filter === 'string' ? filter : 'all'
}

function NavItem({
  filter,
  label,
  icon,
  value,
  error,
}: {
  filter: string
  label: string
  icon: ReactNode
  value: string
  error?: boolean
}) {
  const active = useActiveFilter() === filter
  return (
    <Link
      to="/library"
      search={filter === 'all' ? {} : { filter }}
      // The router's own match treats {} as part of every search, which would mark "All games"
      // current on every list; an exact match keeps its marking in line with ours.
      activeOptions={{ exact: true, includeSearch: true }}
      className={error ? 'sh-nav-item sh-nav-item--error' : 'sh-nav-item'}
      aria-current={active ? 'page' : undefined}
      aria-label={error ? `${label}, couldn't read` : `${label}, ${value}`}
      title={label}
    >
      <span className="sh-nav-item__icon" aria-hidden="true">
        {icon}
      </span>
      <span className="sh-nav-item__label">{label}</span>
      <span className="sh-nav-item__count" aria-hidden="true">
        {error ? (
          <>
            <span className="sh-dot sh-dot--problems" />
            Couldn’t read
          </>
        ) : (
          badge(value)
        )}
      </span>
    </Link>
  )
}

/** DISCOVER rows: pages, not library lists (Store and Wishlist arrive in 5C E). */
function PageItem({
  page,
  label,
  icon,
  value,
  preview = false,
}: {
  page: string
  label: string
  icon: ReactNode
  value?: string
  /** Not finished: the full sidebar says so beside the name. */
  preview?: boolean
}) {
  const path = useRouterState({ select: (state) => state.location.pathname })
  const active = path === `/discover/${page}`
  return (
    <Link
      to="/discover/$page"
      params={{ page }}
      className="sh-nav-item"
      aria-current={active ? 'page' : undefined}
      aria-label={value === undefined ? undefined : `${label}, ${value}`}
      title={label}
    >
      <span className="sh-nav-item__icon" aria-hidden="true">
        {icon}
      </span>
      <span className="sh-nav-item__label">{label}</span>
      {preview ? <span className="sh-nav-item__tag">Preview</span> : null}
      {value === undefined ? null : (
        <span className="sh-nav-item__count" aria-hidden="true">
          {badge(value)}
        </span>
      )}
    </Link>
  )
}

/** CONTINUE: the last game played, with the same Play as its page (OB1). */
function ContinueCard() {
  const navigate = useNavigate()
  const last = useQuery({
    queryKey: ['library', 'continue'],
    queryFn: () =>
      libraryIpc.page(0, 1, 'recent', '', {
        sort: 'recent',
        installedOnly: false,
      }),
    retry: false,
  })
  const game = last.data?.items[0]
  if (!game?.lastPlayedAt) return null
  return (
    <div
      className="sh-continue"
      aria-label={`Continue: ${game.title}`}
      role="group"
    >
      <button
        type="button"
        className="sh-continue__open"
        onClick={() =>
          void navigate({ to: '/game/$gameId', params: { gameId: game.id } })
        }
      >
        <span className="sh-continue__k">CONTINUE</span>
        <span className="sh-continue__t">{game.title}</span>
      </button>
      <PlayAction game={game} />
    </div>
  )
}

/** The saves meter (OB1 signature): how many games with a save location are backed up. */
function SavesMeter() {
  const navigate = useNavigate()
  const view = useQuery({
    queryKey: ['saves', null],
    queryFn: () => saveIpc.view(null),
    retry: false,
  })
  const missing = useGamesWithoutFolder()
  const games = new Map<string, boolean>()
  for (const profile of view.data?.profiles ?? []) {
    const copies = profile.history.some((s) => s.state !== 'pruned')
    games.set(
      profile.profile.gameId,
      copies || !!games.get(profile.profile.gameId),
    )
  }
  // A game whose folder can't be found isn't protected now, whatever copies it has.
  const gone = [...games.keys()].filter((id) => missing.has(id)).length
  const total = games.size
  if (!view.data || total === 0) return null
  const safe = [...games].filter(
    ([id, copied]) => copied && !missing.has(id),
  ).length
  const waiting = total - safe - gone
  return (
    <div className="sh-meter" data-saves-pulse>
      <div className="sh-meter__t">
        <span>Saves protected</span>
        <b data-copies>
          {safe} of {total}
        </b>
      </div>
      <div
        className="sh-meter__bar"
        role="meter"
        aria-label="Saves protected"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={safe}
      >
        <i style={{ width: `${(safe / total) * 100}%` }} />
      </div>
      {waiting + gone > 0 ? (
        <div className="sh-meter__d">
          {[
            gone
              ? `${gone} save ${gone === 1 ? 'folder' : 'folders'} missing`
              : null,
            waiting
              ? `${waiting} ${waiting === 1 ? 'game is' : 'games are'} not backed up yet`
              : null,
          ]
            .filter(Boolean)
            .join(' · ')}{' '}
          ·{' '}
          <button
            type="button"
            className="sh-set-link"
            onClick={() =>
              void navigate({
                to: '/settings',
                search: { page: gone ? 'save-rules' : 'saves' },
              })
            }
          >
            Fix
          </button>
        </div>
      ) : null}
    </div>
  )
}

function Section({
  title,
  action,
  children,
}: {
  title: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="sh-section" aria-label={title}>
      <div className="sh-section__head">
        <span>{title}</span>
        {action}
      </div>
      {children}
    </section>
  )
}

/** First items plus "Show all N ›" once a group grows long. */
/**
 * Libraries of emulator games: shown as one "Emulators" row, opened into one row per system.
 * These two source names are written out here on purpose, an exception to "no source-specific code in the
 * shell": ROM folders (`emulation-local`, sources/emulation) and RPCS3's own game list (`rpcs3-local`,
 * sources/ps3/library.rs). A new emulator library is added here and to `ONE_SYSTEM_SOURCES` in
 * src-tauri/src/sources/mod.rs.
 */
const EMULATOR_SOURCES = new Set(['emulation-local', 'rpcs3-local'])

/** One source row in the sidebar: a store or library, or the Emulators row. */
type SourceRow =
  | {
      kind: 'source'
      id: string
      name: string
      count: number
      failing: boolean
    }
  | { kind: 'emulators'; count: number; failing: boolean }

/** "Emulators": the total, opened into one row per system with its short text tag (never a console logo). */
function EmulatorsItem({
  count: total,
  failing,
  systems,
}: {
  count: number
  failing: boolean
  systems: { platform: string; count: number }[]
}) {
  const active = useActiveFilter()
  const [open, setOpen] = useState((active ?? '').startsWith('platform:'))
  const rows = [...systems]
    .filter((system) => system.count > 0)
    .sort((a, b) => b.count - a.count || a.platform.localeCompare(b.platform))
  const value = count(total)
  return (
    <>
      <button
        type="button"
        className={
          failing
            ? 'sh-nav-item sh-nav-item--error sh-nav-item--group'
            : 'sh-nav-item sh-nav-item--group'
        }
        aria-expanded={open}
        aria-label={
          failing ? 'Emulators, couldn’t read' : `Emulators, ${value}`
        }
        title="Emulators"
        onClick={() => setOpen(!open)}
      >
        <span className="sh-nav-item__icon" aria-hidden="true">
          <StoreMark source="emulation" label="Emulators" />
        </span>
        <span className="sh-nav-item__label">Emulators</span>
        <span className="sh-nav-item__count" aria-hidden="true">
          {failing ? (
            <>
              <span className="sh-dot sh-dot--problems" />
              Couldn’t read
            </>
          ) : (
            badge(value)
          )}
        </span>
      </button>
      {open
        ? rows.map((system) => (
            <div className="sh-nav-sub" key={system.platform}>
              <NavItem
                filter={`platform:${system.platform}`}
                label={systemName(system.platform)}
                icon={
                  <span className="sh-nav-tag">
                    {systemShort(system.platform)}
                  </span>
                }
                value={count(system.count)}
              />
            </div>
          ))
        : null}
    </>
  )
}

function Overflowing<T>({
  items,
  render,
  noun,
}: {
  items: T[]
  render: (item: T) => ReactNode
  noun: string
}) {
  const [all, setAll] = useState(false)
  const long = items.length > VISIBLE_ITEMS + 1
  const shown = long && !all ? items.slice(0, VISIBLE_ITEMS) : items
  return (
    <>
      {shown.map(render)}
      {long ? (
        <button
          type="button"
          className="sh-nav-item sh-nav-item--more"
          aria-expanded={all}
          aria-label={
            all ? `Show fewer ${noun}` : `Show all ${items.length} ${noun}`
          }
          onClick={() => setAll(!all)}
        >
          {all ? 'Show fewer' : `Show all ${items.length.toLocaleString()} ›`}
        </button>
      ) : null}
    </>
  )
}

function SidebarPanel({
  mode,
  hidden = false,
  pinned = false,
  onPin,
  onOpen,
  toggleRef,
}: {
  mode: 'rail' | 'full'
  /** The rail is covered (and hidden from assistive technology) while the full sidebar is open. */
  hidden?: boolean
  pinned?: boolean
  onPin?: () => void
  onOpen?: () => void
  toggleRef?: RefObject<HTMLButtonElement | null>
}) {
  const counts = useLibraryCounts()
  const wishlist = useWishlistCount()
  const collections = useCollections()
  const failing = useFailingSources()
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<UserCollection | null>(null)
  const c = counts.data
  // One entry per source that has games, plus any that failed to read (D33 sidebar); emulator libraries
  // are one "Emulators" row. Sorted by how many games each has.
  const emulatorsFailing = [...EMULATOR_SOURCES].some((id) => failing.has(id))
  const stores: SourceRow[] = [
    ...(c?.sources ?? [])
      .filter((source) => !EMULATOR_SOURCES.has(source.sourceInstanceId))
      .map((source): SourceRow => ({
        kind: 'source',
        id: source.sourceInstanceId,
        name: source.displayName,
        count: source.count,
        failing: failing.has(source.sourceInstanceId),
      })),
    {
      kind: 'emulators' as const,
      count: c?.emulators ?? 0,
      failing: emulatorsFailing,
    },
  ]
    .filter((row) => row.count > 0 || row.failing)
    // A source that failed to read comes first, so the problem is never behind "Show all".
    .sort((a, b) => Number(b.failing) - Number(a.failing) || b.count - a.count)

  return (
    <nav
      className="sh-sidebar"
      data-mode={mode}
      aria-label={mode === 'rail' ? 'Library' : 'Library, expanded'}
      aria-hidden={hidden || undefined}
      inert={hidden || undefined}
    >
      {mode === 'rail' ? (
        <button
          ref={toggleRef}
          type="button"
          className="sh-rail__toggle"
          aria-label="Show the full sidebar"
          aria-controls="sh-flyout"
          title="Show the full sidebar (Ctrl B)"
          onClick={onOpen}
        >
          <Icon name="menu" />
        </button>
      ) : (
        <div className="sh-sidebar__top">
          <span className="sh-sidebar__title">Browse</span>
          <button
            type="button"
            className="sh-pin"
            aria-pressed={pinned}
            title={
              pinned
                ? 'Let the sidebar close again'
                : 'Keep the sidebar open (Ctrl B closes it)'
            }
            onClick={onPin}
          >
            <Icon name="pin" size={16} />
            {pinned ? 'Pinned' : 'Pin'}
          </button>
        </div>
      )}
      <div className="sh-sidebar__scroll">
        <ContinueCard />
        <Section title="Library">
          <NavItem
            filter="all"
            label="All games"
            icon={<Icon name="grid" />}
            value={count(c?.all)}
          />
          <NavItem
            filter="recent"
            label="Recently played"
            icon={<Icon name="clock" />}
            value={count(c?.recent)}
          />
          <NavItem
            filter="favorites"
            label="Favorites"
            icon={<Icon name="star" />}
            value={count(c?.favorites)}
          />
          <NavItem
            filter="installed"
            label="Installed"
            icon={<Icon name="download" />}
            value={count(c?.installed)}
          />
          {/* Only while some game's page asks which Steam game it is. */}
          {(c?.unmatched ?? 0) > 0 ? (
            <NavItem
              filter="unmatched"
              label="Needs a match"
              icon={<Icon name="search" />}
              value={count(c?.unmatched)}
            />
          ) : null}
        </Section>

        <Section title="Discover">
          {/* "What to play tonight" and "Smart collections" are sample pages (preview-pages.tsx): out of the
              menu until they work with the person's own games. A finished one goes back here and in
              discover-page.tsx. */}
          <PageItem page="store" label="Store" icon={<Icon name="bag" />} />
          <PageItem
            page="wishlist"
            label="Wishlist"
            icon={<Icon name="heart" />}
            value={
              wishlist.data === undefined ? undefined : String(wishlist.data)
            }
          />
          <PageItem page="stats" label="Stats" icon={<Icon name="chart" />} />
        </Section>

        <Section title="Status">
          {/* Wanted is part of the Wishlist now (D52). */}
          <NavItem
            filter="backlog"
            label="Want to play"
            icon={<Icon name="list" />}
            value={count(c?.backlog)}
          />
          <NavItem
            filter="playing"
            label="Playing"
            icon={<Icon name="playc" />}
            value={count(c?.playing)}
          />
          <NavItem
            filter="completed"
            label="Beaten"
            icon={<Icon name="check" />}
            value={count(c?.completed)}
          />
        </Section>

        {stores.length > 0 ? (
          <Section title="Sources">
            <Overflowing
              noun="sources"
              items={stores}
              render={(source) =>
                source.kind === 'emulators' ? (
                  <EmulatorsItem
                    key="emulators"
                    count={source.count}
                    failing={source.failing}
                    systems={c?.systems ?? []}
                  />
                ) : (
                  <NavItem
                    key={source.id}
                    filter={`source:${source.id}`}
                    label={source.name}
                    icon={<StoreMark source={source.id} label={source.name} />}
                    value={count(source.count)}
                    error={source.failing}
                  />
                )
              }
            />
          </Section>
        ) : null}

        <Section
          title="Collections"
          action={
            <button
              type="button"
              className="sh-section__add"
              aria-label="New collection"
              title="New collection"
              onClick={() => setCreating(true)}
            >
              +
            </button>
          }
        >
          {creating ? (
            <NewCollection onDone={() => setCreating(false)} />
          ) : null}
          <Overflowing
            noun="collections"
            items={collections.data ?? []}
            render={(collection) => (
              <div
                className="sh-nav-row"
                key={collection.id}
                data-collection-id={collection.id}
              >
                <NavItem
                  filter={`collection:${collection.id}`}
                  label={collection.name}
                  icon={collection.name.slice(0, 1).toUpperCase()}
                  value={count(collection.gameCount)}
                />
                <button
                  type="button"
                  className="sh-more"
                  aria-label={`Edit ${collection.name}`}
                  onClick={() => setEditing(collection)}
                >
                  ⋯
                </button>
              </div>
            )}
          />
        </Section>
        {(c?.hidden ?? 0) > 0 ? (
          <div className="sh-sidebar__tail">
            <NavItem
              filter="hidden"
              label="Hidden games"
              icon={<Icon name="eyeoff" />}
              value={count(c?.hidden)}
            />
          </div>
        ) : null}
      </div>
      {mode === 'rail' ? (
        <Link
          to="/settings"
          className="sh-nav-item sh-rail__settings"
          aria-label="Settings"
          title="Settings"
        >
          <span className="sh-nav-item__icon" aria-hidden="true">
            <Icon name="gear" />
          </span>
        </Link>
      ) : null}
      <SavesMeter />
      <ProfileCard />
      {editing ? (
        <EditCollection collection={editing} onDone={() => setEditing(null)} />
      ) : null}
    </nav>
  )
}

type Reveal = 'closed' | 'hover' | 'sticky'

/**
 * D53: the sidebar is a slim 64 px icon rail (icons, count badges, tooltips). Hovering it for
 * 150 ms, clicking the ≡ button or pressing Ctrl B slides the full sidebar OVER the content, so
 * nothing moves. It closes when the mouse leaves (hover), on Esc, on a click or focus outside, or
 * after a link is followed; a pin keeps it open (remembered on this PC). Anime.js moves it
 * (220 ms out, labels fading in 20 ms apart) and the motion guard makes it instant when motion is
 * off. Both the rail and the full sidebar are the same list; only one is exposed at a time.
 */
export function Sidebar() {
  const ui = useUiPreferences()
  const pinned = ui.preferences.sidebarPinned
  const [reveal, setReveal] = useState<Reveal>('closed')
  const open = pinned || reveal !== 'closed'
  const host = useRef<HTMLDivElement>(null)
  const flyout = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const timer = useRef<number | null>(null)
  const openNow = useRef(open)
  useEffect(() => {
    openNow.current = open
  }, [open])

  const closeAll = (restoreFocus = false) => {
    setReveal('closed')
    if (restoreFocus) requestAnimationFrame(() => toggle.current?.focus())
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        event.key.toLowerCase() === 'b'
      ) {
        event.preventDefault()
        if (openNow.current) {
          if (pinned) ui.update({ sidebarPinned: false })
          setReveal('closed')
        } else setReveal('sticky')
      } else if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        openNow.current &&
        !pinned
      ) {
        setReveal('closed')
        // The rail is back in reach once this update has been drawn.
        requestAnimationFrame(() => toggle.current?.focus())
      }
    }
    const onPointer = (event: PointerEvent) => {
      if (host.current && !host.current.contains(event.target as Node))
        setReveal((now) => (now === 'sticky' ? 'closed' : now))
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onPointer)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onPointer)
    }
  }, [pinned, ui])

  useEffect(() => {
    const el = flyout.current
    if (!el) return
    if (open) {
      el.dataset.shown = 'true'
      void animateTo(el, { translateX: 0 }, { duration: 220, ease: 'out(3)' })
      if (motionAllowed()) {
        const labels = [
          ...el.querySelectorAll<HTMLElement>(
            '.sh-section__head, .sh-nav-item__label, .sh-nav-item__count',
          ),
        ].slice(0, 60)
        labels.forEach((label, index) => {
          label.style.opacity = '0'
          void animateTo(
            label,
            { opacity: 1 },
            { duration: 160, delay: 40 + Math.min(index, 12) * 20 },
          )
        })
      }
    } else {
      void animateTo(el, { translateX: '-100%' }, { duration: 180 }).then(
        () => {
          if (!openNow.current) delete el.dataset.shown
        },
      )
    }
  }, [open])

  return (
    <div
      ref={host}
      className="sh-rail-host"
      onMouseEnter={() => {
        if (open || timer.current !== null) return
        timer.current = window.setTimeout(() => {
          timer.current = null
          setReveal((now) => (now === 'closed' ? 'hover' : now))
        }, 150)
      }}
      onMouseLeave={() => {
        if (timer.current !== null) window.clearTimeout(timer.current)
        timer.current = null
        setReveal((now) => (now === 'hover' ? 'closed' : now))
      }}
      onBlur={(event) => {
        if (
          reveal === 'sticky' &&
          event.relatedTarget instanceof Node &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          closeAll()
      }}
    >
      <SidebarPanel
        mode="rail"
        hidden={open}
        toggleRef={toggle}
        onOpen={() => {
          setReveal('sticky')
          requestAnimationFrame(() =>
            flyout.current
              ?.querySelector<HTMLElement>('a, button:not([disabled])')
              ?.focus(),
          )
        }}
      />
      <div
        ref={flyout}
        id="sh-flyout"
        className="sh-flyout"
        data-open={open}
        inert={!open}
        aria-hidden={!open}
        onClick={(event) => {
          if (!pinned && (event.target as HTMLElement).closest('a')) closeAll()
        }}
      >
        <SidebarPanel
          mode="full"
          pinned={pinned}
          onPin={() => ui.update({ sidebarPinned: !pinned })}
        />
      </div>
    </div>
  )
}

function useRefreshCollections() {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: COLLECTIONS_QUERY_KEY })
    void queryClient.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
  }
}

function NewCollection({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const refresh = useRefreshCollections()
  const navigate = useNavigate()
  const submit = async () => {
    try {
      const created = await collectionsIpc.create(name)
      refresh()
      onDone()
      void navigate({
        to: '/library',
        search: { filter: `collection:${created.id}` },
      })
    } catch (cause) {
      setError(
        typeof cause === 'string'
          ? cause
          : 'The collection could not be created.',
      )
    }
  }
  return (
    <form
      className="sh-new-collection sh-field"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <label className="sr-only" htmlFor="sh-new-collection">
        Collection name
      </label>
      <input
        id="sh-new-collection"
        className="sh-input"
        autoFocus
        maxLength={80}
        placeholder="Collection name"
        value={name}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? 'sh-new-collection-error' : undefined}
        onChange={(event) => {
          setName(event.currentTarget.value)
          setError(null)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            onDone()
          }
        }}
      />
      {error ? (
        <p
          id="sh-new-collection-error"
          className="sh-field__message sh-field__message--error"
        >
          <span aria-hidden="true">●</span> {error}
        </p>
      ) : null}
    </form>
  )
}

function EditCollection({
  collection,
  onDone,
}: {
  collection: UserCollection
  onDone: () => void
}) {
  const [name, setName] = useState(collection.name)
  const [error, setError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const refresh = useRefreshCollections()
  const navigate = useNavigate()
  const active = useActiveFilter() === `collection:${collection.id}`

  const save = async () => {
    try {
      await collectionsIpc.rename(collection.id, name)
      refresh()
      onDone()
    } catch (cause) {
      setError(
        typeof cause === 'string'
          ? cause
          : 'The collection could not be renamed.',
      )
    }
  }
  const remove = async () => {
    try {
      await collectionsIpc.remove(collection.id)
      refresh()
      toasts.done({ title: 'Collection deleted', detail: collection.name })
      if (active) void navigate({ to: '/library', search: {} })
      onDone()
    } catch (cause) {
      setError(
        typeof cause === 'string'
          ? cause
          : 'The collection could not be deleted.',
      )
      setConfirmDelete(false)
    }
  }

  if (confirmDelete)
    return (
      <ConfirmDialog
        open
        tone="danger"
        title={`Delete “${collection.name}”?`}
        description="The games stay in your library. Only the collection is removed."
        confirmLabel="Delete collection"
        onConfirm={() => void remove()}
        onCancel={() => setConfirmDelete(false)}
      />
    )
  return (
    <ModalDialog
      open
      title="Edit collection"
      onCancel={onDone}
      actions={
        <>
          <Button variant="ghost" onClick={() => setConfirmDelete(true)}>
            Delete…
          </Button>
          <Button variant="ghost" data-safe-choice onClick={onDone}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <form
        className="sh-field"
        style={{ marginTop: 14 }}
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <label htmlFor="sh-edit-collection">Name</label>
        <input
          id="sh-edit-collection"
          className="sh-input"
          maxLength={80}
          value={name}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'sh-edit-collection-error' : undefined}
          onChange={(event) => {
            setName(event.currentTarget.value)
            setError(null)
          }}
        />
        {error ? (
          <p
            id="sh-edit-collection-error"
            className="sh-field__message sh-field__message--error"
          >
            <span aria-hidden="true">●</span> {error}
          </p>
        ) : null}
      </form>
    </ModalDialog>
  )
}
