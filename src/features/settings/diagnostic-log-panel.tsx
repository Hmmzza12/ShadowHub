import { Button } from '@/components/feedback/button'
import { useInfiniteQuery } from '@tanstack/react-query'
import { diagnosticIpc } from '@/lib/ipc'

/** A few entries first; "Show more" loads the older ones in bigger steps. */
const FIRST_PAGE = 5
const PAGE_SIZE = 25

export function DiagnosticLogPanel() {
  const logs = useInfiniteQuery({
    queryKey: ['diagnostics', 'logs'],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      diagnosticIpc.page(
        pageParam,
        pageParam === null ? FIRST_PAGE : PAGE_SIZE,
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
  })
  const entries = logs.data?.pages.flatMap((page) => page.entries) ?? []
  const malformed =
    logs.data?.pages.reduce(
      (total, page) => total + page.malformedEntriesSkipped,
      0,
    ) ?? 0

  if (logs.isPending) return <p role="status">Loading recent diagnostics…</p>
  if (logs.isError) {
    return (
      <p className="sh-set-error" role="alert">
        Diagnostic logs could not be read.
      </p>
    )
  }
  if (entries.length === 0) return <p>No diagnostic entries are available.</p>

  return (
    <div>
      <ol className="diagnostic-list" aria-label="Recent diagnostic entries">
        {entries.map((entry, index) => (
          <li
            key={`${entry.timestamp ?? 'unknown'}-${entry.event ?? 'event'}-${index}`}
          >
            <div className="diagnostic-meta">
              <span>{entry.level ?? 'INFO'}</span>
              <time>{entry.timestamp ?? 'Time unavailable'}</time>
              {entry.event ? <code>{entry.event}</code> : null}
            </div>
            <p>{entry.message}</p>
            {entry.sourceInstanceId || entry.runId ? (
              <p className="diagnostic-context">
                {entry.sourceInstanceId
                  ? `Source: ${entry.sourceInstanceId}`
                  : ''}
                {entry.sourceInstanceId && entry.runId ? ' · ' : ''}
                {entry.runId ? `Run: ${entry.runId}` : ''}
              </p>
            ) : null}
          </li>
        ))}
      </ol>
      {malformed > 0 ? (
        <p className="sh-set-note" role="status">
          {malformed} {malformed === 1 ? 'entry' : 'entries'} could not be read
          and {malformed === 1 ? 'was' : 'were'} left out.
        </p>
      ) : null}
      {logs.hasNextPage ? (
        <Button
          variant="ghost"
          busy={logs.isFetchingNextPage}
          busyLabel="Loading…"
          onClick={() => void logs.fetchNextPage()}
        >
          Show more
        </Button>
      ) : null}
    </div>
  )
}
