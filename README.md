# SHADOW HUB

One library for every game you play on your Windows PC, and a couch mode for the TV.

SHADOW HUB finds your games from several stores, folders and emulators and puts them in one place. It
backs up your saves, tracks your play time and achievements, and works with a controller. Everything on
this page is free, and none of it needs a SHADOW HUB account.

**It's a beta.** Expect bugs, and please [report them](CONTRIBUTING.md).

<!-- SCREENSHOT PLACEHOLDER 1: the library. Use made-up games or art you own. -->
<!-- SCREENSHOT PLACEHOLDER 2: Shadow Mode on a TV. -->
<!-- SCREENSHOT PLACEHOLDER 3: a game's page with saves and achievements. -->

_Screenshots are coming._

## What works today

- **One library.** Finds installed games from Steam, Epic Games, GOG, EA, Ubisoft Connect and Battle.net.
  Add your own Steam key to see the Steam games you haven't installed too.
- **Any other game.** Add a game by hand, or let SHADOW HUB look through your game folders.
- **Emulators.** Ready-made setups for RetroArch, PCSX2, Dolphin, DuckStation, PPSSPP, mGBA, Cemu and RPCS3.
  You bring the emulator and the games.
- **Shadow Mode.** A full-screen view with big tiles, made for a TV and a controller.
- **Save backups on your PC.** Once a game's save folder is set, a backup after you play, a safety copy before
  every restore, and a way to put all your saves back to an earlier date.
- **Achievements.** Steam, RetroAchievements and RPCS3 trophies, or tick them off yourself.
- **Play time and stats.** What you played and when, a year in review, and how much disk space games use.
- **Store page.** Browse Steam's lists, see Epic's free games and keep a wishlist of Steam games.
- **Artwork.** Covers, logos and backgrounds. SteamGridDB and IGDB work with your own keys.

Use games you own.

## Install

<!-- DOWNLOAD PLACEHOLDER: link the installer on the Releases page and its SHA-256. -->

_The download link is coming with the first public release._

It runs on 64-bit Windows and installs for your user only. The installer isn't signed yet, so Windows may
warn you before it opens. Only download it from this repository's Releases page.

Uninstalling keeps your library folder, because it holds your play time and save backups.

## Themes

Four themes come with the app: **Obsidian**, **Aurora**, **Studio** and **Glass**. You can also import a
custom theme in Settings › Appearance.

## Privacy

- No crash reports and no usage data.
- Your library, play time and save backups stay on your PC.
- The app contacts other services for pictures, game details and store pages, such as Steam and Epic Games.
  Those services see your IP address, like any website you visit.
- Public achievement lists come from SHADOW HUB's own server, hosted on Cloudflare. The app sends the game's
  Steam app number and your Windows language, and the server sees your IP address. No account, game names or
  play history are sent.
- That server doesn't save your IP address. When it has to ask Steam for a list, it keeps a code made from the
  address, to share the limit fairly. The code is deleted within 3 hours, and from Cloudflare's backups after
  7 days. The lists are kept for about 37 days at most and say nothing about you.
- Your own keys are kept in Windows Credential Manager and sent only to the service they belong to.

Settings › Privacy & diagnostics lists every service, what it is sent and when.

## Cloud

SHADOW HUB Cloud is an optional paid service for syncing saves and your library between PCs. It isn't open
yet. Its server code is in [`cloud/`](cloud). Everything that runs on your own PC stays free.

## Build from source

You need 64-bit Windows with:

- [Node.js](https://nodejs.org/) 24.14 or a later 24 version
- [Rust](https://rustup.rs/) (stable) and the other
  [Tauri requirements for Windows](https://tauri.app/start/prerequisites/): Microsoft C++ Build Tools and WebView2

In the project's folder:

```powershell
npm ci
npm run tauri dev
```

To make an installer:

```powershell
npm run tauri -- build
```

A build you make yourself has no Cloud address, so sign-in and Cloud stay off.

To run the tests:

```powershell
npm test
```

```powershell
cargo test --manifest-path src-tauri/Cargo.toml
```

## Community

- [Discord](https://discord.gg/WGrCmgpsEG): help, bug reports and what's coming
- [Reddit](https://www.reddit.com/r/ShadowHUBLAUNCHER/): r/ShadowHUBLAUNCHER
- [Report a bug or share an idea](CONTRIBUTING.md)
- [Report a security problem](SECURITY.md) privately

## Licence

Copyright © 2026 SHADOW (Hamza).

The code is free software under the [GNU Affero General Public License, version 3](LICENSE) (AGPL-3.0). If you
change it and share it, or run a changed copy as a service for others, you must offer them your source code
under the same licence.

**The name and logo are not covered by the code licence.** You may use them to talk about SHADOW HUB and in
unchanged copies of it. If you publish a changed version, give it your own name and logo.

Other people's work in SHADOW HUB is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Store names and
marks belong to their owners. SHADOW HUB is not affiliated with or endorsed by any of them.
