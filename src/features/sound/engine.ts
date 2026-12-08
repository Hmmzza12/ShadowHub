import { SOUNDS, type Hints, type SoundId, type Voice } from './sounds'

/**
 * D67: the sound engine. It plays the sounds of sounds.ts and keeps the rules of Settings › Sound:
 * On or Off, Volume (default 60%), Where (Shadow Mode only by default, or Everywhere). It is muted
 * while a game runs and while the app is in the background. Ticks (moving between games and focus)
 * are throttled to one per 60 ms and play quieter when they repeat inside 140 ms. The audio context
 * only exists after the first input (the Windows and WebView rule), is suspended as soon as the last
 * sound has ended, and no timer is ever running: nothing here uses setTimeout, setInterval or a frame
 * loop, so an idle app has no audio work at all.
 */

export interface SoundSettings {
  enabled: boolean
  /** 0 to 100. */
  volume: number
  where: 'tv' | 'everywhere'
}

export interface SoundSituation {
  /** Shadow Mode is the screen on show. */
  shadowMode: boolean
  gameRunning: boolean
}

export interface SoundGate {
  armed: boolean
  background: boolean
}

/** Ticks of moving along a row, between rows and of focus share one throttle. */
const TICKS = new Set<SoundId>(['move', 'row', 'focus'])
const THROTTLE_MS = 60
const QUIET_MS = 140
/** The board's master level: the volume setting is a fraction of this. */
const MASTER = 0.6

let settings: SoundSettings = { enabled: true, volume: 60, where: 'tv' }
let situation: SoundSituation = { shadowMode: false, gameRunning: false }
let armed = false
let context: AudioContext | null = null
let master: GainNode | null = null
let active = 0
let lastTick = -Infinity

export function setSoundSettings(next: SoundSettings) {
  settings = next
  if (master) master.gain.value = (settings.volume / 100) * MASTER
}

export function setSoundSituation(next: SoundSituation) {
  situation = next
  // A game started: whatever is still playing (the launch build-up lasts longer than the splash) stops.
  if (next.gameRunning) silenceNow()
}

/** Closes the audio context: every sound that is still playing or scheduled ends at once. */
export function silenceNow() {
  const old = context
  context = null
  master = null
  active = 0
  if (old && old.state !== 'closed') void old.close()
}

/** Whether a sound may be heard now: the one place that holds every rule. */
export function soundAllowed(
  s: SoundSettings,
  where: SoundSituation,
  gate: SoundGate,
  sample = false,
) {
  if (!gate.armed || gate.background) return false
  if (!s.enabled || s.volume <= 0) return false
  if (where.gameRunning) return false
  if (!sample && s.where === 'tv' && !where.shadowMode) return false
  return true
}

function inBackground() {
  return (
    typeof document !== 'undefined' &&
    (document.visibilityState === 'hidden' || !document.hasFocus())
  )
}

/**
 * Starts listening for the first input. Nothing is created before it: the first key, press or pad
 * button unlocks the engine, once.
 */
export function armSound() {
  if (typeof window === 'undefined') return () => {}
  const events = ['keydown', 'pointerdown', 'shadow-controller-activity']
  const unlock = () => {
    armed = true
    for (const name of events) window.removeEventListener(name, unlock, true)
  }
  // Leaving the app (another window in front, minimized) silences what is playing, too.
  const leave = () => {
    if (inBackground()) silenceNow()
  }
  if (!armed)
    for (const name of events) window.addEventListener(name, unlock, true)
  window.addEventListener('blur', leave)
  document.addEventListener('visibilitychange', leave)
  return () => {
    for (const name of events) window.removeEventListener(name, unlock, true)
    window.removeEventListener('blur', leave)
    document.removeEventListener('visibilitychange', leave)
  }
}

function ensure(): { ctx: AudioContext; out: GainNode } | null {
  if (!context) {
    const Audio =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext
    if (!Audio) return null
    context = new Audio()
    master = context.createGain()
    master.gain.value = (settings.volume / 100) * MASTER
    master.connect(context.destination)
  }
  return { ctx: context, out: master! }
}

export interface PlayOptions {
  /** Position along a row (the move sound's pitch follows it). */
  position?: number
  /** Settings' "Play a sample": plays whatever "Where" says, but still never during a game. */
  sample?: boolean
}

export function playSound(id: SoundId, options: PlayOptions = {}) {
  const allowed = soundAllowed(
    settings,
    situation,
    { armed, background: inBackground() },
    options.sample === true,
  )
  if (!allowed) return false
  const hints: Hints = { position: options.position ?? 0, quiet: false }
  if (TICKS.has(id)) {
    const now = performance.now()
    if (now - lastTick < THROTTLE_MS) return false
    hints.quiet = now - lastTick < QUIET_MS
    lastTick = now
  }
  const audio = ensure()
  if (!audio) return false
  const voice: Voice = {
    ctx: audio.ctx,
    master: audio.out,
    started: () => {
      active += 1
    },
    ended: () => {
      active -= 1
      // Nothing left playing: the audio thread is put to sleep until the next sound.
      if (active <= 0 && context && context.state === 'running') {
        active = 0
        void context.suspend()
      }
    },
  }
  const make = () => SOUNDS[id].make(voice, hints)
  if (audio.ctx.state === 'running') make()
  else void audio.ctx.resume().then(make)
  return true
}

/** For tests: start again as a fresh window, nothing created and nothing unlocked. */
export function resetSoundEngine() {
  armed = false
  context = null
  master = null
  active = 0
  lastTick = -Infinity
  settings = { enabled: true, volume: 60, where: 'tv' }
  situation = { shadowMode: false, gameRunning: false }
}

/** For tests: unlock without waiting for an input. */
export function unlockSoundForTests() {
  armed = true
}
