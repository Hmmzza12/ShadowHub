import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import {
  VERSION_NOTICE_KEY,
  VERSION_SETTINGS_KEY,
  versionIpc,
} from '@/lib/version-ipc'
import { SettingRow, SettingsSection, Toggle } from './settings-controls'

/** Settings › System: "Tell me about new versions" and "Check now". Nothing is downloaded or installed. */
export function NewVersions() {
  const client = useQueryClient()
  const settings = useQuery({
    queryKey: VERSION_SETTINGS_KEY,
    queryFn: versionIpc.settings,
    retry: false,
  })
  const save = useMutation({
    mutationFn: versionIpc.setEnabled,
    onSuccess: (next) => {
      client.setQueryData(VERSION_SETTINGS_KEY, next)
      return client.invalidateQueries({ queryKey: VERSION_NOTICE_KEY })
    },
  })
  const check = useMutation({
    mutationFn: versionIpc.checkNow,
    onSuccess: () =>
      client.invalidateQueries({ queryKey: [...VERSION_NOTICE_KEY, 'line'] }),
  })
  const open = useMutation({ mutationFn: versionIpc.open })
  if (!settings.data) return null
  if (!settings.data.available)
    return (
      <SettingsSection title="New versions">
        <SettingRow
          title="New versions"
          description="This version of the app doesn’t look for new versions yet."
        />
      </SettingsSection>
    )
  const found = check.data?.state === 'newer' ? check.data : null
  return (
    <SettingsSection title="New versions">
      <SettingRow
        id="tell-new-versions"
        title="Tell me about new versions"
        description="Looks at most once a day and shows one line above your library. Nothing is downloaded or installed."
      >
        <Toggle
          label="Tell me about new versions"
          describedBy="tell-new-versions-desc"
          checked={settings.data.enabled}
          onChange={(on) => save.mutate(on)}
        />
      </SettingRow>
      <SettingRow
        title="Check for a new version"
        description="Looks once, now."
        extra={
          <>
            {found ? (
              <div className="sh-set-form" role="status">
                <div className="sh-set-row__title">
                  SHADOW HUB {found.version} is available
                </div>
                {found.text ? (
                  <p className="sh-set-row__desc">{found.text}</p>
                ) : null}
                <div className="sh-set-form__foot">
                  <Button
                    variant="ghost"
                    onClick={() => open.mutate('whatsNew')}
                  >
                    What’s new
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => open.mutate('download')}
                  >
                    Download
                  </Button>
                </div>
              </div>
            ) : check.data?.state === 'newest' ? (
              <p className="sh-set-note" role="status">
                You have the newest version.
              </p>
            ) : check.isError || check.data ? (
              <p className="sh-set-note" role="status">
                The newest version couldn’t be read. Try again later.
              </p>
            ) : null}
            {save.isError || open.isError ? (
              <p className="sh-set-error" role="alert">
                {save.isError
                  ? 'That setting could not be saved.'
                  : 'The page could not be opened.'}
              </p>
            ) : null}
          </>
        }
      >
        <Button
          variant="secondary"
          busy={check.isPending}
          busyLabel="Checking…"
          onClick={() => check.mutate()}
        >
          Check now
        </Button>
      </SettingRow>
    </SettingsSection>
  )
}
