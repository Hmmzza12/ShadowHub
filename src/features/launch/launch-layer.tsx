import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import logo from '@/assets/brand/logo-icon.png'
import { BrandWord } from '@/components/brand/brand-mark'
import { ACTIVITY_EVENT, ACTION_EVENT } from '@/features/controller/input'
import { getMotionConditions, motionAllowed } from '@/features/motion/motion'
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
  launchPlayer,
  useLaunchRequest,
  type LaunchKind,
} from './launch-store'
import { StarWarp } from './star-warp'
import './launch.css'

/** Reduced motion: the logo and the name, fading in and out; nothing moves. */
function PlainLogo({ onDone }: { onDone: () => void }) {
  return (
    <div className="sh-launch__plain" onAnimationEnd={onDone}>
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
  const { covers, loaded } = useLaunchCovers()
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
    if (loaded) ready.resolve()
  }, [loaded, ready])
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
  const reduced = !motionAllowed(false, true)
  const perf = getMotionConditions().performanceMode
  const finish = () => {
    stopLaunchSound()
    if (request) launchPlayer.close()
    else setFinished(true)
  }
  // Any key, click or controller button ends a launch animation (the intro has its own Skip).
  useEffect(() => {
    if (shown !== 'hexfold' && shown !== 'warp') return
    const skip = () => finish()
    const names = ['keydown', 'pointerdown', ACTIVITY_EVENT, ACTION_EVENT]
    for (const name of names) window.addEventListener(name, skip, true)
    return () => {
      for (const name of names) window.removeEventListener(name, skip, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- finish reads current state
  }, [shown])

  if (!shown) return null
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
      <div className="sh-launch sh-launch--plain" aria-hidden="true">
        <PlainLogo onDone={finish} />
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
