import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LIBRARY_COUNTS_QUERY_KEY } from '@/lib/collections-ipc'
import { extensionIpc } from '@/lib/extension-ipc'
import { libraryIpc, type LibraryItem } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { Btn, Pane, Row, Section, Toggle } from './properties-kit'

/** "Installed", "Install state unknown" or "Not installed", for one of the game's stores. */
function installState(game: LibraryItem, id: string) {
  const rows = game.installations.filter((row) => row.gameSourceId === id)
  const installed = rows.filter((row) => row.state === 'installed')
  if (installed.some((row) => !row.driveAway)) return 'Installed'
  if (installed.length > 0) return 'Drive not connected'
  if (rows.some((row) => row.state === 'unknown'))
    return 'Install state unknown'
  return 'Not installed'
}

function message(error: unknown, fallback: string) {
  return typeof error === 'string' ? error : fallback
}

/**
 * Advanced (design 04 v2): for when something isn't right. The stores and their ids, a refresh of this game's
 * details and pictures, the actions extensions add, separating a store into its own game, and removing the game.
 */
export function AdvancedTab({
  game,
  revision,
  onClose,
  onRemove,
}: {
  game: LibraryItem
  revision: number
  onClose: () => void
  onRemove?: () => void
}) {
  const client = useQueryClient()
  const [selected, setSelected] = useState<string[]>([])
  const [confirm, setConfirm] = useState(false)
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['metadata'] })
    void client.invalidateQueries({ queryKey: ['library'] })
    void client.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
  }
  const split = useMutation({
    mutationFn: () => libraryIpc.split(game.id, selected, revision, true),
    onSuccess: () => {
      refresh()
      onClose()
    },
  })
  const again = useMutation({
    mutationFn: () => metadataIpc.refresh([game.id]),
    onSuccess: refresh,
  })
  const actions = useQuery({
    queryKey: ['extensions', 'actions', game.id],
    queryFn: () => extensionIpc.actions(game.id),
    retry: false,
    refetchInterval: 5000,
  })
  const run = useMutation({
    mutationFn: ({
      extensionId,
      actionId,
    }: {
      extensionId: string
      actionId: string
    }) => extensionIpc.action(game.id, extensionId, actionId),
  })
  const [copied, setCopied] = useState<string | null>(null)
  const copy = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => setCopied(id),
      () => setCopied(null),
    )
  }
  return (
    <Pane title="Advanced" description="For when something isn’t right.">
      <Section label="Stores">
        {game.sources.map((source) => (
          <Row
            key={source.gameSourceId}
            title={source.sourceLabel}
            hint={`${installState(game, source.gameSourceId)} · ${source.externalId}`}
          >
            <Btn onClick={() => copy(source.gameSourceId, source.externalId)}>
              {copied === source.gameSourceId ? 'Copied' : 'Copy ID'}
            </Btn>
          </Row>
        ))}
        <Row
          title="Refresh this game"
          hint={
            again.isSuccess
              ? 'Refreshing in the background. Your own choices are kept.'
              : 'Re-reads details and artwork. Your own choices are kept.'
          }
        >
          <Btn disabled={again.isPending} onClick={() => again.mutate()}>
            Refresh
          </Btn>
        </Row>
        <Row
          title="Extension actions"
          hint={
            actions.data?.length
              ? 'Run in a sandbox. No game files or credentials are shared.'
              : 'None installed'
          }
        >
          {(actions.data ?? []).map((action) => (
            <Btn
              key={`${action.extensionId}-${action.actionId}`}
              disabled={run.isPending}
              onClick={() => run.mutate(action)}
            >
              {action.label}
            </Btn>
          ))}
        </Row>
      </Section>
      {game.sources.length > 1 ? (
        <Section label="Separate stores">
          <Row
            title="Separate a store into its own game"
            hint="Turn on the stores that should become a new game. Installations follow their store, and your own names are copied."
          />
          {game.sources.map((source) => (
            <Row key={source.gameSourceId} title={source.sourceLabel}>
              <Toggle
                label={`Separate ${source.sourceLabel} ${source.externalId}`}
                on={selected.includes(source.gameSourceId)}
                disabled={split.isPending}
                onChange={() => {
                  setConfirm(false)
                  setSelected((now) =>
                    now.includes(source.gameSourceId)
                      ? now.filter((id) => id !== source.gameSourceId)
                      : [...now, source.gameSourceId],
                  )
                }}
              />
            </Row>
          ))}
          <Row
            title={
              confirm
                ? `Separate ${selected.length} ${selected.length === 1 ? 'store' : 'stores'}?`
                : 'Separate'
            }
          >
            {confirm ? (
              <>
                <Btn
                  tone="primary"
                  disabled={split.isPending}
                  onClick={() => split.mutate()}
                >
                  {split.isPending ? 'Splitting…' : 'Confirm'}
                </Btn>
                <Btn onClick={() => setConfirm(false)}>Cancel</Btn>
              </>
            ) : (
              <Btn
                disabled={
                  selected.length === 0 ||
                  selected.length >= game.sources.length
                }
                onClick={() => setConfirm(true)}
              >
                Separate selected
              </Btn>
            )}
          </Row>
        </Section>
      ) : null}
      {onRemove ? (
        <Section label="Remove">
          <Row
            danger
            title="Remove from library"
            hint="Doesn’t delete any game files."
          >
            <Btn tone="danger" onClick={onRemove}>
              Remove…
            </Btn>
          </Row>
        </Section>
      ) : null}
      {[again.error, split.error, run.error]
        .filter(Boolean)
        .map((error, at) => (
          <p key={at} role="alert" className="sh-pw__error">
            {message(error, 'That did not work. Try again.')}
          </p>
        ))}
      {run.data ? (
        <p role="status" className="sh-pw__note">
          {run.data}
        </p>
      ) : null}
    </Pane>
  )
}
