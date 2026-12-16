import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Icon, type IconName } from '@/components/icons'
import { Button } from '@/components/feedback/button'
import {
  achievementIpc,
  type AchievementDetails,
  type AchievementItem,
  type CustomAchievement,
  type CustomAchievementInput,
} from '@/lib/achievement-ipc'
import { manualIpc } from '@/lib/manual-ipc'
import { AchievementIcon } from './achievement-icon'
import { BUILTIN_ICONS, dayTime, dayValue } from './custom-achievement-model'

/** A custom achievement's picture: its built-in icon, its own picture, or the trophy. */
export function CustomIcon({
  item,
  locked,
  base = 'ach-icon',
}: {
  item: Pick<AchievementItem, 'builtinIcon' | 'iconPath'>
  locked: boolean
  /** The icon's class: Shadow Mode draws its own. */
  base?: 'ach-icon' | 'tv-ach__icon'
}) {
  const className = locked ? `${base} ${base}--locked` : base
  if (item.iconPath)
    return <AchievementIcon path={item.iconPath} alt="" className={className} />
  return (
    <span className={className} aria-hidden="true">
      <Icon
        name={(item.builtinIcon as IconName | null) ?? 'trophy'}
        size={22}
      />
    </span>
  )
}

/**
 * "Got it" for an achievement the person tracks themselves, and its date (today by default, editable).
 */
export function TickControl({
  item,
  busy,
  onTick,
}: {
  item: AchievementItem
  busy: boolean
  onTick: (unlocked: boolean, at: number | null) => void
}) {
  const unlocked = item.state === 'unlocked'
  // The latest date that can be picked: today (an unlock can't be in the future).
  const [today] = useState(() => dayValue(Date.now()))
  return (
    <span className="ach-tick">
      <label className="ach-tick__box">
        <input
          type="checkbox"
          checked={unlocked}
          disabled={busy}
          onChange={(event) => onTick(event.target.checked, null)}
        />
        {unlocked ? 'Got it' : 'Mark as unlocked'}
      </label>
      {unlocked && item.unlockedAt ? (
        <label className="ach-tick__date">
          <input
            type="date"
            aria-label={`Unlock date for ${item.name}`}
            value={dayValue(item.unlockedAt)}
            max={today}
            disabled={busy}
            onChange={(event) => {
              const at = dayTime(event.target.value)
              // Today means now: noon may still be ahead.
              if (at !== null) onTick(true, Math.min(at, Date.now()))
            }}
          />
        </label>
      ) : null}
    </span>
  )
}

const EMPTY: CustomAchievementInput = {
  name: '',
  description: null,
  hidden: false,
  iconKind: 'builtin',
  iconRef: 'trophy',
}

/**
 * Creates or edits one of the person's own achievements: a name, a description, an icon (built-in, or
 * a picture file) and whether it is hidden until unlocked.
 */
export function CustomEditor({
  gameId,
  editing,
  onSaved,
  onCancel,
}: {
  gameId: string
  editing: CustomAchievement | null
  onSaved: (details: AchievementDetails) => void
  onCancel: () => void
}) {
  const [draft, setDraft] = useState<CustomAchievementInput>(
    editing
      ? {
          name: editing.name,
          description: editing.description,
          hidden: editing.hidden,
          iconKind: editing.iconKind,
          iconRef: editing.iconRef,
        }
      : EMPTY,
  )
  const [message, setMessage] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: () =>
      editing
        ? achievementIpc.updateCustom(gameId, editing.id, draft)
        : achievementIpc.createCustom(gameId, draft),
    onSuccess: onSaved,
    onError: (error) =>
      setMessage(
        typeof error === 'string'
          ? error
          : 'The achievement could not be saved.',
      ),
  })
  const chooseFile = async () => {
    setMessage(null)
    try {
      const path = await manualIpc.pickCover()
      if (!path) return
      const iconRef = await achievementIpc.customIconFromFile(path)
      setDraft((now) => ({ ...now, iconKind: 'file', iconRef }))
    } catch (error) {
      setMessage(
        typeof error === 'string' ? error : 'That picture could not be used.',
      )
    }
  }
  return (
    <form
      className="ach-editor"
      aria-label={
        editing ? 'Edit custom achievement' : 'New custom achievement'
      }
      onSubmit={(event) => {
        event.preventDefault()
        save.mutate()
      }}
    >
      <label className="ach-editor__field">
        Name
        <input
          className="sh-input"
          value={draft.name}
          maxLength={120}
          required
          autoFocus
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        />
      </label>
      <label className="ach-editor__field">
        Description <small>(optional)</small>
        <textarea
          className="sh-input"
          value={draft.description ?? ''}
          maxLength={500}
          rows={2}
          onChange={(event) =>
            setDraft({ ...draft, description: event.target.value || null })
          }
        />
      </label>
      <fieldset className="ach-editor__icons">
        <legend>Icon</legend>
        <div className="ach-editor__grid" role="radiogroup" aria-label="Icon">
          {BUILTIN_ICONS.map((name) => (
            <button
              key={name}
              type="button"
              role="radio"
              aria-checked={
                draft.iconKind === 'builtin' && draft.iconRef === name
              }
              aria-label={name}
              className="ach-editor__icon"
              onClick={() =>
                setDraft({ ...draft, iconKind: 'builtin', iconRef: name })
              }
            >
              <Icon name={name} size={20} />
            </button>
          ))}
        </div>
        <div className="ach-editor__file">
          <button type="button" className="ach-link" onClick={chooseFile}>
            Choose a picture…
          </button>
          {draft.iconKind === 'file' && draft.iconRef ? (
            <AchievementIcon path={draft.iconRef} alt="" className="ach-icon" />
          ) : null}
          {draft.iconKind !== 'none' ? (
            <button
              type="button"
              className="ach-link"
              onClick={() =>
                setDraft({ ...draft, iconKind: 'none', iconRef: null })
              }
            >
              No icon
            </button>
          ) : null}
        </div>
      </fieldset>
      <label className="ach-editor__check">
        <input
          type="checkbox"
          checked={draft.hidden}
          onChange={(event) =>
            setDraft({ ...draft, hidden: event.target.checked })
          }
        />
        Hidden until unlocked
      </label>
      {message ? (
        <p role="alert" className="ach-warning ach-warning--error">
          {message}
        </p>
      ) : null}
      <div className="ach-editor__actions">
        <Button
          type="submit"
          variant="primary"
          disabled={!draft.name.trim() || save.isPending}
        >
          {save.isPending ? 'Saving…' : editing ? 'Save' : 'Add achievement'}
        </Button>
        <Button variant="ghost" disabled={save.isPending} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
