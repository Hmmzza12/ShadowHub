import type {
  PickerKind,
  SgdbImage,
  StoreImage,
  WebImage,
} from '@/lib/art-picker-ipc'

/** Each kind's card shape, the same in every source: Background is a page header's 96 : 31. */
export const KIND_RATIO: Record<PickerKind, string> = {
  cover: '2 / 3',
  wide: '92 / 43',
  hero: '96 / 31',
  logo: '16 / 9',
  icon: '1 / 1',
  square: '1 / 1',
}

/** A picture the person chose in the artwork picker: Steam's, the game's own store's, SteamGridDB's or the web's. */
export type Chosen =
  | { from: 'steam'; url: string }
  | { from: 'store'; url: string; image: StoreImage }
  | { from: 'sgdb'; image: SgdbImage }
  | { from: 'web'; image: WebImage }

/** One card's key, for its "Can't use this one" message. */
export function pickKey(pick: Chosen) {
  switch (pick.from) {
    case 'sgdb':
      return `sgdb:${pick.image.id}`
    case 'web':
      return `web:${pick.image.image}`
    default:
      return `${pick.from}:${pick.url}`
  }
}

/** The words added to the game's name for a web search, per kind. */
export const KIND_WORDS: Record<PickerKind, string> = {
  cover: 'cover',
  wide: 'banner',
  hero: 'background',
  logo: 'logo',
  icon: 'icon',
  square: 'square cover',
}

/** The size from which a picture counts as HD for each kind (width, height). */
export const KIND_HD: Record<PickerKind, readonly [number, number]> = {
  cover: [600, 900],
  wide: [920, 430],
  hero: [1920, 620],
  logo: [800, 0],
  icon: [256, 256],
  square: [512, 512],
}

export const STYLE_NAMES: Record<string, string> = {
  alternate: 'Alternate',
  blurred: 'Blurred',
  white_logo: 'White logo',
  material: 'Material',
  no_logo: 'No logo',
  official: 'Official',
  white: 'White',
  black: 'Black',
  custom: 'Custom',
}
