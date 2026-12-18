import type {
  DetectedEmulator,
  EmulatorPreset,
  EmulatorProfile,
  EmulatorProfileInput,
} from '@/lib/emulation-ipc'

/** A system a ROM folder can hold, with the emulators and RetroArch cores that play it. */
export interface GameSystem {
  id: string
  name: string
  /** Two or three letters for the folder's tile. */
  short: string
  extensions: string[]
  /** Standalone emulators (preset ids) that play it. */
  emulators: string[]
  /** RetroArch cores (file names without `_libretro.dll`) that play it. */
  cores: string[]
}

export const SYSTEMS: GameSystem[] = [
  {
    // PS3 games are folders: each game folder (PARAM.SFO) is one game, booted through its EBOOT.BIN.
    id: 'playstation-3',
    name: 'PlayStation 3',
    short: 'PS3',
    extensions: ['bin'],
    emulators: ['rpcs3'],
    cores: [],
  },
  {
    id: 'playstation-2',
    name: 'PlayStation 2',
    short: 'PS2',
    extensions: ['iso', 'chd', 'cso', 'zso', 'bin', 'cue', 'gz'],
    emulators: ['pcsx2'],
    cores: ['pcsx2', 'lrps2'],
  },
  {
    id: 'playstation',
    name: 'PlayStation',
    short: 'PS1',
    extensions: ['cue', 'chd', 'iso', 'm3u', 'pbp'],
    emulators: ['duckstation'],
    cores: ['swanstation', 'mednafen_psx_hw', 'mednafen_psx', 'pcsx_rearmed'],
  },
  {
    id: 'psp',
    name: 'PSP',
    short: 'PSP',
    extensions: ['iso', 'cso', 'pbp'],
    emulators: ['ppsspp'],
    cores: ['ppsspp'],
  },
  {
    id: 'gamecube',
    name: 'GameCube',
    short: 'GC',
    extensions: ['iso', 'gcm', 'rvz', 'ciso', 'gcz'],
    emulators: ['dolphin'],
    cores: ['dolphin'],
  },
  {
    id: 'wii',
    name: 'Wii',
    short: 'Wii',
    extensions: ['iso', 'rvz', 'wbfs', 'wad'],
    emulators: ['dolphin'],
    cores: ['dolphin'],
  },
  {
    id: 'wii-u',
    name: 'Wii U',
    short: 'WiU',
    extensions: ['rpx', 'wud', 'wux', 'wua'],
    emulators: ['cemu'],
    cores: [],
  },
  {
    id: 'nintendo-64',
    name: 'Nintendo 64',
    short: 'N64',
    extensions: ['z64', 'n64', 'v64', 'zip'],
    emulators: [],
    cores: ['mupen64plus_next', 'parallel_n64'],
  },
  {
    id: 'nintendo-ds',
    name: 'Nintendo DS',
    short: 'NDS',
    extensions: ['nds', 'zip'],
    emulators: [],
    cores: ['melondsds', 'melonds', 'desmume'],
  },
  {
    id: 'game-boy-advance',
    name: 'Game Boy Advance',
    short: 'GBA',
    extensions: ['gba', 'zip', '7z'],
    emulators: ['mgba'],
    cores: ['mgba', 'vba_next', 'vbam'],
  },
  {
    id: 'game-boy',
    name: 'Game Boy and Game Boy Color',
    short: 'GB',
    extensions: ['gb', 'gbc', 'zip', '7z'],
    emulators: ['mgba'],
    cores: ['gambatte', 'sameboy', 'mgba'],
  },
  {
    id: 'snes',
    name: 'Super Nintendo',
    short: 'SN',
    extensions: ['sfc', 'smc', 'zip'],
    emulators: [],
    cores: ['snes9x', 'bsnes'],
  },
  {
    id: 'nes',
    name: 'NES',
    short: 'NES',
    extensions: ['nes', 'zip'],
    emulators: [],
    cores: ['mesen', 'nestopia', 'fceumm'],
  },
  {
    id: 'mega-drive',
    name: 'Mega Drive / Genesis',
    short: 'MD',
    extensions: ['md', 'gen', 'smd', 'bin', 'zip'],
    emulators: [],
    cores: ['genesis_plus_gx', 'picodrive'],
  },
]

const CORE_NAMES: Record<string, string> = {
  pcsx2: 'LRPS2',
  lrps2: 'LRPS2',
  swanstation: 'SwanStation',
  mednafen_psx_hw: 'Beetle PSX HW',
  mednafen_psx: 'Beetle PSX',
  pcsx_rearmed: 'PCSX ReARMed',
  ppsspp: 'PPSSPP',
  dolphin: 'Dolphin',
  mupen64plus_next: 'Mupen64Plus',
  parallel_n64: 'ParaLLEl N64',
  melondsds: 'melonDS DS',
  melonds: 'melonDS',
  desmume: 'DeSmuME',
  mgba: 'mGBA',
  vba_next: 'VBA Next',
  vbam: 'VBA-M',
  gambatte: 'Gambatte',
  sameboy: 'SameBoy',
  snes9x: 'Snes9x',
  bsnes: 'bsnes',
  mesen: 'Mesen',
  nestopia: 'Nestopia',
  fceumm: 'FCEUmm',
  genesis_plus_gx: 'Genesis Plus GX',
  picodrive: 'PicoDrive',
}

