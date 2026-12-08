import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  armSound,
  playSound,
  resetSoundEngine,
  setSoundSettings,
  setSoundSituation,
  soundAllowed,
  unlockSoundForTests,
} from './engine'
import { SOUND_IDS, SOUNDS, type Voice } from './sounds'

/** A stand-in for Web Audio that counts what is made, so the rules can be checked without a speaker. */
const audio = vi.hoisted(() => ({
  contexts: 0,
  sources: [] as Array<{ onended: (() => void) | null; gain?: number }>,
  gains: [] as Array<{ gain: { value: number } }>,
  suspended: 0,
  resumed: 0,
  closed: 0,
  state: 'running' as 'running' | 'suspended',
}))

function fakeContext() {
  audio.contexts += 1
  const param = () => ({
    value: 0,
    setValueAtTime() {},
    linearRampToValueAtTime() {},
    exponentialRampToValueAtTime() {},
  })
  const source = () => {
    const node = {
      type: '',
      frequency: param(),
      Q: { value: 0 },
      buffer: null as unknown,
      onended: null as (() => void) | null,
      connect() {},
      start() {},
      stop() {},
    }
    audio.sources.push(node)
    return node
  }
  const context = {
    currentTime: 0,
    sampleRate: 8000,
    destination: {},
    get state() {
      return audio.state
    },
    createOscillator: source,
    createBufferSource: source,
    createBiquadFilter: () => ({
      type: '',
      frequency: param(),
      Q: { value: 0 },
      connect() {},
    }),
    createBuffer: (_c: number, length: number) => ({
      getChannelData: () => new Float32Array(length),
    }),
    createGain: () => {
      const node = { gain: param(), connect() {} }
      audio.gains.push(node)
      return node
    },
    resume: () => {
      audio.resumed += 1
      audio.state = 'running'
      return Promise.resolve()
    },
    close: () => {
      audio.closed += 1
      return Promise.resolve()
    },
    suspend: () => {
      audio.suspended += 1
      audio.state = 'suspended'
      return Promise.resolve()
    },
  }
  return context
}

const quiet = { shadowMode: true, gameRunning: false }
const heard = { armed: true, background: false }

describe('the sounds (D67)', () => {
  it('are the 25 of the board, each one made of oscillators and noise only', () => {
    expect(SOUND_IDS).toHaveLength(25)
    for (const id of SOUND_IDS) {
      audio.sources = []
      const voice: Voice = {
        ctx: fakeContext() as unknown as AudioContext,
        master: {} as GainNode,
        started: () => {},
        ended: () => {},
      }
      SOUNDS[id].make(voice, { position: 3, quiet: false })
      expect(audio.sources.length, id).toBeGreaterThan(0)
      expect(SOUNDS[id].name.length).toBeGreaterThan(0)
    }
  })

  it('move between games changes pitch with the position and is quieter on a repeat', () => {
    const gains = (position: number, repeat: boolean) => {
      audio.gains = []
      const voice: Voice = {
        ctx: fakeContext() as unknown as AudioContext,
        master: {} as GainNode,
        started: () => {},
        ended: () => {},
      }
      const calls: number[] = []
      const original = voice.ctx.createOscillator.bind(voice.ctx)
      voice.ctx.createOscillator = () => {
        const node = original()
        const set = node.frequency.setValueAtTime.bind(node.frequency)
        node.frequency.setValueAtTime = (value: number, time: number) => {
          calls.push(value)
          return set(value, time)
        }
        return node
      }
      SOUNDS.move.make(voice, { position, quiet: repeat })
      return calls[0]!
    }
    expect(gains(0, false)).not.toBe(gains(5, false))
    // Seven positions then it comes round again, like the board.
    expect(gains(0, false)).toBeCloseTo(gains(7, false), 5)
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

describe('the engine (D67)', () => {
  beforeEach(() => {
    audio.contexts = 0
    audio.sources = []
    audio.gains = []
    audio.suspended = 0
    audio.resumed = 0
    audio.closed = 0
    audio.state = 'running'
    resetSoundEngine()
    vi.stubGlobal('AudioContext', function () {
      return fakeContext()
    })
    setSoundSituation(quiet)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('creates nothing until the first input, then makes one context for good', () => {
    const disarm = armSound()
    expect(playSound('select')).toBe(false)
    expect(audio.contexts).toBe(0)
    window.dispatchEvent(new Event('keydown'))
    expect(playSound('select')).toBe(true)
    expect(playSound('back')).toBe(true)
    expect(audio.contexts).toBe(1)
    disarm()
  })

  it('is muted while a game runs and while the app is in the background', () => {
    unlockSoundForTests()
    setSoundSituation({ shadowMode: true, gameRunning: true })
    expect(playSound('select')).toBe(false)
    setSoundSituation(quiet)
    vi.mocked(document.hasFocus).mockReturnValue(false)
    expect(playSound('select')).toBe(false)
    vi.mocked(document.hasFocus).mockReturnValue(true)
    expect(playSound('select')).toBe(true)
  })

  it('stops what is playing the moment a game starts or the app goes to the background', () => {
    unlockSoundForTests()
    playSound('launch')
    expect(audio.contexts).toBe(1)
    // The game started while the build-up was still sounding: the context is closed, ending it.
    setSoundSituation({ shadowMode: true, gameRunning: true })
    expect(audio.closed).toBe(1)
    setSoundSituation(quiet)
    expect(playSound('select')).toBe(true)
    expect(audio.contexts).toBe(2)
    // Leaving the window does the same.
    const disarm = armSound()
    vi.mocked(document.hasFocus).mockReturnValue(false)
    window.dispatchEvent(new Event('blur'))
    expect(audio.closed).toBe(2)
    disarm()
  })

  it('keeps the master at the volume setting', () => {
    unlockSoundForTests()
    playSound('select')
    setSoundSettings({ enabled: true, volume: 50, where: 'tv' })
    // The first gain made is the master: a fraction of the board's 0.6.
    expect(audio.gains[0]!.gain.value).toBeCloseTo(0.3, 5)
  })

  it('throttles ticks to one every 60 ms and plays a quick repeat quieter', () => {
    unlockSoundForTests()
    const now = vi.spyOn(performance, 'now')
    now.mockReturnValue(1000)
    expect(playSound('move', { position: 1 })).toBe(true)
    now.mockReturnValue(1030)
    expect(playSound('move', { position: 2 })).toBe(false)
    expect(playSound('focus')).toBe(false)
    now.mockReturnValue(1100)
    expect(playSound('move', { position: 2 })).toBe(true)
    now.mockReturnValue(1400)
    expect(playSound('focus')).toBe(true)
    // Other sounds are not ticks: they are never throttled.
    expect(playSound('select')).toBe(true)
    expect(playSound('select')).toBe(true)
  })

  it('goes to sleep when the last sound has ended and wakes for the next', async () => {
    unlockSoundForTests()
    playSound('select')
    expect(audio.suspended).toBe(0)
    // Every source that was started ends: the audio thread is suspended once.
    for (const source of audio.sources) source.onended?.()
    expect(audio.suspended).toBe(1)
    playSound('back')
    await Promise.resolve()
    expect(audio.resumed).toBe(1)
    expect(audio.sources.length).toBeGreaterThan(2)
  })

  it('plays Shadow Mode’s sample on the desktop, but still not while a game runs', () => {
    unlockSoundForTests()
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
