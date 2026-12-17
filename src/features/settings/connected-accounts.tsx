import { useId, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { StoreMark } from '@/components/library/store-mark'
import { steamSettingsIpc } from '@/lib/ipc'
import { keyIpc, KEYS_QUERY } from '@/lib/key-ipc'
import { CheckNow } from './check-now'
import { keyLine, useProviderKeys } from './key-status'
import { ConfirmRemove, KeyChip } from './metadata-settings'
import {
  Chip,
  RowActions,
  SettingRow,
  SettingsSection,
} from './settings-controls'

const STEAM_QUERY = ['settings', 'steam'] as const

/** Accounts that are not built yet: shown honestly, never as a working control. */
const LATER: { id: string; mark: string; title: string; line: string }[] = [
  {
    id: 'epic',
    mark: 'epic',
    title: 'Epic Games',
    line: 'Reads your achievements from your Epic account.',
  },
  {
    id: 'xbox',
    mark: 'xbox',
    title: 'Xbox',
    line: 'Reads your Xbox and PC Game Pass achievements from your Microsoft account.',
  },
  {
    id: 'gog',
    mark: 'gog',
    title: 'GOG',
    line: 'Reads your achievements and play time from your GOG account.',
  },
  {
    id: 'retroachievements',
    mark: '',
    title: 'RetroAchievements',
    line: 'Reads your RetroAchievements progress for the games you play in emulators.',
  },
]

/** Settings › Connected accounts (Settings redesign): Steam's key, and the accounts coming later. */
export function ConnectedAccounts() {
  return (
    <>
      <SettingsSection title="Accounts">
        <SteamCard />
        {LATER.map((account) => (
          <SettingRow
            key={account.id}
            icon={
              account.mark ? (
                <StoreMark source={account.mark} />
              ) : (
                <span>RA</span>
              )
            }
            title={account.title}
            description={account.line}
          >
            <RowActions>
              <Chip>Coming soon</Chip>
              <Button disabled>Connect</Button>
            </RowActions>
          </SettingRow>
        ))}
      </SettingsSection>
      <p className="sh-set-note">
        Connecting is optional. Hand ticks always keep working.
      </p>
    </>
  )
}

/** Steam: the SteamID and Web API key, in Windows Credential Manager (moved here from Library & sources). */
function SteamCard() {
  const client = useQueryClient()
  const keys = useProviderKeys()
  const key = keys.byId('steam')
  const status = useQuery({
    queryKey: STEAM_QUERY,
    queryFn: steamSettingsIpc.status,
    retry: false,
  })
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [notice, setNotice] = useState('')
  const remove = useMutation({
    mutationFn: steamSettingsIpc.remove,
    onSuccess: (next) => {
      setRemoving(false)
      setNotice('SteamID and key removed from this PC.')
      client.setQueryData(STEAM_QUERY, next)
      void client.invalidateQueries({ queryKey: KEYS_QUERY })
      void client.invalidateQueries({ queryKey: ['sources'] })
    },
  })
  const configured = status.data?.state === 'configured'
  const unavailable = status.data?.state === 'unavailable'
  const line = keyLine(key)
  return (
    <SettingRow
      icon={<StoreMark source="steam" />}
      title="Steam"
      description={
        <>
          Shows every Steam game you own, installed or not. Optional: installed
          games and achievements work without it.
          {configured ? (
            <span className="sh-set-keyline">
              SteamID {status.data?.steamId}
              {line ? ` · ${line}` : ''}
            </span>
          ) : null}
        </>
      }
      extra={
        unavailable ? (
          <p className="sh-set-error" role="alert">
            {status.data?.message}
          </p>
        ) : status.isError ? (
          <p className="sh-set-error" role="alert">
            Steam settings could not be read.
          </p>
        ) : editing ? (
          <SteamKeyForm
            steamId={status.data?.steamId ?? ''}
            locked={configured}
            onDone={() => {
              setEditing(false)
              setNotice('Steam credentials saved securely.')
            }}
            onCancel={() => setEditing(false)}
          />
        ) : removing ? (
          <ConfirmRemove
            text="Remove the SteamID and API key from Windows Credential Manager? Games you own but haven't installed leave the library at the next scan."
            busy={remove.isPending}
            error={
              remove.isError
                ? errorMessage(
                    remove.error,
                    'Steam credentials could not be removed.',
                  )
                : null
            }
            onConfirm={() => remove.mutate()}
            onCancel={() => setRemoving(false)}
          />
        ) : notice ? (
          <p className="sh-set-note" role="status">
            {notice}
          </p>
        ) : undefined
      }
    >
      <RowActions>
        {unavailable ? (
          <Chip tone="warn">Can’t read</Chip>
        ) : (
          <KeyChip status={key} />
        )}
        {!editing && !removing && !unavailable ? (
          <>
            <Button
              variant={configured ? 'secondary' : 'primary'}
              disabled={status.isPending}
              onClick={() => {
                setNotice('')
                setEditing(true)
              }}
            >
              {configured ? 'Change key' : 'Add key'}
            </Button>
            {configured ? (
              <CheckNow provider="steam" service="Steam" onResult={setNotice} />
            ) : null}
            {configured ? (
              <Button
                variant="ghost"
                onClick={() => {
                  setNotice('')
                  setRemoving(true)
                }}
              >
                Remove
              </Button>
            ) : null}
          </>
        ) : null}
      </RowActions>
    </SettingRow>
  )
}

function SteamKeyForm({
  steamId: savedId,
  locked,
  onDone,
  onCancel,
}: {
  steamId: string
  /** A saved account: the SteamID stays (remove the key first to switch accounts). */
  locked: boolean
  onDone: () => void
  onCancel: () => void
}) {
  const id = useId()
  const client = useQueryClient()
  const [steamId, setSteamId] = useState(savedId)
  const [apiKey, setApiKey] = useState('')
  const save = useMutation({
    mutationFn: () => steamSettingsIpc.save(steamId.trim(), apiKey.trim()),
    onSettled: () => setApiKey(''),
    onSuccess: (next) => {
      client.setQueryData(STEAM_QUERY, next)
      void client.invalidateQueries({ queryKey: KEYS_QUERY })
      void client.invalidateQueries({ queryKey: ['sources'] })
      onDone()
    },
  })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    save.reset()
    save.mutate()
  }
  return (
    <form className="sh-set-form" onSubmit={submit}>
      <div className="sh-set-fields">
        <div className="sh-field">
          <label htmlFor={`${id}-id`}>SteamID</label>
          <input
            id={`${id}-id`}
            className="sh-input"
            inputMode="numeric"
            pattern="[0-9]{17}"
            required
            readOnly={locked}
            placeholder="17 digits, like 7656119…"
            value={steamId}
            onChange={(event) => setSteamId(event.target.value)}
          />
        </div>
        <div className="sh-field">
          <label htmlFor={`${id}-key`}>Steam Web API key</label>
          <input
            id={`${id}-key`}
            className="sh-input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            required
            placeholder="Paste your key"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
          />
        </div>
      </div>
      <div className="sh-set-form__foot">
        <Button
          type="submit"
          variant="primary"
          disabled={!steamId.trim() || !apiKey.trim()}
          busy={save.isPending}
          busyLabel="Checking…"
        >
          Check and save
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <button
          type="button"
          className="sh-set-link"
          onClick={() => void keyIpc.openHelp('steam')}
        >
          Get a key ↗
        </button>
      </div>
      {save.isError ? (
        <p className="sh-set-error" role="alert">
          {errorMessage(save.error, 'Steam settings could not be saved.')}
        </p>
      ) : null}
      <p className="sh-set-note">
        {locked ? 'To use another Steam account, remove this key first. ' : ''}
        The key is checked with Steam before saving and stays in Windows
        Credential Manager on this PC.
      </p>
    </form>
  )
}

function errorMessage(error: unknown, fallback: string) {
  return typeof error === 'string' && error.length > 0 ? error : fallback
}
