import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { StoreMark } from '@/components/library/store-mark'
import { useSgdbKeyRemove, useSgdbKeySave } from '@/features/artwork/sgdb-key'
import { artPickerIpc, sgdbError } from '@/lib/art-picker-ipc'
import { igdbError, keyIpc, KEYS_QUERY, type KeyStatus } from '@/lib/key-ipc'
import { CheckNow } from './check-now'
import { keyLine, useProviderKeys } from './key-status'
import { ArtworkSettings } from './artwork-settings'
import {
  Chip,
  RowActions,
  SettingRow,
  SettingsSection,
} from './settings-controls'

/** Settings › Metadata & artwork (Settings redesign): one row per source, then the artwork settings. */
export function MetadataSettings() {
  const keys = useProviderKeys()
  return (
    <>
      <SettingsSection title="Sources">
        <SettingRow
          icon={<StoreMark source="steam" />}
          title="Steam"
          description="Covers, backgrounds, logos and details for your Steam games."
        >
          <Chip tone="info">Built in</Chip>
        </SettingRow>
        <SettingRow
          icon={<StoreMark source="epic" />}
          title="Store art"
          description="Official pictures from Epic and GOG for games from those stores."
        >
          <Chip tone="info">Built in</Chip>
        </SettingRow>
        <SteamGridDbRow status={keys.byId('steamgriddb')} />
        <IgdbRow status={keys.byId('igdb')} />
      </SettingsSection>
      {keys.isError ? (
        <p className="sh-set-error" role="alert">
          The saved keys could not be read.
        </p>
      ) : null}
      <p className="sh-set-note">
        SteamGridDB and IGDB are run by other people. SHADOW HUB only uses them
        with your own key, for your own library.
      </p>
      <ArtworkSettings />
    </>
  )
}

/** The state chip of a key row. */
export function KeyChip({ status }: { status: KeyStatus | undefined }) {
  if (!status) return null
  if (status.state === 'unavailable') return <Chip tone="warn">Can’t read</Chip>
  if (status.state === 'missing') return <Chip>Not set up</Chip>
  return status.checkedAt != null ? (
    <Chip tone="ok">Connected</Chip>
  ) : (
    <Chip tone="warn">Not checked</Chip>
  )
}

function Letters({ children }: { children: ReactNode }) {
  return <span>{children}</span>
}

/** A description with the key's state line under it. */
function described(text: string, status: KeyStatus | undefined) {
  const line = keyLine(status)
  return line ? (
    <>
      {text} <span className="sh-set-keyline">{line}</span>
    </>
  ) : (
    text
  )
}

