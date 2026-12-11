import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { Button } from '@/components/feedback/button'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import logo from '@/assets/brand/logo-icon.png'
import {
  orderedThemes,
  useAppearance,
} from '@/features/appearance/appearance-context'
import { AccountSettings } from '@/features/cloud/account-settings'
import { requestCouchMode } from '@/features/couch/navigation'
import { ACTION_EVENT, type Action } from '@/features/controller/input'
import { finishMotion } from '@/features/motion/motion'
import { logoReveal } from '@/features/motion/moments'
import { replaceWithReveal, revealFound } from '@/features/motion/pack-1'
import { showLibraryWall } from './library-wall-store'
import { MotionQuestion } from './motion-question'
import { BrandWord } from '@/components/brand/brand-mark'
import { ThemeCard } from '@/features/settings/appearance-page'
import {
  LaterUpdate,
  SettingRow,
  Toggle,
} from '@/features/settings/settings-controls'
import { appearanceIpc } from '@/lib/appearance-ipc'
import { couchIpc, defaultCouchSettings } from '@/lib/couch-ipc'
import { libraryIpc, sourceIpc, type SourceDescriptor } from '@/lib/ipc'
import { manualIpc } from '@/lib/manual-ipc'
import { saveIpc } from '@/lib/save-ipc'
import { ONBOARDING_KEY, uiIpc } from '@/lib/ui-ipc'
import { cn } from '@/lib/utils'
import { ControllerQuestion } from './controller-question'
import { useProfile } from '@/features/profile/use-profile'
import './welcome.css'
import { useIntroGate } from '@/features/launch/launch-store'

export type WelcomeStep = 'welcome' | 'find' | 'scan' | 'yours' | 'ready'
/** Stores and folders: everything that scans a library except manual and emulation. */
const NOT_STORES = new Set(['manual', 'emulation'])

/** The welcome (Batch G1–G5, G10): one layout in every theme; no step needs an account. */
export function WelcomePage() {
  // The intro of the first launch has the screen to itself: the welcome starts when it is over.
  const gate = useIntroGate()
  return gate === 'none' ? <WelcomeFlow /> : null
}

function WelcomeFlow() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const search = useSearch({ strict: false }) as { step?: WelcomeStep }
  const step = search.step ?? 'welcome'
  const go = (next: WelcomeStep) =>
    void navigate({ to: '/welcome', search: { step: next } })
  const [signIn, setSignIn] = useState(false)
  const [chosen, setChosen] = useState<string[] | null>(null)
  // G4b: asked once, when "Make it yours" opens or at the first pad press.
  const [asked, setAsked] = useState(false)
  const [question, setQuestion] = useState(false)
  const couch = useQuery({
    queryKey: ['couch-settings'],
    queryFn: couchIpc.state,
    staleTime: Infinity,
  })
  const tvAtStart = couch.data?.preferences.startupFullscreen ?? false

  if (step === 'yours' && !asked) {
    setAsked(true)
    setQuestion(true)
  }
  useEffect(() => {
    const pad = (event: Event) => {
      if (asked || step === 'welcome') return
      const action = (event as CustomEvent<Action>).detail
      if (action === 'menu') return
      setAsked(true)
      setQuestion(true)
    }
    window.addEventListener(ACTION_EVENT, pad)
    return () => window.removeEventListener(ACTION_EVENT, pad)
  }, [asked, step])

  const saveCouch = useMutation({
    mutationFn: (startupFullscreen: boolean) =>
      couchIpc.save({
        ...(couch.data?.preferences ?? defaultCouchSettings),
        startupFullscreen,
      }),
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: ['couch-settings'] }),
  })
  const finish = useMutation({
    mutationFn: () => uiIpc.setOnboarding('done'),
    onSettled: async () => {
      queryClient.setQueryData(ONBOARDING_KEY, 'done')
      // D66 (30): the covers found form a wall that the library opens behind and zooms into.
      await showLibraryWall(
        (queryClient.getQueryData(['library', 'counts']) as { all?: number })
          ?.all ?? 0,
      )
      await navigate({ to: '/library' })
      // "Yes, open in TV mode" (G4b): TV mode opens once the welcome is done.
      if (tvAtStart) requestCouchMode(true)
    },
  })

  return (
    <div className="sh-wel">
      {step === 'welcome' ? (
        <Welcome onStart={() => go('find')} onSignIn={() => setSignIn(true)} />
      ) : step === 'find' ? (
        <FindGames
          chosen={chosen}
          onChoose={setChosen}
          onBack={() => go('welcome')}
          onScan={() => go('scan')}
        />
      ) : step === 'scan' ? (
        <Scanning chosen={chosen ?? []} onContinue={() => go('yours')} />
      ) : step === 'yours' ? (
        <MakeItYours
          tvAtStart={tvAtStart}
          onTvAtStart={(on) => saveCouch.mutate(on)}
          onBack={() => go('find')}
          onContinue={() => go('ready')}
        />
      ) : (
        <Ready
          busy={finish.isPending}
          onOpen={() => finish.mutate()}
          onCloud={() => {
            finish.mutate(undefined, {
              onSettled: () =>
                void navigate({ to: '/settings', search: { page: 'plans' } }),
            })
          }}
        />
      )}
      {question ? (
        <ControllerQuestion
          onYes={() => {
            setQuestion(false)
            saveCouch.mutate(true)
          }}
          onNotNow={() => setQuestion(false)}
        />
      ) : null}
      {signIn ? (
        <ModalDialog
          open
          title="Sign in to SHADOW HUB"
          description="For Cloud: saves and settings on every PC. Your library works without an account."
          onCancel={() => setSignIn(false)}
          layout="wide"
          actions={
            <Button
              variant="ghost"
              data-safe-choice
              onClick={() => setSignIn(false)}
            >
              Close
            </Button>
          }
        >
          <AccountSettings />
        </ModalDialog>
      ) : null}
    </div>
  )
}

