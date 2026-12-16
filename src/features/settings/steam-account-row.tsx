import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import { achievementIpc } from '@/lib/achievement-ipc'
import { SettingRow } from './settings-controls'

const KEY = ['achievements', 'steam-accounts'] as const

/**
 * "Steam account for achievements" (Round 3A): shown only when more than one account signed in to Steam on
 * this PC (or one was chosen before). The default follows the most recent sign-in. With a Steam key the
 * account is the key's own, so there is nothing to choose.
 */
export function SteamAccountRow() {
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const status = useQuery({
    queryKey: KEY,
    queryFn: achievementIpc.steamAccounts,
    retry: false,
  })
  const choose = useMutation({
    mutationFn: achievementIpc.setSteamAccount,
    onSuccess: async () => {
      setOpen(false)
      await client.invalidateQueries({ queryKey: ['achievements'] })
    },
  })
  const data = status.data
  if (!data) return null
  const { accounts, selected, keyAccount } = data
  if (accounts.length < 2 && selected === null) return null

  const nameOf = (id: number | null) =>
    accounts.find((account) => account.accountId === id)?.name
  const recent = accounts.find((account) => account.mostRecent) ?? accounts[0]
  const automatic = `Most recent sign-in${recent ? ` (${recent.name})` : ''}`
  const description =
    keyAccount !== null
      ? `Follows your Steam key${nameOf(keyAccount) ? `: ${nameOf(keyAccount)}` : ''}. Remove the key to choose another.`
      : selected === null
        ? automatic
        : (nameOf(selected) ??
          'The account you chose is no longer signed in on this PC.')
  const options: [number | null, string, string][] = [
    [null, 'Most recent sign-in', recent ? `Now ${recent.name}` : ''],
    ...accounts.map((account): [number | null, string, string] => [
      account.accountId,
      account.name,
      account.mostRecent ? 'Signed in most recently' : '',
    ]),
  ]
  return (
    <>
      <SettingRow
        title="Steam account for achievements"
        description={description}
      >
        {keyAccount === null ? (
          <Button variant="secondary" onClick={() => setOpen(true)}>
            Change…
          </Button>
        ) : null}
      </SettingRow>
      <ModalDialog
        open={open}
        title="Steam account for achievements"
        description="Several accounts have signed in to Steam on this PC. Achievements are read for the one you choose; switching reads Steam’s files again for that account."
        onCancel={() => setOpen(false)}
        actions={
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Close
          </Button>
        }
      >
        <div
          className="sh-set-grp"
          role="radiogroup"
          aria-label="Steam account"
        >
          {options.map(([id, title, note]) => (
            <label
              key={id ?? 'recent'}
              className={`sh-radio${selected === id ? ' sh-radio--on' : ''}`}
            >
              <input
                type="radio"
                name="steam-achievement-account"
                className="sr-only"
                checked={selected === id}
                disabled={choose.isPending}
                onChange={() => choose.mutate(id)}
              />
              <span className="sh-radio__o" aria-hidden="true" />
              <span className="sh-radio__text">
                <span className="sh-radio__t">{title}</span>
                {note ? <span className="sh-radio__d">{note}</span> : null}
              </span>
            </label>
          ))}
        </div>
        {choose.isError ? (
          <p className="sh-set-error" role="alert">
            The account could not be changed. Try again.
          </p>
        ) : null}
      </ModalDialog>
    </>
  )
}
