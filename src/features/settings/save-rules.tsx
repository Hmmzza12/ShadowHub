import { useDeferredValue, useMemo, useState } from 'react'
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { Icon } from '@/components/icons'
import { SmallGameArt } from '@/features/artwork/small-game-art'
import { libraryIpc, type LibrarySource } from '@/lib/ipc'
import { manualIpc } from '@/lib/manual-ipc'
import {
  samePath,
  saveError,
  saveIpc,
  type SaveProfileView,
  type SaveView,
} from '@/lib/save-ipc'
import { cn } from '@/lib/utils'
import { AddProfile, FoundFolders, JsonRule } from './save-rule-add'
import type { NewProfile } from './save-rule-data'
import {
  SaveActionDialog,
  SaveProfile,
  type FolderState,
  type SaveAction,
} from './save-rule-profile'
import { Chip, Segmented } from './settings-controls'
import './save-rules.css'

const PAGE = 50
const PENDING = ['prepared', 'applying', 'needs_recovery']

/** A game in the list: from the library, or known only by its save profile (a hidden or removed game). */
interface RuleGame {
  id: string
  title: string
  coverId?: string | null
  sources: LibrarySource[]
}

/**
 * Settings › Save rules, SAVE PROFILES: every game with its folders. A row opens to its save profiles; more
 * folders are added from there, by choosing one, by typing exact paths, or from a JSON definition.
 */
export function SaveProfiles({
  view,
  problem,
}: {
  view: SaveView | undefined
  problem: unknown
}) {
  const [show, setShow] = useState<'saves' | 'all'>('saves')
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [action, setAction] = useState<SaveAction | null>(null)
  const search = useDeferredValue(query.trim())
  const games = useInfiniteQuery({
    queryKey: ['library', 'save-rules', show, search],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      libraryIpc.page(pageParam, PAGE, show, search, {
        sort: 'name',
        installedOnly: false,
      }),
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.items.length, 0)
      return last.items.length && loaded < last.total ? loaded : undefined
    },
    placeholderData: keepPreviousData,
    retry: false,
  })
  const missing = useQuery({
    queryKey: ['saves', 'missing-folders'],
    queryFn: saveIpc.missingRoots,
    refetchInterval: 30_000,
    retry: false,
  })
  const profiles = useMemo(() => {
    const map = new Map<string, SaveProfileView[]>()
    for (const profile of view?.profiles ?? [])
      map.set(profile.profile.gameId, [
        ...(map.get(profile.profile.gameId) ?? []),
        profile,
      ])
    return map
  }, [view?.profiles])
  const rows = useMemo(() => {
    const listed: RuleGame[] =
      games.data?.pages.flatMap((page) => page.items) ?? []
    // A game that left the library list keeps its save profile: it is still shown, after the others.
    if (show === 'saves' && games.data && !games.hasNextPage) {
      const seen = new Set(listed.map((game) => game.id))
      for (const id of profiles.keys()) {
        const title = view?.gameTitles[id] ?? id
        if (!seen.has(id) && title.toLowerCase().includes(search.toLowerCase()))
          listed.push({ id, title, sources: [] })
      }
    }
    return listed
  }, [games.data, games.hasNextPage, profiles, search, show, view?.gameTitles])
  const interrupted = (view?.jobs ?? []).filter(
    (job) => PENDING.includes(job.state) || job.errorCode,
  )
  const pick = (next: 'saves' | 'all') => {
    setShow(next)
    setOpen(null)
  }
  return (
    <>
      {interrupted.map((job) => {
        const owner = view?.profiles.find((p) => p.profile.id === job.profileId)
        const title =
          (owner && view?.gameTitles[owner.profile.gameId]) ?? 'A game'
        return (
          <div
            key={job.id}
            className="sh-alert sh-alert--warning sh-srule__alert"
            role="alert"
          >
            <span>
              <b>A restore of {title} did not finish.</b>{' '}
              {job.errorCode
                ? saveError(job.errorCode)
                : 'Check it before backing up or restoring again.'}{' '}
              Safety copy from {new Date(job.createdAt).toLocaleString()}.
            </span>
            <span className="sh-alert__actions">
              <Button
                disabled={view?.busy}
                onClick={() =>
                  setAction({ kind: 'recover', id: job.id, title })
                }
              >
                Recover originals…
              </Button>
            </span>
          </div>
        )
      })}
      <div className="sh-set-grp">
        <div className="sh-srule__tools">
          <label className="sh-srule__search">
            <Icon name="search" />
            <input
              type="search"
              aria-label="Find a game"
              placeholder="Find a game…"
              maxLength={200}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <Segmented
            label="Which games to show"
            value={show}
            options={[
              ['saves', 'With a profile'],
              ['all', 'All games'],
            ]}
            onChange={pick}
          />
        </div>
        {problem || games.isError ? (
          <p className="sh-srule__state sh-set-error" role="alert">
            {problem
              ? saveError(problem)
              : 'Your games could not be read. Try again in a moment.'}
          </p>
        ) : !view || games.isPending ? (
          <p className="sh-srule__state" role="status">
            Loading save profiles…
          </p>
        ) : rows.length ? (
          <ul className="sh-srule__list" aria-label="Games">
            {rows.map((game) => (
              <GameRule
                key={game.id}
                game={game}
                profiles={profiles.get(game.id) ?? []}
                missing={missing.data}
                open={open === game.id}
                onToggle={() => setOpen(open === game.id ? null : game.id)}
                busy={view.busy}
                act={setAction}
              />
            ))}
          </ul>
        ) : search ? (
          <div className="sh-srule__empty">
            <b>No game matches “{search}”</b>
            <span>
              {show === 'all'
                ? 'Check the spelling, or add the game to your library first.'
                : 'It may not have a save profile yet. Look in All games.'}
            </span>
          </div>
        ) : show === 'all' ? (
          <div className="sh-srule__empty">
            <b>Your library is empty</b>
            <span>Add a game first, then say where it keeps its saves.</span>
          </div>
        ) : (
          <div className="sh-srule__empty">
            <span className="sh-srule__tile" aria-hidden="true">
              <Icon name="shield" />
            </span>
            <b>No save profiles yet</b>
            <span>
              Pick a game, then add the folder where it keeps its saves. For
              Steam games, SHADOW HUB can look in Steam’s save folder.
            </span>
            <Button variant="primary" onClick={() => pick('all')}>
              Add a save profile
            </Button>
          </div>
        )}
        {games.hasNextPage && rows.length ? (
          <div className="sh-srule__more">
            <Button
              busy={games.isFetchingNextPage}
              busyLabel="Loading…"
              onClick={() => void games.fetchNextPage()}
            >
              Show more games
            </Button>
            <span>
              {rows.length} of {games.data?.pages[0]?.total}
            </span>
          </div>
        ) : null}
        <p className="sh-srule__foot">
          SHADOW HUB only reads the folders approved for each game. Close the
          game before backing up or restoring; a restore keeps a safety copy
          first.
        </p>
      </div>
      {action ? (
        <SaveActionDialog
          // Another question starts unanswered.
          key={action.kind}
          action={action}
          onAct={setAction}
          onClose={() => setAction(null)}
        />
      ) : null}
    </>
  )
}

