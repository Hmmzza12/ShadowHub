import { Howl, Howler } from 'howler'
import spriteMp3 from '@/assets/sounds/sprite.mp3?url'
import { SOUNDS, SPRITE, type SoundId } from './sounds'

/**
 * D67, D88: the sound engine. It plays the sounds of sounds.ts with Howler.js, from one small audio file, and
 * keeps the rules of Settings › Sound: On or Off, Volume (default 60%), Where (Shadow Mode only by default, or
 * Everywhere). It is muted while a game runs and while the app is in the background. Ticks (moving between
 * games and focus) are throttled to one per 60 ms and play quieter when they repeat inside 140 ms. Nothing
 * exists before the first input (the Windows and WebView rule): the first key, press or pad button arms the
 * engine, and only then is the sound file read. Howler suspends the audio thread when nothing has sounded for
 * a while, and nothing here uses setTimeout, setInterval or a frame loop, so an idle app has no audio work.
 *
 * The file is read from the page itself (as a data address, no request), so the app's Content Security Policy
 * needs no opening for it.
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
/** A tick that repeats inside QUIET_MS is played at this fraction of its volume. */
const QUIET_VOLUME = 0.55

let settings: SoundSettings = { enabled: true, volume: 60, where: 'tv' }
let situation: SoundSituation = { shadowMode: false, gameRunning: false }
let armed = false
let pack: Howl | null = null
let opening: Promise<Howl | null> | null = null
let lastTick = -Infinity
/** Counts the times everything was stopped: a sound that was still waiting for the file is then dropped. */
let silences = 0

/** The pitch of the move sound along a row: seven steps a third of a semitone apart, then round again. */
export function movePitch(position: number) {
  const step = ((Math.trunc(position) % 7) + 7) % 7
  return 2 ** ((step - 3) / 36)
}

/** The pitch of a score step: it rises with the score. */
export function scorePitch(score: number) {
  return 0.85 + score * 0.04
}

function level() {
  return Math.min(1, Math.max(0, settings.volume / 100))
}

export function setSoundSettings(next: SoundSettings) {
  settings = next
  // Howler's master volume exists once Howler does; before the first input there is nothing to set.
  if (pack) Howler.volume(level())
  else if (armed && next.enabled && next.volume > 0) void open()
}

export function setSoundSituation(next: SoundSituation) {
  situation = next
  // A game started: whatever is still playing (the launch build-up lasts longer than the splash) stops.
  if (next.gameRunning) silenceNow()
}

/** Stops every sound that is playing or waiting to play, at once. */
export function silenceNow() {
  silences += 1
  pack?.stop()
  launchPack?.stop()
}

/**
 * D104: the launch and intro sounds, a second sprite beside the interface one. They play before the first click
 * (the window allows its own sound to start without one), so they do not wait to be armed; they obey Settings ›
 * Sound (off, volume), stay silent while a game runs or when the page is hidden, and the caller says whether the
 * launch sound is on and whether this start was a quiet one (minimized, Windows start-up).
 */
const LAUNCH_SPRITE = {
  'hexfold-in': [0, 3200],
  'hexfold-out': [3500, 2200],
  'starwarp-in': [6000, 3000],
  'starwarp-out': [9300, 1916],
  'intro-full': [11516, 12078],
} as const
export type LaunchSoundId = keyof typeof LAUNCH_SPRITE
let launchPack: Howl | null = null
let launchOpening: Promise<Howl | null> | null = null

async function openLaunch(): Promise<Howl | null> {
  launchOpening ??= (async () => {
    try {
      const [{ default: webm }, { default: mp3 }] = await Promise.all([
        import('@/assets/sounds/launch-sprite.webm?inline'),
        import('@/assets/sounds/launch-sprite.mp3?url'),
      ])
      const howl = new Howl({
        src: [webm, mp3],
        format: ['webm', 'mp3'],
        sprite: LAUNCH_SPRITE as unknown as Record<string, [number, number]>,
        preload: true,
      })
      Howler.volume(level())
      launchPack = howl
      return howl
    } catch {
      launchOpening = null
      return null
    }
  })()
  return launchOpening
}

