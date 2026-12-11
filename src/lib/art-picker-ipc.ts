import { invoke } from '@tauri-apps/api/core'

export type PickerKind = 'cover' | 'hero' | 'logo' | 'icon'

/** One picture the artwork picker offers for a kind (D102). */
export interface PickerCandidate {
  /** Where it comes from: the Steam store (no key needed). */
  source: 'steam'
  /** The game on that source whose picture it is. */
  title: string
  /** Its address on the source's own picture host. */
  url: string
  /** It is the picture in use now. */
  current: boolean
}

export const artPickerIpc = {
  candidates: (gameId: string, kind: PickerKind, term: string | null) =>
    invoke<PickerCandidate[]>('art_picker_candidates', { gameId, kind, term }),
  applyUrl: (gameId: string, kind: PickerKind, url: string) =>
    invoke<void>('art_picker_apply_url', { gameId, kind, url }),
  /** A picture pasted from the clipboard. */
  applyBytes: (gameId: string, kind: PickerKind, bytes: Uint8Array) =>
    invoke<void>('art_picker_apply_bytes', bytes, {
      headers: { 'x-game-id': gameId, 'x-kind': kind },
    }),
}
