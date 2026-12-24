import { useDeferredValue, useMemo, useState } from 'react'
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { Icon } from '@/components/icons'
import { SmallGameArt } from '@/features/artwork/small-game-art'
import { libraryIpc } from '@/lib/ipc'
import {
  saveError,
  type MissingFolder,
  type SaveProfileView,
  type SaveView,
} from '@/lib/save-ipc'
import { cn } from '@/lib/utils'
import {
  InterruptedRestores,
  SaveRuleBody,
  type RuleGame,
} from './save-rule-body'
import { useMissingFolders } from '@/features/saves/missing-folders'
import { useFolderState } from './save-rule-folders'
import { SaveActionDialog, type SaveAction } from './save-rule-profile'
import { Chip, Segmented } from './settings-controls'
import './save-rules.css'

const PAGE = 50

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
  const missing = useMissingFolders()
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
  const pick = (next: 'saves' | 'all') => {
    setShow(next)
    setOpen(null)
  }
  return (
    <>
      <InterruptedRestores view={view} act={setAction} />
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
                missing={missing}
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
  missing: MissingFolder[] | undefined
  open: boolean
  onToggle: () => void
  busy: boolean
  act: (action: SaveAction) => void
}) {
  const { state, roots, known, checked } = useFolderState(
    game.id,
    profiles,
    missing,
  )
  const gone = roots.filter((root) => state.missing(root.id)).length
  const mine = roots.filter((r) => state.automatic(r.path) === false).length
  const folders = `${roots.length} ${roots.length === 1 ? 'folder' : 'folders'}`
  const line = !profiles.length
    ? 'No save folder yet'
    : !roots.length
      ? 'Turned off · its copies are kept'
      : gone
        ? `${folders} · ${gone === roots.length ? 'not found on this PC' : `${gone} not found on this PC`}`
        : !known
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
        onClick={onToggle}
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
        <SaveRuleBody
          id={bodyId}
          game={game}
          profiles={profiles}
          folders={state}
          busy={busy}
          act={act}
        />
      ) : null}
    </li>
  )
}
