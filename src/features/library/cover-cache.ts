import type { QueryClient } from '@tanstack/react-query'
import { artworkQuery } from './artwork-query'

/**
 * D75: covers that scroll into view are already there. A picture is asked for and decoded before its tile is
 * on screen, the decoded pictures are kept, and while one is still on its way the tile shows the picture's
 * own colour (or a steady colour made from its name) instead of black.
 */

const urls = new WeakMap<ArrayBuffer, string>()
/** The addresses in use, the least recently used first, each with the bytes it was made from. */
const live = new Map<string, WeakRef<ArrayBuffer>>()
/**
 * How many addresses are kept. Each holds a copy of its picture in the browser, so they are not unlimited: this
 * is a few screens of covers, and a picture past it gets a new address (and a new decode) if it comes back.
 */
export const KEEP_URLS = 400
const revoke =
  typeof FinalizationRegistry === 'function'
    ? new FinalizationRegistry<string>((url) => {
        live.delete(url)
        URL.revokeObjectURL(url)
      })
    : null

/**
 * One address for a picture's bytes, the same every time it is asked for. The browser keeps a decoded picture
 * under its address, so a tile that comes back (or is drawn again) shows at once instead of decoding again. An
 * address is let go when the bytes are (the query cache lets them go five minutes after the last tile), or when
 * more than `KEEP_URLS` newer ones have been used.
 */
export function coverUrl(data: ArrayBuffer, type = 'image/png'): string {
  let url = urls.get(data)
  if (url) {
    // In use again: the newest.
    const ref = live.get(url)
    if (ref) {
      live.delete(url)
      live.set(url, ref)
    }
    return url
  }
  url = URL.createObjectURL(new Blob([data], { type }))
  urls.set(data, url)
  revoke?.register(data, url, data)
  live.set(url, new WeakRef(data))
  while (live.size > KEEP_URLS) {
    const oldest = live.keys().next().value
    if (oldest === undefined) break
    const bytes = live.get(oldest)?.deref()
    live.delete(oldest)
    if (bytes) {
      urls.delete(bytes)
      revoke?.unregister(bytes)
    }
    URL.revokeObjectURL(oldest)
  }
  return url
}

/** For tests: how many addresses are in use. */
export function urlCount() {
  return live.size
}

/** How many decoded pictures are kept. A screen shows about forty; this is a few screens. */
export const KEEP_DECODED = 160
const decoded = new Map<string, HTMLImageElement>()

/** Holds a decoded picture, the oldest let go first. */
function keep(key: string, image: HTMLImageElement) {
  decoded.delete(key)
  decoded.set(key, image)
  while (decoded.size > KEEP_DECODED) {
    const oldest = decoded.keys().next().value
    if (oldest === undefined) break
    decoded.delete(oldest)
  }
}

/** For tests: whether a decoded picture is held for this key, and how many are. */
export function decodedCount() {
  return decoded.size
}
export function isDecoded(key: string) {
  return decoded.has(key)
}

/**
 * Decodes a picture now, so that it paints at once when its tile arrives, keeps it, and learns its colour for
 * the next time it is on its way. Nothing here can fail a tile: a picture that cannot be decoded is simply
 * not kept.
 */
export async function keepDecoded(key: string, data: ArrayBuffer) {
  if (typeof Image === 'undefined' || data.byteLength === 0) return
  const image = new Image()
  image.src = coverUrl(data)
  try {
    if (typeof image.decode === 'function') await image.decode()
  } catch {
    return
  }
  keep(key, image)
  const colour = averageColour(image)
  if (colour) rememberColour(key, colour)
}

/** One picture asked for now (through its four-at-a-time queue) and decoded, under the key its tile will use. */
function warm(
  client: QueryClient,
  key: string,
  query: ReturnType<typeof artworkQuery>,
) {
  if (decoded.has(key)) return
  void client
    .prefetchQuery(query)
    .then(() => {
      const data = client.getQueryData<ArrayBuffer>(['artwork', key])
      if (data) return keepDecoded(key, data)
    })
    .catch(() => {})
}

/** The artwork for these games' covers, asked for now (four at a time, behind what is on screen) and decoded. */
export function warmCovers(client: QueryClient, ids: string[]) {
  for (const id of new Set(ids)) warm(client, id, artworkQuery(id))
}

/** Pictures fetched ahead for a page that is open, and for how many lists. */
const ahead = new Map<string, number>()

/**
 * The same for pictures that are not in the library: a Store list's, asked for by address, in list order, the
 * moment the list is here (before its tiles are on screen), so a tile paints its picture at once and its colour
 * is known for the next time. The answer is called when the list is left: what has not arrived, and nothing
 * else wants, is no longer fetched.
 */
export function warmPictures(
  client: QueryClient,
  urls: (string | null | undefined)[],
) {
  const wanted = [...new Set(urls)].filter((url): url is string => Boolean(url))
  for (const url of wanted) {
    ahead.set(url, (ahead.get(url) ?? 0) + 1)
    warm(client, url, artworkQuery(null, url))
  }
  return () => {
    for (const url of wanted) {
      const left = (ahead.get(url) ?? 1) - 1
      if (left > 0) ahead.set(url, left)
      else ahead.delete(url)
    }
    // After this change of page is done: the next list may want the same pictures.
    setTimeout(() => {
      for (const url of wanted)
        if (!ahead.has(url))
          void client.cancelQueries({
            queryKey: ['artwork', url],
            exact: true,
            predicate: (query) => query.getObserversCount() === 0,
          })
    }, 0)
  }
}

