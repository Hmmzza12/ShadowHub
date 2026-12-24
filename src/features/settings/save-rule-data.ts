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

/** What of a folder is backed up, in words. */
export function filterWords(filters: SaveFilters = NO_FILTERS) {
  const only = [...filters.extensions, ...filters.include]
  return (
    (only.length ? `only ${only.join(', ')}` : 'everything in it') +
    (filters.exclude.length ? `, not ${filters.exclude.join(', ')}` : '')
  )
}
