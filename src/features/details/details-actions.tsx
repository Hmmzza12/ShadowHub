import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@/components/feedback/button'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import { isInstalled } from '@/components/library/game-text'
import { toasts } from '@/features/feedback/toast-queue'
import { GameAssociations } from '@/features/library/game-associations'
import { useCollections } from '@/features/shell/shell-data'
import {
  collectionsIpc,
  COLLECTIONS_QUERY_KEY,
  LIBRARY_COUNTS_QUERY_KEY,
} from '@/lib/collections-ipc'
import { playIpc, type LibraryItem } from '@/lib/ipc'
import { metadataIpc, type GameDetails } from '@/lib/metadata-ipc'
import { cn } from '@/lib/utils'
import './details.css'

/** A small menu: arrow keys move, Esc closes and returns focus to its button. */
function Menu({
  label,
  trigger,
  triggerClassName,
  children,
}: {
  label: string
  trigger: ReactNode
  triggerClassName: string
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const wasOpen = useRef(false)
  // Closing only changes state; the effect returns focus to the menu's button.
  const close = () => setOpen(false)
  useEffect(() => {
    if (!open) {
      if (wasOpen.current) button.current?.focus()
      wasOpen.current = false
      return
    }
    wasOpen.current = true
    list.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus()
    const outside = (event: MouseEvent) => {
      if (
        !list.current?.contains(event.target as Node) &&
        !button.current?.contains(event.target as Node)
      ) {
        wasOpen.current = false
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', outside)
    return () => document.removeEventListener('mousedown', outside)
  }, [open])
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      list.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [],
    )
    const at = items.indexOf(document.activeElement as HTMLElement)
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      items[(at + step + items.length) % items.length]?.focus()
    } else if (event.key === 'Tab') {
      wasOpen.current = false
      setOpen(false)
    }
  }
  return (
    <span className="sh-menu-anchor">
      <button
        ref={button}
        type="button"
        className={triggerClassName}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen(!open)}
      >
        {trigger}
      </button>
      {open ? (
        <div
          ref={list}
          role="menu"
          aria-label={label}
          className="sh-menu"
          onKeyDown={onKeyDown}
        >
          {children(close)}
        </div>
      ) : null}
    </span>
  )
}

function MenuItem({
  children,
  onSelect,
  checked,
}: {
  children: ReactNode
  onSelect: () => void
  checked?: boolean
}) {
  return (
    <button
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      aria-checked={checked}
      className="sh-menu__item"
      tabIndex={-1}
      onClick={onSelect}
    >
      {checked === undefined ? null : (
        <span className="sh-menu__check" aria-hidden="true">
          {checked ? '✓' : ''}
        </span>
      )}
      {children}
    </button>
  )
}

function useSaveEntry(details: GameDetails | undefined, gameId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (changes: { favorite?: boolean; hidden?: boolean }) =>
      metadataIpc.collection(
        {
          gameId,
          favorite: details?.collection?.favorite ?? false,
          status: details?.collection?.status ?? null,
          hidden: details?.collection?.hidden ?? false,
          updatedAt: details?.collection?.updatedAt ?? 0,
          ...changes,
        },
        details?.revision ?? 0,
      ),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['metadata'] })
      void queryClient.invalidateQueries({ queryKey: ['library'] })
      void queryClient.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
    },
  })
}

export function FavoriteButton({
  game,
  details,
  size = 'hero',
}: {
  game: LibraryItem
  details: GameDetails | undefined
  size?: 'hero' | 'pane'
}) {
  const save = useSaveEntry(details, game.id)
  const favorite =
    save.isPending && save.variables?.favorite !== undefined
      ? save.variables.favorite
      : (details?.collection?.favorite ?? game.favorite ?? false)
  return (
    <button
      type="button"
      className={cn('sh-icon-btn', `sh-icon-btn--${size}`)}
      aria-label="Favorite"
      aria-pressed={favorite}
      title={favorite ? 'Remove from favorites' : 'Add to favorites'}
      disabled={!details}
      onClick={() => save.mutate({ favorite: !favorite })}
    >
      <span aria-hidden="true">{favorite ? '★' : '☆'}</span>
    </button>
  )
}

/** D31: "Collections" adds the game to collections or takes it out; statuses are separate. */
export function CollectionsMenu({ game }: { game: LibraryItem }) {
  const queryClient = useQueryClient()
  const collections = useCollections()
  const membership = useQuery({
    queryKey: ['collections', 'of-game', game.id],
    queryFn: () => collectionsIpc.ofGame(game.id),
    retry: false,
  })
  const [creating, setCreating] = useState(false)
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: COLLECTIONS_QUERY_KEY })
    void queryClient.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
    void queryClient.invalidateQueries({
      queryKey: ['collections', 'of-game', game.id],
    })
  }
  const toggle = useMutation({
    mutationFn: ({ id, add }: { id: string; add: boolean }) =>
      add
        ? collectionsIpc.addGames(id, [game.id])
        : collectionsIpc.removeGames(id, [game.id]),
    onSuccess: (collection, { add }) =>
      toasts.done({
        title: add ? 'Added to collection' : 'Removed from collection',
        detail: collection.name,
      }),
    onSettled: refresh,
  })
  const member = new Set(membership.data ?? [])
  return (
    <>
      <Menu
        label="Collections"
        triggerClassName="sh-hero-btn"
        trigger={<>Collections</>}
      >
        {(close) => (
          <>
            {(collections.data ?? []).map((collection) => (
              <MenuItem
                key={collection.id}
                checked={member.has(collection.id)}
                onSelect={() =>
                  toggle.mutate({
                    id: collection.id,
                    add: !member.has(collection.id),
                  })
                }
              >
                {collection.name}
              </MenuItem>
            ))}
            {collections.data?.length ? (
              <div role="separator" className="sh-menu__separator" />
            ) : null}
            <MenuItem
              onSelect={() => {
                close()
                setCreating(true)
              }}
            >
              Add to a new collection…
            </MenuItem>
          </>
        )}
      </Menu>
      {creating ? (
        <NewCollectionDialog
          game={game}
          onDone={() => {
            setCreating(false)
            refresh()
          }}
        />
      ) : null}
    </>
  )
}

