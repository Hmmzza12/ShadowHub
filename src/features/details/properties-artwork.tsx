import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { MediaEditor } from '@/features/library/media-editor'
import type { LibraryItem } from '@/lib/ipc'
import { metadataIpc, type GameDetails } from '@/lib/metadata-ipc'
import { Btn, Pane } from './properties-kit'

const KINDS = [
  ['cover', 'Cover', '2 / 3'],
  ['hero', 'Background', '16 / 9'],
  ['logo', 'Logo', '16 / 7'],
  ['icon', 'Icon', '1 / 1'],
] as const

/**
 * D96: the game's four pictures as they are now (a click on one changes it), "Change artwork…" (the media editor: a
 * picture of your own or one a store supplied) and "Reset to automatic" (back to what a store or launcher
 * supplied). A line says where the pictures came from.
 */
export function ArtworkTab({
  game,
  details,
}: {
  game: LibraryItem
  details: GameDetails | undefined
}) {
  const client = useQueryClient()
  const [editing, setEditing] = useState(false)
  const picture = (kind: string) =>
    details?.artwork.find((art) => art.kind === kind && art.selected)
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['metadata'] })
    void client.invalidateQueries({ queryKey: ['library'] })
  }
  const reset = useMutation({
    mutationFn: async () => {
      for (const [kind] of KINDS) await metadataIpc.resetArtwork(game.id, kind)
    },
    onSettled: refresh,
  })
  const own = KINDS.some(([kind]) => picture(kind)?.manual)
  const cover = picture('cover')
  const source = !cover
    ? 'No pictures yet: the title tile is drawn instead.'
    : cover.manual
      ? 'Your own picture, with the rest found automatically.'
      : cover.attribution === 'Steam store'
        ? 'Found automatically on the Steam store'
        : `Found automatically · ${cover.attribution}`
  return (
    <Pane
      title="Artwork"
      description="Click a picture to change it. Your picks are never replaced by refreshes."
    >
      <div className="sh-pw__slots">
        {KINDS.map(([kind, label, ratio]) => {
          const art = picture(kind)
          return (
            <button
              key={kind}
              type="button"
              className="sh-pw__slot"
              style={{ aspectRatio: ratio }}
              aria-label={`Change the ${label.toLowerCase()} of ${game.title}`}
              onClick={() => setEditing(true)}
            >
              {art ? (
                <CachedArtwork
                  id={art.id}
                  alt=""
                  className="sh-pw__slot-image"
                  fallback={<span className="sh-pw__empty">None</span>}
                />
              ) : (
                <span className="sh-pw__empty">None</span>
              )}
              <span className="sh-pw__slot-k">{label.toUpperCase()}</span>
              <span className="sh-pw__slot-ed">Change</span>
            </button>
          )
        })}
      </div>
      <div className="sh-pw__actions">
        <Btn tone="primary" onClick={() => setEditing(true)}>
          Change artwork…
        </Btn>
        <Btn disabled={!own || reset.isPending} onClick={() => reset.mutate()}>
          Reset to automatic
        </Btn>
        <span className="sh-pw__ok">
          <i aria-hidden="true" />
          {source}
        </span>
      </div>
      {reset.isError ? (
        <p role="alert" className="sh-pw__error">
          The pictures could not be reset.
        </p>
      ) : null}
      {editing ? (
        <MediaEditor
          gameId={game.id}
          title={game.title}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </Pane>
  )
}
