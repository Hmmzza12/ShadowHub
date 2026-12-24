import { useEffect, useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { Icon } from '@/components/icons'
import type { LibrarySource } from '@/lib/ipc'
import { manualIpc } from '@/lib/manual-ipc'
import { FolderHolds, FolderRefusal } from '@/features/saves/chosen-folder'
import { checkFolder, type ChosenFolder } from '@/features/saves/folder-check'
import {
  saveError,
  saveIpc,
  type SaveCandidate,
  type SaveFilters,
} from '@/lib/save-ipc'
import {
  badJsonLine,
  filterWords,
  NO_FILTERS,
  type NewProfile,
} from './save-rule-data'
import { ConsentRow, SelectField } from './settings-controls'

interface RuleTarget {
  id: string
  title: string
  sources: LibrarySource[]
}
const SETTLE = 500

/**
 * What the check says about these folders, each next to the others. Typed paths are asked about when the typing
 * stops; until there is an answer for what is written now, there is none.
 */
function useFolderChecks(
  gameId: string,
  roots: { path: string; filters: SaveFilters }[],
) {
  const now = JSON.stringify(roots)
  const [settled, setSettled] = useState(now)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(now), SETTLE)
    return () => clearTimeout(timer)
  }, [now])
  const answer = useQuery({
    queryKey: ['save-folder-check', gameId, settled],
    queryFn: () => {
      const asked = JSON.parse(settled) as typeof roots
      return Promise.all(
        asked.map((root, index) =>
          checkFolder(
            gameId,
            root.path,
            root.filters,
            asked.filter((_, other) => other !== index).map((r) => r.path),
          ),
        ),
      )
    },
    gcTime: 0,
  })
  return { folders: settled === now ? answer.data : undefined }
}
/** Several folders as one: what they hold together. */
function sum(folders: ChosenFolder[]): ChosenFolder {
  return {
    path: '',
    refused: null,
    holds: {
      fileCount: folders.reduce((n, f) => n + (f.holds?.fileCount ?? 0), 0),
      bytes: folders.reduce((n, f) => n + (f.holds?.bytes ?? 0), 0),
    },
  }
}

