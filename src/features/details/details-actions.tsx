import { Icon } from '@/components/icons'
import { playSound } from '@/features/sound/engine'
import { fanCovers } from '@/features/motion/pack-2'
import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { Menu, MenuItem } from '@/components/menu/menu'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import {
  availability,
  isInstalled,
  unlinked,
} from '@/components/library/game-text'
import { popStar } from '@/features/motion/moments'
import { toasts } from '@/features/feedback/toast-queue'
import { rateSheet } from '@/features/rating/rate-store'
import { PropertiesDialog } from './properties-dialog'
import { useOpenFolder } from './open-folder'
import { useLeaveGame } from './leave-game'
import { RemoveDialog } from './remove-dialog'
import { undoFailed } from './undo-failed'
import { artworkPicker } from '@/features/artwork/artwork-store'
import { librarySelection } from '@/features/library/selection'
import { changeEntry, showInLibrary } from '@/features/library/show-in-library'
import { useCollections } from '@/features/shell/shell-data'
import {
  collectionsIpc,
  COLLECTIONS_QUERY_KEY,
  LIBRARY_COUNTS_QUERY_KEY,
} from '@/lib/collections-ipc'
import { playIpc, type LibraryItem } from '@/lib/ipc'
import { manualIpc } from '@/lib/manual-ipc'
import { metadataIpc, type GameDetails } from '@/lib/metadata-ipc'
import { cn } from '@/lib/utils'
import './details.css'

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
  const star = useRef<HTMLSpanElement>(null)
  const was = useRef(favorite)
  useEffect(() => {
    // D54: a pop and a six-dot burst, only when it becomes a favorite (never on the first draw).
    if (favorite && !was.current && star.current) {
      void popStar(star.current)
      playSound('favorite')
    }
    was.current = favorite
  }, [favorite])
  const client = useQueryClient()
  const saved = () => {
    librarySelection.acted(game.id)
    // In Favorites the game goes from the list at once, and its star with it: the way back is the toast's.
    if (!favorite || !librarySelection.shows('favorites', game.id)) return
    const { id, title } = game
    toasts.done({
      title: 'Removed from Favorites',
      detail: title,
      action: {
        label: 'Undo',
        run: () =>
          void changeEntry(id, { favorite: true })
            .then(() => {
              librarySelection.putBack({ ...game, favorite: true })
              toasts.done({ title: 'Back in Favorites', detail: title })
            })
            .catch((cause: unknown) =>
              undoFailed(
                `undo-favorite:${id}`,
                `${title} is not a favorite now.`,
                typeof cause === 'string'
                  ? cause
                  : 'The library could not be changed. Try again.',
              ),
            )
            .finally(() => {
              void client.invalidateQueries({ queryKey: ['metadata'] })
              void client.invalidateQueries({ queryKey: ['library'] })
              void client.invalidateQueries({
                queryKey: LIBRARY_COUNTS_QUERY_KEY,
              })
            }),
      },
    })
  }
  return (
    <button
      type="button"
      className={cn('sh-icon-btn', `sh-icon-btn--${size}`)}
      aria-label="Favorite"
      aria-pressed={favorite}
      title={favorite ? 'Remove from favorites' : 'Add to favorites'}
      disabled={!details}
      onClick={() => save.mutate({ favorite: !favorite }, { onSuccess: saved })}
    >
      <span ref={star} aria-hidden="true">
        {favorite ? '★' : '☆'}
      </span>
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
    onSuccess: (collection, { add }) => {
      librarySelection.acted(game.id)
      toasts.done({
        title: add ? 'Added to collection' : 'Removed from collection',
        detail: collection.name,
      })
    },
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
      // D66 (23): the cover flies to the new collection in the sidebar and fans into its stack.
      const cover = document.querySelector<HTMLElement>(
        `[data-flip="${game.id}"] .sh-art, [data-play-art]`,
      )
      window.setTimeout(() => {
        const target = [
          ...document.querySelectorAll<HTMLElement>('.sh-nav-item'),
        ].find((item) =>
          item.getAttribute('aria-label')?.startsWith(`${collection.name},`),
        )
        if (cover && target) void fanCovers([cover], target)
      }, 350)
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
  const leaveGame = useLeaveGame()
  const queryClient = useQueryClient()
  const save = useSaveEntry(details, game.id)
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['metadata'] })
    void queryClient.invalidateQueries({ queryKey: ['library'] })
    void queryClient.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
  }
  const [properties, setProperties] = useState(false)
  const openFolder = useOpenFolder(game)
  const [notice, setNotice] = useState<string | null>(null)
  const installed = isInstalled(game)
  const uninstall = useQuery({
    queryKey: ['handoff', 'uninstall', game.id],
    queryFn: () => playIpc.handoffChoices(game.id, 'uninstall'),
    enabled: installed,
    retry: false,
  })
  const uninstallVia = uninstall.data?.find((choice) => choice.available)
  // Games no store manages: Windows' own uninstaller if the game registered one.
  const own = unlinked(game)
  // Its files are gone: there is nothing left to uninstall.
  const missing = availability(game) === 'missing'
  const windowsUninstaller = useQuery({
    queryKey: ['manual', 'uninstaller', game.id],
    queryFn: () => manualIpc.uninstaller(game.id),
    enabled: own,
    retry: false,
  })
  const [asking, setAsking] = useState<'uninstall' | 'remove' | null>(null)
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
        align={size === 'pane' ? 'end' : 'start'}
        trigger={<Icon name="dots" size={20} />}
      >
        {(close) => (
          <>
            <MenuItem
              onSelect={() => {
                close()
                artworkPicker.open(game)
              }}
            >
              Artwork…
            </MenuItem>
            {installed ? (
              <MenuItem
                onSelect={() => {
                  close()
                  void openFolder()
                }}
              >
                Open folder
              </MenuItem>
            ) : null}
            <MenuItem
              onSelect={() => {
                close()
                rateSheet.open(game)
              }}
            >
              Rate…
            </MenuItem>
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
                      const { id, title } = game
                      if (hidden) {
                        librarySelection.acted(id)
                        toasts.done({
                          title: 'Shown in the library',
                          detail: title,
                        })
                        return
                      }
                      const wasShown = librarySelection.leave(id)
                      toasts.done({
                        title: 'Hidden',
                        detail: title,
                        // This page is gone by the time Undo is pressed, so it reads the game again.
                        action: {
                          label: 'Undo',
                          run: () =>
                            void showInLibrary(id)
                              .then(() => {
                                if (wasShown)
                                  librarySelection.putBack({
                                    ...game,
                                    hidden: false,
                                  })
                                toasts.done({
                                  title: 'Shown in the library',
                                  detail: title,
                                })
                              })
                              .catch((cause: unknown) =>
                                undoFailed(
                                  `undo-hide:${id}`,
                                  `${title} is still hidden.`,
                                  typeof cause === 'string'
                                    ? cause
                                    : 'The library could not be changed. Try again.',
                                ),
                              )
                              .finally(refresh),
                        },
                      })
                      leaveGame()
                    },
                  },
                )
              }}
            >
              {hidden ? 'Show in library' : 'Hide from library'}
            </MenuItem>
            {own && windowsUninstaller.data && !missing ? (
              <MenuItem
                onSelect={() => {
                  close()
                  setAsking('uninstall')
                }}
              >
                Uninstall…
              </MenuItem>
            ) : own && windowsUninstaller.isSuccess ? (
              <MenuItem
                onSelect={() => {
                  close()
                  setAsking('remove')
                }}
              >
                Remove from library…
              </MenuItem>
            ) : null}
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
      {asking === 'uninstall' && windowsUninstaller.data ? (
        <ModalDialog
          open
          title={`Uninstall ${windowsUninstaller.data.displayName}?`}
          description="This starts the uninstaller the game registered with Windows. Your save backups in SHADOW HUB stay."
          onCancel={() => setAsking(null)}
          actions={
            <>
              <Button
                variant="ghost"
                data-safe-choice
                onClick={() => setAsking(null)}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setAsking(null)
                  void run(
                    () =>
                      manualIpc.runUninstaller(game.id).then(() =>
                        toasts.done({
                          title: 'Uninstaller started',
                          detail: game.title,
                        }),
                      ),
                    'The uninstaller could not be started.',
                  )
                }}
              >
                Uninstall
              </Button>
            </>
          }
        />
      ) : null}
      {asking === 'remove' ? (
        <RemoveDialog
          game={game}
          onClose={() => setAsking(null)}
          onError={setNotice}
        />
      ) : null}
      {properties ? (
        <PropertiesDialog
          game={game}
          revision={revision}
          onClose={() => {
            setProperties(false)
            librarySelection.release()
          }}
          onRemove={
            own &&
            windowsUninstaller.isSuccess &&
            (missing || !windowsUninstaller.data)
              ? () => {
                  setProperties(false)
                  setAsking('remove')
                }
              : undefined
          }
        />
      ) : null}
    </>
  )
}