export function launchSoundAllowed() {
  return (
    settings.enabled &&
    settings.volume > 0 &&
    !situation.gameRunning &&
    typeof document !== 'undefined' &&
    document.visibilityState !== 'hidden'
  )
}

/** Plays one launch or intro sound (when the rules above allow it). */
export function playLaunchSound(id: LaunchSoundId) {
  if (!launchSoundAllowed()) return
  void openLaunch().then((howl) => {
    if (howl && launchSoundAllowed()) {
      Howler.volume(level())
      howl.play(id)
    }
  })
}

/** Stops the launch and intro sounds (a skip, a replay, a game starting). */
export function stopLaunchSound() {
  launchPack?.stop()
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
 * button unlocks the engine, once, and starts reading the sound file when sound is on.
 */
export function armSound() {
  if (typeof window === 'undefined') return () => {}
  const events = ['keydown', 'pointerdown', 'shadow-controller-activity']
  const unlock = () => {
    armed = true
    for (const name of events) window.removeEventListener(name, unlock, true)
    if (settings.enabled && settings.volume > 0) void open()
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

/** The sound file, read once: its own chunk, loaded after the first input, never with the app. */
function open(): Promise<Howl | null> {
  opening ??= build()
  return opening
}

async function build(): Promise<Howl | null> {
  try {
    const { default: spriteWebm } =
      await import('@/assets/sounds/sprite.webm?inline')
    const howl = new Howl({
      // The webm (Opus) is read from the page as a data address; the mp3 is the fallback. Howler cannot tell
      // the format of a data address the bundler labelled "video/webm", so the formats are given.
      src: [spriteWebm, spriteMp3],
      format: ['webm', 'mp3'],
      sprite: SPRITE,
      preload: true,
    })
    Howler.volume(level())
    pack = howl
    return howl
  } catch {
    // It is tried again with the next sound.
    opening = null
    return null
  }
}

export interface PlayOptions {
  /** Position along a row (the move sound's pitch follows it). */
  position?: number
  /** A score (the score step's pitch follows it). */
  score?: number
  /** Settings' "Play a sample": plays whatever "Where" says, but still never during a game. */
  sample?: boolean
}

function start(howl: Howl, id: SoundId, options: PlayOptions, quiet: boolean) {
  const handle = howl.play(SOUNDS[id].sprite)
  if (id === 'move') howl.rate(movePitch(options.position ?? 0), handle)
  if (id === 'scoreTick') howl.rate(scorePitch(options.score ?? 0), handle)
  if (quiet && (id === 'move' || id === 'focus'))
    howl.volume(QUIET_VOLUME, handle)
}

function allowedNow(options: PlayOptions) {
  return soundAllowed(
    settings,
    situation,
    { armed, background: inBackground() },
    options.sample === true,
  )
}

export function playSound(id: SoundId, options: PlayOptions = {}) {
  if (!allowedNow(options)) return false
  let quiet = false
  if (TICKS.has(id)) {
    const now = performance.now()
    if (now - lastTick < THROTTLE_MS) return false
    quiet = now - lastTick < QUIET_MS
    lastTick = now
  }
  if (pack) {
    start(pack, id, options, quiet)
    return true
  }
  // The file is still being read (the very first sounds after the first input): it plays when it is
  // here, unless everything was stopped or the rules say no by then.
  const asked = silences
  void open().then((howl) => {
    if (howl && asked === silences && allowedNow(options))
      start(howl, id, options, quiet)
  })
  return true
}

/** For tests: start again as a fresh window, nothing created and nothing unlocked. */
export function resetSoundEngine() {
  pack?.unload()
  pack = null
  opening = null
  armed = false
  lastTick = -Infinity
  silences = 0
  settings = { enabled: true, volume: 60, where: 'tv' }
  situation = { shadowMode: false, gameRunning: false }
}

/** For tests: unlock without waiting for an input. */
export function unlockSoundForTests() {
  armed = true
}

/** For tests: resolves once the sound file has been read. */
export function soundReadyForTests() {
  return open()
}
