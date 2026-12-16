import { CachedArtwork } from '@/features/library/cached-artwork'
import type { PickerKind, StoreImage } from '@/lib/art-picker-ipc'
import { KIND_RATIO } from './pick'

/**
 * The artwork picker's Store tab: the official pictures the game's own store publishes (Epic's launcher catalog,
 * GOG's public product images), the ones that suit this kind.
 */
export function StorePanel({
  kind,
  images,
  chosen,
  failed,
  onChoose,
}: {
  kind: PickerKind
  images: StoreImage[]
  chosen: string | null
  /** Why a card cannot be used, by `store:<url>`. */
  failed: Record<string, string>
  onChoose: (image: StoreImage) => void
}) {
  const here = images.filter((image) => image.kind === kind)
  if (here.length === 0)
    return (
      <p className="sh-ap__note">
        The store has no picture of this kind. Try SteamGridDB or the web.
      </p>
    )
  return (
    <div
      className="sh-ap__grid"
      data-kind={kind}
      role="group"
      aria-label="Pictures from the game's store"
    >
      {here.map((image) => {
        const reason = failed[`store:${image.url}`]
        return (
          <button
            key={image.url}
            type="button"
            className="sh-ap__opt"
            style={{ aspectRatio: KIND_RATIO[kind] }}
            aria-pressed={chosen === image.url}
            aria-label={`${image.store}: ${image.label}${reason ? `, can't use this one: ${reason}` : ''}`}
            onClick={() => onChoose(image)}
          >
            <CachedArtwork
              preview={image.url}
              alt=""
              className="sh-ap__image"
              skeleton
              fallback={<span className="sh-ap__none">No picture</span>}
            />
            {reason ? (
              <span className="sh-ap__fail">
                Can&apos;t use this one: {reason}
              </span>
            ) : (
              <span className="sh-ap__meta">
                {image.store} · {image.label}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}
