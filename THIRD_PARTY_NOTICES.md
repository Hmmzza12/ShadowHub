# Third-party notices

SHADOW HUB includes the following third-party material.

## Kenney Input Prompts (CC0)

- **What:** controller button glyphs in `src/assets/pad-glyphs/` (DualSense, DualShock 4 and Xbox
  face buttons, bumpers, triggers, View / Menu / Create / Share / Options, D-pad and left stick).
- **Source:** "Input Prompts" 1.5A by Kenney, https://kenney.nl/assets/input-prompts
  (downloaded 2026-11-05, `kenney_input-prompts_1.5.zip`, SHA-256
  `ac2fcf599080b0f3ba2d174c9474db6df1a0e96ff0662580e2da79a122ab78a1`).
- **Licence:** Creative Commons Zero (CC0 1.0), https://creativecommons.org/publicdomain/zero/1.0/.
  The original licence file is kept as `src/assets/pad-glyphs/LICENSE-Kenney-Input-Prompts.txt`.
- **Changes:** only the glyphs we use are bundled. Each keeps Kenney's geometry but is recoloured
  (a dark button with a light edge and the symbol in the device's colour) by
  `scripts/pad-glyphs/make_glyphs.py`. No console logos (PlayStation logo, Xbox Guide button) are
  included.
- Thank you, Kenney (www.kenney.nl).
