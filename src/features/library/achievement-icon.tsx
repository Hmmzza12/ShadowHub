import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Icon } from '@/components/icons'
import { achievementIpc } from '@/lib/achievement-ipc'

/** An achievement's cached icon, or a quiet trophy tile while it has none. */
export function AchievementIcon({
  path,
  alt = '',
  className,
}: {
  path: string | null
  alt?: string
  className: string
}) {
  const image = useQuery({
    queryKey: ['achievement-icon', path],
    queryFn: () => achievementIpc.icon(path!),
    enabled: Boolean(path),
    staleTime: Infinity,
    retry: false,
  })
  const ref = useRef<HTMLImageElement>(null)
  useEffect(() => {
    if (!image.data) return
    const url = URL.createObjectURL(
      new Blob([image.data], { type: 'image/png' }),
    )
    if (ref.current) ref.current.src = url
    return () => URL.revokeObjectURL(url)
  }, [image.data])
  return image.data ? (
    <img
      ref={ref}
      className={className}
      alt={alt}
      loading="lazy"
      decoding="async"
    />
  ) : (
    <span className={`${className} ach-icon--blank`} aria-hidden="true">
      <Icon name="trophy" size={20} />
    </span>
  )
}
