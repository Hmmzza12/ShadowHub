import type { PadButton, PadModel } from './pad-info'

/**
 * Bundled controller glyphs, generated from Kenney's Input Prompts 1.5A (CC0; see
 * THIRD_PARTY_NOTICES.md) and recoloured per device. Only the glyphs used here are bundled.
 */
export type GlyphRole = PadButton | 'dpad' | 'leftStick' | 'rightStick'

const files = import.meta.glob<string>('../../assets/pad-glyphs/*/*.svg', {
  eager: true,
  import: 'default',
  query: '?url',
})

export function glyphUrl(model: PadModel, role: GlyphRole) {
  return files[`../../assets/pad-glyphs/${model}/${role}.svg`] ?? ''
}
