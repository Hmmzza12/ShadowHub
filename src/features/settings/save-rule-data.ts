import type { SaveFilters } from '@/lib/save-ipc'

/** What a new save profile starts from: a chosen folder, or the folders something found. */
export interface NewProfile {
  name: string
  roots: { path: string; filters?: SaveFilters }[]
}

export const NO_FILTERS: SaveFilters = {
  extensions: [],
  include: [],
  exclude: [],
}

/** The line the JSON stops being valid at, or null when it can be read. */
export function badJsonLine(text: string): number | null {
  try {
    JSON.parse(text)
    return null
  } catch (error) {
    const message = String(error)
    const line = /line (\d+)/.exec(message)
    if (line) return Number(line[1])
    const position = /position (\d+)/.exec(message)
    // "Unexpected end": the last line.
    return text.slice(0, position ? Number(position[1]) : undefined).split('\n')
      .length
  }
}
