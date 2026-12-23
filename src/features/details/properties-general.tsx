import { useMutation, useQueryClient } from '@tanstack/react-query'
import { librarySelection } from '@/features/library/selection'
import { LIBRARY_COUNTS_QUERY_KEY } from '@/lib/collections-ipc'
import type { LibraryItem } from '@/lib/ipc'
import { metadataIpc, type GameDetails } from '@/lib/metadata-ipc'
import { useOpenFolder } from './open-folder'
import { GameFile } from './properties-game-file'
import { Btn, Field, Pane, Row, Section, Toggle } from './properties-kit'

function message(error: unknown, fallback: string) {
  return typeof error === 'string' ? error : fallback
}

/** General (design 04 v2): the name, where the game lives, the game file, hiding it and favouriting it. */
export function GeneralTab({
  game,
  details,
  revision,
  folder,
}: {
  game: LibraryItem
  details: GameDetails | undefined
  revision: number
  folder: string | null | undefined
}) {
  const client = useQueryClient()
  const openFolder = useOpenFolder(game)
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['metadata'] })
    void client.invalidateQueries({ queryKey: ['library'] })
    void client.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
  }
  const rename = useMutation({
    mutationFn: (value: string | null) =>
      metadataIpc.correct(
        game.id,
        'title',
        value === null ? null : JSON.stringify(value),
        revision,
      ),
    onSuccess: refresh,
  })
  const collection = details?.collection
  const set = useMutation({
    mutationFn: (patch: { hidden?: boolean; favorite?: boolean }) =>
      metadataIpc.collection(
        {
          gameId: game.id,
          favorite:
            patch.favorite ?? collection?.favorite ?? game.favorite ?? false,
          status: collection?.status ?? null,
          updatedAt: collection?.updatedAt ?? 0,
          hidden: patch.hidden ?? collection?.hidden ?? game.hidden ?? false,
        },
        revision,
      ),
    onSuccess: () => librarySelection.hold(game.id),
    onSettled: refresh,
  })
  const hidden = collection?.hidden ?? game.hidden ?? false
  const favorite = collection?.favorite ?? game.favorite ?? false
  const name = details?.title ?? game.title
  return (
    <Pane title="General" description="Name, game file and where it lives.">
      <Section label="Name and folder">
        <Row title="Name" hint="Kept even if the store renames the game.">
          <Field
            label="Game name"
            value={name}
            maxLength={512}
            onCommit={(text) => {
              if (text) rename.mutate(text)
            }}
          />
          <Btn disabled={rename.isPending} onClick={() => rename.mutate(null)}>
            Use store name
          </Btn>
        </Row>
        <Row
          title="Folder"
          hint={
            <span className="sh-pw__path">
              {folder === undefined
                ? 'Looking…'
                : (folder ?? 'No folder SHADOW HUB can open')}
            </span>
          }
        >
          <Btn disabled={!folder} onClick={() => void openFolder()}>
            Open folder
          </Btn>
        </Row>
      </Section>
      <GameFile game={game} folder={folder} />
      <Section label="In the library">
        <Row
          title="Hide this game"
          hint="Stays on this PC, shown under Hidden games."
        >
          <Toggle
            label="Hide this game"
            on={hidden}
            disabled={set.isPending}
            onChange={(on) => set.mutate({ hidden: on })}
          />
        </Row>
        <Row title="Favorite">
          <Toggle
            label="Favorite"
            on={favorite}
            disabled={set.isPending}
            onChange={(on) => set.mutate({ favorite: on })}
          />
        </Row>
      </Section>
      {[rename.error, set.error].filter(Boolean).map((error, at) => (
        <p key={at} role="alert" className="sh-pw__error">
          {message(error, 'That could not be saved. Try again.')}
        </p>
      ))}
    </Pane>
  )
}
