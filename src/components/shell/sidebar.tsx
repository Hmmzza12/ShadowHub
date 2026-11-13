import { useState, type ReactNode } from 'react'
import { Link, useNavigate, useRouterState } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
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
import { ProfileCard } from './profile-card'
import './shell.css'

/** A group shows this many items before "Show all"; one extra item is simply shown. */
const VISIBLE_ITEMS = 5

const count = (value: number | undefined) =>
  value === undefined ? '…' : value.toLocaleString()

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
  icon: string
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
          value
        )}
      </span>
    </Link>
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

export function Sidebar() {
  const counts = useLibraryCounts()
  const collections = useCollections()
  const failing = useFailingSources()
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<UserCollection | null>(null)
  const c = counts.data
  // One entry per store that has games, plus any store that failed to read (D33 sidebar).
  const stores = (c?.sources ?? []).filter(
    (source) => source.count > 0 || failing.has(source.sourceInstanceId),
  )

  return (
    <nav className="sh-sidebar" aria-label="Library">
      <div className="sh-sidebar__scroll">
        <Section title="Library">
          <NavItem
            filter="all"
            label="All games"
            icon="▦"
            value={count(c?.all)}
          />
          <NavItem
            filter="recent"
            label="Recently played"
            icon="⟲"
            value={count(c?.recent)}
          />
          <NavItem
            filter="favorites"
            label="Favorites"
            icon="★"
            value={count(c?.favorites)}
          />
          <NavItem
            filter="installed"
            label="Installed"
            icon="⤓"
            value={count(c?.installed)}
          />
        </Section>

        <Section title="Status">
          <NavItem
            filter="wanted"
            label="Wanted"
            icon="W"
            value={count(c?.wanted)}
          />
          <NavItem
            filter="backlog"
            label="Backlog"
            icon="B"
            value={count(c?.backlog)}
          />
          <NavItem
            filter="playing"
            label="Playing"
            icon="P"
            value={count(c?.playing)}
          />
          <NavItem
            filter="completed"
            label="Completed"
            icon="C"
            value={count(c?.completed)}
          />
        </Section>

        {stores.length > 0 ? (
          <Section title="Platforms">
            <Overflowing
              noun="stores"
              items={stores}
              render={(source) => (
                <NavItem
                  key={source.sourceInstanceId}
                  filter={`source:${source.sourceInstanceId}`}
                  label={source.displayName}
                  icon={source.displayName.slice(0, 1).toUpperCase()}
                  value={count(source.count)}
                  error={failing.has(source.sourceInstanceId)}
                />
              )}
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
              <div className="sh-nav-row" key={collection.id}>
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
              icon="◌"
              value={count(c?.hidden)}
            />
          </div>
        ) : null}
      </div>
      <ProfileCard />
      {editing ? (
        <EditCollection collection={editing} onDone={() => setEditing(null)} />
      ) : null}
    </nav>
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
