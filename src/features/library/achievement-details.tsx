import { useState } from 'react'
import { Button } from '@/components/feedback/button'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import type { AchievementItem } from '@/lib/achievement-ipc'
import { AchievementIcon } from './achievement-icon'
import { byHandTag, isConcealed } from './achievement-model'
import { CustomIcon, TickControl } from './custom-achievements'
import { rarityWords, unlockWords } from './achievement-words'

/**
 * One achievement, opened from its row: its picture, description, how rare it is and when it was unlocked; and, when the
 * person tracks it themselves, the tick and its date. A hidden one keeps its secret until they ask to see it.
 */
export function AchievementDetailsDialog({
  item,
  busy,
  onTick,
  onClose,
}: {
  item: AchievementItem | null
  busy: boolean
  onTick?: (unlocked: boolean, at: number | null) => void
  onClose: () => void
}) {
  const [revealed, setRevealed] = useState<string | null>(null)
  const secret = !!item && isConcealed(item) && revealed !== item.id
  const unlocked = item?.state === 'unlocked'
  const byHand = item ? byHandTag(item) : null
  return (
    <ModalDialog
      open={item !== null}
      title={!item ? '' : secret ? 'Hidden achievement' : item.name}
      onCancel={onClose}
      actions={
        <>
          {secret ? (
            <Button
              variant="secondary"
              onClick={() => setRevealed(item?.id ?? null)}
            >
              Show it anyway
            </Button>
          ) : null}
          <Button variant="ghost" data-safe-choice onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      {item ? (
        <div className="ach-detail">
          {secret ? (
            <span
              className="ach-icon ach-icon--locked ach-icon--secret"
              aria-hidden="true"
            >
              ?
            </span>
          ) : item.evidenceKind === 'custom' ? (
            <CustomIcon item={item} locked={!unlocked} />
          ) : (
            <AchievementIcon
              path={
                unlocked
                  ? item.iconPath
                  : (item.iconLockedPath ?? item.iconPath)
              }
              alt=""
              className={unlocked ? 'ach-icon' : 'ach-icon ach-icon--locked'}
            />
          )}
          <div className="ach-detail__text">
            <p>
              {secret
                ? 'Its name and description are hidden until it is unlocked.'
                : (item.description ??
                  (item.hidden
                    ? 'Steam keeps this description hidden.'
                    : 'No description.'))}
            </p>
            <dl>
              <div>
                <dt>Rarity</dt>
                <dd>{rarityWords(item)}</dd>
              </div>
              <div>
                <dt>Unlocked</dt>
                <dd>
                  {unlockWords(item)}
                  {byHand ? (
                    <span className="ach-tag ach-tag--plain">{byHand}</span>
                  ) : null}
                </dd>
              </div>
            </dl>
            {onTick ? (
              <TickControl item={item} busy={busy} onTick={onTick} />
            ) : null}
          </div>
        </div>
      ) : null}
    </ModalDialog>
  )
}