/** Which systems each standalone emulator plays (RetroArch: "Many systems"). */
export function systemsOf(presetId: string) {
  return SYSTEMS.filter((system) => system.emulators.includes(presetId))
}

export function systemName(id: string) {
  return SYSTEMS.find((system) => system.id === id)?.name ?? id
}

export function systemShort(id: string) {
  return (
    SYSTEMS.find((system) => system.id === id)?.short ??
    id
      .replace(/[^a-z0-9]/gi, '')
      .slice(0, 3)
      .toUpperCase()
  )
}

export function coreName(core: string) {
  return (
    CORE_NAMES[core] ??
    core
      .split('_')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ')
  )
}

export function samePath(a: string, b: string) {
  return (
    a.replace(/\//g, '\\').toLowerCase() ===
    b.replace(/\//g, '\\').toLowerCase()
  )
}

export function folderOf(path: string) {
  const index = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return index > 0 ? path.slice(0, index) : path
}

export function fileStem(path: string) {
  const name = path.slice(
    Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1,
  )
  return name.replace(/\.exe$/i, '')
}

/** One way to play a system: a standalone emulator, a RetroArch core, or a profile set up by hand. */
export interface PlayOption {
  key: string
  label: string
  /** The profile to use when it already exists. */
  profileId: string | null
  /** The profile to create when it does not. */
  create: EmulatorProfileInput | null
}

/** Launch options for a RetroArch core: `-L "<core dll>" "{rom}"`, backslashes doubled for the parser. */
function coreArguments(executable: string, core: string) {
  const dll = `${folderOf(executable)}\\cores\\${core}_libretro.dll`
  return `-L "${dll.replace(/\\/g, '\\\\')}" "{rom}"`
}

/**
 * The ways this PC can play a system: the emulators found or added that play it, each RetroArch core
 * for it, and any profile already set up for the system by hand. Nothing is saved here.
 */
export function playOptions(
  system: GameSystem | undefined,
  systemId: string,
  emulators: DetectedEmulator[],
  profiles: EmulatorProfile[],
  presets: EmulatorPreset[],
): PlayOption[] {
  const options: PlayOption[] = []
  const used = new Set<string>()
  const existing = (executable: string, args: string) =>
    profiles.find(
      (profile) =>
        profile.platform === systemId &&
        samePath(profile.executablePath, executable) &&
        profile.argumentTemplate === args,
    )
  for (const emulator of emulators) {
    const preset = presets.find((item) => item.id === emulator.presetId)
    if (!preset || !system) continue
    if (emulator.presetId === 'retroarch') {
      for (const core of system.cores.filter((core) =>
        emulator.cores.includes(core),
      )) {
        const args = coreArguments(emulator.executablePath, core)
        const profile = existing(emulator.executablePath, args)
        if (profile) used.add(profile.id)
        options.push({
          key: `retroarch:${core}:${emulator.executablePath}`,
          label: `RetroArch · ${coreName(core)} core`,
          profileId: profile?.id ?? null,
          create: profile
            ? null
            : {
                id: null,
                name: `RetroArch · ${coreName(core)}`,
                presetKind: 'retroarch',
                platform: system.id,
                executablePath: emulator.executablePath,
                argumentTemplate: args,
                workingDirectory: null,
                supportedExtensions: system.extensions,
              },
        })
      }
    } else if (system.emulators.includes(emulator.presetId)) {
      const profile = existing(emulator.executablePath, preset.argumentTemplate)
      if (profile) used.add(profile.id)
      options.push({
        key: `${emulator.presetId}:${emulator.executablePath}`,
        label: preset.name,
        profileId: profile?.id ?? null,
        create: profile
          ? null
          : {
              id: null,
              name:
                systemsOf(preset.id).length > 1
                  ? `${preset.name} · ${system.name}`
                  : preset.name,
              presetKind: preset.id,
              platform: system.id,
              executablePath: emulator.executablePath,
              argumentTemplate: preset.argumentTemplate,
              workingDirectory: null,
              supportedExtensions: system.extensions,
            },
      })
    }
  }
  for (const profile of profiles)
    if (profile.platform === systemId && !used.has(profile.id))
      options.push({
        key: `profile:${profile.id}`,
        label: profile.name,
        profileId: profile.id,
        create: null,
      })
  return options
}