function SteamGridDbRow({ status }: { status: KeyStatus | undefined }) {
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [notice, setNotice] = useState('')
  const remove = useSgdbKeyRemove(() => {
    setRemoving(false)
    setNotice('Key removed.')
  })
  const saved = status?.state === 'saved'
  return (
    <SettingRow
      icon={<Letters>SG</Letters>}
      title="SteamGridDB"
      description={described('Community artwork for almost any game.', status)}
      extra={
        editing ? (
          <SgdbKeyForm
            onDone={(checked) => {
              setEditing(false)
              setNotice(
                checked
                  ? 'Key checked and saved.'
                  : 'Key saved. SteamGridDB could not be reached to check it; it is checked the next time artwork loads.',
              )
            }}
            onCancel={() => setEditing(false)}
          />
        ) : removing ? (
          <ConfirmRemove
            text="Remove your SteamGridDB key from this PC? Community artwork you already picked stays."
            busy={remove.isPending}
            error={remove.isError ? sgdbError(remove.error) : null}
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
        <KeyChip status={status} />
        {!editing && !removing ? (
          <>
            <Button
              variant={saved ? 'secondary' : 'primary'}
              onClick={() => {
                setNotice('')
                setEditing(true)
              }}
            >
              {saved ? 'Change key' : 'Add key'}
            </Button>
            {saved ? (
              <CheckNow
                provider="steamgriddb"
                service="SteamGridDB"
                onResult={setNotice}
              />
            ) : null}
            {saved ? (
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

/** The SteamGridDB key form: the shared flow, so the picker and Settings check and save the same way. */
function SgdbKeyForm({
  onDone,
  onCancel,
}: {
  onDone: (checked: boolean) => void
  onCancel: () => void
}) {
  const id = useId()
  const [key, setKey] = useState('')
  const save = useSgdbKeySave((checked) => {
    setKey('')
    onDone(checked)
  })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    save.mutate(key)
  }
  return (
    <form className="sh-set-form" onSubmit={submit}>
      <div className="sh-field">
        <label htmlFor={`${id}-key`}>API key</label>
        <input
          id={`${id}-key`}
          className="sh-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder="Paste your SteamGridDB API key"
          value={key}
          maxLength={600}
          onChange={(event) => {
            setKey(event.target.value)
            if (save.isError) save.reset()
          }}
        />
      </div>
      <div className="sh-set-form__foot">
        <Button
          type="submit"
          variant="primary"
          disabled={!key.trim()}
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
          onClick={() => void artPickerIpc.sgdbOpenApiPage()}
        >
          Get a free key ↗
        </button>
      </div>
      {save.isError ? (
        <p className="sh-set-error" role="alert">
          {sgdbError(save.error)}
        </p>
      ) : null}
      <p className="sh-set-note">
        Keys are checked before saving and stay in Windows Credential Manager on
        this PC.
      </p>
    </form>
  )
}

function IgdbRow({ status }: { status: KeyStatus | undefined }) {
  const client = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [notice, setNotice] = useState('')
  const remove = useMutation({
    mutationFn: keyIpc.removeIgdb,
    onSuccess: () => {
      setRemoving(false)
      setNotice('Keys removed.')
      void client.invalidateQueries({ queryKey: KEYS_QUERY })
      void client.invalidateQueries({ queryKey: ['metadata-settings'] })
    },
  })
  const saved = status?.state === 'saved'
  return (
    <SettingRow
      icon={<Letters>IG</Letters>}
      title="IGDB"
      description={described(
        'Descriptions, genres and release dates for games outside Steam. Uses your own free Twitch app keys.',
        status,
      )}
      extra={
        editing ? (
          <IgdbKeyForm
            onDone={(checked) => {
              setEditing(false)
              setNotice(
                checked
                  ? 'Keys checked and saved.'
                  : 'Keys saved. Twitch could not be reached to check them; they are checked the next time details load.',
              )
            }}
            onCancel={() => setEditing(false)}
          />
        ) : removing ? (
          <ConfirmRemove
            text="Remove your IGDB keys from this PC? Details already filled in stay."
            busy={remove.isPending}
            error={
              remove.isError
                ? 'The keys could not be removed. Try again.'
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
        <KeyChip status={status} />
        {!editing && !removing ? (
          <>
            <Button
              variant={saved ? 'secondary' : 'primary'}
              onClick={() => {
                setNotice('')
                setEditing(true)
              }}
            >
              {saved ? 'Change keys' : 'Set up'}
            </Button>
            {saved ? (
              <CheckNow provider="igdb" service="Twitch" onResult={setNotice} />
            ) : null}
            {saved ? (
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

function IgdbKeyForm({
  onDone,
  onCancel,
}: {
  onDone: (checked: boolean) => void
  onCancel: () => void
}) {
  const id = useId()
  const client = useQueryClient()
  const [clientId, setClientId] = useState('')
  const [secret, setSecret] = useState('')
  const save = useMutation({
    mutationFn: () => keyIpc.saveIgdb(clientId, secret),
    onSettled: () => setSecret(''),
    onSuccess: (result) => {
      setClientId('')
      void client.invalidateQueries({ queryKey: KEYS_QUERY })
      void client.invalidateQueries({ queryKey: ['metadata-settings'] })
      onDone(result.checked)
    },
  })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    save.mutate()
  }
  return (
    <form className="sh-set-form" onSubmit={submit}>
      <div className="sh-set-fields">
        <div className="sh-field">
          <label htmlFor={`${id}-client`}>Client ID</label>
          <input
            id={`${id}-client`}
            className="sh-input"
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste your Client ID"
            value={clientId}
            maxLength={128}
            onChange={(event) => {
              setClientId(event.target.value)
              if (save.isError) save.reset()
            }}
          />
        </div>
        <div className="sh-field">
          <label htmlFor={`${id}-secret`}>Client secret</label>
          <input
            id={`${id}-secret`}
            className="sh-input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste your Client secret"
            value={secret}
            maxLength={512}
            onChange={(event) => {
              setSecret(event.target.value)
              if (save.isError) save.reset()
            }}
          />
        </div>
      </div>
      <div className="sh-set-form__foot">
        <Button
          type="submit"
          variant="primary"
          disabled={!clientId.trim() || !secret.trim()}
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
          onClick={() => void keyIpc.openHelp('igdb')}
        >
          How to get these keys ↗
        </button>
      </div>
      {save.isError ? (
        <p className="sh-set-error" role="alert">
          {igdbError(save.error)}
        </p>
      ) : null}
      <p className="sh-set-note">
        Keys are checked before saving and stay in Windows Credential Manager on
        this PC.
      </p>
    </form>
  )
}

/** "Remove …?" with the confirming button, under a key row. */
export function ConfirmRemove({
  text,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  text: string
  busy: boolean
  error: string | null
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <div className="sh-set-form" role="group" aria-label="Confirm removal">
      <p className="sh-set-row__desc">{text}</p>
      <div className="sh-set-form__foot">
        <Button
          variant="danger"
          busy={busy}
          busyLabel="Removing…"
          onClick={onConfirm}
        >
          Remove
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>
          Keep it
        </Button>
      </div>
      {error ? (
        <p className="sh-set-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
