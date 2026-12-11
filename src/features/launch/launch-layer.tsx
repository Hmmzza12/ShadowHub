import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import logo from '@/assets/brand/logo-icon.png'
import { BrandWord } from '@/components/brand/brand-mark'
import { useAppearance } from '@/features/appearance/appearance-context'
import {
  getMotionConditions,
  setMotionConditions,
} from '@/features/motion/motion'
import {
  playLaunchSound,
  stopLaunchSound,
  type LaunchSoundId,
} from '@/features/sound/engine'
import { useUiPreferencesQuery } from '@/features/settings/ui-preferences'
import { launchIpc } from '@/lib/launch-ipc'
import { HexFold } from './hex-fold'
import { Intro } from './intro'
import { deferred, useLaunchCovers } from './launch-kit'
import { useLaunchPrefs } from './launch-prefs'
import { Stage } from './launch-parts'
import {
  decideLaunch,
  introGate,
  launchExpected,
  launchPlayer,
  rememberLaunch,
  takeInput,
  useLaunchRequest,
  type LaunchKind,
} from './launch-store'
import { StarWarp } from './star-warp'
import './launch.css'

/** Reduced motion: the logo and the name, fading in and out; nothing moves. */
function PlainLogo() {
  return (
    <div className="sh-launch__plain">
      <img src={logo} alt="" width={96} height={96} />
      <BrandWord />
    </div>
  )
}

/**
 * D104: what plays when SHADOW HUB starts. The first launch of an install plays the intro (before the welcome);
 * every later one plays the chosen launch animation (Hex Fold → Star Bloom, Star Warp or none). Any key, click or
 * controller button skips a launch animation. Reduce motion gets the plain logo, performance mode a lighter
 * animation. The lab and Settings can ask for any of them again.
 */
export function LaunchLayer() {
  const prefs = useLaunchPrefs()
  const context = useQuery({
    queryKey: ['launch', 'context'],
    queryFn: launchIpc.context,
    retry: false,
    staleTime: Infinity,
  })
  const ui = useUiPreferencesQuery()
  const request = useLaunchRequest()
  const { covers, settled } = useLaunchCovers()
  const [finished, setFinished] = useState(false)
  // The launch sound follows its setting and the kind of start; the interface sound rules are the engine's.
  const quiet = context.data?.quiet ?? true
  const withSound = prefs.data?.sound === true && !quiet
  const sound = (id: LaunchSoundId) => {
    if (withSound || request) playLaunchSound(id)
  }
  // "Ready" for Home: the library's first page is here.
  const [ready] = useState(deferred)
  useEffect(() => {
    if (settled) ready.resolve()
  }, [settled, ready])
  const startup = useMemo(
    // Nothing starts before the interface settings are in (Sound off must be heard as off from the first note).
    () =>
      prefs.data && context.data && ui.data ? decideLaunch(prefs.data) : null,
    [prefs.data, context.data, ui.data],
  )

  const shown: LaunchKind | null =
    request?.kind ??
    (finished || startup === 'none' || startup === null ? null : startup)
  const key = request?.run ?? 0
  // Reduce motion and performance mode come from the settings themselves: the motion helper learns them a moment
  // later (in the provider's effects), after this has rendered.
  const { appearance } = useAppearance()
  const full = request?.full === true
  const reduced =
    !full &&
    (appearance.reduceMotion ||
      (ui.data?.motionIgnoreSystem === false &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches))
  const perf = !full && (ui.data?.performanceMode ?? false)
  // The lab's demos run at full motion: the motion helper's own conditions are lifted while one plays.
  useEffect(() => {
    if (!full) return
    const saved = getMotionConditions()
    setMotionConditions({
      reduceMotion: false,
      performanceMode: false,
      ignoreSystem: true,
    })
    return () =>
      setMotionConditions({
        reduceMotion: saved.reduceMotion,
        performanceMode: saved.performanceMode,
        ignoreSystem: saved.ignoreSystem,
      })
  }, [full, request?.run])
  // The first launch's intro owns the screen: the welcome behind it starts only when the intro is over.
  useEffect(() => {
    if (startup !== null)
      introGate.set(startup === 'intro' && !finished ? 'intro' : 'none')
  }, [startup, finished])
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (introGate.get() === 'unknown') introGate.set('none')
    }, 3500)
    return () => window.clearTimeout(timer)
  }, [])
  const finish = () => {
    stopLaunchSound()
    if (request) launchPlayer.close()
    else setFinished(true)
  }
  // Any key, click or controller button ends a launch animation (the intro has its own Skip); the screen behind never
  // sees it. And whatever happens, an animation that has not ended by itself is ended after a few seconds, so
  // the app is never left covered (a window whose frames are paused, a module that did not load).
  const splash = (shown === 'hexfold' || shown === 'warp') && settled
  useEffect(() => {
    if (!splash) return
    takeInput(() => finish())
    const cap = window.setTimeout(() => finish(), reduced ? 2000 : 5500)
    return () => {
      takeInput(null)
      window.clearTimeout(cap)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- finish reads current state
  }, [splash, request?.run])
  useEffect(() => {
    if (prefs.data) rememberLaunch(prefs.data)
  }, [prefs.data])
  // While the decision is pending a plain cover stops Home from showing for a moment first (never for long).
  const [coverGone, setCoverGone] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setCoverGone(true), 1500)
    return () => window.clearTimeout(timer)
  }, [])

  if (!shown)
    return startup === null && !coverGone && launchExpected() ? (
      <div className="sh-launch sh-launch--cover" aria-hidden="true" />
    ) : null
  // The covers are loaded and decoded first (a moment at most), so no tile starts empty.
  if (!settled && !(reduced && shown !== 'intro'))
    return <div className="sh-launch sh-launch--cover" aria-hidden="true" />
  if (shown === 'intro')
    return (
      <div
        className="sh-launch"
        role="dialog"
        aria-label="Welcome to SHADOW HUB"
      >
        <Intro
          key={key}
          covers={covers}
          still={reduced}
          short={perf}
          sound={sound}
          stopSound={stopLaunchSound}
          onStart={() => {
            if (!request) void launchIpc.introSeen()
          }}
          onDone={finish}
        />
      </div>
    )
  if (reduced)
    return (
      <div
        className="sh-launch sh-launch--plain"
        aria-hidden="true"
        onAnimationEnd={finish}
      >
        <PlainLogo />
      </div>
    )
  const Splash = shown === 'warp' ? StarWarp : HexFold
  return (
    <div className="sh-launch" aria-hidden="true">
      <Stage>
        <Splash
          key={key}
          covers={covers}
          perf={perf}
          ready={ready.promise}
          sound={sound}
          onDone={finish}
        />
      </Stage>
    </div>
  )
}
