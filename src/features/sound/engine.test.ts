import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  armSound,
  movePitch,
  playSound,
  resetSoundEngine,
  scorePitch,
  setSoundSettings,
  setSoundSituation,
  soundAllowed,
  soundReadyForTests,
  unlockSoundForTests,
} from './engine'
import { SOUND_IDS, SOUNDS, SPRITE } from './sounds'

/** A stand-in for Howler that records what the engine asks of it, so the rules can be checked without a speaker. */
const howler = vi.hoisted(() => ({
  created: [] as unknown[],
  played: [] as string[],
  rates: [] as number[],
  volumes: [] as number[],
  stops: 0,
  unloads: 0,
  master: [] as number[],
}))

vi.mock('howler', () => {
  class Howl {
    constructor(options: unknown) {
      howler.created.push(options)
    }
    play(name: string) {
      howler.played.push(name)
      return howler.played.length
    }
    rate(value: number) {
      howler.rates.push(value)
    }
    volume(value: number) {
      howler.volumes.push(value)
    }
    stop() {
      howler.stops += 1
    }
    unload() {
      howler.unloads += 1
    }
  }
  return { Howl, Howler: { volume: (v: number) => howler.master.push(v) } }
})
vi.mock('@/assets/sounds/sprite.webm?inline', () => ({
  default: 'data:audio/webm;base64,AAAA',
}))
vi.mock('@/assets/sounds/sprite.mp3?url', () => ({ default: '/sprite.mp3' }))

const quiet = { shadowMode: true, gameRunning: false }
const heard = { armed: true, background: false }

describe('the sounds (D67, D88)', () => {
  it('are the 31 of the board, each one a piece of the one sound file', () => {
    expect(SOUND_IDS).toHaveLength(31)
    expect(Object.keys(SPRITE)).toHaveLength(31)
    const used = new Set<string>()
    for (const id of SOUND_IDS) {
      const piece = SPRITE[SOUNDS[id].sprite]
      expect(piece, id).toBeDefined()
      // A start and a length in milliseconds.
      expect(piece[1], id).toBeGreaterThan(0)
      expect(SOUNDS[id].name.length, id).toBeGreaterThan(0)
      used.add(SOUNDS[id].sprite)
    }
    // Every piece of the file is one sound, and no sound shares a piece.
    expect(used.size).toBe(31)
  })

  it('move between games changes pitch with the position, seven steps and then round again', () => {
    expect(movePitch(0)).not.toBe(movePitch(5))
    expect(movePitch(0)).toBeCloseTo(movePitch(7), 8)
    expect(movePitch(3)).toBeCloseTo(1, 8)
    expect(movePitch(0)).toBeCloseTo(2 ** (-3 / 36), 8)
    // A position below zero still lands on one of the seven.
    expect(movePitch(-1)).toBeCloseTo(movePitch(6), 8)
  })

  it('a score step rises with the score', () => {
    expect(scorePitch(0)).toBeCloseTo(0.85, 8)
    expect(scorePitch(10)).toBeCloseTo(1.25, 8)
  })
})

describe('the rules of Settings › Sound (D67)', () => {
  const on = { enabled: true, volume: 60, where: 'tv' as const }
  it('are one pure check', () => {
    expect(soundAllowed(on, quiet, heard)).toBe(true)
    // Not before the first input, and not in the background.
    expect(soundAllowed(on, quiet, { armed: false, background: false })).toBe(
      false,
    )
    expect(soundAllowed(on, quiet, { armed: true, background: true })).toBe(
      false,
    )
    // Off, or a volume of 0.
    expect(soundAllowed({ ...on, enabled: false }, quiet, heard)).toBe(false)
    expect(soundAllowed({ ...on, volume: 0 }, quiet, heard)).toBe(false)
    // Always muted while a game runs, even in the sample.
    expect(soundAllowed(on, { ...quiet, gameRunning: true }, heard)).toBe(false)
    expect(soundAllowed(on, { ...quiet, gameRunning: true }, heard, true)).toBe(
      false,
    )
    // Shadow Mode only is silent on the desktop; Everywhere is not; the sample ignores Where.
    expect(soundAllowed(on, { ...quiet, shadowMode: false }, heard)).toBe(false)
    expect(
      soundAllowed(
        { ...on, where: 'everywhere' },
        { ...quiet, shadowMode: false },
        heard,
      ),
    ).toBe(true)
    expect(soundAllowed(on, { ...quiet, shadowMode: false }, heard, true)).toBe(
      true,
    )
  })
})