/** The form that makes a save profile: its name, what it belongs to, the exact paths, and the approval. */
export function AddProfile({
  game,
  start,
  onDone,
}: {
  game: RuleTarget
  start: NewProfile
  onDone: (message: string) => void
}) {
  const client = useQueryClient()
  const id = useId()
  const [name, setName] = useState(start.name)
  const [source, setSource] = useState('')
  const [paths, setPaths] = useState(start.roots.map((r) => r.path).join('\n'))
  const [approved, setApproved] = useState(false)
  // A folder that was chosen or found only needs the approval; the rest has a safe default behind Advanced.
  const [more, setMore] = useState(!start.roots.length)
  const lines = paths
    .split('\n')
    .map((path) => path.trim())
    .filter(Boolean)
  const check = useFolderChecks(
    game.id,
    lines.map((path) => ({
      path,
      filters: start.roots.find((r) => r.path === path)?.filters ?? NO_FILTERS,
    })),
  )
  const refused = check.folders?.filter((folder) => folder.refused) ?? []
  const ready = !!check.folders?.length && !refused.length
  // Another folder in the place of the first one that can't be used.
  const instead = useMutation({
    mutationFn: () =>
      manualIpc.pickFolder(`Choose where ${game.title} keeps its saves`),
    onSuccess: (path) => {
      if (!path) return
      setApproved(false)
      setPaths(
        lines
          .map((line) => (line === refused[0]?.path ? path : line))
          .join('\n'),
      )
    },
  })
  const add = useMutation({
    mutationFn: () =>
      saveIpc.create(
        game.id,
        name.trim(),
        lines.map((path) => ({
          path,
          filters:
            start.roots.find((r) => r.path === path)?.filters ?? NO_FILTERS,
        })),
        source || null,
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['saves'] })
      void client.invalidateQueries({ queryKey: ['library'] })
      onDone('Added. It is backed up after you play, or now with Back up now.')
    },
  })
  return (
    <form
      className="sh-set-form"
      aria-label={`Add a save profile for ${game.title}`}
      onSubmit={(event) => {
        event.preventDefault()
        add.mutate()
      }}
    >
      {more ? (
        <>
          <div className="sh-set-fields">
            <div className="sh-field">
              <label htmlFor={`${id}-name`}>Profile name</label>
              <input
                id={`${id}-name`}
                className="sh-input"
                required
                maxLength={80}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            {game.sources.length ? (
              <SelectField
                label="Belongs to"
                value={source}
                options={[
                  { value: '', label: 'The game, wherever it is installed' },
                  ...game.sources.map((s) => ({
                    value: s.gameSourceId,
                    label: `Only the ${s.sourceLabel} copy`,
                  })),
                ]}
                onChange={setSource}
              />
            ) : null}
          </div>
          <div className="sh-field">
            <label htmlFor={`${id}-paths`}>
              Exact files or folders, one per line
            </label>
            <textarea
              id={`${id}-paths`}
              className="sh-input sh-srule__area sh-srule__area--short"
              required
              rows={3}
              spellCheck={false}
              maxLength={32768 * 16}
              value={paths}
              onChange={(event) => {
                setPaths(event.target.value)
                setApproved(false)
              }}
            />
          </div>
          <p className="sh-set-note">
            Up to 16. A folder includes what is inside it. Don’t choose the
            Windows folder, a whole drive or your whole user folder.
          </p>
        </>
      ) : (
        <ul className="sh-srule__folders" aria-label="Folders to add">
          {lines.map((path) => (
            <li key={path} className="sh-srule__folder">
              <Icon name="folder" />
              <div className="sh-srule__where">
                <p className="sh-srule__path" title={path}>
                  {path}
                </p>
                <p className="sh-srule__note">
                  Not approved yet · backs up{' '}
                  {filterWords(
                    start.roots.find((r) => r.path === path)?.filters,
                  )}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
      {refused.map((folder) => (
        <FolderRefusal
          key={folder.path}
          reason={
            lines.length > 1
              ? `${folder.path}: ${folder.refused}`
              : folder.refused!
          }
        />
      ))}
      {instead.isError ? (
        <p className="sh-set-error" role="alert">
          The folder dialog could not be shown. Try again.
        </p>
      ) : null}
      {ready && !more ? (
        <FolderHolds folder={sum(check.folders!)} />
      ) : lines.length && !check.folders ? (
        <p className="sh-set-note" role="status">
          Checking…
        </p>
      ) : null}
      {ready ? (
        <ConsentRow
          label="I checked these exact paths and allow local backups of them for this game."
          checked={approved}
          onChange={setApproved}
          disabled={add.isPending}
        />
      ) : null}
      {add.isError ? (
        <p className="sh-set-error" role="alert">
          {saveError(add.error)}
        </p>
      ) : null}
      <div className="sh-set-form__foot sh-srule__end">
        {more ? null : (
          <>
            <Button variant="ghost" onClick={() => setMore(true)}>
              Advanced
            </Button>
            <span className="sh-srule__space" />
          </>
        )}
        <Button variant="ghost" onClick={() => onDone('')}>
          Cancel
        </Button>
        {refused.length ? (
          <Button
            variant="primary"
            busy={instead.isPending}
            busyLabel="Choosing…"
            onClick={() => instead.mutate()}
          >
            Choose another folder
          </Button>
        ) : (
          <Button
            type="submit"
            variant="primary"
            busy={add.isPending}
            busyLabel="Adding…"
            disabled={!approved || !ready || !name.trim()}
          >
            Add profile
          </Button>
        )}
      </div>
    </form>
  )
}

/** Folders found for a game, by profile. Nothing is approved here: each one goes to the form first. */
export function FoundFolders({
  found,
  onUse,
}: {
  found: SaveCandidate[]
  onUse: (start: NewProfile) => void
}) {
  const names = [...new Set(found.map((c) => c.profile))]
  return (
    <ul className="sh-srule__folders" aria-label="Folders found">
      {names.map((name) => {
        const group = found.filter((c) => c.profile === name)
        const usable = group.filter((c) => c.available)
        return (
          <li key={name} className="sh-srule__folder">
            <Icon name="folder" />
            <div className="sh-srule__where">
              {group.map((c, index) => (
                <p key={index} className="sh-srule__path" title={c.path}>
                  {c.path}
                </p>
              ))}
              <p className="sh-srule__note">
                {name} ·{' '}
                {usable.length
                  ? 'found, not approved yet'
                  : 'not on this PC, or not a folder SHADOW HUB may read'}
              </p>
            </div>
            {usable.length ? (
              <Button
                variant="ghost"
                aria-label={`Use ${name}`}
                onClick={() =>
                  onUse({
                    name: name.slice(0, 80),
                    roots: usable.map((c) => ({
                      path: c.path,
                      filters: c.filters,
                    })),
                  })
                }
              >
                Use…
              </Button>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

/** A definition to start from, in the app's own format and for this game. */
function example(game: RuleTarget) {
  const folder =
    game.title
      .replace(/[^\p{L}\p{N} _-]/gu, '')
      .trim()
      .slice(0, 80) || 'Saves'
  return JSON.stringify(
    {
      version: 1,
      id: 'my-rule',
      gameId: game.id,
      roots: [
        {
          base: 'documents',
          relative: `My Games/${folder}`,
          profile: 'Saves',
          filters: NO_FILTERS,
        },
      ],
    },
    null,
    2,
  )
}

/** What the app's own check of a definition says, in words. */
function ruleProblem(error: unknown) {
  const words: Record<string, string> = {
    invalid_save_definition:
      'The JSON can be read, but it isn’t a save rule. It needs version 1, an id, this game’s gameId (or a source), and 1 to 16 places to look, and nothing else.',
    save_definition_limit: 'The rule is too long: 128 KB at most.',
    invalid_save_compatibility:
      'The gameId or the source in it is empty or too long.',
    unsupported_save_template:
      'A place to look isn’t allowed. Its base is documents, saved_games, local, roaming, local_low or installation; its relative path uses / and at most one *, never at the start.',
    save_definition_game_mismatch: 'This rule is for another game.',
    save_definition_source_mismatch_or_ambiguous:
      'The source in it doesn’t match this game.',
    invalid_save_extension:
      'An extension in the filters isn’t valid. Write it like ".sav".',
    save_discovery_base_unavailable:
      'One of its base folders isn’t on this PC.',
  }
  return words[String(error)] ?? saveError(error)
}

/**
 * A save rule as JSON: where to look for this game's saves. It gives no access by itself: the folders it
 * finds are shown, and approved like any other.
 */
export function JsonRule({
  game,
  onUse,
  onClose,
}: {
  game: RuleTarget
  onUse: (start: NewProfile) => void
  onClose: () => void
}) {
  const id = useId()
  const [text, setText] = useState(() => example(game))
  const line = text.trim() ? badJsonLine(text) : null
  const find = useMutation({
    mutationFn: () => saveIpc.discover(game.id, text),
  })
  return (
    <div className="sh-srule__json">
      <div className="sh-field">
        <label htmlFor={id}>Save rule as JSON</label>
        <textarea
          id={id}
          className="sh-input sh-srule__area"
          spellCheck={false}
          maxLength={131072}
          value={text}
          aria-invalid={line !== null}
          aria-describedby={`${id}-help`}
          onChange={(event) => {
            setText(event.target.value)
            find.reset()
          }}
        />
      </div>
      <p className="sh-set-note" id={`${id}-help`}>
        An example for this game: change the folder in it. A rule only says
        where to look; you approve what it finds before anything is read.
      </p>
      {line !== null ? (
        <div className="sh-srule__bad" role="alert">
          <Icon name="info" />
          <span>
            <b>Line {line}:</b> the JSON isn’t valid here. Check for a missing
            quote, comma or bracket.
          </span>
        </div>
      ) : find.isError ? (
        <div className="sh-srule__bad" role="alert">
          <Icon name="info" />
          <span>{ruleProblem(find.error)}</span>
        </div>
      ) : null}
      {find.data ? (
        find.data.length ? (
          <FoundFolders found={find.data} onUse={onUse} />
        ) : (
          <p className="sh-set-note" role="status">
            The rule is valid, but it found no folder on this PC.
          </p>
        )
      ) : null}
      <div className="sh-set-form__foot sh-srule__end">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          busy={find.isPending}
          busyLabel="Looking…"
          disabled={line !== null || !text.trim()}
          onClick={() => find.mutate()}
        >
          Find folders
        </Button>
      </div>
    </div>
  )
}
