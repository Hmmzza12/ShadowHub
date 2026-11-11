import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Menu, MenuItem } from '@/components/menu/menu'
import { toasts } from '@/features/feedback/toast-queue'
import { sourceIpc, type SourceDescriptor } from '@/lib/ipc'
import { useSourceDescriptors } from './library-data'

function canScan(source: SourceDescriptor) {
  return (
    source.libraryScan &&
    (source.availability === 'available' || source.availability === 'degraded')
  )
}

/** "+ Add" in the library toolbar: the ways to get games in, in plain sight (review 1). */
export function LibraryAddMenu({
  onAddManually,
}: {
  onAddManually: () => void
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const sources = useSourceDescriptors()
  const scannable = (sources.data ?? []).filter(canScan)
  const scan = useMutation({
    mutationFn: () =>
      Promise.allSettled(
        scannable.map((source) => sourceIpc.start(source.sourceInstanceId)),
      ),
    onSuccess: () =>
      toasts.done({
        title: 'Scanning this PC',
        detail: `${scannable.length} ${scannable.length === 1 ? 'store' : 'stores'}`,
      }),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['sources', 'scan-statuses'] }),
  })
  return (
    <Menu
      label="Add games"
      align="end"
      triggerClassName="sh-pill sh-pill--add"
      trigger={
        <>
          <span aria-hidden="true">+</span> Add
        </>
      }
    >
      {(close) => (
        <>
          <MenuItem
            onSelect={() => {
              close()
              onAddManually()
            }}
          >
            Add a game manually…
          </MenuItem>
          <MenuItem
            onSelect={() => {
              close()
              if (scannable.length) scan.mutate()
            }}
          >
            Scan this PC
          </MenuItem>
          <MenuItem
            onSelect={() => {
              close()
              void navigate({ to: '/settings', search: { page: 'library' } })
            }}
          >
            Add a game folder…
          </MenuItem>
        </>
      )}
    </Menu>
  )
}
