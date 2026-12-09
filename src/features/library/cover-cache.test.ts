import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { metadataIpc } from '@/lib/metadata-ipc'
import {
  KEEP_DECODED,
  KEEP_URLS,
  colourFromName,
  colourOfPixels,
  coverUrl,
  decodedCount,
  isDecoded,
  keepDecoded,
  placeholderColour,
  resetCoverCache,
  urlCount,
  warmCovers,
} from './cover-cache'

/** D75: covers that scroll into view are already there. */
const bytes = (size = 8) => new ArrayBuffer(size)

/** Pixels of one flat colour, 8 x 12 like the small copy the colour is read from. */
const flat = (r: number, g: number, b: number, a = 255) =>
  Array.from({ length: 8 * 12 }, () => [r, g, b, a]).flat()

/** A canvas that holds the given pixels, and an Image that decodes at once. */
function stubDecoding(pixels: number[] | null) {
  class FakeImage {
    src = ''
    decode = vi.fn(() => Promise.resolve())
  }
  vi.stubGlobal('Image', FakeImage)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((
    kind: string,
  ) =>
    kind === '2d' && pixels
      ? {
          drawImage: vi.fn(),
          getImageData: () => ({ data: pixels }),
        }
      : null) as never)
}

beforeEach(() => resetCoverCache(true))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('the address of a picture', () => {
  it('is the same every time the same bytes are drawn, and another for other bytes', () => {
    const create = vi.spyOn(URL, 'createObjectURL')
    const a = bytes(8)
    const first = coverUrl(a)
    expect(coverUrl(a)).toBe(first)
    expect(create).toHaveBeenCalledTimes(1)
    expect(coverUrl(bytes(8))).not.toBe(first)
    expect(create).toHaveBeenCalledTimes(2)
  })

  it('is kept for the most recent covers only: the oldest is let go, and has a new address if it comes back', () => {
    const revoked = vi.spyOn(URL, 'revokeObjectURL')
    const oldest = bytes(8)
    const oldestUrl = coverUrl(oldest)
    for (let n = 0; n < KEEP_URLS; n++) coverUrl(bytes(8))
    expect(urlCount()).toBe(KEEP_URLS)
    expect(revoked).toHaveBeenCalledWith(oldestUrl)
    expect(coverUrl(oldest)).not.toBe(oldestUrl)
  })

  it('counts drawing a picture again as using it, so a cover on screen is the last to go', () => {
    const revoked = vi.spyOn(URL, 'revokeObjectURL')
    const shown = bytes(8)
    const shownUrl = coverUrl(shown)
    const others = Array.from({ length: KEEP_URLS - 1 }, () => bytes(8))
    const urlsOfOthers = others.map((data) => coverUrl(data))
    // Drawn again (a tile re-rendering): now the newest.
    expect(coverUrl(shown)).toBe(shownUrl)
    coverUrl(bytes(8))
    // The one that went is the oldest of the others, not the one on screen.
    expect(revoked).toHaveBeenCalledTimes(1)
    expect(revoked).toHaveBeenCalledWith(urlsOfOthers[0])
    expect(coverUrl(shown)).toBe(shownUrl)
  })
})

