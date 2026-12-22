import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { Icon } from '@/components/icons'
import { useRunningGame } from '@/features/shell/shell-data'
import { VERSION_NOTICE_KEY, versionIpc } from '@/lib/version-ipc'
import './save-suggestions.css'

const LINE_KEY = [...VERSION_NOTICE_KEY, 'line'] as const

/**
 * "New version available": one calm line at the top of the library. Shadow Mode has no such line, and
 * nothing is looked up or shown while a game runs. Whatever goes wrong with the check stays silent.
 */
export function VersionNote({ shown }: { shown: boolean }) {
  const client = useQueryClient()
  const quiet = useRunningGame() !== null
  const notice = useQuery({
    queryKey: LINE_KEY,
    queryFn: versionIpc.notice,
    enabled: shown && !quiet,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  })
  const open = useMutation({ mutationFn: versionIpc.open })
  const notNow = useMutation({
    mutationFn: versionIpc.notNow,
    onSuccess: () => client.setQueryData(LINE_KEY, null),
  })
  const latest = notice.data
  if (!shown || quiet || !latest) return null
  return (
    <div className="sh-savehint" role="status">
      <Icon name="info" />
      <span className="sh-savehint__text">
        <b>SHADOW HUB {latest.version} is available.</b>{' '}
        {open.isError
          ? 'The page could not be opened.'
          : notNow.isError
            ? 'That could not be saved.'
            : latest.text}
      </span>
      <span className="sh-savehint__actions">
        <Button
          variant="ghost"
          disabled={notNow.isPending}
          onClick={() => notNow.mutate(latest.version)}
        >
          Not now
        </Button>
        <Button variant="ghost" onClick={() => open.mutate('whatsNew')}>
          What’s new
        </Button>
        <Button variant="secondary" onClick={() => open.mutate('download')}>
          Download
        </Button>
      </span>
    </div>
  )
}
