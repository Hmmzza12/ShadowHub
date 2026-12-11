/** "12 h 40 m", "40 m", "0 m". */
export function hoursAndMinutes(ms: number) {
  const minutes = Math.round(Math.abs(ms) / 60_000)
  const sign = ms < 0 ? '−' : ''
  if (minutes < 60) return `${sign}${minutes} m`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return `${sign}${hours.toLocaleString()} h${rest ? ` ${rest} m` : ''}`
}