function Steps({ at }: { at: number }) {
  return (
    <div className="sh-wel__steps">
      <span className="sh-wel__count">STEP {at} OF 4</span>
      <span className="sh-wel__dots" aria-hidden="true">
        {[1, 2, 3, 4].map((n) => (
          <i key={n} className={cn(n <= at && 'sh-wel__dot--on')} />
        ))}
      </span>
    </div>
  )
}

/** G1 / G10: the logo moment and one clear start. */
function Welcome({
  onStart,
  onSignIn,
}: {
  onStart: () => void
  onSignIn: () => void
}) {
  const mark = useRef<HTMLImageElement>(null)
  const glow = useRef<HTMLSpanElement>(null)
  const word = useRef<HTMLSpanElement>(null)
  // The name the person gave their profile, if they did (it is only ever on this PC).
  const name = useProfile().data?.name
  // The first-launch logo (board 36) plays once, on the very first launch; any key skips it.
  useEffect(() => {
    const icon = mark.current
    if (!icon) return
    let seen = false
    try {
      seen = window.localStorage.getItem('sh-logo-played') === '1'
      window.localStorage.setItem('sh-logo-played', '1')
    } catch {
      // Storage may be unavailable; the logo then simply plays.
    }
    if (seen) return
    void logoReveal({ icon, glow: glow.current, word: word.current })
    const skip = () => finishMotion()
    window.addEventListener('keydown', skip, { once: true })
    return () => window.removeEventListener('keydown', skip)
  }, [])
  return (
    <section className="sh-wel__center" aria-labelledby="welcome-title">
      <span className="sh-wel__logo-wrap">
        <span ref={glow} className="sh-wel__glow" aria-hidden="true" />
        <img
          ref={mark}
          src={logo}
          alt=""
          className="sh-wel__logo"
          width={88}
          height={88}
        />
      </span>
      <span ref={word} className="sh-wel__word">
        <BrandWord />
      </span>
      <h1 id="welcome-title" className="sh-wel__title">
        {name ? `Welcome back, ${name}` : 'Welcome to SHADOW HUB'}
      </h1>
      <p className="sh-wel__lead">
        All your games from every store, in one place. Everything stays on this
        PC. No account needed.
      </p>
      <Button
        variant="primary"
        className="sh-wel__go"
        autoFocus
        onClick={onStart}
      >
        Get started
      </Button>
      {__BETA__ ? null : (
        <button type="button" className="sh-set-link" onClick={onSignIn}>
          I have an account · Sign in
        </button>
      )}
    </section>
  )
}

