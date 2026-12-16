import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { artPickerIpc, type PickerKind } from '@/lib/art-picker-ipc'
import {
  animationAllowed,
  useArtworkPreferences,
  useBatterySaver,
  useObjectUrl,
  usePerformanceMode,
} from './variant-art'
import './animated-art.css'

/**
 * A SteamGridDB pick that moves, laid over its still picture (Round 3C). It plays only as the setting allows
 * ("Always", "On hover/focus" or "Never"); Performance mode and battery saver keep the still picture. The
 * original is fetched only when it may play.
 */
export function AnimatedArt({
  gameId,
  kind,
  className,
  engaged: given,
}: {
  gameId: string
  kind: PickerKind
  className?: string
  /** Hover or focus on a larger area than this layer (the game page's whole header). */
  engaged?: boolean
}) {
  const [own, setEngaged] = useState(false)
  const engaged = given ?? own
  const performance = usePerformanceMode()
  const battery = useBatterySaver()
  const preferences = useArtworkPreferences()
  const credits = useQuery({
    queryKey: ['artwork', 'credits', gameId],
    queryFn: () => artPickerIpc.credits(gameId),
    staleTime: 5 * 60_000,
    retry: false,
  })
  const path =
    credits.data?.find((credit) => credit.kind === kind)?.animatedPath ?? null
  const mode = preferences.data?.animated ?? 'hover'
  const allowed = animationAllowed(
    preferences.data,
    engaged,
    performance || battery,
  )
  const bytes = useQuery({
    queryKey: ['artwork', 'animated', path],
    queryFn: () => artPickerIpc.animatedBytes(path!),
    enabled: !!path && allowed,
    staleTime: Infinity,
    retry: false,
  })
  const video = path?.endsWith('.webm') ?? false
  const url = useObjectUrl(
    bytes.data,
    video ? 'video/webm' : path?.endsWith('.gif') ? 'image/gif' : 'image/webp',
  )
  if (!path || mode === 'never') return null
  return (
    <span
      className={`sh-anim ${className ?? ''}`}
      // On hover or focus: the parent (a card or the game page's art) passes both on.
      onPointerEnter={() => setEngaged(true)}
      onPointerLeave={() => setEngaged(false)}
      onFocus={() => setEngaged(true)}
      onBlur={() => setEngaged(false)}
      aria-hidden="true"
    >
      {allowed && url ? (
        video ? (
          <video
            className="sh-anim__media"
            src={url}
            autoPlay
            loop
            muted
            playsInline
          />
        ) : (
          <img className="sh-anim__media" src={url} alt="" decoding="async" />
        )
      ) : null}
    </span>
  )
}
