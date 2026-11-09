// Checks that nothing overlaps on any TV screen, at several screen sizes, in a PORTABLE test exe.
// TV mode is a 1280 × 720 canvas scaled to the screen (D32), so each size also checks the scaling:
// the canvas must fit inside the window and keep its 16:9 shape.
//
// Usage: node scripts/review/tv-overlap-check.mjs <DevTools port> [--long-titles]
// --long-titles swaps the visible hero titles for a long two-line name before measuring.
// The exe's TV layout setting is changed while checking and put back to "theme default" after.

import { connect, invokeExpression } from './cdp.mjs'

const [portArgument, ...flags] = process.argv.slice(2)
if (!portArgument) {
  console.error('Usage: tv-overlap-check.mjs <DevTools port> [--long-titles]')
  process.exit(2)
}
const longTitles = flags.includes('--long-titles')

const SIZES = [
  [1366, 768],
  [1920, 1080],
  [2560, 1440],
  [3440, 1440],
  [1280, 760], // a window that is not fullscreen
]
const LAYOUTS = ['spotlight', 'rows', 'inspector', 'shelf', 'wall']
const SCREENS = [
  ['library portrait', '#/tv/library', { tvLibraryStyle: 'portrait' }],
  ['library landscape', '#/tv/library', { tvLibraryStyle: 'landscape' }],
  ['details', 'details', {}],
  ['search', '#/tv/search', {}],
  ['collections', '#/tv/collections', {}],
  ['saves', '#/tv/saves', {}],
]

// Runs in the page: the blocks of the current screen, and every pair that overlaps.
const MEASURE = `(async () => {
  await new Promise((r) => setTimeout(r, 1200))
  if (${longTitles}) {
    for (const title of document.querySelectorAll('.tv-hero-title, .tv-inspector__name'))
      title.textContent = 'The Extraordinarily Long Adventures of a Game With a Very Long Name'
    await new Promise((r) => setTimeout(r, 300))
  }
  const canvas = document.querySelector('.tv-canvas').getBoundingClientRect()
  const scale = canvas.width / 1280
  const skip = '.tv-backdrop, .tv-saves__band, .tv-hints, [hidden], .sr-only'
  const screen = document.querySelector('.tv-screen')
  const blocks = [document.querySelector('.tv-top'), document.querySelector('.tv-hints')]
  // An invisible, click-through frame (pointer-events: none) is measured by what it shows.
  const add = (element) => {
    if (element.matches(skip)) return
    if (getComputedStyle(element).pointerEvents === 'none') for (const child of element.children) add(child)
    else blocks.push(element)
  }
  for (const child of screen ? screen.children : []) add(child)
  const rect = (element) => {
    const r = element.getBoundingClientRect()
    const left = Math.max(r.left, canvas.left), right = Math.min(r.right, canvas.right)
    const top = Math.max(r.top, canvas.top), bottom = Math.min(r.bottom, canvas.bottom)
    return { left, right, top, bottom }
  }
  const name = (element) => '.' + [...element.classList].join('.')
  const overlaps = []
  const shown = blocks.filter((b) => b && b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden')
  for (let i = 0; i < shown.length; i++)
    for (let j = i + 1; j < shown.length; j++) {
      const a = rect(shown[i]), b = rect(shown[j])
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left)
      const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      if (w > 2 * scale && h > 2 * scale)
        overlaps.push(name(shown[i]) + ' × ' + name(shown[j]) + ' (' + Math.round(w / scale) + '×' + Math.round(h / scale) + ')')
    }
  const fits = canvas.left >= -1 && canvas.top >= -1 && canvas.right <= innerWidth + 1 && canvas.bottom <= innerHeight + 1
  const ratio = Math.abs(canvas.width / canvas.height - 16 / 9) < 0.01
  return { overlaps, fits, ratio, scale: Math.round(scale * 100) / 100 }
})()`

const session = await connect(Number(portArgument))
const call = (command, args) =>
  session.evaluate(invokeExpression(command, args))
const state = await call('display_state')
const base = state.preferences
const save = (changes) =>
  call('save_couch_settings', { settings: { ...base, ...changes } })
const go = (hash) =>
  session.evaluate(`(location.hash = ${JSON.stringify(hash)}, true)`)
// Settings are read when the page loads, so reload after changing them.
const reload = async () => {
  await session.evaluate('(location.reload(), true)').catch(() => {})
  await new Promise((resolve) => setTimeout(resolve, 3000))
}
const firstGame = await call('list_library', {
  offset: 0,
  limit: 1,
  filter: 'all',
  search: '',
  sort: 'name',
  installedOnly: false,
})

let problems = 0
const report = (size, screen, result) => {
  const bad = result.overlaps.length || !result.fits || !result.ratio
  if (bad) problems++
  console.log(
    `${bad ? 'FAIL' : 'ok  '} ${size.padEnd(9)} ${screen.padEnd(18)} scale ${result.scale}` +
      (result.fits ? '' : ' · canvas does not fit') +
      (result.ratio ? '' : ' · not 16:9') +
      (result.overlaps.length ? ' · ' + result.overlaps.join('; ') : ''),
  )
}

try {
  for (const [width, height] of SIZES) {
    await session.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    })
    const size = `${width}×${height}`
    for (const layout of LAYOUTS) {
      await save({ tvLayout: layout })
      await go('#/tv')
      await reload()
      report(size, `home ${layout}`, await session.evaluate(MEASURE))
    }
    for (const [label, hash, changes] of SCREENS) {
      await save({ tvLayout: null, ...changes })
      await reload()
      await go(hash === 'details' ? `#/tv/game/${firstGame.items[0].id}` : hash)
      report(size, label, await session.evaluate(MEASURE))
    }
  }
} finally {
  await save({ tvLayout: base.tvLayout, tvLibraryStyle: base.tvLibraryStyle })
  await session.send('Emulation.clearDeviceMetricsOverride')
  await go('#/tv')
  session.close()
}
console.log(problems ? `${problems} problem(s)` : 'No overlaps at any size.')
process.exit(problems ? 1 : 0)
