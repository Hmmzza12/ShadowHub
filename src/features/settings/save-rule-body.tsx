import { useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import type { LibrarySource } from '@/lib/ipc'
import { RefusedFolder } from '@/features/saves/chosen-folder'
import { chooseFolder, type ChosenFolder } from '@/features/saves/folder-check'
import {
  saveError,
  saveIpc,
  type SaveJob,
  type SaveProfileView,
  type SaveView,
} from '@/lib/save-ipc'
import { AddProfile, FoundFolders, JsonRule } from './save-rule-add'
import type { NewProfile } from './save-rule-data'
import {
  SaveProfile,
  type FolderState,
  type SaveAction,
} from './save-rule-profile'
import './save-rules.css'

/** A game with its save folders: from the library, or known only by its save profile. */
export interface RuleGame {
  id: string
  title: string
  coverId?: string | null
  sources: LibrarySource[]
}

const PENDING = ['prepared', 'applying', 'needs_recovery']

type Panel =
  | { kind: 'add'; start: NewProfile }
  | { kind: 'json' }
  | { kind: 'found' }
  | null

/** Adding a folder: the ways to start, and the step each one leads to. Nothing is approved without its form. */
function useAddFolder(game: RuleGame) {
  const client = useQueryClient()
  const [panel, setPanel] = useState<Panel>(null)
  const [notice, setNotice] = useState('')
  const [refused, setRefused] = useState<ChosenFolder | null>(null)
  const found = useQuery({
    queryKey: ['saves', 'discover', game.id],
    queryFn: () => saveIpc.discover(game.id, null),
    enabled: false,
  })
  const look = useMutation({
    mutationFn: () => saveIpc.discover(game.id, null),
    onMutate: () => setNotice(''),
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
      chooseFolder(game.id, `Choose where ${game.title} keeps its saves`),
    onMutate: () => setNotice(''),
    onSuccess: (chosen) => {
      if (!chosen) return
      setRefused(chosen.refused ? chosen : null)
      if (!chosen.refused)
        setPanel({
          kind: 'add',
          start: { name: 'Saves', roots: [{ path: chosen.path }] },
        })
    },
  })
  const type = () => {
    setNotice('')
    setPanel({ kind: 'add', start: { name: 'Saves', roots: [] } })
  }
  const json = () => {
    setNotice('')
    setPanel({ kind: 'json' })
  }
  const form =
    panel?.kind === 'add' ? (
      <AddProfile
        // What was found or chosen last is what the form starts from.
        key={panel.start.roots.map((root) => root.path).join('\n')}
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
    ) : null
  const folders =
    panel?.kind === 'found' && found.data ? (
      <FoundFolders
        found={found.data}
        onUse={(start) => setPanel({ kind: 'add', start })}
      />
    ) : null
  const words = (
    <>
      {refused ? (
        <RefusedFolder
          folder={refused}
          choosing={folder.isPending}
          onAgain={() => folder.mutate()}
          onCancel={() => setRefused(null)}
        />
      ) : null}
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
    </>
  )
  return {
    look,
    folder,
    type,
    json,
    form,
    folders,
    words,
    busy: look.isPending || folder.isPending,
    any: !!panel || !!notice || look.isError || folder.isError,
  }
}

/** The two ways for people who know the exact path or have a rule, behind one small button. */
function Advanced({
  onType,
  onJson,
}: {
  onType: () => void
  onJson: () => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button
        variant="ghost"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        Advanced
      </Button>
      {open ? (
        <>
          <Button variant="ghost" onClick={onType}>
            Type exact paths
          </Button>
          <Button variant="ghost" onClick={onJson}>
            Use a JSON rule
          </Button>
        </>
      ) : null}
    </>
  )
}

/**
 * One game's save folders, opened: each save profile with its folders, copies and settings, and the ways to add
 * a folder. Settings › Save rules shows it under the game's row, the game's own page on its Saves tab.
 */
export function SaveRuleBody({
  id,
  game,
  profiles,
  folders,
  busy,
  act,
  start,
}: {
  id?: string
  game: RuleGame
  profiles: SaveProfileView[]
  folders: FolderState
  busy: boolean
  act: (action: SaveAction) => void
  /** Which part of a profile is open at first; left out, the theme decides. */
  start?: 'copies' | 'closed'
}) {
  const add = useAddFolder(game)
  return (
    <div className="sh-srule__body" id={id}>
      {profiles.map((profile) => (
        <SaveProfile
          key={profile.profile.id}
          data={profile}
          title={game.title}
          named={profiles.length > 1}
          folders={folders}
          busy={busy}
          act={act}
          start={start}
        />
      ))}
      {!profiles.length && !add.form && !add.folders ? (
        <p className="sh-srule__none">
          No save folder for this game yet. Add the folder where it keeps its
          saves. If it’s a Steam game, SHADOW HUB can look in Steam’s save
          folder.
        </p>
      ) : null}
      {add.form ?? (
        <>
          {add.folders}
          <div className="sh-srule__add">
            <Button disabled={add.busy} onClick={() => add.folder.mutate()}>
              + Add folder…
            </Button>
            <Button
              busy={add.look.isPending}
              busyLabel="Looking…"
              onClick={() => add.look.mutate()}
            >
              Look in Steam’s save folder
            </Button>
            <span className="sh-srule__space" />
            <Advanced onType={add.type} onJson={add.json} />
          </div>
        </>
      )}
      {add.words}
    </div>
  )
}

/**
 * A game with no save folder, on its own page: the card says so and holds the buttons; the step a button leads
 * to shows under it, and nothing else does.
 */
export function FirstSaveFolder({
  game,
  card,
}: {
  game: RuleGame
  card: (buttons: {
    look: () => void
    looking: boolean
    advanced: ReactNode
  }) => ReactNode
}) {
  const add = useAddFolder(game)
  return (
    <>
      {card({
        look: () => add.look.mutate(),
        looking: add.look.isPending,
        advanced: <Advanced onType={add.type} onJson={add.json} />,
      })}
      {add.any ? (
        <div className="sh-srule__page">
          <div className="sh-srule__body">
            {add.form ?? add.folders}
            {add.words}
          </div>
        </div>
      ) : null}
    </>
  )
}

/** A restore that did not finish, with the way to put the original files back. */
export function InterruptedRestores({
  view,
  act,
}: {
  view: SaveView | undefined
  act: (action: SaveAction) => void
}) {
  const interrupted: SaveJob[] = (view?.jobs ?? []).filter(
    (job) => PENDING.includes(job.state) || job.errorCode,
  )
  return interrupted.map((job) => {
    const owner = view?.profiles.find((p) => p.profile.id === job.profileId)
    const title = (owner && view?.gameTitles[owner.profile.gameId]) ?? 'A game'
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
            onClick={() => act({ kind: 'recover', id: job.id, title })}
          >
            Recover originals…
          </Button>
        </span>
      </div>
    )
  })
}
