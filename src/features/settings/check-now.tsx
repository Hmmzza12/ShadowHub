import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import {
  keyCheckMessage,
  keyIpc,
  KEYS_QUERY,
  type KeyStatus,
} from '@/lib/key-ipc'

/** "Check now" on a saved key: asks the service again and says what it answered. The key is never shown. */
export function CheckNow({
  provider,
  service,
  onResult,
}: {
  provider: KeyStatus['providerId']
  service: string
  onResult: (message: string) => void
}) {
  const client = useQueryClient()
  const check = useMutation({
    mutationFn: () => keyIpc.check(provider),
    onSettled: (outcome, error) => {
      onResult(keyCheckMessage(service, error ?? outcome))
      void client.invalidateQueries({ queryKey: KEYS_QUERY })
    },
  })
  return (
    <Button
      variant="ghost"
      busy={check.isPending}
      busyLabel="Checking…"
      onClick={() => {
        onResult('')
        check.mutate()
      }}
    >
      Check now
    </Button>
  )
}
