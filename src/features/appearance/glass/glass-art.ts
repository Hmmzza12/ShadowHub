import { metadataIpc } from '@/lib/metadata-ipc'
import {
  ART_HEIGHT,
  ART_WIDTH,
  blurPixels,
  brightness,
  type Pixels,
} from './glass-model'

/** One game's art, blurred once into a small picture: where to draw it, and how bright it is. */
export interface GlassArt {
  url: string
  brightness: number
}

const KEEP = 16
const cache = new Map<string, Promise<GlassArt | null>>()

/** Whether this window renders in software (no GPU): Glass then stays solid. */
export function isSoftwareRendering(): boolean {
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl') as WebGLRenderingContext | null
    if (!gl) return false
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    if (!info) return false
    const renderer = String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))
    return /swiftshader|software|basic render|llvmpipe/i.test(renderer)
  } catch {
    return false
  }
}

async function render(artId: string): Promise<GlassArt | null> {
  const bytes = await metadataIpc.image(artId)
  if (!bytes || bytes.byteLength === 0) return null
  const bitmap = await createImageBitmap(
    new Blob([bytes], { type: 'image/png' }),
  )
  try {
    const canvas = document.createElement('canvas')
    canvas.width = ART_WIDTH
    canvas.height = ART_HEIGHT
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) return null
    // The browser's own downscale makes the small picture; the blur softens what is left.
    context.drawImage(bitmap, 0, 0, ART_WIDTH, ART_HEIGHT)
    const image = context.getImageData(0, 0, ART_WIDTH, ART_HEIGHT)
    const blurred: Pixels = blurPixels(image)
    context.putImageData(
      new ImageData(new Uint8ClampedArray(blurred.data), ART_WIDTH, ART_HEIGHT),
      0,
      0,
    )
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/png'),
    )
    if (!blob) return null
    return { url: URL.createObjectURL(blob), brightness: brightness(blurred) }
  } finally {
    bitmap.close()
  }
}

/** The blurred art of a game's background (or cover), made once and kept; none when it cannot be made. */
export function glassArt(artId: string): Promise<GlassArt | null> {
  const known = cache.get(artId)
  if (known) return known
  const made = render(artId).catch(() => null)
  cache.set(artId, made)
  // Only the latest few are kept; an older one's picture is let go.
  if (cache.size > KEEP) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) {
      const old = cache.get(oldest)
      cache.delete(oldest)
      void old?.then((art) => art && URL.revokeObjectURL(art.url))
    }
  }
  return made
}
