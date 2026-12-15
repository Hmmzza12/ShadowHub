import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ConfirmDialog } from '@/components/feedback/confirm-dialog'
import { useArtworkPreferences } from '@/features/artwork/variant-art'
import { artPickerIpc, type ArtworkPreferences } from '@/lib/art-picker-ipc'
import {
  Segmented,
  SettingRow,
  SettingsSection,
  Toggle,
} from './settings-controls'

/**
 * Artwork settings (Round 3C): when animated SteamGridDB art moves, and which community images the artwork
 * picker shows. Images flagged for epilepsy stay hidden unless turned on after a warning.
 */
export function ArtworkSettings() {
  const client = useQueryClient()
  const preferences = useArtworkPreferences()
  const [warning, setWarning] = useState(false)
  const save = useMutation({
    mutationFn: ({
      next,
      confirmed,
    }: {
      next: ArtworkPreferences
      confirmed: boolean
    }) => artPickerIpc.setPreferences(next, confirmed),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['artwork', 'preferences'] })
      void client.invalidateQueries({ queryKey: ['sgdb'] })
    },
  })
  const now = preferences.data
  if (!now) return null
  const change = (patch: Partial<ArtworkPreferences>, confirmed = false) =>
    save.mutate({ next: { ...now, ...patch }, confirmed })
  return (
    <SettingsSection title="Artwork">
      <SettingRow
        title="Animated artwork"
        description="Animated SteamGridDB art. Performance mode and battery saver always show the still picture."
      >
        <Segmented
          label="Animated artwork"
          value={now.animated}
          options={[
            ['always', 'Always'],
            ['hover', 'On hover/focus'],
            ['never', 'Never'],
          ]}
          onChange={(animated) => change({ animated })}
        />
      </SettingRow>
      <SettingRow
        title="Show NSFW images"
        description="Community images marked as not safe for work."
      >
        <Toggle
          label="Show NSFW images"
          checked={now.showNsfw}
          onChange={(showNsfw) => change({ showNsfw })}
        />
      </SettingRow>
      <SettingRow
        title="Show humor images"
        description="Joke and meme artwork."
      >
        <Toggle
          label="Show humor images"
          checked={now.showHumor}
          onChange={(showHumor) => change({ showHumor })}
        />
      </SettingRow>
      <SettingRow
        title="Show images flagged for epilepsy"
        description="Images with flashing or strobing effects. Hidden unless you turn this on."
      >
        <Toggle
          label="Show images flagged for epilepsy"
          checked={now.showEpilepsy}
          onChange={(on) =>
            on ? setWarning(true) : change({ showEpilepsy: false })
          }
        />
      </SettingRow>
      {save.isError ? (
        <p role="alert" className="sh-set-error">
          The artwork settings could not be saved.
        </p>
      ) : null}
      <ConfirmDialog
        open={warning}
        title="Show images flagged for epilepsy?"
        description="These images can flash or strobe. They may trigger seizures in people with photosensitive epilepsy."
        confirmLabel="Show them"
        tone="danger"
        onConfirm={() => {
          setWarning(false)
          change({ showEpilepsy: true }, true)
        }}
        onCancel={() => setWarning(false)}
      />
    </SettingsSection>
  )
}