/** G2: stores found on this PC are ticked; missing ones say why. */
function FindGames({
  chosen,
  onChoose,
  onBack,
  onScan,
}: {
  chosen: string[] | null
  onChoose: (ids: string[]) => void
  onBack: () => void
  onScan: () => void
}) {
  const queryClient = useQueryClient()
  const descriptors = useQuery({
    queryKey: ['sources', 'descriptors'],
    queryFn: sourceIpc.descriptors,
    retry: false,
  })
  const stores = useMemo(
    () =>
      (descriptors.data ?? []).filter(
        (s) => s.libraryScan && !NOT_STORES.has(s.sourceTypeId),
      ),
    [descriptors.data],
  )
  const folder = stores.find((s) => s.sourceTypeId === 'folder')
  const listed = stores.filter((s) => s !== folder)
  const folderPaths = useQuery({
    queryKey: ['sources', 'paths', folder?.sourceInstanceId],
    queryFn: () => sourceIpc.paths(folder!.sourceInstanceId),
    enabled: !!folder,
    retry: false,
  })
  // Degraded still scans this PC's own libraries (Steam without a Web API key, for example).
  const found = (s: SourceDescriptor) =>
    s.availability === 'available' || s.availability === 'degraded'
  const ticked = chosen ?? [
    ...listed.filter(found).map((s) => s.sourceInstanceId),
    ...(folder && folderPaths.data?.length ? [folder.sourceInstanceId] : []),
  ]
  const [error, setError] = useState<string | null>(null)
  const addFolder = useMutation({
    mutationFn: async () => {
      if (!folder) throw 'Game folders are not available.'
      const picked = await manualIpc
        .pickFolder('Choose a folder with games')
        .catch(() => null)
      if (!picked) return null
      const list = folderPaths.data ?? []
      if (list.some((p) => p.toLowerCase() === picked.toLowerCase()))
        return picked
      await sourceIpc.savePaths(folder.sourceInstanceId, [...list, picked])
      return picked
    },
    onSuccess: (picked) => {
      if (!picked || !folder) return
      setError(null)
      void queryClient.invalidateQueries({ queryKey: ['sources', 'paths'] })
      if (!ticked.includes(folder.sourceInstanceId))
        onChoose([...ticked, folder.sourceInstanceId])
    },
    onError: (cause) =>
      setError(
        typeof cause === 'string' ? cause : 'The folder could not be added.',
      ),
  })
  const toggle = (id: string) =>
    onChoose(
      ticked.includes(id) ? ticked.filter((t) => t !== id) : [...ticked, id],
    )
  const count = ticked.length
  return (
    <section className="sh-wel__page" aria-labelledby="find-title">
      {/* Studio draws the mark above the step (ST13); the other themes do not show it. */}
      <img className="sh-wel__mark" src={logo} alt="" />
      <Steps at={1} />
      <h1 id="find-title" className="sh-wel__h">
        Find your games
      </h1>
      <p className="sh-wel__lead sh-wel__lead--left">
        SHADOW HUB reads what your stores already know. Nothing is installed,
        moved or uploaded.
      </p>
      {descriptors.isError ? (
        <p className="sh-set-error" role="alert">
          The stores on this PC could not be read. You can add them later in
          Settings › Library &amp; sources.
        </p>
      ) : null}
      <ul className="sh-wel__grp" aria-label="Stores">
        {listed.map((store) => {
          const on = ticked.includes(store.sourceInstanceId)
          const usable = found(store)
          return (
            <li key={store.sourceInstanceId}>
              <label
                className={cn('sh-wel__store', !usable && 'sh-wel__store--off')}
              >
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={on && usable}
                  disabled={!usable}
                  onChange={() => toggle(store.sourceInstanceId)}
                />
                <span
                  className={cn(
                    'sh-wel__chk',
                    on && usable && 'sh-wel__chk--on',
                  )}
                  aria-hidden="true"
                >
                  {on && usable ? '✓' : ''}
                </span>
                <span className="sh-wel__store-text">
                  <span className="sh-wel__store-t">{store.displayName}</span>
                  <span className="sh-wel__store-d">
                    {usable
                      ? 'Found on this PC'
                      : store.availability === 'requiresConfiguration'
                        ? 'Needs setting up in Settings › Library & sources'
                        : 'Not found on this PC'}
                  </span>
                </span>
              </label>
            </li>
          )
        })}
        {folder && folderPaths.data?.length ? (
          <li>
            <label className="sh-wel__store">
              <input
                type="checkbox"
                className="sr-only"
                checked={ticked.includes(folder.sourceInstanceId)}
                onChange={() => toggle(folder.sourceInstanceId)}
              />
              <span
                className={cn(
                  'sh-wel__chk',
                  ticked.includes(folder.sourceInstanceId) && 'sh-wel__chk--on',
                )}
                aria-hidden="true"
              >
                {ticked.includes(folder.sourceInstanceId) ? '✓' : ''}
              </span>
              <span className="sh-wel__store-text">
                <span className="sh-wel__store-t">Game folders</span>
                <span className="sh-wel__store-d sh-wel__path">
                  {folderPaths.data.join(' · ')}
                </span>
              </span>
            </label>
          </li>
        ) : null}
      </ul>
      {error ? (
        <p className="sh-set-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="sh-wel__foot">
        {folder ? (
          <Button
            variant="ghost"
            busy={addFolder.isPending}
            busyLabel="Choosing…"
            onClick={() => addFolder.mutate()}
          >
            + Add a game folder
          </Button>
        ) : (
          <span />
        )}
        <span className="sh-set-buttons">
          <Button variant="ghost" onClick={onBack}>
            Back
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              onChoose(ticked)
              onScan()
            }}
          >
            {count === 0
              ? 'Continue'
              : `Scan ${count} ${count === 1 ? 'store' : 'stores'}`}
          </Button>
        </span>
      </div>
    </section>
  )
}

