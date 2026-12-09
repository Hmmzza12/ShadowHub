import { describe, expect, it } from 'vitest'
import { declarations, property, readCss } from '@/test/css-rules'

const px = (value: string | undefined) => Number.parseFloat(value ?? 'NaN')

/**
 * D73: the Settings list's rows are the library sidebar's rows: left-aligned (icon, a 12 px gap, the
 * name), one line each, and the same hover and active bar. Read from the stylesheets, in every theme.
 */
const base = readCss('src/index.css')
const settings = readCss('src/features/settings/settings.css')
const shell = readCss('src/components/shell/shell.css')
const studio = readCss('src/features/appearance/studio.css')
const aurora = readCss('src/features/appearance/aurora-orbit.css')

const library = (suffix = '') => declarations(shell, `.sh-nav-item${suffix}`)
const list = (suffix = '') =>
  declarations(settings, `.sh-settings__item${suffix}`)

describe('the Settings list', () => {
  it('left-aligns every row: the icon, a 12 px gap, then the name, from one left edge', () => {
    const row = list()
    // `space-between` put the name at the far end of the row, away from its icon.
    expect(property(row, 'justify-content')).toBe('flex-start')
    expect(property(row, 'gap')).toBe('12px')
    expect(property(row, 'text-align')).toBe('left')
    // The icon is a box of its own, the same width for every glyph.
    const icon = declarations(settings, '.sh-settings__icon')
    expect(property(icon, 'width')).toBe('20px')
    expect(property(icon, 'flex')).toBe('none')
  })

  it('is wide enough for "Save Guard & Discord" and its PREVIEW chip on one line, with room to spare', () => {
    // Measured in Edge (the engine of the app's window) at 100 to 200 % display scaling, in the app's font, in
    // px: the name at 14 px, weight 600 (the open row, the wider one), and the chip's word at 9 px, weight 600.
    const NAME_OPEN = 138.2
    const CHIP_WORD = 37.4
    const width = px(
      property(declarations(base, ':root'), '--sh-settings-nav-width'),
    )
    const row = list()
    const nav = declarations(settings, '.sh-settings__nav')
    const chip = declarations(settings, '.sh-settings__tag')
    const chipBorder = 2 * px(/border:\s*(\d+)px/.exec(chip)![1])
    const [, padding] = /padding:\s*0 (\d+)px/.exec(chip)!
    const letterSpacing =
      px(property(chip, 'letter-spacing')) * 9 * 'PREVIEW'.length
    const needs =
      NAME_OPEN +
      px(property(declarations(settings, '.sh-settings__text'), 'gap')) +
      CHIP_WORD +
      2 * px(padding) +
      chipBorder +
      letterSpacing
    // What a row has for its name and chip: the list less its border, its own padding, the row's padding, the
    // icon and the gap after it.
    const has =
      width -
      1 -
      2 * px(/padding:\s*\d+px (\d+)px/.exec(nav)![1]) -
      2 * px(/padding:\s*0 (\d+)px/.exec(row)![1]) -
      px(property(declarations(settings, '.sh-settings__icon'), 'width')) -
      px(property(row, 'gap'))
    // A few px of room, so that a font a hair wider still does not end the name in an ellipsis.
    expect(has - needs).toBeGreaterThanOrEqual(4)
    // And the list is not wider than it has to be: the page next to it keeps its room.
    expect(has - needs).toBeLessThan(16)
  })

  it("is a row like the library sidebar's: 32 px, 9 px corners, the same padding and type", () => {
    for (const name of [
      'min-height',
      'padding',
      'border-radius',
      'font-size',
      'color',
    ])
      expect(property(list(), name), name).toBe(property(library(), name))
  })

  it('keeps a name on one line, cut with an ellipsis, and never pushes the PREVIEW chip out', () => {
    const label = declarations(settings, '.sh-settings__label')
    expect(label).toContain('white-space: nowrap')
    expect(label).toContain('overflow: hidden')
    expect(label).toContain('text-overflow: ellipsis')
    expect(label).toContain('min-width: 0')
    // The text box shrinks (min-width: 0), the chip does not.
    expect(declarations(settings, '.sh-settings__text')).toContain(
      'min-width: 0',
    )
    expect(declarations(settings, '.sh-settings__tag')).toContain('flex: none')
  })

  it("hovers and marks the open row as the library sidebar's rows do", () => {
    for (const [suffix, properties] of [
      [':hover', ['color', 'background']],
      ["[aria-current='page']", ['background', 'color', 'font-weight']],
      [
        "[aria-current='page']::before",
        [
          'top',
          'bottom',
          'left',
          'width',
          'border-radius',
          'background',
          'box-shadow',
        ],
      ],
    ] as const)
      for (const name of properties)
        expect(property(list(suffix), name), `${suffix} ${name}`).toBe(
          property(library(suffix), name),
        )
    // The icon turns to the accent colour on the open row, like the library's.
    expect(
      property(
        declarations(
          settings,
          ".sh-settings__item[aria-current='page'] .sh-settings__icon",
        ),
        'color',
      ),
    ).toBe(
      property(
        declarations(
          shell,
          ".sh-nav-item[aria-current='page'] .sh-nav-item__icon",
        ),
        'color',
      ),
    )
    // Without motion the bar has no glow, there as here.
    expect(
      declarations(
        settings,
        ":root[data-motion='off'] .sh-settings__item[aria-current='page']::before",
      ),
    ).toContain('box-shadow: none')
  })

  it("gives Studio and Aurora the open row's look they give the library's", () => {
    // Studio: one rule for both (blue wash, flat bar).
    for (const part of ['', '::before'])
      expect(
        declarations(
          studio,
          `:root[data-theme='studio'] .sh-settings__item[aria-current='page']${part}`,
        ),
      ).toBe(
        declarations(
          studio,
          `:root[data-theme='studio'] .sh-nav-item[aria-current='page']${part}`,
        ),
      )
    // Aurora: pills, a wash and no bar, in both lists.
    for (const suffix of [
      '',
      "[aria-current='page']",
      "[aria-current='page']::before",
    ]) {
      const a = declarations(
        aurora,
        `:root[data-theme='aurora'] .sh-nav-item${suffix}`,
      )
      const b = declarations(
        aurora,
        `:root[data-theme='aurora'] .sh-settings__item${suffix}`,
      )
      for (const name of ['border-radius', 'background', 'display'])
        expect(property(b, name), `${suffix} ${name}`).toBe(property(a, name))
    }
  })
})
