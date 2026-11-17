import { useQuery } from '@tanstack/react-query'
import { metadataIpc } from '@/lib/metadata-ipc'
import { whileBusy } from '@/lib/poll'

/** "Getting artwork · 42 of 180" while Steam art is being fetched; nothing otherwise. */
export function ArtworkProgress() {
  const progress = useQuery({
    queryKey: ['artwork', 'progress'],
    queryFn: metadataIpc.artProgress,
    refetchInterval: whileBusy(1_500),
    retry: false,
  })
  const data = progress.data
  if (!data || data.total === 0) return null
  return (
    <span className="sh-library__meta sh-art-progress" role="status">
      {data.paused ? 'Artwork paused while a game runs' : 'Getting artwork'} ·{' '}
      {data.done.toLocaleString()} of {data.total.toLocaleString()}
    </span>
  )
}
