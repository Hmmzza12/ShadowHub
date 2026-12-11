import { useRef, useState, type KeyboardEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import { Icon, type IconName } from '@/components/icons'
import { storeLabel } from '@/components/library/game-text'
import { LIBRARY_COUNTS_QUERY_KEY } from '@/lib/collections-ipc'
import { emulationIpc } from '@/lib/emulation-ipc'
import { libraryIpc, playIpc, type LibraryItem } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { useOpenFolder } from './open-folder'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { EmulationPanel } from '@/features/library/emulation-panel'
import { ExtensionActions } from '@/features/library/extension-actions'
import { MetadataPanel } from '@/features/library/metadata-panel'
import { PlayPanel } from '@/features/library/play-panel'
import { ArtworkTab } from './properties-artwork'
import { GameFile } from './properties-game-file'
import { StoreMatchTab } from './properties-match'
import './properties-dialog.css'

/** "Installed", "Install state unknown" or "Not installed", for one of the game's stores. */
function installState(game: LibraryItem, id: string) {
  const rows = game.installations.filter((row) => row.gameSourceId === id)
  if (rows.some((row) => row.state === 'installed')) return 'Installed'
  if (rows.some((row) => row.state === 'unknown'))
    return 'Install state unknown'
  return 'Not installed'
}

function message(error: unknown, fallback: string) {
  return typeof error === 'string' ? error : fallback
}

type Tab = 'general' | 'artwork' | 'launch' | 'time' | 'match' | 'advanced'
const TABS: readonly (readonly [Tab, string, IconName])[] = [
  ['general', 'General', 'list'],
  ['artwork', 'Artwork', 'image'],
  ['launch', 'Launch', 'playc'],
  ['time', 'Play time', 'clock'],
  ['match', 'Store match', 'bag'],
  ['advanced', 'Advanced', 'gear'],
]

/**
 * Properties (plan §18, D96): a window with a tab for each part of a game instead of one long scroll. General
 * has the name, the game file (the programs the folder scan found, with the best guess and what was left
 * out), the folder and Hide; Artwork the four pictures; Launch which store starts the game, and the ROM and
 * emulator; Play time the time and its correction; Store match which Steam game the pictures came from
 * (and a search to change it); Advanced the stores and ids, refresh and matching, extensions and splitting
 * a game into its stores. Nothing the old window did is gone.
 */
export function PropertiesDialog({
  game,
  revision,
  onClose,
}: {
  game: LibraryItem
  revision: number
  onClose: () => void
}) {
  const client = useQueryClient()
  const [tab, setTab] = useState<Tab>('general')
  const tabs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({})
  const details = useQuery({
    queryKey: ['metadata', 'details', game.id],
    queryFn: () => metadataIpc.details(game.id),
    retry: false,
  })
  const folder = useQuery({
    queryKey: ['game', 'folder', game.id],
    queryFn: () => playIpc.folder(game.id),
    retry: false,
  })
  const current = details.data?.revision ?? revision
  const openFolder = useOpenFolder(game)
  const [name, setName] = useState<string | null>(null)
  const shownName = name ?? details.data?.title ?? game.title
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['metadata'] })
    void client.invalidateQueries({ queryKey: ['library'] })
    void client.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
  }
  const rename = useMutation({
    mutationFn: (value: string | null) =>
      metadataIpc.correct(
        game.id,
        'title',
        value === null ? null : JSON.stringify(value),
        current,
      ),
    onSuccess: () => {
      setName(null)
      refresh()
    },
  })
  const hidden = details.data?.collection?.hidden ?? game.hidden ?? false
  const hide = useMutation({
    mutationFn: (value: boolean) =>
      metadataIpc.collection(
        {
          gameId: game.id,
          favorite: details.data?.collection?.favorite ?? false,
          status: details.data?.collection?.status ?? null,
          updatedAt: details.data?.collection?.updatedAt ?? 0,
          hidden: value,
        },
        current,
      ),
    onSettled: refresh,
  })
  const prefer = useMutation({
    mutationFn: (id: string | null) => libraryIpc.prefer(game.id, id, current),
    onSuccess: refresh,
  })
  const [selected, setSelected] = useState<string[]>([])
  const [confirm, setConfirm] = useState(false)
  const split = useMutation({
    mutationFn: () => libraryIpc.split(game.id, selected, current, true),
    onSuccess: () => {
      refresh()
      onClose()
    },
  })
  const emulated = game.sources.find(
    (source) => source.sourceTypeId === 'emulation',
  )
  const emulation = useQuery({
    queryKey: ['emulation', 'details', emulated?.gameSourceId],
    queryFn: () => emulationIpc.details(emulated!.gameSourceId),
    enabled: !!emulated,
    retry: false,
  })
  const edited =
    name !== null &&
    name.trim() !== '' &&
    name.trim() !== (details.data?.title ?? game.title)

  // The arrow keys move between the tabs, as in any tab list.
  const move = (event: KeyboardEvent, at: number) => {
    const step =
      event.key === 'ArrowDown' || event.key === 'ArrowRight'
        ? 1
        : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
          ? -1
          : 0
    if (!step) return
    event.preventDefault()
    const next = TABS[(at + step + TABS.length) % TABS.length]![0]
    setTab(next)
    tabs.current[next]?.focus()
  }

  return (
    <ModalDialog
      open
      title={`${game.title} · Properties`}
      layout="wide"
      onCancel={onClose}
      actions={
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="sh-props">
        <div
          className="sh-props__nav"
          role="tablist"
          aria-orientation="vertical"
          aria-label="Properties"
        >
          <div className="sh-props__game">
            <span className="sh-props__game-art" aria-hidden="true">
              {game.coverId ? (
                <CachedArtwork
                  id={game.coverId}
                  alt=""
                  className="sh-props__game-image"
                  fallback={null}
                />
              ) : null}
            </span>
            <span className="sh-props__game-text">
              <b>{details.data?.title ?? game.title}</b>
              <span>{storeLabel(game) ?? 'Added by you'}</span>
            </span>
          </div>
          {TABS.map(([id, label, icon], at) => (
            <button
              key={id}
              ref={(element) => {
                tabs.current[id] = element
              }}
              type="button"
              role="tab"
              id={`props-tab-${id}`}
              aria-selected={tab === id}
              aria-controls="props-panel"
              tabIndex={tab === id ? 0 : -1}
              className="sh-props__tab"
              onClick={() => setTab(id)}
              onKeyDown={(event) => move(event, at)}
            >
              <Icon name={icon} size={16} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>

        <div
          className="sh-props__pane"
          role="tabpanel"
          id="props-panel"
          aria-labelledby={`props-tab-${tab}`}
        >
          {tab === 'general' ? (
            <>
              <section className="sh-props__sec" aria-labelledby="props-name">
                <h3 id="props-name" className="sh-props__label">
                  Name
                </h3>
                <div className="sh-props__row">
                  <input
                    className="sh-props__input"
                    aria-label="Game name"
                    value={shownName}
                    maxLength={512}
                    onChange={(event) => setName(event.target.value)}
                  />
                  <Button
                    disabled={!edited || rename.isPending}
                    onClick={() => rename.mutate(shownName.trim())}
                  >
                    Save name
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={rename.isPending}
                    onClick={() => rename.mutate(null)}
                  >
                    Use the store’s name
                  </Button>
                </div>
                <p className="sh-props__note">
                  Your name is kept when the store or a refresh changes the
                  title.
                </p>
                {rename.isError ? (
                  <p role="alert" className="sh-props__error">
                    {message(rename.error, 'The name could not be saved.')}
                  </p>
                ) : null}
              </section>

              <GameFile game={game} folder={folder.data} />

              <section className="sh-props__sec" aria-labelledby="props-folder">
                <h3 id="props-folder" className="sh-props__label">
                  Folder
                </h3>
                <div className="sh-props__row">
                  <code className="sh-props__path">
                    {folder.isPending
                      ? 'Looking…'
                      : (folder.data ?? 'No folder SHADOW HUB can open')}
                  </code>
                  <Button
                    variant="secondary"
                    disabled={!folder.data}
                    onClick={() => void openFolder()}
                  >
                    Open folder
                  </Button>
                </div>
              </section>

              <section className="sh-props__sec" aria-labelledby="props-hidden">
                <h3 id="props-hidden" className="sh-props__label">
                  In the library
                </h3>
                <label className="sh-props__check">
                  <input
                    type="checkbox"
                    checked={hidden}
                    disabled={hide.isPending}
                    onChange={(event) => hide.mutate(event.target.checked)}
                  />
                  Hide this game (it stays on this PC and under Hidden games)
                </label>
              </section>
            </>
          ) : null}

          {tab === 'artwork' ? (
            <ArtworkTab game={game} details={details.data} />
          ) : null}

          {tab === 'launch' ? (
            <>
              {game.sources.length > 1 ? (
                <section
                  className="sh-props__sec"
                  aria-labelledby="props-starts"
                >
                  <h3 id="props-starts" className="sh-props__label">
                    Which store starts it
                  </h3>
                  <label className="sh-props__field">
                    Starts with
                    <select
                      value={game.preferredSourceId ?? ''}
                      disabled={prefer.isPending || split.isPending}
                      onChange={(event) =>
                        prefer.mutate(event.target.value || null)
                      }
                    >
                      <option value="">No preference</option>
                      {game.sources.map((source) => (
                        <option
                          key={source.gameSourceId}
                          value={source.gameSourceId}
                        >
                          {source.sourceLabel} ({source.externalId})
                        </option>
                      ))}
                    </select>
                  </label>
                  {prefer.isError ? (
                    <p role="alert" className="sh-props__error">
                      {message(
                        prefer.error,
                        'The preference could not be saved.',
                      )}
                    </p>
                  ) : null}
                </section>
              ) : (
                <p className="sh-props__note">
                  Play starts this game from{' '}
                  {storeLabel(game) ?? 'the program you gave'}. The program
                  itself is chosen under General.
                </p>
              )}
              {emulated ? (
                <section
                  className="sh-props__sec"
                  aria-label="ROM and emulator"
                >
                  <EmulationPanel sources={game.sources} />
                </section>
              ) : null}
            </>
          ) : null}

          {tab === 'time' ? (
            game.sources.length ? (
              <PlayPanel game={game} />
            ) : (
              <details>
                <summary>
                  Local playtime · no source available to launch
                </summary>
                <PlayPanel game={game} />
              </details>
            )
          ) : null}

          {tab === 'match' ? <StoreMatchTab game={game} /> : null}

          {tab === 'advanced' ? (
            <>
              <section className="sh-props__sec" aria-labelledby="props-stores">
                <h3 id="props-stores" className="sh-props__label">
                  Stores and ids
                </h3>
                <ul className="sh-props__stores">
                  {game.sources.map((source) => (
                    <li key={source.gameSourceId}>
                      <b>{source.sourceLabel}</b>
                      <code>{source.externalId}</code>
                      <span>
                        {installState(game, source.gameSourceId)} ·{' '}
                        {source.ownership}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>

              <details className="sh-props__more">
                <summary>Refresh this game, and matching</summary>
                <MetadataPanel
                  gameId={game.id}
                  platformHint={emulation.data?.platform}
                />
              </details>

              <details className="sh-props__more">
                <summary>Extension actions</summary>
                <ExtensionActions gameId={game.id} />
              </details>

              {game.sources.length > 1 ? (
                <details className="sh-props__more">
                  <summary>Separate stores into their own game</summary>
                  <p className="sh-props__note">
                    Splitting creates a new game from the stores you tick.
                    Installations follow their store. Existing play sessions and
                    archived title conflicts stay with the original record.
                    Names you wrote are copied; automatic matching will respect
                    the split.
                  </p>
                  {game.sources.map((source) => (
                    <label
                      className="sh-props__check"
                      key={source.gameSourceId}
                    >
                      <input
                        type="checkbox"
                        checked={selected.includes(source.gameSourceId)}
                        disabled={split.isPending}
                        aria-label={`Separate ${source.sourceLabel} ${source.externalId}`}
                        onChange={() => {
                          setConfirm(false)
                          setSelected((now) =>
                            now.includes(source.gameSourceId)
                              ? now.filter((id) => id !== source.gameSourceId)
                              : [...now, source.gameSourceId],
                          )
                        }}
                      />
                      {source.sourceLabel} <code>{source.externalId}</code>
                    </label>
                  ))}
                  {confirm ? (
                    <div className="sh-props__row">
                      <span role="status">
                        Separate {selected.length}{' '}
                        {selected.length === 1 ? 'store' : 'stores'}?
                      </span>
                      <Button
                        disabled={split.isPending}
                        onClick={() => split.mutate()}
                      >
                        {split.isPending ? 'Splitting…' : 'Confirm split'}
                      </Button>
                      <Button variant="ghost" onClick={() => setConfirm(false)}>
                        Cancel split
                      </Button>
                    </div>
                  ) : (
                    <Button
                      variant="secondary"
                      disabled={
                        selected.length === 0 ||
                        selected.length >= game.sources.length
                      }
                      onClick={() => setConfirm(true)}
                    >
                      Split selected sources
                    </Button>
                  )}
                  {split.isError ? (
                    <p role="alert" className="sh-props__error">
                      {message(
                        split.error,
                        'The stores could not be separated. Refresh and try again.',
                      )}
                    </p>
                  ) : null}
                </details>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    </ModalDialog>
  )
}