type Panel =
  | { kind: 'add'; start: NewProfile }
  | { kind: 'json' }
  | { kind: 'found' }
  | null

function GameRule({
  game,
  profiles,
  missing,
  open,
  onToggle,
  busy,
  act,
}: {
  game: RuleGame
  profiles: SaveProfileView[]
  /** Folders that can't be found; undefined until this PC has been checked. */
  missing: string[] | undefined
  open: boolean
  onToggle: () => void
  busy: boolean
  act: (action: SaveAction) => void
}) {
  const client = useQueryClient()
  const [panel, setPanel] = useState<Panel>(null)
  const [notice, setNotice] = useState('')
  const active = profiles.filter((p) => p.profile.active)
  const roots = active.flatMap((p) => p.roots)
  // The same look in Steam's save folder as on the game's page: a folder it finds too is Steam's.
  const found = useQuery({
    queryKey: ['saves', 'discover', game.id],
    queryFn: () => saveIpc.discover(game.id, null),
    enabled: roots.length > 0,
    staleTime: 5 * 60_000,
    retry: false,
  })
  const look = useMutation({
    mutationFn: () => saveIpc.discover(game.id, null),
    onSuccess: (candidates) => {
      client.setQueryData(['saves', 'discover', game.id], candidates)
      setPanel(candidates.length ? { kind: 'found' } : null)
      setNotice(
        candidates.length
          ? ''
          : 'Nothing in Steam’s save folder for this game. Add the exact folder.',
      )
    },
  })
  const folder = useMutation({
    mutationFn: () =>
      manualIpc.pickFolder(`Choose where ${game.title} keeps its saves`),
    onSuccess: (path) => {
      if (path)
        setPanel({ kind: 'add', start: { name: 'Saves', roots: [{ path }] } })
    },
  })
  const state: FolderState = {
    missing: (id) => missing?.includes(id) ?? false,
    automatic: (path) =>
      found.data
        ? found.data.some((c) => c.available && samePath(c.path, path))
        : null,
  }
  const gone = roots.filter((root) => state.missing(root.id)).length
  const mine = roots.filter((r) => state.automatic(r.path) === false).length
  const checked = missing !== undefined && !found.isPending
  const folders = `${roots.length} ${roots.length === 1 ? 'folder' : 'folders'}`
  const line = !profiles.length
    ? 'No save folder yet'
    : !roots.length
      ? 'Turned off · its copies are kept'
      : gone
        ? `${folders} · ${gone === roots.length ? 'not found on this PC' : `${gone} not found on this PC`}`
        : !found.data
          ? folders
          : mine === 0
            ? `${folders} · Steam’s save folder`
            : `${folders} · ${roots.length === mine ? '' : `${mine} `}added by you`
  const bodyId = `save-rule-${game.id}`
  return (
    <li className={cn('sh-srule', open && 'sh-srule--open')}>
      <button
        type="button"
        className="sh-srule__head"
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        onClick={() => {
          setPanel(null)
          setNotice('')
          onToggle()
        }}
      >
        <SmallGameArt
          gameId={game.id}
          title={game.title}
          coverId={game.coverId}
        />
        <span className="sh-srule__text">
          <span className="sh-srule__name" title={game.title}>
            {game.title}
          </span>
          <span className="sh-srule__line">{line}</span>
        </span>
        {!profiles.length ? (
          <Chip>Not set up</Chip>
        ) : !roots.length ? (
          <Chip>Off</Chip>
        ) : gone ? (
          <Chip tone="warn">Folder missing</Chip>
        ) : !checked ? null : roots.length === mine ? (
          <Chip tone="info">Added by you</Chip>
        ) : (
          <Chip tone="ok">Ready</Chip>
        )}
        <span className="sh-srule__turn" aria-hidden="true" />
      </button>
      {open ? (
        <div className="sh-srule__body" id={bodyId}>
          {profiles.map((profile) => (
            <SaveProfile
              key={profile.profile.id}
              data={profile}
              title={game.title}
              named={profiles.length > 1}
              folders={state}
              busy={busy}
              act={act}
            />
          ))}
          {!profiles.length && !panel ? (
            <p className="sh-srule__none">
              No save folder for this game yet. Add the folder where it keeps
              its saves. If it’s a Steam game, SHADOW HUB can look in Steam’s
              save folder.
            </p>
          ) : null}
          {panel?.kind === 'add' ? (
            <AddProfile
              game={game}
              start={panel.start}
              onDone={(message) => {
                setPanel(null)
                setNotice(message)
              }}
            />
          ) : panel?.kind === 'json' ? (
            <JsonRule
              game={game}
              onUse={(start) => setPanel({ kind: 'add', start })}
              onClose={() => setPanel(null)}
            />
          ) : (
            <>
              {panel?.kind === 'found' && found.data ? (
                <FoundFolders
                  found={found.data}
                  onUse={(start) => setPanel({ kind: 'add', start })}
                />
              ) : null}
              <div className="sh-srule__add">
                <Button
                  disabled={folder.isPending}
                  onClick={() => {
                    setNotice('')
                    folder.mutate()
                  }}
                >
                  + Add folder…
                </Button>
                <Button
                  busy={look.isPending}
                  busyLabel="Looking…"
                  onClick={() => look.mutate()}
                >
                  Look in Steam’s save folder
                </Button>
                <span className="sh-srule__space" />
                <Button
                  variant="ghost"
                  onClick={() =>
                    setPanel({
                      kind: 'add',
                      start: { name: 'Saves', roots: [] },
                    })
                  }
                >
                  Type exact paths
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => setPanel({ kind: 'json' })}
                >
                  Use a JSON rule
                </Button>
              </div>
            </>
          )}
          {notice ? (
            <p className="sh-set-note" role="status">
              {notice}
            </p>
          ) : null}
          {look.isError || folder.isError ? (
            <p className="sh-set-error" role="alert">
              {look.isError
                ? saveError(look.error)
                : 'The folder dialog could not be shown.'}
            </p>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}
