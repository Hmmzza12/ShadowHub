// Checks the desktop library toolbar at several window widths in a PORTABLE test exe: no control
// overlaps another or the detail pane's "Show details" button, and none is cut off.
//
// Usage: node scripts/review/desktop-toolbar-check.mjs <DevTools port>

import { connect } from './cdp.mjs'

const [portArgument] = process.argv.slice(2)
if (!portArgument) {
  console.error('Usage: desktop-toolbar-check.mjs <DevTools port>')
  process.exit(2)
}
const WIDTHS = [960, 1280, 1440, 1920]

const MEASURE = `(async () => {
  await new Promise((r) => setTimeout(r, 900))
  const bar = document.querySelector('.sh-library-toolbar')
  if (!bar) return { error: 'no toolbar' }
  const parts = [...bar.children]
  const open = document.querySelector('.sh-pane-open')
  if (open) parts.push(open)
  const main = document.querySelector('.sh-shell__main').getBoundingClientRect()
  const name = (e) => e.getAttribute('aria-label') || e.textContent.trim().slice(0, 18) || e.className
  const overlaps = []
  const clipped = []
  const rects = parts.map((e) => [e, e.getBoundingClientRect()])
  for (let i = 0; i < rects.length; i++) {
    const [a, r] = rects[i]
    if (r.right > main.right + 1 || r.left < main.left - 1) clipped.push(name(a))
    for (let j = i + 1; j < rects.length; j++) {
      const [b, q] = rects[j]
      const w = Math.min(r.right, q.right) - Math.max(r.left, q.left)
      const h = Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top)
      if (w > 1 && h > 1) overlaps.push(name(a) + ' x ' + name(b))
    }
  }
  const rows = new Set(rects.filter(([e]) => e !== open).map(([, r]) => Math.round(r.top))).size
  return { overlaps, clipped, rows }
})()`

const session = await connect(Number(portArgument))
let problems = 0
try {
  await session.evaluate(`(location.hash = '#/library', true)`)
  for (const pane of ['closed', 'open']) {
    // The pane's own buttons switch it.
    await session.evaluate(
      `(document.querySelector(${JSON.stringify(
        pane === 'open' ? '.sh-pane-open' : '.sh-pane__close',
      )})?.click(), true)`,
    )
    for (const width of WIDTHS) {
      await session.send('Emulation.setDeviceMetricsOverride', {
        width,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      })
      const result = await session.evaluate(MEASURE)
      const bad =
        result.error || result.overlaps.length || result.clipped.length
      if (bad) problems++
      console.log(
        `${bad ? 'FAIL' : 'ok  '} ${String(width).padEnd(5)} pane ${pane.padEnd(6)} rows ${result.rows ?? '-'}` +
          (result.error ? ' · ' + result.error : '') +
          (result.overlaps?.length
            ? ' · overlaps: ' + result.overlaps.join('; ')
            : '') +
          (result.clipped?.length
            ? ' · cut off: ' + result.clipped.join('; ')
            : ''),
      )
    }
  }
} finally {
  await session.send('Emulation.clearDeviceMetricsOverride')
  session.close()
}
console.log(
  problems ? `${problems} problem(s)` : 'Toolbar fits at every width.',
)
process.exit(problems ? 1 : 0)
