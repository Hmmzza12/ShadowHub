import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Btn } from '@/features/details/properties-kit'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { artPickerIpc, type PickerKind } from '@/lib/art-picker-ipc'
import type { LibraryItem } from '@/lib/ipc'
import { STYLE_NAMES, type Chosen } from './pick'
import { useObjectUrl } from './variant-art'
import { WebThumb } from './web-panel'

/**
 * The large preview a card opens: the picture as Apply would keep it (converted by the backend, so a picture that
 * cannot be used says why before anything is saved), who made it, its size, likes and badges. A Background is shown
 * as the game page's header with the game's logo on it; a Logo over the game's background; an Icon at the sizes the
 * library draws it. Apply keeps it; Back (Esc, B) returns to the cards.
 */
export function PickPreview({
  game,
  kind,
  pick,
  failed,
  busy,
  inUse = false,
  tv,
  onApply,
  onBack,
  onFailed,
}: {
  game: LibraryItem
  kind: PickerKind
  pick: Chosen
  failed?: string
  busy: boolean
  /** The picture already in use for this kind: said calmly, and Apply is off. */
  inUse?: boolean
  tv: boolean
  onApply: () => void
  onBack: () => void
  onFailed: (reason: string) => void
}) {
  const image = pick.from === 'sgdb' ? pick.image : null
  const web = pick.from === 'web' ? pick.image : null
  // An animated picture is previewed by its still; Apply keeps the moving original too.
  const url = image
    ? image.animated
      ? image.thumb
      : image.url
    : web
      ? web.image
      : pick.from === 'steam' || pick.from === 'store'
        ? pick.url
        : ''
  const thumb = image ? image.thumb : url
  const full = useQuery({
    queryKey: ['art-picker', 'preview', pick.from === 'web', kind, url],
    // A web picture is downloaded from the public internet only (and not stored until applied).
    queryFn: () =>
      web
        ? artPickerIpc.webPreview(kind, url)
        : artPickerIpc.preview(kind, url),
    staleTime: Infinity,
    gcTime: 60_000,
    retry: false,
  })
  const src = useObjectUrl(full.data, 'image/png')
  const [kept, setKept] = useState<{
    url: string
    w: number
    h: number
  } | null>(null)
  const size = kept?.url === src ? kept : null
  // The backend's reason is a plain string.
  const error: unknown = full.error
  const reason =
    failed ??
    (full.isError
      ? typeof error === 'string'
        ? error
        : 'This picture could not be opened.'
      : undefined)

  // The card shows the same reason once the preview could not be made.
  const told = useRef<string | null>(null)
  useEffect(() => {
    if (full.isError && reason && told.current !== reason) {
      told.current = reason
      onFailed(reason)
    }
  }, [full.isError, reason, onFailed])

  // Apply has the focus, so A (or Enter) applies once the picture is seen; Back when it cannot be used.
  const panel = useRef<HTMLElement>(null)
  useEffect(() => {
    panel.current
      ?.querySelector<HTMLElement>(
        reason ? '[data-pv-back]' : '[data-pv-apply]',
      )
      ?.focus({ preventScroll: true })
  }, [reason])

  const picture = src ? (
    <img
      src={src}
      alt=""
      draggable={false}
      onLoad={(event) =>
        setKept({
          url: src,
          w: event.currentTarget.naturalWidth,
          h: event.currentTarget.naturalHeight,
        })
      }
    />
  ) : web ? (
    <span className="sh-pv__thumb">
      <WebThumb url={web.thumb} />
    </span>
  ) : (
    <CachedArtwork
      preview={thumb}
      alt=""
      className="sh-pv__thumb"
      fallback={null}
    />
  )

  const sized = image ?? web ?? (pick.from === 'store' ? pick.image : null)
  const original =
    sized && sized.width > 0 && sized.height > 0
      ? `${sized.width} × ${sized.height}`
      : null
  const keptText = size ? `${size.w} × ${size.h}` : null

  return (
    <section
      ref={panel}
      className="sh-pv"
      data-kind={kind}
      aria-label="Preview"
      aria-busy={full.isPending || undefined}
    >
      <div className="sh-pv__stage" data-kind={kind}>
        {kind === 'hero' ? (
          <div className="sh-pv__header">
            {picture}
            <span className="sh-pv__shade" aria-hidden="true" />
            <span className="sh-pv__logo">
              <CachedArtwork
                id={game.logoId}
                alt={game.title}
                fallback={<b className="sh-pv__title">{game.title}</b>}
              />
            </span>
          </div>
        ) : kind === 'logo' ? (
          <div className="sh-pv__header sh-pv__header--logo">
            {game.heroId ? (
              <CachedArtwork
                id={game.heroId}
                alt=""
                className="sh-pv__behind"
                fallback={null}
              />
            ) : null}
            <span className="sh-pv__shade" aria-hidden="true" />
            <span className="sh-pv__logo sh-pv__logo--big">{picture}</span>
          </div>
        ) : kind === 'icon' ? (
          <div className="sh-pv__icons">
            <span className="sh-pv__icon sh-pv__icon--256">{picture}</span>
            {src ? (
              <span className="sh-pv__sizes" aria-hidden="true">
                <img src={src} alt="" width={64} height={64} />
                <img src={src} alt="" width={32} height={32} />
              </span>
            ) : null}
          </div>
        ) : (
          <div className="sh-pv__plain">{picture}</div>
        )}
        {full.isPending ? (
          <span role="status" className="sh-pv__loading">
            Loading the full picture…
          </span>
        ) : null}
      </div>

      <div className="sh-pv__info">
        <h4>
          {image
            ? 'SteamGridDB'
            : web
              ? 'From the web'
              : pick.from === 'store'
                ? pick.image.store
                : 'Steam store'}
        </h4>
        {web ? (
          <p className="sh-pv__artist">
            <span>
              From <b>{web.domain}</b>
            </span>
          </p>
        ) : null}
        {pick.from === 'store' ? (
          <p className="sh-pv__artist">
            <span>{pick.image.label}</span>
          </p>
        ) : null}
        {image?.artist ? (
          <p className="sh-pv__artist">
            {image.avatar ? (
              <CachedArtwork
                preview={image.avatar}
                alt=""
                className="sh-sgdb__avatar"
                fallback={null}
              />
            ) : null}
            <span>
              by <b>{image.artist}</b>
            </span>
          </p>
        ) : null}
        <dl className="sh-pv__facts">
          {original ? (
            <>
              <dt>Size</dt>
              <dd>{original}</dd>
            </>
          ) : null}
          {keptText && keptText !== original ? (
            <>
              <dt>{original ? 'Kept at' : 'Size'}</dt>
              <dd>{keptText}</dd>
            </>
          ) : null}
          {image && image.upvotes > 0 ? (
            <>
              <dt>Likes</dt>
              <dd>▲ {image.upvotes}</dd>
            </>
          ) : null}
          {image?.style ? (
            <>
              <dt>Style</dt>
              <dd>{STYLE_NAMES[image.style] ?? image.style}</dd>
            </>
          ) : null}
        </dl>
        {image && (image.animated || image.hd) ? (
          <p className="sh-pv__badges">
            {image.hd ? <span className="sh-sgdb__badge">HD</span> : null}
            {image.animated ? (
              <span className="sh-sgdb__badge sh-sgdb__badge--anim">
                Animated
              </span>
            ) : null}
          </p>
        ) : null}
        {image?.animated ? (
          <p className="sh-pv__note">
            Shown still here. It moves where animated artwork is on.
          </p>
        ) : null}
        {web ? (
          <p className="sh-pv__note">
            Downloaded when you apply it, and kept on this PC only. Check you
            may use it.
          </p>
        ) : null}
        {kind === 'hero' ? (
          <p className="sh-pv__note">
            As the top of the game&apos;s page, with its logo.
          </p>
        ) : null}
        {reason ? (
          <p role="alert" className="sh-pv__fail">
            Can&apos;t use this one: {reason}
          </p>
        ) : null}
        {inUse && !reason ? (
          <p className="sh-pv__note" role="status">
            In use: this is the picture shown now.
          </p>
        ) : null}
        <div className="sh-pv__actions">
          <Btn
            data-pv-apply
            tone="primary"
            disabled={busy || !!reason || inUse}
            onClick={onApply}
          >
            {busy ? 'Applying…' : 'Apply'}
          </Btn>
          <Btn data-pv-back onClick={onBack}>
            {tv ? 'Back' : 'Back (Esc)'}
          </Btn>
        </div>
      </div>
    </section>
  )
}
