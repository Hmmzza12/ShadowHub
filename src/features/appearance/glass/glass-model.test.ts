import { describe, expect, it } from 'vitest'
import {
  blurPixels,
  brightness,
  glassMode,
  liveBlur,
  veilFor,
  wantsMica,
  type GlassConditions,
  type Pixels,
} from './glass-model'

const calm: GlassConditions = {
  background: 'art',
  tv: false,
  performance: false,
  gameRunning: false,
  softwareRendering: false,
  micaApplied: false,
}

function flat(value: number, width = 8, height = 6): Pixels {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < data.length; i += 4)
    data.set([value, value, value, 255], i)
  return { data, width, height }
}

describe('what Glass draws (D65 fallback rules)', () => {
  it('draws the game’s art by default and Mica only when Windows accepted it', () => {
    expect(glassMode(calm)).toBe('art')
    const desktop = { ...calm, background: 'desktop' as const }
    expect(glassMode({ ...desktop, micaApplied: true })).toBe('desktop')
    // Windows 10, or Mica refused: a solid tint, same layout.
    expect(glassMode({ ...desktop, micaApplied: false })).toBe('solid')
  })

  it('Shadow Mode always uses the game’s art, whatever "My desktop" says', () => {
    expect(glassMode({ ...calm, background: 'desktop', tv: true })).toBe('art')
    expect(wantsMica({ ...calm, background: 'desktop', tv: true })).toBe(false)
  })

  it.each([
    ['performance mode', { performance: true }],
    ['a running game', { gameRunning: true }],
    ['software rendering', { softwareRendering: true }],
  ])('turns into solid panels for %s, even in Shadow Mode', (_name, patch) => {
    expect(glassMode({ ...calm, ...patch })).toBe('solid')
    expect(glassMode({ ...calm, ...patch, tv: true })).toBe('solid')
    expect(
      glassMode({
        ...calm,
        background: 'desktop',
        micaApplied: true,
        ...patch,
      }),
    ).toBe('solid')
    expect(wantsMica({ ...calm, background: 'desktop', ...patch })).toBe(false)
  })

  it('uses a live blur only when Glass is really on', () => {
    expect(liveBlur('art')).toBe(true)
    expect(liveBlur('desktop')).toBe(true)
    expect(liveBlur('solid')).toBe(false)
  })
})

describe('the blurred art and its veil', () => {
  it('blurs a picture into a softer copy of the same size and keeps flat colour as it is', () => {
    const data = new Uint8ClampedArray(8 * 6 * 4).fill(255)
    for (let i = 0; i < 8 * 6; i += 1) data[i * 4] = i % 2 ? 0 : 255
    const soft = blurPixels({ data, width: 8, height: 6 })
    expect(soft.width).toBe(8)
    expect(soft.data.length).toBe(data.length)
    const reds = (p: Uint8ClampedArray) => [...p].filter((_, i) => i % 4 === 0)
    const spread = (p: Uint8ClampedArray) =>
      Math.max(...reds(p)) - Math.min(...reds(p))
    // The hard 0/255 stripes become close neighbours.
    expect(spread(soft.data)).toBeLessThan(spread(data) / 2)
    expect([...blurPixels(flat(90)).data.slice(0, 4)]).toEqual([
      90, 90, 90, 255,
    ])
  })

  it('measures brightness from 0 (black) to 1 (white)', () => {
    expect(brightness(flat(0))).toBe(0)
    expect(brightness(flat(255))).toBeCloseTo(1, 5)
    expect(brightness(flat(128))).toBeCloseTo(0.5, 1)
  })

  it('keeps the veil between 28 and 40 % and makes it stronger for very bright art', () => {
    for (const bright of [0, 0.2, 0.4]) {
      expect(veilFor('calm', bright)).toBeCloseTo(0.4, 5)
      expect(veilFor('strong', bright)).toBeCloseTo(0.28, 5)
    }
    for (const strength of ['calm', 'strong'] as const) {
      expect(veilFor(strength, 0.8)).toBeGreaterThan(veilFor(strength, 0.5))
      expect(veilFor(strength, 0.5)).toBeGreaterThan(veilFor(strength, 0.4))
      expect(veilFor(strength, 1)).toBeCloseTo(0.7, 5)
    }
    // Calm never lets more through than Strong.
    expect(veilFor('calm', 0.3)).toBeGreaterThan(veilFor('strong', 0.3))
  })
})
