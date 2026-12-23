import { describe, expect, it } from 'vitest'
import { trailerName } from './trailer-name'

describe('the name of a trailer', () => {
  it.each([
    '07【RE4】_GELaunchPV_Multi_US_FullHD_ESRB_好評発売中.mp4',
    '07【RE4】_PV3_Multi_US_FullHD_ESRB_AfterRelease',
    'Launch Trailer FullHD',
    'Announcement Trailer ESRB',
    '[EN] Launch',
    'launch-trailer.mp4',
    'SM2-PC-LNCH-0231',
    '256991234',
    '  ',
  ])('“%s” looks like a file and becomes its place in the list', (name) => {
    expect(trailerName(name, 0)).toBe('Trailer 1')
    expect(trailerName(name, 1)).toBe('Trailer 2')
  })

  it.each([
    'Launch Trailer (EN-US)',
    'PC Features Trailer (EN-US)',
    'Resident Evil 4 - 3rd Trailer',
    'Gameplay Trailer 2',
    'Trailer2',
    'Official-Trailer',
    'Season 12: Neon Nights',
    '2024 Accolades',
    'Bande-annonce de lancement',
    'トレーラー',
  ])('“%s” stays', (name) => {
    expect(trailerName(name, 3)).toBe(name)
  })
})
