import { useQuery } from '@tanstack/react-query'
import { appIpc } from '@/lib/app-ipc'
import { RecoveryPanel } from './recovery-panel'
import { LaterUpdate, SettingRow, SettingsSection } from './settings-controls'

function useAbout() {
  return useQuery({
    queryKey: ['app', 'about'],
    queryFn: appIpc.about,
    staleTime: Infinity,
    retry: false,
  })
}

/** System & updates (W-E4): this copy, where it keeps its data, updates and the library snapshot. */
export function SystemPage() {
  const about = useAbout()
  return (
    <>
      <SettingsSection title="This copy">
        <SettingRow title="Version">
          <span className="sh-later__now">
            {about.data?.version ?? (about.isError ? 'Unknown' : '…')}
          </span>
        </SettingRow>
        <SettingRow
          title="Data folder"
          description={
            about.data
              ? about.data.portable
                ? 'Portable: the library, logs and backups stay next to the program.'
                : 'The library, logs and backups for your Windows account.'
              : undefined
          }
        >
          {about.data ? (
            <span className="sh-set-path sh-set-path--value">
              {about.data.dataFolder}
            </span>
          ) : null}
        </SettingRow>
        <SettingRow
          title="Updates"
          description="Checking for and installing new versions."
        >
          <LaterUpdate />
        </SettingRow>
      </SettingsSection>
      {about.isError ? (
        <p className="sh-set-error" role="alert">
          This copy’s details could not be read.
        </p>
      ) : null}
      <SettingsSection title="Library snapshot" plain>
        <RecoveryPanel />
      </SettingsSection>
    </>
  )
}

/** About (W-E4). */
export function AboutPage() {
  const about = useAbout()
  return (
    <SettingsSection title="SHADOW HUB">
      <SettingRow
        title={`Version ${about.data?.version ?? '…'}`}
        description="Every local feature is free. Cloud is optional."
      />
      <SettingRow
        title="Open-source licences"
        description="The licences of the software SHADOW HUB is built with."
      >
        <LaterUpdate />
      </SettingRow>
    </SettingsSection>
  )
}
