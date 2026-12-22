import { useRef, useState, type ChangeEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import logoIcon from '@/assets/brand/logo-icon.png'
import { Button } from '@/components/feedback/button'
import { ONBOARDING_KEY, uiIpc } from '@/lib/ui-ipc'
import { appIpc } from '@/lib/app-ipc'
import { MotionSoundLab } from '@/features/dev/motion-sound-lab'
import { launchPlayer } from '@/features/launch/launch-store'
import { CloudTestService } from '@/features/cloud/cloud-settings'
import { recoveryIpc } from '@/lib/ipc'
import { SettingRow, SettingsSection, Toggle } from './settings-controls'
import { useDeveloperOptions } from './ui-preferences'
import { NewVersions } from './version-settings'

function useAbout() {
  return useQuery({
    queryKey: ['app', 'about'],
    queryFn: appIpc.about,
    staleTime: Infinity,
    retry: false,
  })
}

/** Settings › System (Settings redesign): this install, the library snapshot and Developer options. */
export function SystemPage() {
  const about = useAbout()
  const [copied, setCopied] = useState(false)
  const open = useMutation({ mutationFn: appIpc.openDataFolder })
  const version = about.data
    ? `SHADOW HUB ${about.data.version}${about.data.portable ? ' · portable' : ''}`
    : about.isError
      ? 'Unknown'
      : '…'
  return (
    <>
      <SettingsSection title="This install">
        <SettingRow title="Version" description={version}>
          <Button
            variant="secondary"
            disabled={!about.data}
            onClick={() => {
              void navigator.clipboard
                ?.writeText(version)
                .then(() => setCopied(true))
                .catch(() => setCopied(false))
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </SettingRow>
        <SettingRow
          title="Data folder"
          description={
            about.data ? (
              <span className="sh-set-path-inline">
                {about.data.dataFolder}
              </span>
            ) : undefined
          }
        >
          <Button
            variant="secondary"
            disabled={!about.data}
            onClick={() => open.mutate()}
          >
            Open folder
          </Button>
        </SettingRow>
      </SettingsSection>
      {about.isError ? (
        <p className="sh-set-error" role="alert">
          This copy’s details could not be read.
        </p>
      ) : null}
      {open.isError ? (
        <p className="sh-set-error" role="alert">
          {words(open.error as unknown, 'File Explorer could not be opened.')}
        </p>
      ) : null}
      <NewVersions />
      <LibrarySnapshot />
      <DeveloperOptions />
    </>
  )
}

/** Export library… and Restore with a "What will change" preview first. */
function LibrarySnapshot() {
  const fileInput = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<{ name: string; json: string } | null>(null)
  const exportSnapshot = useMutation({
    mutationFn: recoveryIpc.exportSnapshot,
    onSuccess: downloadSnapshot,
  })
  const compare = useMutation({
    mutationFn: (json: string) => recoveryIpc.compareSnapshot(json),
  })
  const restore = useMutation({
    mutationFn: (json: string) => recoveryIpc.restoreSnapshot(json, true),
  })
  const choose = async (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0]
    event.target.value = ''
    if (!chosen) return
    compare.reset()
    restore.reset()
    const json = await chosen.text()
    setFile({ name: chosen.name, json })
    compare.mutate(json)
  }
  const changes = compare.data
  const cancel = () => {
    setFile(null)
    compare.reset()
    restore.reset()
  }
  return (
    <SettingsSection title="Library snapshot">
      <SettingRow
        title="Export library"
        description="Saves one file with your games, collections, ratings, play time and settings. Not your game files or saves."
        extra={
          exportSnapshot.isError ? (
            <p className="sh-set-error" role="alert">
              The library export could not be created.
            </p>
          ) : exportSnapshot.isSuccess ? (
            <p className="sh-set-note" role="status">
              Exported.
            </p>
          ) : undefined
        }
      >
        <Button
          variant="secondary"
          busy={exportSnapshot.isPending}
          busyLabel="Exporting…"
          onClick={() => exportSnapshot.mutate()}
        >
          Export library…
        </Button>
      </SettingRow>
      <SettingRow
        title="Restore from a snapshot"
        description={
          file ? (
            <>
              <span className="sh-set-path-inline">{file.name}</span>
              {changes ? (
                <span className="sh-set-keyline">
                  Made{' '}
                  {new Date(changes.exportedAt).toLocaleDateString([], {
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric',
                  })}{' '}
                  · {plural(changes.snapshot.games, 'game')}
                </span>
              ) : null}
            </>
          ) : (
            'Choose a snapshot file to see what would change. Nothing changes until you restore.'
          )
        }
        extra={
          compare.isPending ? (
            <p className="sh-set-note" role="status">
              Reading the snapshot…
            </p>
          ) : compare.isError ? (
            <p className="sh-set-error" role="alert">
              {words(compare.error as unknown, 'This file can’t be read.')}{' '}
              Nothing was changed.
            </p>
          ) : restore.isSuccess ? (
            <p className="sh-set-note" role="status">
              Ready. Close and reopen SHADOW HUB to finish the restore.
              {restore.data.adjustedInstallations
                ? ` ${plural(restore.data.adjustedInstallations, 'install folder')} will be found again.`
                : ''}
            </p>
          ) : changes && file ? (
            <div
              className="sh-set-form"
              role="group"
              aria-label="What will change"
            >
              <div className="sh-set-row__title">What will change</div>
              <p className="sh-set-row__desc">
                {[
                  changes.gamesAdded
                    ? `Adds ${plural(changes.gamesAdded, 'game')}`
                    : '',
                  changes.gamesRestored
                    ? `restores the details, ratings and play time of ${plural(changes.gamesRestored, 'game')}`
                    : '',
                  changes.sessionsAdded
                    ? `brings back ${plural(changes.sessionsAdded, 'play session')}`
                    : '',
                ]
                  .filter(Boolean)
                  .join(' · ')
                  .replace(/^./, (c) => c.toUpperCase()) ||
                  'Nothing in your library changes.'}
              </p>
              {changes.gamesLeaving ? (
                <p className="sh-set-row__desc sh-set-warnline">
                  {plural(changes.gamesLeaving, 'game')} in your library{' '}
                  {changes.gamesLeaving === 1 ? 'isn’t' : 'aren’t'} in this
                  snapshot and will leave the library. A scan finds installed
                  games again.
                </p>
              ) : null}
              <p className="sh-set-note">
                Nothing on this PC is deleted: game files and saves stay where
                they are, and a copy of your current library is kept first. The
                restore finishes when SHADOW HUB starts again.
              </p>
              <div className="sh-set-form__foot">
                <Button variant="ghost" onClick={cancel}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  busy={restore.isPending}
                  busyLabel="Preparing…"
                  onClick={() => restore.mutate(file.json)}
                >
                  Restore
                </Button>
              </div>
              {restore.isError ? (
                <p className="sh-set-error" role="alert">
                  The restore could not be prepared safely. Your current library
                  was kept.
                </p>
              ) : null}
            </div>
          ) : undefined
        }
      >
        <input
          ref={fileInput}
          type="file"
          accept=".json,.shsnap,application/json"
          className="sr-only"
          tabIndex={-1}
          aria-label="Library snapshot file"
          onChange={(event) => void choose(event)}
        />
        <Button variant="secondary" onClick={() => fileInput.current?.click()}>
          {file ? 'Choose another file…' : 'Choose a file…'}
        </Button>
      </SettingRow>
    </SettingsSection>
  )
}

/** Developer options: shows Extensions and Save rules under ADVANCED. */
function DeveloperOptions() {
  const navigate = useNavigate()
  const developer = useDeveloperOptions()
  const go = (page: string) =>
    void navigate({ to: '/settings', search: { page } })
  const pages: [string, string, string][] = [
    [
      'extensions',
      'Extensions',
      'Install local add-ons (.shadowext). They only get the permissions you allow.',
    ],
    [
      'save-rules',
      'Save rules',
      'Edit save definitions as JSON and manage approved folders.',
    ],
  ]
  return (
    <>
      <SettingsSection title="Developer options">
        <SettingRow
          id="developer-options"
          title="Developer options"
          description="For people making add-ons or save rules. Most players never need this."
        >
          <Toggle
            label="Developer options"
            describedBy="developer-options-desc"
            checked={developer.on}
            onChange={developer.set}
          />
        </SettingRow>
        {developer.on
          ? pages.map(([id, title, description]) => (
              <SettingRow key={id} title={title} description={description}>
                <button
                  type="button"
                  className="sh-set-link"
                  aria-label={`Open ${title}`}
                  onClick={() => go(id)}
                >
                  Open ›
                </button>
              </SettingRow>
            ))
          : null}
        {developer.on && __TEST_SERVICE__ && !__BETA__ ? (
          <CloudTestService />
        ) : null}
      </SettingsSection>
      {developer.saveError ? (
        <p className="sh-set-error" role="alert">
          Developer options could not be saved.
        </p>
      ) : null}
      <p className="sh-set-note">
        While this is on, these pages also appear under ADVANCED in the menu.
      </p>
    </>
  )
}

interface Licence {
  name: string
  version: string
  licence: string
  /** Credit: a project studied for ideas, whose code is not included. */
  kind: 'Rust' | 'JavaScript' | 'Credit'
}

/** About › Open-source licences: generated from the real dependencies (scripts/licences). */
function Licences() {
  const [open, setOpen] = useState(false)
  const [term, setTerm] = useState('')
  const list = useQuery({
    queryKey: ['app', 'licences'],
    queryFn: async () => (await import('./licences.json')).default as Licence[],
    staleTime: Infinity,
  })
  const parts = list.data?.filter((item) => item.kind !== 'Credit').length
  const query = term.trim().toLowerCase()
  const shown = (list.data ?? []).filter(
    (item) =>
      !query ||
      item.name.toLowerCase().includes(query) ||
      item.licence.toLowerCase().includes(query),
  )
  return (
    <SettingRow
      title="Open-source licences"
      description={`${parts ? `The ${parts.toLocaleString()} parts` : 'The parts'} SHADOW HUB is built with, and the licence of each. Thanks to SuccessStory (MIT) for its achievement ideas.`}
      extra={
        open ? (
          <div className="sh-set-form">
            <input
              className="sh-input"
              type="search"
              aria-label="Search licences"
              placeholder="Search by name or licence"
              value={term}
              onChange={(event) => setTerm(event.target.value)}
            />
            {list.isPending ? (
              <p className="sh-set-note" role="status">
                Loading…
              </p>
            ) : (
              <>
                <p className="sh-set-note" role="status">
                  {shown.length.toLocaleString()} of{' '}
                  {(list.data ?? []).length.toLocaleString()} packages
                </p>
                <ul className="sh-licences" aria-label="Open-source licences">
                  {shown.map((item) => (
                    <li key={`${item.kind}:${item.name}@${item.version}`}>
                      <span className="sh-licences__name">
                        {item.name}{' '}
                        <span className="sh-licences__meta">
                          {item.version} · {item.kind}
                        </span>
                      </span>
                      <span className="sh-licences__licence">
                        {item.licence}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        ) : undefined
      }
    >
      <Button variant="secondary" onClick={() => setOpen(!open)}>
        {open ? 'Hide list' : 'Show list'}
      </Button>
    </SettingRow>
  )
}

function words(error: unknown, fallback: string) {
  return typeof error === 'string' && error ? error : fallback
}

function plural(count: number, word: string) {
  return `${count.toLocaleString()} ${count === 1 ? word : `${word}s`}`
}

function downloadSnapshot(json: string) {
  const blob = new Blob([json], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `shadow-hub-library-${new Date().toISOString().slice(0, 10)}.json`
  anchor.click()
  URL.revokeObjectURL(url)
}

/** Opens the welcome again (onboarding, 5.9). */
function ShowWelcome() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const again = useMutation({
    mutationFn: () => uiIpc.setOnboarding('pending'),
    onSuccess: () => {
      queryClient.setQueryData(ONBOARDING_KEY, 'pending')
      void navigate({ to: '/welcome' })
    },
  })
  return (
    <Button
      aria-label="Show the welcome again"
      busy={again.isPending}
      busyLabel="Opening…"
      onClick={() => again.mutate()}
    >
      Show again
    </Button>
  )
}

/** About: this version, where people meet, the first-launch steps again, and the licences. */
export function AboutPage() {
  const about = useAbout()
  const [copied, setCopied] = useState(false)
  const open = useMutation({ mutationFn: appIpc.openCommunity })
  const version = about.data?.version
  const community = about.data?.community ?? []
  return (
    <>
      <div className="sh-about">
        <img className="sh-about__logo" src={logoIcon} alt="" />
        <div className="sh-about__text">
          <h2 className="sh-about__name">SHADOW HUB</h2>
          <p>
            {__BETA__ ? 'Beta · ' : ''}Version {version ?? '…'} ·{' '}
            {__BETA__
              ? 'Every local feature is on. Cloud arrives after the beta.'
              : 'Every local feature is free. Cloud is optional.'}
          </p>
          <p>Made in Morocco</p>
        </div>
        <Button
          variant="ghost"
          disabled={!version}
          onClick={() => {
            void navigator.clipboard
              ?.writeText(`SHADOW HUB ${version}`)
              .then(() => setCopied(true))
              .catch(() => setCopied(false))
          }}
        >
          {copied ? 'Copied' : 'Copy version'}
        </Button>
      </div>
      {community.length ? (
        <SettingsSection title="Community">
          {community.map((link) => (
            <SettingRow
              key={link.id}
              title={link.title}
              description={link.line}
            >
              <Button
                aria-label={`Open ${link.title}`}
                onClick={() => open.mutate(link.id)}
              >
                Open ↗
              </Button>
            </SettingRow>
          ))}
        </SettingsSection>
      ) : null}
      {open.error ? (
        <p className="sh-set-error" role="alert">
          {words(open.error, 'The page could not be opened.')}
        </p>
      ) : null}
      <SettingsSection title="This app">
        <SettingRow
          title="Welcome"
          description="The first-launch steps: find your games, theme and start-up."
        >
          <ShowWelcome />
        </SettingRow>
        <SettingRow
          title="Replay intro"
          description="The first-launch intro. Esc skips it."
        >
          <Button
            aria-label="Replay intro"
            onClick={() => launchPlayer.play('intro')}
          >
            Replay
          </Button>
        </SettingRow>
        <Licences />
      </SettingsSection>
      <p className="sh-set-note">
        SHADOW HUB is not affiliated with Valve, Epic Games, GOG, Sony or
        Nintendo. Game names and pictures belong to their owners.
      </p>
      {/* D91: the beta's Motion & sound lab; a build for other people leaves it out. */}
      {__BETA__ ? <MotionSoundLab /> : null}
    </>
  )
}
