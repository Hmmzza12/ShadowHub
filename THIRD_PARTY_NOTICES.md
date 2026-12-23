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

## Simple Icons (CC0)

- **What:** the store marks in the sidebar's Stores section, on library tiles and on a game's page (Steam,
  Epic Games, GOG, Ubisoft, EA, Battle.net, itch.io), from the `simple-icons` package, version 16.40.0
  (https://simpleicons.org, https://github.com/simple-icons/simple-icons).
- **Licence:** Creative Commons Zero (CC0 1.0). Each mark is used exactly as the package supplies it, in one
  colour, never recoloured or redrawn.
- **Trademarks:** the marks belong to their owners and appear only to name the store a game comes from;
  SHADOW HUB is not affiliated with or endorsed by any of them. Console and platform logos are not used. Xbox
  shows a letter, because the package no longer has its mark.

## Howler.js (MIT)

- **What:** the audio library that plays SHADOW HUB's interface sounds (`howler` 2.2.4,
  https://howlerjs.com/).
- **Licence:** MIT, copyright 2013–2020 James Simpson and GoldFire Studios.
- **The sounds:** the 31 sounds in `src/assets/sounds/` (one file, `sprite.webm`, with an `.mp3` fallback and a
  map, `sprite.json`) are original: they were synthesised for SHADOW HUB, so no licence has to be tracked for
  them. The launch and intro sounds (`launch-sprite.webm` and `.mp3`) are SHADOW HUB's own too.
