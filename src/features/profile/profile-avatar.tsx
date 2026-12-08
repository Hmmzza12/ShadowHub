import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { cn } from '@/lib/utils'
import {
  profileIpc,
  profileInitial,
  type ProfileImageTarget,
  type ProfileView,
} from '@/lib/profile-ipc'
import './profile.css'

function Picture({
  data,
  className,
}: {
  data: ArrayBuffer
  className?: string
}) {
  const img = useRef<HTMLImageElement>(null)
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([data], { type: 'image/png' }))
    if (img.current) img.current.src = url
    return () => URL.revokeObjectURL(url)
  }, [data])
  return <img ref={img} className={className} alt="" decoding="async" />
}

/** The picture the person chose from a file (their avatar or banner), asked for again when it changes. */
export function ProfileImage({
  target,
  version,
  className,
}: {
  target: ProfileImageTarget
  version: number
  className?: string
}) {
  const bytes = useQuery({
    queryKey: ['profile', 'image', target, version],
    queryFn: () => profileIpc.image(target),
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    retry: 1,
  })
  if (!bytes.data || bytes.data.byteLength === 0) return null
  return <Picture data={bytes.data} className={className} />
}

/**
 * The round picture: the person's image or a game's icon or cover, else their initial on a colour of the
 * current theme. Round everywhere; the size comes from `--avatar-size` of whoever places it.
 */
export function ProfileAvatar({
  profile,
  fallbackName = 'This PC',
  className,
}: {
  profile?: ProfileView | null
  /** Where the initial comes from while no name is set. */
  fallbackName?: string
  className?: string
}) {
  const kind = profile?.avatar.kind ?? 'initials'
  const color = profile?.avatar.color ?? 'neutral'
  const initial = profileInitial(profile?.name ?? null, fallbackName)
  let picture = null
  if (profile && kind === 'image')
    picture = (
      <ProfileImage
        target="avatar"
        version={profile.avatar.version}
        className="sh-avatar__img"
      />
    )
  else if (
    profile &&
    (kind === 'game_icon' || kind === 'game_cover') &&
    profile.avatar.artId
  )
    picture = (
      <CachedArtwork
        id={profile.avatar.artId}
        alt=""
        className="sh-avatar__art"
        fallback={null}
      />
    )
  return (
    <span
      className={cn('sh-avatar', `sh-avatar--${color}`, className)}
      data-kind={kind}
      aria-hidden="true"
    >
      <span className="sh-avatar__initial">{initial}</span>
      {picture}
    </span>
  )
}

/** The banner: a game's background or the person's image under a dark scrim, or a calm colour block. */
export function ProfileBanner({
  profile,
  className,
}: {
  profile?: ProfileView | null
  className?: string
}) {
  const kind = profile?.banner.kind ?? 'none'
  return (
    <div
      className={cn('sh-pbanner', className)}
      data-kind={kind}
      aria-hidden="true"
    >
      {profile && kind === 'image' ? (
        <ProfileImage
          target="banner"
          version={profile.banner.version}
          className="sh-pbanner__img"
        />
      ) : null}
      {profile && kind === 'game' && profile.banner.artId ? (
        <CachedArtwork
          id={profile.banner.artId}
          alt=""
          className="sh-pbanner__art"
          fallback={null}
        />
      ) : null}
      <span className="sh-pbanner__scrim" />
    </div>
  )
}