// ---- The colour a picture stands in as, while it is on its way --------------------------------------------

const COLOURS_KEY = 'sh-cover-colours'
/** The colours remembered between runs; the oldest go first. */
export const KEEP_COLOURS = 3000
let colours: Map<string, string> | null = null
let saving: ReturnType<typeof setTimeout> | null = null

function loadColours() {
  if (colours) return colours
  colours = new Map()
  try {
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(COLOURS_KEY) ?? '{}',
    )
    if (stored && typeof stored === 'object')
      for (const [id, colour] of Object.entries(stored))
        if (typeof colour === 'string' && /^#[0-9a-f]{6}$/i.test(colour))
          colours.set(id, colour)
  } catch {
    // Storage may be unavailable or hold something else; the colours are then learnt again.
  }
  return colours
}

function rememberColour(id: string, colour: string) {
  const known = loadColours()
  known.delete(id)
  known.set(id, colour)
  while (known.size > KEEP_COLOURS) {
    const oldest = known.keys().next().value
    if (oldest === undefined) break
    known.delete(oldest)
  }
  if (saving) clearTimeout(saving)
  saving = setTimeout(() => {
    saving = null
    try {
      window.localStorage.setItem(
        COLOURS_KEY,
        JSON.stringify(Object.fromEntries(known)),
      )
    } catch {
      // Not saved: they are learnt again on the next run.
    }
  }, 1000)
}

/**
 * The picture's own colour, from a small copy of it: the average, weighted towards the colourful parts so
 * that a dark frame or a white title does not decide it, and darkened a little so it sits quietly under the
 * title. Null when the picture cannot be read (no canvas).
 */
export function averageColour(image: CanvasImageSource): string | null {
  const canvas = document.createElement('canvas')
  canvas.width = 8
  canvas.height = 12
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return null
  try {
    context.drawImage(image, 0, 0, 8, 12)
    return colourOfPixels(context.getImageData(0, 0, 8, 12).data)
  } catch {
    return null
  }
}

/**
 * What a logo needs to stay readable on any panel: whether a good part of it is dark, and whether a good part is
 * light. Both false when the picture cannot be read (no canvas).
 */
export function logoTones(image: CanvasImageSource) {
  const canvas = document.createElement('canvas')
  canvas.width = 64
  canvas.height = 32
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return { dark: false, light: false }
  try {
    context.drawImage(image, 0, 0, 64, 32)
    const pixels = context.getImageData(0, 0, 64, 32).data
    let seen = 0
    let dark = 0
    let light = 0
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3]! < 128) continue
      const tone =
        0.2126 * pixels[i]! + 0.7152 * pixels[i + 1]! + 0.0722 * pixels[i + 2]!
      seen++
      if (tone < 80) dark++
      if (tone > 185) light++
    }
    return { dark: dark > seen / 5, light: light > seen / 5 }
  } catch {
    return { dark: false, light: false }
  }
}

/** The weighted average of RGBA pixels, as `#rrggbb`. Pure, so it can be tested on known pixels. */
export function colourOfPixels(pixels: ArrayLike<number>): string {
  let r = 0
  let g = 0
  let b = 0
  let weight = 0
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const [pr, pg, pb, alpha] = [
      pixels[i]!,
      pixels[i + 1]!,
      pixels[i + 2]!,
      pixels[i + 3]!,
    ]
    if (alpha < 16) continue
    const spread = Math.max(pr, pg, pb) - Math.min(pr, pg, pb)
    // Every pixel counts, the colourful ones more.
    const w = 1 + spread / 32
    r += pr * w
    g += pg * w
    b += pb * w
    weight += w
  }
  if (weight === 0) return '#20222a'
  const quiet = 0.78
  const hex = (sum: number) =>
    Math.round(Math.min(255, (sum / weight) * quiet))
      .toString(16)
      .padStart(2, '0')
  return `#${hex(r)}${hex(g)}${hex(b)}`
}

/** A steady colour made from a name: the same name always gets the same, muted and dark. */
export function colourFromName(name: string): string {
  let hash = 5381
  for (let i = 0; i < name.length; i++)
    hash = (hash * 33 + name.charCodeAt(i)) | 0
  return `hsl(${Math.abs(hash) % 360} 26% 22%)`
}

/**
 * What a cover shows while its picture is on its way: the picture's own colour when it has been seen before,
 * else a steady colour made from its id (or, with none, its title). Never black.
 */
export function placeholderColour(
  ids: (string | null | undefined)[],
  title: string,
): string {
  const known = loadColours()
  for (const id of ids) {
    const colour = id ? known.get(id) : undefined
    if (colour) return colour
  }
  return colourFromName(ids.find(Boolean) ?? title)
}

/** For tests: forget what has been learnt (the saved colours too, when `storage` is set). */
export function resetCoverCache(storage = false) {
  decoded.clear()
  live.clear()
  colours = null
  if (saving) clearTimeout(saving)
  saving = null
  if (storage) window.localStorage.removeItem(COLOURS_KEY)
}