describe('the colour a picture stands in as', () => {
  it('is the average of its pixels, a little darker, as #rrggbb', () => {
    // 255 · 0.78 = 199 = c7.
    expect(colourOfPixels(flat(255, 0, 0))).toBe('#c70000')
    expect(colourOfPixels(flat(100, 150, 200))).toBe('#4e759c')
  })

  it('counts the colourful pixels more than the grey ones, so a dark frame does not decide it', () => {
    const grey = [10, 10, 10, 255]
    const blue = [30, 60, 220, 255]
    const mostlyGrey = [...Array(9).fill(grey), blue].flat()
    const colour = colourOfPixels(mostlyGrey)
    const channel = (from: number) =>
      Number.parseInt(colour.slice(from, from + 2), 16)
    // A plain average would be (12, 15, 31) darkened: nearly black. The colourful pixel counts for more.
    expect(channel(5)).toBeGreaterThan(channel(1))
    expect(channel(5)).toBeGreaterThan(channel(3))
    expect(channel(5)).toBeGreaterThan(0x30)
  })

  it('leaves out transparent pixels, and is a dark slate for a picture with none', () => {
    expect(colourOfPixels([...flat(255, 0, 0, 0), ...flat(0, 255, 0)])).toBe(
      '#00c700',
    )
    expect(colourOfPixels([])).toBe('#20222a')
    expect(colourOfPixels(flat(5, 5, 5, 0))).toBe('#20222a')
  })

  it('is a steady muted colour made from the name when the picture has never been seen, and never black', () => {
    const a = colourFromName('cover-1')
    expect(colourFromName('cover-1')).toBe(a)
    expect(colourFromName('cover-2')).not.toBe(a)
    expect(a).toMatch(/^hsl\(\d{1,3} 26% 22%\)$/)
    expect(placeholderColour([null, undefined], 'Ashen Gate')).toBe(
      colourFromName('Ashen Gate'),
    )
    expect(placeholderColour(['cover-1'], 'Anything')).toBe(a)
  })

  it('is learnt from the picture once it has been decoded, kept between runs, and used first', async () => {
    vi.useFakeTimers()
    stubDecoding(flat(0, 100, 200))
    await keepDecoded('cover-9', bytes())
    const learnt = colourOfPixels(flat(0, 100, 200))
    expect(placeholderColour(['cover-9'], 'T')).toBe(learnt)
    // The first id that has been seen wins over a made-up colour.
    expect(placeholderColour(['unseen', 'cover-9'], 'T')).toBe(learnt)
    // Saved a moment later, and read back by a run that starts without it in memory.
    await vi.advanceTimersByTimeAsync(1100)
    expect(
      JSON.parse(window.localStorage.getItem('sh-cover-colours')!),
    ).toEqual({ 'cover-9': learnt })
    resetCoverCache()
    expect(placeholderColour(['cover-9'], 'T')).toBe(learnt)
  })

  it('is made up when the picture cannot be read (no canvas), and a broken store is no problem', async () => {
    stubDecoding(null)
    await keepDecoded('cover-8', bytes())
    expect(placeholderColour(['cover-8'], 'T')).toBe(colourFromName('cover-8'))
    window.localStorage.setItem('sh-cover-colours', '{ not json')
    resetCoverCache()
    expect(placeholderColour(['cover-8'], 'T')).toBe(colourFromName('cover-8'))
  })
})

describe('decoded pictures are kept', () => {
  it('holds the most recent ones and lets the oldest go', async () => {
    stubDecoding(null)
    for (let n = 0; n < KEEP_DECODED + 5; n++)
      await keepDecoded(`cover-${n}`, bytes())
    expect(decodedCount()).toBe(KEEP_DECODED)
    expect(isDecoded('cover-0')).toBe(false)
    expect(isDecoded('cover-4')).toBe(false)
    expect(isDecoded('cover-5')).toBe(true)
    expect(isDecoded(`cover-${KEEP_DECODED + 4}`)).toBe(true)
  })

  it('does not keep a picture that cannot be decoded, and does not fail the tile', async () => {
    class BrokenImage {
      src = ''
      decode = () => Promise.reject(new Error('broken'))
    }
    vi.stubGlobal('Image', BrokenImage)
    await expect(keepDecoded('bad', bytes())).resolves.toBeUndefined()
    expect(isDecoded('bad')).toBe(false)
    await expect(keepDecoded('empty', bytes(0))).resolves.toBeUndefined()
    expect(isDecoded('empty')).toBe(false)
  })
})

describe('asking for covers ahead of time', () => {
  it('asks for each once, keeps it decoded, and asks for nothing that is decoded already', async () => {
    stubDecoding(null)
    const image = vi
      .spyOn(metadataIpc, 'image')
      .mockImplementation(async () => bytes(16))
    const client = new QueryClient()
    warmCovers(client, ['a', 'b', 'a', 'c'])
    await vi.waitFor(() => expect(isDecoded('c')).toBe(true))
    expect(image.mock.calls.map(([id]) => id).sort()).toEqual(['a', 'b', 'c'])
    expect(isDecoded('a')).toBe(true)
    expect(isDecoded('b')).toBe(true)
    // Again: nothing more is asked for.
    warmCovers(client, ['a', 'b', 'c'])
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(image).toHaveBeenCalledTimes(3)
  })

  it('shares the answer with a tile that asks for the same picture, and survives one that fails', async () => {
    stubDecoding(null)
    const image = vi
      .spyOn(metadataIpc, 'image')
      .mockImplementation(async (id: string) => {
        if (id === 'gone') throw new Error('no such picture')
        return bytes(16)
      })
    const client = new QueryClient()
    warmCovers(client, ['gone', 'ok'])
    await vi.waitFor(() => expect(isDecoded('ok')).toBe(true))
    expect(isDecoded('gone')).toBe(false)
    // The warmed picture is in the cache under the tile's own key.
    expect(client.getQueryData(['artwork', 'ok'])).toBeInstanceOf(ArrayBuffer)
    expect(image).toHaveBeenCalledWith('ok')
    // The failed one is retried on its own schedule; stop it so nothing is left running.
    client.clear()
  })
})
