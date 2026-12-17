import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ConfirmDialog } from '@/components/feedback/confirm-dialog'
import { useArtworkPreferences } from '@/features/artwork/variant-art'
import { artPickerIpc, type ArtworkPreferences } from '@/lib/art-picker-ipc'
import { Button } from '@/components/feedback/button'
import {
  Chip,
  RowActions,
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
        description="Plays on the game page. Library tiles always stay still. Performance mode and battery saver keep everything still."
      >
        <Segmented
          label="Animated artwork"
          value={now.animated}
          options={[
            ['always', 'Always'],
            ['hover', 'On hover'],
            ['never', 'Never'],
          ]}
          onChange={(animated) => change({ animated })}
        />
      </SettingRow>
      <SettingRow
        title="Show images marked NSFW"
        description="Hidden by default in SteamGridDB results."
      >
        <Toggle
          label="Show images marked NSFW"
          checked={now.showNsfw}
          onChange={(showNsfw) => change({ showNsfw })}
        />
      </SettingRow>
      <SettingRow
        title="Show joke and meme images"
        description="Hidden by default."
      >
        <Toggle
          label="Show joke and meme images"
          checked={now.showHumor}
          onChange={(showHumor) => change({ showHumor })}
        />
      </SettingRow>
      <SettingRow
        title="Show images with flashing lights"
        description="These can trigger seizures. You'll be asked to confirm before they appear."
      >
        <Toggle
          label="Show images with flashing lights"
          checked={now.showEpilepsy}
          onChange={(on) =>
            on ? setWarning(true) : change({ showEpilepsy: false })
          }
        />
      </SettingRow>
      <SettingRow
        title="Style my library"
        description="Give every game matching art in one go. Your own picks are kept, and you can undo it."
      >
        <RowActions>
          <Chip>Coming soon</Chip>
          <Button disabled>Style my library…</Button>
        </RowActions>
      </SettingRow>
      {save.isError ? (
        <p role="alert" className="sh-set-error">
          The artwork settings could not be saved.
        </p>
      ) : null}
      <ConfirmDialog
        open={warning}
        title="Show images with flashing lights?"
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
