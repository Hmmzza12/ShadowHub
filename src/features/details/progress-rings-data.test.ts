import { describe, expect, it } from 'vitest'
import { gameRings } from './progress-rings-data'

const HOUR = 3_600_000
const igdb = { completion: { mainMinutes: 30 * 60, source: 'IGDB' } }

describe('gameRings (D45)', () => {
  it('measures achievements, play time against the story, and the time to beat', () => {
    const [achievements, played, beat] = gameRings(
      { playedMs: 12 * HOUR, achievementTotal: 50, achievementUnlocked: 9 },
      igdb,
    )
    expect(achievements).toMatchObject({
      value: '18%',
      note: '9 of 50',
      ratio: 0.18,
    })
    expect(played).toMatchObject({
      value: '12 h',
      note: 'of ~30 h',
      ratio: 0.4,
    })
    expect(beat).toMatchObject({ value: '30 h', note: 'IGDB', ratio: 1 })
  })

  it('says when play time went beyond the story, and prefers the provider count', () => {
    const [achievements, played] = gameRings(
      { playedMs: 42 * HOUR, achievementTotal: 10, achievementUnlocked: 1 },
      igdb,
      { unlocked: 18, total: 43 },
    )
    expect(achievements!.value).toBe('42%')
    expect(played!.note).toBe('Beyond the story')
  })

  it('says what is not known instead of inventing it', () => {
    const rings = gameRings({}, null)
    expect(rings.map((ring) => [ring.value, ring.note, ring.ratio])).toEqual([
      ['—', 'None yet', 0],
      ['—', 'Not played yet', 0],
      ['—', 'Not known yet', 0],
    ])
    expect(gameRings({ playedMs: 2 * HOUR }, null)[1]!.note).toBe('On this PC')
  })
})