describe('the engine (D67, D88)', () => {
  beforeEach(() => {
    howler.created = []
    howler.played = []
    howler.rates = []
    howler.volumes = []
    howler.stops = 0
    howler.unloads = 0
    howler.master = []
    resetSoundEngine()
    setSoundSituation(quiet)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reads nothing until the first input, then reads the one sound file for good', async () => {
    const disarm = armSound()
    expect(playSound('select')).toBe(false)
    expect(howler.created).toHaveLength(0)
    window.dispatchEvent(new Event('keydown'))
    await soundReadyForTests()
    expect(howler.created).toHaveLength(1)
    expect(playSound('select')).toBe(true)
    expect(playSound('back')).toBe(true)
    expect(howler.created).toHaveLength(1)
    // The webm (as a data address, so no request is made) first, the mp3 behind it, and the map.
    const options = howler.created[0] as {
      src: string[]
      format: string[]
      sprite: unknown
    }
    expect(options.src[0]).toMatch(/^data:audio\/webm/)
    expect(options.src).toHaveLength(2)
    // Howler is told the formats: a data address the bundler labels "video/webm" shows none.
    expect(options.format).toEqual(['webm', 'mp3'])
    expect(options.sprite).toBe(SPRITE)
    expect(howler.played).toEqual(['select', 'back'])
    disarm()
  })

  it('plays a sound that was asked for while the file was still being read, unless everything was stopped', async () => {
    unlockSoundForTests()
    expect(playSound('select')).toBe(true)
    expect(howler.played).toEqual([])
    await soundReadyForTests()
    await vi.waitFor(() => expect(howler.played).toEqual(['select']))
    // Asked for, then the app is stopped before the file is here: it is dropped.
    resetSoundEngine()
    setSoundSituation(quiet)
    unlockSoundForTests()
    expect(playSound('back')).toBe(true)
    setSoundSituation({ shadowMode: true, gameRunning: true })
    await soundReadyForTests()
    await Promise.resolve()
    expect(howler.played).toEqual(['select'])
  })

  it('is muted while a game runs and while the app is in the background', async () => {
    unlockSoundForTests()
    await soundReadyForTests()
    setSoundSituation({ shadowMode: true, gameRunning: true })
    expect(playSound('select')).toBe(false)
    setSoundSituation(quiet)
    vi.mocked(document.hasFocus).mockReturnValue(false)
    expect(playSound('select')).toBe(false)
    vi.mocked(document.hasFocus).mockReturnValue(true)
    expect(playSound('select')).toBe(true)
  })

  it('stops what is playing the moment a game starts or the app goes to the background', async () => {
    unlockSoundForTests()
    await soundReadyForTests()
    playSound('launch')
    expect(howler.played).toEqual(['launch'])
    // The game started while the build-up was still sounding: everything stops.
    setSoundSituation({ shadowMode: true, gameRunning: true })
    expect(howler.stops).toBe(1)
    setSoundSituation(quiet)
    expect(playSound('select')).toBe(true)
    // Leaving the window does the same.
    const disarm = armSound()
    vi.mocked(document.hasFocus).mockReturnValue(false)
    window.dispatchEvent(new Event('blur'))
    expect(howler.stops).toBe(2)
    disarm()
  })

  it('keeps Howler’s master at the volume setting', async () => {
    unlockSoundForTests()
    await soundReadyForTests()
    setSoundSettings({ enabled: true, volume: 50, where: 'tv' })
    expect(howler.master.at(-1)).toBeCloseTo(0.5, 8)
    setSoundSettings({ enabled: true, volume: 100, where: 'tv' })
    expect(howler.master.at(-1)).toBe(1)
  })

  it('throttles ticks to one every 60 ms and plays a quick repeat at 0.55', async () => {
    unlockSoundForTests()
    await soundReadyForTests()
    const now = vi.spyOn(performance, 'now')
    now.mockReturnValue(1000)
    expect(playSound('move', { position: 1 })).toBe(true)
    now.mockReturnValue(1030)
    expect(playSound('move', { position: 2 })).toBe(false)
    expect(playSound('focus')).toBe(false)
    // 80 ms after the last: played, quieter.
    now.mockReturnValue(1110)
    expect(playSound('move', { position: 2 })).toBe(true)
    expect(howler.volumes).toEqual([0.55])
    // 290 ms after the last: played at full volume.
    now.mockReturnValue(1400)
    expect(playSound('focus')).toBe(true)
    expect(howler.volumes).toEqual([0.55])
    // Other sounds are not ticks: they are never throttled.
    expect(playSound('select')).toBe(true)
    expect(playSound('select')).toBe(true)
    // The move sound's pitch follows its position along the row.
    expect(howler.rates[0]).toBeCloseTo(movePitch(1), 8)
    expect(howler.rates[1]).toBeCloseTo(movePitch(2), 8)
  })

  it('gives a score step the pitch of its score', async () => {
    unlockSoundForTests()
    await soundReadyForTests()
    expect(playSound('scoreTick', { score: 7 })).toBe(true)
    expect(howler.played).toEqual(['score-tick'])
    expect(howler.rates[0]).toBeCloseTo(0.85 + 7 * 0.04, 8)
  })

  it('plays Shadow Mode’s sample on the desktop, but still not while a game runs', async () => {
    unlockSoundForTests()
    await soundReadyForTests()
    setSoundSituation({ shadowMode: false, gameRunning: false })
    expect(playSound('shadowEnter')).toBe(false)
    expect(playSound('shadowEnter', { sample: true })).toBe(true)
    setSoundSituation({ shadowMode: false, gameRunning: true })
    expect(playSound('shadowEnter', { sample: true })).toBe(false)
  })
})

describe('an idle app makes no sound work (D67)', () => {
  it('uses no timer, interval or frame loop anywhere in the sound engine', () => {
    const folder = resolve(__dirname)
    const offenders = readdirSync(folder)
      .filter((name) => /\.ts$/.test(name) && !/\.test\./.test(name))
      .filter((name) =>
        /setTimeout|setInterval|requestAnimationFrame/.test(
          readFileSync(join(folder, name), 'utf8')
            .split('\n')
            .filter(
              (line) =>
                !line.trim().startsWith('*') && !line.trim().startsWith('//'),
            )
            .join('\n'),
        ),
      )
    expect(offenders).toEqual([])
  })
})
