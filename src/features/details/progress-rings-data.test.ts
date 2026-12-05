import { describe, expect, it } from 'vitest'
import { gameRings, ringsToShow } from './progress-rings-data'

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

  it('leaves out the rings it cannot know and keeps play time', () => {
    const rings = gameRings({}, null)
    expect(rings.map((ring) => [ring.key, ring.value, ring.note])).toEqual([
      ['played', '—', 'Not played yet'],
    ])
    expect(gameRings({ playedMs: 2 * HOUR }, null)[0]!.note).toBe('On this PC')
  })
})

describe('ringsToShow (owner, 2026-12-05)', () => {
  it('hides the card when fewer than two rings are drawn from data', () => {
    expect(ringsToShow({}, null)).toEqual([])
    // Play time alone: it stays in the meta line instead.
    expect(ringsToShow({ playedMs: 11 * HOUR }, null)).toEqual([])
    // An unplayed game with achievements is still one ring of data.
    expect(
      ringsToShow({ achievementTotal: 10, achievementUnlocked: 0 }, null),
    ).toEqual([])
  })

  it('shows the card once two rings have data, with the empty played ring kept', () => {
    const played = ringsToShow(
      { playedMs: 2 * HOUR, achievementTotal: 10, achievementUnlocked: 3 },
      null,
    )
    expect(played.map((ring) => ring.key)).toEqual(['achievements', 'played'])
    const unplayed = ringsToShow(
      { achievementTotal: 10, achievementUnlocked: 0 },
      igdb,
    )
    expect(unplayed.map((ring) => ring.key)).toEqual([
      'achievements',
      'played',
      'beat',
    ])
  })

  it('counts only the asked-for rings (the peek card shows two)', () => {
    expect(
      ringsToShow({ playedMs: 2 * HOUR }, igdb, undefined, [
        'achievements',
        'played',
      ]),
    ).toEqual([])
  })
})