/** G3: each store on its own line; Continue is there from the start. */
function Scanning({
  chosen,
  onContinue,
}: {
  chosen: string[]
  onContinue: () => void
}) {
  const started = useRef(false)
  const [runs, setRuns] = useState<Record<string, string>>({})
  useEffect(() => {
    if (started.current) return
    started.current = true
    void (async () => {
      for (const id of chosen) {
        try {
          const status = await sourceIpc.start(id)
          setRuns((current) => ({ ...current, [id]: status.runId }))
        } catch {
          setRuns((current) => ({ ...current, [id]: 'failed' }))
        }
      }
    })()
  }, [chosen])
  const descriptors = useQuery({
    queryKey: ['sources', 'descriptors'],
    queryFn: sourceIpc.descriptors,
    retry: false,
  })
  const statuses = useQuery({
    queryKey: ['sources', 'statuses'],
    queryFn: sourceIpc.statuses,
    refetchInterval: 1000,
    retry: false,
  })
  const name = (id: string) =>
    descriptors.data?.find((d) => d.sourceInstanceId === id)?.displayName ?? id
  const lines = chosen.map((id) => {
    const status = (statuses.data ?? []).find((s) => s.runId === runs[id])
    const n = status?.committedObservations ?? 0
    const games = `${n} ${n === 1 ? 'game' : 'games'}`
    const text =
      runs[id] === 'failed'
        ? 'Could not start; try again in Settings'
        : !status || status.state === 'queued'
          ? 'Waiting'
          : status.state === 'running'
            ? `Scanning… ${n} so far`
            : status.state === 'failed' || status.state === 'interrupted'
              ? 'Could not finish; try again in Settings'
              : games
    return { id, text, n, busy: status?.state === 'running' }
  })
  const total = lines.reduce((sum, line) => sum + line.n, 0)
  // D66 (6): the stores being scanned drop in one after another, once.
  const list = useRef<HTMLUListElement>(null)
  const revealed = useRef(false)
  useEffect(() => {
    if (revealed.current || !list.current) return
    revealed.current = true
    revealFound(list.current.querySelectorAll<HTMLElement>('li'), () => {})
  }, [chosen.length])
  return (
    <section className="sh-wel__page" aria-labelledby="scan-title">
      <Steps at={2} />
      <h1 id="scan-title" className="sh-wel__h">
        Finding your games
      </h1>
      <p className="sh-wel__lead sh-wel__lead--left" role="status">
        {total} found so far. You can start using your library now; the rest
        arrives as it’s found.
      </p>
      {lines.length ? (
        <ul className="sh-wel__grp" aria-label="Scans" ref={list}>
          {lines.map((line) => (
            <li key={line.id} className="sh-wel__scan">
              <span className="sh-wel__store-t">{name(line.id)}</span>
              <span
                className={cn('sh-wel__store-d', line.busy && 'sh-wel__busy')}
              >
                {line.text}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="sh-set-note">
          Nothing to scan yet. Add stores or game folders later in Settings ›
          Library &amp; sources.
        </p>
      )}
      <div className="sh-wel__foot sh-wel__foot--end">
        <Button variant="primary" onClick={onContinue}>
          Continue
        </Button>
      </div>
    </section>
  )
}

/** G4: theme, TV mode, start-up and backups; all optional and changeable later. */
function MakeItYours({
  tvAtStart,
  onTvAtStart,
  onBack,
  onContinue,
}: {
  tvAtStart: boolean
  onTvAtStart: (on: boolean) => void
  onBack: () => void
  onContinue: () => void
}) {
  const queryClient = useQueryClient()
  const { appearance, replace } = useAppearance()
  const theme = useMutation({
    mutationFn: (themeId: string) =>
      appearanceIpc.update({
        themeId,
        libraryLayout: appearance.libraryLayout,
        tileSize: appearance.tileSize,
        reduceMotion: appearance.reduceMotion,
      }),
    onSuccess: (next) => replaceWithReveal(replace, next),
  })
  const saves = useQuery({
    queryKey: ['saves', null],
    queryFn: () => saveIpc.view(null),
    retry: false,
  })
  const backup = useMutation({
    mutationFn: (autoBackup: boolean) =>
      saveIpc.settings({ ...saves.data!.settings, autoBackup }),
    onSettled: () =>
      void queryClient.invalidateQueries({ queryKey: ['saves'] }),
  })
  return (
    <section className="sh-wel__page" aria-labelledby="yours-title">
      <Steps at={3} />
      <h1 id="yours-title" className="sh-wel__h">
        Make it yours
      </h1>
      <p className="sh-wel__lead sh-wel__lead--left">
        You can change all of this later in Settings.
      </p>
      <div className="sh-set-themes" role="radiogroup" aria-label="Theme">
        {orderedThemes(appearance.themes).map((t) => (
          <ThemeCard
            key={t.id}
            theme={t}
            selected={t.id === appearance.resolvedThemeId}
            disabled={theme.isPending}
            onSelect={() => theme.mutate(t.id)}
          />
        ))}
      </div>
      <div className="sh-set-grp sh-wel__rows">
        <MotionQuestion />
        <SettingRow
          id="welcome-tv"
          title="Start in Shadow Mode"
          description="Great if this PC is connected to a TV."
        >
          <Toggle
            label="Start in Shadow Mode"
            describedBy="welcome-tv-desc"
            checked={tvAtStart}
            onChange={onTvAtStart}
          />
        </SettingRow>
        <SettingRow
          title="Start with Windows"
          description="Opens quietly in the notification area."
        >
          <LaterUpdate />
        </SettingRow>
        <SettingRow
          id="welcome-backup"
          title="Back up saves after playing"
          description="A copy on this PC each time a game closes. Free."
        >
          <Toggle
            label="Back up saves after playing"
            describedBy="welcome-backup-desc"
            checked={saves.data?.settings.autoBackup ?? true}
            disabled={!saves.data || backup.isPending}
            onChange={(on) => backup.mutate(on)}
          />
        </SettingRow>
      </div>
      <div className="sh-wel__foot sh-wel__foot--end">
        <span className="sh-set-buttons">
          <Button variant="ghost" onClick={onBack}>
            Back
          </Button>
          <Button variant="primary" onClick={onContinue}>
            Continue
          </Button>
        </span>
      </div>
    </section>
  )
}

/** G5: the library count and one gentle, optional Cloud card (shown once). */
function Ready({
  busy,
  onOpen,
  onCloud,
}: {
  busy: boolean
  onOpen: () => void
  onCloud: () => void
}) {
  const counts = useQuery({
    queryKey: ['library', 'counts'],
    queryFn: libraryIpc.counts,
    refetchInterval: 2000,
    retry: false,
  })
  const games = counts.data?.all ?? 0
  const stores = (counts.data?.sources ?? []).filter((s) => s.count > 0).length
  return (
    <section className="sh-wel__center" aria-labelledby="ready-title">
      <Steps at={4} />
      <h1 id="ready-title" className="sh-wel__title">
        Your library is ready
      </h1>
      <p className="sh-wel__lead" role="status">
        {games === 0
          ? 'No games yet. Add a store or a game folder any time in Settings › Library & sources.'
          : `${games} ${games === 1 ? 'game' : 'games'} from ${stores} ${stores === 1 ? 'store' : 'stores'}. Covers fill in shortly.`}
      </p>
      <Button
        variant="primary"
        className="sh-wel__go"
        busy={busy}
        busyLabel="Opening…"
        onClick={onOpen}
      >
        Open my library
      </Button>
      {__BETA__ ? null : (
        <div className="sh-wel__cloud">
          <span className="sh-wel__cloud-t">Play on more than one PC?</span>
          <span className="sh-wel__cloud-d">
            Cloud keeps your saves and settings on every PC, encrypted.
            Optional.
          </span>
          <button type="button" className="sh-set-link" onClick={onCloud}>
            Learn about Cloud
          </button>
        </div>
      )}
    </section>
  )
}
