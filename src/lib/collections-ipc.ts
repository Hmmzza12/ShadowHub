import { invoke } from '@tauri-apps/api/core'

/** A named list of games the user made. Statuses (Wanted, Backlog…) are separate. */
export interface UserCollection {
  id: string
  name: string
  /** Games in the collection that are not hidden. */
  gameCount: number
  createdAt: number
  updatedAt: number
}

export const COLLECTIONS_QUERY_KEY = ['collections'] as const
export const LIBRARY_COUNTS_QUERY_KEY = ['library-counts'] as const

export const collectionsIpc = {
  list: () => invoke<UserCollection[]>('list_collections'),
  /** The ids of the collections a game is in. */
  ofGame: (gameId: string) =>
    invoke<string[]>('game_collection_ids', { gameId }),
  create: (name: string) =>
    invoke<UserCollection>('create_collection', { name }),
  rename: (id: string, name: string) =>
    invoke<UserCollection>('rename_collection', { id, name }),
  remove: (id: string) => invoke<void>('delete_collection', { id }),
  addGames: (id: string, gameIds: string[]) =>
    invoke<UserCollection>('add_to_collection', { id, gameIds }),
  removeGames: (id: string, gameIds: string[]) =>
    invoke<UserCollection>('remove_from_collection', { id, gameIds }),
}
