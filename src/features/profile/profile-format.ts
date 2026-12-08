/** "1.8%" for a rare one, "12%" above ten: how many players have it. */
export function percentText(percent: number) {
  return `${percent < 10 ? percent.toFixed(1) : Math.round(percent)}%`
}
