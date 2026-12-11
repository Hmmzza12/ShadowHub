import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { EmulationPanel } from '@/features/library/emulation-panel'
import {
  defaultLaunchSettings,
  launchSettingsIpc,
  type LaunchSettings,
} from '@/lib/launch-settings-ipc'
import { libraryIpc, type LibraryItem, type LibrarySource } from '@/lib/ipc'
import { Dropdown, Field, Pane, Row, Section, Toggle } from './properties-kit'

/** A source that starts the game's own program (SHADOW HUB does it, so its launch settings apply). */
const startsItself = (source: LibrarySource | undefined) =>
  !!source && ['folder', 'manual', 'emulation'].includes(source.sourceTypeId)

function sourceName(source: LibrarySource) {
  if (source.sourceTypeId === 'folder' || source.sourceTypeId === 'manual')
    return 'The game file'
  if (source.sourceTypeId === 'emulation') return 'The emulator'
  return source.sourceLabel
}

/**
 * Launch (design 04 v2, D97): which store starts the game (or the game file itself), the words added when it
 * starts, the folder it starts from, administrator rights, and whether SHADOW HUB goes to the tray while it is
 * played. Every change is saved as it is made. The added words, the folder and administrator rights apply when
 * SHADOW HUB starts the program itself; a store that starts the game through its own launcher keeps its own way.
 */
export function LaunchTab({
  game,
  revision,
  folder,
}: {
  game: LibraryItem
  revision: number
  folder: string | null | undefined
}) {
  const client = useQueryClient()
  const stored = useQuery({
    queryKey: ['launch-settings', game.id],
    queryFn: () => launchSettingsIpc.get(game.id),
    retry: false,
  })
  const settings = stored.data ?? defaultLaunchSettings
  const save = useMutation({
    mutationFn: (next: LaunchSettings) => launchSettingsIpc.save(game.id, next),
    onMutate: (next) => {
      client.setQueryData(['launch-settings', game.id], next)
    },
    onSettled: () =>
      client.invalidateQueries({ queryKey: ['launch-settings', game.id] }),
  })
  const change = (patch: Partial<LaunchSettings>) =>
    save.mutate({ ...settings, ...patch })
  const prefer = useMutation({
    mutationFn: (id: string | null) => libraryIpc.prefer(game.id, id, revision),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['library'] })
      void client.invalidateQueries({ queryKey: ['metadata'] })
    },
  })
  const firstStore = game.sources.find((source) => !startsItself(source))
  const value =
    game.preferredSourceId ??
    (game.sources.length === 1 ? game.sources[0]!.gameSourceId : '')
  const options = [
    ...(game.sources.length > 1
      ? [{ value: '', label: 'Ask me each time' }]
      : []),
    ...game.sources.map((source) => ({
      value: source.gameSourceId,
      label: `${sourceName(source)}${
        source === firstStore && game.sources.length > 1 ? ' (recommended)' : ''
      }`,
    })),
  ]
  const chosen = game.sources.find((source) => source.gameSourceId === value)
  // With no choice made, the settings below apply when the one that starts itself is the one used.
  const itself = chosen
    ? startsItself(chosen)
    : game.sources.every((source) => startsItself(source))
  const emulated = game.sources.some(
    (source) => source.sourceTypeId === 'emulation',
  )
  const own = itself
    ? undefined
    : `${chosen?.sourceLabel ?? 'The store'} starts this game its own way.`
  return (
    <Pane title="Launch" description="How SHADOW HUB starts this game.">
      <Section label="Start">
        <Row
          title="Start with"
          hint="Through the store keeps its overlay and cloud saves working."
        >
          <Dropdown
            label="Start with"
            value={value}
            options={options}
            disabled={prefer.isPending || game.sources.length < 2}
            onChange={(id) => prefer.mutate(id || null)}
          />
        </Row>
        <Row
          title="Launch options"
          hint={own ?? 'Extra words added when the game starts.'}
        >
          <Field
            label="Launch options"
            mono
            value={settings.launchOptions}
            placeholder="-windowed"
            maxLength={1024}
            disabled={!itself}
            onCommit={(text) => change({ launchOptions: text })}
          />
        </Row>
        <Row title="Start in" hint={own ?? 'The folder the game starts from.'}>
          <Field
            label="Start in"
            mono
            value={settings.startIn ?? ''}
            placeholder={folder ?? 'The game’s own folder'}
            maxLength={1024}
            disabled={!itself}
            onCommit={(text) => change({ startIn: text || null })}
          />
        </Row>
      </Section>
      <Section label="While playing">
        <Row
          title="Run as administrator"
          hint={own ?? 'Only if the game needs it. Windows will ask each time.'}
        >
          <Toggle
            label="Run as administrator"
            on={settings.runAsAdmin}
            disabled={!itself}
            onChange={(on) => change({ runAsAdmin: on })}
          />
        </Row>
        <Row title="Close SHADOW HUB to the tray while playing">
          <Toggle
            label="Close SHADOW HUB to the tray while playing"
            on={settings.closeToTray}
            onChange={(on) => change({ closeToTray: on })}
          />
        </Row>
      </Section>
      {emulated ? (
        <Section label="ROM and emulator">
          <EmulationPanel sources={game.sources} />
        </Section>
      ) : null}
      {[save.error, prefer.error].filter(Boolean).map((error, at) => (
        <p key={at} role="alert" className="sh-pw__error">
          {typeof error === 'string'
            ? error
            : 'That could not be saved. Try again.'}
        </p>
      ))}
    </Pane>
  )
}
