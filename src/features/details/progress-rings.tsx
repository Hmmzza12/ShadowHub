import type { LibraryItem } from '@/lib/ipc'
import { cn } from '@/lib/utils'
import type { GameFacts } from './details-data'
import { gameRings, type RingKey, type RingSpec } from './progress-rings-data'
import './progress-rings.css'

const RADIUS = 42
const LENGTH = 2 * Math.PI * RADIUS

/** One progress ring (D45, AuroraSoftOrbit AU1–AU6): the value inside, the label under it. */
export function Ring({
  spec,
  size = 'md',
}: {
  spec: RingSpec
  size?: 'sm' | 'md' | 'lg'
}) {
  const ratio = Math.max(0, Math.min(1, spec.ratio))
  return (
    <figure
      className={cn('sh-ring', `sh-ring--${size}`, `sh-ring--${spec.tone}`)}
      data-ring={spec.key}
    >
      <div className="sh-ring__dial">
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <circle className="sh-ring__track" cx="50" cy="50" r={RADIUS} />
          {ratio > 0 ? (
            <circle
              className="sh-ring__arc"
              cx="50"
              cy="50"
              r={RADIUS}
              strokeDasharray={`${ratio * LENGTH} ${LENGTH}`}
            />
          ) : null}
        </svg>
        <span className="sh-ring__value">{spec.value}</span>
      </div>
      <figcaption className="sh-ring__caption">
        <span className="sh-ring__label">{spec.label}</span>
        <span className="sh-ring__note">{spec.note}</span>
      </figcaption>
    </figure>
  )
}

/** A row of rings; `only` picks some of them (the peek card shows two). */
export function GameRings({
  game,
  facts,
  achievements,
  only,
  size = 'md',
  className,
}: {
  game: Pick<
    LibraryItem,
    'playedMs' | 'achievementTotal' | 'achievementUnlocked'
  >
  facts: Pick<GameFacts, 'completion'> | null
  achievements?: { unlocked: number; total: number } | null
  only?: RingKey[]
  size?: 'sm' | 'md' | 'lg'
  className?: string
}) {
  const rings = gameRings(game, facts, achievements).filter(
    (ring) => !only || only.includes(ring.key),
  )
  return (
    <div
      className={cn('sh-rings', className)}
      role="group"
      aria-label="Progress"
    >
      {rings.map((ring) => (
        <Ring key={ring.key} spec={ring} size={size} />
      ))}
    </div>
  )
}
