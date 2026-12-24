import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import { Icon } from '@/components/icons'
import { useIsStudio } from '@/features/appearance/appearance-context'
import { formatBytes } from '@/features/details/details-data'
import { toasts } from '@/features/feedback/toast-queue'
import { ago } from '@/features/shell/shell-data'
import {
  AskedPath,
  FolderHolds,
  FolderRefusal,
  RefusedFolder,
} from '@/features/saves/chosen-folder'
import { chooseFolder, type ChosenFolder } from '@/features/saves/folder-check'
import {
  plainPath,
  saveError,
  saveErrorCode,
  saveIpc,
  type SaveFilters,
  type SaveProfileView,
  type SaveRoot,
  type SaveSnapshot,
} from '@/lib/save-ipc'
import { cn } from '@/lib/utils'
import { filterWords, NO_FILTERS } from './save-rule-data'
import { ConsentRow } from './settings-controls'

const COPIES = 20
const MISSING = ['save_path_missing', 'save_root_unavailable']
const REASON: Record<string, string> = {
  manual: 'Backed up by hand',
  post_session: 'After playing',
  pre_restore: 'Safety copy before a restore',
  external: 'Changed outside SHADOW HUB',
}
const STATE: Record<string, string> = {
  missing: 'files missing',
  corrupt: 'damaged',
  pruned: 'removed to make room',
}
const copies = (n: number) => `${n} ${n === 1 ? 'copy' : 'copies'}`

export interface FolderState {
  missing: (rootId: string) => boolean
  /** Whether this is the folder Steam keeps the game's saves in; null while (or when) that isn't known. */
  automatic: (path: string) => boolean | null
}

/** Everything that asks first. */
export type SaveAction =
  | { kind: 'backup'; data: SaveProfileView; title: string }
  | { kind: 'restore'; snapshot: SaveSnapshot; title: string }
  | { kind: 'recover'; id: string; title: string }
  | { kind: 'reuse'; data: SaveProfileView; title: string }
  | { kind: 'remove'; data: SaveProfileView; root: SaveRoot; title: string }
  | {
      kind: 'change'
      data: SaveProfileView
      root: SaveRoot
      /** The one chosen instead, and what the check said about it. */
      folder: ChosenFolder
      title: string
      /** The folder it replaces can't be found. */
      gone: boolean
    }

function filtersOf(root: SaveRoot): SaveFilters {
  try {
    return {
      ...NO_FILTERS,
      ...(JSON.parse(root.filtersJson) as Partial<SaveFilters>),
    }
  } catch {
    return NO_FILTERS
  }
}

/** Asks for the folder that takes the place of `root`, and checks it next to the profile's other folders. */
function chooseInstead(data: SaveProfileView, root: SaveRoot, title: string) {
  return chooseFolder(
    data.profile.gameId,
    `Choose where ${title} keeps its saves now`,
    filtersOf(root),
    data.roots.filter((r) => r.id !== root.id).map((r) => r.path),
  )
}

