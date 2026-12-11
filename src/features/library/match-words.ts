/** How alike a result's title is to the game's, in a word. */
export function closeness(score: number) {
  if (score >= 0.9) return 'Same title'
  if (score >= 0.6) return 'Close'
  return 'Possible'
}
