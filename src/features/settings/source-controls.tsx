import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import {
  sourceIpc,
  type SourceDescriptor,
  type SourceScanStatus,
} from '@/lib/ipc'

const SOURCE_DESCRIPTORS_KEY = ['sources', 'descriptors'] as const
const SOURCE_STATUSES_KEY = ['sources', 'statuses'] as const

export function SourceControls() {
  const descriptors = useQuery({
    queryKey: SOURCE_DESCRIPTORS_KEY,
    queryFn: sourceIpc.descriptors,
    refetchInterval: 5_000,
    retry: false,
  })
  const statuses = useQuery({
    queryKey: SOURCE_STATUSES_KEY,
    queryFn: sourceIpc.statuses,
    refetchInterval: 1_000,
    retry: false,
  })

  if (descriptors.isPending)
    return <p role="status">Checking library sources…</p>
  if (descriptors.isError) {
    return (
      <p className="form-error" role="alert">
        Library source status could not be read.
      </p>
    )
  }
  if (descriptors.data.length === 0)
    return <p>No library sources are registered.</p>

  return (
    <div className="source-controls">
      {descriptors.data.map((descriptor) => (
        <SourceControl
          descriptor={descriptor}
          key={descriptor.sourceInstanceId}
          status={statuses.data?.find(
            (status) => status.sourceInstanceId === descriptor.sourceInstanceId,
          )}
        />
      ))}
    </div>
  )
}

function SourceControl({
  descriptor,
  status,
}: {
  descriptor: SourceDescriptor
  status?: SourceScanStatus
}) {
  const queryClient = useQueryClient()
  const start = useMutation({
    mutationFn: () => sourceIpc.start(descriptor.sourceInstanceId),
    onSuccess: (next) => updateStatus(queryClient, next),
  })
  const cancel = useMutation({
    mutationFn: () => sourceIpc.cancel(status?.runId ?? ''),
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: SOURCE_STATUSES_KEY }),
  })
  const active = status?.state === 'queued' || status?.state === 'running'
  const canStart =
    descriptor.libraryScan &&
    descriptor.availability !== 'requiresConfiguration' &&
    descriptor.availability !== 'unavailable' &&
    !active

  return (
    <section
      className="source-control"
      aria-labelledby={`source-${descriptor.sourceInstanceId}`}
    >
      <div>
        <h3 id={`source-${descriptor.sourceInstanceId}`}>
          {descriptor.displayName}
        </h3>
        <p className="source-availability">
          {availabilityLabel(descriptor.availability)}
          {descriptor.availabilityMessage
            ? ` — ${descriptor.availabilityMessage}`
            : ''}
        </p>
        <p className="source-progress">
          {status
            ? `${scanLabel(status.state)} · ${status.committedObservations.toLocaleString()} committed`
            : 'Never refreshed'}
        </p>
        {descriptor.configurationFields
          .filter((field) => field.key === 'scanPaths' && field.kind === 'text')
          .map((field) => (
            <SourcePaths
              key={field.key}
              sourceId={descriptor.sourceInstanceId}
              label={field.label}
              active={active}
            />
          ))}
        {status?.errorMessage ? (
          <p className="form-error" role="status">
            {status.errorMessage}
          </p>
        ) : null}
        {start.isError ? (
          <p className="form-error" role="alert">
            {safeError(start.error, 'The refresh could not be started.')}
          </p>
        ) : null}
        {cancel.isError ? (
          <p className="form-error" role="alert">
            The refresh could not be cancelled. Try again.
          </p>
        ) : null}
      </div>
      <div className="form-actions">
        <button
          className="primary-action"
          type="button"
          disabled={!canStart || start.isPending}
          onClick={() => start.mutate()}
        >
          {active ? 'Refreshing…' : 'Refresh now'}
        </button>
        {active ? (
          <button
            className="text-action danger"
            type="button"
            disabled={cancel.isPending || status.cancellationRequested}
            onClick={() => cancel.mutate()}
          >
            {status.cancellationRequested ? 'Cancelling…' : 'Cancel refresh'}
          </button>
        ) : null}
      </div>
    </section>
  )
}

function SourcePaths({
  sourceId,
  label,
  active,
}: {
  sourceId: string
  label: string
  active: boolean
}) {
  const client = useQueryClient()
  const [draft, setDraft] = useState<string | null>(null)
  const paths = useQuery({
    queryKey: ['sources', 'paths', sourceId],
    queryFn: () => sourceIpc.paths(sourceId),
    retry: false,
  })
  const save = useMutation({
    mutationFn: () =>
      sourceIpc.savePaths(
        sourceId,
        (draft ?? paths.data?.join('\n') ?? '')
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
      ),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['sources'] })
      setDraft(null)
    },
  })
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        save.mutate()
      }}
    >
      <label htmlFor={`paths-${sourceId}`}>{label}</label>
      <textarea
        id={`paths-${sourceId}`}
        aria-describedby={`paths-help-${sourceId}`}
        value={draft ?? paths.data?.join('\n') ?? ''}
        onChange={(event) => setDraft(event.target.value)}
        disabled={active || paths.isPending || save.isPending || paths.isError}
        rows={3}
      />
      <p id={`paths-help-${sourceId}`}>
        One absolute directory per line. Files are inspected, never executed.
        Save, then refresh manually.
      </p>
      {paths.isError || save.isError ? (
        <p className="form-error" role="alert">
          {safeError(
            save.error,
            'Directories could not be loaded or saved. Check the paths and try again.',
          )}
        </p>
      ) : null}
      <button
        className="text-action"
        type="submit"
        disabled={active || paths.isPending || paths.isError || save.isPending}
      >
        {save.isPending ? 'Saving…' : 'Save directories'}
      </button>
      {save.isSuccess ? <p role="status">Source directories saved.</p> : null}
    </form>
  )
}

function updateStatus(
  queryClient: ReturnType<typeof useQueryClient>,
  next: SourceScanStatus,
) {
  queryClient.setQueryData<SourceScanStatus[]>(
    SOURCE_STATUSES_KEY,
    (current = []) => [
      ...current.filter(
        (status) => status.sourceInstanceId !== next.sourceInstanceId,
      ),
      next,
    ],
  )
}

function availabilityLabel(value: SourceDescriptor['availability']) {
  switch (value) {
    case 'available':
      return 'Available'
    case 'degraded':
      return 'Available with limitations'
    case 'requiresConfiguration':
      return 'Configuration required'
    case 'unavailable':
      return 'Unavailable'
  }
}

function scanLabel(value: SourceScanStatus['state']) {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

function safeError(error: unknown, fallback: string) {
  return typeof error === 'string' && error.length > 0 ? error : fallback
}
