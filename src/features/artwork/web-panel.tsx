import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Btn, Field } from '@/features/details/properties-kit'
import {
  artPickerIpc,
  webError,
  type PickerKind,
  type WebImage,
} from '@/lib/art-picker-ipc'
import type { LibraryItem } from '@/lib/ipc'
import { KIND_HD, KIND_RATIO, KIND_WORDS } from './pick'
import { useObjectUrl } from './variant-art'

/**
 * The artwork picker's Web tab: an image search the person starts. Opening the tab runs "<game> <kind>" (also in
 * Shadow Mode); on the desktop the words can be changed and searched again. Results show the provider's thumbnail,
 * the site, the size and an HD badge; the full picture is downloaded only when one is picked, and kept on this PC
 * only. When no provider answers, the same search can be opened in the browser, and a picture or link can still be
 * dropped on the picker or pasted.
 */
export function WebPanel({
  game,
  kind,
  tv,
  chosen,
  failed,
  onChoose,
  onNeedsDesktop,
}: {
  game: LibraryItem
  kind: PickerKind
  tv: boolean
  chosen: string | null
  /** Why a card cannot be used, by `web:<image>`. */
  failed: Record<string, string>
  onChoose: (image: WebImage) => void
  onNeedsDesktop: () => void
}) {
  const initial = `${game.title} ${KIND_WORDS[kind]}`
  const [query, setQuery] = useState(initial)
  // Another kind searches for its own words.
  const [lastKind, setLastKind] = useState(kind)
  if (lastKind !== kind) {
    setLastKind(kind)
    setQuery(initial)
  }
  const found = useQuery({
    queryKey: ['web', 'search', query],
    queryFn: () => artPickerIpc.webSearch(query),
    staleTime: 10 * 60_000,
    retry: false,
  })
  const results = found.data ?? []
  return (
    <div className="sh-sgdb sh-web">
      <div className="sh-ap__bar">
        {tv ? (
          <>
            <span className="sh-web__query">{query}</span>
            <Btn onClick={onNeedsDesktop}>Change search…</Btn>
          </>
        ) : (
          <Field
            label="Search the web for pictures"
            value={query}
            placeholder={initial}
            maxLength={200}
            onCommit={(text) => setQuery(text.trim() || initial)}
          />
        )}
        {tv ? null : (
          <Btn
            tone="primary"
            disabled={found.isFetching}
            onClick={() => void found.refetch()}
          >
            Search
          </Btn>
        )}
      </div>
      <p className="sh-ap__note sh-web__privacy">
        SafeSearch is on. A picture you pick is downloaded then and kept on this
        PC only.
      </p>
      {found.isPending ? (
        <p role="status" className="sh-ap__note">
          Searching the web…
        </p>
      ) : null}
      {found.isError ? (
        <div role="alert" className="sh-sgdb__nokey sh-web__down">
          <b>{webError(found.error)}</b>
          <p>
            Open the same search in your browser, then drop a picture or its
            link on this window, or copy a link and use Paste in My files.
          </p>
          <div className="sh-ap__r">
            <Btn
              tone="primary"
              onClick={() =>
                tv ? onNeedsDesktop() : void artPickerIpc.webOpenSearch(query)
              }
            >
              Open in browser ↗
            </Btn>
            <Btn onClick={() => void found.refetch()}>Try again</Btn>
          </div>
        </div>
      ) : null}
      {found.isSuccess && results.length === 0 ? (
        <p className="sh-ap__note">Nothing found. Try other words.</p>
      ) : null}
      <div
        className="sh-ap__grid sh-sgdb__grid"
        data-kind={kind}
        role="group"
        aria-label="Pictures from the web"
        aria-busy={found.isFetching || undefined}
      >
        {results.map((image) => (
          <WebCard
            key={image.image}
            image={image}
            kind={kind}
            chosen={chosen === image.image}
            failed={failed[`web:${image.image}`]}
            onChoose={() => onChoose(image)}
          />
        ))}
      </div>
    </div>
  )
}

function WebCard({
  image,
  kind,
  chosen,
  failed,
  onChoose,
}: {
  image: WebImage
  kind: PickerKind
  chosen: boolean
  failed?: string
  onChoose: () => void
}) {
  const [hdWidth, hdHeight] = KIND_HD[kind]
  const hd = image.width >= hdWidth && image.height >= hdHeight
  const size =
    image.width > 0 && image.height > 0
      ? `${image.width} × ${image.height}`
      : null
  return (
    <button
      type="button"
      className="sh-ap__opt sh-sgdb__card"
      style={{ aspectRatio: KIND_RATIO[kind] }}
      aria-pressed={chosen}
      aria-label={[
        `From ${image.domain}`,
        size,
        hd ? 'HD' : null,
        failed ? `can't use this one: ${failed}` : null,
      ]
        .filter(Boolean)
        .join(', ')}
      onClick={onChoose}
    >
      <WebThumb url={image.thumb} />
      <span className="sh-sgdb__badges" aria-hidden="true">
        {hd ? <span className="sh-sgdb__badge">HD</span> : null}
      </span>
      {failed ? (
        <span className="sh-ap__fail" aria-hidden="true">
          Can&apos;t use this one: {failed}
        </span>
      ) : (
        <span className="sh-sgdb__artist" aria-hidden="true">
          <span className="sh-web__site">{image.domain}</span>
          {size ? <span className="sh-web__size">{size}</span> : null}
        </span>
      )}
    </button>
  )
}

/** A web result's thumbnail, fetched and converted by the backend (never a remote address in the page). */
export function WebThumb({ url }: { url: string }) {
  const thumb = useQuery({
    queryKey: ['web', 'thumb', url],
    queryFn: () => artPickerIpc.webThumbnail(url),
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    retry: false,
  })
  const src = useObjectUrl(thumb.data, 'image/png')
  return (
    <span className="sh-ap__image">
      {src ? (
        <img src={src} alt="" draggable={false} />
      ) : thumb.isError ? (
        <span className="sh-ap__none">No preview</span>
      ) : (
        <span
          className="sh-sgdb__skeleton sh-skeleton__art"
          aria-hidden="true"
        />
      )}
    </span>
  )
}
