import { SettingsSection } from '@/features/settings/settings-controls'

/** The friends' beta has no Cloud: sign-up, plans and billing say so, and nothing is called. */
export function CloudAfterBeta({ what }: { what: string }) {
  return (
    <SettingsSection title="Cloud arrives after the beta">
      <p className="sh-set-note">
        {what} Everything on this PC works now and stays free: your library, TV
        mode, playtime and save backups on this PC.
      </p>
    </SettingsSection>
  )
}
