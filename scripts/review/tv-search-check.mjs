// Checks that the results of the TV searches (the library's, and the Store's over Steam) are always
// whole: no result card under the keyboard, none outside the results area in its first row, none
// outside the screen, at several screen sizes and in all three themes, in a PORTABLE test exe.
//
// Usage: node scripts/review/tv-search-check.mjs <DevTools port>
// The theme and the screen size are changed while checking and put back after.

import { connect, invokeExpression } from './cdp.mjs'

const [portArgument] = process.argv.slice(2)
if (!portArgument) {
  console.error('Usage: tv-search-check.mjs <DevTools port>')
  process.exit(2)
}
const SIZES = [
  [1366, 768],
  [1920, 1080],
  [2560, 1440],
  [3440, 1440],
  [1280, 760],
]
const THEMES = ['obsidian', 'aurora', 'studio']

// Runs in the page: where each result is, in canvas units, against the keyboard and the results area.
const MEASURE = `(() => {
  const canvas = document.querySelector('.tv-canvas').getBoundingClientRect()
  const scale = canvas.width / 1280
  const box = (element) => {
    const r = element.getBoundingClientRect()
    return { left: (r.left - canvas.left) / scale, right: (r.right - canvas.left) / scale, top: (r.top - canvas.top) / scale, bottom: (r.bottom - canvas.top) / scale }
  }
  const area = document.querySelector('.tv-search__results')
  const keys = document.querySelector('.tv-kb')
  const cards = [...document.querySelectorAll('.tv-search__results [data-game-id], .tv-search__results [data-store-key]')]
  if (!area || !keys) return { problems: ['no search on screen'], cards: 0 }
  const areaBox = box(area), keysBox = box(keys)
  const problems = []
  const touches = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
  if (touches(areaBox, keysBox)) problems.push('the results area overlaps the keyboard')
  if (!cards.length) problems.push('no results to measure')
  // The first row is what shows without scrolling: every card that starts inside the area.
  const firstTop = cards.length ? Math.min(...cards.map((c) => box(c).top)) : 0
  for (const card of cards) {
    const b = box(card)
    if (touches(b, keysBox)) problems.push('a result is under the keyboard')
    if (Math.abs(b.top - firstTop) < 4 && (b.bottom > areaBox.bottom + 1 || b.top < areaBox.top - 1 || b.right > areaBox.right + 1 || b.left < areaBox.left - 1))
      problems.push('a first-row result is cut off by the results area (' + Math.round(b.bottom - areaBox.bottom) + ' px)')
    if (b.right > 1281 || b.left < -1) problems.push('a result is outside the screen')
  }
  return { problems: [...new Set(problems)], cards: cards.length }
})()`

const session = await connect(Number(portArgument))
const call = (command, args) =>
  session.evaluate(invokeExpression(command, args))
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const go = (hash) =>
  session.evaluate(`(location.hash = ${JSON.stringify(hash)}, true)`)
const reload = async () => {
  await session.evaluate('(location.reload(), true)').catch(() => {})
  await wait(3500)
}
const type = async (letters) => {
  for (const letter of letters) {
    await session.evaluate(
      `([...document.querySelectorAll('.tv-kb__key')].find((k) => k.textContent.trim() === ${JSON.stringify(letter)})?.click(), true)`,
    )
    await wait(300)
  }
}

const appearance = await call('appearance_state')
let problems = 0
const report = (label, result) => {
  const bad = result.problems.length > 0
  if (bad) problems++
  console.log(
    `${bad ? 'FAIL' : 'ok  '} ${label.padEnd(34)} ${result.cards} cards` +
      (bad ? ' · ' + result.problems.join('; ') : ''),
  )
}
try {
  for (const theme of THEMES) {
    await call('update_appearance', {
      update: {
        themeId: theme,
        libraryLayout: appearance.libraryLayout,
        tileSize: appearance.tileSize,
        reduceMotion: false,
      },
    })
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: 1920,
      height: 1080,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await go('#/tv/search')
    await reload()
    await type('e')
    await wait(1500)
    for (const [width, height] of SIZES) {
      await session.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      })
      await wait(500)
      report(
        `${theme} ${width}×${height} library`,
        await session.evaluate(MEASURE),
      )
    }
    await go('#/tv/store')
    await reload()
    await wait(3000)
    await session.evaluate(
      "(document.querySelector('.tv-top__search')?.click(), true)",
    )
    await wait(900)
    await type('st')
    await wait(4500)
    for (const [width, height] of SIZES) {
      await session.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      })
      await wait(500)
      report(
        `${theme} ${width}×${height} store`,
        await session.evaluate(MEASURE),
      )
    }
  }
} finally {
  await call('update_appearance', {
    update: {
      themeId: appearance.activeThemeId,
      libraryLayout: appearance.libraryLayout,
      tileSize: appearance.tileSize,
      reduceMotion: appearance.reduceMotion,
    },
  })
  await session.send('Emulation.clearDeviceMetricsOverride')
  await go('#/tv')
  session.close()
}
console.log(problems ? `${problems} problem(s)` : 'Every result is whole.')
process.exit(problems ? 1 : 0)
