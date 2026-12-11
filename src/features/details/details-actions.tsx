import { Icon } from '@/components/icons'
import { playSound } from '@/features/sound/engine'
import { fanCovers } from '@/features/motion/pack-2'
import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@/components/feedback/button'
import { Menu, MenuItem } from '@/components/menu/menu'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import { isInstalled, unlinked } from '@/components/library/game-text'
import { banners } from '@/features/feedback/banners'
import { popStar } from '@/features/motion/moments'
import { toasts } from '@/features/feedback/toast-queue'
import { rateSheet } from '@/features/rating/rate-store'
import { PropertiesDialog } from './properties-dialog'
import { useOpenFolder } from './open-folder'
import { MediaEditor } from '@/features/library/media-editor'
import { librarySelection } from '@/features/library/selection'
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

/** An Undo that failed. A problem is never a toast: it stays as a banner until dismissed. */
function undoFailed(banner: string, title: string, detail: string) {
  banners.show({
    id: banner,
    kind: 'problem',
    title,
    detail,
    actions: [{ label: 'Dismiss', run: () => banners.clear(banner) }],
  })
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
  const queryClient = useQueryClient()
  const save = useSaveEntry(details, game.id)
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['metadata'] })
    void queryClient.invalidateQueries({ queryKey: ['library'] })
    void queryClient.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
  }
  const [properties, setProperties] = useState(false)
  const openFolder = useOpenFolder(game)
  const [artwork, setArtwork] = useState(false)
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
                setArtwork(true)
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
                        toasts.done({
                          title: 'Shown in the library',
                          detail: title,
                        })
                        return
                      }
                      const wasShown = librarySelection.clear(id)
                      toasts.done({
                        title: 'Hidden',
                        detail: title,
                        // This page is gone by the time Undo is pressed, so it reads the game again.
                        action: {
                          label: 'Undo',
                          run: () =>
                            void metadataIpc
                              .details(id)
                              .then((now) =>
                                metadataIpc.collection(
                                  {
                                    gameId: id,
                                    favorite: now.collection?.favorite ?? false,
                                    status: now.collection?.status ?? null,
                                    updatedAt: now.collection?.updatedAt ?? 0,
                                    hidden: false,
                                  },
                                  now.revision,
                                ),
                              )
                              .then(() => {
                                if (wasShown)
                                  librarySelection.select({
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
                      void navigate({ to: '/library' })
                    },
                  },
                )
              }}
            >
              {hidden ? 'Show in library' : 'Hide from library'}
            </MenuItem>
            {own && windowsUninstaller.data ? (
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
        <ModalDialog
          open
          title={`Remove ${game.title} from your library?`}
          description="The game's files stay on this PC. You can add it again with + Add."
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
                  void run(async () => {
                    const { id, title } = game
                    const entries = await manualIpc.remove(id)
                    const wasShown = librarySelection.clear(id)
                    refresh()
                    toasts.done({
                      title: 'Removed from library',
                      detail: title,
                      // This page is gone by the time Undo is pressed, so it uses nothing from it.
                      action: {
                        label: 'Undo',
                        run: () =>
                          void manualIpc
                            .restore(id, entries)
                            .then(() => {
                              if (wasShown) librarySelection.select(game)
                              toasts.done({
                                title: 'Back in your library',
                                detail: title,
                              })
                            })
                            .catch((cause: unknown) =>
                              undoFailed(
                                `undo-remove:${id}`,
                                `${title} was not put back.`,
                                typeof cause === 'string'
                                  ? cause
                                  : 'Add it again with + Add. The game’s files are still on this PC.',
                              ),
                            )
                            .finally(refresh),
                      },
                    })
                    void navigate({ to: '/library' })
                  }, 'The game could not be removed.')
                }}
              >
                Remove
              </Button>
            </>
          }
        />
      ) : null}
      {artwork ? (
        <MediaEditor
          gameId={game.id}
          title={game.title}
          onClose={() => setArtwork(false)}
        />
      ) : null}
      {properties ? (
        <PropertiesDialog
          game={game}
          revision={revision}
          onClose={() => setProperties(false)}
          onRemove={
            own && windowsUninstaller.isSuccess && !windowsUninstaller.data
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
