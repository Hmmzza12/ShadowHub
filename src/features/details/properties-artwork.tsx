import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useVariantArt } from '@/features/artwork/variant-art'
import { artPickerIpc, type PickerKind } from '@/lib/art-picker-ipc'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { artworkPicker } from '@/features/artwork/artwork-store'
import type { LibraryItem } from '@/lib/ipc'
import { metadataIpc, type GameDetails } from '@/lib/metadata-ipc'
import { Btn, Pane } from './properties-kit'

const KINDS: readonly (readonly [PickerKind, string, string])[] = [
  ['cover', 'Cover', '2 / 3'],
  ['wide', 'Wide', '92 / 43'],
  ['hero', 'Background', '16 / 9'],
  ['logo', 'Logo', '16 / 7'],
  ['icon', 'Icon', '1 / 1'],
  ['square', 'Square', '1 / 1'],
]

/** A Wide or Square pick (they live apart from the four supplied kinds). */
function VariantSlot({
  gameId,
  kind,
}: {
  gameId: string
  kind: 'wide' | 'square'
}) {
  const url = useVariantArt(gameId, kind)
  return url ? (
    <img className="sh-pw__slot-image" src={url} alt="" decoding="async" />
  ) : (
    <span className="sh-pw__empty">Default</span>
  )
}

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
    onSettled: () => {
      refresh()
      void client.invalidateQueries({ queryKey: ['artwork'] })
    },
  })
  const credits = useQuery({
    queryKey: ['artwork', 'credits', game.id],
    queryFn: () => artPickerIpc.credits(game.id),
    retry: false,
  })
  const variants = useQuery({
    queryKey: ['artwork', 'variants', 'both', game.id],
    queryFn: async () => {
      const [wide, square] = await Promise.all([
        artPickerIpc.variantGames('wide'),
        artPickerIpc.variantGames('square'),
      ])
      return wide.includes(game.id) || square.includes(game.id)
    },
    retry: false,
  })
  const own =
    KINDS.some(([kind]) => picture(kind)?.manual) || variants.data === true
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
          const variant = kind === 'wide' || kind === 'square' ? kind : null
          return (
            <button
              key={kind}
              type="button"
              className="sh-pw__slot"
              style={{ aspectRatio: ratio }}
              aria-label={`Change the ${label.toLowerCase()} of ${game.title}`}
              onClick={() => artworkPicker.open(game, kind)}
            >
              {variant ? (
                <VariantSlot gameId={game.id} kind={variant} />
              ) : art ? (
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
        <Btn tone="primary" onClick={() => artworkPicker.open(game)}>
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
      {credits.data?.length ? (
        <ul className="sh-pw__credits" aria-label="Artwork credits">
          {credits.data.map((credit) => (
            <li key={credit.kind}>
              <b>{KINDS.find(([kind]) => kind === credit.kind)?.[1]}</b>{' '}
              {credit.artistName
                ? `Art by ${credit.artistName} · SteamGridDB`
                : 'Art from SteamGridDB'}
              {credit.animatedPath ? ' · Animated' : ''}
            </li>
          ))}
        </ul>
      ) : null}
      {reset.isError ? (
        <p role="alert" className="sh-pw__error">
          The pictures could not be reset.
        </p>
      ) : null}
    </Pane>
  )
}