/** One save profile of a game: its folders, its copies and its settings. */
export function SaveProfile({
  data,
  title,
  named,
  folders,
  busy,
  act,
  start,
}: {
  data: SaveProfileView
  title: string
  /** The game has several: each one says which it is. */
  named: boolean
  folders: FolderState
  busy: boolean
  act: (action: SaveAction) => void
  /** Which part is open at first; left out, the theme decides. */
  start?: 'copies' | 'closed'
}) {
  const client = useQueryClient()
  const p = data.profile
  // ST7: in Studio the version history is the list you see, not a closed disclosure.
  const studio = useIsStudio()
  const [part, setPart] = useState<'copies' | 'settings' | null>(
    data.history.length && (start ? start === 'copies' : studio)
      ? 'copies'
      : null,
  )
  const [notice, setNotice] = useState('')
  const run = useMutation({
    mutationFn: (work: () => Promise<string>) => work(),
    onMutate: () => setNotice(''),
    onSuccess: async (message) => {
      setNotice(message)
      await client.invalidateQueries({ queryKey: ['saves'] })
    },
  })
  const locked = busy || run.isPending
  const change = (root: SaveRoot, gone: boolean) =>
    run.mutate(async () => {
      const folder = await chooseInstead(data, root, title)
      if (folder) act({ kind: 'change', data, root, folder, title, gone })
      return ''
    })
  const last = data.history[0]
  return (
    <section
      className={cn('sh-srule__profile', !p.active && 'sh-srule__profile--off')}
      aria-label={`Save profile ${p.name}`}
    >
      <p className="sh-srule__facts">
        {named ? <b>{p.name} · </b> : null}
        {p.active ? '' : 'Turned off · '}
        {last
          ? `${data.history.length === 2000 ? 'Latest 2,000 copies' : copies(data.history.length)} · ${formatBytes(data.bytes)} · last ${ago(last.createdAt)}`
          : 'No copies yet'}
        {p.active && !p.autoBackup ? ' · not backed up after playing' : ''}
      </p>
      <ul
        className="sh-srule__folders"
        aria-label={`Approved folders of ${p.name}`}
      >
        {data.roots.map((root) => {
          const gone = p.active && folders.missing(root.id)
          const automatic = folders.automatic(root.path)
          return (
            <li key={root.id} className="sh-srule__folder">
              <Icon name="folder" />
              <div className="sh-srule__where">
                <p className="sh-srule__path" title={plainPath(root.path)}>
                  {plainPath(root.path)}
                </p>
                <p
                  className={cn(
                    'sh-srule__note',
                    gone && 'sh-srule__note--gone',
                  )}
                >
                  {!p.active
                    ? 'Not backed up any more. Its copies are kept.'
                    : gone
                      ? 'This folder can’t be found. Connect its drive, or choose where the saves are now.'
                      : automatic === null
                        ? 'Approved by you'
                        : automatic
                          ? 'Steam’s save folder'
                          : 'Added by you'}
                </p>
              </div>
              {p.active ? (
                <span className="sh-srule__do">
                  {gone ? null : (
                    <Button
                      variant="ghost"
                      aria-label={`Open ${plainPath(root.path)}`}
                      onClick={() =>
                        run.mutate(async () => {
                          await saveIpc.openFolder(p.id, root.id)
                          return ''
                        })
                      }
                    >
                      Open
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    disabled={locked}
                    aria-label={`Change ${plainPath(root.path)}`}
                    onClick={() => change(root, gone)}
                  >
                    Change…
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={locked}
                    aria-label={`Remove ${plainPath(root.path)}`}
                    onClick={() => act({ kind: 'remove', data, root, title })}
                  >
                    Remove
                  </Button>
                </span>
              ) : null}
            </li>
          )
        })}
      </ul>
      <div className="sh-srule__add">
        {p.active ? (
          <>
            <Button
              disabled={locked}
              onClick={() => act({ kind: 'backup', data, title })}
            >
              Back up now
            </Button>
            <Button
              variant="ghost"
              disabled={locked}
              onClick={() =>
                run.mutate(async () => {
                  const s = await saveIpc.inspect(p.id)
                  return `Everything is there: ${s.fileCount} ${s.fileCount === 1 ? 'file' : 'files'}, ${formatBytes(s.bytes)}.`
                })
              }
            >
              Check folders
            </Button>
          </>
        ) : (
          <Button
            disabled={locked}
            onClick={() => act({ kind: 'reuse', data, title })}
          >
            Use again…
          </Button>
        )}
        <span className="sh-srule__space" />
        <Button
          variant="ghost"
          aria-expanded={part === 'copies'}
          onClick={() => setPart(part === 'copies' ? null : 'copies')}
        >
          Copies ({data.history.length})
        </Button>
        <Button
          variant="ghost"
          aria-expanded={part === 'settings'}
          onClick={() => setPart(part === 'settings' ? null : 'settings')}
        >
          Profile settings
        </Button>
      </div>
      {run.isPending ? (
        <p className="sh-set-note" role="status">
          Working…
        </p>
      ) : run.isError ? (
        <p className="sh-set-error" role="alert">
          {saveError(run.error)}
        </p>
      ) : notice ? (
        <p className="sh-set-note" role="status">
          {notice}
        </p>
      ) : null}
      {part === 'copies' ? (
        <CopyList
          data={data}
          title={title}
          locked={locked}
          run={run.mutate}
          act={act}
        />
      ) : part === 'settings' ? (
        <ProfileSettings
          // A saved value starts the form again from what is stored.
          key={`${p.name}-${p.active}-${p.autoBackup}`}
          data={data}
          locked={locked}
          run={run.mutate}
        />
      ) : null}
    </section>
  )
}

/** Name and "after playing", plus how each folder was approved. */
function ProfileSettings({
  data,
  locked,
  run,
}: {
  data: SaveProfileView
  locked: boolean
  run: (work: () => Promise<string>) => void
}) {
  const p = data.profile
  const [name, setName] = useState(p.name)
  const [auto, setAuto] = useState(p.autoBackup)
  const [approved, setApproved] = useState(false)
  return (
    <form
      className="sh-set-form"
      aria-label={`Settings of ${p.name}`}
      onSubmit={(event) => {
        event.preventDefault()
        run(async () => {
          await saveIpc.configure(p.id, name.trim(), p.active, auto, approved)
          return 'Saved.'
        })
      }}
    >
      <label className="sh-field">
        <span className="sh-set-select__label">Profile name</span>
        <input
          className="sh-input"
          required
          maxLength={80}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <ConsentRow
        label="Back up after playing"
        checked={auto}
        onChange={setAuto}
        disabled={locked}
      />
      <ul className="sh-srule__scope" aria-label="How each folder is read">
        {data.roots.map((root) => {
          return (
            <li key={root.id}>
              <span className="sh-srule__path" title={plainPath(root.path)}>
                {plainPath(root.path)}
              </span>
              <span>
                {root.kind === 'file'
                  ? 'One file'
                  : `Folder · ${filterWords(filtersOf(root))}`}
              </span>
            </li>
          )
        })}
      </ul>
      {p.active ? (
        <ConsentRow
          label="I checked the exact paths above and still allow them."
          checked={approved}
          onChange={setApproved}
          disabled={locked}
        />
      ) : null}
      <div className="sh-set-form__foot sh-srule__end">
        <Button
          type="submit"
          variant="primary"
          disabled={locked || !name.trim() || (p.active && !approved)}
        >
          Save
        </Button>
      </div>
    </form>
  )
}

/** A profile's copies, newest first, twenty at a time. */
function CopyList({
  data,
  title,
  locked,
  run,
  act,
}: {
  data: SaveProfileView
  title: string
  locked: boolean
  run: (work: () => Promise<string>) => void
  act: (action: SaveAction) => void
}) {
  const [page, setPage] = useState(0)
  const [files, setFiles] = useState<string | null>(null)
  if (!data.history.length)
    return (
      <p className="sh-set-note">
        No copies yet. Back up now makes the first one.
      </p>
    )
  const shown = data.history.slice(page * COPIES, (page + 1) * COPIES)
  return (
    <>
      <ul className="sh-srule__folders" aria-label="Copies">
        {shown.map((s, index) => {
          const gone = s.state === 'pruned'
          return (
            <li key={s.id} className="sh-srule__folder sh-srule__copy">
              <div className="sh-srule__where">
                <p className="sh-srule__when">
                  {new Date(s.createdAt).toLocaleString()}
                  {page === 0 && index === 0 ? ' · Latest' : ''}
                  {s.pinned ? ' · Kept' : ''}
                </p>
                <p className="sh-srule__note">
                  {REASON[s.reason] ?? s.reason} · {formatBytes(s.totalBytes)} ·{' '}
                  {s.changedFiles} changed{' '}
                  {s.changedFiles === 1 ? 'file' : 'files'}
                  {STATE[s.state] ? ` · ${STATE[s.state]}` : ''}
                </p>
              </div>
              <span className="sh-srule__do">
                <Button
                  variant="ghost"
                  disabled={locked || gone || !data.profile.active}
                  title={
                    data.profile.active
                      ? undefined
                      : 'Use this profile again to restore its copies'
                  }
                  onClick={() => act({ kind: 'restore', snapshot: s, title })}
                >
                  Restore…
                </Button>
                <Button
                  variant="ghost"
                  disabled={locked || gone}
                  onClick={() =>
                    run(async () => {
                      await saveIpc.verify(s.id)
                      return 'The copy is complete and undamaged.'
                    })
                  }
                >
                  Check
                </Button>
                <Button
                  variant="ghost"
                  disabled={locked || gone}
                  onClick={() =>
                    run(async () => {
                      await saveIpc.pin(s.id, !s.pinned)
                      return s.pinned
                        ? 'It can be removed again when newer copies need the room.'
                        : 'Kept: it is never removed to make room.'
                    })
                  }
                >
                  {s.pinned ? 'Stop keeping' : 'Always keep'}
                </Button>
                <Button
                  variant="ghost"
                  aria-expanded={files === s.id}
                  onClick={() => setFiles(files === s.id ? null : s.id)}
                >
                  Files
                </Button>
              </span>
              {files === s.id ? <CopyFiles id={s.id} /> : null}
            </li>
          )
        })}
      </ul>
      <Pages
        page={page}
        total={data.history.length}
        size={COPIES}
        what="copies"
        onPage={setPage}
      />
    </>
  )
}

function CopyFiles({ id }: { id: string }) {
  const [page, setPage] = useState(0)
  const manifest = useQuery({
    queryKey: ['saves', 'manifest', id],
    queryFn: () => saveIpc.manifest(id),
    retry: false,
  })
  if (manifest.isPending)
    return (
      <p className="sh-srule__files" role="status">
        Loading files…
      </p>
    )
  if (manifest.isError)
    return (
      <p className="sh-srule__files sh-set-error" role="alert">
        {saveError(manifest.error)}
      </p>
    )
  const { files } = manifest.data
  return (
    <div className="sh-srule__files">
      {files.length ? (
        <ul aria-label="Files in this copy">
          {files.slice(page * COPIES, (page + 1) * COPIES).map((f) => (
            <li key={`${f.rootId}/${f.path}`}>
              <span className="sh-srule__path" title={f.path}>
                {f.path}
              </span>
              <span>{formatBytes(f.size)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p>This copy has no files.</p>
      )}
      <Pages
        page={page}
        total={files.length}
        size={COPIES}
        what="files"
        onPage={setPage}
      />
    </div>
  )
}

function Pages({
  page,
  total,
  size,
  what,
  onPage,
}: {
  page: number
  total: number
  size: number
  what: string
  onPage: (page: number) => void
}) {
  if (total <= size) return null
  return (
    <div className="sh-srule__more">
      <Button
        variant="ghost"
        disabled={page === 0}
        onClick={() => onPage(page - 1)}
      >
        Previous {what}
      </Button>
      <span>
        {page * size + 1}–{Math.min(total, (page + 1) * size)} of {total}
      </span>
      <Button
        variant="ghost"
        disabled={(page + 1) * size >= total}
        onClick={() => onPage(page + 1)}
      >
        More {what}
      </Button>
    </div>
  )
}

/**
 * Asks before anything that touches saves or what is approved. A folder of a profile is changed or removed the
 * way the game's own page does it: a new profile takes over and the old one is turned off with its copies.
 */
export function SaveActionDialog({
  action,
  onAct,
  onClose,
}: {
  action: SaveAction
  /** Asks another question instead of this one. */
  onAct: (action: SaveAction) => void
  onClose: () => void
}) {
  const client = useQueryClient()
  const [agreed, setAgreed] = useState(false)
  const run = useMutation({
    mutationFn: async (): Promise<string> => {
      switch (action.kind) {
        case 'backup':
          return (await saveIpc.backup(action.data.profile.id)).snapshotId
            ? 'Backed up.'
            : 'Nothing changed since the last copy.'
        case 'restore':
          await saveIpc.restore(action.snapshot.id)
          return 'Restored. What was there before is kept as a safety copy.'
        case 'recover':
          await saveIpc.recover(action.id)
          return 'The original files are back.'
        case 'reuse': {
          const p = action.data.profile
          await saveIpc.configure(p.id, p.name, true, p.autoBackup, true)
          return 'This profile is used again.'
        }
        case 'remove':
        case 'change': {
          const p = action.data.profile
          const kept = action.data.roots
            .filter((root) => root.id !== action.root.id)
            .map((root) => ({ path: root.path, filters: filtersOf(root) }))
          const next =
            action.kind === 'change'
              ? [
                  ...kept,
                  { path: action.folder.path, filters: filtersOf(action.root) },
                ]
              : kept
          if (next.length) {
            const id = await saveIpc.create(
              p.gameId,
              p.name,
              next,
              p.gameSourceId,
            )
            // A new profile backs up after playing; the old one's choice goes on.
            if (!p.autoBackup)
              await saveIpc.configure(id, p.name, true, false, true)
          }
          await saveIpc.configure(p.id, p.name, false, p.autoBackup, false)
          return action.kind === 'change'
            ? 'Folder changed.'
            : 'Folder removed.'
        }
      }
    },
    onSuccess: (message) => {
      toasts.done({ title: message, detail: action.title })
      onClose()
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['saves'] })
      void client.invalidateQueries({ queryKey: ['library'] })
    },
  })
  // A backup that can't find a folder offers to say where it is now.
  const lost = useMutation({
    mutationFn: async () => {
      if (action.kind !== 'backup') return
      const missing = (await saveIpc.missingFolders()).map((m) => m.rootId)
      const root =
        action.data.roots.find((r) => missing.includes(r.id)) ??
        action.data.roots[0]
      if (!root) return
      const folder = await chooseInstead(action.data, root, action.title)
      if (folder) onAct({ ...action, kind: 'change', root, folder, gone: true })
    },
  })
  // The one chosen can't be used: another one is asked about in its place.
  const again = useMutation({
    mutationFn: async () => {
      if (action.kind !== 'change') return
      const folder = await chooseInstead(action.data, action.root, action.title)
      if (folder) onAct({ ...action, folder })
    },
  })
  const missingFolder = MISSING.includes(saveErrorCode(run.error))
  const closed = 'The game is closed.'
  const others =
    (action.kind === 'remove' || action.kind === 'change') &&
    action.data.roots.length > 1
      ? ' Its other folders go on in a new profile with the same name.'
      : ''
  const text = {
    backup: {
      title: `Back up ${action.title} now?`,
      body: 'Only this profile’s folders are read. A copy is made if something changed.',
      go: 'Back up now',
      agree: closed,
    },
    restore: {
      title: `Restore this copy of ${action.title}?`,
      body: 'The current saves are replaced, and files added since are removed. A safety copy of them is made first.',
      go: 'Restore',
      agree: closed,
    },
    recover: {
      title: `Put back the original saves of ${action.title}?`,
      body: 'This finishes the restore that stopped. If the files changed since then, nothing is touched.',
      go: 'Recover originals',
      agree: closed,
    },
    reuse: {
      title: `Use this profile of ${action.title} again?`,
      body: 'It is backed up again, and its copies can be restored.',
      go: 'Use again',
      agree: 'I checked these exact paths and allow local backups of them.',
    },
    remove: {
      title: `Stop backing up this folder of ${action.title}?`,
      body: `Nothing in the folder is changed, and the copies already made are kept.${others}`,
      go: 'Remove',
      agree: null,
    },
    change: {
      title: `Use this folder for ${action.title}?`,
      body: `It replaces ${action.kind === 'change' && action.gone ? 'the one that can’t be found' : 'the folder used now'}. Copies of the old folder are kept.${others}`,
      go: 'Use this folder',
      agree: 'I checked this exact path and allow local backups of it.',
    },
  }[action.kind]
  const paths =
    action.kind === 'reuse'
      ? action.data.roots.map((root) => root.path)
      : action.kind === 'change'
        ? [action.folder.path]
        : action.kind === 'remove'
          ? [action.root.path]
          : []
  const cancel = () => {
    if (!run.isPending) onClose()
  }
  if (action.kind === 'change' && action.folder.refused)
    return (
      <RefusedFolder
        folder={action.folder}
        choosing={again.isPending}
        onAgain={() => again.mutate()}
        onCancel={onClose}
      />
    )
  return (
    <ModalDialog
      open
      title={text.title}
      description={text.body}
      onCancel={cancel}
      actions={
        <>
          <Button
            variant="ghost"
            data-safe-choice
            disabled={run.isPending}
            onClick={cancel}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            busy={run.isPending}
            busyLabel="Working…"
            disabled={text.agree !== null && !agreed}
            onClick={() => run.mutate()}
          >
            {text.go}
          </Button>
        </>
      }
    >
      <div className="sh-chosen">
        {paths.map((path) => (
          <AskedPath key={path} path={path} />
        ))}
        {action.kind === 'change' ? (
          <FolderHolds folder={action.folder} />
        ) : null}
        {action.kind === 'restore' ? (
          <p>
            {new Date(action.snapshot.createdAt).toLocaleString()} ·{' '}
            {formatBytes(action.snapshot.totalBytes)}
          </p>
        ) : null}
        {text.agree ? (
          <ConsentRow
            label={text.agree}
            checked={agreed}
            onChange={setAgreed}
            disabled={run.isPending}
          />
        ) : null}
        {run.isPending && action.kind !== 'backup' ? (
          <p className="sh-set-note" role="status">
            Don’t close SHADOW HUB until this is done.
          </p>
        ) : null}
        {run.isError ? (
          <div className="sh-srule__failed">
            <FolderRefusal
              reason={
                missingFolder && action.kind === 'restore'
                  ? 'The save folder can’t be found, so nothing was restored. Connect its drive or put the folder back, then try again.'
                  : saveError(run.error)
              }
            />
            {missingFolder && action.kind === 'backup' ? (
              <Button busy={lost.isPending} onClick={() => lost.mutate()}>
                Change…
              </Button>
            ) : null}
          </div>
        ) : null}
        {lost.isError ? (
          <p className="sh-set-error" role="alert">
            The folder dialog could not be shown. Try again.
          </p>
        ) : null}
      </div>
    </ModalDialog>
  )
}
