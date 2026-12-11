import { RateSheet } from './rate-sheet'
import { rateSheet, useRateGame } from './rate-store'

/** Draws the Rate & progress sheet when something asked for it: on the desktop, or full size in Shadow Mode. */
export function RateHost({ tv = false }: { tv?: boolean }) {
  const game = useRateGame()
  return game ? (
    <RateSheet key={game.id} game={game} tv={tv} onClose={rateSheet.close} />
  ) : null
}
