import { manualIpc } from '@/lib/manual-ipc'
import { saveError, saveIpc, type SaveFilters } from '@/lib/save-ipc'

/** A folder the person chose, and what SHADOW HUB's check said about it before anything is approved. */
export interface ChosenFolder {
  path: string
  /** Why it can't be used, in words; null when it can. */
  refused: string | null
  holds: { fileCount: number; bytes: number } | null
}

const EVERYTHING: SaveFilters = { extensions: [], include: [], exclude: [] }

export async function checkFolder(
  gameId: string,
  path: string,
  filters: SaveFilters = EVERYTHING,
  beside: string[] = [],
): Promise<ChosenFolder> {
  try {
    const holds = await saveIpc.checkFolder(gameId, { path, filters }, beside)
    return { path, refused: null, holds }
  } catch (error) {
    return { path, refused: saveError(error), holds: null }
  }
}

/** Windows' folder dialog, then the check right away. Null when the person closed the dialog. */
export async function chooseFolder(
  gameId: string,
  title: string,
  filters?: SaveFilters,
  beside?: string[],
): Promise<ChosenFolder | null> {
  const path = await manualIpc.pickFolder(title)
  return path ? checkFolder(gameId, path, filters, beside) : null
}
