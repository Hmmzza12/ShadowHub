import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { MediaEditor } from '@/features/library/media-editor'
import type { LibraryItem } from '@/lib/ipc'
import { metadataIpc, type GameDetails } from '@/lib/metadata-ipc'

const KINDS = [
  ['cover', 'Cover', '2 / 3'],
  ['hero', 'Background', '16 / 9'],
  ['logo', 'Logo', '16 / 7'],
  ['icon', 'Icon', '1 / 1'],
] as const

/**
 * D96: the game's four pictures as they are now, with "Change artwork…" (the media editor: a picture of your own
 * or one a store supplied, until the picker of the next round) and "Reset to automatic" (back to what a store or
 * launcher supplied). A line says where the pictures came from.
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
        ? 'Found automatically on the Steam store · matched by name'
        : `Found automatically · ${cover.attribution}`
  return (
    <>
      <div className="sh-props__art">
        {KINDS.map(([kind, label, ratio]) => {
          const art = picture(kind)
          return (
            <figure
              key={kind}
              className="sh-props__slot"
              style={{ aspectRatio: ratio }}
            >
              {art ? (
                <CachedArtwork
                  id={art.id}
                  alt={`${label} of ${game.title}`}
                  className="sh-props__slot-image"
                  fallback={<span className="sh-props__empty">None</span>}
                />
              ) : (
                <span className="sh-props__empty">None</span>
              )}
              <figcaption>{label.toUpperCase()}</figcaption>
            </figure>
          )
        })}
      </div>
      <div className="sh-props__row">
        <Button onClick={() => setEditing(true)}>Change artwork…</Button>
        <Button
          variant="secondary"
          disabled={!own || reset.isPending}
          onClick={() => reset.mutate()}
        >
          Reset to automatic
        </Button>
      </div>
      <p className="sh-props__source">
        <i aria-hidden="true" />
        {source}
      </p>
      {reset.isError ? (
        <p role="alert" className="sh-props__error">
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
    </>
  )
}
