import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useUiPreferencesQuery } from '@/features/settings/ui-preferences'
import { artworkQuery } from './artwork-query'
import { coverUrl, logoTones } from './cover-cache'
import './game-name.css'

/** The logo's address once it is read and can be drawn; null means the name shows. */
function useLogo(id: string | null) {
  const bytes = useQuery({ ...artworkQuery(id), enabled: Boolean(id) })
  const data = id ? bytes.data : undefined
  const [drawable, setDrawable] = useState<
    ({ data: ArrayBuffer } & ReturnType<typeof logoTones>) | null
  >(null)
  const [broken, setBroken] = useState<ArrayBuffer | null>(null)
  useEffect(() => {
    if (!data?.byteLength) return
    let left = false
    const image = new Image()
    image.src = coverUrl(data)
    const ready =
      typeof image.decode === 'function' ? image.decode() : Promise.resolve()
    ready.then(
      () => !left && setDrawable({ data, ...logoTones(image) }),
      () => !left && setBroken(data),
    )
    return () => {
      left = true
    }
  }, [data])
  return {
    shown:
      data && drawable?.data === data && broken !== data
        ? { ...drawable, url: coverUrl(data) }
        : null,
    waiting: Boolean(id) && !bytes.isError && broken !== data,
    onBroken: () => data && setBroken(data),
  }
}

/**
 * A game's name in a heading: its own logo when one is stored on this PC and the setting is on, else the text.
 * Nothing is fetched for it, and a logo that can't be drawn never shows: the name stays.
 */
export function GameName({
  title,
  logoId,
  keepPlace = false,
}: {
  title: string
  logoId?: string | null
  /** The heading keeps the height it has with the name, so what is under it never moves. */
  keepPlace?: boolean
}) {
  const preferences = useUiPreferencesQuery()
  const on = preferences.data?.gameLogos ?? true
  const logo = useLogo(on && logoId ? logoId : null)
  if (!logo.shown)
    return logo.waiting ? (
      <span className="sh-gamelogo__wait">{title}</span>
    ) : (
      <>{title}</>
    )
  return (
    <>
      {keepPlace ? (
        <span className="sh-gamelogo__place" aria-hidden="true">
          {title}
        </span>
      ) : null}
      <img
        className="sh-gamelogo"
        src={logo.shown.url}
        data-dark={logo.shown.dark || undefined}
        data-light={logo.shown.light || undefined}
        alt={title}
        title={title}
        decoding="sync"
        draggable={false}
        onError={logo.onBroken}
      />
    </>
  )
}
