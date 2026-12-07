import { describe, expect, it } from 'vitest'
import type { GameInfo } from '@/lib/ipc'
import type { GameDetails } from '@/lib/metadata-ipc'
import { gameFacts } from './details-data'

const info: GameInfo = {
  description: 'Steam says this.',
  developers: ['Steam Dev'],
  publishers: ['Steam Pub'],
  releaseDate: '1 Oct, 2007',
  genres: ['Action'],
}
const matched = (fields: Record<string, unknown>) =>
  ({
    fields: Object.entries(fields).map(([fieldName, value]) => ({
      fieldName,
      valueJson: JSON.stringify(value),
      provenance: 'provider',
    })),
    artwork: [],
  }) as unknown as GameDetails

describe('gameFacts with the store’s own information (B2)', () => {
  it('fills an empty page from the store: description, makers, genres and the release date', () => {
    const facts = gameFacts(undefined, info)
    expect(facts.summary).toBe('Steam says this.')
    expect(facts.developers).toEqual(['Steam Dev'])
    expect(facts.publishers).toEqual(['Steam Pub'])
    expect(facts.genres).toEqual(['Action'])
    expect(facts.releaseDate?.getFullYear()).toBe(2007)
  })

  it('keeps the words of a language the date cannot be read in', () => {
    const facts = gameFacts(undefined, {
      ...info,
      releaseDate: '1 октября 2007 г.',
    })
    expect(facts.releaseDate).toBeNull()
    expect(facts.releaseText).toBe('1 октября 2007 г.')
  })

  it('never writes over what was matched or typed', () => {
    const facts = gameFacts(
      matched({
        summary: 'My own words.',
        developers: ['Me'],
        release_date: 1_000_000_000,
      }),
      info,
    )
    expect(facts.summary).toBe('My own words.')
    expect(facts.developers).toEqual(['Me'])
    // Missing fields still come from the store.
    expect(facts.publishers).toEqual(['Steam Pub'])
    expect(facts.releaseDate?.getFullYear()).toBe(2001)
    expect(facts.releaseText).toBeNull()
  })

  it('says nothing when there is nothing', () => {
    const facts = gameFacts(undefined, null)
    expect(facts.summary).toBeNull()
    expect(facts.developers).toEqual([])
    expect(facts.releaseDate).toBeNull()
  })
})
