import { useMutation, useQuery } from '@tanstack/react-query'
import { extensionIpc } from '@/lib/extension-ipc'

export function ExtensionActions({ gameId }: { gameId: string }) {
  const actions = useQuery({
    queryKey: ['extensions', 'actions', gameId],
    queryFn: () => extensionIpc.actions(gameId),
    retry: false,
    refetchInterval: 5000,
  })
  const execute = useMutation({
    mutationFn: ({
      extensionId,
      actionId,
    }: {
      extensionId: string
      actionId: string
    }) => extensionIpc.action(gameId, extensionId, actionId),
  })
  if (!actions.data?.length) return null
  return (
    <details className="source-management">
      <summary>Extension actions</summary>
      <p className="field-help">
        Actions run in the sandbox. No game files or credentials are shared.
      </p>
      <div className="form-actions">
        {actions.data.map((action) => (
          <button
            key={`${action.extensionId}-${action.actionId}`}
            disabled={execute.isPending}
            onClick={() => execute.mutate(action)}
          >
            {action.label} ({action.provider})
          </button>
        ))}
      </div>
      {execute.isPending && <p role="status">Running extension action…</p>}
      {execute.data && <p role="status">{execute.data}</p>}
      {execute.isError && (
        <p role="alert" className="form-error">
          Extension action failed: {String(execute.error)}. Built-in actions
          remain available.
        </p>
      )}
    </details>
  )
}
