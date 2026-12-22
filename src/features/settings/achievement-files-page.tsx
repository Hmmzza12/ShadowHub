import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { manualIpc } from '@/lib/manual-ipc'
import {
  ACHIEVEMENT_FILES_QUERY,
  achievementFilesIpc,
  type AchievementFilesStatus,
} from '@/lib/achievement-files-ipc'
import { ago } from '@/features/shell/shell-data'
import {
  Chip,
  RowActions,
  SettingRow,
  SettingsSection,
  Toggle,
} from './settings-controls'

function errorMessage(error: unknown, fallback: string) {
  return typeof error === 'string' && error.length > 0 ? error : fallback
}

function games(count: number) {
  return count === 1 ? '1 game' : `${count} games`
}

/**
 * Settings › Advanced › Local achievement files: achievements unlocked in achievement files on this PC
 * (Steam emulator saves and similar), read without changing them. Generic labels only.
 */
export function AchievementFilesPage() {
  const client = useQueryClient()
  const status = useQuery({
    queryKey: ACHIEVEMENT_FILES_QUERY,
    queryFn: achievementFilesIpc.status,
    retry: false,
  })
  const [notice, setNotice] = useState('')
  const settled = (next: AchievementFilesStatus) => {
    client.setQueryData(ACHIEVEMENT_FILES_QUERY, next)
    void client.invalidateQueries({ queryKey: ['achievements'] })
    void client.invalidateQueries({ queryKey: ['library'] })
    void client.invalidateQueries({ queryKey: ['profile'] })
  }
  const toggle = useMutation({
    mutationFn: achievementFilesIpc.setEnabled,
    onSuccess: (next) => {
      settled(next)
      setNotice(
        next.enabled
          ? 'Turned on. The files are being read now.'
          : 'Turned off. Unlocks from local files are no longer counted.',
      )
    },
  })
  const add = useMutation({
    mutationFn: async () => {
      const folder = await manualIpc.pickFolder(
        'Choose a folder with achievement files',
      )
      return folder ? achievementFilesIpc.addFolder(folder) : null
    },
    onSuccess: (next) => {
      if (!next) return
      settled(next)
      setNotice('Folder added. Its files are being read now.')
    },
  })
  const remove = useMutation({
    mutationFn: achievementFilesIpc.removeFolder,
    onSuccess: (next) => {
      settled(next)
      setNotice('Folder removed from the list. Its files were not changed.')
    },
  })
  const read = useMutation({
    mutationFn: achievementFilesIpc.readNow,
    onSuccess: (next) => {
      settled(next)
      setNotice('Read just now.')
    },
  })
  const data = status.data
  const enabled = data?.enabled ?? true
  const error = toggle.error ?? add.error ?? remove.error ?? read.error
  const busy =
    toggle.isPending || add.isPending || remove.isPending || read.isPending
  return (
    <>
      <SettingsSection title="Local achievement files">
        <SettingRow
          title="Read local achievement files"
          description="Achievements unlocked in achievement files on this PC (Steam emulator saves and similar) count for your games, with a LOCAL tag. The files are only read, never changed. Names and pictures come from the game's Steam list."
          extra={
            status.isError ? (
              <p className="sh-set-error" role="alert">
                The local achievement file settings could not be read.
              </p>
            ) : error ? (
              <p className="sh-set-error" role="alert">
                {errorMessage(error, 'That did not work. Try again.')}
              </p>
            ) : notice ? (
              <p className="sh-set-note" role="status">
                {notice}
              </p>
            ) : undefined
          }
        >
          <RowActions>
            <Toggle
              label="Read local achievement files"
              checked={enabled}
              disabled={status.isPending || busy}
              onChange={(next) => {
                setNotice('')
                toggle.mutate(next)
              }}
            />
          </RowActions>
        </SettingRow>
        <SettingRow
          title="Last read"
          description={
            data?.lastReadAt
              ? `${ago(data.lastReadAt)}. Read again on Refresh, after you play a game, and once when SHADOW HUB starts. If a file is gone, its unlocks go too.`
              : 'Not read yet. Read on Refresh, after you play a game, and once when SHADOW HUB starts.'
          }
        >
          <RowActions>
            <Button
              variant="secondary"
              disabled={!enabled || busy || status.isPending}
              onClick={() => {
                setNotice('')
                read.mutate()
              }}
            >
              {read.isPending ? 'Reading…' : 'Read now'}
            </Button>
          </RowActions>
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Folders found">
        {data && data.folders.length === 0 ? (
          <SettingRow
            title="No folders found"
            description="No local achievement files were found on this PC. Files kept inside a game's own folder are found when that game is read."
          />
        ) : null}
        {data?.folders.map((folder) => (
          <SettingRow
            key={folder.path}
            title={folder.label}
            // Only a folder the person added shows its path: the others' paths can name the tool behind them.
            description={
              folder.added
                ? folder.available === false
                  ? `${folder.path} · its unlocks are kept`
                  : `${folder.path} · ${games(folder.apps)}`
                : games(folder.apps)
            }
          >
            <RowActions>
              {folder.available === false ? (
                <Chip tone="warn">Folder not available right now</Chip>
              ) : null}
              {folder.added ? (
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    setNotice('')
                    remove.mutate(folder.path)
                  }}
                >
                  Remove
                </Button>
              ) : (
                <Chip tone="info">Found</Chip>
              )}
            </RowActions>
          </SettingRow>
        ))}
        <SettingRow
          title="Another folder"
          description="A folder that holds one folder per game, named by its Steam app number."
        >
          <RowActions>
            <Button
              variant="secondary"
              disabled={!enabled || busy || status.isPending}
              onClick={() => {
                setNotice('')
                add.mutate()
              }}
            >
              Add a folder…
            </Button>
          </RowActions>
        </SettingRow>
      </SettingsSection>
    </>
  )
}
