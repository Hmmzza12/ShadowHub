import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@/components/feedback/button'
import { ONBOARDING_KEY, uiIpc } from '@/lib/ui-ipc'
import { appIpc } from '@/lib/app-ipc'
import { MotionSoundLab } from '@/features/dev/motion-sound-lab'
import { launchPlayer } from '@/features/launch/launch-store'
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

/** Opens the welcome again (onboarding, 5.9). */
function ShowWelcome() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const again = useMutation({
    mutationFn: () => uiIpc.setOnboarding('pending'),
    onSuccess: () => {
      queryClient.setQueryData(ONBOARDING_KEY, 'pending')
      void navigate({ to: '/welcome' })
    },
  })
  return (
    <Button
      variant="secondary"
      busy={again.isPending}
      busyLabel="Opening…"
      onClick={() => again.mutate()}
    >
      Show the welcome again
    </Button>
  )
}

function ReplayIntro() {
  return (
    <Button variant="secondary" onClick={() => launchPlayer.play('intro')}>
      Replay intro
    </Button>
  )
}

/** About (W-E4). */
export function AboutPage() {
  const about = useAbout()
  return (
    <>
      <SettingsSection title="SHADOW HUB">
        <SettingRow
          title={`${__BETA__ ? 'Beta · ' : ''}Version ${about.data?.version ?? '…'}`}
          description={
            __BETA__
              ? 'A test build for friends. Every local feature is on; Cloud arrives after the beta.'
              : 'Every local feature is free. Cloud is optional.'
          }
        />
        <SettingRow
          title="Welcome"
          description="The first-launch steps: find your games, theme and start-up."
        >
          <ShowWelcome />
        </SettingRow>
        <SettingRow
          title="Replay intro"
          description="The first-launch intro, from the beginning. Esc skips it."
        >
          <ReplayIntro />
        </SettingRow>
        <SettingRow
          title="Open-source licences"
          description="The licences of the software SHADOW HUB is built with."
        >
          <LaterUpdate />
        </SettingRow>
      </SettingsSection>
      {/* D91: the beta's Motion & sound lab; a build for other people leaves it out. */}
      {__BETA__ ? <MotionSoundLab /> : null}
    </>
  )
}
