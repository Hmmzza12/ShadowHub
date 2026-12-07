import {
  buttonName,
  type PadButton,
  type PadModel,
} from '@/features/controller/pad-info'
import { glyphUrl, type GlyphRole } from '@/features/controller/pad-glyphs'
import './pad-key.css'

/**
 * One controller button drawn like the real pad (D27, updated 2026-11-05): DualSense light
 * symbols, DualShock 4 coloured symbols, Xbox coloured letters, all on dark buttons. The glyph is
 * decorative; its name is read out instead. Never a console logo or the PS / Guide button.
 */
export function PadKey({
  model,
  button,
}: {
  model: PadModel
  button: PadButton | 'dpad' | 'leftStick' | 'rightStick'
}) {
  const name =
    button === 'dpad'
      ? 'D-pad'
      : button === 'leftStick'
        ? 'Left stick'
        : button === 'rightStick'
          ? 'Right stick'
          : buttonName(model, button)
  return (
    <span className="sh-pad-key" data-model={model} data-button={button}>
      <img
        className="sh-pad-key__glyph"
        src={glyphUrl(model, button as GlyphRole)}
        alt=""
        draggable={false}
      />
      <span className="sr-only">{name}</span>
    </span>
  )
}