function NewCollectionDialog({
  game,
  onDone,
}: {
  game: LibraryItem
  onDone: () => void
}) {
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const create = useMutation({
    mutationFn: async () => {
      const made = await collectionsIpc.create(name)
      return collectionsIpc.addGames(made.id, [game.id])
    },
    onSuccess: (collection) => {
      toasts.done({ title: 'Added to collection', detail: collection.name })
      onDone()
    },
    onError: (cause) =>
      setError(
        typeof cause === 'string'
          ? cause
          : 'The collection could not be created.',
      ),
  })
  return (
    <ModalDialog
      open
      title="Add to a new collection"
      onCancel={onDone}
      actions={
        <>
          <Button variant="ghost" data-safe-choice onClick={onDone}>
            Cancel
          </Button>
          <Button
            variant="primary"
            busy={create.isPending}
            busyLabel="Adding…"
            onClick={() => create.mutate()}
          >
            Add
          </Button>
        </>
      }
    >
      <form
        className="sh-field"
        style={{ marginTop: 14 }}
        onSubmit={(event) => {
          event.preventDefault()
          create.mutate()
        }}
      >
        <label htmlFor="sh-details-new-collection">Name</label>
        <input
          id="sh-details-new-collection"
          className="sh-input"
          maxLength={80}
          value={name}
          aria-invalid={error ? true : undefined}
          aria-describedby={
            error ? 'sh-details-new-collection-error' : undefined
          }
          onChange={(event) => {
            setName(event.currentTarget.value)
            setError(null)
          }}
        />
        {error ? (
          <p
            id="sh-details-new-collection-error"
            className="sh-field__message sh-field__message--error"
          >
            <span aria-hidden="true">●</span> {error}
          </p>
        ) : null}
      </form>
    </ModalDialog>
  )
}

/** D31: everything after Play, ★ and Collections lives behind "···". */
export function MoreMenu({
  game,
  details,
  revision,
  size = 'hero',
}: {
  game: LibraryItem
  details: GameDetails | undefined
  /** The library revision the sources and identity tools check against. */
  revision: number
  size?: 'hero' | 'pane'
}) {
  const navigate = useNavigate()
  const save = useSaveEntry(details, game.id)
  const [properties, setProperties] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const installed = isInstalled(game)
  const uninstall = useQuery({
    queryKey: ['handoff', 'uninstall', game.id],
    queryFn: () => playIpc.handoffChoices(game.id, 'uninstall'),
    enabled: installed,
    retry: false,
  })
  const uninstallVia = uninstall.data?.find((choice) => choice.available)
  const hidden = details?.collection?.hidden ?? game.hidden ?? false
  const run = (action: () => Promise<unknown>, failure: string) =>
    action()
      .then(() => setNotice(null))
      .catch((cause: unknown) =>
        setNotice(typeof cause === 'string' ? cause : failure),
      )
  return (
    <>
      <Menu
        label="More actions"
        triggerClassName={cn('sh-icon-btn', `sh-icon-btn--${size}`)}
        trigger={<span aria-hidden="true">···</span>}
      >
        {(close) => (
          <>
            <MenuItem
              onSelect={() => {
                close()
                setProperties(true)
              }}
            >
              Artwork…
            </MenuItem>
            {installed ? (
              <MenuItem
                onSelect={() => {
                  close()
                  void run(
                    () => playIpc.openFolder(game.id),
                    'The install folder could not be opened.',
                  )
                }}
              >
                Open folder
              </MenuItem>
            ) : null}
            <MenuItem
              onSelect={() => {
                close()
                setProperties(true)
              }}
            >
              Properties…
            </MenuItem>
            <MenuItem
              onSelect={() => {
                close()
                save.mutate(
                  { hidden: !hidden },
                  {
                    onSuccess: () => {
                      toasts.done({
                        title: hidden ? 'Shown in the library' : 'Hidden',
                        detail: game.title,
                      })
                      if (!hidden) void navigate({ to: '/library' })
                    },
                  },
                )
              }}
            >
              {hidden ? 'Show in library' : 'Hide from library'}
            </MenuItem>
            {uninstallVia ? (
              <MenuItem
                onSelect={() => {
                  close()
                  void run(
                    () =>
                      playIpc.handoff(
                        game.id,
                        uninstallVia.associationId,
                        'uninstall',
                      ),
                    'The store could not be opened.',
                  )
                }}
              >
                Uninstall in {uninstallVia.label}{' '}
                <span aria-hidden="true">↗</span>
              </MenuItem>
            ) : null}
          </>
        )}
      </Menu>
      {notice ? (
        <p className="sh-why sh-more-notice" role="status">
          {notice}
        </p>
      ) : null}
      {properties ? (
        <ModalDialog
          open
          title={`${game.title} · Properties`}
          layout="wide"
          onCancel={() => setProperties(false)}
          actions={
            <Button variant="ghost" onClick={() => setProperties(false)}>
              Close
            </Button>
          }
        >
          {/* The pre-redesign details: artwork, metadata, sources and identity. */}
          <GameAssociations
            game={game}
            revision={revision}
            onClose={() => setProperties(false)}
          />
        </ModalDialog>
      ) : null}
    </>
  )
}
