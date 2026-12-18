import { useId, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { StoreMark } from '@/components/library/store-mark'
import { sourceIpc, steamSettingsIpc } from '@/lib/ipc'
import { manualIpc } from '@/lib/manual-ipc'
import { RPCS3_QUERY, rpcs3Ipc } from '@/lib/rpcs3-ipc'
import { RA_QUERY, raIpc } from '@/lib/ra-ipc'
import { ago } from '@/features/shell/shell-data'
import { keyIpc, KEYS_QUERY } from '@/lib/key-ipc'
import { CheckNow } from './check-now'
import { keyLine, useProviderKeys } from './key-status'
import { ConfirmRemove, KeyChip } from './metadata-settings'
import {
  Chip,
  RowActions,
  SettingRow,
  SettingsSection,
  Toggle,
} from './settings-controls'

const STEAM_QUERY = ['settings', 'steam'] as const

/** Accounts that are not built yet: shown honestly, never as a working control. */
const LATER: {
  id: string
  mark: string
  title: string
  line: string
}[] = [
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
]

/** Settings › Connected accounts: stores (Steam's key; accounts coming later), then emulators (RetroAchievements, RPCS3). */
export function ConnectedAccounts() {
  return (
    <>
      <SettingsSection title="Stores">
        <SteamCard />
        <Later />
      </SettingsSection>
      <SettingsSection title="Emulators">
        <RetroAchievementsCard />
        <Rpcs3Card />
      </SettingsSection>
      <p className="sh-set-note">
        Connecting is optional. Hand ticks always keep working.
      </p>
    </>
  )
}

function Later() {
  return (
    <>
      {LATER.map((account) => (
        <SettingRow
          key={account.id}
          icon={<StoreMark source={account.mark} />}
          title={account.title}
          description={account.line}
        >
          <RowActions>
            <Chip>Coming soon</Chip>
            <Button disabled>Connect</Button>
          </RowActions>
        </SettingRow>
      ))}
    </>
  )
}

/** RetroAchievements: the person's own username and web API key, checked first, kept in Credential Manager. */
function RetroAchievementsCard() {
  const client = useQueryClient()
  const status = useQuery({
    queryKey: RA_QUERY,
    queryFn: raIpc.status,
    retry: false,
  })
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [notice, setNotice] = useState('')
  const disconnect = useMutation({
    mutationFn: raIpc.disconnect,
    onSuccess: (next) => {
      setRemoving(false)
      setNotice(
        'RetroAchievements disconnected. Your username and key were removed from this PC.',
      )
      client.setQueryData(RA_QUERY, next)
      void client.invalidateQueries({ queryKey: ['achievements'] })
    },
  })
  const data = status.data
  const connected = data?.state === 'connected'
  return (
    <SettingRow
      icon={<span>RA</span>}
      title="RetroAchievements"
      description={
        <>
          Achievements for PS1, PS2 and retro games played in PCSX2,
          DuckStation, RetroArch and more. Uses your own free RetroAchievements
          account.
          {connected ? (
            <span className="sh-set-keyline">
              Signed in as {data?.username}
              {data?.checkedAt ? ` · checked ${ago(data.checkedAt)}` : ''}
            </span>
          ) : null}
        </>
      }
      extra={
        data?.state === 'unavailable' ? (
          <p className="sh-set-error" role="alert">
            Windows Credential Manager can’t be read right now.
          </p>
        ) : editing ? (
          <RetroAchievementsForm
            onDone={() => {
              setEditing(false)
              setNotice('RetroAchievements connected.')
            }}
            onCancel={() => setEditing(false)}
          />
        ) : removing ? (
          <ConfirmRemove
            text="Disconnect RetroAchievements? Your username and key are removed from Windows Credential Manager. Achievements already read stay, and hand ticks keep working."
            busy={disconnect.isPending}
            error={
              disconnect.isError
                ? errorMessage(
                    disconnect.error,
                    'RetroAchievements could not be disconnected.',
                  )
                : null
            }
            onConfirm={() => disconnect.mutate()}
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
        {status.isPending ? null : connected ? (
          <Chip tone="ok">Connected</Chip>
        ) : (
          <Chip>Not connected</Chip>
        )}
        {!editing && !removing && data?.state !== 'unavailable' ? (
          connected ? (
            <Button
              variant="ghost"
              onClick={() => {
                setNotice('')
                setRemoving(true)
              }}
            >
              Disconnect
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={status.isPending}
              onClick={() => {
                setNotice('')
                setEditing(true)
              }}
            >
              Connect
            </Button>
          )
        ) : null}
      </RowActions>
    </SettingRow>
  )
}

function RetroAchievementsForm({
  onDone,
  onCancel,
}: {
  onDone: () => void
  onCancel: () => void
}) {
  const id = useId()
  const client = useQueryClient()
  const [username, setUsername] = useState('')
  const [key, setKey] = useState('')
  const connect = useMutation({
    mutationFn: () => raIpc.connect(username.trim(), key.trim()),
    // The key never stays in the page.
    onSettled: () => setKey(''),
    onSuccess: (next) => {
      client.setQueryData(RA_QUERY, next)
      void client.invalidateQueries({ queryKey: ['achievements'] })
      onDone()
    },
  })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    connect.reset()
    connect.mutate()
  }
  return (
    <form className="sh-set-form" onSubmit={submit}>
      <div className="sh-set-fields">
        <div className="sh-field">
          <label htmlFor={`${id}-user`}>Username</label>
          <input
            id={`${id}-user`}
            className="sh-input"
            autoComplete="off"
            spellCheck={false}
            required
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
        </div>
        <div className="sh-field">
          <label htmlFor={`${id}-key`}>Web API key</label>
          <input
            id={`${id}-key`}
            className="sh-input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            required
            placeholder="Paste your key"
            value={key}
            onChange={(event) => setKey(event.target.value)}
          />
        </div>
      </div>
      <div className="sh-set-form__foot">
        <Button
          type="submit"
          variant="primary"
          disabled={!username.trim() || !key.trim()}
          busy={connect.isPending}
          busyLabel="Checking…"
        >
          Check and connect
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <button
          type="button"
          className="sh-set-link"
          onClick={() => void raIpc.openKeyPage()}
        >
          Where is my key? ↗
        </button>
      </div>
      {connect.isError ? (
        <p className="sh-set-error" role="alert">
          {errorMessage(
            connect.error,
            'RetroAchievements could not be connected.',
          )}
        </p>
      ) : null}
      <p className="sh-set-note">
        The key stays in Windows Credential Manager on this PC.
      </p>
    </form>
  )
}

/** RPCS3: its folder (found on this PC, or chosen) and whether its trophies are read. Read-only. */
function Rpcs3Card() {
  const client = useQueryClient()
  const status = useQuery({
    queryKey: RPCS3_QUERY,
    queryFn: rpcs3Ipc.status,
    retry: false,
  })
  const [notice, setNotice] = useState('')
  const save = useMutation({
    mutationFn: (change: { folder: string | null; enabled: boolean }) =>
      rpcs3Ipc.save(change.folder, change.enabled),
    onSuccess: (next) => {
      client.setQueryData(RPCS3_QUERY, next)
      void client.invalidateQueries({ queryKey: ['achievements'] })
      void client.invalidateQueries({ queryKey: ['sources'] })
    },
  })
  const choose = useMutation({
    mutationFn: async () => {
      const folder = await manualIpc.pickFolder('Choose the RPCS3 folder')
      if (!folder) return null
      const next = await rpcs3Ipc.save(folder, status.data?.enabled ?? true)
      // RPCS3's game list is read at once, so its games appear without another scan.
      const scanned = next.found
        ? await sourceIpc.start('rpcs3-local').then(
            () => true,
            () => false,
          )
        : false
      return { next, scanned }
    },
    onSuccess: (result) => {
      if (!result) return
      client.setQueryData(RPCS3_QUERY, result.next)
      setNotice(
        result.scanned
          ? 'RPCS3 folder saved. Reading its game list now.'
          : 'RPCS3 folder saved. Its games appear at the next library scan.',
      )
      void client.invalidateQueries({ queryKey: ['achievements'] })
      void client.invalidateQueries({ queryKey: ['sources'] })
    },
  })
  const data = status.data
  const found = !!data?.found
  const error = save.error ?? choose.error
  return (
    <SettingRow
      icon={<span>R3</span>}
      title="RPCS3 trophies"
      description={
        found ? (
          <>
            {data?.folder} ·{' '}
            {data?.trophyLists === 1
              ? '1 game with trophies'
              : `${data?.trophyLists ?? 0} games with trophies`}
            . Read from RPCS3’s own files, no account needed.
          </>
        ) : (
          'Your PS3 trophies from RPCS3 on this PC. RPCS3 wasn’t found: choose its folder (the one with rpcs3.exe). No account needed.'
        )
      }
      extra={
        status.isError ? (
          <p className="sh-set-error" role="alert">
            RPCS3’s settings could not be read.
          </p>
        ) : error ? (
          <p className="sh-set-error" role="alert">
            {errorMessage(error, 'The RPCS3 folder could not be saved.')}
          </p>
        ) : notice ? (
          <p className="sh-set-note" role="status">
            {notice}
          </p>
        ) : undefined
      }
    >
      <RowActions>
        {status.isPending ? null : found ? (
          data?.enabled ? (
            <Chip tone="info">Found</Chip>
          ) : (
            <Chip>Off</Chip>
          )
        ) : (
          <Chip tone="warn">Not found</Chip>
        )}
        <Button
          variant={found ? 'secondary' : 'primary'}
          disabled={choose.isPending || status.isPending}
          onClick={() => {
            setNotice('')
            choose.mutate()
          }}
        >
          {found ? 'Change folder' : 'Choose RPCS3 folder…'}
        </Button>
        {found ? (
          <Toggle
            label="Read RPCS3 trophies"
            checked={!!data?.enabled}
            disabled={save.isPending}
            onChange={(enabled) =>
              save.mutate({ folder: data?.folder ?? null, enabled })
            }
          />
        ) : null}
      </RowActions>
    </SettingRow>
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
